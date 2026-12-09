import test from "node:test";
import assert from "node:assert/strict";
import { createGuestExecutionRuntime } from "../src/runtime/guest-execution-runtime.mjs";
import { registerBionicMemoryImports } from "../src/android/bionic-memory.mjs";

const dispatchManifest = {
  format: "eaglerrock-wasm-dispatch-v1",
  sharedMemory: true,
  batches: [{ file: "unused.wasm", start: "0x7000001000", end: "0x7000001004", functions: 1 }]
};

function setup(stubs) {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 16,
    maximumMemoryPages: 16,
    guestMemoryBase: 0x7000000000n,
    stackBytes: 4096,
    importStubs: stubs,
    dispatchManifest,
    loadBytes: async () => new Uint8Array()
  });
  const address = 0x7000010000n;
  runtime.guestMemory.mapRegion({ guestAddress: address, size: 512, permissions: "rw", name: "bionic-test-memory" });
  const report = registerBionicMemoryImports(runtime, stubs);
  return { runtime, address, report };
}

test("registers known memory imports and reports unsupported symbols", () => {
  const stubs = [
    { name: "memcpy", address: "0x7000003000" },
    { name: "strlen", address: "0x7000003004" },
    { name: "pthread_create", address: "0x7000003008" }
  ];
  const { runtime, report } = setup(stubs);
  assert.equal(report.registered.length, 2);
  assert.equal(report.unhandled[0].name, "pthread_create");
  runtime.close();
});

test("executes memcpy, memset, and strlen through guest import stubs", async () => {
  const stubs = [
    { name: "memcpy", address: "0x7000003000" },
    { name: "memset", address: "0x7000003004" },
    { name: "strlen", address: "0x7000003008" },
    { name: "memcmp", address: "0x700000300c" }
  ];
  const { runtime, address } = setup(stubs);
  runtime.guestMemory.writeGuest(address + 64n, new TextEncoder().encode("Bedrock\0"));
  await runtime.invokeGuest(0x7000003000n, { args: [address, address + 64n, 8n] });
  assert.deepEqual([...runtime.guestMemory.readGuest(address, 8)], [...new TextEncoder().encode("Bedrock\0")]);
  await runtime.invokeGuest(0x7000003004n, { args: [address + 128n, 0x41n, 4n] });
  assert.deepEqual([...runtime.guestMemory.readGuest(address + 128n, 4)], [65,65,65,65]);
  runtime.guestMemory.writeGuest(address + 200n, new TextEncoder().encode("runtime\0"));
  const length = await runtime.invokeGuest(0x7000003008n, { args: [address + 200n] });
  assert.equal(length.x0, 7n);
  runtime.guestMemory.writeGuest(address + 256n, new Uint8Array([1,0,3]));
  runtime.guestMemory.writeGuest(address + 264n, new Uint8Array([1,0,4]));
  const comparison = await runtime.invokeGuest(0x700000300cn, { args: [address + 256n, address + 264n, 3n] });
  assert.equal(comparison.x0, 0xffffffffffffffffn);
  runtime.close();
});

test("fails loudly on out-of-range guest pointers and fortified overflows", async () => {
  const stubs = [
    { name: "memcpy", address: "0x7000003000" },
    { name: "__memcpy_chk", address: "0x7000003004" }
  ];
  const { runtime, address } = setup(stubs);
  await assert.rejects(runtime.invokeGuest(0x7000003000n, { args: [address + 500n, address, 32n] }), /not mapped/);
  await assert.rejects(runtime.invokeGuest(0x7000003004n, { args: [address, address + 64n, 16n, 8n] }), /destination overflow/);
  runtime.close();
});

test("fortified string imports enforce object bounds before reading or writing", async () => {
  const stubs = [
    { name: "__strcat_chk", address: "0x7000003000" },
    { name: "__strlen_chk", address: "0x7000003004" }
  ];
  const { runtime, address } = setup(stubs);
  runtime.guestMemory.writeGuest(address + 16n, new TextEncoder().encode("Hi\0"));
  runtime.guestMemory.writeGuest(address + 32n, new TextEncoder().encode(" there\0"));
  await runtime.invokeGuest(0x7000003000n, { args: [address + 16n, address + 32n, 16n] });
  assert.deepEqual([...runtime.guestMemory.readGuest(address + 16n, 9)], [...new TextEncoder().encode("Hi there\0")]);
  runtime.guestMemory.writeGuest(address + 511n, new Uint8Array([88]));
  await assert.rejects(runtime.invokeGuest(0x7000003004n, { args: [address + 511n, 1n] }), /object-size overflow/);
  runtime.close();
});
