import test from "node:test";
import assert from "node:assert/strict";
import { initializeBionicTlsModules, registerBionicTlsImports } from "../src/android/bionic-tls.mjs";

function createHost() {
  const memory = new Uint8Array(2 * 1024 * 1024);
  let cursor = 0x20000n;
  const imports = new Map();
  const importNames = new Map();
  const registers = new BigUint64Array(31);
  const host = {
    memory,
    imports,
    importNames,
    threadPointer: 0n,
    tlsRange: null,
    tlsModules: new Map(),
    tlsSize: 0,
    allocateRuntime(size, alignment = 1) {
      const a = BigInt(alignment);
      cursor = (cursor + a - 1n) & ~(a - 1n);
      const result = cursor;
      cursor += BigInt(size);
      if (cursor >= BigInt(memory.byteLength)) throw new RangeError("test runtime arena exhausted");
      return result;
    },
    readGuest(address, length) {
      const start = Number(BigInt(address));
      if (start < 0 || length < 0 || start + length > memory.length) throw new RangeError("guest read out of bounds");
      return memory.slice(start, start + length);
    },
    writeGuest(address, bytes) {
      const start = Number(BigInt(address));
      if (start < 0 || start + bytes.length > memory.length) throw new RangeError("guest write out of bounds");
      memory.set(bytes, start);
    },
    setX(index, value) { registers[index] = BigInt.asUintN(64, BigInt(value)); },
    getX(index) { return registers[index]; },
    registerImport(address, handler, name) {
      const key = BigInt(address);
      if (imports.has(key)) throw new RangeError("duplicate import");
      imports.set(key, handler);
      importNames.set(key, name);
    },
    setTpidrEl0(value) { this.tpidrEl0 = BigInt(value); },
    getTpidrEl0() { return this.tpidrEl0; }
  };
  return host;
}

function writeTlsIndex(host, address, moduleId, offset) {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(0, BigInt(moduleId), true);
  view.setBigUint64(8, BigInt(offset), true);
  host.writeGuest(address, bytes);
}

test("allocates initialized and zero-filled PT_TLS blocks", () => {
  const host = createHost();
  host.writeGuest(0x1000n, Uint8Array.from([0x11, 0x22, 0x33, 0x44]));
  const state = initializeBionicTlsModules(host, [
    { apkEntry: "libalpha.so", tls: { moduleId: 1, templateAddress: "0x1000", fileSize: 4, memorySize: 16, alignment: 16 } },
    { apkEntry: "libbeta.so", tls: { moduleId: 2, templateAddress: "0x1000", fileSize: 0, memorySize: 32, alignment: 32 } }
  ]);
  const alpha = state.modules.get(1), beta = state.modules.get(2);
  assert.equal(state.threadPointer & 31n, 0n);
  assert.deepEqual([...host.readGuest(alpha.base, 16)], [0x11,0x22,0x33,0x44,...new Array(12).fill(0)]);
  assert.deepEqual([...host.readGuest(beta.base, 32)], new Array(32).fill(0));
});

test("resolves __tls_get_addr and rejects unknown modules and offsets", () => {
  const host = createHost();
  const state = initializeBionicTlsModules(host, [{ tls: { moduleId: 7, templateAddress: "0x1000", fileSize: 0, memorySize: 24, alignment: 8 } }]);
  const result = registerBionicTlsImports(host, [{ name: "__tls_get_addr", address: "0x90000" }], state.modules);
  assert.deepEqual(result, { registered: ["__tls_get_addr"], unhandled: [] });
  writeTlsIndex(host, 0x30000n, 7, 12);
  host.setX(0, 0x30000n);
  host.imports.get(0x90000n)(host);
  assert.equal(host.getX(0), state.modules.get(7).base + 12n);
  writeTlsIndex(host, 0x30000n, 99, 0);
  host.setX(0, 0x30000n);
  assert.throws(() => host.imports.get(0x90000n)(host), /unknown TLS module/);
  writeTlsIndex(host, 0x30000n, 7, 24);
  host.setX(0, 0x30000n);
  assert.throws(() => host.imports.get(0x90000n)(host), /offset exceeds/);
});

test("resolves AArch64 TLSDESC descriptors to offsets from TP", () => {
  const host = createHost();
  const state = initializeBionicTlsModules(host, [{ tls: {
    moduleId: 1, virtualAddress: "0x1080", staticOffset: 4096,
    templateAddress: "0x1000", fileSize: 0, memorySize: 16, alignment: 16
  } }]);
  registerBionicTlsImports(host, [{ name: "__tlsdesc_resolver", address: "0x91000" }], state.modules);
  const descriptor = new Uint8Array(16), view = new DataView(descriptor.buffer);
  view.setBigUint64(0, 0x91000n, true);
  view.setBigUint64(8, 4104n, true);
  host.writeGuest(0x31000n, descriptor);
  host.setX(0, 0x31000n);
  host.imports.get(0x91000n)(host);
  assert.equal(host.getX(0), 4104n);
  assert.equal(host.getTpidrEl0(), state.threadPointer);
});

test("rejects invalid PT_TLS sizes, duplicate IDs, and oversized layouts", () => {
  const host = createHost();
  assert.throws(() => initializeBionicTlsModules(host, [{ tls: {
    moduleId: 1, templateAddress: "0x1000", fileSize: 9, memorySize: 8, alignment: 8
  } }]), /Invalid PT_TLS/);
  assert.throws(() => initializeBionicTlsModules(host, [
    { tls: { moduleId: 1, templateAddress: "0x1000", fileSize: 0, memorySize: 8, alignment: 8 } },
    { tls: { moduleId: 1, templateAddress: "0x1000", fileSize: 0, memorySize: 8, alignment: 8 } }
  ]), /unique and nonzero/);
  assert.throws(() => initializeBionicTlsModules(host, [{ tls: {
    moduleId: 2, virtualAddress: "0x1000", templateAddress: "0x1000",
    fileSize: 0, memorySize: 256 * 1024 * 1024, alignment: 16
  } }]), /256-MiB host limit/);
  assert.equal(host.tlsRange, null);
});

test("rejects conflicting import addresses instead of replacing handlers", () => {
  const host = createHost();
  host.registerImport(0x92000n, () => {}, "different_symbol");
  assert.throws(() => registerBionicTlsImports(host,
    [{ name: "__tls_get_addr", address: "0x92000" }], new Map()), /conflicts/);
});
