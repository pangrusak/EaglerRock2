import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assembleHarnessPayload } from "../scripts/assemble-harness-payload.mjs";

function uleb(value) {
  const bytes = [];
  do { let byte = value % 128; value = Math.floor(value / 128); if (value) byte |= 0x80; bytes.push(byte); } while (value);
  return bytes;
}
function sleb(input) {
  let value = BigInt(input); const bytes = [];
  for (;;) { let byte = Number(value & 0x7fn); value >>= 7n;
    const done = (value === 0n && (byte & 0x40) === 0) || (value === -1n && (byte & 0x40) !== 0);
    if (!done) byte |= 0x80; bytes.push(byte); if (done) return bytes; }
}
function name(value) { const bytes = [...new TextEncoder().encode(value)]; return [...uleb(bytes.length), ...bytes]; }
function section(id, payload) { return [id, ...uleb(payload.length), ...payload]; }
function functionModule(value, entryAddress) {
  const module = [0,97,115,109,1,0,0,0];
  module.push(...section(1,[1,0x60,1,0x7f,0]));
  module.push(...section(2,[1,...name("env"),...name("memory"),2,3,16,0x80,0x80,4]));
  module.push(...section(3,[1,0]));
  module.push(...section(7,[2,...name("memory"),2,0,...name("run"),0,0]));
  const body=[0,0x20,0,0x41,...sleb(256),0x6a,0x29,3,0,0x50,0x04,0x40,
    0x20,0,0x41,...sleb(256),0x6a,0x42,...sleb(entryAddress),0x37,3,0,0x0b,
    0x20,0,0x41,...sleb(512),0x6a,0x42,...sleb(value),0x37,3,0,0x0b];
  module.push(...section(10,[1,...uleb(body.length),...body]));
  return Uint8Array.from(module);
}

