import { createHash } from "node:crypto";
import { brotliCompressSync, constants as zc } from "node:zlib";
import { access, cp, lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";

const work = path.resolve(process.argv[2] ?? "build/android");
const payload = path.join(work, "payload");
const code = path.join(payload, "code");
const packageDirectory = path.join(work, "package");
const staging = packageDirectory + ".runtime-refresh-" + process.pid;
const backup = packageDirectory + ".runtime-backup-" + process.pid;

const runtimeFiles = [
  ["src/runtime/wasm-function-dispatcher.mjs", "runtime/wasm-function-dispatcher.mjs"],
  ["src/runtime/guest-memory.mjs", "runtime/guest-memory.mjs"],
  ["src/runtime/guest-execution-runtime.mjs", "runtime/guest-execution-runtime.mjs"],
  ["src/runtime/package-runtime.mjs", "runtime/package-runtime.mjs"],
  ["src/android/bionic-memory.mjs", "android/bionic-memory.mjs"],
  ["src/android/bionic-heap.mjs", "android/bionic-heap.mjs"],
  ["src/android/bionic-pthread.mjs", "android/bionic-pthread.mjs"],
  ["src/android/bionic-system.mjs", "android/bionic-system.mjs"],
  ["src/android/bionic-cxx-abi.mjs", "android/bionic-cxx-abi.mjs"],
  ["src/android/bionic-files.mjs", "android/bionic-files.mjs"],
  ["src/android/bionic-assets.mjs", "android/bionic-assets.mjs"],
  ["src/android/opfs-storage.mjs", "android/opfs-storage.mjs"],
  ["src/android/bionic-jni.mjs", "android/bionic-jni.mjs"],
  ["src/android/bionic-jni-shared-state.mjs", "android/bionic-jni-shared-state.mjs"],
  ["src/android/bionic-jni-monitors.mjs", "android/bionic-jni-monitors.mjs"],
  ["src/android/android-java-framework.mjs", "android/android-java-framework.mjs"],
  ["src/android/android-game-activity.mjs", "android/android-game-activity.mjs"],
  ["src/android/android-native-window.mjs", "android/android-native-window.mjs"],
  ["src/android/android-egl.mjs", "android/android-egl.mjs"],
  ["src/android/android-gles.mjs", "android/android-gles.mjs"],
  ["src/android/android-input.mjs", "android/android-input.mjs"],
  ["src/android/android-input-browser.mjs", "android/android-input-browser.mjs"],
  ["src/android/android-game-activity-lifecycle.mjs", "android/android-game-activity-lifecycle.mjs"],
  ["src/android/bionic-tls.mjs", "android/bionic-tls.mjs"],
  ["src/elf/reader.mjs", "elf/reader.mjs"],
  ["src/elf/constants.mjs", "elf/constants.mjs"],
  ["src/elf/dynamic-linker.mjs", "elf/dynamic-linker.mjs"],
  ["src/elf/linker-scope.mjs", "elf/linker-scope.mjs"],
  ["src/elf/loader.mjs", "elf/loader.mjs"],
  ["src/elf/package-loader.mjs", "elf/package-loader.mjs"]
];

const moduleFields = {
  dispatcherModule: "runtime/wasm-function-dispatcher.mjs",
  guestMemoryModule: "runtime/guest-memory.mjs",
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
  bionicTlsModule: "android/bionic-tls.mjs",
  elfReaderModule: "elf/reader.mjs",
  elfDynamicLinkerModule: "elf/dynamic-linker.mjs",
  elfLinkScopeModule: "elf/linker-scope.mjs",
  elfLoaderModule: "elf/loader.mjs",
  elfPackageLoaderModule: "elf/package-loader.mjs"
};

const blockers = [
  "Normal browser game startup remains gated by the non-bootable status; the opt-in runtime probe loads the PAK module graph, runs ELF constructors and JNI_OnLoad, then attempts the APK-registered GameActivity initializer, lifecycle callbacks and EGL surface creation; this is not a playable game loop.",
  "The Bionic memory/string, C++ static/thread destructor registration and guard words, native Android logging, bounded heap, static TLS template, initial pthread mutex/condition/rwlock synchronization, once controls, thread naming, basic thread attributes and key/value slots, POSIX file-descriptor subset, OPFS-backed app-data persistence, partial JNI invocation tables, Java System/File/Context/PackageManager bridges, native AAssetManager asset read/seek/directory APIs, browser-backed ANativeWindow, EGL/WebGL2, partial GLES3/WebGL2, NDK input queue and browser lifecycle foundations are present; pthread_create/join, per-thread TLS lifecycle/destructors, full Activity lifecycle and much of the Android Java API remain incomplete.",
  "The actual APK constructor chain, root JNI_OnLoad, GameActivity initializer and graphics surface callbacks have not yet been validated against a real package; unresolved imports, unsupported relocations or guest instructions will stop the probe at the first real failure.",
  "Full GLES coverage and visible frame presentation, GameActivity MotionEvent/KeyEvent delivery, Android audio, and Bedrock game startup are not yet complete."
];

async function regularFile(file) {
  const st = await lstat(file);
  if (st.isSymbolicLink() || !st.isFile()) throw new TypeError("Expected a regular file: " + file);
}
async function copyRuntimeSources() {
  for (const [sourceRelative, targetRelative] of runtimeFiles) {
    const source = path.resolve(sourceRelative);
    const target = path.join(code, ...targetRelative.split("/"));
    await regularFile(source);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(source, target);
  }
}
async function walk(root, current = root, out = []) {
  for (const item of await readdir(current, { withFileTypes: true })) {
    const absolute = path.join(current, item.name);
    const st = await lstat(absolute);
    if (st.isSymbolicLink()) throw new TypeError("Refusing symlink in runtime payload: " + absolute);
    if (st.isDirectory()) await walk(root, absolute, out);
    else if (st.isFile()) out.push({ absolute, relative: path.relative(root, absolute).split(path.sep).join("/") });
    else throw new TypeError("Unsupported payload entry: " + absolute);
  }
  out.sort((a, b) => a.relative.localeCompare(b.relative, "en"));
  return out;
}
function guestPath(group, relative) {
  return group === "code" ? relative : group + "/" + relative;
}
function compress(bytes) {
  return brotliCompressSync(bytes, {
    params: {
      [zc.BROTLI_PARAM_QUALITY]: 5,
      [zc.BROTLI_PARAM_MODE]: zc.BROTLI_MODE_GENERIC
    }
  });
}
async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex").slice(0, 16);
}
async function rebuildMainPakIncrementally(index, metadata, oldPakPath, outputPakPath, payloadFiles, changedPaths) {
  const oldPak = await open(oldPakPath, "r");
  const outputPak = await open(outputPakPath, "w");
  const nextIndex = Object.create(null);
  for (const [key, row] of Object.entries(index)) if (row[0] === "extra") nextIndex[key] = row;
  const nextGroups = {};
  let mainCursor = 0;
  let writtenEntries = 0;
  try {
    for (const group of ["code", "lib", "assets"]) {
      const groupFiles = payloadFiles[group];
      const oldBase = metadata.groups?.[group]?.[0];
      const oldLength = metadata.groups?.[group]?.[1];
      if (!Number.isSafeInteger(oldBase) || !Number.isSafeInteger(oldLength)
          || oldBase < 0 || oldLength < 0 || oldBase + oldLength > metadata.size) {
        throw new TypeError("Existing package has invalid " + group + " group offsets");
      }
      const groupStart = mainCursor;
      let groupOffset = 0;
      for (const file of groupFiles) {
        const key = guestPath(group, file.relative);
        const previous = index[key];
        let packed;
        if (previous && previous[0] === group && !changedPaths.has(key)) {
          const [, offset, length, kind] = previous;
          if (kind !== 1 || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
              || offset < 0 || length < 0 || offset + length > oldLength) {
            throw new TypeError("Existing package index has an invalid entry: " + key);
          }
          packed = Buffer.alloc(length);
          let read = 0;
          while (read < length) {
            const result = await oldPak.read(packed, read, length - read, oldBase + offset + read);
            if (result.bytesRead <= 0) throw new Error("Unexpected EOF reading existing PAK entry: " + key);
            read += result.bytesRead;
          }
        } else {
          packed = compress(await readFile(file.absolute));
        }
        nextIndex[key] = [group, groupOffset, packed.length, 1,
          previous && previous[0] === group && !changedPaths.has(key) ? previous[4] : (await lstat(file.absolute)).size];
        let written = 0;
        while (written < packed.length) {
          const result = await outputPak.write(packed, written, packed.length - written, mainCursor + written);
          if (result.bytesWritten <= 0) throw new Error("Unable to write refreshed PAK entry: " + key);
          written += result.bytesWritten;
        }
        groupOffset += packed.length;
        mainCursor += packed.length;
        writtenEntries++;
      }
      nextGroups[group] = [groupStart, groupOffset];
    }
  } finally {
    await oldPak.close();
    await outputPak.close();
  }
  return { index: nextIndex, groups: nextGroups, size: mainCursor, writtenEntries };
}

