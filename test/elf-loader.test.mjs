import test from "node:test";
import assert from "node:assert/strict";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";
import { loadElfLibrarySet } from "../src/elf/loader.mjs";
import { loadPackagedElfLibrarySet } from "../src/elf/package-loader.mjs";
import { ELF } from "../src/elf/constants.mjs";

const ROOT_BIAS = 0x7000000000n;
const DEP_BIAS = 0x7000100000n;

function makeLibrary({ soname, needed = null, definedTarget = false, relocation = false,
  constructors = false, relocationType = 257, noDynamic = false } = {}) {
  const bytes = new Uint8Array(1024);
  const view = new DataView(bytes.buffer);
  bytes.set(ELF.MAGIC);
  view.setUint8(4, 2); view.setUint8(5, 1); view.setUint8(6, 1);
  view.setUint16(16, ELF.ET_DYN, true); view.setUint16(18, ELF.EM_AARCH64, true);
  view.setUint32(20, 1, true); view.setBigUint64(32, 64n, true);
  view.setUint16(52, 64, true); view.setUint16(54, 56, true); view.setUint16(56, noDynamic ? 1 : 2, true);

  // One file-backed PT_LOAD segment, with spare zero-filled BSS at the end.
  view.setUint32(64, ELF.PT_LOAD, true); view.setUint32(68, ELF.PF_R | ELF.PF_W | ELF.PF_X, true);
  view.setBigUint64(72, 0n, true); view.setBigUint64(80, 0x1000n, true);
  view.setBigUint64(96, 1024n, true); view.setBigUint64(104, 1024n, true);
  view.setBigUint64(112, 0x1000n, true);

  const stringData = ["", "target", soname, needed ?? ""].join("\0") + "\0";
  const strings = new TextEncoder().encode(stringData);
  const stringOffset = 480, hashOffset = 544, symbolOffset = 576;
  const relaOffset = 624, initArrayOffset = 672, finiArrayOffset = 688;
  bytes.set(strings, stringOffset);
  const tags = [
    [5n, 0x1000n + BigInt(stringOffset)],
    [10n, BigInt(strings.length)],
    [14n, BigInt(stringData.indexOf(soname))],
    [4n, 0x1000n + BigInt(hashOffset)],
    [6n, 0x1000n + BigInt(symbolOffset)],
    [11n, 24n]
  ];
  if (needed !== null) tags.push([1n, BigInt(stringData.indexOf(needed))]);
  if (relocation) {
    tags.push([7n, 0x1000n + BigInt(relaOffset)], [8n, 24n], [9n, 24n]);
  }
  if (constructors) {
    tags.push(
      [12n, 0x1310n], [13n, 0x1318n],
      [25n, 0x1000n + BigInt(initArrayOffset)], [27n, 16n],
      [26n, 0x1000n + BigInt(finiArrayOffset)], [28n, 16n]
    );
  }
  tags.push([0n, 0n]);

  const dynamicOffset = 176;
  for (let i = 0; i < tags.length; i++) {
    view.setBigInt64(dynamicOffset + i * 16, tags[i][0], true);
    view.setBigUint64(dynamicOffset + i * 16 + 8, tags[i][1], true);
  }
  view.setUint32(hashOffset, 1, true); // nbucket
  view.setUint32(hashOffset + 4, 2, true); // nchain
  view.setUint32(hashOffset + 8, 1, true);
  view.setUint32(hashOffset + 12, 0, true);
  view.setUint32(hashOffset + 16, 0, true);

  // ELF64_Sym[1]: either an exported definition or an undefined import.
  view.setUint32(symbolOffset + 24, 1, true);
  view.setUint8(symbolOffset + 28, 0x10);
  view.setUint16(symbolOffset + 30, definedTarget ? 1 : 0, true);
  view.setBigUint64(symbolOffset + 32, definedTarget ? 0x1300n : 0n, true);
  view.setBigUint64(symbolOffset + 40, 8n, true);

  if (relocation) {
    view.setBigUint64(relaOffset, 0x1340n, true);
    view.setBigUint64(relaOffset + 8, (1n << 32n) | BigInt(relocationType), true);
    view.setBigInt64(relaOffset + 16, 8n, true);
    view.setBigUint64(0x340, DEP_BIAS + 0x1308n, true); // translator-pre-relocated target
  }
  if (constructors) {
    view.setBigUint64(initArrayOffset, ROOT_BIAS + 0x1320n, true);
    view.setBigUint64(initArrayOffset + 8, ROOT_BIAS + 0x1330n, true);
    view.setBigUint64(finiArrayOffset, ROOT_BIAS + 0x1348n, true);
    view.setBigUint64(finiArrayOffset + 8, ROOT_BIAS + 0x1350n, true);
  }

  if (!noDynamic) {
    view.setUint32(120, ELF.PT_DYNAMIC, true);
    view.setBigUint64(128, BigInt(dynamicOffset), true);
    view.setBigUint64(136, 0x1000n + BigInt(dynamicOffset), true);
    view.setBigUint64(152, BigInt(tags.length * 16), true);
    view.setBigUint64(160, BigInt(tags.length * 16), true);
    view.setBigUint64(168, 8n, true);
  }
  return bytes;
}

