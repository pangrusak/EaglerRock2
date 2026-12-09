import { ELF, ElfFormatError } from './constants.mjs';

function requireRange(bytes, offset, size, label) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset > bytes.byteLength || size > bytes.byteLength - offset) {
    throw new ElfFormatError('Out-of-bounds ' + label, { offset, size, fileSize: bytes.byteLength });
  }
}
function safeNumber(value, label) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ElfFormatError(label + ' exceeds safe integer range', { value: value.toString() });
  return Number(value);
}

export function parseElf64(bytes, { requireAarch64 = true } = {}) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('ELF input must be a Uint8Array');
  requireRange(bytes, 0, 64, 'ELF header');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < 4; i++) if (v.getUint8(i) !== ELF.MAGIC[i]) throw new ElfFormatError('Invalid ELF magic');
  if (v.getUint8(4) !== ELF.CLASS64) throw new ElfFormatError('Only ELFCLASS64 is supported');
  if (v.getUint8(5) !== ELF.DATA_LITTLE_ENDIAN) throw new ElfFormatError('Only little-endian ELF is supported');
  if (v.getUint8(6) !== ELF.VERSION_CURRENT) throw new ElfFormatError('Unsupported ELF identification version');
  const type = v.getUint16(16, true), machine = v.getUint16(18, true), version = v.getUint32(20, true);
  const entry = safeNumber(v.getBigUint64(24, true), 'Entry address');
  const phoff = safeNumber(v.getBigUint64(32, true), 'Program-header offset');
  const shoff = safeNumber(v.getBigUint64(40, true), 'Section-header offset');
  const ehsize = v.getUint16(52, true), phentsize = v.getUint16(54, true), phnum = v.getUint16(56, true);
  const shentsize = v.getUint16(58, true), shnum = v.getUint16(60, true);
  if (version !== ELF.VERSION_CURRENT) throw new ElfFormatError('Unsupported ELF header version');
  if (type !== ELF.ET_DYN && type !== ELF.ET_EXEC) throw new ElfFormatError('ELF type must be ET_DYN or ET_EXEC', { type });
  if (requireAarch64 && machine !== ELF.EM_AARCH64) throw new ElfFormatError('ELF machine is not AArch64', { machine });
  if (ehsize !== 64) throw new ElfFormatError('Invalid ELF64 header size', { ehsize });
  if (phnum > 0 && phentsize !== 56) throw new ElfFormatError('Invalid ELF64 program-header entry size', { phentsize });
  if (shnum > 0 && shentsize !== 64) throw new ElfFormatError('Invalid ELF64 section-header entry size', { shentsize });
  requireRange(bytes, phoff, phnum * phentsize, 'program-header table');
  if (shnum > 0) requireRange(bytes, shoff, shnum * shentsize, 'section-header table');
  const programHeaders = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize, pType = v.getUint32(o, true), flags = v.getUint32(o + 4, true);
    const fileOffset = safeNumber(v.getBigUint64(o + 8, true), 'Segment file offset');
    const virtualAddress = safeNumber(v.getBigUint64(o + 16, true), 'Segment virtual address');
    const fileSize = safeNumber(v.getBigUint64(o + 32, true), 'Segment file size');
    const memorySize = safeNumber(v.getBigUint64(o + 40, true), 'Segment memory size');
    const alignment = safeNumber(v.getBigUint64(o + 48, true), 'Segment alignment');
    if (pType === ELF.PT_LOAD) {
      if (fileSize > memorySize) throw new ElfFormatError('PT_LOAD file size exceeds memory size', { index: i, fileSize, memorySize });
      requireRange(bytes, fileOffset, fileSize, 'PT_LOAD[' + i + '] data');
      if (alignment > 1 && (alignment & (alignment - 1)) !== 0) throw new ElfFormatError('PT_LOAD alignment is not a power of two', { index: i, alignment });
      if (alignment > 1 && virtualAddress % alignment !== fileOffset % alignment) throw new ElfFormatError('PT_LOAD address and file offset are incongruent', { index: i });
    } else if (pType === ELF.PT_DYNAMIC) {
      if (fileSize > memorySize) throw new ElfFormatError('PT_DYNAMIC file size exceeds memory size', { index: i, fileSize, memorySize });
      requireRange(bytes, fileOffset, fileSize, 'PT_DYNAMIC data');
      if (fileSize % 16 !== 0) throw new ElfFormatError('PT_DYNAMIC size is not a multiple of ELF64_Dyn', { index: i, fileSize });
    } else if (pType === ELF.PT_TLS) {
      if (fileSize > memorySize) throw new ElfFormatError('PT_TLS file size exceeds memory size', { index: i, fileSize, memorySize });
      requireRange(bytes, fileOffset, fileSize, 'PT_TLS data');
      if (alignment > 1 && (alignment & (alignment - 1)) !== 0) throw new ElfFormatError('PT_TLS alignment is not a power of two', { index: i, alignment });
      if (alignment > 1 && virtualAddress % alignment !== fileOffset % alignment) throw new ElfFormatError('PT_TLS address and file offset are incongruent', { index: i });
    }
    programHeaders.push(Object.freeze({ index: i, type: pType, flags, fileOffset, virtualAddress, fileSize, memorySize, alignment }));
  }
  return Object.freeze({ type, machine, entry, programHeaderOffset: phoff, sectionHeaderOffset: shoff,
    programHeaders: Object.freeze(programHeaders),
    loadSegments: Object.freeze(programHeaders.filter(p => p.type === ELF.PT_LOAD)),
    dynamicSegments: Object.freeze(programHeaders.filter(p => p.type === ELF.PT_DYNAMIC)),
    tlsSegments: Object.freeze(programHeaders.filter(p => p.type === ELF.PT_TLS)) });
}
