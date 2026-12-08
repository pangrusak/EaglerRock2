import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assembleHarnessPayload } from "../scripts/assemble-harness-payload.mjs";

test("assembles only translator-emitted modules, relocated ELF images and APK assets", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "eaglerrock-assemble-"));
  try {
    const translated = path.join(root, "translated");
    const extracted = path.join(root, "extracted");
    const payload = path.join(root, "payload");
    await mkdir(path.join(translated, "libminecraftpe", "wasm", "wasm-batches"), { recursive: true });
    await mkdir(path.join(translated, "libminecraftpe"), { recursive: true });
    await mkdir(path.join(extracted, "assets", "assets"), { recursive: true });
    await writeFile(path.join(translated, "libminecraftpe", "wasm", "wasm-batches", "batch-000001.wasm"), "wasm");
    await writeFile(path.join(translated, "libminecraftpe", "relocated.so"), "relocated-elf");
    await writeFile(path.join(extracted, "assets", "assets", "manifest.json"), "{}");
    await writeFile(path.join(translated, "wasm-functions-manifest.json"), JSON.stringify({
      format: "eaglerrock-function-modules-v1",
      functions: [{ file: "libminecraftpe/wasm/wasm-batches/batch-000001.wasm" }]
    }));
    await writeFile(path.join(translated, "apk-link-plan.json"), JSON.stringify({
      format: "eaglerrock-apk-link-plan-v1",
      libraries: [{ apkEntry: "lib/arm64-v8a/libminecraftpe.so", relocatedElf: "libminecraftpe/relocated.so" }]
    }));
    const result = await assembleHarnessPayload(translated, extracted, payload);
    assert.equal(result.copiedModules, 1);
    assert.equal(result.copiedLibraries, 1);
    assert.equal(result.bootable, false);
    assert.equal((await readFile(path.join(payload, "code", "libminecraftpe", "wasm", "wasm-batches", "batch-000001.wasm"))).toString(), "wasm");
    assert.equal((await readFile(path.join(payload, "lib", "libminecraftpe.so"))).toString(), "relocated-elf");
    assert.equal((await readFile(path.join(payload, "assets", "assets", "manifest.json"))).toString(), "{}");
    const status = JSON.parse(await readFile(path.join(payload, "code", "eaglerrock-boot-status.json"), "utf8"));
    assert.equal(status.bootable, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
