import { createGuestMemoryMapper } from "./guest-memory.mjs";
import { createGuestExecutionRuntime } from "./guest-execution-runtime.mjs";
import { loadPackagedElfLibrarySet } from "../elf/package-loader.mjs";
import { registerBionicMemoryImports } from "../android/bionic-memory.mjs";
import { createBionicHeap, registerBionicHeapImports } from "../android/bionic-heap.mjs";
import { initializeBionicTlsModules, registerBionicTlsImports } from "../android/bionic-tls.mjs";
import { registerBionicPthreadImports } from "../android/bionic-pthread.mjs";
import { registerBionicSystemImports } from "../android/bionic-system.mjs";
import { registerBionicCxxAbiImports } from "../android/bionic-cxx-abi.mjs";
import { createBionicFileSystem, registerBionicFileImports } from "../android/bionic-files.mjs";
import { createOpfsFileStore } from "../android/opfs-storage.mjs";
import { registerBionicJniRuntime } from "../android/bionic-jni.mjs";
import { registerAndroidJavaFramework } from "../android/android-java-framework.mjs";
import { createAndroidGameActivityRuntime } from "../android/android-game-activity.mjs";
import { createAndroidNativeWindow, registerAndroidNativeWindowImports } from "../android/android-native-window.mjs";
import { registerAndroidEglImports } from "../android/android-egl.mjs";
import { registerAndroidGlesImports } from "../android/android-gles.mjs";
import { AndroidInputRuntime, registerAndroidInputImports } from "../android/android-input.mjs";
import { bindAndroidInputEvents } from "../android/android-input-browser.mjs";
import { bindAndroidGameActivityLifecycle } from "../android/android-game-activity-lifecycle.mjs";
import { createBionicAssetManager } from "../android/bionic-assets.mjs";
import { parseElf64 } from "../elf/reader.mjs";
import { parseElfDynamic } from "../elf/dynamic-linker.mjs";

function parseJsonBytes(bytes, label) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new TypeError("Package reader returned invalid " + label + " bytes");
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw new TypeError("Invalid " + label + " JSON: " + error.message);
  }
}

/**
 * Construct the runtime directly from verified PAK entries.
 *
 * readFile(path) must return a verified Uint8Array from the package reader.
 * Runtime JSON and WASM batch paths are under code/; relocated ELF paths are
 * resolved by the runtime manifest (normally lib/<name>).
 */