function makeMemory() {
  const wasm = new WebAssembly.Memory({ initial: 1, maximum: 32, shared: true });
  return createGuestMemoryMapper({ memory: wasm, maximumBytes: 2 * 1024 * 1024 });
}



test("loads libraries from verified package paths in the runtime manifest", async () => {
  const dependency = makeLibrary({ soname: "libdep.so", definedTarget: true });
  const root = makeLibrary({ soname: "libroot.so", needed: "libdep.so", relocation: true });
  const entries = new Map([
    ["lib/libminecraftpe.so", root],
    ["lib/libdep.so", dependency]
  ]);
  const runtimeManifest = {
    format: "eaglerrock-runtime-inputs-v1",
    root: "lib/arm64-v8a/libminecraftpe.so",
    libraries: [
      { apkEntry: "lib/arm64-v8a/libminecraftpe.so", linkerName: "libroot.so", loadBias: "0x7000000000", relocationsApplied: 1, packagedPath: "lib/libminecraftpe.so" },
      { apkEntry: "lib/arm64-v8a/libdep.so", linkerName: "libdep.so", loadBias: "0x7000100000", relocationsApplied: 0, packagedPath: "lib/libdep.so" }
    ]
  };
  const memory = makeMemory();
  const loaded = await loadPackagedElfLibrarySet({
    memory,
    runtimeManifest,
    readFile: async path => entries.get(path)
  });
  assert.deepEqual(loaded.lookupOrder, ["libroot.so", "libdep.so"]);
  const rootReport = loaded.relocationReports.find(item => item.library === "libroot.so");
  assert.equal(rootReport.applied, 0);
  assert.equal(rootReport.alreadyApplied, true);
  assert.equal(rootReport.translatedApplied, 1);
  assert.equal(new DataView(memory.readGuest(ROOT_BIAS + 0x1340n, 8).buffer).getBigUint64(0, true),
    DEP_BIAS + 0x1308n);
});


test("accepts declared external DT_NEEDED libraries for pre-relocated images", async () => {
  const root = makeLibrary({ soname: "libroot.so", needed: "libandroid.so" });
  const memory = makeMemory();
  const loaded = await loadPackagedElfLibrarySet({
    memory,
    runtimeManifest: {
      format: "eaglerrock-runtime-inputs-v1",
      root: "lib/arm64-v8a/libroot.so",
      externalDependencies: ["libandroid.so"],
      unresolvedImports: [],
      libraries: [{
        apkEntry: "lib/arm64-v8a/libroot.so", linkerName: "libroot.so",
        loadBias: "0x7000000000", relocationsApplied: 0,
        packagedPath: "lib/libroot.so"
      }]
    },
    readFile: async () => root
  });
  assert.equal(loaded.libraries.get("libandroid.so").external, true);
  assert.deepEqual(loaded.initializationOrder.map(item => item.soname), ["libandroid.so", "libroot.so"]);
});

test("refuses packaged ELF images with unresolved native imports missing stubs", async () => {
  await assert.rejects(loadPackagedElfLibrarySet({
    memory: makeMemory(),
    runtimeManifest: {
      format: "eaglerrock-runtime-inputs-v1",
      root: "lib/root.so",
      unresolvedImports: [{ consumer: "libroot.so", symbol: "missing" }],
      libraries: [{
        apkEntry: "lib/root.so", linkerName: "libroot.so",
        loadBias: "0x7000000000", relocationsApplied: 0,
        packagedPath: "lib/root.so"
      }]
    },
    readFile: async () => makeLibrary({ soname: "libroot.so" })
  }), /missing stubs/);
});

test("allows unresolved weak/stubbed imports when runtime fallbacks can handle them", async () => {
  const root = makeLibrary({ soname: "libroot.so" });
  const loaded = await loadPackagedElfLibrarySet({
    memory: makeMemory(),
    runtimeManifest: {
      format: "eaglerrock-runtime-inputs-v1",
      root: "lib/root.so",
      unresolvedImports: [
        { consumer: "libroot.so", symbol: "weak_missing", weak: true },
        { consumer: "libroot.so", symbol: "stubbed_missing", weak: false }
      ],
      importStubs: [{ symbol: "stubbed_missing", name: "stubbed_missing", address: "0x7020000010" }],
      libraries: [{
        apkEntry: "lib/root.so", linkerName: "libroot.so",
        loadBias: "0x7000000000", relocationsApplied: 0,
        packagedPath: "lib/root.so"
      }]
    },
    readFile: async () => root
  });
  assert.equal(loaded.unresolvedStubbedImports.length, 1);
  assert.equal(loaded.unresolvedWeakImports.length, 1);
});

test("rejects unsafe package paths before reading any library", async () => {
  let reads = 0;
  await assert.rejects(loadPackagedElfLibrarySet({
    memory: makeMemory(),
    runtimeManifest: {
      format: "eaglerrock-runtime-inputs-v1",
      root: "lib/root.so",
      libraries: [{ apkEntry: "lib/root.so", linkerName: "libroot.so", loadBias: "0x7000000000", packagedPath: "lib/../root.so" }]
    },
    readFile: async () => { reads++; return new Uint8Array([1]); }
  }), /Invalid packaged ELF library path/);
  assert.equal(reads, 0);
});

