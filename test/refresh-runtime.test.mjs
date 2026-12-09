import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { brotliDecompressSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import { buildHarnessPackages } from "../src/artifact/harness-pak-format.mjs";

test("runtime refresh replaces only runtime PAK entries and reuses the old WASM blob", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "eaglerrock-runtime-refresh-"));
  try {
    const work = path.join(root, "android");
    const payload = path.join(work, "payload");
    const packageDirectory = path.join(work, "package");
    const code = path.join(payload, "code");
    for (const directory of [
      path.join(code, "wasm", "wasm-batches"),
      path.join(payload, "lib"),
      path.join(payload, "assets")
    ]) await mkdir(directory, { recursive: true });

    const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 42, 43, 44]);
    await writeFile(path.join(code, "wasm", "wasm-batches", "batch-000000.wasm"), wasm);
    await writeFile(path.join(code, "eaglerrock-runtime-manifest.json"), JSON.stringify({
      format: "eaglerrock-runtime-inputs-v1", libraries: [], sharedMemory: true
    }));
    await writeFile(path.join(code, "eaglerrock-dispatch-manifest.json"), JSON.stringify({
      translatedFunctions: 12, moduleCount: 1
    }));
    await writeFile(path.join(payload, "lib", "libgame.so"), Buffer.from("relocated ELF"));
    await writeFile(path.join(payload, "assets", "assets.index"), Buffer.from("APK assets"));
    await buildHarnessPackages(payload, packageDirectory);

    const oldIndex = JSON.parse(await readFile(path.join(packageDirectory, "eaglerrock-index.json"), "utf8"));
    const oldMetadata = JSON.parse(await readFile(path.join(packageDirectory, "eaglerrock-package.json"), "utf8"));
    const oldPak = await readFile(path.join(packageDirectory, "eaglerrock.pak"));
    const oldRow = oldIndex["wasm/wasm-batches/batch-000000.wasm"];
    const oldStart = oldMetadata.groups.code[0] + oldRow[1];
    const oldBlob = oldPak.subarray(oldStart, oldStart + oldRow[2]);

    const script = path.resolve("scripts/refresh-runtime.mjs");
    const run = spawnSync(process.execPath, [script, work], {
      cwd: process.cwd(), encoding: "utf8"
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);

    const nextIndex = JSON.parse(await readFile(path.join(packageDirectory, "eaglerrock-index.json"), "utf8"));
    const nextMetadata = JSON.parse(await readFile(path.join(packageDirectory, "eaglerrock-package.json"), "utf8"));
    const nextPak = await readFile(path.join(packageDirectory, "eaglerrock.pak"));
    const nextRow = nextIndex["wasm/wasm-batches/batch-000000.wasm"];
    const nextStart = nextMetadata.groups.code[0] + nextRow[1];
    const nextBlob = nextPak.subarray(nextStart, nextStart + nextRow[2]);

    assert.deepEqual(nextBlob, oldBlob, "the original compressed WASM batch must be copied byte-for-byte");
    assert.deepEqual(brotliDecompressSync(nextBlob), wasm);
    assert.ok(nextIndex["android/bionic-jni.mjs"]);
    assert.ok(nextIndex["runtime/package-runtime.mjs"]);
    assert.equal(nextMetadata.boot.bootable, false);
    assert.match(run.stdout, /translatedFunctionsPreserved": 12/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
