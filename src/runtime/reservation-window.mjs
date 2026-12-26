// One 4 GiB aligned reservation in the Android guest address space. The
// 64 KiB page table occupies 256 KiB below the first ELF image. Its entries
// are linear memory offsets, shared by the WASM and host memory paths.
export const WINDOW_START = 0x70ffff00000n;
export const WINDOW_SIZE = 0x100000000;
export const TABLE_OFFSET = 0x80000;
export const PAGE_BYTES = 65536;
const PAGE_COUNT = WINDOW_SIZE / PAGE_BYTES;
const UNMAPPED = 0x80000000;
const LINEAR_TABLE_OFFSET = 0x1000;
const LINEAR_WINDOW_START_OFFSET = 0x10000000000n;
// Large allocator reservations are virtual-only and can span terabytes. Keep
// enough headroom that MAP_NORESERVE never falls through to linear allocation.
const LINEAR_WINDOW_SIZE = 0x40000000000n;
const LINEAR_WINDOW_START = 0x6ffff00000n + LINEAR_WINDOW_START_OFFSET;
const LINEAR_WINDOW_END = LINEAR_WINDOW_START + LINEAR_WINDOW_SIZE;
const LINEAR_BOTTOM_SHIFT = 26n;
const LINEAR_BOTTOM_SIZE = 0x4000000n;
const LINEAR_BOTTOM_ENTRIES = 1024;
const LINEAR_TOP_ENTRIES = Number(LINEAR_WINDOW_SIZE / LINEAR_BOTTOM_SIZE);
const LINEAR_UNMAPPED = 0xffffffffffffffffn;

export function createReservationWindow(mapper, { memory64 = false } = {}) {
  const base = mapper.linearBaseGuestAddress;
  if (base !== 0x6ffff00000n) throw new RangeError("Incompatible reservation window layout");
  if (memory64) return createLinearReservationWindow(mapper, base);
  mapper.mapRegion({ guestAddress: base + BigInt(TABLE_OFFSET), size: PAGE_COUNT * 4,
    permissions: "r", name: "reservation-page-table" });
  const table = new Uint32Array(mapper.memory.buffer, TABLE_OFFSET, PAGE_COUNT);
  table.fill(UNMAPPED);
  let reserved = false;
  function contains(address) {
    return address >= WINDOW_START && address < WINDOW_START + BigInt(WINDOW_SIZE);
  }
  function commit(address, length) {
    if (!reserved || !contains(address) || length <= 0) return false;
    const start = Number(address - WINDOW_START);
    if (start + length > WINDOW_SIZE) return false;
    const end = Math.ceil((start + length) / PAGE_BYTES);
    for (let page = Math.floor(start / PAGE_BYTES); page < end;) {
      if (table[page] !== UNMAPPED) { page++; continue; }
      const first = page;
      while (page < end && table[page] === UNMAPPED) page++;
      const bytes = (page - first) * PAGE_BYTES;
      const ptr = mapper.allocateRuntime(bytes, PAGE_BYTES, "reservation-pages");
      const offset = mapper.guestToOffset(ptr, bytes);
      for (let i = first; i < page; i++) table[i] = offset + (i - first) * PAGE_BYTES;
    }
    return true;
  }
  function translate(address, size) {
    const relative = Number(address - WINDOW_START);
    const first = Math.floor(relative / PAGE_BYTES);
    const offset = table[first];
    if (offset === UNMAPPED || relative + size > WINDOW_SIZE) {
      throw new RangeError("Uncommitted guest reservation page");
    }
    for (let i = first + 1; i * PAGE_BYTES < relative + size; i++) {
      if (table[i] !== offset + (i - first) * PAGE_BYTES) {
        throw new RangeError("Noncontiguous guest reservation access");
      }
    }
    return offset + relative % PAGE_BYTES;
  }
  return {
    contains, commit, translate,
    get reservedRange() { return reserved ? { start: WINDOW_START, end: WINDOW_START + BigInt(WINDOW_SIZE) } : null; },
    release(address, length) {
      return reserved && contains(address) && Number.isSafeInteger(length) && length > 0
        && address + BigInt(length) <= WINDOW_START + BigInt(WINDOW_SIZE);
    },
    reserve(length) {
      // Aligned allocators can over-reserve, then unmap unused padding.
      if (reserved || length < WINDOW_SIZE || length > 2 * WINDOW_SIZE) return null;
      reserved = true;
      return WINDOW_START;
    }
  };
}

