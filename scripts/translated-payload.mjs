import path from "node:path";
import { readFile } from "node:fs/promises";
import { combineWasmFunctionModules } from "../src/wasm/function-module-bundler.mjs";

// Development reader for a complete export while the offline packager is running.
export async function openTranslatedPayload(work = "build/android") {
  const root = path.resolve(work, "translated");
  const extracted = path.resolve(work, "extracted");
  const readJson = async name => JSON.parse(await readFile(path.join(root, name), "utf8"));
  const plan = await readJson("apk-link-plan.json");
  const manifest = await readJson("wasm-functions-manifest.json");
  if (!manifest.sharedMemory || !plan.libraries.some(lib => lib.apkEntry === plan.root)) {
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
  const modules = [];
  const skipped = [];
  for (const fn of manifest.functions) {
    const start = Number(fn.runtimeAddress);
    const end = start + fn.size;
    if (fn.failure || !fn.file) {
      skipped.push({ start, end, name: fn.name, failure: fn.failure });
      continue;
    }
    if (!Number.isSafeInteger(end) || end <= start || !path.resolve(root, fn.file).startsWith(root + path.sep)) {
      throw new Error("Invalid module " + fn.file);
    }
    modules.push({ start, end, file: fn.file });
  }
  modules.sort((a,b) => a.start - b.start);
  const batches = [];
  const groups = new Map();
  for (let i = 0; i < modules.length; i += 16) {
    const group = modules.slice(i, i + 16);
    const file = "wasm/live-" + i + ".wasm";
    groups.set(file, group);
    batches.push({ file, start: group[0].start, end: group.at(-1).end, functions: group.length });
  }
  const dispatchManifest = "eaglerrock-dispatch-manifest.json";
  const json = new Map([
    [dispatchManifest, { format: "eaglerrock-wasm-dispatch-v1", sharedMemory: true, batches,
      skippedRanges: skipped }],
    ["eaglerrock-runtime-manifest.json", { ...plan, libraries, dispatchManifest, androidApiLevel: 35,
      format: "eaglerrock-runtime-inputs-v1", sharedMemory: true, translatedFunctions: modules.length,
      skippedFunctions: skipped.length }]
  ]);
  const cache = new Map();
  return async function readTranslated(name) {
    name = name.replace(/^code\//, "");
    if (json.has(name)) return Buffer.from(JSON.stringify(json.get(name)));
    if (files.has(name)) return readFile(files.get(name));
    if (!groups.has(name)) throw Object.assign(new Error("Unknown payload file " + name), { code: "ENOENT" });
    if (!cache.has(name)) {
      const group = groups.get(name);
      const parts = await Promise.all(group.map(async fn => ({
        start: BigInt(fn.start), end: BigInt(fn.end), bytes: await readFile(path.join(root, fn.file))
      })));
      if (cache.size >= 2048) cache.delete(cache.keys().next().value);
      cache.set(name, combineWasmFunctionModules(parts));
    }
    return cache.get(name);
  };
}
