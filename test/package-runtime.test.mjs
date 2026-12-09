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
  view.setBigUint64(128,128n,true); view.setBigUint64(136,0x1080n,true);
  view.setBigUint64(152,16n,true); view.setBigUint64(160,32n,true);
  view.setBigUint64(168,16n,true);
  for (let index=0; index<16; index++) bytes[128+index]=0xa0+index;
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
    ["code/eaglerrock-runtime-manifest.json", new TextEncoder().encode(JSON.stringify({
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
      importStubs: []
    }))],
    ["code/eaglerrock-dispatch-manifest.json", new TextEncoder().encode(JSON.stringify({
      format: "eaglerrock-wasm-dispatch-v1",
      sharedMemory: true,
      batches: [{ file: "wasm/batch-000000.wasm", start: "0x7000001000", end: "0x7000001004", functions: 1 }]
    }))],
    ["lib/libfixture.so", fixtureElf()],
    ["code/wasm/batch-000000.wasm", emptyRunModule()]
  ]);
  const loaded = await createPackagedGuestRuntime({
    readFile: async path => {
      const bytes = files.get(path);
      if (!bytes) throw new Error("Missing package entry: " + path);
      return bytes;
    },
    initialMemoryPages: 16,
    maximumMemoryPages: 32,
    stackBytes: 4096
  });
  assert.equal(loaded.librarySet.root, "libfixture.so");
  assert.equal(loaded.tls.modules.size, 1);
  const tlsModule = loaded.tls.modules.get(1);
  assert.ok(tlsModule);
  assert.deepEqual([...loaded.guestMemory.readGuest(tlsModule.base, 16)], Array.from({length:16}, (_,index)=>0xa0+index));
  assert.equal(loaded.runtime.getTpidrEl0(), loaded.tls.threadPointer);
  assert.equal(loaded.tls.threadPointer & 0xffffn, 0n);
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