function createLinearReservationWindow(mapper, base) {
  const start = base + LINEAR_WINDOW_START_OFFSET;
  const end = start + LINEAR_WINDOW_SIZE;
  mapper.mapRegion({ guestAddress: base + BigInt(LINEAR_TABLE_OFFSET),
    size: LINEAR_TOP_ENTRIES * 8, permissions: "rw", name: "reservation-page-table",
    advanceCursor: false });
  new BigUint64Array(mapper.memory.buffer, LINEAR_TABLE_OFFSET, LINEAR_TOP_ENTRIES).fill(LINEAR_UNMAPPED);
  const allocations = [];
  const pageOwners = new Map();
  const topTable = () => new BigUint64Array(mapper.memory.buffer, LINEAR_TABLE_OFFSET, LINEAR_TOP_ENTRIES);

  function contains(address) {
    return address >= start && address < end;
  }

  function findRegion(address) {
    for (const region of allocations) {
      if (address >= region.start && address < region.end) return region;
    }
    return null;
  }

  function alignAddress(address, alignment) {
    if (!Number.isSafeInteger(alignment) || alignment < 4096
        || (alignment & (alignment - 1)) !== 0) return null;
    const boundary = BigInt(alignment);
    return (address + boundary - 1n) & ~(boundary - 1n);
  }

  function tableLocation(pageIndex, create = false) {
    const regionIndex = Math.floor(pageIndex / LINEAR_BOTTOM_ENTRIES);
    const entryIndex = pageIndex % LINEAR_BOTTOM_ENTRIES;
    let bottomOffset = topTable()[regionIndex];
    if (bottomOffset === LINEAR_UNMAPPED && create) {
      const address = mapper.allocateRuntime(LINEAR_BOTTOM_ENTRIES * 8, 4096, "reservation-page-table");
      bottomOffset = BigInt(mapper.guestToOffset(address, LINEAR_BOTTOM_ENTRIES * 8));
      new BigUint64Array(mapper.memory.buffer, Number(bottomOffset), LINEAR_BOTTOM_ENTRIES).fill(LINEAR_UNMAPPED);
      topTable()[regionIndex] = bottomOffset;
    }
    return bottomOffset === LINEAR_UNMAPPED ? null : { bottomOffset: Number(bottomOffset), entryIndex };
  }

  function readPageEntry(pageIndex) {
    const location = tableLocation(pageIndex);
    return location === null ? LINEAR_UNMAPPED
      : new BigUint64Array(mapper.memory.buffer, location.bottomOffset, LINEAR_BOTTOM_ENTRIES)[location.entryIndex];
  }

  function writePageEntry(pageIndex, value) {
    const location = tableLocation(pageIndex, true);
    new BigUint64Array(mapper.memory.buffer, location.bottomOffset, LINEAR_BOTTOM_ENTRIES)[location.entryIndex] = BigInt(value);
  }

  function ensureGuestPage(address) {
    const guestAddress = BigInt(address);
    if (!contains(guestAddress)) throw new RangeError("Guest address is outside the sparse reservation window");
    const region = findRegion(guestAddress);
    if (!region) throw new RangeError("Guest address is not inside a live sparse mapping");
    const pageIndex = Number((guestAddress - start) / BigInt(PAGE_BYTES));
    let entry = readPageEntry(pageIndex);
    if (entry !== LINEAR_UNMAPPED) return entry;

    const pairStart = pageIndex & ~1;
    const candidatePages = [pairStart, pairStart + 1].filter(index => {
      const pageStart = start + BigInt(index * PAGE_BYTES);
      return pageStart >= region.start && pageStart + BigInt(PAGE_BYTES) <= region.end
      && readPageEntry(index) === LINEAR_UNMAPPED;
    });
    if (!candidatePages.includes(pageIndex) && readPageEntry(pageIndex) === LINEAR_UNMAPPED) {
      candidatePages.push(pageIndex);
    }
    const count = candidatePages.length > 1 ? 2 : 1;
    const aligned = count * PAGE_BYTES;
    const physicalAddress = mapper.allocateRuntime(aligned, aligned, "reservation-pages");
    const physicalOffset = BigInt(mapper.guestToOffset(physicalAddress, aligned));
    const owner = { address: physicalAddress, length: aligned, pages: new Set(candidatePages.slice(0, count)) };
    for (const index of owner.pages) {
      writePageEntry(index, physicalOffset + BigInt(index - candidatePages[0]) * BigInt(PAGE_BYTES));
      pageOwners.set(index, owner);
    }
    entry = readPageEntry(pageIndex);
    if (entry === LINEAR_UNMAPPED) throw new RangeError("Sparse page allocation did not populate the guest page table");
    return entry;
  }

  function commit(address, length) {
    const guestAddress = BigInt(address);
    if (!contains(guestAddress) || !Number.isSafeInteger(length) || length <= 0
        || guestAddress + BigInt(length) > end) return false;
    const region = findRegion(guestAddress);
    if (!region || guestAddress + BigInt(length) > region.end) return false;
    const first = guestAddress & ~BigInt(PAGE_BYTES - 1);
    const finish = guestAddress + BigInt(length);
    for (let page = first; page < finish; page += BigInt(PAGE_BYTES)) ensureGuestPage(page);
    return true;
  }

  function allocate(length, alignment = PAGE_BYTES, shouldCommit = false) {
    if (!Number.isSafeInteger(length) || length <= 0 || BigInt(length) > LINEAR_WINDOW_SIZE) return null;
    const alignedLength = Math.ceil(length / PAGE_BYTES) * PAGE_BYTES;
    const bytes = BigInt(alignedLength);
    let candidate = alignAddress(start, Math.max(alignment, PAGE_BYTES));
    if (candidate === null) return null;
    let insertion = allocations.length;
    for (let index = 0; index < allocations.length; index++) {
      const region = allocations[index];
      if (candidate + bytes <= region.start) { insertion = index; break; }
      if (candidate < region.end) candidate = alignAddress(region.end, alignment);
    }
    if (candidate === null || candidate + bytes > end) return null;

    const region = { start: candidate, end: candidate + bytes };
    allocations.splice(insertion, 0, region);
    try {
      if (shouldCommit && !commit(candidate, alignedLength)) throw new RangeError("Cannot commit linear reservation allocation");
      return candidate;
    } catch {
      release(candidate, alignedLength);
      return null;
    }
  }

  function release(address, length) {
    if (!contains(address) || !Number.isSafeInteger(length) || length <= 0
        || address + BigInt(length) > end) return false;
    const releasedEnd = address + BigInt(length);
    let overlaps = false;
    const remaining = [];
    for (const region of allocations) {
      if (region.end <= address || region.start >= releasedEnd) { remaining.push(region); continue; }
      overlaps = true;
      if (region.start < address) remaining.push({ start: region.start, end: address });
      if (region.end > releasedEnd) remaining.push({ start: releasedEnd, end: region.end });
    }
    if (!overlaps) return false;
    const firstFullPage = Math.ceil(Number(address - start) / PAGE_BYTES);
    const endFullPage = Math.floor(Number(releasedEnd - start) / PAGE_BYTES);
    for (let index = firstFullPage; index < endFullPage; index++) {
      const owner = pageOwners.get(index);
      if (!owner) continue;
      writePageEntry(index, LINEAR_UNMAPPED);
      owner.pages.delete(index);
      pageOwners.delete(index);
      if (owner.pages.size === 0) mapper.freeRuntime(owner.address, owner.length);
    }
    allocations.splice(0, allocations.length, ...remaining);
    return true;
  }

  function translate(address, size) {
    if (!contains(address) || !Number.isSafeInteger(size) || size <= 0
        || address + BigInt(size) > end) {
      throw new RangeError("Invalid guest reservation access");
    }
    const region = findRegion(address);
    if (!region || address + BigInt(size) > region.end) {
      throw new RangeError("Guest address range is outside a live sparse mapping");
    }
    const relative = Number(address - start);
    const first = Math.floor(relative / PAGE_BYTES);
    const last = Math.floor((relative + size - 1) / PAGE_BYTES);
    const firstOffset = Number(ensureGuestPage(start + BigInt(first * PAGE_BYTES)));
    for (let page = first + 1; page <= last; page++) {
      const offset = Number(ensureGuestPage(start + BigInt(page * PAGE_BYTES)));
      if (offset !== firstOffset + (page - first) * PAGE_BYTES) {
        throw new RangeError("Noncontiguous sparse guest reservation access");
      }
    }
    return firstOffset + relative % PAGE_BYTES;
  }

  function read(address, length) {
    const output = new Uint8Array(length);
    let copied = 0;
    while (copied < length) {
      const current = address + BigInt(copied);
      const pageOffset = Number(ensureGuestPage(current));
      const inPage = Number(current % BigInt(PAGE_BYTES));
      const count = Math.min(length - copied, PAGE_BYTES - inPage);
      output.set(new Uint8Array(mapper.memory.buffer, pageOffset + inPage, count), copied);
      copied += count;
    }
    return output;
  }

  function write(address, bytes) {
    let copied = 0;
    while (copied < bytes.byteLength) {
      const current = address + BigInt(copied);
      const pageOffset = Number(ensureGuestPage(current));
      const inPage = Number(current % BigInt(PAGE_BYTES));
      const count = Math.min(bytes.byteLength - copied, PAGE_BYTES - inPage);
      new Uint8Array(mapper.memory.buffer, pageOffset + inPage, count).set(bytes.subarray(copied, copied + count));
      copied += count;
    }
  }

  return {
    contains,
    commit,
    translate,
    ensureGuestPage,
    read,
    write,
    allocate,
    get reservedRange() { return { start, end }; },
    release,
    reserve(length) { return allocate(length, PAGE_BYTES, false); }
  };
}