test("loads an ET_DYN image with no PT_DYNAMIC segment", () => {
  const plain = makeLibrary({ soname: "libplain.so", noDynamic: true });
  const loaded = loadElfLibrarySet({
    memory: makeMemory(),
    rootName: "libplain.so",
    libraries: [{ name: "libplain.so", bytes: plain, loadBias: ROOT_BIAS }]
  });
  assert.equal(loaded.libraries.get("libplain.so").relocationsApplied, 0);
  assert.deepEqual(loaded.initializationOrder.map(item => item.soname), ["libplain.so"]);
});

test("maps all dependencies before resolving and applying cross-library relocations", () => {
  const dependency = makeLibrary({ soname: "libdep.so", definedTarget: true });
  const root = makeLibrary({
    soname: "libroot.so", needed: "libdep.so", relocation: true
  });
  const memory = makeMemory();
  const loaded = loadElfLibrarySet({
    memory,
    rootName: "libroot.so",
    // Deliberately reverse dependency order to prove the loader uses DT_NEEDED.
    libraries: [
      { name: "libdep.so", bytes: dependency, loadBias: DEP_BIAS },
      { name: "libroot.so", bytes: root, loadBias: ROOT_BIAS }
    ]
  });

  assert.deepEqual(loaded.lookupOrder, ["libroot.so", "libdep.so"]);
  assert.deepEqual(loaded.initializationOrder.map(item => item.soname), ["libdep.so", "libroot.so"]);
  assert.equal(loaded.relocationReports.find(item => item.library === "libroot.so").applied, 1);
  assert.equal(new DataView(memory.readGuest(ROOT_BIAS + 0x1340n, 8).buffer).getBigUint64(0, true),
    DEP_BIAS + 0x1308n);
  assert.equal(loaded.resolveSymbol("target", "libroot.so"), DEP_BIAS + 0x1300n);
});

test("returns dependency-ordered constructors and reverse finalizers", () => {
  const dependency = makeLibrary({ soname: "libdep.so", definedTarget: true });
  const root = makeLibrary({
    soname: "libroot.so", needed: "libdep.so", constructors: true
  });
  const loaded = loadElfLibrarySet({
    memory: makeMemory(),
    rootName: "libroot.so",
    libraries: [
      { name: "libroot.so", bytes: root, loadBias: ROOT_BIAS },
      { name: "libdep.so", bytes: dependency, loadBias: DEP_BIAS }
    ]
  });
  const called = [];
  assert.equal(loaded.runInitializers(address => called.push(address)), 2);
  assert.deepEqual(called, [
    ROOT_BIAS + 0x1310n,
    ROOT_BIAS + 0x1320n,
    ROOT_BIAS + 0x1330n
  ]);
  assert.throws(() => loaded.runInitializers(() => {}), /already been started/);

  called.length = 0;
  assert.equal(loaded.runFinalizers(address => called.push(address)), 2);
  assert.deepEqual(called, [
    ROOT_BIAS + 0x1350n,
    ROOT_BIAS + 0x1348n,
    ROOT_BIAS + 0x1318n
  ]);
  assert.throws(() => loaded.runFinalizers(() => {}), /already been started/);
});


test("does not run finalizers after a constructor callback fails", () => {
  const root = makeLibrary({ soname: "libroot.so", constructors: true });
  const loaded = loadElfLibrarySet({
    memory: makeMemory(),
    rootName: "libroot.so",
    libraries: [{ name: "libroot.so", bytes: root, loadBias: ROOT_BIAS }]
  });
  assert.throws(() => loaded.runInitializers(() => { throw new Error("constructor trap"); }), /constructor trap/);
  assert.throws(() => loaded.runFinalizers(() => {}), /require successful initialization/);
  assert.throws(() => loaded.runInitializers(() => {}), /already been started/);
});

test("fails before mapping when a DT_NEEDED dependency is absent", () => {
  const root = makeLibrary({ soname: "libroot.so", needed: "libdep.so" });
  assert.throws(() => loadElfLibrarySet({
    memory: makeMemory(),
    rootName: "libroot.so",
    libraries: [{ name: "libroot.so", bytes: root, loadBias: ROOT_BIAS }]
  }), /Unresolved DT_NEEDED dependency/);
});

test("fails closed on unsupported relocations instead of returning a loaded image", () => {
  const dependency = makeLibrary({ soname: "libdep.so", definedTarget: true });
  const root = makeLibrary({
    soname: "libroot.so", needed: "libdep.so", relocation: true, relocationType: 9999
  });
  assert.throws(() => loadElfLibrarySet({
    memory: makeMemory(),
    rootName: "libroot.so",
    libraries: [
      { name: "libroot.so", bytes: root, loadBias: ROOT_BIAS },
      { name: "libdep.so", bytes: dependency, loadBias: DEP_BIAS }
    ]
  }), /Unsupported AArch64 dynamic relocation/);
});
