// One 4 GiB aligned reservation in the Android guest address space. The
// 64 KiB page table occupies 256 KiB below the first ELF image. Its entries
// are linear memory offsets, shared by the WASM and host memory paths.
export const WINDOW_START = 0x7100000000n;
export const WINDOW_SIZE = 0x100000000;
export const TABLE_OFFSET = 0x80000;
export const PAGE_BYTES = 65536;
const PAGE_COUNT = WINDOW_SIZE / PAGE_BYTES;
const UNMAPPED = 0x80000000;

export function createReservationWindow(mapper) {
  const base = mapper.linearBaseGuestAddress;
  if (base !== 0x6ffff00000n) throw new RangeError("Incompatible reservation window layout");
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
    reserve(length) {
      // Aligned allocators can over-reserve, then unmap unused padding.
      if (reserved || length < WINDOW_SIZE || length > 2 * WINDOW_SIZE) return null;
      reserved = true;
      return WINDOW_START;
    }
  };
}
