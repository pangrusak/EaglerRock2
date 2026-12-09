import test from "node:test";
import assert from "node:assert/strict";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";
import { parseElf64 } from "../src/elf/reader.mjs";
import { ELF } from "../src/elf/constants.mjs";

function sharedMemory(pages = 1, maximum = 16) {
  return new WebAssembly.Memory({ initial: pages, maximum, shared: true });
}
function elfFixture() {
  const bytes = new Uint8Array(128), view = new DataView(bytes.buffer);
  bytes.set(ELF.MAGIC);
  view.setUint8(4, 2); view.setUint8(5, 1); view.setUint8(6, 1);
  view.setUint16(16, ELF.ET_DYN, true); view.setUint16(18, ELF.EM_AARCH64, true);
  view.setUint32(20, 1, true); view.setBigUint64(32, 64n, true);
  view.setUint16(52, 64, true); view.setUint16(54, 56, true); view.setUint16(56, 1, true);
  view.setUint32(64, ELF.PT_LOAD, true); view.setUint32(68, ELF.PF_R | ELF.PF_X, true);
  view.setBigUint64(72, 0n, true); view.setBigUint64(80, 0x1000n, true);
  view.setBigUint64(96, 128n, true); view.setBigUint64(104, 192n, true);
  view.setBigUint64(112, 0x1000n, true);
  bytes[0x7f] = 0xaa;
  return bytes;
}

test("maps 64-bit guest addresses independently of linear-memory offsets", () => {
  const mapper = createGuestMemoryMapper({ memory: sharedMemory() });
  const mapping = mapper.mapRegion({ guestAddress: 0x7000000000n, size: 32, permissions: "rw", name: "heap" });
  assert.equal(mapping.hostOffset, 0);
  mapper.writeGuest(0x7000000004n, new Uint8Array([1, 2, 3]));
  assert.deepEqual([...mapper.readGuest(0x7000000004n, 3)], [1, 2, 3]);
  assert.equal(mapper.guestToOffset(0x7000000004n), 4);
});

test("rejects unmapped, overflowing, overlapping and permission-violating accesses", () => {
  const mapper = createGuestMemoryMapper({ memory: sharedMemory() });
  mapper.mapRegion({ guestAddress: 0x1000n, size: 16, permissions: "r", name: "readonly" });
  assert.throws(() => mapper.writeGuest(0x1000n, new Uint8Array([1])), /not writable/);
  assert.throws(() => mapper.readGuest(0x2000n, 1), /not mapped/);
  assert.throws(() => mapper.mapRegion({ guestAddress: 0x1008n, size: 16 }), /overlaps/);
  assert.throws(() => mapper.readGuest(0xffffffffffffffffn, 2), /wraps uint64|not mapped/);
});

test("grows shared memory within a hard configured maximum", () => {
  const memory = sharedMemory(1, 4);
  const mapper = createGuestMemoryMapper({ memory, maximumBytes: 4 * 65536, initialRuntimeBytes: 0 });
  mapper.mapRegion({ guestAddress: 0x4000000000n, size: 4 * 65536, permissions: "rw" });
  assert.equal(memory.buffer.byteLength, 4 * 65536);
  assert.throws(() => mapper.mapRegion({ guestAddress: 0x5000000000n, size: 65536 }), /limit/);
});

test("allocates aligned runtime ranges and stores TPIDR_EL0", () => {
  const mapper = createGuestMemoryMapper({ memory: sharedMemory() });
  const address = mapper.allocateRuntime(256, 64, "bionic-tls");
  assert.equal(address & 63n, 0n);
  mapper.writeGuest(address, new Uint8Array([9]));
  assert.equal(mapper.readGuest(address, 1)[0], 9);
  mapper.setTpidrEl0(address);
  assert.equal(mapper.getTpidrEl0(), address);
});

test("maps ELF PT_LOAD bytes and zero-fills BSS", () => {
  const bytes = elfFixture();
  const elf = parseElf64(bytes);
  const mapper = createGuestMemoryMapper({ memory: sharedMemory() });
  const mapping = mapper.mapElfImage(elf, bytes, { loadBias: 0x7000000000n, name: "libfixture.so" });
  assert.equal(mapping.guestStart, 0x7000001000n);
  assert.equal(mapper.readGuest(0x700000107fn, 1)[0], 0xaa);
  assert.deepEqual([...mapper.readGuest(0x7000001080n, 8)], [0, 0, 0, 0, 0, 0, 0, 0]);
});

test("requires shared memory for the dispatcher-compatible configuration", () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
  assert.throws(() => createGuestMemoryMapper({ memory }), /Shared WebAssembly.Memory/);
});

test("maps guest addresses to exact linear-memory offsets when a guest base is configured", () => {
  const base = 0x6ffff00000n;
  const memory = sharedMemory(2, 16);
  const mapper = createGuestMemoryMapper({
    memory,
    maximumBytes: 16 * 65536,
    linearBaseGuestAddress: base
  });
  const mapping = mapper.mapRegion({
    guestAddress: base + 0x10000n,
    size: 32,
    permissions: "rw",
    name: "linear-image"
  });
  assert.equal(mapping.hostOffset, 0x10000);
  assert.equal(mapper.guestToOffset(base + 0x10008n), 0x10008);
  mapper.writeGuest(base + 0x10008n, new Uint8Array([7, 8]));
  assert.deepEqual([...new Uint8Array(memory.buffer, 0x10008, 2)], [7, 8]);
  assert.throws(() => mapper.mapRegion({
    guestAddress: base - 16n,
    size: 16,
    name: "below-window"
  }), /outside or misaligned/);
});

test("runtime allocations skip reserved import-stub address ranges", () => {
  const base = 0x6ffff00000n;
  const mapper = createGuestMemoryMapper({
    memory: sharedMemory(2, 16),
    maximumBytes: 16 * 65536,
    linearBaseGuestAddress: base,
    reservedGuestRanges: [{ start: base + 0xf000n, end: base + 0x11000n }]
  });
  const first = mapper.allocateRuntime(0xf000, 16, "runtime-prefix");
  const second = mapper.allocateRuntime(0x2000, 16, "runtime-after-reservation");
  assert.equal(first, base);
  assert.equal(second, base + 0x11000n);
  assert.throws(() => mapper.mapRegion({
    guestAddress: base + 0xf000n,
    size: 16,
    name: "reserved-import"
  }), /reserved guest-address range/);
});
