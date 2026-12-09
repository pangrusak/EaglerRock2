import { ELF, ElfFormatError } from "./constants.mjs";

const DT = Object.freeze({
  NULL: 0, NEEDED: 1, PLTRELSZ: 2, HASH: 4, STRTAB: 5, SYMTAB: 6, GNU_HASH: 0x6ffffef5,
  RELA: 7, RELASZ: 8, RELAENT: 9, STRSZ: 10, SYMENT: 11,
  SONAME: 14, INIT: 12, FINI: 13, SYMBOLIC: 16, REL: 17, RELSZ: 18, RELENT: 19, PLTREL: 20,
  JMPREL: 23, INIT_ARRAY: 25, FINI_ARRAY: 26, INIT_ARRAYSZ: 27,
  FINI_ARRAYSZ: 28, FLAGS: 30, RELACOUNT: 0x6ffffff9,
  FLAGS_1: 0x6ffffffb, VERSYM: 0x6ffffff0, VERNEED: 0x6ffffffe,
  VERNEEDNUM: 0x6fffffff, RELR: 36, RELRSZ: 35, RELRENT: 37,
  ANDROID_REL: 0x6000000f, ANDROID_RELSZ: 0x60000010,
  ANDROID_RELA: 0x60000011, ANDROID_RELASZ: 0x60000012,
  ANDROID_RELR: 0x6fffe000, ANDROID_RELRSZ: 0x6fffe001,
  ANDROID_RELRENT: 0x6fffe003
});

export const AARCH64_RELOCATION = Object.freeze({
  NONE: 0, ABS64: 257, ABS32: 258, PREL64: 260,
  GLOB_DAT: 1025, JUMP_SLOT: 1026, RELATIVE: 1027,
  TLS_DTPMOD64: 1028, TLS_DTPREL64: 1029, TLS_TPREL64: 1030,
  TLSDESC: 1031, IRELATIVE: 1032
});

function checkedNumber(value, label) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ElfFormatError(label + " exceeds JavaScript's safe integer range", { value: value.toString() });
  }
  return Number(value);
}

function readCString(bytes, offset, limit, label) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= limit || limit > bytes.length) {
    throw new ElfFormatError("Invalid " + label + " string offset", { offset, limit });
  }
  let end = offset;
  while (end < limit && bytes[end] !== 0) end++;
  if (end === limit) throw new ElfFormatError("Unterminated " + label + " string", { offset });
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(offset, end));
}

function makeVaddrReader(bytes, elf) {
  return (address, size, label) => {
    const start = BigInt(address), length = BigInt(size);
    for (const segment of elf.loadSegments) {
      const vaddr = BigInt(segment.virtualAddress);
      const fileEnd = vaddr + BigInt(segment.fileSize);
      if (start >= vaddr && start + length <= fileEnd) {
        const offset = segment.fileOffset + Number(start - vaddr);
        if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > bytes.length) break;
        return offset;
      }
    }
    throw new ElfFormatError(label + " is not backed by file data in a PT_LOAD segment", {
      address: start.toString(), size
    });
  };
}

