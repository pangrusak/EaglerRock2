const MIN_BLOCK = 16;
// Android's 32-bit/64-bit bionic has no 256 MiB single-allocation limit; the
// game requests ~536 MiB in one bump allocation during early init.
const MAX_ALLOCATION = 1024 * 1024 * 1024;
const DEFAULT_CHUNK = 1024 * 1024;
const PAGE_SIZE = 4096;

function asSize(value, label = "allocation size") {
  let number;
  try {
    const n = BigInt.asUintN(64, BigInt(value));
    if (n > BigInt(MAX_ALLOCATION)) throw new RangeError(label + " exceeds the Bionic heap limit");
    number = Number(n);
  } catch (error) {
    if (error instanceof RangeError) throw error;
    throw new TypeError(label + " must be an integer");
  }
  return number;
}

function alignUp(value, alignment) {
  if (!Number.isSafeInteger(alignment) || alignment < 1 || (alignment & (alignment - 1)) !== 0) {
    throw new RangeError("Bionic allocation alignment must be a power of two");
  }
  return Math.ceil(value / alignment) * alignment;
}

function safeAllocation(operation) {
  try { return operation(); }
  catch (error) { if (error instanceof RangeError) return 0n; throw error; }
}

function writeU64(host, address, value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true);
  host.writeGuest(address, bytes);
}

/**
 * A bounded first-fit Bionic heap. Chunk metadata is kept by the host, while
 * every allocation is an ordinary guest address backed by mapped shared memory.
 * Invalid/double frees are fatal rather than silently corrupting allocator state.
 */