test("bundles translated functions, relocates ELF inputs, and preserves APK assets", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "eaglerrock-assemble-"));
  try {
    const translated = path.join(root, "translated"), extracted = path.join(root, "extracted"), payload = path.join(root, "payload");
    await mkdir(path.join(translated, "000-libminecraftpe.so", "wasm"), { recursive: true });
    await mkdir(path.join(extracted, "assets", "assets"), { recursive: true });
    await mkdir(path.join(extracted, "res", "values"), { recursive: true });
    await writeFile(path.join(translated, "000-libminecraftpe.so", "relocated.so"), "relocated-elf");
    await writeFile(path.join(translated, "000-libminecraftpe.so", "wasm", "f1.wasm"), functionModule(11, 0x7000001000n));
    await writeFile(path.join(translated, "000-libminecraftpe.so", "wasm", "f2.wasm"), functionModule(22, 0x7000002000n));
    await writeFile(path.join(extracted, "assets", "assets", "manifest.json"), "{}");
    await writeFile(path.join(extracted, "AndroidManifest.xml"), "binary-xml");
    await writeFile(path.join(extracted, "resources.arsc"), "resource-table");
    await writeFile(path.join(extracted, "res", "values", "strings.xml"), "<resources/>");
    await writeFile(path.join(extracted, "eaglerrock-apk-manifest.json"), JSON.stringify({ format: "eaglerrock-apk-extraction" }));
    await writeFile(path.join(translated, "wasm-functions-manifest.json"), JSON.stringify({
      format: "eaglerrock-function-modules-v1", sharedMemory: true, translated: 2, skipped: 0,
      functions: [
        { name: "first", runtimeAddress: "0x7000001000", size: 4, file: "000-libminecraftpe.so/wasm/f1.wasm", failure: null },
        { name: "second", runtimeAddress: "0x7000002000", size: 4, file: "000-libminecraftpe.so/wasm/f2.wasm", failure: null }
      ]
    }));
    await writeFile(path.join(translated, "apk-link-plan.json"), JSON.stringify({
      format: "eaglerrock-apk-link-plan-v1", root: "lib/arm64-v8a/libminecraftpe.so", guestMemoryBase: "0x7000000000",
      libraries: [{ apkEntry: "lib/arm64-v8a/libminecraftpe.so", linkerName: "libminecraftpe.so",
        loadBias: "0x7000000000", runtimeStart: "0x7000000000", runtimeEnd: "0x7000003000",
        mappedBytes: 12288, relocationsApplied: 0, relocatedElf: "000-libminecraftpe.so/relocated.so" }],
      unresolvedImports: [], externalDependencies: [], importStubs: []
    }));
    const result = await assembleHarnessPayload(translated, extracted, payload);
    assert.equal(result.copiedModules, 1);
    assert.equal(result.translatedFunctions, 2);
    assert.equal(result.copiedLibraries, 1);
    assert.equal(result.bootable, false);
    const bundled = await readFile(path.join(payload, "code", "wasm", "wasm-batches", "batch-000000.wasm"));
    const memory = new WebAssembly.Memory({ initial: 16, maximum: 65536, shared: true });
    const { instance } = await WebAssembly.instantiate(bundled, { env: { memory } });
    const view = new DataView(memory.buffer);
    view.setBigUint64(256, 0x7000002000n, true);
    instance.exports.run(0);
    assert.equal(view.getBigUint64(512, true), 22n);
    view.setBigUint64(512, 0n, true);
    view.setBigUint64(256, 0x7000001000n, true);
    instance.exports.run(0);
    assert.equal(view.getBigUint64(512, true), 11n);
    assert.equal((await readFile(path.join(payload, "lib", "libminecraftpe.so"))).toString(), "relocated-elf");
    assert.equal((await readFile(path.join(payload, "assets", "assets", "manifest.json"))).toString(), "{}");
    assert.equal((await readFile(path.join(payload, "assets", "android-resources", "AndroidManifest.xml"))).toString(), "binary-xml");
    assert.equal((await readFile(path.join(payload, "assets", "android-resources", "resources.arsc"))).toString(), "resource-table");
    assert.equal((await readFile(path.join(payload, "assets", "android-resources", "res", "values", "strings.xml"))).toString(), "<resources/>");
    assert.ok(await readFile(path.join(payload, "code", "eaglerrock-apk-manifest.json")));
    const dispatch = JSON.parse(await readFile(path.join(payload, "code", "eaglerrock-dispatch-manifest.json"), "utf8"));
    assert.equal(dispatch.moduleCount, 1);
    assert.equal(dispatch.translatedFunctions, 2);
    const runtime = JSON.parse(await readFile(path.join(payload, "code", "eaglerrock-runtime-manifest.json"), "utf8"));
    assert.equal(runtime.libraries[0].packagedPath, "lib/libminecraftpe.so");
    assert.ok(await readFile(path.join(payload, "code", "runtime", "guest-memory.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "runtime", "wasm-function-dispatcher.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "runtime", "guest-execution-runtime.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "runtime", "package-runtime.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-memory.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-heap.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-pthread.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-system.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-cxx-abi.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-files.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-assets.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "opfs-storage.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "android-game-activity.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "android-native-window.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "android-egl.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "android-gles.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "android-input.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "android-input-browser.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "android-game-activity-lifecycle.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-jni.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-jni-shared-state.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-jni-monitors.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "android", "android-java-framework.mjs")));
    assert.equal(runtime.bionicSystemModule, "android/bionic-system.mjs");
    assert.equal(runtime.bionicCxxAbiModule, "android/bionic-cxx-abi.mjs");
    assert.equal(runtime.bionicFileModule, "android/bionic-files.mjs");
    assert.equal(runtime.bionicAssetModule, "android/bionic-assets.mjs");
    assert.equal(runtime.opfsStorageModule, "android/opfs-storage.mjs");
    assert.equal(runtime.androidGameActivityModule, "android/android-game-activity.mjs");
    assert.equal(runtime.androidNativeWindowModule, "android/android-native-window.mjs");
    assert.equal(runtime.androidEglModule, "android/android-egl.mjs");
    assert.equal(runtime.androidGlesModule, "android/android-gles.mjs");
    assert.equal(runtime.androidInputModule, "android/android-input.mjs");
    assert.equal(runtime.androidInputBrowserModule, "android/android-input-browser.mjs");
    assert.equal(runtime.androidGameActivityLifecycleModule, "android/android-game-activity-lifecycle.mjs");
    assert.equal(runtime.bionicJniModule, "android/bionic-jni.mjs");
    assert.equal(runtime.bionicJniSharedStateModule, "android/bionic-jni-shared-state.mjs");
    assert.equal(runtime.bionicJniMonitorsModule, "android/bionic-jni-monitors.mjs");
    assert.equal(runtime.androidJavaFrameworkModule, "android/android-java-framework.mjs");
    assert.equal(runtime.androidApiLevel, 35);
    assert.equal(runtime.bionicPthreadModule, "android/bionic-pthread.mjs");
    assert.equal(runtime.bionicHeapModule, "android/bionic-heap.mjs");
    assert.ok(await readFile(path.join(payload, "code", "android", "bionic-tls.mjs")));
    assert.equal(runtime.bionicTlsModule, "android/bionic-tls.mjs");
    assert.equal(runtime.bionicMemoryModule, "android/bionic-memory.mjs");
    assert.equal(runtime.executionRuntimeModule, "runtime/guest-execution-runtime.mjs");
    assert.equal(runtime.packageRuntimeModule, "runtime/package-runtime.mjs");
    assert.ok(await readFile(path.join(payload, "code", "elf", "reader.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "elf", "constants.mjs")));
    assert.ok(await readFile(path.join(payload, "code", "elf", "dynamic-linker.mjs")));
    assert.equal(runtime.elfDynamicLinkerModule, "elf/dynamic-linker.mjs");
    assert.ok(await readFile(path.join(payload, "code", "elf", "linker-scope.mjs")));
    assert.equal(runtime.elfLinkScopeModule, "elf/linker-scope.mjs");
    assert.ok(await readFile(path.join(payload, "code", "elf", "loader.mjs")));
    assert.equal(runtime.elfLoaderModule, "elf/loader.mjs");
    assert.ok(await readFile(path.join(payload, "code", "elf", "package-loader.mjs")));
    assert.equal(runtime.elfPackageLoaderModule, "elf/package-loader.mjs");
    assert.equal(runtime.androidResourcesRoot, "assets/android-resources/");
    assert.equal(runtime.apkManifest, "eaglerrock-apk-manifest.json");
    const status = JSON.parse(await readFile(path.join(payload, "code", "eaglerrock-boot-status.json"), "utf8"));
    assert.equal(status.bootable, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
