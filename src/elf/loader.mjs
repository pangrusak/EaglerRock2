import { parseElf64 } from "./reader.mjs";
import { parseElfDynamic, applyAarch64Relocations } from "./dynamic-linker.mjs";
import { createElfLinkScope } from "./linker-scope.mjs";
import { ELF, ElfFormatError } from "./constants.mjs";

function asLoadBias(value, name) {
  let bias;
  try { bias = BigInt(value); } catch { throw new TypeError("ELF library " + name + " requires a valid loadBias"); }
  if (bias < 0n || bias > 0xffffffffffffffffn) {
    throw new RangeError("ELF library " + name + " loadBias is outside uint64");
  }
  return bias;
}

function assertExecutableAddress(memory, address, label) {
  const mapping = memory.mappings?.find(item => address >= item.guestStart && address < item.guestEnd);
  if (!mapping) throw new ElfFormatError(label + " points outside mapped ELF memory", { address: "0x" + address.toString(16) });
  if (!mapping.permissions.includes("x")) {
    throw new ElfFormatError(label + " points into a non-executable ELF mapping", { address: "0x" + address.toString(16), mapping: mapping.name });
  }
}

function readPointerArray(memory, bias, descriptor, name) {
  if (!descriptor || descriptor.size === 0) return [];
  const start = bias + descriptor.address;
  const bytes = memory.readGuest(start, descriptor.size);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pointers = [];
  for (let offset = 0; offset < bytes.byteLength; offset += 8) {
    const address = view.getBigUint64(offset, true);
    if (address !== 0n) {
      assertExecutableAddress(memory, address, name);
      pointers.push(address);
    }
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
  resolveTlsOffset = null,
  relocationsAlreadyApplied = false,
  externalDependencies = []
} = {}) {
  if (!memory || typeof memory.mapElfImage !== "function"
      || typeof memory.readGuest !== "function" || typeof memory.writeGuest !== "function") {
    throw new TypeError("loadElfLibrarySet requires a guest-memory mapper");
  }
  if (!Array.isArray(libraries) || libraries.length === 0) {
    throw new TypeError("At least one ELF library input is required");
  }
  if (typeof relocationsAlreadyApplied !== "boolean") throw new TypeError("relocationsAlreadyApplied must be boolean");
  if (!Array.isArray(externalDependencies) || externalDependencies.some(name => typeof name !== "string" || !name)) {
    throw new TypeError("externalDependencies must be an array of library names");
  }
  if (!relocationsAlreadyApplied && externalDependencies.length > 0) {
    throw new ElfFormatError("External dependency placeholders are only valid for pre-relocated ELF images");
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
    const dynamic = parseElfDynamic(input.bytes, elf, { metadataOnly: relocationsAlreadyApplied });
    const soname = dynamic.soname ?? input.name;
    parsed.push({
      name: input.name,
      soname,
      bytes: input.bytes,
      loadBias,
      relocationsApplied: input.relocationsApplied ?? null,
      elf,
      dynamic,
      needed: dynamic.needed,
      symbols: dynamic.symbols,
      symbolTableComplete: dynamic.symbolTableComplete,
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

  const externalNames = new Set();
  const externalRecords = externalDependencies.map(name => {
    if (bySoname.has(name) || externalNames.has(name)) {
      throw new ElfFormatError("External dependency duplicates a packaged ELF library: " + name);
    }
    externalNames.add(name);
    return {
      name, soname: name, needed: [], symbols: [], symbolTableComplete: true,
      loadBias: 0n, external: true, dynamic: { needed: [], symbols: [], relocations: [], init: null, fini: null, initArray: null, finiArray: null }
    };
  });
  const autoExternalized = [];
  if (relocationsAlreadyApplied) {
    const queue = [root.soname];
    const seen = new Set(queue);
    for (let i = 0; i < queue.length; i++) {
      const current = bySoname.get(queue[i]);
      if (!current) continue;
      for (const dep of current.needed ?? []) {
        if (seen.has(dep) || bySoname.has(dep) || externalNames.has(dep)) continue;
        seen.add(dep);
        externalNames.add(dep);
        autoExternalized.push(dep);
        externalRecords.push({
          name: dep, soname: dep, needed: [], symbols: [], symbolTableComplete: true,
          loadBias: 0n, external: true, dynamic: { needed: [], symbols: [], relocations: [], init: null, fini: null, initArray: null, finiArray: null }
        });
      }
    }
  }
  const scope = createElfLinkScope([...parsed, ...externalRecords], root.soname);

  // Every reachable PT_LOAD image is mapped before symbol resolution, so
  // relocations can refer to dependencies regardless of input-file order.
  for (const library of scope.libraries) {
    if (library.external) continue;
    library.mapping = memory.mapElfImage(library.elf, library.bytes, {
      loadBias: library.loadBias,
      name: library.soname
    });
  }

  let nextTlsModuleId = 1n;
  for (const library of scope.libraries) {
    if (!library.external && library.elf.tlsSegments.length > 0) {
      library.tlsModuleId = nextTlsModuleId++;
    }
  }

  const relocationReports = [];
  for (const library of scope.libraries) {
    if (library.external) continue;
    if (relocationsAlreadyApplied) {
      relocationReports.push(Object.freeze({
        library: library.soname, applied: 0, alreadyApplied: true,
        translatedApplied: library.relocationsApplied, byType: Object.freeze({})
      }));
      continue;
    }
    const report = applyAarch64Relocations(memory, library.elf, library.dynamic, {
      loadBias: library.loadBias,
      tlsModuleId: library.tlsModuleId,
      resolveTlsOffset,
      resolveSymbol(symbolName) {
        const symbol = scope.resolve(symbolName, library.soname);
        return symbol ? symbol.address : null;
      }
    });
    relocationReports.push(Object.freeze({
      library: library.soname,
      applied: report.applied,
      alreadyApplied: false,
      byType: report.counts
    }));
  }

  const loaded = new Map();
  for (const library of scope.libraries) {
    if (library.external) {
      loaded.set(library.soname, Object.freeze({
        name: library.name, soname: library.soname, external: true,
        loadBias: 0n, mapping: null, tlsModuleId: 0n,
        entry: null, init: null, initArray: Object.freeze([]),
        fini: null, finiArray: Object.freeze([]), needed: Object.freeze([]),
        relocationsApplied: 0
      }));
      continue;
    }
    if (library.elf.tlsSegments.length > 1) {
      throw new ElfFormatError("Multiple PT_TLS segments in one library are not supported: " + library.soname);
    }
    const tlsSegment = library.elf.tlsSegments[0] ?? null;
    const exports = Object.freeze((library.dynamic.symbols ?? [])
      .filter(symbol => symbol.name && symbol.sectionIndex !== 0
        && (symbol.binding === 1 || symbol.binding === 2)
        && (symbol.visibility === 0 || symbol.visibility === 3))
      .map(symbol => Object.freeze({
        name: symbol.name,
        value: symbol.value,
        size: symbol.size,
        type: symbol.type,
        binding: symbol.binding,
        visibility: symbol.visibility,
        address: library.loadBias + BigInt(symbol.value)
      })));
    const tls = tlsSegment ? Object.freeze({
      moduleId: Number(library.tlsModuleId),
      fileSize: tlsSegment.fileSize,
      memorySize: tlsSegment.memorySize,
      alignment: tlsSegment.alignment,
      templateAddress: "0x" + (library.loadBias + BigInt(tlsSegment.virtualAddress)).toString(16),
      virtualAddress: "0x" + BigInt(tlsSegment.virtualAddress).toString(16)
    }) : null;
    const initArray = readPointerArray(memory, library.loadBias, library.dynamic.initArray, library.soname + " DT_INIT_ARRAY");
    const finiArray = readPointerArray(memory, library.loadBias, library.dynamic.finiArray, library.soname + " DT_FINI_ARRAY");
    const init = library.dynamic.init === null || library.dynamic.init === 0n ? null : library.loadBias + library.dynamic.init;
    const fini = library.dynamic.fini === null || library.dynamic.fini === 0n ? null : library.loadBias + library.dynamic.fini;
    if (init !== null) assertExecutableAddress(memory, init, library.soname + " DT_INIT");
    if (fini !== null) assertExecutableAddress(memory, fini, library.soname + " DT_FINI");
    loaded.set(library.soname, Object.freeze({
      name: library.name,
      soname: library.soname,
      loadBias: library.loadBias,
      programHeaders: library.elf.programHeaders,
      entry: library.elf.entry === 0 ? null : library.loadBias + BigInt(library.elf.entry),
      mapping: library.mapping,
      tlsModuleId: library.tlsModuleId,
      tls,
      exports,
      init,
      initArray: Object.freeze(initArray),
      fini,
      finiArray: Object.freeze(finiArray),
      needed: library.dynamic.needed,
      relocationsApplied: relocationReports.find(report => report.library === library.soname)?.applied ?? 0
    }));
  }

  const initializationOrder = scope.initializationOrder.map(name => loaded.get(name));
  // Packaged images need no live symbol resolver. Keeping the scope in a
  // closure would retain every source ELF and the full linker symbol index.
  const resolve = relocationsAlreadyApplied ? null : scope.resolve;
  const finalizationOrder = initializationOrder.slice().reverse();
  let initializersState = "not-started";
  let finalizersStarted = false;

  const result = {
    root: root.soname,
    relocationsAlreadyApplied,
    externalDependencies: Object.freeze([...externalNames]),
    autoExternalizedDependencies: Object.freeze(autoExternalized),
    libraries: loaded,
    lookupOrder: scope.order,
    initializationOrder: Object.freeze(initializationOrder),
    finalizationOrder: Object.freeze(finalizationOrder),
    relocationReports: Object.freeze(relocationReports),
    resolveSymbol(name, requester = null) {
      if (relocationsAlreadyApplied) throw new Error("Symbol lookup is not exposed for pre-relocated ELF images");
      const resolved = resolve(name, requester);
      return resolved ? resolved.address : null;
    },
    runInitializers(invokeGuest) {
      if (typeof invokeGuest !== "function") throw new TypeError("runInitializers requires an invokeGuest callback");
      if (initializersState !== "not-started") throw new Error("ELF initializers have already been started");
      initializersState = "running";
      try {
        for (const library of initializationOrder) {
          if (library.init !== null) invokeGuest(library.init);
          for (const address of library.initArray) invokeGuest(address);
        }
        initializersState = "complete";
        return initializationOrder.length;
      } catch (error) {
        initializersState = "failed";
        throw error;
      }
    },
    runFinalizers(invokeGuest) {
      if (typeof invokeGuest !== "function") throw new TypeError("runFinalizers requires an invokeGuest callback");
      if (initializersState !== "complete") throw new Error("ELF finalizers require successful initialization");
      if (finalizersStarted) throw new Error("ELF finalizers have already been started");
      finalizersStarted = true;
      for (const library of finalizationOrder) {
        if (library.external) continue;
        for (const address of library.finiArray.slice().reverse()) invokeGuest(address);
        if (library.fini !== null) invokeGuest(library.fini);
      }
      return finalizationOrder.length;
    }
  };
  return Object.freeze(result);
}
