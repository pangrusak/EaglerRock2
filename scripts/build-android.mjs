import path from "node:path";
import { spawn } from "node:child_process";
import { access, cp, lstat, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { extractAndroidApk } from "./extract-apk.mjs";
import { assembleHarnessPayload } from "./assemble-harness-payload.mjs";
import { buildHarnessPackages } from "../src/artifact/harness-pak-format.mjs";

const args = process.argv.slice(2);
const cacheFlag = args.indexOf("--cache-from");
let cacheFromArg = null;
let libraryArg = null;
let argumentError = null;
if (cacheFlag !== -1) {
  if (args.indexOf("--cache-from", cacheFlag + 1) !== -1 || !args[cacheFlag + 1]
      || args[cacheFlag + 1].startsWith("--")) {
    argumentError = "--cache-from requires exactly one previous export directory";
  } else {
    cacheFromArg = args[cacheFlag + 1];
    args.splice(cacheFlag, 2);
  }
}
const libraryFlag = args.indexOf("--library");
if (libraryFlag !== -1) {
  if (args.indexOf("--library", libraryFlag + 1) !== -1 || !args[libraryFlag + 1]
      || args[libraryFlag + 1].startsWith("--")) {
    argumentError = "--library requires exactly one APK entry";
  } else {
    libraryArg = args[libraryFlag + 1];
    args.splice(libraryFlag, 2);
  }
}
const [apkArg, rootEntry, firstAddress, gapBytes, stubBase, stubStride, workArg] = args;
const usage = "Usage: npm run build:android -- <game.apk> <root-arm64-entry> <first-address> <gap-bytes> <stub-base> <stub-stride> [work-directory] [--cache-from <previous-export-dir>] [--library <apk-entry>]";
if (argumentError || args.length < 6 || args.length > 7
    || !apkArg || !rootEntry || !firstAddress || !gapBytes || !stubBase || !stubStride) {
  process.stderr.write((argumentError ?? usage) + "\n");
  process.exitCode = 2;
} else {
  const work = path.resolve(workArg ?? "build/android");
  const engine = path.resolve("engine");
  const apk = path.resolve(apkArg);
  const output = path.join(work, "translated");
  const payload = path.join(work, "payload");
  const packageDirectory = path.join(work, "package");
  const cacheDirectory = path.join(work, "wasm-cache");
  const win = process.platform === "win32";

  function run(command, commandArgs, cwd) {
    return new Promise((resolve, reject) => {
      const child = spawn(command, commandArgs, { cwd, stdio: "inherit", shell: win });
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(command + " failed (exit=" + code + ", signal=" + signal + ")"));
      });
    });
  }

  async function directoryExists(directory) {
    try {
      const stat = await lstat(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new TypeError("Cache path must be a real directory: " + directory);
      }
      return true;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
  }

  // The Java translator stores validated per-function cache entries under
  // <library-directory>/wasm.eaglerrock-cache. Keep only those caches in a
  // stable directory; never use the previous package/output tree as a cache.
  async function promoteWasmCache(translatedDirectory, destinationDirectory) {
    const staging = destinationDirectory + ".staging-" + process.pid;
    const backup = destinationDirectory + ".backup-" + process.pid;
    await rm(staging, { recursive: true, force: true });
    await rm(backup, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    let copied = 0;

    for (const item of await readdir(translatedDirectory, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      const libraryDirectory = path.join(translatedDirectory, item.name);
      const source = path.join(libraryDirectory, "wasm.eaglerrock-cache");
      if (!await directoryExists(source)) continue;
      const target = path.join(staging, item.name, "wasm.eaglerrock-cache");
      await mkdir(path.dirname(target), { recursive: true });
      await cp(source, target, { recursive: true, errorOnExist: true, force: false });
      copied++;
    }

    if (copied === 0) {
      await rm(staging, { recursive: true, force: true });
      process.stdout.write("No per-library WASM cache entries were produced; existing cache left unchanged.\n");
      return 0;
    }

    const hadDestination = await directoryExists(destinationDirectory);
    if (hadDestination) await rename(destinationDirectory, backup);
    try {
      await rename(staging, destinationDirectory);
    } catch (error) {
      if (hadDestination) await rename(backup, destinationDirectory);
      throw error;
    }
    if (hadDestination) await rm(backup, { recursive: true, force: true });
    process.stdout.write("Saved " + copied + " per-library WASM caches to " + destinationDirectory + "\n");
    return copied;
  }

  try {
    const staged = await extractAndroidApk(apk, path.join(work, "extracted"));
    if (typeof globalThis.gc === "function") globalThis.gc();
    process.stdout.write("Validated and staged " + staged.extractedFiles + " APK files ("
      + staged.extractedBytes + " bytes).\n");

    await access(path.join(engine, "pom.xml"), constants.R_OK);
    // Translation output is disposable. The independent WASM cache survives
    // clean builds and is only promoted after the translator finishes cleanly.
    await rm(output, { recursive: true, force: true });
    await rm(payload, { recursive: true, force: true });
    await rm(packageDirectory, { recursive: true, force: true });
    await mkdir(output, { recursive: true });

    process.stdout.write("\n[1/4] Building the EaglerRock AArch64 translator (Maven verify)\n");
    await run(win ? "mvn.cmd" : "mvn", ["--batch-mode", "--no-transfer-progress", "-f",
      path.join(engine, "pom.xml"), "package", "-DskipTests"], process.cwd());

    const jar = path.join(engine, "target", "eaglerrock-1.jar");
    await access(jar, constants.R_OK);
    const cacheSource = cacheFromArg
      ? path.resolve(cacheFromArg)
      : await directoryExists(cacheDirectory) ? cacheDirectory : null;
    process.stdout.write("\n[2/4] Translating APK native functions to shared-memory WASM modules\n");
    if (cacheSource) {
      process.stdout.write("Using validated per-function WASM cache from " + cacheSource + "\n");
    } else {
      process.stdout.write("No prior WASM cache found; this is a cold translation. Future builds will reuse its cache.\n");
    }
    const translatorArgs = ["-Xmx16g", "-XX:+UseParallelGC", "-jar", jar, "emit-wasm-apk-all-shared", apk, rootEntry,
      output, firstAddress, gapBytes, stubBase, stubStride];
    if (libraryArg) translatorArgs.push("--library", libraryArg);
    // The Java CLI accepts the combined option form only when --library
    // precedes --cache-from.
    if (cacheSource) translatorArgs.push("--cache-from", cacheSource);
    await run("java", translatorArgs, process.cwd());

    const manifest = JSON.parse(await readFile(path.join(output, "wasm-functions-manifest.json"), "utf8"));
    if (!Array.isArray(manifest.functions) || !manifest.functions.some(fn => typeof fn.file === "string")) {
      throw new Error("Translator emitted no usable WASM function modules; refusing to package an empty code group");
    }

    await promoteWasmCache(output, cacheDirectory);

    process.stdout.write("\n[3/4] Assembling EaglerRock-owned runtime inputs and APK assets\n");
    const assembled = await assembleHarnessPayload(output, path.join(work, "extracted"), payload);

    process.stdout.write("\n[4/4] Writing the browser harness-compatible PAK files\n");
    const packaged = await buildHarnessPackages(payload, packageDirectory);

    process.stdout.write(JSON.stringify({
      wasmBatches: assembled.copiedModules,
      translatedFunctions: assembled.translatedFunctions,
      relocatedLibraries: assembled.copiedLibraries,
      package: packaged,
      bootable: assembled.bootable,
      blockers: assembled.blockers
    }, null, 2) + "\n");
    process.stdout.write("\nPAK generation succeeded. The package is structurally compatible with the harness loader, but is not yet bootable until the listed runtime glue is implemented.\n");
  } catch (error) {
    process.stderr.write("Android build failed: " + (error?.stack ?? error) + "\n");
    process.exitCode = 1;
  }
}
