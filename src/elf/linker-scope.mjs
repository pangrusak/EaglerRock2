import { ElfFormatError } from "./constants.mjs";

const STB_LOCAL = 0;
const STB_GLOBAL = 1;
const STB_WEAK = 2;
const STV_DEFAULT = 0;
const STV_INTERNAL = 1;
const STV_HIDDEN = 2;
const STV_PROTECTED = 3;

/**
 * Build the breadth-first DT_NEEDED search scope used by the process linker.
 * Library names are exact SONAME/linker names; missing dependencies are fatal.
 */
export function createElfLinkScope(libraries, rootName) {
  if (!Array.isArray(libraries) || libraries.length === 0) {
    throw new TypeError("At least one ELF library is required");
  }
  if (typeof rootName !== "string" || !rootName) throw new TypeError("A root ELF library name is required");

  const byName = new Map();
  for (const library of libraries) {
    const name = library?.soname ?? library?.name;
    if (typeof name !== "string" || !name) throw new TypeError("Every ELF library must have a SONAME or name");
    if (byName.has(name)) throw new ElfFormatError("Duplicate ELF library name: " + name);
    if (!Array.isArray(library.needed ?? []) || !Array.isArray(library.symbols ?? [])) {
      throw new TypeError("ELF library dependencies and symbols must be arrays: " + name);
    }
    if (library.symbolTableComplete === false) {
      throw new ElfFormatError("ELF dynamic symbol table is incomplete; a supported DT_HASH or DT_GNU_HASH is required", { library: name });
    }
    byName.set(name, library);
  }
  if (!byName.has(rootName)) throw new ElfFormatError("Root ELF library is missing: " + rootName);

  const ordered = [];
  const visited = new Set();
  const queue = [rootName];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const name = queue[cursor];
    if (visited.has(name)) continue;
    const library = byName.get(name);
    if (!library) throw new ElfFormatError("Unresolved DT_NEEDED dependency: " + name);
    visited.add(name);
    ordered.push(library);
    for (const dependency of library.needed ?? []) {
      if (!byName.has(dependency)) {
        throw new ElfFormatError("Unresolved DT_NEEDED dependency " + dependency + " required by " + name, {
          library: name, dependency
        });
      }
      if (!visited.has(dependency)) queue.push(dependency);
    }
  }

  const definitions = new Map();
  for (const library of ordered) {
    for (const symbol of library.symbols ?? []) {
      if (!symbol || typeof symbol.name !== "string" || !symbol.name || symbol.sectionIndex === 0) continue;
      const binding = Number(symbol.binding);
      const visibility = Number(symbol.visibility ?? STV_DEFAULT);
      if (binding !== STB_GLOBAL && binding !== STB_WEAK) continue;
      if (visibility === STV_INTERNAL || visibility === STV_HIDDEN) continue;
      const candidates = definitions.get(symbol.name) ?? [];
      candidates.push({ library, symbol, weak: binding === STB_WEAK });
      definitions.set(symbol.name, candidates);
    }
  }

  const initializationOrder = [];
  const initialized = new Set();
  const visitDependencies = name => {
    if (initialized.has(name)) return;
    initialized.add(name);
    const library = byName.get(name);
    for (const dependency of library.needed ?? []) visitDependencies(dependency);
    initializationOrder.push(name);
  };
  visitDependencies(rootName);

  function localDefinition(library, name) {
    const symbol = (library?.symbols ?? []).find(item => item?.name === name && item.sectionIndex !== 0);
    if (!symbol) return null;
    const binding = Number(symbol.binding);
    const visibility = Number(symbol.visibility ?? STV_DEFAULT);
    if (binding === STB_LOCAL || visibility === STV_INTERNAL || visibility === STV_HIDDEN
        || visibility === STV_PROTECTED) {
      return { library, symbol, weak: binding === STB_WEAK, local: true };
    }
    return null;
  }

  function resolve(name, requesterName = null) {
    if (typeof name !== "string" || !name) throw new TypeError("A non-empty ELF symbol name is required");
    const requester = requesterName == null ? null : byName.get(requesterName);
    if (requesterName != null && !requester) throw new ElfFormatError("Unknown requesting ELF library: " + requesterName);
    const local = localDefinition(requester, name);
    if (local) return materialize(local);
    const candidates = definitions.get(name) ?? [];
    if (candidates.length === 0) return null;
    const selected = candidates.find(candidate => !candidate.weak) ?? candidates[0];
    return materialize(selected);
  }

  function materialize(candidate) {
    const bias = BigInt(candidate.library.loadBias ?? 0);
    const value = BigInt(candidate.symbol.value);
    return Object.freeze({
      library: candidate.library.soname ?? candidate.library.name,
      symbol: candidate.symbol,
      address: bias + value,
      weak: candidate.weak,
      local: candidate.local === true
    });
  }

  return Object.freeze({
    order: Object.freeze(ordered.map(library => library.soname ?? library.name)),
    initializationOrder: Object.freeze(initializationOrder),
    resolve,
    getLibrary(name) { return byName.get(name) ?? null; },
    get libraries() { return ordered.slice(); }
  });
}