async function main() {
  await access(path.join(payload, "code", "eaglerrock-runtime-manifest.json"));
  await access(path.join(payload, "code", "eaglerrock-dispatch-manifest.json"));
  await access(path.join(payload, "code", "wasm", "wasm-batches"));
  await access(path.join(packageDirectory, "eaglerrock.pak"));
  await access(path.join(packageDirectory, "eaglerrock-index.json"));
  await access(path.join(packageDirectory, "eaglerrock-package.json"));

  process.stdout.write("Refreshing runtime files only; translated functions and WASM batches will not be regenerated.\n");
  await copyRuntimeSources();

  const runtimeManifestPath = path.join(code, "eaglerrock-runtime-manifest.json");
  const runtimeManifest = JSON.parse(await readFile(runtimeManifestPath, "utf8"));
  if (runtimeManifest?.format !== "eaglerrock-runtime-inputs-v1") throw new TypeError("Unsupported runtime manifest");
  Object.assign(runtimeManifest, moduleFields, { androidApiLevel: 35 });
  await writeFile(runtimeManifestPath, JSON.stringify(runtimeManifest, null, 2) + "\n");

  const dispatch = JSON.parse(await readFile(path.join(code, "eaglerrock-dispatch-manifest.json"), "utf8"));
  const bootStatus = {
    format: "eaglerrock-boot-readiness-v1",
    bootable: false,
    translatedFunctions: dispatch.translatedFunctions,
    wasmBatches: dispatch.moduleCount,
    relocatedLibraries: runtimeManifest.libraries?.length ?? 0,
    blockers
  };
  await writeFile(path.join(code, "eaglerrock-boot-status.json"), JSON.stringify(bootStatus, null, 2) + "\n");

  const index = JSON.parse(await readFile(path.join(packageDirectory, "eaglerrock-index.json"), "utf8"));
  const metadata = JSON.parse(await readFile(path.join(packageDirectory, "eaglerrock-package.json"), "utf8"));
  const groups = {};
  for (const group of ["code", "lib", "assets"]) {
    const directory = path.join(payload, group);
    groups[group] = await walk(directory);
    if (groups[group].length === 0) throw new TypeError("Required package group is empty: " + group);
  }
  const changedPaths = new Set([
    ...runtimeFiles.map(([, target]) => target),
    "eaglerrock-runtime-manifest.json",
    "eaglerrock-boot-status.json"
  ]);
  await rm(staging, { recursive: true, force: true });
  await cp(packageDirectory, staging, { recursive: true });
  const patched = await rebuildMainPakIncrementally(
    index, metadata,
    path.join(packageDirectory, "eaglerrock.pak"),
    path.join(staging, "eaglerrock.pak"),
    groups, changedPaths
  );
  const mainVersion = await hashFile(path.join(staging, "eaglerrock.pak"));
  const nextMetadata = {
    ...metadata,
    size: patched.size,
    version: mainVersion,
    groups: { ...patched.groups, ...(metadata.groups?.extra ? { extra: metadata.groups.extra } : {}) },
    boot: { bootable: false, blockers }
  };
  await writeFile(path.join(staging, "eaglerrock-index.json"), JSON.stringify(patched.index));
  await writeFile(path.join(staging, "eaglerrock-package.json"), JSON.stringify(nextMetadata, null, 2) + "\n");

  await rm(backup, { recursive: true, force: true });
  await rename(packageDirectory, backup);
  try {
    await rename(staging, packageDirectory);
  } catch (error) {
    await rename(backup, packageDirectory);
    throw error;
  }
  await rm(backup, { recursive: true, force: true });
  process.stdout.write(JSON.stringify({
    package: packageDirectory,
    translatedFunctionsPreserved: dispatch.translatedFunctions,
    wasmBatchesPreserved: dispatch.moduleCount,
    runtimeFilesRefreshed: runtimeFiles.length,
    packageEntries: Object.keys(patched.index).length,
    mainBytes: patched.size,
    mainVersion,
    recompressedEntries: [...changedPaths].filter(key => patched.index[key]).length,
    reusedCompressedEntries: patched.writtenEntries - [...changedPaths].filter(key => patched.index[key]).length,
    bootable: false,
    blockers
  }, null, 2) + "\n");
}
main().catch(async error => {
  await rm(staging, { recursive: true, force: true }).catch(() => {});
  process.stderr.write("Runtime-only refresh failed: " + (error?.stack ?? error) + "\n");
  process.exitCode = 1;
});