export function createBionicHeap(host, {
  initialChunkBytes = DEFAULT_CHUNK,
  maximumChunkBytes = MAX_ALLOCATION,
  maximumHeapBytes = 1024 * 1024 * 1024
} = {}) {
  if (host == null || typeof host.allocateRuntime !== "function"
      || typeof host.readGuest !== "function" || typeof host.writeGuest !== "function") {
    throw new TypeError("An initialized guest-memory host is required");
  }
  if (!Number.isSafeInteger(initialChunkBytes) || initialChunkBytes < 4096
      || !Number.isSafeInteger(maximumChunkBytes) || maximumChunkBytes < initialChunkBytes
      || maximumChunkBytes > MAX_ALLOCATION
      || !Number.isSafeInteger(maximumHeapBytes) || maximumHeapBytes < initialChunkBytes) {
    throw new RangeError("Invalid Bionic heap limits");
  }

  const chunks = [];
  const allocations = new Map();
  let totalBytes = 0;
  let allocatedBytes = 0;
  let peakAllocatedBytes = 0;
  let allocationCount = 0;
  let freeCount = 0;
  let closed = false;

  function assertOpen() {
    if (closed) throw new Error("Bionic heap is closed");
  }

  function addChunk(minimumBytes) {
    assertOpen();
    const requested = alignUp(Math.max(initialChunkBytes, minimumBytes), PAGE_SIZE);
    if (requested > maximumChunkBytes || totalBytes + requested > maximumHeapBytes) {
      throw new RangeError("Bionic heap exhausted its configured memory budget");
    }
    const base = host.allocateRuntime(requested, PAGE_SIZE, "bionic-heap");
    const chunk = { base, size: requested, free: [{ offset: 0, size: requested }] };
    chunks.push(chunk);
    totalBytes += requested;
    return chunk;
  }

  function allocate(size, alignment = 16) {
    assertOpen();
    const requested = Math.max(MIN_BLOCK, asSize(size));
    const effectiveAlignment = Math.max(16, alignment);
    if ((effectiveAlignment & (effectiveAlignment - 1)) !== 0 || effectiveAlignment > 1_048_576) {
      throw new RangeError("Unsupported Bionic heap alignment");
    }
    const needed = alignUp(requested, 16);
    for (;;) {
      for (const chunk of chunks) {
        for (let index = 0; index < chunk.free.length; index++) {
          const block = chunk.free[index];
          const alignedOffset = alignUp(block.offset, effectiveAlignment);
          const prefix = alignedOffset - block.offset;
          if (prefix + needed > block.size) continue;
          const suffixOffset = alignedOffset + needed;
          const suffix = block.offset + block.size - suffixOffset;
          const replacement = [];
          if (prefix) replacement.push({ offset: block.offset, size: prefix });
          if (suffix) replacement.push({ offset: suffixOffset, size: suffix });
          chunk.free.splice(index, 1, ...replacement);
          const address = chunk.base + BigInt(alignedOffset);
          const record = { address, size: needed, requested, chunk, offset: alignedOffset, alignment: effectiveAlignment };
          allocations.set(address.toString(), record);
          allocatedBytes += needed;
          peakAllocatedBytes = Math.max(peakAllocatedBytes, allocatedBytes);
          allocationCount++;
          return address;
        }
      }
      const chunkSize = Math.min(maximumChunkBytes, Math.max(initialChunkBytes, alignUp(needed + effectiveAlignment, PAGE_SIZE)));
      addChunk(chunkSize);
    }
  }

  function free(address) {
    assertOpen();
    const pointer = BigInt(address);
    if (pointer === 0n) return false;
    const record = allocations.get(pointer.toString());
    if (!record) throw new RangeError("Bionic free received an unknown or already-freed pointer: 0x" + pointer.toString(16));
    allocations.delete(pointer.toString());
    allocatedBytes -= record.size;
    freeCount++;
    const list = record.chunk.free;
    list.push({ offset: record.offset, size: record.size });
    list.sort((a, b) => a.offset - b.offset);
    for (let index = 1; index < list.length;) {
      const previous = list[index - 1], current = list[index];
      if (previous.offset + previous.size === current.offset) {
        previous.size += current.size;
        list.splice(index, 1);
      } else index++;
    }
    return true;
  }

  function usableSize(address) {
    const record = allocations.get(BigInt(address).toString());
    return record ? record.size : 0;
  }

  function calloc(countValue, sizeValue) {
    const count = asSize(countValue, "calloc count");
    const size = asSize(sizeValue, "calloc element size");
    if (count !== 0 && size > Math.floor(MAX_ALLOCATION / count)) return 0n;
    const total = count * size;
    const pointer = allocate(total);
    if (total) host.writeGuest(pointer, new Uint8Array(total));
    return pointer;
  }

  function realloc(address, sizeValue) {
    const pointer = BigInt(address);
    const size = asSize(sizeValue);
    if (pointer === 0n) return allocate(size);
    if (size === 0) {
      free(pointer);
      return 0n;
    }
    const old = allocations.get(pointer.toString());
    if (!old) throw new RangeError("Bionic realloc received an unknown pointer");
    if (size <= old.size) {
      old.requested = size;
      return pointer;
    }
    const next = allocate(size, old.alignment);
    host.writeGuest(next, host.readGuest(pointer, old.requested));
    free(pointer);
    return next;
  }

  function close() {
    if (closed) return false;
    if (allocations.size !== 0) throw new Error("Cannot close Bionic heap with live guest allocations");
    closed = true;
    return true;
  }

  return Object.freeze({
    malloc: size => allocate(size),
    calloc,
    realloc,
    free,
    alignedAlloc(alignment, size) {
      const align = asSize(alignment, "aligned_alloc alignment");
      const length = asSize(size);
      if (length % align !== 0) throw new RangeError("aligned_alloc size must be a multiple of alignment");
      return allocate(length, align);
    },
    memalign: (alignment, size) => allocate(size, asSize(alignment, "memalign alignment")),
    valloc: size => allocate(size, PAGE_SIZE),
    pvalloc: size => allocate(alignUp(Math.max(1, asSize(size)), PAGE_SIZE), PAGE_SIZE),
    posixMemalign(alignment, size) {
      const align = asSize(alignment, "posix_memalign alignment");
      if (align < 8 || (align & (align - 1)) !== 0 || align % 8 !== 0) return { error: 22, pointer: 0n };
      try { return { error: 0, pointer: allocate(size, align) }; }
      catch (error) { if (error instanceof RangeError) return { error: 12, pointer: 0n }; throw error; }
    },
    mallocUsableSize: usableSize,
    stats() {
      return Object.freeze({ chunks: chunks.length, totalBytes, allocatedBytes, freeBytes: totalBytes - allocatedBytes,
        peakAllocatedBytes, liveAllocations: allocations.size, allocationCount, freeCount });
    },
    close
  });
}

