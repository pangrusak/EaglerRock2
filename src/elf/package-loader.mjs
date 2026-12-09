import { loadElfLibrarySet } from "./loader.mjs";
import { ElfFormatError } from "./constants.mjs";

function packagePath(value) {
  if (typeof value !== "string" || !value.startsWith("lib/")
      || value.includes("\\") || value.includes("\0")
      || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new ElfFormatError("Invalid packaged ELF library path", { path: value });
  }
  return value;
}

/** Resolve verified package entries and load the complete pre-relocated ELF set. */
export async function loadPackagedElfLibrarySet({
  memory,
  runtimeManifest,
  readFile,
  resolveTlsOffset = null
} = {}) {
  if (typeof readFile !== "function") throw new TypeError("A verified package readFile(path) callback is required");
  if (!runtimeManifest || runtimeManifest.format !== "eaglerrock-runtime-inputs-v1"
      || !Array.isArray(runtimeManifest.libraries) || runtimeManifest.libraries.length === 0) {
    throw new TypeError("Unsupported or empty EaglerRock runtime manifest");
  }
  if (typeof runtimeManifest.root !== "string" || !runtimeManifest.root) {
    throw new TypeError("Runtime manifest has no root APK library path");
  }
  const unresolvedImports = runtimeManifest.unresolvedImports ?? [];
  if (!Array.isArray(unresolvedImports)) throw new TypeError("Runtime manifest unresolvedImports must be an array");
  const externalDependencies = runtimeManifest.externalDependencies ?? [];
  if (!Array.isArray(externalDependencies)) throw new TypeError("Runtime manifest externalDependencies must be an array");
  const importStubs = runtimeManifest.importStubs ?? [];
  if (!Array.isArray(importStubs)) throw new TypeError("Runtime manifest importStubs must be an array");
  const stubbedSymbols = new Set();
  for (const stub of importStubs) {
    if (typeof stub?.symbol === "string" && stub.symbol) stubbedSymbols.add(stub.symbol);
    if (typeof stub?.name === "string" && stub.name) stubbedSymbols.add(stub.name);
  }
  const missingStrong = [];
  const unresolvedWeak = [];
  const unresolvedStubbed = [];
  for (const item of unresolvedImports) {
    const symbol = typeof item === "string" ? item : item?.symbol;
    const weak = item?.weak === true;
    const hasStub = typeof symbol === "string" && stubbedSymbols.has(symbol);
    if (hasStub) unresolvedStubbed.push(item);
    else if (weak) unresolvedWeak.push(item);
    else missingStrong.push(item);
  }
  if (missingStrong.length > 0) {
    const names = missingStrong.map(item => (typeof item === "string" ? item : item?.symbol)).filter(Boolean).slice(0, 12);
    throw new ElfFormatError("Cannot load APK package with unresolved native imports missing stubs", {
      count: missingStrong.length,
      symbols: names
    });
  }

  const seenPaths = new Set();
  const inputs = await Promise.all(runtimeManifest.libraries.map(async library => {
    const file = packagePath(library?.packagedPath);
    if (seenPaths.has(file)) throw new ElfFormatError("Runtime manifest repeats packaged ELF path: " + file);
    seenPaths.add(file);
    if (typeof library.linkerName !== "string" || !library.linkerName) {
      throw new TypeError("Runtime manifest library has no linkerName: " + file);
    }
    if (!Number.isSafeInteger(library.relocationsApplied) || library.relocationsApplied < 0) {
      throw new TypeError("Runtime manifest library has invalid relocation status: " + file);
    }
    let loadBias;
    try { loadBias = BigInt(library.loadBias); }
    catch { throw new TypeError("Runtime manifest library has invalid loadBias: " + file); }
    const bytes = await readFile(file);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new TypeError("Package reader did not return non-empty ELF bytes for " + file);
    }
    return { name: library.linkerName, bytes, loadBias, apkEntry: library.apkEntry, relocationsApplied: library.relocationsApplied };
  }));

  const root = inputs.find(library => library.apkEntry === runtimeManifest.root);
  if (!root) throw new ElfFormatError("Runtime manifest root is not present in its packaged library list", {
    root: runtimeManifest.root
  });

  const loaded = loadElfLibrarySet({
    memory,
    libraries: inputs.map(({ name, bytes, loadBias, relocationsApplied }) => ({ name, bytes, loadBias, relocationsApplied })),
    rootName: root.name,
    resolveTlsOffset,
    relocationsAlreadyApplied: true,
    externalDependencies
  });
  return Object.freeze({
    ...loaded,
    importStubs: Object.freeze(importStubs.slice()),
    unresolvedImports: Object.freeze(unresolvedImports.slice()),
    unresolvedStubbedImports: Object.freeze(unresolvedStubbed.slice()),
    unresolvedWeakImports: Object.freeze(unresolvedWeak.slice()),
    externalDependencies: Object.freeze(externalDependencies.slice())
  });
}
