import { parseElf64 } from "./reader.mjs";
import { parseElfDynamic, applyAarch64Relocations } from "./dynamic-linker.mjs";
import { createElfLinkScope } from "./linker-scope.mjs";
import { ELF, ElfFormatError } from "./constants.mjs";

const SHN_ABS = 0xfff1;

function asLoadBias(value, name) {
  let bias;
  try { bias = BigInt(value); } catch { throw new TypeError("ELF library " + name + " requires a valid loadBias"); }
  if (bias < 0n || bias > 0xffffffffffffffffn) {
    throw new RangeError("ELF library " + name + " loadBias is outside uint64");
  }
  return bias;
}

function readPointerArray(memory, bias, descriptor, name) {
  if (!descriptor || descriptor.size === 0) return [];
  const start = bias + descriptor.address;
  const bytes = memory.readGuest(start, descriptor.size);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pointers = [];
  for (let offset = 0; offset < bytes.byteLength; offset += 8) {
    const address = view.getBigUint64(offset, true);
    if (address !== 0n) pointers.push(address);
  }
  return pointers;
}

/**
 * Map, link, and relocate a complete supplied ELF dependency set.
 *
 * This function deliberately requires every DT_NEEDED library to be present.
 * It does not synthesize Android system libraries or pretend unresolved imports
 * have been satisfied. All objects are mapped before any relocation is applied.
 */
