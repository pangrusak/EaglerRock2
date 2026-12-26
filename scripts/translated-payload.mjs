import path from "node:path";
import { open, readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { combineWasmFunctionModules } from "../src/wasm/function-module-bundler.mjs";

// Development reader for a complete export while the offline packager is running.
export async function openTranslatedPayload(work = "build/android", translatedDirectory = null) {
  const root = translatedDirectory == null
    ? path.resolve(work, "translated") : path.resolve(translatedDirectory);
  const extracted = path.resolve(work, "extracted");
  const readJson = async name => JSON.parse(await readFile(path.join(root, name), "utf8"));
  const plan = await readJson("apk-link-plan.json");
  const reservationWindow = BigInt(plan.guestMemoryBase) === 0x6ffff00000n;
  const manifestPath = path.join(root, "wasm-functions-manifest.json");
  if (!plan.libraries.some(lib => lib.apkEntry === plan.root)) {
    throw new Error("Expected a complete shared-memory APK export");
  }
  const assets = JSON.parse(await readFile(path.join(extracted, "eaglerrock-apk-manifest.json"), "utf8"));
  const files = new Map(assets.files.filter(f => f.path.startsWith("assets/"))
    .map(f => [f.path, path.join(extracted, f.path)]));
  files.set("eaglerrock-apk-manifest.json", path.join(extracted, "eaglerrock-apk-manifest.json"));
  const libraries = plan.libraries.map(lib => {
    const packagedPath = "lib/" + path.basename(lib.apkEntry);
    files.set(packagedPath, path.join(root, lib.relocatedElf));
    return { ...lib, packagedPath };
  });
  const { groups, batches, translated, skipped } = await indexManifest(manifestPath);
  const manifest = await open(manifestPath, "r");
  const dispatchManifest = "eaglerrock-dispatch-manifest.json";
  const json = new Map([
    [dispatchManifest, { format: "eaglerrock-wasm-dispatch-v1", sharedMemory: true, batches,
      skippedRanges: skipped }],
    ["eaglerrock-runtime-manifest.json", { ...plan, libraries, dispatchManifest, reservationWindow, androidApiLevel: 35,
      format: "eaglerrock-runtime-inputs-v1", sharedMemory: true, translatedFunctions: translated,
      skippedFunctions: skipped.length }]
  ]);
  const cache = new Map();
  let cacheBytes = 0;
  const maxBytes = 1024 * 1024;
  let manifestReads = 0;
  async function readTranslated(name) {
    name = name.replace(/^code\//, "");
    if (json.has(name)) return Buffer.from(JSON.stringify(json.get(name)));
    if (files.has(name)) return readFile(files.get(name));
    if (!groups.has(name)) throw Object.assign(new Error("Unknown payload file " + name), { code: "ENOENT" });
    if (cache.has(name)) return cache.get(name);
    const { offset, length } = groups.get(name);
    manifestReads++;
    const buffer = Buffer.allocUnsafe(length);
    let cursor = 0;
    while (cursor < length) {
      const { bytesRead } = await manifest.read(buffer, cursor, length - cursor, offset + cursor);
      if (!bytesRead) throw new Error("Truncated function manifest");
      cursor += bytesRead;
    }
    const group = buffer.toString().trim().split("\n").map(parseRow).filter(fn => fn.file && !fn.failure);
    const parts = await Promise.all(group.map(async fn => {
      const source = path.resolve(root, fn.file);
      if (!source.startsWith(root + path.sep)) throw new Error("Invalid module " + fn.file);
      const start = BigInt(fn.runtimeAddress);
      return { start, end: start + BigInt(fn.size), bytes: await readFile(source) };
    }));
    const bytes = combineWasmFunctionModules(parts, { reservationWindow });
    if (!cache.has(name) && bytes.length <= maxBytes) {
      while (cacheBytes + bytes.length > maxBytes) {
        const oldest = cache.keys().next().value;
        cacheBytes -= cache.get(oldest).length;
        cache.delete(oldest);
      }
      cache.set(name, bytes);
      cacheBytes += bytes.length;
    }
    return bytes;
  }
  readTranslated.cacheStats = () => ({ entries: cache.size, bytes: cacheBytes, served: manifestReads });
  readTranslated.localFile = name => files.get(name.replace(/^code\//, ""));
  readTranslated.close = () => manifest.close();
  return readTranslated;
}

function parseRow(line) {
  return JSON.parse(line.trim().replace(/,$/, ""));
}

// The translator writes one function per line. Store just the file span of
// each batch so names and file paths live only while serving that batch.
async function indexManifest(filename) {
  const groups = new Map(), batches = [], skipped = [];
  let translated = 0, offset = 0, carry = Buffer.alloc(0), batch, span;
  let shared = false, inFunctions = false, finished = false, expected, failed;
  for await (const chunk of createReadStream(filename, { highWaterMark: 256 * 1024 })) {
    const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    let start = 0;
    for (let end; (end = data.indexOf(10, start)) !== -1; start = end + 1) {
      const line = data.toString("utf8", start, end).trim();
      const position = offset;
      offset += end - start + 1;
      if (!inFunctions) {
        if (/^"sharedMemory":\s*true/.test(line)) shared = true;
        if (line.startsWith('"translated":')) expected = Number(line.match(/\d+/)[0]);
        if (line.startsWith('"skipped":')) failed = Number(line.match(/\d+/)[0]);
        if (/^"functions":\s*\[$/.test(line)) inFunctions = true;
        continue;
      }
      if (line.startsWith("]")) { finished = true; break; }
      if (!line) continue;
      const fn = parseRow(line);
      const address = Number(fn.runtimeAddress), limit = address + fn.size;
      if (fn.failure || !fn.file) {
        skipped.push({ start: address, end: limit, name: fn.name, failure: fn.failure });
        continue;
      }
      if (!Number.isSafeInteger(limit) || limit <= address) throw new Error("Invalid address for " + fn.file);
      if (!batch || batch.functions === 16 || address < batch.end) {
        batch = { file: "wasm/live-" + translated + ".wasm", start: address, end: limit, functions: 0 };
        batches.push(batch);
        span = { offset: position, length: 0 };
        groups.set(batch.file, span);
      }
      span.length = offset - span.offset;
      batch.end = limit;
      batch.functions++;
      translated++;
    }
    if (finished) break;
    carry = data.subarray(start);
  }
  if (!shared || !finished || expected !== translated || failed !== skipped.length) {
    throw new Error("Expected a complete line-oriented shared WASM function manifest");
  }
  batches.sort((a,b) => a.start - b.start);
  return { groups, batches, translated, skipped };
}
