import test from "node:test";
import assert from "node:assert/strict";
import { parseElf64 } from "../src/elf/reader.mjs";
import { ELF, ElfFormatError } from "../src/elf/constants.mjs";
import { parseElfDynamic, applyAarch64Relocations, AARCH64_RELOCATION as R } from "../src/elf/dynamic-linker.mjs";

function dynamicElf() {
  const bytes = new Uint8Array(512);
  const view = new DataView(bytes.buffer);
  bytes.set(ELF.MAGIC);
  view.setUint8(4, 2); view.setUint8(5, 1); view.setUint8(6, 1);
  view.setUint16(16, ELF.ET_DYN, true); view.setUint16(18, ELF.EM_AARCH64, true);
  view.setUint32(20, 1, true); view.setBigUint64(32, 64n, true);
  view.setUint16(52, 64, true); view.setUint16(54, 56, true); view.setUint16(56, 2, true);
  // PT_LOAD: file [0,512) maps at guest virtual address 0x1000.
  view.setUint32(64, ELF.PT_LOAD, true); view.setUint32(68, ELF.PF_R | ELF.PF_W, true);
  view.setBigUint64(72, 0n, true); view.setBigUint64(80, 0x1000n, true);
  view.setBigUint64(96, 512n, true); view.setBigUint64(104, 512n, true);
  view.setBigUint64(112, 0x1000n, true);
  // PT_DYNAMIC at file offset 176 / virtual address 0x10b0.
  view.setUint32(120, ELF.PT_DYNAMIC, true);
  view.setBigUint64(128, 176n, true); view.setBigUint64(136, 0x10b0n, true);
  view.setBigUint64(152, 80n, true); view.setBigUint64(160, 80n, true);
  view.setBigUint64(168, 8n, true);
  const entries = [
    [5n, 0x1140n], [10n, 24n], [1n, 1n], [14n, 9n], [0n, 0n]
  ];
  for (let i = 0; i < entries.length; i++) {
    view.setBigInt64(176 + i * 16, entries[i][0], true);
    view.setBigUint64(184 + i * 16, entries[i][1], true);
  }
  bytes.set(new TextEncoder().encode("\0libc.so\0libgame.so\0"), 320);
  return bytes;
}


function dynamicElfWithGnuHash() {
  const bytes = dynamicElf();
  const view = new DataView(bytes.buffer);
  // Extend PT_DYNAMIC with GNU hash, dynamic symbol table, and a new terminator.
  const entries = [
    [0x6ffffef5n, 0x1190n], // DT_GNU_HASH
    [6n, 0x11c0n],          // DT_SYMTAB
    [11n, 24n],             // DT_SYMENT
    [0n, 0n]
  ];
  for (let i = 0; i < entries.length; i++) {
    view.setBigInt64(240 + i * 16, entries[i][0], true);
    view.setBigUint64(248 + i * 16, entries[i][1], true);
  }
  view.setBigUint64(160, 128n, true);
  view.setBigUint64(152, 128n, true);
  view.setBigUint64(200, 32n, true); // DT_STRSZ
  bytes.set(new TextEncoder().encode("exported\0"), 340);
  // GNU hash: one bucket, first hashed symbol index 1, one bloom word.
  view.setUint32(400, 1, true);
  view.setUint32(404, 1, true);
  view.setUint32(408, 1, true);
  view.setUint32(412, 5, true);
  view.setBigUint64(416, 0n, true);
  view.setUint32(424, 1, true);
  view.setUint32(428, 1, true); // low bit terminates the chain
  // Two ELF64_Sym entries; index 0 is null and index 1 is exported.
  view.setUint32(472, 20, true);
  view.setUint8(476, 0x10);
  view.setUint16(478, 1, true);
  view.setBigUint64(480, 0x2000n, true);
  view.setBigUint64(488, 4n, true);
  return bytes;
}


test("rejects duplicate singleton dynamic tags", () => {
  const bytes = dynamicElf();
  const view = new DataView(bytes.buffer);
  view.setBigInt64(224, 5n, true); // A second DT_STRTAB in place of DT_SONAME.
  view.setBigUint64(232, 0x1140n, true);
  assert.throws(() => parseElfDynamic(bytes, parseElf64(bytes)), /repeats singleton tag/);
});

test("rejects unsupported ELF symbol version metadata", () => {
  const bytes = dynamicElf();
  const view = new DataView(bytes.buffer);
  view.setBigInt64(240, 0x6ffffff0n, true); // DT_VERSYM
  view.setBigUint64(248, 0x1180n, true);
  view.setBigInt64(256, 0n, true); // DT_NULL
  view.setBigUint64(264, 0n, true);
  view.setBigUint64(152, 96n, true);
  view.setBigUint64(160, 96n, true);
  assert.throws(() => parseElfDynamic(bytes, parseElf64(bytes)), /symbol version metadata/);
});

test("parses DT_NEEDED, DT_SONAME and dynamic strings", () => {
  const bytes = dynamicElf();
  const parsed = parseElfDynamic(bytes, parseElf64(bytes));
  assert.deepEqual(parsed.needed, ["libc.so"]);
  assert.equal(parsed.soname, "libgame.so");
  assert.deepEqual(parsed.relocations, []);
});


test("uses DT_GNU_HASH to enumerate the complete dynamic symbol table", () => {
  const bytes = dynamicElfWithGnuHash();
  const parsed = parseElfDynamic(bytes, parseElf64(bytes));
  assert.equal(parsed.symbolTableComplete, true);
  assert.equal(parsed.symbols.length, 2);
  assert.equal(parsed.symbols[1].name, "exported");
  assert.equal(parsed.symbols[1].value, 0x2000n);
});

