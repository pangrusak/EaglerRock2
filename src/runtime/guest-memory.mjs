import { createReservationWindow } from "./reservation-window.mjs";

const PAGE_SIZE = 65536;
const MAX_GUEST_BYTES = 0x400000000;

function asAddress(value, label) {
  let address;
  try { address = BigInt(value); } catch { throw new TypeError("Invalid " + label + " address"); }
  if (address < 0n || address > 0xffffffffffffffffn) throw new RangeError(label + " address is outside uint64");
  return address;
}
function asSize(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_GUEST_BYTES) {
    throw new RangeError(label + " must be a positive safe integer no larger than 2 GiB");
  }
  return value;
}
function alignUp(value, alignment) {
  if (!Number.isSafeInteger(alignment) || alignment < 1 || (alignment & (alignment - 1)) !== 0) {
    throw new RangeError("Alignment must be a positive power of two");
  }
  return Math.ceil(value / alignment) * alignment;
}
function normalizePermissions(value = "rw") {
  if (typeof value !== "string" || !/^(?=.[rwx]*$)(?!.*(.).*\1)[rwx]*$/.test(value)) {
    throw new TypeError("Permissions must contain unique r, w, and/or x characters");
  }
  return value;
}

/**
 * Sparse AArch64 guest-address mapper backed by a growable WebAssembly.Memory.
 * Guest virtual addresses are uint64 values; host offsets are bounded JS numbers.
 * The mapper never assumes that a guest pointer can be used as a linear-memory offset.
 */