export function loadElfLibrarySet({
  memory,
  libraries,
  rootName,
  maximumBytes = 1024 * 1024 * 1024,
  resolveTlsOffset = null
} = {}) {
  if (!memory || typeof memory.mapElfImage !== "function"
      || typeof memory.readGuest !== "function" || typeof memory.writeGuest !== "function") {
    throw new TypeError("loadElfLibrarySet requires a guest-memory mapper");
  }
  if (!Array.isArray(libraries) || libraries.length === 0) {
    throw new TypeError("At least one ELF library input is required");
  }

  const parsed = [];
  const names = new Set();
  for (const input of libraries) {
    if (!input || typeof input.name !== "string" || !input.name || !(input.bytes instanceof Uint8Array)) {
      throw new TypeError("Each ELF library requires a name and Uint8Array bytes");
    }
    if (names.has(input.name)) throw new ElfFormatError("Duplicate ELF input name: " + input.name);
    names.add(input.name);
    const loadBias = asLoadBias(input.loadBias, input.name);
    const elf = parseElf64(input.bytes);
    if (elf.type !== ELF.ET_DYN) {
      throw new ElfFormatError("Only ET_DYN shared libraries can be loaded by this loader", { library: input.name, type: elf.type });
    }
    if (elf.loadSegments.length === 0) {
      throw new ElfFormatError("ELF library has no PT_LOAD segments: " + input.name);
    }
    const dynamic = parseElfDynamic(input.bytes, elf);
    const soname = dynamic.soname ?? input.name;
    parsed.push({
      name: input.name,
      soname,
      bytes: input.bytes,
      loadBias,
      elf,
      dynamic,
      mapping: null,
      tlsModuleId: 0n
    });
  }

  const bySoname = new Map();
  for (const library of parsed) {
    if (bySoname.has(library.soname)) {
      throw new ElfFormatError("Duplicate ELF SONAME: " + library.soname);
    }
    bySoname.set(library.soname, library);
  }
  const root = bySoname.get(rootName) ?? parsed.find(item => item.name === rootName);
  if (!root) throw new ElfFormatError("Root ELF library is not present: " + rootName);

  // Every PT_LOAD image is mapped before symbol resolution, so relocations may
  // legally refer to definitions in libraries that appear later in input order.
  for (const library of parsed) {
    library.mapping = memory.mapElfImage(library.elf, library.bytes, {
      loadBias: library.loadBias,
      name: library.soname
    });
  }

  let nextTlsModuleId = 1n;
  for (const library of parsed) {
    if (library.elf.tlsSegments.length > 0) {
      library.tlsModuleId = nextTlsModuleId++;
    }
  }

  const scope = createElfLinkScope(parsed.map(library => ({
    name: library.soname,
    soname: library.soname,
    needed: library.dynamic.needed,
    symbols: library.dynamic.symbols,
    symbolTableComplete: library.dynamic.symbolTableComplete,
    loadBias: library.loadBias
  })), root.soname);

  const relocationReports = [];
  for (const library of scope.libraries) {
    const resolvedLibrary = bySoname.get(library.soname);
    const report = applyAarch64Relocations(memory, resolvedLibrary.elf, resolvedLibrary.dynamic, {
      loadBias: resolvedLibrary.loadBias,
      tlsModuleId: resolvedLibrary.tlsModuleId,
      resolveTlsOffset,
      resolveSymbol(symbolName) {
        const symbol = scope.resolve(symbolName, resolvedLibrary.soname);
        return symbol ? symbol.address : null;
      }
    });
    relocationReports.push(Object.freeze({
      library: resolvedLibrary.soname,
      applied: report.applied,
      byType: report.byType
    }));
  }

  const loaded = new Map();
  for (const library of parsed) {
    const initArray = readPointerArray(memory, library.loadBias, library.dynamic.initArray, library.soname + " DT_INIT_ARRAY");
    const finiArray = readPointerArray(memory, library.loadBias, library.dynamic.finiArray, library.soname + " DT_FINI_ARRAY");
    const init = library.dynamic.init === null ? null : library.loadBias + library.dynamic.init;
    const fini = library.dynamic.fini === null ? null : library.loadBias + library.dynamic.fini;
    loaded.set(library.soname, Object.freeze({
      name: library.name,
      soname: library.soname,
      loadBias: library.loadBias,
      entry: library.elf.entry === 0 ? null : library.loadBias + BigInt(library.elf.entry),
      mapping: library.mapping,
      tlsModuleId: library.tlsModuleId,
      init,
      initArray: Object.freeze(initArray),
      fini,
      finiArray: Object.freeze(finiArray),
      needed: library.dynamic.needed,
      relocationsApplied: relocationReports.find(report => report.library === library.soname)?.applied ?? 0
    }));
  }

  const initializationOrder = scope.initializationOrder.map(name => loaded.get(name));
  const finalizationOrder = initializationOrder.slice().reverse();
  let initializersStarted = false;
  let finalizersStarted = false;

  const result = {
    root: root.soname,
    libraries: loaded,
    lookupOrder: scope.order,
    initializationOrder: Object.freeze(initializationOrder),
    finalizationOrder: Object.freeze(finalizationOrder),
    relocationReports: Object.freeze(relocationReports),
    resolveSymbol(name, requester = null) {
      const resolved = scope.resolve(name, requester);
      return resolved ? resolved.address : null;
    },
    runInitializers(invokeGuest) {
      if (typeof invokeGuest !== "function") throw new TypeError("runInitializers requires an invokeGuest callback");
      if (initializersStarted) throw new Error("ELF initializers have already been started");
      initializersStarted = true;
      for (const library of initializationOrder) {
        if (library.init !== null) invokeGuest(library.init);
        for (const address of library.initArray) invokeGuest(address);
      }
      return initializationOrder.length;
    },
    runFinalizers(invokeGuest) {
      if (typeof invokeGuest !== "function") throw new TypeError("runFinalizers requires an invokeGuest callback");
      if (!initializersStarted) throw new Error("ELF finalizers cannot run before initialization");
      if (finalizersStarted) throw new Error("ELF finalizers have already been started");
      finalizersStarted = true;
      for (const library of finalizationOrder) {
        for (const address of library.finiArray.slice().reverse()) invokeGuest(address);
        if (library.fini !== null) invokeGuest(library.fini);
      }
      return finalizationOrder.length;
    }
  };
  return Object.freeze(result);
}
