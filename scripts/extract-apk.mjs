import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { open, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ENTRIES = 100_000;
const MAX_ENTRY_BYTES = 512 * 1024 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_RATIO = 2_000;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function safeApkPath(name) {
  if (typeof name !== "string" || !name || name.includes("\\") || name.includes("\0")
      || name.startsWith("/") || /^[a-z]:/i.test(name)) throw new TypeError("Unsafe APK entry path");
  const normalized = name.endsWith("/") ? name.slice(0, -1) : name;
  const parts = normalized.split("/");
  if (!normalized || parts.some(part => !part || part === "." || part === "..")) {
    throw new TypeError("Unsafe APK entry path: " + name);
  }
  return normalized;
}

function shouldExtract(name) {
  return name === "AndroidManifest.xml" || name === "resources.arsc"
    || name.startsWith("assets/") || name.startsWith("res/")
    || name.startsWith("lib/arm64-v8a/") && name.endsWith(".so");
}

function findEndRecord(bytes) {
  const min = Math.max(0, bytes.length - 22 - 65_535);
  for (let offset = bytes.length - 22; offset >= min; offset--) {
    if (bytes.readUInt32LE(offset) === EOCD) {
      const commentLength = bytes.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === bytes.length) return offset;
    }
  }
  throw new TypeError("APK ZIP end-of-central-directory record not found");
}

function parseCentralDirectory(bytes) {
  const eocd = findEndRecord(bytes);
  const disk = bytes.readUInt16LE(eocd + 4);
  const centralDisk = bytes.readUInt16LE(eocd + 6);
  const diskEntries = bytes.readUInt16LE(eocd + 8);
  const totalEntries = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries
      || totalEntries === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff) {
    throw new TypeError("Multi-disk and ZIP64 APK archives are not supported");
  }
  if (totalEntries > MAX_ENTRIES || centralOffset + centralSize > eocd) {
    throw new RangeError("APK central directory has invalid bounds or too many entries");
  }
  const entries = [];
  const seen = new Set();
  let cursor = centralOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > centralOffset + centralSize || bytes.readUInt32LE(cursor) !== CENTRAL) {
      throw new TypeError("Malformed APK central directory entry");
    }
    const madeBy = bytes.readUInt16LE(cursor + 4);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const crc = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const diskStart = bytes.readUInt16LE(cursor + 34);
    const externalAttributes = bytes.readUInt32LE(cursor + 38);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (end > centralOffset + centralSize) throw new RangeError("Truncated APK central directory");
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = safeApkPath(nameBytes.toString((flags & 0x800) ? "utf8" : "latin1"));
    const unixMode = madeBy >>> 8 === 3 ? externalAttributes >>> 16 : 0;
    if ((unixMode & 0xf000) === 0xa000) throw new TypeError("APK contains a symbolic link: " + name);
    if (diskStart !== 0 || (flags & 1) !== 0 || (flags & 0x40) !== 0) {
      throw new TypeError("Split or encrypted APK entry is unsupported: " + name);
    }
    if (![0, 8].includes(method)) throw new TypeError("Unsupported ZIP compression method " + method + ": " + name);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new TypeError("ZIP64 APK entries are not supported: " + name);
    }
    if (seen.has(name)) throw new TypeError("Duplicate APK entry: " + name);
    seen.add(name);
    if (uncompressedSize > MAX_ENTRY_BYTES) throw new RangeError("APK entry exceeds size limit: " + name);
    if (uncompressedSize > 0 && (compressedSize === 0 || uncompressedSize / compressedSize > MAX_RATIO)) {
      throw new RangeError("APK entry exceeds compression-ratio limit: " + name);
    }
    entries.push({ name, flags, method, crc, compressedSize, uncompressedSize, localOffset });
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize) throw new TypeError("Unexpected bytes in APK central directory");
  return entries;
}