export function createGuestMemoryMapper({
  memory,
  initialRuntimeBytes = 0,
  maximumBytes = 1024 * 1024 * 1024,
  shared = true,
  memory64 = false,
  linearBaseGuestAddress = null,
  reservedGuestRanges = [],
  reservationWindow = false
} = {}) {
  if (!(memory instanceof WebAssembly.Memory)) throw new TypeError("A WebAssembly.Memory is required");
  if (shared && !(memory.buffer instanceof SharedArrayBuffer)) {
    throw new TypeError("Shared WebAssembly.Memory is required by the translated WASM dispatcher");
  }
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < PAGE_SIZE
      || maximumBytes > MAX_GUEST_BYTES || maximumBytes % PAGE_SIZE !== 0) {
    throw new RangeError("maximumBytes must be page-aligned and between 64 KiB and 16 GiB");
  }
  if (!Number.isSafeInteger(initialRuntimeBytes) || initialRuntimeBytes < 0
      || initialRuntimeBytes > maximumBytes) {
    throw new RangeError("initialRuntimeBytes is outside the configured memory limit");
  }
  if (memory.buffer.byteLength > maximumBytes) throw new RangeError("Existing WebAssembly.Memory exceeds maximumBytes");

  const linearBase = linearBaseGuestAddress === null ? null : asAddress(linearBaseGuestAddress, "Linear guest-memory base");
  if (!Array.isArray(reservedGuestRanges)) throw new TypeError("reservedGuestRanges must be an array");
  const reserved = reservedGuestRanges.map((range, index) => {
    const start = asAddress(range?.start, "Reserved range start");
    const end = asAddress(range?.end, "Reserved range end");
    if (end <= start) throw new RangeError("Reserved guest range " + index + " is empty or reversed");
    return { start, end };
  }).sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  for (let index = 1; index < reserved.length; index++) {
    if (reserved[index].start < reserved[index - 1].end) throw new RangeError("Reserved guest ranges overlap");
  }
  const mappings = [];
  let windowMapping = null;
  const runtimeFree = [];
  let cursor = 0;
  let runtimeCursor = 0;
  let tpidrEl0 = 0n;

  const ensureCapacity = end => {
    if (!Number.isSafeInteger(end) || end < 0 || end > maximumBytes) {
      throw new RangeError("Guest mapping exceeds the configured linear-memory limit: end=" + end
        + " maximum=" + maximumBytes + " current=" + memory.buffer.byteLength);
    }
    const current = memory.buffer.byteLength;
    if (end <= current) return;
    const pages = Math.ceil((end - current) / PAGE_SIZE);
    try { memory.grow(memory64 ? BigInt(pages) : pages); }
    catch (error) { throw new RangeError("Unable to grow guest WebAssembly memory to " + end + " bytes: " + error.message); }
    if (memory.buffer.byteLength < end) throw new RangeError("WebAssembly memory growth did not provide the requested range");
  };

  // Mappings are sorted and disjoint. The first region ending after start
  // is both the only possible container and the first possible overlap.
  function mappingIndex(start) {
    let lo = 0, hi = mappings.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (mappings[mid].guestEnd <= start) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  const findMapping = (address, size) => {
    const start = asAddress(address, "Guest");
    if (windowMapping?.contains(start)) {
      return { mapping: { permissions: "rw" }, offset: windowMapping.translate(start, size) };
    }
    const length = BigInt(size);
    const end = start + length;
    if (end > 0x10000000000000000n) throw new RangeError("Guest memory access wraps uint64");
    const mapping = mappings[mappingIndex(start)];
    if (!mapping || start < mapping.guestStart || end > mapping.guestEnd) throw new RangeError("Guest address range is not mapped: 0x" + start.toString(16) + " + " + size);
    return { mapping, offset: mapping.hostOffset + Number(start - mapping.guestStart) };
  };

  function mapRegion({ guestAddress, size, permissions = "rw", bytes = null, zeroFill = true, alignment = 16, name = "region", allocSite = null, advanceCursor = true }) {
    const guestStart = asAddress(guestAddress, name);
    const length = asSize(size, name + " size");
    const guestEnd = guestStart + BigInt(length);
    if (guestEnd > 0x10000000000000000n) throw new RangeError(name + " wraps the guest uint64 address space");
    const access = normalizePermissions(permissions);
    if (bytes !== null && !(bytes instanceof Uint8Array)) throw new TypeError(name + " initial bytes must be Uint8Array");
    if (bytes && bytes.byteLength > length) throw new RangeError(name + " initial bytes exceed mapping size");
    const index = mappingIndex(guestStart);
    const current = mappings[index];
    if (current && guestEnd > current.guestStart) {
      throw new RangeError(name + " overlaps mapped region " + current.name);
    }
    if (reserved.some(range => guestStart < range.end && guestEnd > range.start)) {
      throw new RangeError(name + " overlaps a reserved guest-address range");
    }
    const hostOffset = linearBase === null
      ? alignUp(cursor, alignment)
      : Number(guestStart >= linearBase ? guestStart - linearBase : -1n);
    if (!Number.isSafeInteger(hostOffset) || hostOffset < 0 || hostOffset % alignment !== 0) {
      throw new RangeError(name + " is outside or misaligned in the configured linear guest window");
    }
    const hostEnd = hostOffset + length;
    const existingEnd = memory.buffer.byteLength;
    ensureCapacity(hostEnd);
    // WebAssembly.grow already supplies zeroed pages. Touching the full
    // stack here would commit even the pages the guest never uses.
    if (zeroFill && existingEnd > hostOffset) {
      new Uint8Array(memory.buffer, hostOffset, Math.min(length, existingEnd - hostOffset)).fill(0);
    }
    if (bytes?.byteLength) new Uint8Array(memory.buffer, hostOffset, bytes.byteLength).set(bytes);
    const mapping = Object.freeze({ name, guestStart, guestEnd, hostOffset, size: length, permissions: access, allocSite });
    mappings.splice(index, 0, mapping);
    if (advanceCursor) cursor = Math.max(cursor, hostEnd);
    return mapping;
  }

  const runtimeAllocBy = new Map();
  const runtimeAllocOwner = new Map();

  function allocateRuntime(size, alignment = 16, name = "runtime", guestAlignment = alignment) {
    const length = asSize(size, "Runtime allocation size");
    const bucket = name.startsWith("gles-proc-") ? "gles-proc" : name;
    const entry = runtimeAllocBy.get(bucket) ?? { count: 0, liveBytes: 0, peakBytes: 0 };
    entry.count++; entry.liveBytes += length; entry.peakBytes = Math.max(entry.peakBytes, entry.liveBytes);
    runtimeAllocBy.set(bucket, entry);
    const bias = Number((linearBase ?? 0n) % BigInt(guestAlignment));
    const alignedOffset = offset => alignUp(offset + bias, guestAlignment) - bias;
    let hostOffset = linearBase === null ? -1 : takeRuntimeFreeBlock(length, guestAlignment);
    if (hostOffset < 0) hostOffset = alignedOffset(cursor);
    let guestAddress = linearBase === null
      ? 0xffff000000000000n + BigInt(hostOffset)
      : linearBase + BigInt(hostOffset);
    for (;;) {
      const guestEnd = guestAddress + BigInt(length);
      const next = mappings[mappingIndex(guestAddress)];
      const conflict = next && guestEnd > next.guestStart ? next
        : reserved.find(range => guestAddress < range.end && guestEnd > range.start);
      const windowRange = windowMapping?.reservedRange;
      const overlapsWindow = windowRange && guestAddress < windowRange.end && guestEnd > windowRange.start;
      if (!conflict && !overlapsWindow) break;
      let conflictEnd = conflict ? (conflict.guestEnd ?? conflict.end) : guestAddress;
      if (overlapsWindow && conflictEnd < windowRange.end) conflictEnd = windowRange.end;
      if (linearBase !== null) {
        hostOffset = alignedOffset(Number(conflictEnd - linearBase));
        guestAddress = linearBase + BigInt(hostOffset);
      } else {
        guestAddress = (conflictEnd + BigInt(alignment - 1)) & ~BigInt(alignment - 1);
      }
    }
    const allocSite = (globalThis.__LC_ALLOC_SITES && name === "runtime") ? (new Error().stack ?? null) : null;
    const mapping = mapRegion({ guestAddress, size: length, permissions: "rw", zeroFill: true, alignment, name, allocSite });
    runtimeCursor = Math.max(runtimeCursor, hostOffset + length);
    runtimeAllocOwner.set(mapping.guestStart, { bucket, length });
    return mapping.guestStart;
  }

  // Splits an aligned slice out of the free list, leaving any remainder available.
  function takeRuntimeFreeBlock(length, guestAlignment) {
    const bias = Number((linearBase ?? 0n) % BigInt(guestAlignment));
    for (let index = 0; index < runtimeFree.length; index++) {
      const block = runtimeFree[index];
      const aligned = alignUp(block.hostOffset + bias, guestAlignment) - bias;
      const blockEnd = block.hostOffset + block.length;
      if (aligned + length > blockEnd) continue;
      const remainder = [];
      if (aligned > block.hostOffset) remainder.push({ hostOffset: block.hostOffset, length: aligned - block.hostOffset });
      if (aligned + length < blockEnd) remainder.push({ hostOffset: aligned + length, length: blockEnd - aligned - length });
      runtimeFree.splice(index, 1, ...remainder);
      return aligned;
    }
    return -1;
  }

  function freeRuntime(guestAddress, expectedSize = undefined) {
    const address = asAddress(guestAddress, "Runtime allocation");
    const index = mappingIndex(address);
    if (mappings[index]?.guestStart !== address) return false;
    const owner = runtimeAllocOwner.get(address);
    if (!owner) return false;
    if (expectedSize !== undefined && expectedSize !== owner.length) return false;
    const [mapping] = mappings.splice(index, 1);
    runtimeAllocOwner.delete(address);
    const entry = runtimeAllocBy.get(owner.bucket);
    if (entry) entry.liveBytes -= owner.length;
    if (linearBase !== null) {
      runtimeFree.push({ hostOffset: mapping.hostOffset, length: mapping.size });
      runtimeFree.sort((a, b) => a.hostOffset - b.hostOffset);
      for (let i = runtimeFree.length - 1; i > 0; i--) {
        const previous = runtimeFree[i - 1], current = runtimeFree[i];
        if (previous.hostOffset + previous.length === current.hostOffset) {
          previous.length += current.length;
          runtimeFree.splice(i, 1);
        }
      }
    }
    return true;
  }

  function readGuest(address, size) {
    const length = asSize(size, "Read size");
    const start = asAddress(address, "Guest");
    if (windowMapping?.contains(start) && typeof windowMapping.read === "function") {
      return windowMapping.read(start, length);
    }
    const { mapping, offset } = findMapping(address, length);
    if (!mapping.permissions.includes("r")) throw new RangeError("Guest mapping is not readable: " + mapping.name);
    return new Uint8Array(memory.buffer, offset, length).slice();
  }
  function writeGuest(address, bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Guest writes require Uint8Array data");
    const length = asSize(bytes.byteLength, "Write size");
    const start = asAddress(address, "Guest");
    if (windowMapping?.contains(start) && typeof windowMapping.write === "function") {
      windowMapping.write(start, bytes);
      return;
    }
    const { mapping, offset } = findMapping(address, length);
    if (!mapping.permissions.includes("w")) throw new RangeError("Guest mapping is not writable: " + mapping.name);
    new Uint8Array(memory.buffer, offset, length).set(bytes);
  }
  function guestToOffset(address, size = 1) {
    const { offset } = findMapping(address, asSize(size, "Address translation size"));
    return offset;
  }

  function mapElfImage(elf, fileBytes, { loadBias = 0n, name = "elf-image" } = {}) {
    if (!elf || !Array.isArray(elf.loadSegments) || !(fileBytes instanceof Uint8Array)) {
      throw new TypeError("mapElfImage requires parseElf64 metadata and ELF file bytes");
    }
    if (elf.loadSegments.length === 0) throw new RangeError("ELF contains no PT_LOAD segments");
    const bias = asAddress(loadBias, "ELF load bias");
    const first = Math.min(...elf.loadSegments.map(segment => segment.virtualAddress));
    const last = Math.max(...elf.loadSegments.map(segment => segment.virtualAddress + segment.memorySize));
    if (!Number.isSafeInteger(last) || last <= first) throw new RangeError("ELF PT_LOAD address span is invalid");
    const segmentPermissions = [];
    for (const segment of elf.loadSegments) {
      const start = segment.virtualAddress - first;
      const fileEnd = segment.fileOffset + segment.fileSize;
      if (fileEnd > fileBytes.byteLength) throw new RangeError("ELF PT_LOAD bytes exceed the source file");
      segmentPermissions.push({ start, end: start + segment.memorySize, flags: segment.flags });
    }
    // The image is mapped with the union of PT_LOAD permissions. Segment-specific
    // permission enforcement is exposed separately for the future mprotect adapter.
    const flags = elf.loadSegments.reduce((value, segment) => value | segment.flags, 0);
    const permissions = (flags & 4 ? "r" : "") + (flags & 2 ? "w" : "") + (flags & 1 ? "x" : "");
    const mapping = mapRegion({
      guestAddress: bias + BigInt(first), size: last - first,
      permissions: permissions || "r", zeroFill: true, name
    });
    const image = new Uint8Array(memory.buffer, mapping.hostOffset, mapping.size);
    for (const segment of elf.loadSegments) {
      image.set(fileBytes.subarray(segment.fileOffset, segment.fileOffset + segment.fileSize),
        segment.virtualAddress - first);
    }
    return Object.freeze({ ...mapping, loadBias: bias, virtualStart: BigInt(first), virtualEnd: BigInt(last), segments: Object.freeze(segmentPermissions) });
  }

  if (initialRuntimeBytes > 0) {
    ensureCapacity(alignUp(initialRuntimeBytes, PAGE_SIZE));
    runtimeCursor = 0;
  }

  const mapper = Object.freeze({
    memory,
    get reservationWindow() { return windowMapping; },
    mapRegion,
    mapElfImage,
    allocateRuntime,
    freeRuntime,
    ensureGuestPage(address) {
      if (typeof windowMapping?.ensureGuestPage !== "function") {
        throw new RangeError("Sparse guest pages are not enabled");
      }
      return windowMapping.ensureGuestPage(address);
    },
    readGuest,
    writeGuest,
    guestToOffset,
    setTpidrEl0(value) { tpidrEl0 = asAddress(value, "TPIDR_EL0"); },
    getTpidrEl0() { return tpidrEl0; },
    get mappings() { return mappings.slice(); },
    get linearBaseGuestAddress() { return linearBase; },
    get reservedGuestRanges() { return reserved.map(range => ({ ...range })); },
    get usedBytes() { return cursor; },
    get runtimeBytes() { return runtimeCursor; },
    // Per-caller breakdown of runtime allocations, biggest first: tells which
    // subsystem is growing linear memory when the budget runs out.
    get runtimeAllocationStats() {
      return [...runtimeAllocBy.entries()].map(([name, e]) => ({ name, count: e.count, liveBytes: e.liveBytes, peakBytes: e.peakBytes }))
        .sort((a, b) => b.liveBytes - a.liveBytes);
    },
    get capacityBytes() { return memory.buffer.byteLength }
  });
  if (reservationWindow) windowMapping = createReservationWindow(mapper, { memory64 });
  return mapper;
}