export async function createPackagedGuestRuntime({
  readFile,
  listFiles = async () => [],
  runtimeManifestPath = "eaglerrock-runtime-manifest.json",
  initialMemoryPages = 256,
  maximumMemoryPages = 32767,
  maximumCachedBatches = 16,
  maxGuestDispatches = 1_000_000,
  stackBytes = 8 * 1024 * 1024,
  heapOptions = {},
  fileStorage = null,
  logFileOutput = () => {},
  androidApiLevel = null,
  canvas = null,
  surfaceWidth = 1280,
  surfaceHeight = 720,
  inputTarget = null,
  inputCanvas = canvas
} = {}) {
  if (typeof readFile !== "function") throw new TypeError("A verified package readFile(path) callback is required");
  if (!Number.isSafeInteger(initialMemoryPages) || initialMemoryPages < 16
      || !Number.isSafeInteger(maximumMemoryPages)
      || maximumMemoryPages < initialMemoryPages || maximumMemoryPages > 32767) {
    throw new RangeError("Shared-memory page limits must satisfy 16 <= initial <= maximum <= 32767");
  }

  const runtimeManifest = parseJsonBytes(
    await readFile(runtimeManifestPath), "runtime manifest");
  if (runtimeManifest?.format !== "eaglerrock-runtime-inputs-v1"
      || runtimeManifest.sharedMemory !== true
      || typeof runtimeManifest.dispatchManifest !== "string"
      || typeof runtimeManifest.guestMemoryBase !== "string") {
    throw new TypeError("Unsupported EaglerRock runtime manifest");
  }
  const dispatchPath = runtimeManifest.dispatchManifest;
  const dispatchManifest = parseJsonBytes(await readFile(dispatchPath), "dispatch manifest");

  const memory = new WebAssembly.Memory({
    initial: initialMemoryPages,
    maximum: maximumMemoryPages,
    shared: true
  });
  const importStubs = runtimeManifest.importStubs ?? [];
  if (!Array.isArray(importStubs)) throw new TypeError("Runtime manifest importStubs must be an array");
  const reservedGuestRanges = importStubs.map(stub => {
    let address;
    try { address = BigInt(stub.address); }
    catch { throw new TypeError("Runtime manifest contains an invalid import-stub address"); }
    if (address < 0n || address > 0xfffffffffffffffbn || (address & 3n) !== 0n) {
      throw new RangeError("Runtime manifest import-stub address is not an aligned uint64 range");
    }
    return { start: address, end: address + 8n };
  });
  let importStubMemoryRange = null;
  if (importStubs.length > 0) {
    const addrs = importStubs.map(s => BigInt(s.address)).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    const stubBase = addrs[0] & ~0xfffn;
    const stubEnd = (addrs[addrs.length - 1] + 0x1000n) & ~0xfffn;
    importStubMemoryRange = { guestStart: stubBase, guestEnd: stubEnd };
  }

  const guestMemory = createGuestMemoryMapper({
    memory,
    maximumBytes: maximumMemoryPages * 65536,
    shared: true,
    linearBaseGuestAddress: BigInt(runtimeManifest.guestMemoryBase),
    reservedGuestRanges: importStubMemoryRange ? [] : reservedGuestRanges
  });
  if (importStubMemoryRange) {
    guestMemory.mapRegion({
      guestAddress: importStubMemoryRange.guestStart,
      size: Number(importStubMemoryRange.guestEnd - importStubMemoryRange.guestStart),
      permissions: "rw",
      zeroFill: true,
      alignment: 16,
      name: "import-stubs"
    });
  }
  const librarySet = await loadPackagedElfLibrarySet({
    memory: guestMemory,
    runtimeManifest,
    readFile
  });
  const tlsHost = {
    allocateRuntime: guestMemory.allocateRuntime,
    readGuest: guestMemory.readGuest,
    writeGuest: guestMemory.writeGuest,
    setTpidrEl0: guestMemory.setTpidrEl0,
    tlsRange: null
  };
  const tlsLibraries = Array.from(librarySet.libraries.values()).filter(library => !library.external);
  const tls = initializeBionicTlsModules(tlsHost, tlsLibraries);

  const runtime = createGuestExecutionRuntime({
    memory,
    guestMemory,
    guestMemoryBase: BigInt(runtimeManifest.guestMemoryBase),
    librarySet,
    importStubs,
    dispatchManifest,
    loadBytes: file => readFile(file),
    maximumMemoryPages,
    maximumCachedBatches,
    maxGuestDispatches,
    stackBytes
  });

  if (importStubMemoryRange) {
    const dataPtrSymbols = new Set(["environ", "__environ", "_environ", "__progname", "program_invocation_name", "program_invocation_short_name"]);
    const emptyEnvPtr = guestMemory.allocateRuntime(16, 8, "guest-empty-envp");
    const z8 = new Uint8Array(8);
    guestMemory.writeGuest(emptyEnvPtr, z8);
    guestMemory.writeGuest(emptyEnvPtr + 8n, z8);
    const ptrBuf = new Uint8Array(8);
    new DataView(ptrBuf.buffer).setBigUint64(0, BigInt(emptyEnvPtr), true);
    for (const stub of importStubs) {
      const name = stub?.symbol || stub?.name;
      if (!dataPtrSymbols.has(name)) continue;
      try { guestMemory.writeGuest(BigInt(stub.address), ptrBuf); } catch {}
    }
  }

  const tlsImportHost = {
    registerImport: runtime.registerImport.bind(runtime),
    imports: new Map(),
    importNames: new Map(),
    readGuest: guestMemory.readGuest,
    writeGuest: guestMemory.writeGuest,
    tlsModules: tls.modules,
    tlsSize: tls.size,
    threadPointer: tls.threadPointer,
    getTpidrEl0: guestMemory.getTpidrEl0
  };
  const bionicTlsImports = registerBionicTlsImports(tlsImportHost, importStubs, tls.modules);
  const bionicHeap = createBionicHeap(guestMemory, heapOptions);
  const bionicHeapImports = registerBionicHeapImports(runtime, bionicHeap, importStubs);
  const bionicMemoryImports = registerBionicMemoryImports(runtime, importStubs);
  const bionicPthreadImports = registerBionicPthreadImports(runtime, importStubs);
  const bionicCxxAbiImports = registerBionicCxxAbiImports(runtime, importStubs);
  const configuredApiLevel = androidApiLevel ?? runtimeManifest.androidApiLevel ?? 35;
  const bionicSystemImports = registerBionicSystemImports(runtime, importStubs, {
    apiLevel: configuredApiLevel,
    onLog: entry => logFileOutput(entry.priority, "[" + entry.tag + "] " + entry.message)
  });
  let activeFileStorage = fileStorage, fileStorageError = null;
  if (activeFileStorage === null && typeof globalThis.navigator?.storage?.getDirectory === "function") {
    try { activeFileStorage = await createOpfsFileStore(); }
    catch (error) { fileStorageError = error?.message ?? String(error); }
  }
  const bionicFileSystem = createBionicFileSystem({
    readPackageFile: readFile,
    storage: activeFileStorage,
    log: logFileOutput
  });
  const bionicFileImports = registerBionicFileImports(runtime, bionicFileSystem, importStubs);
  await bionicFileSystem.primeStorage();
  await bionicFileSystem.primePackageAssets(await listFiles("assets/"));
  const javaFileSystem = Object.freeze({
    stat: (path, options) => bionicFileSystem.statInfoAsync(path, options),
    createFile: path => bionicFileSystem.createFile(path),
    mkdir: async (path, options) => { await bionicFileSystem.mkdir(path, options); return true; },
    unlink: async path => { await bionicFileSystem.unlink(path); return true; },
    rename: async (source, destination) => { await bionicFileSystem.rename(source, destination); return true; },
    writeFile: (path, bytes) => bionicFileSystem.writeFile(path, bytes)
  });
  const jniHost = {
    memory,
    allocateRuntime: guestMemory.allocateRuntime,
    registerImport: runtime.registerRuntimeImport,
    readGuest: guestMemory.readGuest,
    writeGuest: guestMemory.writeGuest,
    guestOffset: guestMemory.guestToOffset,
    imports: runtime.imports,
    importNames: runtime.importNames,
    _mainThreadContext: Object.freeze({ threadId: 1 }),
    _activeThreadContext: Object.freeze({ threadId: 1 }),
    androidAppFilesystem: javaFileSystem,
    androidSystemPropertyRuntime: { deviceApiLevel: configuredApiLevel ?? 35, properties: new Map() }
  };
  const jniRuntime = registerBionicJniRuntime(jniHost);
  jniHost.jniRuntime = jniRuntime;
  jniHost.maxDispatches = maxGuestDispatches;
  if (!Number.isSafeInteger(surfaceWidth) || surfaceWidth <= 0
      || !Number.isSafeInteger(surfaceHeight) || surfaceHeight <= 0) {
    throw new RangeError("Native window dimensions must be positive integers");
  }
  jniHost.androidNativeWindowRuntime = null;
  const nativeWindowRuntime = canvas != null || typeof globalThis.OffscreenCanvas === "function"
    ? createAndroidNativeWindow(jniHost, { canvas, width: surfaceWidth, height: surfaceHeight })
    : null;
  jniHost.androidNativeWindowRuntime = nativeWindowRuntime;
  const nativeWindowImports = registerAndroidNativeWindowImports(jniHost, importStubs);
  const eglRegistration = registerAndroidEglImports(jniHost, importStubs, {
    windowRuntime: nativeWindowRuntime
  });
  const androidEglRuntime = eglRegistration.runtime;
  const glesImports = registerAndroidGlesImports(jniHost, importStubs, {
    eglRuntime: androidEglRuntime
  });
  const androidGlesRuntime = jniHost.androidGlesRuntime;
  const androidInputRuntime = new AndroidInputRuntime(jniHost);
  const inputImports = registerAndroidInputImports(jniHost, importStubs, {
    runtime: androidInputRuntime
  });
  const inputBinding = inputTarget == null ? null : bindAndroidInputEvents(androidInputRuntime, {
    target: inputTarget,
    canvas: inputCanvas ?? inputTarget,
    onError: error => logFileOutput(2, "[input] " + String(error?.message ?? error))
  });
  jniHost.androidAppPaths = {
    internalDataPath: "/data/user/0/com.mojang.minecraftpe/files",
    externalDataPath: "/storage/emulated/0/Android/data/com.mojang.minecraftpe/files",
    obbPath: "/storage/emulated/0/Android/obb/com.mojang.minecraftpe"
  };
  jniHost.callGuestFunctionAsync = async (address, args) => {
    const result = await runtime.invokeGuest(address, { args });
    return Object.freeze({ value: result.x0, dispatches: result.dispatches, result });
  };
  jniHost.callRegisteredNativeAsync = async (className, methodName, signature, receiver, args = []) => {
    const methods = jniRuntime.registeredNatives.get(className);
    const method = Array.isArray(methods)
      ? methods.find(item => item.name === methodName && item.signature === signature) : null;
    if (!method) throw new Error("APK has not registered native method " + className + "." + methodName + signature);
    const result = await runtime.invokeGuest(method.address, {
      args: [jniRuntime.jniEnvPointer, BigInt(receiver), ...args]
    });
    return Object.freeze({ value: result.x0, dispatches: result.dispatches, result });
  };
  const assetManager = createBionicAssetManager({
    readAsset: path => readFile("assets/" + path),
    listAssets: listFiles,
    allocateRuntime: guestMemory.allocateRuntime
  });
  const bionicAssetImports = assetManager.register(runtime, importStubs);
  const fallbackImportLog = new Set();
  const fallbackImports = runtime.registerFallbackImports((stub, guestAddress, context) => {
    const symbol = stub?.symbol ?? stub?.name ?? ("0x" + guestAddress.toString(16));
    if (!fallbackImportLog.has(symbol)) {
      fallbackImportLog.add(symbol);
      logFileOutput(5, "[imports] fallback stub invoked: " + symbol + " @0x" + guestAddress.toString(16));
    }
    if (symbol === "abort" || symbol === "__stack_chk_fail" || symbol === "__assert_fail" || symbol === "__assert2") {
      logFileOutput(2, "[imports] fatal stub invoked: " + symbol + " @0x" + guestAddress.toString(16));
      throw new Error("Guest called fatal import " + symbol);
    }
  });
  if (fallbackImports.registered > 0) {
    logFileOutput(5, "[imports] registered " + fallbackImports.registered + " fallback import stubs (return 0)");
  }
  const javaAssetManager = jniRuntime.createJavaObject("android/content/res/AssetManager");
  const javaActivity = jniRuntime.createJavaObject("com/mojang/minecraftpe/MainActivity");
  const androidJavaFrameworkRuntime = registerAndroidJavaFramework(jniHost, {
    apiLevel: configuredApiLevel ?? 35,
    activity: javaActivity,
    assetManager: javaAssetManager,
    filesystem: javaFileSystem,
    onLog: (level, message) => logFileOutput(2, "[" + level + "] " + message)
  });
  const gameActivityClass = "com/google/androidgamesdk/GameActivity";
  const gameActivityInitializerSignature = "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Landroid/content/res/AssetManager;[BLandroid/content/res/Configuration;)J";
  const jniNativeExports = new Map();
  jniHost.jniNativeExports = jniNativeExports;
  let androidGameActivityRuntime = null;
  let gameActivityLifecycleBinding = null;
  let jniOnLoadState = "not-started";

  function findGameActivityInitializer() {
    const methods = jniRuntime.registeredNatives.get(gameActivityClass);
    const registered = Array.isArray(methods)
      ? methods.find(method => method.name === "initializeNativeCode"
        && method.signature === gameActivityInitializerSignature) ?? null
      : null;
    if (registered) return registered;
    const rootLibrary = librarySet.libraries.get(librarySet.root);
    const exportEntry = rootLibrary?.exports?.find(symbol => symbol.name === "Java_com_google_androidgamesdk_GameActivity_initializeNativeCode" && symbol.type === 2);
    if (exportEntry) return { name: "initializeNativeCode", signature: gameActivityInitializerSignature, address: rootLibrary.loadBias + BigInt(exportEntry.value) };
    return null;
  }

  function createGameActivityRuntime() {
    if (jniOnLoadState !== "complete") {
      throw new Error("JNI_OnLoad must complete before GameActivity initialization can be resolved");
    }
    if (androidGameActivityRuntime) return androidGameActivityRuntime;
    const initializer = findGameActivityInitializer();
    if (!initializer) {
      throw new Error("GameActivity.initializeNativeCode not found (no JNI registration and no exported symbol); cannot start the Android game process");
    }
    jniNativeExports.set("Java_com_google_androidgamesdk_GameActivity_initializeNativeCode", {
      address: initializer.address
    });
    androidGameActivityRuntime = createAndroidGameActivityRuntime(jniHost, {
      activity: javaActivity,
      assetManager: javaAssetManager,
      internalDataPath: jniHost.androidAppPaths.internalDataPath,
      externalDataPath: jniHost.androidAppPaths.externalDataPath,
      obbPath: jniHost.androidAppPaths.obbPath,
      configurationValues: {
        densityDpi: 160,
        fontScale: 1,
        orientation: (nativeWindowRuntime?.width ?? surfaceWidth) >= (nativeWindowRuntime?.height ?? surfaceHeight) ? 2 : 1,
        screenWidthDp: nativeWindowRuntime?.width ?? surfaceWidth,
        screenHeightDp: nativeWindowRuntime?.height ?? surfaceHeight,
        smallestScreenWidthDp: Math.min(nativeWindowRuntime?.width ?? surfaceWidth, nativeWindowRuntime?.height ?? surfaceHeight),
        keyboard: 1,
        keyboardHidden: 2,
        hardKeyboardHidden: 2,
        navigation: 1,
        navigationHidden: 2,
        touchscreen: 3,
        uiMode: 1
      },
      maxDispatches: maxGuestDispatches
    });
    return androidGameActivityRuntime;
  }

  async function invokeJniOnLoad() {
    if (jniOnLoadState !== "not-started") throw new Error("JNI_OnLoad has already been attempted");
    jniOnLoadState = "running";
    const rootLibrary = librarySet.libraries.get(librarySet.root);
    let entry = rootLibrary?.exports?.find(symbol => symbol.name === "JNI_OnLoad" && symbol.type === 2);
    if (!entry) {
      const rootManifest = runtimeManifest.libraries?.find(l => l.apkEntry === runtimeManifest.root);
      const packagedPath = rootManifest?.packagedPath;
      if (packagedPath) {
        try {
          const bytes = await readFile(packagedPath);
          const elf = parseElf64(bytes);
          const dyn = parseElfDynamic(bytes, elf);
          const sym = (dyn.symbols ?? []).find(s => s.name === "JNI_OnLoad" && s.sectionIndex !== 0);
          if (sym && rootLibrary) {
            const address = rootLibrary.loadBias + BigInt(sym.value);
            entry = { name: sym.name, address, type: sym.type, binding: sym.binding };
            logFileOutput(5, "[jni] resolved JNI_OnLoad from ELF dynsym @0x" + address.toString(16));
          }
        } catch (e) {
          logFileOutput(4, "[jni] JNI_OnLoad dynsym fallback failed: " + (e?.message || e));
        }
      }
    }
    if (!entry) {
      jniOnLoadState = "not-exported";
      return Object.freeze({ called: false, reason: "root-library-does-not-export-JNI_OnLoad" });
    }
    try {
      const result = await runtime.invokeGuest(entry.address, { args: [jniRuntime.javaVmPointer, 0n] });
      let version = Number(BigInt.asIntN(32, result.x0));
      if (version === 0) {
        logFileOutput(4, "[jni] JNI_OnLoad returned 0; assuming JNI_VERSION_1_6 fallback (stalled/partial init path)");
        version = 0x00010006;
      }
      if (![0x00010001, 0x00010002, 0x00010004, 0x00010006].includes(version)) {
        throw new Error("JNI_OnLoad returned an unsupported JNI version: 0x" + version.toString(16));
      }
      jniOnLoadState = "complete";
      return Object.freeze({ called: true, library: rootLibrary.soname, address: entry.address, version, fallback: result.x0 === 0n });
    } catch (error) {
      jniOnLoadState = "failed";
      throw error;
    }
  }

  return Object.freeze({
    runtime,
    bionicMemoryImports,
    bionicHeap,
    bionicHeapImports,
    bionicPthreadImports,
    bionicCxxAbiImports,
    bionicSystemImports,
    bionicFileSystem,
    bionicFileImports,
    jniRuntime,
    jniHost,
    assetManager,
    javaAssetManager,
    javaActivity,
    bionicAssetImports,
    androidJavaFrameworkRuntime,
    nativeWindowRuntime,
    nativeWindowImports,
    androidEglRuntime,
    eglImports: eglRegistration,
    androidGlesRuntime,
    glesImports,
    androidInputRuntime,
    inputImports,
    inputBinding,
    fallbackImports,
    get androidGameActivityRuntime() { return androidGameActivityRuntime; },
    get gameActivityLifecycleBinding() { return gameActivityLifecycleBinding; },
    get gameActivityBootstrapAvailable() {
      return jniOnLoadState === "complete" && findGameActivityInitializer() !== null;
    },
    initializeGameActivity: async () => {
      const gameActivity = createGameActivityRuntime();
      return gameActivity.initializeNativeCodeAsync();
    },
    launchGameActivity: async ({ width = nativeWindowRuntime?.width,
      height = nativeWindowRuntime?.height, format = 4, focused = true, options = {} } = {}) => {
      if (!nativeWindowRuntime) throw new Error("GameActivity launch requires a browser-backed ANativeWindow");
      const gameActivity = createGameActivityRuntime();
      const launched = await gameActivity.launchAsync({ width, height, format, focused, options });
      const browserWindow = globalThis.window;
      const browserDocument = globalThis.document;
      if (browserWindow && browserDocument && !gameActivityLifecycleBinding) {
        gameActivityLifecycleBinding = bindAndroidGameActivityLifecycle(gameActivity, {
          window: browserWindow,
          document: browserDocument,
          canvas: nativeWindowRuntime.canvas,
          getSurfaceSize: () => ({ width: nativeWindowRuntime.width, height: nativeWindowRuntime.height }),
          format,
          onError: (event, error) => logFileOutput(2, "[lifecycle:" + event + "] " + String(error?.message ?? error))
        });
      }
      return Object.freeze({ ...launched, lifecycleBound: gameActivityLifecycleBinding !== null });
    },
    invokeJniOnLoad,
    get jniOnLoadState() { return jniOnLoadState; },
    androidApiLevel: configuredApiLevel,
    fileStorage: activeFileStorage,
    fileStorageError,
    bionicTlsImports,
    tls,
    guestMemory,
    librarySet,
    runtimeManifest,
    dispatchManifest,
    initialize: (options) => runtime.initialize(options),
    finalize: async () => {
      const result = await runtime.finalize();
      await bionicCxxAbiImports.finalizeAll((address, args) => runtime.invokeGuest(address, { args }));
      return result;
    },
    stats: () => Object.freeze({
      ...runtime.stats(),
      fallbackImports: fallbackImports.registered,
      unresolvedImports: librarySet.unresolvedImports?.length ?? 0,
      unresolvedStubbedImports: librarySet.unresolvedStubbedImports?.length ?? 0,
      unresolvedWeakImports: librarySet.unresolvedWeakImports?.length ?? 0
    }),
    close: () => { gameActivityLifecycleBinding?.dispose(); inputBinding?.dispose(); androidInputRuntime.destroy(); bionicFileSystem.closeAll(); assetManager.closeAll(); nativeWindowRuntime?.destroy(); jniRuntime.cleanupCurrentThread(); bionicHeap.close(); return runtime.close(); }
  });
}