/** Register the allocator ABI used by Bionic libc and common libc++ call sites. */
export function registerBionicHeapImports(runtime, heap, importStubs) {
  if (runtime == null || typeof runtime.registerImport !== "function" || heap == null) {
    throw new TypeError("A guest runtime and Bionic heap are required");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");
  const handlers = {
    malloc(guest) { guest.setX(0, safeAllocation(() => heap.malloc(asSize(guest.getX(0))))); },
    __libc_malloc(guest) { guest.setX(0, safeAllocation(() => heap.malloc(asSize(guest.getX(0))))); },
    free(guest) { heap.free(guest.getX(0)); guest.setX(0, 0n); },
    __libc_free(guest) { heap.free(guest.getX(0)); guest.setX(0, 0n); },
    calloc(guest) { guest.setX(0, safeAllocation(() => heap.calloc(guest.getX(0), guest.getX(1)))); },
    __libc_calloc(guest) { guest.setX(0, safeAllocation(() => heap.calloc(guest.getX(0), guest.getX(1)))); },
    realloc(guest) { guest.setX(0, safeAllocation(() => heap.realloc(guest.getX(0), guest.getX(1)))); },
    __libc_realloc(guest) { guest.setX(0, safeAllocation(() => heap.realloc(guest.getX(0), guest.getX(1)))); },
    aligned_alloc(guest) { guest.setX(0, safeAllocation(() => heap.alignedAlloc(asSize(guest.getX(0)), asSize(guest.getX(1))))); },
    memalign(guest) { guest.setX(0, safeAllocation(() => heap.memalign(asSize(guest.getX(0)), asSize(guest.getX(1))))); },
    valloc(guest) { guest.setX(0, safeAllocation(() => heap.valloc(asSize(guest.getX(0))))); },
    pvalloc(guest) { guest.setX(0, safeAllocation(() => heap.pvalloc(asSize(guest.getX(0))))); },
    malloc_usable_size(guest) { guest.setX(0, BigInt(heap.mallocUsableSize(guest.getX(0)))); },
    __malloc_usable_size(guest) { guest.setX(0, BigInt(heap.mallocUsableSize(guest.getX(0)))); },
    posix_memalign(guest) {
      const result = heap.posixMemalign(asSize(guest.getX(1)), asSize(guest.getX(2)));
      if (result.error === 0 && guest.getX(0) !== 0n) {
        try { writeU64(guest, guest.getX(0), result.pointer); }
        catch { guest.setX(0, 22n); return; }
      }
      guest.setX(0, BigInt(result.error));
    },
    strdup(guest) {
      const source = guest.getX(0);
      const bytes = readCString(guest, source);
      if (!bytes.terminated) throw new RangeError("strdup source exceeded the bounded C-string scan limit");
      const pointer = safeAllocation(() => heap.malloc(bytes.bytes.length + 1));
      if (pointer === 0n) { guest.setX(0, 0n); return; }
      const output = new Uint8Array(bytes.bytes.length + 1);
      output.set(bytes.bytes);
      guest.writeGuest(pointer, output);
      guest.setX(0, pointer);
    },
    __strdup(guest) { handlers.strdup(guest); },
    strndup(guest) {
      const source = guest.getX(0), maximum = asSize(guest.getX(1));
      const bytes = readCString(guest, source, maximum);
      const output = new Uint8Array(bytes.bytes.length + 1);
      output.set(bytes.bytes);
      const pointer = safeAllocation(() => heap.malloc(output.length));
      if (pointer === 0n) { guest.setX(0, 0n); return; }
      guest.writeGuest(pointer, output);
      guest.setX(0, pointer);
    },
    __strndup(guest) { handlers.strndup(guest); },
    strdup(guest) {
      const source = guest.getX(0);
      const bytes = readCString(guest, source);
      if (!bytes.terminated) throw new RangeError("strdup source exceeded the bounded C-string scan limit");
      const pointer = safeAllocation(() => heap.malloc(bytes.bytes.length + 1));
      if (pointer === 0n) { guest.setX(0, 0n); return; }
      const output = new Uint8Array(bytes.bytes.length + 1);
      output.set(bytes.bytes);
      guest.writeGuest(pointer, output);
      guest.setX(0, pointer);
    },
    __strdup(guest) { handlers.strdup(guest); }
  };
  const registered = [], unhandled = [];
  const seen = new Set();
  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || stub.address === undefined) throw new TypeError("Malformed Bionic heap import stub");
    const address = BigInt(stub.address);
    const key = address.toString(16) + ":" + stub.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const handler = handlers[stub.name];
    if (!handler) { unhandled.push({ name: stub.name, address: "0x" + address.toString(16) }); continue; }
    runtime.registerImport(address, handler, stub.name);
    registered.push({ name: stub.name, address: "0x" + address.toString(16) });
  }
  return Object.freeze({ registered: Object.freeze(registered), unhandled: Object.freeze(unhandled) });
}

function readCString(guest, address, limit = 16 * 1024 * 1024) {
  const start = BigInt(address), bytes = [];
  for (let index = 0; index < limit; index++) {
    const value = guest.readGuest(start + BigInt(index), 1)[0];
    if (value === 0) return { bytes: Uint8Array.from(bytes), terminated: true };
    bytes.push(value);
  }
  return { bytes: Uint8Array.from(bytes), terminated: false };
}
