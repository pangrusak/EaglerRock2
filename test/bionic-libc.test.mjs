import test from "node:test";
import assert from "node:assert/strict";
import { registerBionicLibcImports } from "../src/android/bionic-libc.mjs";

function createPhdr(overrides) {
  return { type: 1, flags: 5, fileOffset: 0, virtualAddress: 0, fileSize: 0, memorySize: 0, alignment: 0x1000, ...overrides };
}

test("dl_iterate_phdr exposes loaded DSOs with load biases, program headers and names", async () => {
  let imported = null;
  const runtime = {
    registerImport(address, handler, name) { if (name === "dl_iterate_phdr") imported = handler; },
    guestMemory: {
      allocateRuntime(size) { return 0x100000n + BigInt(size); },
      freeRuntime() { return true; }
    }
  };
  const librarySet = {
    initializationOrder: [
      { external: true, soname: "libc.so" },
      { external: false, soname: "libminecraftpe.so", loadBias: 0x7000000000n, tlsModuleId: 1, programHeaders: [createPhdr({ type: 6, virtualAddress: 0x1234 })] },
      { external: false, soname: "libc++_shared.so", loadBias: 0x70155c4000n, tlsModuleId: 0, programHeaders: [
        createPhdr({ type: 4, fileOffset: 0x988a0, virtualAddress: 0x9c8a0, fileSize: 0x8eff8, memorySize: 0x8eff8 })
      ] }
    ]
  };
  registerBionicLibcImports(runtime, [{ name: "dl_iterate_phdr", address: "0x1000" }], { librarySet });
  assert.equal(typeof imported, "function");

  const seen = [];
  const freed = [];
  const writes = new Map();
  runtime.guestMemory.freeRuntime = (address) => { freed.push(address); return true; };
  const guest = {
    getX(index) { return index === 0 ? 0x555000n : 0x777n; },
    setX(index, value) { this.result = value; },
    writeGuest(address, bytes) {
      const existing = writes.get(address);
      if (existing && existing.length >= bytes.length) existing.set(bytes);
      else writes.set(address, Uint8Array.from(bytes));
    },
    async callGuestFunction(callback, args) {
      const info = writes.get(args[0]);
      const view = new DataView(info.buffer, info.byteOffset, info.byteLength);
      const nameOffset = Number(view.getBigUint64(8, true) - args[0]);
      let end = nameOffset;
      while (info[end] !== 0) end++;
      const name = new TextDecoder().decode(info.subarray(nameOffset, end));
      const phnum = view.getUint16(24, true);
      const phdrOffset = Number(view.getBigUint64(16, true) - args[0]);
      const phdrView = new DataView(info.buffer, info.byteOffset + phdrOffset);
      seen.push({
        bias: view.getBigUint64(0, true),
        name,
        phdrCount: phnum,
        firstType: phdrView.getUint32(0, true),
        firstVaddr: phdrView.getBigUint64(16, true)
      });
      return { x0: seen.length === 1 ? 0n : 1n };
    }
  };
  await imported(guest);
  assert.equal(seen.length, 2, "iteration stops when the callback returns nonzero");
  assert.equal(guest.result, 1n);
  assert.equal(freed.length, 2);
  assert.deepEqual(seen, [
    { bias: 0x7000000000n, name: "libminecraftpe.so", phdrCount: 1, firstType: 6, firstVaddr: 0x1234n },
    { bias: 0x70155c4000n, name: "libc++_shared.so", phdrCount: 1, firstType: 4, firstVaddr: 0x9c8a0n }
  ]);
});
