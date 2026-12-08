import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { extractAndroidApk } from "../scripts/extract-apk.mjs";

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(items) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name);
    const data = Buffer.from(item.data);
    const compressed = item.method === 8 ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(item.method ?? 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(item.method ?? 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

async function withTemp(callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "eaglerrock-apk-"));
  try { await callback(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

test("extracts manifest, ARM64 libraries and assets with hashes", async () => {
  await withTemp(async directory => {
    const apk = path.join(directory, "game.apk");
    const output = path.join(directory, "out");
    const items = [
      { name: "AndroidManifest.xml", data: "manifest" },
      { name: "lib/arm64-v8a/libgame.so", data: "ELF fixture" },
      { name: "assets/data.bin", data: "asset fixture", method: 8 },
      { name: "lib/armeabi-v7a/ignored.so", data: "not selected" },
      { name: "META-INF/CERT.RSA", data: "signature" }
    ];
    await writeFile(apk, makeZip(items));
    const report = await extractAndroidApk(apk, output);
    assert.equal(report.abi, "arm64-v8a");
    assert.equal(report.extractedFiles, 3);
    assert.equal((await readFile(path.join(output, "assets/data.bin"))).toString(), "asset fixture");
    assert.equal((await readFile(path.join(output, "lib/arm64-v8a/libgame.so"))).toString(), "ELF fixture");
    assert.equal(JSON.parse(await readFile(path.join(output, "eaglerrock-apk-manifest.json"), "utf8")).files.length, 3);
  });
});

test("rejects path traversal before writing outside the destination", async () => {
  await withTemp(async directory => {
    const apk = path.join(directory, "bad.apk");
    await writeFile(apk, makeZip([
      { name: "AndroidManifest.xml", data: "manifest" },
      { name: "lib/arm64-v8a/libgame.so", data: "library" },
      { name: "../escape.txt", data: "nope" }
    ]));
    await assert.rejects(extractAndroidApk(apk, path.join(directory, "out")), /Unsafe APK entry path/);
  });
});

test("rejects CRC-corrupted selected payloads", async () => {
  await withTemp(async directory => {
    const apk = makeZip([
      { name: "AndroidManifest.xml", data: "manifest" },
      { name: "lib/arm64-v8a/libgame.so", data: "library" }
    ]);
    const damaged = Buffer.from(apk);
    const marker = damaged.indexOf(Buffer.from("library"));
    damaged[marker] ^= 0x20;
    const file = path.join(directory, "bad-crc.apk");
    await writeFile(file, damaged);
    await assert.rejects(extractAndroidApk(file, path.join(directory, "out")), /CRC-32 mismatch/);
  });
});

test("rejects APKs without ARM64 native libraries", async () => {
  await withTemp(async directory => {
    const apk = path.join(directory, "no-arm64.apk");
    await writeFile(apk, makeZip([{ name: "AndroidManifest.xml", data: "manifest" }]));
    await assert.rejects(extractAndroidApk(apk, path.join(directory, "out")), /no ARM64 native libraries/);
  });
});
