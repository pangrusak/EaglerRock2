import { mkdir, readFile, copyFile, readdir, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { combineWasmFunctionModules } from "../src/wasm/function-module-bundler.mjs";

const WASM_BATCH_SIZE = 1024;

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

async function copyOptionalFile(source, destination) {
  try {
    const stat = await lstat(source);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new TypeError("Expected a regular APK resource file: " + source);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function copyOptionalTree(source, destination) {
  try {
    const stat = await lstat(source);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new TypeError("Expected a real APK resource directory: " + source);
    await copyTree(source, destination);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function bundleFunctions(translated, code, functions, reservationWindow) {
  if (functions.sharedMemory !== true) {
    throw new TypeError("APK translation must emit shared-memory WASM modules for the browser runtime");
  }
  const entries = [];
  const seenFiles = new Set();
  for (const fn of functions.functions) {
    if (typeof fn.file !== "string" || fn.failure) continue;
    const file = relativeFile(fn.file, "WASM module");
    if (seenFiles.has(file)) throw new TypeError("Translator manifest repeats a function module path: " + file);
    seenFiles.add(file);
    const start = BigInt(fn.runtimeAddress);
    const size = BigInt(fn.size);
    const end = start + size;
    if (start < 0n || size <= 0n || (start & 3n) !== 0n || end <= start) {
      throw new RangeError("Invalid translated function range: " + fn.name);
    }
    const source = path.resolve(translated, ...file.split("/"));
    if (!source.startsWith(translated + path.sep)) throw new TypeError("WASM module escapes translation directory");
    const sourceStat = await lstat(source);
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) throw new TypeError("WASM module is not a regular file: " + source);
    entries.push({ fn, file, source, start, end });
  }
  entries.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  for (let i = 1; i < entries.length; i++) {
    if (entries[i].start < entries[i - 1].end) {
      throw new RangeError("Translated WASM function ranges overlap: "
        + entries[i - 1].fn.name + " and " + entries[i].fn.name);
    }
  }
  if (entries.length === 0) throw new Error("No successful WASM functions were emitted; refusing to package an empty code group");

  const batchDirectory = path.join(code, "wasm", "wasm-batches");
  await mkdir(batchDirectory, { recursive: true });
  const batches = [];
  let bytesWritten = 0;
  for (let offset = 0, batchIndex = 0; offset < entries.length; offset += WASM_BATCH_SIZE, batchIndex++) {
    const slice = entries.slice(offset, offset + WASM_BATCH_SIZE);
    const modules = [];
    for (const entry of slice) {
      modules.push({
        bytes: new Uint8Array(await readFile(entry.source)),
        start: entry.start,
        end: entry.end
      });
    }
    const combined = combineWasmFunctionModules(modules, { reservationWindow });
    const file = "wasm/wasm-batches/batch-" + String(batchIndex).padStart(6, "0") + ".wasm";
    const target = path.join(code, ...file.split("/"));
    await writeFile(target, combined, { flag: "wx", mode: 0o600 });
    bytesWritten += combined.byteLength;
    batches.push({
      file,
      start: "0x" + slice[0].start.toString(16),
      end: "0x" + slice[slice.length - 1].end.toString(16),
      functions: slice.length,
      bytes: combined.byteLength
    });
  }

  const manifest = {
    format: "eaglerrock-wasm-dispatch-v1",
    sharedMemory: true,
    batchSize: WASM_BATCH_SIZE,
    translatedFunctions: entries.length,
    skippedFunctions: functions.functions.length - entries.length,
    moduleCount: batches.length,
    bytes: bytesWritten,
    batches
  };
  await writeFile(path.join(code, "eaglerrock-dispatch-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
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

  const reservationWindow = BigInt(plan.guestMemoryBase ?? 0) === 0x6ffff00000n;
  const dispatch = await bundleFunctions(translated, code, functions, reservationWindow);

  let copiedLibraries = 0;
  const seenLibraries = new Set();
  const runtimeLibraries = [];
  for (const library of plan.libraries) {
    const relative = relativeFile(library.relocatedElf, "relocated ELF");
    const source = path.resolve(translated, ...relative.split("/"));
    if (!source.startsWith(translated + path.sep)) throw new TypeError("Relocated ELF escapes translation directory");
    const originalName = path.posix.basename(String(library.apkEntry ?? ""));
    if (!originalName || originalName === "." || originalName === "/") {
      throw new TypeError("Translator link plan has an invalid APK library path");
    }
    if (seenLibraries.has(originalName)) throw new TypeError("Duplicate relocated library basename: " + originalName);
    const sourceStat = await lstat(source);
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) throw new TypeError("Relocated ELF is not a regular file: " + source);
    seenLibraries.add(originalName);
    const target = path.join(lib, originalName);
    await copyFile(source, target);
    copiedLibraries++;
    runtimeLibraries.push({
      apkEntry: library.apkEntry,
      linkerName: library.linkerName,
      loadBias: library.loadBias,
      runtimeStart: library.runtimeStart,
      runtimeEnd: library.runtimeEnd,
      mappedBytes: library.mappedBytes,
      relocationsApplied: library.relocationsApplied,
      packagedPath: "lib/" + originalName
    });
  }
  if (copiedLibraries === 0) throw new Error("Translator link plan contains no relocated libraries");

  const apkAssets = path.join(extracted, "assets");
  await copyTree(apkAssets, assets);

  // Preserve Android-side metadata/resources separately from Bedrock's own
  // assets namespace so the future Android resource adapter has the originals.
  const androidResources = path.join(assets, "android-resources");
  const copiedAndroidManifest = await copyOptionalFile(
    path.join(extracted, "AndroidManifest.xml"), path.join(androidResources, "AndroidManifest.xml"));
  const copiedResourceTable = await copyOptionalFile(
    path.join(extracted, "resources.arsc"), path.join(androidResources, "resources.arsc"));
  const copiedResourceDirectory = await copyOptionalTree(
    path.join(extracted, "res"), path.join(androidResources, "res"));
  const copiedAndroidResources = copiedAndroidManifest || copiedResourceTable || copiedResourceDirectory;

  for (const name of ["call-graph-summary.json", "apk-assets-manifest.json"]) {
    const source = path.join(translated, name);
    try {
      const stat = await lstat(source);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new TypeError("Translator report is not a regular file: " + source);
      await copyFile(source, path.join(code, name));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  const runtimeDirectory = path.join(code, "runtime");
  const elfDirectory = path.join(code, "elf");
  const androidDirectory = path.join(code, "android");
  await mkdir(runtimeDirectory, { recursive: true });
  await mkdir(elfDirectory, { recursive: true });
  await mkdir(androidDirectory, { recursive: true });
  for (const [sourceUrl, target] of [
    [new URL("../src/runtime/wasm-function-dispatcher.mjs", import.meta.url), path.join(runtimeDirectory, "wasm-function-dispatcher.mjs")],
    [new URL("../src/runtime/guest-memory.mjs", import.meta.url), path.join(runtimeDirectory, "guest-memory.mjs")],
    [new URL("../src/runtime/guest-execution-runtime.mjs", import.meta.url), path.join(runtimeDirectory, "guest-execution-runtime.mjs")],
    [new URL("../src/runtime/package-runtime.mjs", import.meta.url), path.join(runtimeDirectory, "package-runtime.mjs")],
    [new URL("../src/android/bionic-memory.mjs", import.meta.url), path.join(androidDirectory, "bionic-memory.mjs")],
    [new URL("../src/android/bionic-heap.mjs", import.meta.url), path.join(androidDirectory, "bionic-heap.mjs")],
    [new URL("../src/android/bionic-pthread.mjs", import.meta.url), path.join(androidDirectory, "bionic-pthread.mjs")],
    [new URL("../src/android/bionic-system.mjs", import.meta.url), path.join(androidDirectory, "bionic-system.mjs")],
    [new URL("../src/android/bionic-cxx-abi.mjs", import.meta.url), path.join(androidDirectory, "bionic-cxx-abi.mjs")],
    [new URL("../src/android/bionic-files.mjs", import.meta.url), path.join(androidDirectory, "bionic-files.mjs")],
    [new URL("../src/android/bionic-assets.mjs", import.meta.url), path.join(androidDirectory, "bionic-assets.mjs")],
    [new URL("../src/android/opfs-storage.mjs", import.meta.url), path.join(androidDirectory, "opfs-storage.mjs")],
    [new URL("../src/android/bionic-jni.mjs", import.meta.url), path.join(androidDirectory, "bionic-jni.mjs")],
    [new URL("../src/android/bionic-jni-shared-state.mjs", import.meta.url), path.join(androidDirectory, "bionic-jni-shared-state.mjs")],
    [new URL("../src/android/bionic-jni-monitors.mjs", import.meta.url), path.join(androidDirectory, "bionic-jni-monitors.mjs")],
    [new URL("../src/android/android-java-framework.mjs", import.meta.url), path.join(androidDirectory, "android-java-framework.mjs")],
    [new URL("../src/android/android-game-activity.mjs", import.meta.url), path.join(androidDirectory, "android-game-activity.mjs")],
    [new URL("../src/android/android-native-window.mjs", import.meta.url), path.join(androidDirectory, "android-native-window.mjs")],
    [new URL("../src/android/android-egl.mjs", import.meta.url), path.join(androidDirectory, "android-egl.mjs")],
    [new URL("../src/android/android-gles.mjs", import.meta.url), path.join(androidDirectory, "android-gles.mjs")],
    [new URL("../src/android/android-input.mjs", import.meta.url), path.join(androidDirectory, "android-input.mjs")],
    [new URL("../src/android/android-input-browser.mjs", import.meta.url), path.join(androidDirectory, "android-input-browser.mjs")],
    [new URL("../src/android/android-game-activity-lifecycle.mjs", import.meta.url), path.join(androidDirectory, "android-game-activity-lifecycle.mjs")],
    [new URL("../src/android/bionic-tls.mjs", import.meta.url), path.join(androidDirectory, "bionic-tls.mjs")],
    [new URL("../src/elf/reader.mjs", import.meta.url), path.join(elfDirectory, "reader.mjs")],
    [new URL("../src/elf/constants.mjs", import.meta.url), path.join(elfDirectory, "constants.mjs")],
    [new URL("../src/elf/dynamic-linker.mjs", import.meta.url), path.join(elfDirectory, "dynamic-linker.mjs")],
    [new URL("../src/elf/linker-scope.mjs", import.meta.url), path.join(elfDirectory, "linker-scope.mjs")],
    [new URL("../src/elf/loader.mjs", import.meta.url), path.join(elfDirectory, "loader.mjs")],
    [new URL("../src/elf/package-loader.mjs", import.meta.url), path.join(elfDirectory, "package-loader.mjs")]
  ]) {
    const source = fileURLToPath(sourceUrl);
    const stat = await lstat(source);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new TypeError("EaglerRock runtime source is not a regular file: " + source);
    await copyFile(source, target);
  }

  const apkManifestCopied = await copyOptionalFile(
    path.join(extracted, "eaglerrock-apk-manifest.json"), path.join(code, "eaglerrock-apk-manifest.json"));
  const runtimeManifest = {
    format: "eaglerrock-runtime-inputs-v1",
    dispatcherModule: "runtime/wasm-function-dispatcher.mjs",
    executionRuntimeModule: "runtime/guest-execution-runtime.mjs",
    packageRuntimeModule: "runtime/package-runtime.mjs",
    bionicMemoryModule: "android/bionic-memory.mjs",
    bionicHeapModule: "android/bionic-heap.mjs",
    bionicPthreadModule: "android/bionic-pthread.mjs",
    bionicSystemModule: "android/bionic-system.mjs",
    bionicCxxAbiModule: "android/bionic-cxx-abi.mjs",
    bionicFileModule: "android/bionic-files.mjs",
    bionicAssetModule: "android/bionic-assets.mjs",
    opfsStorageModule: "android/opfs-storage.mjs",
    bionicJniModule: "android/bionic-jni.mjs",
    bionicJniSharedStateModule: "android/bionic-jni-shared-state.mjs",
    bionicJniMonitorsModule: "android/bionic-jni-monitors.mjs",
    androidJavaFrameworkModule: "android/android-java-framework.mjs",
    androidGameActivityModule: "android/android-game-activity.mjs",
    androidNativeWindowModule: "android/android-native-window.mjs",
    androidEglModule: "android/android-egl.mjs",
    androidGlesModule: "android/android-gles.mjs",
    androidInputModule: "android/android-input.mjs",
    androidInputBrowserModule: "android/android-input-browser.mjs",
    androidGameActivityLifecycleModule: "android/android-game-activity-lifecycle.mjs",
    androidApiLevel: 35,
    bionicTlsModule: "android/bionic-tls.mjs",
    guestMemoryModule: "runtime/guest-memory.mjs",
    elfReaderModule: "elf/reader.mjs",
    elfDynamicLinkerModule: "elf/dynamic-linker.mjs",
    elfLinkScopeModule: "elf/linker-scope.mjs",
    elfLoaderModule: "elf/loader.mjs",
    elfPackageLoaderModule: "elf/package-loader.mjs",
    apkManifest: apkManifestCopied ? "eaglerrock-apk-manifest.json" : null,
    androidResourcesRoot: copiedAndroidResources ? "assets/android-resources/" : null,
    root: plan.root,
    guestMemoryBase: plan.guestMemoryBase,
    reservationWindow,
    sharedMemory: true,
    libraries: runtimeLibraries,
    dispatchManifest: "eaglerrock-dispatch-manifest.json",
    translatedFunctions: dispatch.translatedFunctions,
    skippedFunctions: dispatch.skippedFunctions,
    unresolvedImports: plan.unresolvedImports || [],
    externalDependencies: plan.externalDependencies || [],
    importStubs: plan.importStubs || []
  };
  await writeFile(path.join(code, "eaglerrock-runtime-manifest.json"), JSON.stringify(runtimeManifest, null, 2) + "\n");

  const bootStatus = {
    format: "eaglerrock-boot-readiness-v1",
    bootable: false,
    translatedFunctions: dispatch.translatedFunctions,
    wasmBatches: dispatch.moduleCount,
    relocatedLibraries: copiedLibraries,
    blockers: [
      "Normal browser game startup remains gated by the non-bootable status; the opt-in runtime probe loads the PAK module graph, runs ELF constructors and JNI_OnLoad, then attempts the APK-registered GameActivity initializer, lifecycle callbacks and EGL surface creation; this is not a playable game loop.",
      "The Bionic memory/string, C++ static/thread destructor registration and guard words, native Android logging, bounded heap, static TLS template, initial pthread mutex/condition/rwlock synchronization, once controls, thread naming, basic thread attributes and key/value slots, POSIX file-descriptor subset, OPFS-backed app-data persistence, partial JNI invocation tables, Java System/File/Context/PackageManager bridges, native AAssetManager asset read/seek/directory APIs, browser-backed ANativeWindow, EGL/WebGL2, partial GLES3/WebGL2, NDK input queue and browser lifecycle foundations are present; pthread_create/join, per-thread TLS lifecycle/destructors, full Activity lifecycle and much of the Android Java API remain incomplete.",
      "The actual APK constructor chain, root JNI_OnLoad, GameActivity initializer and graphics surface callbacks have not yet been validated against a real package; unresolved imports, unsupported relocations or guest instructions will stop the probe at the first real failure.",
      "Full GLES coverage and visible frame presentation, GameActivity MotionEvent/KeyEvent delivery, Android audio, and Bedrock game startup are not yet complete."
    ]
  };
  await writeFile(path.join(code, "eaglerrock-boot-status.json"), JSON.stringify(bootStatus, null, 2) + "\n");
  return {
    payload,
    copiedModules: dispatch.moduleCount,
    translatedFunctions: dispatch.translatedFunctions,
    copiedLibraries,
    copiedAndroidResources,
    assetRoot: apkAssets,
    bootable: false,
    blockers: bootStatus.blockers
  };
}