/** Parse the PT_DYNAMIC metadata needed to construct a dependency graph and apply RELA relocations. */
export function parseElfDynamic(bytes, elf, { metadataOnly = false } = {}) {
  if (!(bytes instanceof Uint8Array) || !elf || !Array.isArray(elf.loadSegments)) {
    throw new TypeError("parseElfDynamic requires ELF bytes and parseElf64 metadata");
  }
  if (!elf.dynamicSegments?.length) {
    return Object.freeze({ needed: Object.freeze([]), soname: null, symbols: Object.freeze([]), relocations: Object.freeze([]), init: null, fini: null, initArray: null, finiArray: null });
  }
  if (elf.dynamicSegments.length !== 1) throw new ElfFormatError("ELF must contain exactly one PT_DYNAMIC segment");
  const vaddrToOffset = makeVaddrReader(bytes, elf);
  const dynamic = elf.dynamicSegments[0];
  if (dynamic.fileSize % 16 !== 0) throw new ElfFormatError("PT_DYNAMIC size is not a multiple of ELF64_Dyn");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tags = new Map();
  const neededOffsets = [];
  let terminated = false;
  for (let offset = dynamic.fileOffset; offset < dynamic.fileOffset + dynamic.fileSize; offset += 16) {
    const tag = view.getBigInt64(offset, true);
    const value = view.getBigUint64(offset + 8, true);
    if (tag === 0n) { terminated = true; break; }
    const key = Number(tag);
    if (key === DT.NEEDED) neededOffsets.push(value);
    else if (key === DT.NULL) break;
    else {
      const values = tags.get(key) ?? [];
      values.push(value);
      tags.set(key, values);
    }
  }
  if (!terminated) throw new ElfFormatError("PT_DYNAMIC has no DT_NULL terminator");
  for (const [tag, values] of tags) {
    if (values.length > 1) throw new ElfFormatError("PT_DYNAMIC repeats singleton tag " + tag);
  }
  if (tags.has(DT.SYMBOLIC)) throw new ElfFormatError("DT_SYMBOLIC lookup semantics are not yet supported");
  const one = (tag, required = false) => {
    const values = tags.get(tag);
    if (!values?.length) {
      if (required) throw new ElfFormatError("PT_DYNAMIC is missing required tag " + tag);
      return null;
    }
    if (values.length !== 1) throw new ElfFormatError("PT_DYNAMIC repeats singleton tag " + tag);
    return values[0];
  };
  const flags = one(DT.FLAGS);
  if (!metadataOnly && flags !== null && (flags & 2n) !== 0n) {
    throw new ElfFormatError("DF_SYMBOLIC lookup semantics are not yet supported");
  }
  const strtab = one(DT.STRTAB, neededOffsets.length > 0 || one(DT.SONAME) !== null);
  const strszValue = one(DT.STRSZ, strtab !== null);
  const strsz = strszValue === null ? 0 : checkedNumber(strszValue, "DT_STRSZ");
  let strings = new Uint8Array();
  if (strtab !== null) {
    const stringOffset = vaddrToOffset(strtab, strsz, "DT_STRTAB");
    strings = bytes.subarray(stringOffset, stringOffset + strsz);
  }
  const stringAt = value => readCString(strings, checkedNumber(value, "Dynamic string index"), strings.length, "dynamic");
  const needed = neededOffsets.map(stringAt);
  const sonameOffset = one(DT.SONAME);
  const soname = sonameOffset === null ? null : stringAt(sonameOffset);
  const array = (addressTag, sizeTag, label) => {
    const address = one(addressTag), sizeValue = one(sizeTag);
    if (address === null && sizeValue === null) return null;
    if (address === null || sizeValue === null) throw new ElfFormatError(label + " address/size tags must appear together");
    const size = checkedNumber(sizeValue, label + " size");
    if (size % 8 !== 0) throw new ElfFormatError(label + " size must be a multiple of 8");
    return Object.freeze({ address, size });
  };
  if (metadataOnly) {
    return Object.freeze({
      needed: Object.freeze(needed), soname, symbols: Object.freeze([]),
      symbolTableComplete: true, relocations: Object.freeze([]),
      init: one(DT.INIT), fini: one(DT.FINI),
      initArray: array(DT.INIT_ARRAY, DT.INIT_ARRAYSZ, "DT_INIT_ARRAY"),
      finiArray: array(DT.FINI_ARRAY, DT.FINI_ARRAYSZ, "DT_FINI_ARRAY"),
      metadataOnly: true
    });
  }
  for (const tag of [DT.VERSYM, DT.VERNEED, DT.VERNEEDNUM]) {
    if (tags.has(tag)) throw new ElfFormatError("ELF symbol version metadata is not yet supported", { tag });
  }

  for (const tag of [DT.REL, DT.RELSZ, DT.RELENT, DT.RELR, DT.RELRSZ, DT.RELRENT,
    DT.ANDROID_REL, DT.ANDROID_RELSZ, DT.ANDROID_RELA, DT.ANDROID_RELASZ,
    DT.ANDROID_RELR, DT.ANDROID_RELRSZ, DT.ANDROID_RELRENT]) {
    if (tags.has(tag)) throw new ElfFormatError("Unsupported packed or REL relocation metadata tag " + tag);
  }
  const rela = one(DT.RELA), relaSizeValue = one(DT.RELASZ);
  const relaEntValue = one(DT.RELAENT);
  if ((rela === null) !== (relaSizeValue === null)) {
    throw new ElfFormatError("DT_RELA and DT_RELASZ must appear together");
  }
  const relocations = [];
  const readRela = (address, size, label) => {
    if (size % 24 !== 0) throw new ElfFormatError(label + " size is not a multiple of ELF64_Rela");
    if (size === 0) return;
    if (address === null || relaEntValue !== 24n) throw new ElfFormatError(label + " requires DT_RELAENT=24");
    const offset = vaddrToOffset(address, size, label);
    for (let cursor = 0; cursor < size; cursor += 24) {
      const at = offset + cursor;
      const rOffset = view.getBigUint64(at, true);
      const info = view.getBigUint64(at + 8, true);
      const addend = view.getBigInt64(at + 16, true);
      relocations.push(Object.freeze({
        offset: rOffset, symbolIndex: Number(info >> 32n),
        type: Number(info & 0xffffffffn), addend, source: label
      }));
    }
  };
  if (relaSizeValue !== null) readRela(rela, checkedNumber(relaSizeValue, "DT_RELASZ"), "DT_RELA");
  const jumpRel = one(DT.JMPREL), pltSizeValue = one(DT.PLTRELSZ), pltRel = one(DT.PLTREL);
  if ((jumpRel === null) !== (pltSizeValue === null)) {
    throw new ElfFormatError("DT_JMPREL and DT_PLTRELSZ must appear together");
  }
  if (pltSizeValue !== null && checkedNumber(pltSizeValue, "DT_PLTRELSZ") > 0) {
    if (pltRel !== 7n) throw new ElfFormatError("PLT relocations are not RELA (DT_PLTREL != DT_RELA)");
    readRela(jumpRel, checkedNumber(pltSizeValue, "DT_PLTRELSZ"), "DT_JMPREL");
  }

  const symtab = one(DT.SYMTAB), syment = one(DT.SYMENT);
  const maxDynamicSymbols = 1_000_000;
  let symbolCount = 0;
  let symbolTableComplete = false;
  const sysvHash = one(DT.HASH);
  const gnuHash = one(DT.GNU_HASH);
  if (sysvHash !== null) {
    const hashOffset = vaddrToOffset(sysvHash, 8, "DT_HASH header");
    const bucketCount = view.getUint32(hashOffset, true);
    symbolCount = view.getUint32(hashOffset + 4, true);
    if (bucketCount > maxDynamicSymbols || symbolCount > maxDynamicSymbols) {
      throw new ElfFormatError("DT_HASH table exceeds the dynamic symbol limit");
    }
    vaddrToOffset(sysvHash, 8 + (bucketCount + symbolCount) * 4, "DT_HASH table");
    symbolTableComplete = true;
  } else if (gnuHash !== null) {
    const hashOffset = vaddrToOffset(gnuHash, 16, "DT_GNU_HASH header");
    const bucketCount = view.getUint32(hashOffset, true);
    const symbolOffset = view.getUint32(hashOffset + 4, true);
    const bloomCount = view.getUint32(hashOffset + 8, true);
    if (bucketCount > maxDynamicSymbols || symbolOffset > maxDynamicSymbols
        || bloomCount === 0 || bloomCount > maxDynamicSymbols) {
      throw new ElfFormatError("Invalid DT_GNU_HASH dimensions");
    }
    const bucketsAddress = gnuHash + 16n + BigInt(bloomCount) * 8n;
    const bucketsFileOffset = vaddrToOffset(bucketsAddress, bucketCount * 4, "DT_GNU_HASH buckets");
    const chainsAddress = bucketsAddress + BigInt(bucketCount) * 4n;
    let highestSymbol = symbolOffset === 0 ? -1 : symbolOffset - 1;
    for (let bucket = 0; bucket < bucketCount; bucket++) {
      let index = view.getUint32(bucketsFileOffset + bucket * 4, true);
      if (index === 0) continue;
      if (index < symbolOffset || index >= maxDynamicSymbols) {
        throw new ElfFormatError("DT_GNU_HASH bucket references an invalid symbol index", { bucket, index });
      }
      for (;;) {
        if (index >= maxDynamicSymbols) throw new ElfFormatError("DT_GNU_HASH chain exceeds the symbol limit");
        const chainAddress = chainsAddress + BigInt(index - symbolOffset) * 4n;
        const chainFileOffset = vaddrToOffset(chainAddress, 4, "DT_GNU_HASH chain");
        const chain = view.getUint32(chainFileOffset, true);
        highestSymbol = Math.max(highestSymbol, index);
        if ((chain & 1) !== 0) break;
        index++;
      }
    }
    symbolCount = highestSymbol + 1;
    symbolTableComplete = true;
  } else {
    const referenced = relocations.filter(item => item.symbolIndex !== 0).map(item => item.symbolIndex);
    symbolCount = referenced.length ? Math.max(...referenced) + 1 : 0;
  }
  if (symbolCount > 0 && (symtab === null || syment !== 24n || strtab === null)) {
    throw new ElfFormatError("Dynamic symbols require DT_SYMTAB, DT_SYMENT=24, and DT_STRTAB");
  }
  const symbols = [];
  if (symbolCount > 0) {
    const tableSize = symbolCount * 24;
    const symbolOffset = vaddrToOffset(symtab, tableSize, "DT_SYMTAB");
    const strSize = strings.length;
    for (let index = 0; index < symbolCount; index++) {
      const at = symbolOffset + index * 24;
      const nameIndex = view.getUint32(at, true);
      const info = view.getUint8(at + 4);
      const other = view.getUint8(at + 5);
      const sectionIndex = view.getUint16(at + 6, true);
      const value = view.getBigUint64(at + 8, true);
      const size = view.getBigUint64(at + 16, true);
      const name = nameIndex === 0 ? "" : readCString(strings, nameIndex, strSize, "symbol");
      symbols.push(Object.freeze({ index, name, binding: info >> 4, type: info & 15, visibility: other & 3, sectionIndex, value, size }));
    }
  }
  return Object.freeze({
    needed: Object.freeze(needed), soname, relocations: Object.freeze(relocations),
    symbols: Object.freeze(symbols), symbolTableComplete,
    init: one(DT.INIT), fini: one(DT.FINI),
    initArray: array(DT.INIT_ARRAY, DT.INIT_ARRAYSZ, "DT_INIT_ARRAY"),
    finiArray: array(DT.FINI_ARRAY, DT.FINI_ARRAYSZ, "DT_FINI_ARRAY"),
    flags: one(DT.FLAGS), flags1: one(DT.FLAGS_1)
  });
}