function readEntry(bytes, entry) {
  const offset = entry.localOffset;
  if (offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== LOCAL) {
    throw new TypeError("Invalid local ZIP header: " + entry.name);
  }
  const flags = bytes.readUInt16LE(offset + 6);
  const method = bytes.readUInt16LE(offset + 8);
  const nameLength = bytes.readUInt16LE(offset + 26);
  const extraLength = bytes.readUInt16LE(offset + 28);
  if (flags !== entry.flags || method !== entry.method) throw new TypeError("ZIP header mismatch: " + entry.name);
  const dataStart = offset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) throw new RangeError("Truncated APK entry: " + entry.name);
  const compressed = bytes.subarray(dataStart, dataEnd);
  const output = entry.method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
  if (output.length !== entry.uncompressedSize) throw new Error("Uncompressed size mismatch: " + entry.name);
  if (crc32(output) !== entry.crc) throw new Error("CRC-32 mismatch: " + entry.name);
  return output;
}

export async function extractAndroidApk(apkPath, outputDirectory) {
  const apk = await readFile(path.resolve(apkPath));
  const entries = parseCentralDirectory(apk);
  const selected = entries.filter(entry => shouldExtract(entry.name) && !entry.name.endsWith("/"));
  if (!selected.some(entry => entry.name === "AndroidManifest.xml")) {
    throw new TypeError("APK is missing AndroidManifest.xml");
  }
  if (!selected.some(entry => entry.name.startsWith("lib/arm64-v8a/") && entry.name.endsWith(".so"))) {
    throw new TypeError("APK has no ARM64 native libraries under lib/arm64-v8a/");
  }
  const total = selected.reduce((sum, entry) => sum + entry.uncompressedSize, 0);
  if (total > MAX_TOTAL_BYTES) throw new RangeError("Selected APK payload exceeds 2-GiB extraction limit");
  const destination = path.resolve(outputDirectory);
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  const manifest = [];
  try {
    for (const entry of selected) {
      const relative = safeApkPath(entry.name);
      const target = path.resolve(destination, ...relative.split("/"));
      if (!target.startsWith(destination + path.sep)) throw new TypeError("APK path escapes extraction directory");
      const data = readEntry(apk, entry);
      await mkdir(path.dirname(target), { recursive: true });
      const handle = await open(target, "wx", 0o600);
      try { await handle.writeFile(data); } finally { await handle.close(); }
      manifest.push({
        path: relative,
        size: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
        role: relative === "AndroidManifest.xml" ? "android-manifest"
          : relative.startsWith("lib/") ? "arm64-native-library"
          : relative.startsWith("assets/") ? "game-asset"
          : relative.startsWith("res/") || relative === "resources.arsc" ? "android-resource"
          : "other"
      });
      // APKs contain several very large native libraries and asset packs.
      // Drop temporary inflate buffers periodically instead of letting Node
      // retain every external Buffer until its next memory-pressure cycle.
      if (manifest.length % 32 === 0 && typeof globalThis.gc === "function") {
        globalThis.gc();
      }
    }
    manifest.sort((a, b) => a.path.localeCompare(b.path, "en"));
    const report = {
      format: "eaglerrock-apk-extraction",
      version: 1,
      source: path.basename(apkPath),
      abi: "arm64-v8a",
      extractedFiles: manifest.length,
      extractedBytes: total,
      files: manifest
    };
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(destination, "eaglerrock-apk-manifest.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return report;
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , apk, output = "build/android/extracted"] = process.argv;
  if (!apk) {
    process.stderr.write("Usage: node scripts/extract-apk.mjs <game.apk> [output-directory]\n");
    process.exitCode = 2;
  } else {
    try {
      const result = await extractAndroidApk(apk, output);
      process.stdout.write(JSON.stringify({ output: path.resolve(output), ...result }, null, 2) + "\n");
    } catch (error) {
      process.stderr.write("APK extraction failed: " + (error?.stack ?? error) + "\n");
      process.exitCode = 1;
    }
  }
}