test("rejects a dynamic string table outside file-backed PT_LOAD data", () => {
  const bytes = dynamicElf();
  new DataView(bytes.buffer).setBigUint64(184, 0xffffn, true);
  assert.throws(() => parseElfDynamic(bytes, parseElf64(bytes)), ElfFormatError);
});


test("rejects PT_DYNAMIC ranges outside the ELF file", () => {
  const bytes = dynamicElf();
  new DataView(bytes.buffer).setBigUint64(128, 0xffffn, true);
  assert.throws(() => parseElf64(bytes), /PT_DYNAMIC data/);
});

test("rejects REL tables instead of silently omitting relocations", () => {
  const bytes = dynamicElf();
  const view = new DataView(bytes.buffer);
  view.setBigInt64(240, 17n, true); // DT_REL
  view.setBigUint64(248, 0x1120n, true);
  view.setBigInt64(256, 0n, true); // DT_NULL
  view.setBigUint64(264, 0n, true);
  view.setBigUint64(152, 96n, true);
  view.setBigUint64(160, 96n, true);
  assert.throws(() => parseElfDynamic(bytes, parseElf64(bytes)), /Unsupported packed or REL relocation/);
});

test("applies RELATIVE, ABS64, PREL64 and PLT relocations", () => {
  const writes = [];
  const host = {
    writeGuest(address, bytes) { writes.push({ address, bytes: Uint8Array.from(bytes) }); },
    readGuest() { throw new Error("not used"); }
  };
  const dynamic = {
    symbols: [
      { index: 1, name: "external", sectionIndex: 0, binding: 1, value: 0n },
      { index: 2, name: "local", sectionIndex: 1, binding: 1, value: 0x88n }
    ],
    relocations: [
      { offset: 0x10n, symbolIndex: 0, type: R.RELATIVE, addend: 0x20n },
      { offset: 0x18n, symbolIndex: 1, type: R.ABS64, addend: 4n },
      { offset: 0x20n, symbolIndex: 2, type: R.PREL64, addend: 0n },
      { offset: 0x28n, symbolIndex: 1, type: R.JUMP_SLOT, addend: 0n }
    ]
  };
  const result = applyAarch64Relocations(host, {}, dynamic, {
    loadBias: 0x100000n, resolveSymbol: name => name === "external" ? 0x200000n : null
  });
  assert.equal(result.applied, 4);
  assert.equal(writes.length, 4);
  const read = item => new DataView(item.bytes.buffer).getBigUint64(0, true);
  assert.deepEqual(writes.map(x => x.address), [0x100010n, 0x100018n, 0x100020n, 0x100028n]);
  assert.deepEqual(writes.map(read), [0x100020n, 0x200004n, 0x68n, 0x200000n]);
});

test("applies TLS module and offset relocations", () => {
  const writes = [];
  const host = { writeGuest(address, bytes) { writes.push({ address, bytes }); }, readGuest() {} };
  const dynamic = {
    symbols: [{ index: 1, name: "tls", sectionIndex: 1, binding: 1, value: 0x30n }],
    relocations: [
      { offset: 8n, symbolIndex: 1, type: R.TLS_DTPMOD64, addend: 0n },
      { offset: 16n, symbolIndex: 1, type: R.TLS_DTPREL64, addend: 4n }
    ]
  };
  const result = applyAarch64Relocations(host, {}, dynamic, { loadBias: 0x4000n, tlsModuleId: 7n });
  assert.equal(result.applied, 2);
  assert.equal(new DataView(writes[0].bytes.buffer).getBigUint64(0, true), 7n);
  assert.equal(new DataView(writes[1].bytes.buffer).getBigUint64(0, true), 0x34n);
});


test("rejects incomplete dynamic relocation pointer/size pairs", () => {
  const bytes = dynamicElf();
  const view = new DataView(bytes.buffer);
  view.setBigInt64(240, 7n, true); // DT_RELA without DT_RELASZ
  view.setBigUint64(248, 0x1120n, true);
  view.setBigInt64(256, 0n, true);
  view.setBigUint64(264, 0n, true);
  view.setBigUint64(152, 96n, true);
  view.setBigUint64(160, 96n, true);
  assert.throws(() => parseElfDynamic(bytes, parseElf64(bytes)), /must appear together/);
});

test("requires an explicit static TLS resolver for TPREL relocations", () => {
  const host = { writeGuest() {}, readGuest() {} };
  assert.throws(() => applyAarch64Relocations(host, {}, {
    symbols: [{ index: 1, name: "tls", sectionIndex: 1, binding: 1, value: 0x30n }],
    relocations: [{ offset: 0n, symbolIndex: 1, type: R.TLS_TPREL64, addend: 0n }]
  }), /static TLS offset resolver/);
});

test("fails closed for unsupported TLSDESC and unknown relocations", () => {
  const host = { writeGuest() {}, readGuest() {} };
  for (const type of [R.TLSDESC, 9999]) {
    assert.throws(() => applyAarch64Relocations(host, {}, {
      symbols: [], relocations: [{ offset: 0n, symbolIndex: 0, type, addend: 0n }]
    }), /not yet supported|Unsupported AArch64/);
  }
});

test("does not resolve an undefined strong symbol to zero", () => {
  const host = { writeGuest() {}, readGuest() {} };
  assert.throws(() => applyAarch64Relocations(host, {}, {
    symbols: [{ index: 1, name: "missing", sectionIndex: 0, binding: 1, value: 0n }],
    relocations: [{ offset: 0n, symbolIndex: 1, type: R.ABS64, addend: 0n }]
  }), /Unresolved dynamic symbol/);
});
