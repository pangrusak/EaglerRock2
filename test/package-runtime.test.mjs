import test from "node:test";
import assert from "node:assert/strict";
import { createPackagedGuestRuntime } from "../src/runtime/package-runtime.mjs";

function uleb(value) {
  const out = [];
  do { let byte = value & 0x7f; value >>>= 7; if (value) byte |= 0x80; out.push(byte); } while (value);
  return out;
}
function name(value) {
  const bytes = [...new TextEncoder().encode(value)];
  return [...uleb(bytes.length), ...bytes];
}
function section(id, payload) { return [id, ...uleb(payload.length), ...payload]; }
function fixtureElf() {
  const bytes = new Uint8Array(256), view = new DataView(bytes.buffer);
  bytes.set([0x7f,0x45,0x4c,0x46]);
  view.setUint8(4,2); view.setUint8(5,1); view.setUint8(6,1);
  view.setUint16(16,3,true); view.setUint16(18,183,true); view.setUint32(20,1,true);
  view.setBigUint64(32,64n,true); view.setUint16(52,64,true); view.setUint16(54,56,true);
  view.setUint16(56,2,true);
  view.setUint32(64,1,true); view.setUint32(68,5,true);
  view.setBigUint64(72,0n,true); view.setBigUint64(80,0x1000n,true);
  view.setBigUint64(96,256n,true); view.setBigUint64(104,320n,true);
  view.setBigUint64(112,0x1000n,true);
  view.setUint32(120,7,true); view.setUint32(124,4,true);
  view.setBigUint64(128,192n,true); view.setBigUint64(136,0x10c0n,true);
  view.setBigUint64(152,16n,true); view.setBigUint64(160,32n,true);
  view.setBigUint64(168,16n,true);
  for (let index=0; index<16; index++) bytes[192+index]=0xa0+index;
  return bytes;
}
function emptyRunModule() {
  const bytes=[0,97,115,109,1,0,0,0];
  bytes.push(...section(1,[1,0x60,1,0x7f,0]));
  bytes.push(...section(2,[1,...name("env"),...name("memory"),2,3,16,0x80,0x80,4]));
  bytes.push(...section(3,[1,0]));
  bytes.push(...section(7,[2,...name("memory"),2,0,...name("run"),0,0]));
  const body=[0,0x20,0,0x41,0x98,0x02,0x6a,0x42,0x02,0x37,0x03,0x00,0x0b];
  bytes.push(...section(10,[1,body.length,...body]));
  return Uint8Array.from(bytes);
}

