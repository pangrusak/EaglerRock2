import test from "node:test";
import assert from "node:assert/strict";
import { createGuestExecutionRuntime } from "../src/runtime/guest-execution-runtime.mjs";

function uleb(value) {
  const out = [];
  do { let byte = value & 0x7f; value >>>= 7; if (value) byte |= 0x80; out.push(byte); } while (value);
  return out;
}
function wasmName(value) {
  const bytes = [...new TextEncoder().encode(value)];
  return [...uleb(bytes.length), ...bytes];
}
function section(id, payload) { return [id, ...uleb(payload.length), ...payload]; }
function emptyRunModule() {
  const bytes = [0,97,115,109,1,0,0,0];
  bytes.push(...section(1,[1,0x60,1,0x7f,0]));
  bytes.push(...section(2,[1,...wasmName("env"),...wasmName("memory"),2,3,16,0x80,0x80,4]));
  bytes.push(...section(3,[1,0]));
  bytes.push(...section(7,[2,...wasmName("memory"),2,0,...wasmName("run"),0,0]));
  const body = [0,0x20,0,0x41,0x98,0x02,0x6a,0x42,0x02,0x37,0x03,0x00,0x0b];
  bytes.push(...section(10,[1,body.length,...body]));
  return Uint8Array.from(bytes);
}

const manifest = {
  format: "eaglerrock-wasm-dispatch-v1",
  sharedMemory: true,
  batches: [{ file: "batch-000000.wasm", start: "0x7000001000", end: "0x7000001004", functions: 1 }]
};

test("creates shared guest memory and rejects an entrypoint without translated code", async () => {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 2,
    maximumMemoryPages: 16,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: manifest,
    loadBytes: async () => emptyRunModule()
  });
  assert.ok(runtime.memory.buffer instanceof SharedArrayBuffer);
  assert.equal(runtime.stateGuestAddress, 0x7000000000n);
  await assert.rejects(runtime.invokeGuest(0x7000002000n), /reason=unmapped-pc/);
  assert.equal(runtime.stats().invocations, 0);
  assert.equal(runtime.close(), true);
  assert.throws(() => runtime.readRegister(0), /outside shared|closed/);
});

test("dispatches one translated guest function with its AArch64 argument state", async () => {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 16,
    maximumMemoryPages: 16,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: manifest,
    loadBytes: async () => emptyRunModule()
  });
  const result = await runtime.invokeGuest(0x7000001000n, { args: [123n, 456n] });
  assert.equal(result.x0, 123n);
  assert.equal(result.x1, 456n);
  assert.equal(result.entrypoint, 0x7000001000n);
  assert.equal(result.batch, 0);
  assert.equal(runtime.stats().invocations, 1);
  runtime.close();
});

test("validates AArch64 argument count and register bounds", () => {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 2,
    maximumMemoryPages: 16,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: manifest,
    loadBytes: async () => emptyRunModule()
  });
  assert.throws(() => runtime.writeRegister(31, 1n), /index must be 0 through 30/);
  assert.throws(() => runtime.writeRegister(0, -1n), /outside uint64/);
  return assert.rejects(runtime.invokeGuest(0x7000001000n, { args: Array(9).fill(0n) }), /at most eight/);
});

test("dispatches a registered synchronous host import through the guest ABI", async () => {
  const address = 0x7000003000n;
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 2,
    maximumMemoryPages: 16,
    guestMemoryBase: 0x7000000000n,
    importStubs: [{ name: "test_import", address: "0x7000003000" }],
    dispatchManifest: manifest,
    loadBytes: async () => emptyRunModule()
  });
  runtime.registerImport(address, guest => {
    guest.setX(0, guest.getX(0) + 1n);
  }, "test_import");
  const result = await runtime.invokeGuest(address, { args: [40n] });
  assert.equal(result.x0, 41n);
  assert.equal(runtime.stats().registeredImports, 1);
  runtime.close();
});
