import test from "node:test";
import assert from "node:assert/strict";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";
import { createBionicHeap, registerBionicHeapImports } from "../src/android/bionic-heap.mjs";

function host() {
  const memory = new WebAssembly.Memory({ initial: 16, maximum: 128, shared: true });
  const mapper = createGuestMemoryMapper({
    memory, maximumBytes: 128 * 65536, shared: true,
    linearBaseGuestAddress: 0x6ffff00000n
  });
  return mapper;
}

test("Bionic heap allocates, frees, coalesces, and reuses guest ranges", () => {
  const mapper = host(), heap = createBionicHeap(mapper, { initialChunkBytes: 4096, maximumHeapBytes: 16384 });
  const a = heap.malloc(128), b = heap.malloc(256), c = heap.malloc(64);
  assert.equal(heap.stats().liveAllocations, 3);
  heap.free(b); heap.free(a);
  const merged = heap.malloc(320);
  assert.equal(merged, a);
  heap.free(merged); heap.free(c);
  assert.equal(heap.stats().allocatedBytes, 0);
  assert.equal(heap.stats().freeBytes, heap.stats().totalBytes);
});

test("calloc zeroes memory and realloc preserves bytes while growing", () => {
  const mapper = host(), heap = createBionicHeap(mapper, { initialChunkBytes: 4096 });
  const zeroed = heap.calloc(16, 4);
  assert.deepEqual([...mapper.readGuest(zeroed, 64)], Array(64).fill(0));
  mapper.writeGuest(zeroed, new Uint8Array([1,2,3,4]));
  const grown = heap.realloc(zeroed, 8192);
  assert.notEqual(grown, zeroed);
  assert.deepEqual([...mapper.readGuest(grown, 4)], [1,2,3,4]);
  assert.equal(heap.mallocUsableSize(zeroed), 0);
  heap.free(grown);
});

test("alignment APIs honor requested alignment and posix_memalign reports EINVAL", () => {
  const mapper = host(), heap = createBionicHeap(mapper, { initialChunkBytes: 8192 });
  for (const alignment of [16, 64, 4096]) {
    const pointer = heap.memalign(alignment, 100);
    assert.equal(pointer % BigInt(alignment), 0n);
    heap.free(pointer);
  }
  assert.equal(heap.posixMemalign(24, 128).error, 22);
  const aligned = heap.posixMemalign(64, 128);
  assert.equal(aligned.error, 0);
  assert.equal(aligned.pointer % 64n, 0n);
  heap.free(aligned.pointer);
});

test("rejects double free, invalid pointers, and allocator budget exhaustion", () => {
  const mapper = host(), heap = createBionicHeap(mapper, { initialChunkBytes: 4096, maximumChunkBytes: 4096, maximumHeapBytes: 4096 });
  const pointer = heap.malloc(64);
  assert.throws(() => heap.free(pointer + 8n), /unknown or already-freed/);
  heap.free(pointer);
  assert.throws(() => heap.free(pointer), /unknown or already-freed/);
  const whole = heap.malloc(4000);
  assert.throws(() => heap.malloc(128), /exhausted/);
  heap.free(whole);
});

test("registers allocator imports and executes malloc/free/calloc through guest stubs", async () => {
  const mapper = host(), heap = createBionicHeap(mapper, { initialChunkBytes: 4096 });
  const stubs = [
    { name: "malloc", address: "0x7000003000" },
    { name: "free", address: "0x7000003004" },
    { name: "calloc", address: "0x7000003008" }
  ];
  const imports = new Map();
  const runtime = {
    registerImport(address, handler) { imports.set(BigInt(address), handler); }
  };
  const guest = {
    x: [0n,0n,0n,0n],
    getX(index) { return this.x[index]; },
    setX(index, value) { this.x[index] = BigInt(value); },
    readGuest: mapper.readGuest,
    writeGuest: mapper.writeGuest
  };
  const report = registerBionicHeapImports(runtime, heap, stubs);
  assert.equal(report.registered.length, 3);
  guest.x = [64n,0n,0n,0n];
  imports.get(0x7000003000n)(guest);
  const pointer = guest.x[0];
  assert.ok(pointer > 0n);
  guest.x = [pointer,0n,0n,0n];
  imports.get(0x7000003004n)(guest);
  assert.equal(guest.x[0], 0n);
  guest.x = [4n,8n,0n,0n];
  imports.get(0x7000003008n)(guest);
  assert.deepEqual([...mapper.readGuest(guest.x[0], 32)], Array(32).fill(0));
  heap.free(guest.x[0]);
});