test("loads a verified runtime manifest, relocated ELF set, and dispatches a packaged WASM entry", async () => {
  const files = new Map([
    ["eaglerrock-runtime-manifest.json", new TextEncoder().encode(JSON.stringify({
      format: "eaglerrock-runtime-inputs-v1",
      sharedMemory: true,
      guestMemoryBase: "0x6ffff00000",
      dispatchManifest: "eaglerrock-dispatch-manifest.json",
      root: "lib/arm64-v8a/libfixture.so",
      libraries: [{
        apkEntry: "lib/arm64-v8a/libfixture.so",
        linkerName: "libfixture.so",
        loadBias: "0x7000000000",
        relocationsApplied: 0,
        packagedPath: "lib/libfixture.so"
      }],
      unresolvedImports: [],
      externalDependencies: [],
      importStubs: [
        { name: "__tls_get_addr", address: "0x7000003000" },
        { name: "malloc", address: "0x7000003004" },
        { name: "free", address: "0x7000003008" },
        { name: "pthread_mutex_init", address: "0x700000300c" },
        { name: "pthread_mutex_lock", address: "0x7000003010" },
        { name: "pthread_mutex_trylock", address: "0x7000003014" },
        { name: "pthread_mutex_unlock", address: "0x7000003018" },
        { name: "open", address: "0x7000003020" },
        { name: "read", address: "0x7000003024" },
        { name: "close", address: "0x7000003028" },
        { name: "AAssetManager_fromJava", address: "0x7000003060" },
        { name: "AAssetManager_open", address: "0x7000003064" },
        { name: "AAsset_read", address: "0x7000003068" },
        { name: "AAsset_getLength64", address: "0x700000306c" },
        { name: "AAsset_close", address: "0x7000003070" },
        { name: "AAssetManager_openDir", address: "0x7000003074" },
        { name: "AAssetDir_getNextFileName", address: "0x7000003078" },
        { name: "AAssetDir_close", address: "0x700000307c" }
      ]
    }))],
    ["eaglerrock-dispatch-manifest.json", new TextEncoder().encode(JSON.stringify({
      format: "eaglerrock-wasm-dispatch-v1",
      sharedMemory: true,
      batches: [{ file: "wasm/batch-000000.wasm", start: "0x7000001000", end: "0x7000001004", functions: 1 }]
    }))],
    ["lib/libfixture.so", fixtureElf()],
    ["assets/fixture.txt", new TextEncoder().encode("Bedrock!")],
    ["wasm/batch-000000.wasm", emptyRunModule()]
  ]);
  const loaded = await createPackagedGuestRuntime({
    readFile: async path => {
      const bytes = files.get(path);
      if (!bytes) throw new Error("Missing package entry: " + path);
      return bytes;
    },
    listFiles: async prefix => [...files.keys()].filter(path => path.startsWith(prefix)),
    initialMemoryPages: 16,
    maximumMemoryPages: 128,
    stackBytes: 4096,
    heapOptions: { initialChunkBytes: 4096, maximumChunkBytes: 4096, maximumHeapBytes: 8192 }
  });
  assert.equal(loaded.librarySet.root, "libfixture.so");
  await loaded.initialize();
  const jniLoad = await loaded.invokeJniOnLoad();
  assert.equal(jniLoad.called, false);
  assert.equal(loaded.jniOnLoadState, "not-exported");
  assert.ok(loaded.jniRuntime.jniEnvPointer > 0n);
  assert.ok(loaded.jniRuntime.javaVmPointer > 0n);
  assert.ok(loaded.jniHost.javaMethods.size > 0);
  const jniTablePointer = new DataView(loaded.guestMemory.readGuest(loaded.jniRuntime.jniEnvPointer, 8).buffer).getBigUint64(0, true);
  const getVersionAddress = new DataView(loaded.guestMemory.readGuest(jniTablePointer + 4n * 8n, 8).buffer).getBigUint64(0, true);
  const jniVersion = await loaded.runtime.invokeGuest(getVersionAddress, { args: [loaded.jniRuntime.jniEnvPointer] });
  assert.equal(jniVersion.x0, 0x00010006n);
  assert.equal(loaded.tls.modules.size, 1);
  const tlsModule = loaded.tls.modules.get(1);
  assert.ok(tlsModule);
  assert.deepEqual([...loaded.guestMemory.readGuest(tlsModule.base, 16)], Array.from({length:16}, (_,index)=>0xa0+index));
  assert.equal(loaded.runtime.getTpidrEl0(), loaded.tls.threadPointer);
  assert.equal(loaded.tls.threadPointer & 0xffffn, 0n);
  assert.deepEqual(loaded.bionicTlsImports.registered, ["__tls_get_addr"]);
  assert.equal(loaded.bionicMemoryImports.delegated[0].name, "__tls_get_addr");
  assert.deepEqual(loaded.bionicHeapImports.registered.map(item => item.name), ["malloc", "free"]);
  assert.deepEqual(loaded.bionicPthreadImports.registered.map(item => item.name), ["pthread_mutex_init", "pthread_mutex_lock", "pthread_mutex_trylock", "pthread_mutex_unlock"]);
  assert.deepEqual(loaded.bionicFileImports.registered.map(item => item.name), ["open", "read", "close"]);
  assert.deepEqual(loaded.bionicAssetImports.registered.map(item => item.name), [
    "AAssetManager_fromJava", "AAssetManager_open", "AAsset_read", "AAsset_getLength64",
    "AAsset_close", "AAssetManager_openDir", "AAssetDir_getNextFileName", "AAssetDir_close"
  ]);
  assert.ok(loaded.javaAssetManager > 0n && loaded.javaActivity > 0n);
  assert.equal(loaded.nativeWindowRuntime, null);
  assert.deepEqual(loaded.nativeWindowImports.registered, []);
  assert.ok(loaded.androidEglRuntime);
  assert.ok(loaded.androidGlesRuntime);
  assert.deepEqual(loaded.eglImports.registered, []);
  assert.deepEqual(loaded.glesImports.registered, []);
  assert.ok(loaded.androidInputRuntime);
  assert.deepEqual(loaded.inputImports.registered, []);
  assert.equal(loaded.inputBinding, null);
  assert.equal(loaded.gameActivityLifecycleBinding, null);
  await assert.rejects(loaded.launchGameActivity(), /browser-backed ANativeWindow/);
  assert.equal(loaded.gameActivityBootstrapAvailable, false);
  await assert.rejects(loaded.initializeGameActivity(), /JNI_OnLoad must complete before GameActivity initialization/);
  assert.equal(loaded.bionicFileSystem.statInfo("/assets/fixture.txt")?.kind, "file");
  assert.equal((await loaded.bionicFileSystem.statInfoAsync("/assets/fixture.txt", { includeSize: true }))?.size, 8);
  const tlsIndexAddress = 0x6ffff00000n + 0x2000n;
  loaded.guestMemory.mapRegion({ guestAddress: tlsIndexAddress, size: 16, permissions: "rw", name: "tls-index" });
  const mutexAddress = tlsIndexAddress + 16n;
  loaded.guestMemory.mapRegion({ guestAddress: mutexAddress, size: 16, permissions: "rw", name: "pthread-mutex" });
  assert.equal((await loaded.runtime.invokeGuest(0x700000300cn, { args: [mutexAddress] })).x0, 0n);
  assert.equal((await loaded.runtime.invokeGuest(0x7000003010n, { args: [mutexAddress] })).x0, 0n);
  assert.equal((await loaded.runtime.invokeGuest(0x7000003014n, { args: [mutexAddress] })).x0, 0n);
  assert.equal((await loaded.runtime.invokeGuest(0x7000003018n, { args: [mutexAddress] })).x0, 0n);
  assert.equal((await loaded.runtime.invokeGuest(0x7000003018n, { args: [mutexAddress] })).x0, 0n);
  const fileMemoryAddress = tlsIndexAddress + 32n;
  loaded.guestMemory.mapRegion({ guestAddress: fileMemoryAddress, size: 512, permissions: "rw", name: "file-io-test" });
  loaded.guestMemory.writeGuest(fileMemoryAddress, new TextEncoder().encode("java/lang/String\0"));
  const findClassAddress = new DataView(loaded.guestMemory.readGuest(jniTablePointer + 6n * 8n, 8).buffer).getBigUint64(0, true);
  const stringClass = await loaded.runtime.invokeGuest(findClassAddress, { args: [loaded.jniRuntime.jniEnvPointer, fileMemoryAddress] });
  assert.ok(stringClass.x0 > 0n);
  loaded.guestMemory.writeGuest(fileMemoryAddress + 64n, new TextEncoder().encode("EaglerRock2\0"));
  const newStringAddress = new DataView(loaded.guestMemory.readGuest(jniTablePointer + 167n * 8n, 8).buffer).getBigUint64(0, true);
  const javaString = await loaded.runtime.invokeGuest(newStringAddress, { args: [loaded.jniRuntime.jniEnvPointer, fileMemoryAddress + 64n] });
  assert.ok(javaString.x0 > 0n, "NewStringUTF failed: " + [...loaded.jniRuntime.exceptions.values()].map(e => e.className + ": " + e.message).join("; "));
  const utfLengthAddress = new DataView(loaded.guestMemory.readGuest(jniTablePointer + 168n * 8n, 8).buffer).getBigUint64(0, true);
  assert.equal((await loaded.runtime.invokeGuest(utfLengthAddress, { args: [loaded.jniRuntime.jniEnvPointer, javaString.x0] })).x0, 11n);
  const utfCharsAddress = new DataView(loaded.guestMemory.readGuest(jniTablePointer + 169n * 8n, 8).buffer).getBigUint64(0, true);
  const utfChars = await loaded.runtime.invokeGuest(utfCharsAddress, { args: [loaded.jniRuntime.jniEnvPointer, javaString.x0, 0n] });
  assert.equal(new TextDecoder().decode(loaded.guestMemory.readGuest(utfChars.x0, 11)), "EaglerRock2");
  loaded.guestMemory.writeGuest(fileMemoryAddress + 64n, new TextEncoder().encode("fixture.txt\0"));
  const nativeAssetManager = await loaded.runtime.invokeGuest(0x7000003060n, { args: [loaded.jniRuntime.jniEnvPointer, loaded.javaAssetManager] });
  assert.equal(nativeAssetManager.x0, loaded.assetManager.pointer);
  const asset = await loaded.runtime.invokeGuest(0x7000003064n, { args: [nativeAssetManager.x0, fileMemoryAddress + 64n, 2n] });
  assert.ok(asset.x0 > 0n);
  assert.equal((await loaded.runtime.invokeGuest(0x700000306cn, { args: [asset.x0] })).x0, 8n);
  const assetRead = await loaded.runtime.invokeGuest(0x7000003068n, { args: [asset.x0, fileMemoryAddress + 128n, 8n] });
  assert.equal(assetRead.x0, 8n);
  assert.equal(new TextDecoder().decode(loaded.guestMemory.readGuest(fileMemoryAddress + 128n, 8)), "Bedrock!");
  assert.equal((await loaded.runtime.invokeGuest(0x7000003070n, { args: [asset.x0] })).x0, 0n);
  loaded.guestMemory.writeGuest(fileMemoryAddress + 64n, new TextEncoder().encode("\0"));
  const assetDirectory = await loaded.runtime.invokeGuest(0x7000003074n, { args: [nativeAssetManager.x0, fileMemoryAddress + 64n] });
  const firstAssetName = await loaded.runtime.invokeGuest(0x7000003078n, { args: [assetDirectory.x0] });
  assert.equal(new TextDecoder().decode(loaded.guestMemory.readGuest(firstAssetName.x0, 11)), "fixture.txt");
  assert.equal((await loaded.runtime.invokeGuest(0x700000307cn, { args: [assetDirectory.x0] })).x0, 0n);
  loaded.guestMemory.writeGuest(fileMemoryAddress, new TextEncoder().encode("/assets/fixture.txt\0"));
  const opened = await loaded.runtime.invokeGuest(0x7000003020n, { args: [fileMemoryAddress, 0n, 0n] });
  assert.equal(opened.x0, 3n);
  const fileRead = await loaded.runtime.invokeGuest(0x7000003024n, { args: [opened.x0, fileMemoryAddress + 128n, 8n] });
  assert.equal(fileRead.x0, 8n);
  assert.equal(new TextDecoder().decode(loaded.guestMemory.readGuest(fileMemoryAddress + 128n, 8)), "Bedrock!");
  assert.equal((await loaded.runtime.invokeGuest(0x7000003028n, { args: [opened.x0] })).x0, 0n);
  const heapPointer = await loaded.runtime.invokeGuest(0x7000003004n, { args: [96n] });
  assert.ok(heapPointer.x0 > 0n);
  await loaded.runtime.invokeGuest(0x7000003008n, { args: [heapPointer.x0] });
  assert.equal(loaded.bionicHeap.stats().liveAllocations, 0);
  const tlsIndex = new Uint8Array(16), tlsIndexView = new DataView(tlsIndex.buffer);
  tlsIndexView.setBigUint64(0, 1n, true);
  tlsIndexView.setBigUint64(8, 4n, true);
  loaded.guestMemory.writeGuest(tlsIndexAddress, tlsIndex);
  const tlsResult = await loaded.runtime.invokeGuest(0x7000003000n, { args: [tlsIndexAddress] });
  assert.equal(tlsResult.x0, tlsModule.base + 4n);
  const result = await loaded.runtime.invokeGuest(0x7000001000n, { args: [77n] });
  assert.equal(result.x0, 77n);
  assert.equal(result.batch, 0);
  assert.ok(loaded.runtime.stack);
  loaded.close();
});

test("rejects a malformed runtime manifest before creating a guest runtime", async () => {
  await assert.rejects(createPackagedGuestRuntime({
    readFile: async () => new TextEncoder().encode("{not json")
  }), /Invalid runtime manifest JSON/);
});
