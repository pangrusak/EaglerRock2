import { mkdir, readFile, copyFile, readdir, lstat, writeFile } from "node:fs/promises";
import path from "node:path";

function relativeFile(value, label) {
  if (typeof value !== "string" || !value || path.isAbsolute(value)
      || value.includes("\\") || value.includes("\0")
      || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError("Invalid " + label + " path in translator manifest: " + value);
  }
  return value;
}

async function copyTree(source, destination) {
  const stat = await lstat(source);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new TypeError("Expected a real directory: " + source);
  await mkdir(destination, { recursive: true });
  for (const item of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, item.name), to = path.join(destination, item.name);
    const entry = await lstat(from);
    if (entry.isSymbolicLink()) throw new TypeError("Refusing symlink in APK assets: " + from);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await copyFile(from, to);
    else throw new TypeError("Unsupported APK asset entry: " + from);
  }
}

export async function assembleHarnessPayload(translatedDirectory, extractedDirectory, payloadDirectory) {
  const translated = path.resolve(translatedDirectory);
  const extracted = path.resolve(extractedDirectory);
  const payload = path.resolve(payloadDirectory);
  const code = path.join(payload, "code");
  const lib = path.join(payload, "lib");
  const assets = path.join(payload, "assets");
  await mkdir(code, { recursive: true });
  await mkdir(lib, { recursive: true });
  await mkdir(assets, { recursive: true });

  const functions = JSON.parse(await readFile(path.join(translated, "wasm-functions-manifest.json"), "utf8"));
  const plan = JSON.parse(await readFile(path.join(translated, "apk-link-plan.json"), "utf8"));
  if (functions?.format !== "eaglerrock-function-modules-v1" || !Array.isArray(functions.functions)) {
    throw new TypeError("Translator emitted an unsupported function manifest");
  }
  if (plan?.format !== "eaglerrock-apk-link-plan-v1" || !Array.isArray(plan.libraries)) {
    throw new TypeError("Translator emitted an unsupported APK link plan");
  }

  const copiedModuleFiles = new Set();
  for (const fn of functions.functions) {
    if (typeof fn.file !== "string") continue;
    const relative = relativeFile(fn.file, "WASM module");
    if (copiedModuleFiles.has(relative)) continue;
    const source = path.resolve(translated, ...relative.split("/"));
    if (!source.startsWith(translated + path.sep)) throw new TypeError("WASM module escapes translation directory");
    const sourceStat = await lstat(source);
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) throw new TypeError("WASM module is not a regular file: " + source);
    const target = path.resolve(code, ...relative.split("/"));
    if (!target.startsWith(code + path.sep)) throw new TypeError("WASM module escapes payload code directory");
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(source, target);
    copiedModuleFiles.add(relative);
  }
  const copiedModules = copiedModuleFiles.size;
  if (copiedModules === 0) throw new Error("No translated WASM modules were emitted; refusing to package an empty code group");

  let copiedLibraries = 0;
  const seenLibraries = new Set();
  for (const library of plan.libraries) {
    const relative = relativeFile(library.relocatedElf, "relocated ELF");
    const source = path.resolve(translated, ...relative.split("/"));
    if (!source.startsWith(translated + path.sep)) throw new TypeError("Relocated ELF escapes translation directory");
    const originalName = path.posix.basename(String(library.apkEntry ?? ""));
    if (!originalName || originalName === "." || originalName === "/") {
      throw new TypeError("Translator link plan has an invalid APK library path");
    }
    if (seenLibraries.has(originalName)) throw new TypeError("Duplicate relocated library basename: " + originalName);
    seenLibraries.add(originalName);
    const target = path.join(lib, originalName);
    const sourceStat = await lstat(source);
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) throw new TypeError("Relocated ELF is not a regular file: " + source);
    await copyFile(source, target);
    copiedLibraries++;
  }
  if (copiedLibraries === 0) throw new Error("Translator link plan contains no relocated libraries");

  const apkAssets = path.join(extracted, "assets");
  await copyTree(apkAssets, assets);

  for (const name of ["wasm-functions-manifest.json", "apk-link-plan.json", "call-graph-summary.json", "apk-assets-manifest.json"]) {
    const source = path.join(translated, name);
    try {
      await lstat(source);
      await copyFile(source, path.join(code, name));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  const bootStatus = {
    format: "eaglerrock-boot-readiness-v1",
    bootable: false,
    translatedModules: copiedModules,
    relocatedLibraries: copiedLibraries,
    blockers: [
      "EaglerRock browser boot glue is not yet implemented.",
      "JNI, Android/Bionic, graphics, audio, input, storage, and networking imports are not yet fully wired to the generated function modules.",
      "No end-to-end browser boot has been demonstrated."
    ]
  };
  await writeFile(path.join(code, "eaglerrock-boot-status.json"), JSON.stringify(bootStatus, null, 2) + "\n");
  return { payload, copiedModules, copiedLibraries, assetRoot: apkAssets, bootable: false, blockers: bootStatus.blockers };
}
