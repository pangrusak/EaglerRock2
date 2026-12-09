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

/**
 * Resolve the ELF files listed by the generated runtime manifest from the
 * already-verified package reader, then hand the complete byte set to loader.
 * readFile(path) must return the verified package entry as a Uint8Array.
 */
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
  if (unresolvedImports.length > 0) {
    throw new ElfFormatError("Cannot load APK package with unresolved native imports", {
      count: unresolvedImports.length
    });
  }
  const externalDependencies = runtimeManifest.externalDependencies ?? [];
  if (!Array.isArray(externalDependencies)) throw new TypeError("Runtime manifest externalDependencies must be an array");
  const importStubs = runtimeManifest.importStubs ?? [];
  if (!Array.isArray(importStubs)) throw new TypeError("Runtime manifest importStubs must be an array");

  const seenPaths = new Set();
  const inputs = await Promise.all(runtimeManifest.libraries.map(async library => {
    const path = packagePath(library?.packagedPath);
    if (seenPaths.has(path)) throw new ElfFormatError("Runtime manifest repeats packaged ELF path: " + path);
    seenPaths.add(path);
    if (typeof library.linkerName !== "string" || !library.linkerName) {
      throw new TypeError("Runtime manifest library has no linkerName: " + path);
    }
    if (!Number.isSafeInteger(library.relocationsApplied) || library.relocationsApplied < 0) {
      throw new TypeError("Runtime manifest library has invalid relocation status: " + path);
    }
    let loadBias;
    try { loadBias = BigInt(library.loadBias); }
    catch { throw new TypeError("Runtime manifest library has invalid loadBias: " + path); }
    const bytes = await readFile(path);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new TypeError("Package reader did not return non-empty ELF bytes for " + path);
    }
    return { name: library.linkerName, bytes, loadBias, apkEntry: library.apkEntry, relocationsApplied: library.relocationsApplied };
  }));

  const root = inputs.find(library => library.apkEntry === runtimeManifest.root);
  if (!root) {
    throw new ElfFormatError("Runtime manifest root is not present in its packaged library list", {
      root: runtimeManifest.root
    });
  }
  return loadElfLibrarySet({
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
    unresolvedImports: Object.freeze([]),
    externalDependencies: Object.freeze(externalDependencies.slice())
  });
}
