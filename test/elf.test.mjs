import test from 'node:test';
import assert from 'node:assert/strict';
import { parseElf64 } from '../src/elf/reader.mjs';
import { ELF, ElfFormatError } from '../src/elf/constants.mjs';

function fixture({ machine = ELF.EM_AARCH64, fileSize = 16, memorySize = 32, alignment = 4096 } = {}) {
  const b = new Uint8Array(136), v = new DataView(b.buffer); b.set(ELF.MAGIC);
  v.setUint8(4, 2); v.setUint8(5, 1); v.setUint8(6, 1);
  v.setUint16(16, ELF.ET_DYN, true); v.setUint16(18, machine, true); v.setUint32(20, 1, true);
  v.setBigUint64(32, 64n, true); v.setUint16(52, 64, true); v.setUint16(54, 56, true); v.setUint16(56, 1, true);
  v.setUint32(64, ELF.PT_LOAD, true); v.setUint32(68, ELF.PF_R | ELF.PF_X, true);
  v.setBigUint64(72, 0n, true); v.setBigUint64(80, 0n, true);
  v.setBigUint64(96, BigInt(fileSize), true); v.setBigUint64(104, BigInt(memorySize), true); v.setBigUint64(112, BigInt(alignment), true);
  return b;
}

test('parses valid AArch64 ELF64 PT_LOAD', () => { const e = parseElf64(fixture()); assert.equal(e.machine, ELF.EM_AARCH64); assert.equal(e.loadSegments.length, 1); assert.equal(e.loadSegments[0].memorySize, 32); });
test('rejects truncated ELF header', () => assert.throws(() => parseElf64(new Uint8Array(20)), ElfFormatError));
test('rejects non-AArch64 by default', () => assert.throws(() => parseElf64(fixture({ machine: 62 }),), /not AArch64/));
test('rejects p_filesz greater than p_memsz', () => assert.throws(() => parseElf64(fixture({ fileSize: 32, memorySize: 16 })), /exceeds memory size/));
test('rejects non-power-of-two alignment', () => assert.throws(() => parseElf64(fixture({ alignment: 3000 })), /power of two/));
test('rejects segment payload outside file', () => { const b = fixture(); new DataView(b.buffer).setBigUint64(72, 0xffffn, true); assert.throws(() => parseElf64(b), /Out-of-bounds/); });