/**
 * Apply the supported AArch64 dynamic RELA relocations to guest memory.
 * All writes go through host.writeGuest, so address-range and permissions
 * remain the responsibility of the guest-memory mapper.
 */
export function applyAarch64Relocations(host, elf, dynamic, {
  loadBias = 0n, resolveSymbol = () => null, tlsModuleId = 0n,
  resolveTlsOffset = null
} = {}) {
  if (!host || typeof host.writeGuest !== "function" || typeof host.readGuest !== "function") {
    throw new TypeError("A guest-memory host with readGuest/writeGuest is required");
  }
  const bias = BigInt(loadBias), moduleId = BigInt(tlsModuleId);
  const symbols = new Map((dynamic?.symbols ?? []).map(symbol => [symbol.index, symbol]));
  const counts = new Map();
  const write = (address, value, width) => {
    const bytes = new Uint8Array(width);
    const view = new DataView(bytes.buffer);
    if (width === 8) view.setBigUint64(0, BigInt.asUintN(64, value), true);
    else view.setUint32(0, Number(BigInt.asUintN(32, value)), true);
    host.writeGuest(address, bytes);
  };
  const symbolValue = relocation => {
    const symbol = symbols.get(relocation.symbolIndex);
    if (!symbol) throw new ElfFormatError("Relocation references missing symbol index " + relocation.symbolIndex);
    if (symbol.sectionIndex === 0xfff1) return symbol.value; // SHN_ABS is not load-biased.
    if (symbol.sectionIndex !== 0) return bias + symbol.value;
    const resolved = resolveSymbol(symbol.name, symbol);
    if (resolved === null || resolved === undefined) {
      if (symbol.binding === 2 && symbol.value === 0n) return 0n; // Undefined weak symbol.
      throw new ElfFormatError("Unresolved dynamic symbol: " + symbol.name, { symbolIndex: symbol.index });
    }
    return BigInt(resolved);
  };
  for (const relocation of dynamic.relocations) {
    const place = bias + relocation.offset;
    const addend = relocation.addend;
    let type = relocation.type, value, width = 8;
    switch (type) {
      case AARCH64_RELOCATION.NONE: continue;
      case AARCH64_RELOCATION.RELATIVE:
        if (relocation.symbolIndex !== 0) throw new ElfFormatError("R_AARCH64_RELATIVE must use symbol index zero");
        value = bias + addend; break;
      case AARCH64_RELOCATION.ABS64:
        value = symbolValue(relocation) + addend; break;
      case AARCH64_RELOCATION.ABS32:
        value = symbolValue(relocation) + addend; width = 4;
        if (value < 0n || value > 0xffffffffn) throw new ElfFormatError("R_AARCH64_ABS32 result overflows 32 bits");
        break;
      case AARCH64_RELOCATION.PREL64:
        value = symbolValue(relocation) + addend - place; break;
      case AARCH64_RELOCATION.GLOB_DAT:
      case AARCH64_RELOCATION.JUMP_SLOT:
        value = symbolValue(relocation); break;
      case AARCH64_RELOCATION.TLS_DTPMOD64:
        if (moduleId === 0n) throw new ElfFormatError("TLS relocation requires a nonzero module ID");
        value = moduleId; break;
      case AARCH64_RELOCATION.TLS_DTPREL64: {
        const symbol = symbols.get(relocation.symbolIndex);
        if (!symbol) throw new ElfFormatError("TLS relocation references a missing symbol");
        value = symbol.value + addend; break;
      }
      case AARCH64_RELOCATION.TLS_TPREL64: {
        const symbol = symbols.get(relocation.symbolIndex);
        if (!symbol) throw new ElfFormatError("TLS relocation references a missing symbol");
        if (typeof resolveTlsOffset !== "function") {
          throw new ElfFormatError("R_AARCH64_TLS_TPREL64 requires a static TLS offset resolver");
        }
        value = BigInt(resolveTlsOffset(symbol)) + addend; break;
      }
      case AARCH64_RELOCATION.TLSDESC:
        throw new ElfFormatError("R_AARCH64_TLSDESC requires a descriptor resolver and is not yet supported");
      case AARCH64_RELOCATION.IRELATIVE:
        throw new ElfFormatError("R_AARCH64_IRELATIVE requires executing a guest IFUNC resolver");
      default:
        throw new ElfFormatError("Unsupported AArch64 dynamic relocation type " + type, {
          type, offset: relocation.offset.toString(), symbolIndex: relocation.symbolIndex
        });
    }
    write(place, value, width);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return Object.freeze({ applied: [...counts.values()].reduce((sum, n) => sum + n, 0),
    counts: Object.freeze(Object.fromEntries([...counts].map(([type, count]) => [type, count]))) });
}
