import { createGuestMemoryMapper } from "./guest-memory.mjs";
import { createGuestExecutionRuntime } from "./guest-execution-runtime.mjs";
import { loadPackagedElfLibrarySet } from "../elf/package-loader.mjs";
import { readCString, registerBionicMemoryImports } from "../android/bionic-memory.mjs";
import { registerBionicLibcImports } from "../android/bionic-libc.mjs";
import { createBionicHeap, registerBionicHeapImports } from "../android/bionic-heap.mjs";
import { initializeBionicTlsModules, registerBionicTlsImports } from "../android/bionic-tls.mjs";
import { registerBionicPthreadImports } from "../android/bionic-pthread.mjs";
import { registerBionicSystemImports } from "../android/bionic-system.mjs";
import { registerBionicCxxAbiImports } from "../android/bionic-cxx-abi.mjs";
import { createBionicFileSystem, registerBionicFileImports } from "../android/bionic-files.mjs";
import { registerBionicStdioImports } from "../android/bionic-stdio.mjs";
import { createOpfsFileStore } from "../android/opfs-storage.mjs";
import { registerBionicJniRuntime } from "../android/bionic-jni.mjs";
import { registerAndroidJavaFramework } from "../android/android-java-framework.mjs";
import { registerAndroidJavaCryptoBridge } from "../android/android-java-crypto-bridge.mjs";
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
const LC_ENV = typeof process !== "undefined" ? process.env : {};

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
  maximumMemoryPages = 262144,
  maximumCachedBatches = 64,
  maxCachedSourceBytes = 8 * 1024 * 1024,
  maxGuestDispatches = 1_000_000,
  stackBytes = 8 * 1024 * 1024,
  threadStackBytes = 2 * 1024 * 1024,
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
      || maximumMemoryPages < initialMemoryPages || maximumMemoryPages > 262144) {
    throw new RangeError("Shared memory64 page limits must satisfy 16 <= initial <= maximum <= 262144");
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
    initial: BigInt(initialMemoryPages),
    maximum: BigInt(maximumMemoryPages),
    shared: true,
    address: "i64"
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
    memory64: true,
    linearBaseGuestAddress: BigInt(runtimeManifest.guestMemoryBase),
    reservationWindow: runtimeManifest.reservationWindow === true,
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
    maxCachedSourceBytes,
    maxGuestDispatches,
    stackBytes,
    threadStackBytes,
    // Each guest thread gets a private static-TLS block with the same layout as
    // the main thread's, so `mrs tpidr_el0` resolves to that thread's canary,
    // errno and static TLS variables instead of the main thread's.
    onThreadExit: threadId => __releaseThreadResources(threadId),
    allocateThreadTls: () => {
      const pointer = guestMemory.allocateRuntime(tls.size, tls.alignment, "thread-tls");
      guestMemory.writeGuest(pointer, new Uint8Array(tls.size));
      for (const module of tls.modules.values()) {
        if (!module.fileSize) continue;
        const templateBase = tls.threadPointer + BigInt(module.staticOffset);
        guestMemory.writeGuest(pointer + BigInt(module.staticOffset),
          guestMemory.readGuest(templateBase, module.fileSize));
      }
      return pointer;
    }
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

  // __emutls_get_address (LLVM emulated TLS) - used by libminecraftpe JSON/bootstrap code.
  // Control layout: { size_t size; size_t align; uintptr_t object; void* value; }
  const emutlsObjects = new Map();
  let emutlsLogCount = 0;
  const emutlsGetAddress = async (guest) => {
    const control = BigInt.asUintN(64, BigInt(guest.getX(0)));
    const cached = emutlsObjects.get(control);
    if (cached !== undefined) {
      guest.setX(0, cached);
      return;
    }
    if (control < 0x1000n) {
      console.warn("[emutls] null control x0=0x" + control.toString(16)
        + " lr=0x" + BigInt.asUintN(64, BigInt(guest.getX(30))).toString(16)
        + " sp=0x" + BigInt.asUintN(64, BigInt(guest.getX(31))).toString(16)
        + " x1=0x" + BigInt.asUintN(64, BigInt(guest.getX(1))).toString(16)
        + " pc=" + (guest.getPc ? "0x" + BigInt(guest.getPc()).toString(16) : "?")
        + " tid=" + (guest.activeThreadContext ? guest.activeThreadContext.threadId : "?")
        + " tpidr=0x" + (guest.getTpidrEl0 ? BigInt(guest.getTpidrEl0()).toString(16) : "?"));
      throw new RangeError("__emutls_get_address invalid control 0x" + control.toString(16));
    }
    const ctrl = guestMemory.readGuest(control, 32);
    const view = new DataView(ctrl.buffer, ctrl.byteOffset, ctrl.byteLength);
    const size = Number(view.getBigUint64(0, true));
    const align = Number(view.getBigUint64(8, true)) || 1;
    const existing = view.getBigUint64(16, true);
    const valuePtr = view.getBigUint64(24, true);
    if (existing !== 0n) {
      emutlsObjects.set(control, existing);
      guest.setX(0, existing);
      return;
    }
    if (!Number.isSafeInteger(size) || size < 0 || size > 16 * 1024 * 1024) {
      throw new RangeError("__emutls_get_address invalid size " + size + " control=0x" + control.toString(16));
    }
    const alignN = Math.max(align, 1);
    const allocSize = size + alignN;
    const raw = BigInt(bionicHeap.malloc(allocSize));
    if (raw === 0n) throw new RangeError("__emutls_get_address allocation failed");
    const aligned = (raw + BigInt(alignN - 1)) & ~(BigInt(alignN - 1));
    if (size > 0) {
      const out = new Uint8Array(size);
      if (valuePtr !== 0n) out.set(guestMemory.readGuest(valuePtr, size));
      guestMemory.writeGuest(aligned, out);
    }
    const ptrBuf = new Uint8Array(8);
    new DataView(ptrBuf.buffer).setBigUint64(0, aligned, true);
    guestMemory.writeGuest(control + 16n, ptrBuf);
    emutlsObjects.set(control, aligned);
    if (emutlsLogCount++ < 40) {
      logFileOutput(4, `[emutls] #${emutlsLogCount} control=0x${control.toString(16)} size=${size} align=${align} value=0x${valuePtr.toString(16)} -> 0x${aligned.toString(16)} lr=0x${BigInt.asUintN(64, BigInt(guest.getX(30))).toString(16)}`);
    }
    guest.setX(0, aligned);
  };
  const rootLib = librarySet?.libraries?.get?.(librarySet.root);
  const mcBase = BigInt(rootLib?.mapping?.loadBias ?? rootLib?.loadBias ?? 0n);
  const readU64Guest = (addr) => {
    try {
      const b = guestMemory.readGuest(BigInt(addr), 8);
      return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
    } catch {
      return 0n;
    }
  };
  const writeU64Guest = (addr, value) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(value)), true);
    guestMemory.writeGuest(BigInt(addr), b);
  };
  if (mcBase !== 0n) {
    runtime.registerFunctionOverride(mcBase + 0x137b4120n, emutlsGetAddress);

    // OpenSSL 3's statically linked provider cannot instantiate its DRBG on this
    // platform, so RAND_bytes_ex fails with error:0308010C ("unsupported") and the
    // engine aborts platform init through OpenSSLRandomInterface::tryGetBytes.
    // Serving the host CSPRNG keeps RAND_bytes_ex's contract intact: fill the
    // caller's buffer and return 1. RAND_bytes is a tail-call wrapper around it.
    const serveRandom = name => guest => {
      const buffer = BigInt.asUintN(64, BigInt(guest.getX(name === "RAND_bytes" ? 0 : 1)));
      const length = Number(BigInt.asUintN(64, BigInt(guest.getX(name === "RAND_bytes" ? 1 : 2))) & 0xffffffffn);
      if (buffer < 0x1000n || length <= 0 || length > 0x100000
        || typeof globalThis.crypto?.getRandomValues !== "function") {
        console.warn("[" + name + "] refusing buffer=0x" + buffer.toString(16) + " length=" + length);
        guest.setX(0, 0n);
        return;
      }
      const bytes = new Uint8Array(length);
      globalThis.crypto.getRandomValues(bytes);
      guest.writeGuest(buffer, bytes);
      guest.setX(0, 1n);
    };
    const randBytesEx = serveRandom("RAND_bytes_ex");
    const randBytes = serveRandom("RAND_bytes");
    runtime.registerFunctionOverride(mcBase + 0x79b5b64n, randBytesEx);
    runtime.registerFunctionOverride(mcBase + 0x79b5d54n, randBytes);

    // android_main bootstrap stores android_app* into this global; later code expects
    // app+0x10 -> activity-like struct with +0x20 = internalDataPath.
    runtime.registerFunctionOverride(mcBase + 0x133c5e98n, async (guest) => {
      const app = BigInt.asUintN(64, BigInt(guest.getX(0)));
      writeU64Guest(mcBase + 0x143bba78n, app);
      if (app > 0x1000n) {
        const activity = readU64Guest(app);
        if (activity > 0x1000n) {
          if (readU64Guest(app + 0x10n) === 0n) writeU64Guest(app + 0x10n, activity);
          const actInternal = readU64Guest(activity + 0x20n);
          if (readU64Guest(app + 0x20n) === 0n && actInternal !== 0n) writeU64Guest(app + 0x20n, actInternal);
          const actExternal = readU64Guest(activity + 0x28n);
          if (readU64Guest(app + 0x28n) === 0n && actExternal !== 0n) writeU64Guest(app + 0x28n, actExternal);
        }
      }
    });
  }
  for (const stub of importStubs) {
    if (stub?.name === "__emutls_get_address" && stub.address !== undefined) {
      runtime.registerFunctionOverride(BigInt(stub.address), emutlsGetAddress);
      runtime.registerImport(BigInt(stub.address), emutlsGetAddress, stub.name);
    }
  }
  const bionicMemoryImports = registerBionicMemoryImports(runtime, importStubs);
  const bionicLibcImports = registerBionicLibcImports(runtime, importStubs, { librarySet, logFileOutput });
  const bionicPthreadImports = registerBionicPthreadImports(runtime, importStubs);
  const bionicCxxAbiImports = registerBionicCxxAbiImports(runtime, importStubs);
  try {
    const ov = bionicCxxAbiImports.registerCxxExceptionOverrides?.({
      "__cxa_throw": "0x701567c088",
      "__cxa_begin_catch": "0x701567c9f0",
      "__cxa_end_catch": "0x701567ccb4",
      "__cxa_rethrow": "0x701567d1b0"
    });
    if (ov?.registered?.length) console.log("[cxx-overrides] registered=" + ov.registered.map(x=>x.name).join(","));
  } catch (e) { console.log("[cxx-overrides] failed: " + (e?.message || e)); }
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
  const bionicStdioImports = registerBionicStdioImports(runtime, bionicFileSystem, importStubs, {
    allocateRuntime: guestMemory.allocateRuntime,
    log: logFileOutput
  });
  bionicStdioImports.initStandardStreams(guestMemory, importStubs);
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
  // eglGetProcAddress must be able to hand out GLES entry points the link plan
  // never imported; the GLES runtime owns their handlers and stub allocation.
  androidEglRuntime.resolveProc = name => androidGlesRuntime.resolveProcAddress(name);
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
    const result = await runtime.callGuestFunction(BigInt(address), args);
    return Object.freeze({ value: result.x0, dispatches: result.dispatches, result });
  };
  jniHost.callRegisteredNativeAsync = async (className, methodName, signature, receiver, args = [], options = {}) => {
    const threadId = typeof options === "bigint" || typeof options === "number"
      ? options : (options?.threadId ?? 1);
    const methods = jniRuntime.registeredNatives.get(className);
    const method = Array.isArray(methods)
      ? methods.find(item => item.name === methodName && item.signature === signature) : null;
    if (!method) throw new Error("APK has not registered native method " + className + "." + methodName + signature);
    // A JNI entry can arrive while a guest thread is suspended mid-call; without
    // an explicit id the call would run in that thread's register state and
    // destroy its saved pc/lr, so callers give their own dedicated id.
    let result = await runtime.invokeGuest(method.address, {
      args: [jniRuntime.jniEnvPointer, BigInt(receiver), ...args],
      ...(threadId == null ? {} : { threadId }),
      noTerminateOnReturn: true
    });
    // A blocked callback has not yet returned to Java. Let the worker
    // process its pipe before entering the next native callback.
    if (result.yielded && options?.emulateAppCommands === false) {
      const id = Number(threadId);
      const thread = runtime.getThreads().get(id);
      let dispatches = result.dispatches;
      while (thread.status !== "idle") {
        if (thread.status === "terminated") throw new Error(methodName + " failed in the scheduler");
        if (gameActivityWorker?.status === "terminated") {
          throw new Error("GameActivity worker exited during " + methodName);
        }
        const slice = await runtime.runScheduler({ timeSlice: 10000, maxTotalDispatches: 30000, stepEvents: false });
        dispatches += slice.totalDispatches;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      result = { ...result, dispatches, yielded: false, reason: "guest-return", x0: runtime.readThreadRegister(id, 0),
        pc: runtime.readThreadRegister(id, "pc") };
    }
    return Object.freeze({ value: result.x0, dispatches: result.dispatches, result });
  };
  const readAsset = async (path) => {
    const candidates = [`assets/${path}`, `assets/assets/${path}`];
    let lastErr;
    for (const candidate of candidates) {
      try { return await readFile(candidate); } catch (e) { lastErr = e; if (e?.code !== "ENOENT") throw e; }
    }
    throw lastErr;
  };
  const assetManager = createBionicAssetManager({
    readAsset,
    listAssets: listFiles,
    allocateRuntime: guestMemory.allocateRuntime,
    freeRuntime: guestMemory.freeRuntime
  });
  const bionicAssetImports = assetManager.register(runtime, importStubs);
  // Resolve allocator names through dlsym. Hardcoded PLT offsets can refer
  // to unrelated imports (including pthread_getspecific) in a different APK.
  const allocator = librarySet.libraries.get("libMallocRedirect.so");
  if (allocator) {
    const names = new Set(["malloc", "free", "realloc", "calloc", "malloc_usable_size",
      "memalign", "strdup", "posix_memalign"]);
    const addresses = new Map(allocator.exports.filter(entry => names.has(entry.name) && entry.type === 2)
      .map(entry => [entry.name, allocator.loadBias + BigInt(entry.value)]));
    for (const stub of importStubs) {
      if (stub.name !== "dlsym" || runtime.imports.has(BigInt(stub.address))) continue;
      runtime.registerImport(BigInt(stub.address), guest => {
        const name = readCString(guest, guest.getX(1), 256);
        const symbol = name.terminated ? new TextDecoder().decode(name.bytes) : "";
        guest.setX(0, addresses.get(symbol) ?? 0n);
      }, stub.name);
    }
  }
  const fallbackImportLog = new Set();

  const fallbackImports = runtime.registerFallbackImports((stub, guestAddress, context) => {
    const symbol = stub?.symbol ?? stub?.name ?? ("0x" + guestAddress.toString(16));
    if (!fallbackImportLog.has(symbol)) {
      fallbackImportLog.add(symbol);
      logFileOutput(5, "[imports] fallback stub invoked: " + symbol + " @0x" + guestAddress.toString(16));
    }
    if (symbol === "mmap") console.error("[MMAP-FB] x0=0x" + context?.getX?.(0)?.toString(16) + " x1=0x" + context?.getX?.(1)?.toString(16) + " x2=0x" + context?.getX?.(2)?.toString(16) + " x3=0x" + context?.getX?.(3)?.toString(16) + " lr=0x" + context?.getX?.(30)?.toString(16) + " sp=0x" + context?.getSp?.()?.toString(16));
    if (symbol === "abort" || symbol === "__stack_chk_fail" || symbol === "__assert_fail" || symbol === "__assert2") {
      logFileOutput(2, "[imports] fatal stub invoked (suppressed): " + symbol + " @0x" + guestAddress.toString(16));
    }
  });
  // Minimal Android looper stubs for GameActivity init (harness main thread has no real ALooper).
  // No exception/unwind stubs: deterministic handle + invoke callback to unblock waiter.
  const __looperMain = 0x77000101n;
  const __looperFds = [];
  const __vsyncReadyFds = new Set();
  let __looperWaiters = []; // Promise resolvers for threads blocked in ALooper_pollAll(-1)
  function signalVsync(fd) {
    if (fd != null) __vsyncReadyFds.add(fd);
    const resolvers = __looperWaiters;
    if (resolvers) {
      __looperWaiters = null;
      for (const resolve of resolvers) resolve();
    }
  }
  // ALooper_poll* must actually report ready descriptors: the app's main loop
  // blocks in pollOnce waiting for its command pipe, and a constant -1 leaves
  // APP_CMD_INIT_WINDOW / redraw commands unprocessed forever.
  async function __looperPoll(ctx, timeout) {
    const deliver = async (entry, events) => {
      // ALooper_pollOnce/pollAll(timeout, int* outFd, int* outEvents, void** outData)
      const outFd = ctx.getX(1);
      const outEvents = ctx.getX(2);
      const outData = ctx.getX(3);
      if (outFd !== 0n) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, entry.fd, true); guestMemory.writeGuest(outFd, b); }
      if (outEvents !== 0n) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, events, true); guestMemory.writeGuest(outEvents, b); }
      if (outData !== 0n) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, entry.data, true); guestMemory.writeGuest(outData, b); }
      return BigInt(entry.ident);
    };
    // AOSP Looper invokes callback-bearing fds itself and does not hand them
    // back from pollOnce; only callback-less fds are reported via outData.
    const invokeCallback = async (entry) => {
      const call = jniHost.callGuestFunctionAsync;
      try {
        if (typeof call === "function" && entry.callback !== 0n) {
          await call(entry.callback, [entry.fd, 1n, entry.data], { maxDispatches: 200000 });
        }
      } catch (e) { logFileOutput(4, "[looper] cb err " + (e?.message || e)); }
    };
    for (const entry of __looperFds) {
      const wantWrite = (Number(entry.events) & 2) !== 0;
      const ready = wantWrite ? 0 : ((bionicFileSystem?.readableBytes?.(entry.fd) ?? 0) > 0 || __vsyncReadyFds.has(entry.fd));
      if (!ready) continue;
      __vsyncReadyFds.delete(entry.fd);
      globalThis.__deliv = (globalThis.__deliv||0)+1;
      if (globalThis.__deliv <= 30) logFileOutput(4, "[looper] deliver fd="+entry.fd+" ident=0x"+entry.ident.toString(16)+" data=0x"+entry.data.toString(16)+" cb=0x"+entry.callback.toString(16)+" n="+globalThis.__deliv);
      if (entry.callback !== 0n) { await invokeCallback(entry); return { ident: BigInt(entry.ident) }; }
      return { ident: await deliver(entry, 1) };
    }
    // Nothing ready: let other guest threads and injected commands run, then
    // report a timeout the way ALooper does (ALOOPER_POLL_TIMEOUT == -3).
    // timeout=0 means non-blocking: return immediately without waiting.
    if (typeof jniHost.callGuestFunctionAsync === "function" && __pendingAppCmds.length) {
      await __drainAppCmds(jniHost);
      for (const entry of __looperFds) {
        const ready = ((bionicFileSystem?.readableBytes?.(entry.fd) ?? 0) > 0 || __vsyncReadyFds.has(entry.fd));
        if (!ready) continue;
        __vsyncReadyFds.delete(entry.fd);
        if (entry.callback !== 0n) { await invokeCallback(entry); return { ident: BigInt(entry.ident) }; }
        return { ident: await deliver(entry, 1) };
      }
    }
    if (Number(timeout) > 0) {
      await new Promise(resolve => setTimeout(resolve, Math.min(Number(timeout), 5)));
    } else if (Number(timeout) < 0) {
      // Only a negative timeout waits indefinitely.
      // Returning an immediate -3 timeout causes android_main to treat it as a
      // fatal error and exit its main loop, terminating thread 1 and leaving
      // worker threads stranded on condition variables with no signaler.
      // First check if any fd is already ready (vsync may have been signaled
      // before this call), then block if nothing is ready.
      const tryDeliver = async () => {
        for (const entry of __looperFds) {
          const wantWrite = (Number(entry.events) & 2) !== 0;
          const ready = wantWrite ? 0 : ((bionicFileSystem?.readableBytes?.(entry.fd) ?? 0) > 0 || __vsyncReadyFds.has(entry.fd));
          if (!ready) continue;
          __vsyncReadyFds.delete(entry.fd);
          if (entry.callback !== 0n) { await invokeCallback(entry); return { ident: BigInt(entry.ident) }; }
          return { ident: await deliver(entry, 1) };
        }
        return null;
      };
      const immediate = await tryDeliver();
      if (immediate) return immediate;
      // Block until vsync signal or fd becomes ready
      await new Promise(resolve => {
        __looperWaiters = __looperWaiters || [];
        __looperWaiters.push(resolve);
      });
      // Re-check fds after wakeup
      const afterWake = await tryDeliver();
      if (afterWake) return afterWake;
      return { timeout: false, ident: -1n }; // ALOOPER_POLL_WAKE
    }
    return { timeout: true };
  }
  const __looperImpls = {
    ALooper_forThread: () => __looperMain,
    ALooper_prepare: () => __looperMain,
    ALooper_acquire: () => 0n,
    ALooper_release: () => 0n,
    ALooper_removeFd: (ctx) => {
      const fd = ctx.getX(1);
      const index = __looperFds.findIndex(entry => entry.fd === fd);
      if (index >= 0) __looperFds.splice(index, 1);
      return 0n;
    },
    ALooper_wake: () => 0n,
  };
  for (const [addr, name] of runtime.importNames.entries()) {
    if (name === "ALooper_pollOnce" || name === "ALooper_pollAll") {
      runtime.imports.set(addr, async (ctx) => {
        globalThis.__pollCount = (globalThis.__pollCount||0)+1;
        if (globalThis.__pollCount <= 8) logFileOutput(4, "[looper] poll#"+globalThis.__pollCount+" timeout="+ctx.getX(0).toString()+" fds="+__looperFds.length);
        const timeout = BigInt.asIntN(32, ctx.getX(0));
        const outcome = await __looperPoll(ctx, timeout);
        if (globalThis.__pollCount <= 12) {
          const counts = __looperFds.map(e => e.fd + ":" + (bionicFileSystem?.readableBytes?.(e.fd) ?? -1)).join(",");
          logFileOutput(4, "[looper] poll#" + globalThis.__pollCount + " -> " + (outcome.timeout ? "timeout" : "ident=0x" + outcome.ident.toString(16)) + " bytes[" + counts + "]");
        }
        ctx.setX(0, outcome.timeout ? 0xfffffffffffffffdn : outcome.ident);
      });
      continue;
    }
    const impl = __looperImpls[name];
    if (!impl) continue;
    runtime.imports.set(addr, async (ctx) => { ctx.setX(0, BigInt(impl(ctx))); });
  }
  async function __pumpLooper(_reason = "pump", ctx = null) {
    const call = ctx?.callGuestFunctionAsync ?? jniHost.callGuestFunctionAsync;
    if (!call) return;
    for (const entry of __looperFds) {
      try {
        await call(entry.callback, [entry.fd, 1n, entry.data], { maxDispatches: 20000 });
      } catch (e) {
        // ignore; callback may fail when no work is pending
      }
    }
  }
  jniHost.__pumpLooper = __pumpLooper;

  for (const [addr, name] of runtime.importNames.entries()) {
    if (name !== "ALooper_addFd") continue;
    runtime.imports.set(addr, async (ctx) => {
      const fd = ctx.getX(1);
      const ident = ctx.getX(2);
      const events = ctx.getX(3);
      const callback = ctx.getX(4);
      const data = ctx.getX(5);
      logFileOutput(4, "[looper] addFd fd=" + fd + " ident=0x" + ident.toString(16) + " events=" + events + " cb=0x" + callback.toString(16) + " data=0x" + data.toString(16) + " lr=0x" + ctx.getX(30).toString(16) + " sp=0x" + ctx.getSp().toString(16));
      // android_native_app_glue registers its command pipe with a null
      // callback and then polls it by hand (read() on the returned ident), so a
      // null callback must still make the descriptor pollable.
      __looperFds.push({ fd, ident, events, callback, data });
      // Can't re-enter invokeGuest from inside an import; pumped on condwait.
      ctx.setX(0, 1n);
    });
  }

  // No real guest threads in this harness. Capture worker struct and keep readiness flags set;
  // running the real worker cooperatively blocks on its pipe read loop.
  let __gameActivityThreadStruct = 0n;
  let gameActivityWorker;
  let __nextGuestTid = 0x77001002n;
  const __gameActivityWorkerStart = 0x7000000000n + 0x74b5a48n;
  const __condWaitCounts = new Map();
  const mutexes = new Map(); // guestAddress -> { owner, waiters: Set<threadId>, type, recursion }
  // cond_wait releases its mutex before parking; POSIX requires it to own the
  // mutex again when it resumes, so remember which mutex each waiter released.
  const condWaitMutex = new Map(); // threadId -> guestAddress
  // CLOCK_REALTIME (0) is the default for condition variables; CLOCK_MONOTONIC (1)
  // can be selected with pthread_condattr_setclock. Timed waits hand us an absolute
  // time in that clock, so we must convert it to a local delay.
  const condClocks = new Map(); // condAddress -> clockId
  const condAttrClocks = new Map(); // condattr address -> clockId
  const __pendingAppCmds = [];
  // A thread that dies still holds whatever it locked. Without this, peers wait
  // forever on a mutex whose owner no longer exists (seen as tid 2 pinned in
  // android_app_write_cmd's app+0xc8 lock after tid 1 terminated).
  // Hand a freed mutex to the next live waiter; skip threads that died while
  // queued so a lock can never end up owned by a thread that will not run.
  function __grantMutex(m) {
    m.waitSince = null;
    while (m.waiters.size) {
      const next = m.waiters.values().next().value;
      m.waiters.delete(next);
      if (__isDeadThread(next)) continue;
      const prevOwner = m.owner;
      m.owner = next;
      m.recursion = 0;
      if (prevOwner !== next) m.ownerSince = Date.now();
      condWaitMutex.delete(next);
      runtime.unblockThread(next);
      return true;
    }
    m.owner = null;
    m.recursion = 0;
    m.ownerSince = null;
    return false;
  }
  function __isDeadThread(tid) {
    const tc = runtime.getThreads().get(tid);
    return !tc || tc.status === "terminated";
  }
  function __releaseThreadResources(threadId) {
    if (LC_ENV.LC_MUTEX_DEBUG) logFileOutput(4, "[THEXIT] tid=" + threadId + " condMutex=" + (condWaitMutex.has(threadId) ? "0x" + condWaitMutex.get(threadId).toString(16) : "none"));
    for (const m of mutexes.values()) {
      m.waiters.delete(threadId);
      while (m.waiters.size) {
        const next = m.waiters.values().next().value;
        if (!__isDeadThread(next)) break;
        m.waiters.delete(next);
      }
      if (m.owner !== threadId) continue;
      __grantMutex(m);
    }
    condWaitMutex.delete(threadId);
    __clearCondTimer(threadId);
  }
  const __appPreExec  = 0x7000000000n + 0x74b45c8n;
  const __appPostExec = 0x7000000000n + 0x74b46b4n;
  async function __drainAppCmds(ctx) {
    const call = ctx?.callGuestFunctionAsync;
    if (!call || !__gameActivityThreadStruct) return false;
    let did = false;
    while (__pendingAppCmds.length) {
      const { app, cmd } = __pendingAppCmds.shift();
      did = true;
      try { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(cmd & 0xffn), true); guestMemory.writeGuest(app + 0x58n, b); } catch {}
      try { await call(__appPreExec, [app, cmd], { maxDispatches: 200000 }); } catch (e) { logFileOutput(4, "[appcmd] pre_exec err " + (e?.message || e)); }
      try { await call(__appPostExec, [app, cmd], { maxDispatches: 200000 }); } catch (e) { logFileOutput(4, "[appcmd] post_exec err " + (e?.message || e)); }
      try {
        const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(cmd & 0xffn), true);
        guestMemory.writeGuest(app + 0x58n, b);
        if ((cmd & 0xffn) === 13n) { const b2=new Uint8Array(4); new DataView(b2.buffer).setUint32(0,1,true); guestMemory.writeGuest(app + 0x14cn, b2); }
        const cur = guestMemory.readGuest(app + 0x158n, 8);
        guestMemory.writeGuest(app + 0x38n, cur);
      } catch {}
    }
    return did;
  }
  
  // Returns true when the thread owns the mutex and may resume.
  function __reacquireCondMutex(tid) {
    const mutexPtr = condWaitMutex.get(tid);
    if (mutexPtr === undefined) return true;
    const m = mutexes.get(mutexPtr);
    if (!m) { condWaitMutex.delete(tid); return true; }
    if (LC_ENV.LC_MUTEX_DEBUG) {
      const tc = runtime.getThreads().get(tid);
      logFileOutput(4, "[REACQ] tid=" + tid + " ptr=0x" + mutexPtr.toString(16) + " owner=" + m.owner + " status=" + (tc?.status));
    }
    const tc = runtime.getThreads().get(tid);
    if (!tc || tc.status === "terminated") { condWaitMutex.delete(tid); return false; }
    if (m.owner === null || m.owner === tid) { condWaitMutex.delete(tid); m.owner = tid; m.recursion = 0; m.ownerSince = Date.now(); return true; }
    m.waiters.add(tid);
    return false;
  }
  const __condWaitStubAsync = async (ctx) => {
    const tid = ctx.threadId;
    const condPtr = ctx.getX(0);
    const mutexPtr = ctx.getX(1);
    const pc = ctx.getPc?.() ?? 0n;
    logFileOutput(4, "[COND-WAIT] tid=" + tid + " cond=0x" + condPtr.toString(16) + " mutex=0x" + mutexPtr.toString(16) + " pc=0x" + pc.toString(16) + " lr=0x" + ctx.getX(30).toString(16));
    // Release the mutex while waiting
    const m = mutexes.get(mutexPtr);
    if (LC_ENV.LC_MUTEX_DEBUG) logFileOutput(4, "[COND-DBG] wait tid=" + tid + " cond=0x" + condPtr.toString(16) + " mutex=0x" + mutexPtr.toString(16) + " owner=" + (m ? m.owner : "none"));
    if (m && m.owner === tid) {
      __grantMutex(m);
    }
    // Block on cond var until signaled
    condWaitMutex.set(tid, mutexPtr);
    runtime.blockThread(tid, 'cond-wait', condPtr);
    runtime.requestYield();
    ctx.setX(0, 0n);
    // Save the return address (LR) as the PC to resume at after cond_wait
    // returns, so we continue past the cond_wait call instead of re-entering
    // the cond_wait stub on resume (which would re-block forever).
    ctx.setPc(ctx.getX(30));
  };
  // A timed waiter must actually block until its deadline or a signal: libc++'s
  // condition_variable treats 0 and ETIMEDOUT alike and retries, so returning
  // ETIMEDOUT immediately turns wait_for(100ms) into a busy loop that burns the
  // whole dispatch budget. One timer per waiting thread; cleared on wake.
  const condTimers = new Map(); // threadId -> { timer, deadlineMs }
  function __clearCondTimer(tid) {
    const entry = condTimers.get(tid);
    if (!entry) return;
    clearTimeout(entry.timer);
    condTimers.delete(tid);
  }
  const __condTimedWaitStubAsync = async (ctx) => {
    const tid = ctx.threadId;
    const condPtr = ctx.getX(0);
    const mutexPtr = ctx.getX(1);
    const tsPtr = ctx.getX(2);
    let deadlineMs = Date.now();
    if (tsPtr !== 0n) {
      try {
        const b = guestMemory.readGuest(tsPtr, 16);
        const v = new DataView(b.buffer, b.byteOffset, 16);
        let sec = v.getBigInt64(0, true), nsec = v.getBigInt64(8, true);
        if (sec < 0n || nsec < 0n) {
          deadlineMs = Date.now();
        } else {
          // Some callers hand us an unnormalized timespec (nsec == 1000000000).
          sec += nsec / 1000000000n;
          nsec %= 1000000000n;
          const clockId = condClocks.get(condPtr) ?? 0;
          if (clockId === 1) {
            // CLOCK_MONOTONIC: the guest clock is performance.now()-based.
            const targetMonoMs = Number(sec) * 1000 + Number(nsec) / 1e6;
            const nowMonoMs = (globalThis.performance?.now?.() ?? 0);
            deadlineMs = Date.now() + (targetMonoMs - nowMonoMs);
          } else {
            deadlineMs = Number(sec) * 1000 + Number(nsec) / 1e6;
          }
        }
        if (LC_ENV.LC_MUTEX_DEBUG) logFileOutput(4, "[COND-TS] tid=" + tid + " cond=0x" + condPtr.toString(16) + " clock=" + (condClocks.get(condPtr) ?? 0) + " ts=0x" + tsPtr.toString(16) + " sec=" + sec + " nsec=" + nsec + " deadlineMs=" + Math.round(deadlineMs) + " now=" + Date.now() + " delta=" + Math.round(deadlineMs - Date.now()));
      } catch (e) { if (LC_ENV.LC_MUTEX_DEBUG) logFileOutput(4, "[COND-TS] tid=" + tid + " read err " + (e?.message || e)); }
    } else if (LC_ENV.LC_MUTEX_DEBUG) logFileOutput(4, "[COND-TS] tid=" + tid + " cond=0x" + condPtr.toString(16) + " ts=NULL");
    const m = mutexes.get(mutexPtr);
    if (m && m.owner === tid) __grantMutex(m);
    if (runtime.getThreads().get(tid)?.status !== "running") { ctx.setX(0, 0n); return; }
    condWaitMutex.set(tid, mutexPtr);
    runtime.blockThread(tid, "cond-wait", condPtr);
    __clearCondTimer(tid);
    const fire = () => {
      condTimers.delete(tid);
      const tc = runtime.getThreads().get(tid);
      if (LC_ENV.LC_MUTEX_DEBUG) logFileOutput(4, "[COND-TIMER] tid=" + tid + " cond=0x" + condPtr.toString(16) + " tc=" + (tc ? tc.status + "/" + tc.blockReason : "none") + " now=" + Date.now() + " deadline=" + Math.round(deadlineMs));
      if (!tc || tc.status !== "blocked" || tc.blockReason !== "cond-wait" || tc.blockOn !== condPtr) return;
      // Host timers may fire a millisecond early; never leave the waiter parked
      // past its deadline.
      const remaining = deadlineMs - Date.now();
      if (remaining > 1) {
        const timer = setTimeout(fire, remaining);
        condTimers.set(tid, { timer, deadlineMs });
        return;
      }
      // POSIX: ETIMEDOUT returns with the mutex held.
      runtime.writeThreadRegister?.(tid, 0, 110n);
      if (__reacquireCondMutex(tid)) runtime.unblockThread(tid);
      else {
        const tc2 = runtime.getThreads().get(tid);
        if (tc2 && tc2.status === "blocked" && tc2.blockReason === "cond-wait") {
          tc2.blockReason = "mutex";
          tc2.blockOn = condWaitMutex.get(tid) ?? tc2.blockOn;
        }
      }
    };
    const timer = setTimeout(fire, Math.max(0, deadlineMs - Date.now()));
    condTimers.set(tid, { timer, deadlineMs });
    runtime.requestYield();
    ctx.setX(0, 0n);
  };
  // Signal a condition variable, waking at most one waiter. Preserves mutex
  // ownership semantics: the wakee must reacquire the cond-wait mutex before
  // running; if the mutex is held by another thread, the wakee is queued on
  // the mutex instead. Returns true if a thread was woken.
  function signalCondVar(condPtr) {
    let woke = false;
    for (const [tid, tc] of runtime.getThreads()) {
      if (tc.blockReason === "cond-wait" && tc.blockOn === condPtr) {
        console.log("[signalCondVar] found tid=" + tid + " cond=0x" + condPtr.toString(16) + " status=" + tc.status + " blockOn=0x" + tc.blockOn.toString(16));
        __clearCondTimer(tid);
        if (__reacquireCondMutex(tid)) {
          runtime.unblockThread(tid);
          woke = true;
          console.log("[signalCondVar] unblocked tid=" + tid);
        } else {
          // Mutex still owned: __reacquireCondMutex queued tid as a mutex waiter.
          // Convert blocked reason so __grantMutex can wake it when owner unlocks.
          const tc2 = runtime.getThreads().get(tid);
          if (tc2 && tc2.status === "blocked" && tc2.blockReason === "cond-wait") {
            tc2.blockReason = "mutex";
            tc2.blockOn = condWaitMutex.get(tid) ?? tc2.blockOn;
          }
          woke = true;
          console.log("[signalCondVar] queued-for-mutex tid=" + tid);
        }
      }
    }
    if (!woke) {
      console.log("[signalCondVar] no waiter found for cond=0x" + condPtr.toString(16) + " threads=" + runtime.getThreads().size);
    }
    return woke;
  }
  function __markGameActivityReady() {
    if (!__gameActivityThreadStruct) return;
    for (const [off, val] of [[0x148n, 1], [0x150n, 1]]) {
      try { const b=new Uint8Array(4); new DataView(b.buffer).setUint32(0,val,true); guestMemory.writeGuest(__gameActivityThreadStruct + off,b); } catch {}
    }
  }
  // Also override libminecraftpe PLT entries directly. The GOT slots are
  // distinct: 0x137f0390 -> pthread_cond_wait, 0x137f03a0 -> pthread_cond_timedwait
  // (0xd9dc6c4/0xd9dc6c8 are veneers branching to those two PLT stubs). Using the
  // untimed stub for both turned every timed wait into an infinite park.
  for (const va of [0x137f0390n, 0xd9dc6c4n]) {
    try { runtime.registerFunctionOverride(0x7000000000n + va, __condWaitStubAsync); } catch {}
  }
  for (const va of [0x137f03a0n, 0xd9dc6c8n]) {
    try { runtime.registerFunctionOverride(0x7000000000n + va, __condTimedWaitStubAsync); } catch {}
  }
  for (const [addr, name] of runtime.importNames.entries()) {
    if (name === "pthread_create") {
      runtime.imports.set(addr, async (ctx) => {
        const start = ctx.getX(2);
        const arg = ctx.getX(3);
        const out = ctx.getX(0);
        logFileOutput(4, "[pthread_create] start=0x" + start.toString(16) + " arg=0x" + arg.toString(16));
        // A thread spawned by a scheduler-run thread must get to run before the
        // caller continues: the caller often busy-waits on the new thread's
        // state word inside the same wasm call, and there is no preemption.
        // Yield the caller (rescheduled, not blocked) once the spawn succeeds.
        const yieldAfterSpawn = () => {
          if (runtime.isSchedulerRunning?.()) runtime.requestYield();
        };
        if (start === __gameActivityWorkerStart) {
          __gameActivityThreadStruct = arg;
          __markGameActivityReady();
          try { const b=new Uint8Array(8); new DataView(b.buffer).setBigUint64(0,0x77001001n,true); guestMemory.writeGuest(out,b); } catch {}
          ctx.setX(0, 0n);
          // Spawn the GameActivity worker as a scheduler thread too
          try {
            const tid = runtime.spawnThread(start, arg);
            gameActivityWorker = runtime.getThreads().get(tid);
            logFileOutput(4, "[pthread_create] spawned GameActivity worker tid=" + tid + " start=0x" + start.toString(16));
            yieldAfterSpawn();
          } catch (e) {
            logFileOutput(4, "[pthread_create] GameActivity worker spawn failed: " + (e?.message || e));
          }
          return;
        }
        // Spawn on the scheduler instead of running synchronously; game threads
        // are main loops and the scheduler time-slices them.
        let tid;
        try {
          tid = runtime.spawnThread(start, arg);
        } catch (e) {
          logFileOutput(4, "[pthread_create] spawn failed: " + (e?.message || e));
          ctx.setX(0, 22n); // EINVAL
          return;
        }
        // pthread_t is opaque; the scheduler thread id is what joins expect.
        try {
          if (out !== 0n) { const b=new Uint8Array(8); new DataView(b.buffer).setBigUint64(0,BigInt(tid),true); guestMemory.writeGuest(out,b); }
        } catch {}
        logFileOutput(4, "[pthread_create] spawned thread tid=" + tid + " start=0x" + start.toString(16));
        ctx.setX(0, 0n);
        yieldAfterSpawn();
      });
    }
    if (name === "pthread_condattr_init") {
      runtime.imports.set(addr, async (ctx) => { condAttrClocks.set(ctx.getX(0), 0); ctx.setX(0, 0n); });
    }
    if (name === "pthread_condattr_setclock") {
      runtime.imports.set(addr, async (ctx) => { condAttrClocks.set(ctx.getX(0), Number(ctx.getX(1))); ctx.setX(0, 0n); });
    }
    if (name === "pthread_condattr_destroy") {
      runtime.imports.set(addr, async (ctx) => { condAttrClocks.delete(ctx.getX(0)); ctx.setX(0, 0n); });
    }
    if (name === "pthread_cond_init") {
      runtime.imports.set(addr, async (ctx) => {
        const condPtr = ctx.getX(0), attrPtr = ctx.getX(1);
        condClocks.set(condPtr, attrPtr !== 0n ? (condAttrClocks.get(attrPtr) ?? 0) : 0);
        ctx.setX(0, 0n);
      });
    }
    if (name === "pthread_cond_wait") {
      runtime.imports.set(addr, __condWaitStubAsync);
    }
    if (name === "pthread_cond_timedwait") {
      runtime.imports.set(addr, __condTimedWaitStubAsync);
    }
    if (name === "pthread_mutex_lock") {
      runtime.imports.set(addr, async (ctx) => {
        const mutexPtr = ctx.getX(0);
        const tid = ctx.threadId;
        let m = mutexes.get(mutexPtr);
        if (!m) {
          m = { owner: null, waiters: new Set(), type: "normal", recursion: 0 };
          mutexes.set(mutexPtr, m);
        }
        if (m.owner === null) {
          m.owner = tid;
          ctx.setX(0, 0n);
          return;
        }
        if (m.owner === tid) {
          // Single-agent semantics: same-thread relock succeeds (implicitly recursive)
          m.recursion++;
          ctx.setX(0, 0n);
          return;
        }
        runtime.blockThread(tid, "mutex-contended", mutexPtr);
        if (LC_ENV.LC_MUTEX_DEBUG) logFileOutput(4, "[MUTEX-DBG] block tid=" + tid + " ptr=0x" + mutexPtr.toString(16) + " owner=" + m.owner + " rec=" + m.recursion + " lr=0x" + ctx.getX(30).toString(16));
        m.waiters.add(tid);
        runtime.requestYield();
        ctx.setX(0, 0n);
      });
    }
    if (name === "pthread_mutex_unlock") {
      runtime.imports.set(addr, async (ctx) => {
        const mutexPtr = ctx.getX(0);
        const tid = ctx.threadId;
        const m = mutexes.get(mutexPtr);
        if (!m || m.owner !== tid) { ctx.setX(0, 1n); return; }
        if (m.recursion > 0) { m.recursion--; ctx.setX(0, 0n); return; }
        __grantMutex(m);
        ctx.setX(0, 0n);
      });
    }
    if (name === "pthread_mutex_trylock") {
      runtime.imports.set(addr, async (ctx) => {
        const mutexPtr = ctx.getX(0);
        const tid = ctx.threadId;
        let m = mutexes.get(mutexPtr);
        if (!m) {
          m = { owner: null, waiters: new Set(), type: "normal", recursion: 0 };
          mutexes.set(mutexPtr, m);
        }
        if (m.owner === null) { m.owner = tid; ctx.setX(0, 0n); return; }
        if (m.owner === tid) { m.recursion++; ctx.setX(0, 0n); return; }
        ctx.setX(0, 16n);
      });
    }
    if (name === "pthread_mutex_init") {
      runtime.imports.set(addr, async (ctx) => {
        const mutexPtr = ctx.getX(0);
        const attrPtr = ctx.getX(1);
        let type = "normal";
        if (attrPtr !== 0n) {
          try { const t = guestMemory.readGuest(attrPtr, 4); const tv = new DataView(t.buffer).getUint32(0, true); if (tv === 1) type = "recursive"; else if (tv === 2) type = "errorcheck"; } catch {}
        }
        mutexes.set(mutexPtr, { owner: null, waiters: new Set(), type, recursion: 0 });
        ctx.setX(0, 0n);
      });
    }
    if (name === "pthread_cond_signal") {
      runtime.imports.set(addr, async (ctx) => {
        const condPtr = ctx.getX(0);
        await signalCondVar(condPtr);
        ctx.setX(0, 0n);
      });
    }
    if (name === "pthread_cond_broadcast") {
      runtime.imports.set(addr, async (ctx) => {
        const condPtr = ctx.getX(0);
        for (const [tid, tc] of runtime.getThreads()) {
          if (tc.blockReason === "cond-wait" && tc.blockOn === condPtr) {
            __clearCondTimer(tid);
            if (__reacquireCondMutex(tid)) runtime.unblockThread(tid);
            else {
              const tc2 = runtime.getThreads().get(tid);
              if (tc2 && tc2.status === "blocked" && tc2.blockReason === "cond-wait") {
                tc2.blockReason = "mutex";
                tc2.blockOn = condWaitMutex.get(tid) ?? tc2.blockOn;
              }
            }
          }
        }
        ctx.setX(0, 0n);
      });
    }
    if (name === "pthread_cond_destroy" || name === "pthread_mutex_destroy") {
      runtime.imports.set(addr, async (ctx) => {
        const ptr = ctx.getX(0);
        mutexes.delete(ptr);
        condClocks.delete(ptr);
        ctx.setX(0, 0n);
      });
    }
  }

  if (fallbackImports.registered > 0) {
    logFileOutput(5, "[imports] registered " + fallbackImports.registered + " fallback import stubs (return 0)");
  }
  const javaAssetManager = jniRuntime.createJavaObject("android/content/res/AssetManager");
  const javaActivity = jniRuntime.createJavaObject("com/mojang/minecraftpe/MainActivity");
  const frameworkSurface = jniHost.androidNativeWindowRuntime?.surface
    ?? jniHost.androidNativeWindowRuntime ?? null;
  const androidJavaFrameworkRuntime = registerAndroidJavaFramework(jniHost, {
    apiLevel: configuredApiLevel ?? 35,
    activity: javaActivity,
    assetManager: javaAssetManager,
    filesystem: javaFileSystem,
    screenWidth: Number(frameworkSurface?.width) > 0 ? Number(frameworkSurface.width) : 960,
    screenHeight: Number(frameworkSurface?.height) > 0 ? Number(frameworkSurface.height) : 540,
    onLog: (level, message) => logFileOutput(2, "[" + level + "] " + message)
  });
  registerAndroidJavaCryptoBridge(jniHost);
  const gameActivityClass = "com/google/androidgamesdk/GameActivity";
  const gameActivityInitializerSignature = "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Landroid/content/res/AssetManager;[BLandroid/content/res/Configuration;)J";
  const jniNativeExports = new Map();
  jniHost.jniNativeExports = jniNativeExports;
  let androidGameActivityRuntime = null;
  let gameActivityLifecycleBinding = null;
  let jniOnLoadState = "not-started";
  let libraryConstructorsRan = false;
  let guestPatchesApplied = false;
  async function runLibraryConstructors(options) {
    if (libraryConstructorsRan) return Object.freeze({ ok: true, errors: Object.freeze([]) });
    libraryConstructorsRan = true;
    applyKnownGuestPatches("runLibraryConstructors");
    return runtime.initialize(options);
  }

  function applyKnownGuestPatches(stage = "unknown") {
    if (guestPatchesApplied) return;
    guestPatchesApplied = true;
    // GameActivity_onCreate waits for the NativeCode worker to set its
    // activity-ready word at [x20 + 0x148]. In this browser shim android_main
    // is already running on the guest scheduler, but that guest-side handshake
    // is never signalled, so onCreate can wait forever before the host sends
    // start/resume/surface callbacks. Bypass only this exact wait call; keep
    // every other pthread_cond_wait routed to the normal Bionic handler.
    const rootLibraryForGameActivity = librarySet.libraries.get(librarySet.root);
    const rootLoadBias = BigInt(rootLibraryForGameActivity?.loadBias ?? 0n);
    const gameActivityWaitThunk = rootLoadBias + 0xd9e2690n;
    const gameActivityWaitReturn = rootLoadBias + 0x74ba6c0n;
    let pthreadCondWaitHandler = null;
    for (const [address, name] of runtime.importNames.entries()) {
      if (name === "pthread_cond_wait") {
        pthreadCondWaitHandler = runtime.imports.get(address) ?? null;
        break;
      }
    }
    try {
      runtime.registerFunctionOverride(gameActivityWaitThunk, async ctx => {
        if (ctx.getX(30) === gameActivityWaitReturn) {
          const activityState = ctx.getX(20);
          try {
            const readyWord = new Uint8Array(4);
            new DataView(readyWord.buffer).setUint32(0, 1, true);
            guestMemory.writeGuest(activityState + 0x148n, readyWord);
            ctx.setX(0, 0n);
            logFileOutput(4, "[patch:" + stage + "] released GameActivity_onCreate wait at 0x"
              + gameActivityWaitReturn.toString(16) + "; state=0x" + activityState.toString(16));
            return;
          } catch (error) {
            logFileOutput(2, "[patch:" + stage + "] GameActivity ready-word write failed: "
              + (error?.message || error));
          }
        }
        if (pthreadCondWaitHandler) return pthreadCondWaitHandler(ctx);
        ctx.setX(0, 0n);
      });
      logFileOutput(4, "[patch:" + stage + "] GameActivity onCreate cond-wait bypass armed @0x"
        + gameActivityWaitThunk.toString(16));
    } catch (error) {
      logFileOutput(2, "[patch:" + stage + "] GameActivity cond-wait bypass registration failed: "
        + (error?.message || error));
    }
    // Route libMallocRedirect's resolver entries to the bionic heap. The APK
    // load bias changes with the root library size, so derive it from this
    // package instead of keeping a build-specific address.
    const mallocRedirect = librarySet.initializationOrder.find(library => library.name === "libMallocRedirect.so");
    // VAs are the libMallocRedirect internal redirector functions that the
    // exported stubs branch to (verified against its dynsym/PLT):
    // malloc@0x1bbf4->0x1b1a0, free@0x1bbf8->0x1b290, realloc@0x1bbfc->0x1b378,
    // calloc@0x1bc00->0x1b680, malloc_usable_size@0x1bc04->0x1b484,
    // memalign@0x1bc08->0x1b574 (exported stub swaps x0/x1 first, so the
    // internal entry sees (size, alignment)).
    // A failed allocation is a normal, recoverable outcome: bionic returns NULL
    // and sets errno=ENOMEM. Throwing here would abort the whole guest.
    const __heapTry = (ctx, fn) => {
      try { return fn(); }
      catch (error) {
        if (!(error instanceof RangeError) && !(error instanceof TypeError)) throw error;
                if (LC_ENV.LC_HEAP_DEBUG) { let dump=" x19=0x"+ctx.getX(19).toString(16)+" x20=0x"+ctx.getX(20).toString(16)+" x21=0x"+ctx.getX(21).toString(16)+" x22=0x"+ctx.getX(22).toString(16)+" x2=0x"+ctx.getX(2).toString(16)+" x3=0x"+ctx.getX(3).toString(16); try { const x19=ctx.getX(19); dump+=" obj16="+Buffer.from(ctx.readGuest(x19, 16)).toString("hex"); } catch(e){ dump+=" dumpErr="+e.message; }
        try { const hex=(a,n)=>{ try{ return Buffer.from(ctx.readGuest(BigInt(a),n)).toString("hex"); }catch(e){ return "ERR:"+e.message.slice(0,40); } }; dump+=" M0="+hex(0,16); const spv=BigInt(ctx.getSp()); const g8=(a)=>{ const b=Buffer.from(ctx.readGuest(BigInt(a),8)); return b.readBigUInt64LE(0); }; const x25=g8(spv+0x68n); const p0=g8(x25), p1=g8(x25+8n); dump+=" P0=0x"+p0.toString(16)+":"+hex(p0,0x40)+" P1=0x"+p1.toString(16)+":"+hex(p1,0x40)+" P0slot=0x"+g8(p0+0xe7cde0n).toString(16)+" P1slot=0x"+g8(p1+0xe7cde0n).toString(16); dump+=" hp="+JSON.stringify(bionicHeap.stats()); } catch(e){ dump+=" x25Err="+e.message; }
        try { const sp=ctx.getSp(); const w=Buffer.from(ctx.readGuest(sp,0x100)); let out=""; for (let o=0;o<0x100;o+=8) out+=" S+"+o.toString(16)+"="+w.readBigUInt64LE(o).toString(16); dump+=out; } catch(e){ dump+=" spdumpErr="+e.message; }
        try { let f=ctx.getX(29); for (let i=0;i<8 && f!==0n;i++){ const w=Buffer.from(ctx.readGuest(f,0x30)); const u=(o)=>w.readBigUInt64LE(o); dump+=" FP"+i+"=0x"+f.toString(16)+" vr="+w.toString("hex"); f=u(0); } } catch(e){ dump+=" fpwalkErr="+e.message; }
        try { const sp=ctx.getSp(); const fp=ctx.getX(29); const obj=BigInt("0x"+Buffer.from(ctx.readGuest(fp+0x50n,8)).reverse().toString("hex")); dump+=" callerX19=0x"+obj.toString(16)+" sp=0x"+sp.toString(16)+" fp=0x"+fp.toString(16); for (let q=0;q<0x100;q+=0x20) dump+=" @0x"+(obj+BigInt(q)).toString(16)+"="+Buffer.from(ctx.readGuest(obj+BigInt(q),0x20)).toString("hex"); } catch(e){ dump+=" dump2Err="+e.message; } console.warn("[HEAPTRY] x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" lr=0x"+ctx.getX(30).toString(16)+" err="+error.message+dump+" stats="+JSON.stringify(bionicHeap.stats())); }
        const tp = ctx.getTpidrEl0?.() ?? 0n;
        if (tp !== 0n) {
          const bytes = new Uint8Array(4);
          new DataView(bytes.buffer).setInt32(0, 12, true); // ENOMEM
          ctx.writeGuest(tp + 0x100n, bytes);
        }
        return 0n;
      }
    };
    const __bigAlloc = LC_ENV.LC_BIGALLOC ? Number(LC_ENV.LC_BIGALLOC) : 0;
    const __traceBig = (ctx, what, size, ptr) => {
      if (!__bigAlloc || size < __bigAlloc) return;
      let chain = "";
      try {
        let fp = ctx.getX(29);
        for (let i = 0; i < 6 && fp !== 0n; i++) {
          const w = Buffer.from(ctx.readGuest(fp + 8n, 8));
          chain += " lr" + i + "=0x" + w.readBigUInt64LE(0).toString(16);
          fp = Buffer.from(ctx.readGuest(fp, 8)).readBigUInt64LE(0);
        }
      } catch {}
      console.log("[BIGALLOC] " + what + " size=0x" + size.toString(16) + " -> 0x" + ptr.toString(16) + " lr=0x" + ctx.getX(30).toString(16) + chain);
    };
    const routes = [
      { name: "malloc", va: 0x1b1a0n, fn: (ctx) => { const sz = Number(ctx.getX(0) & 0xffffffffn); return __heapTry(ctx, () => { const p = BigInt(bionicHeap.malloc(sz)); __traceBig(ctx, "malloc", sz, p); return p; }); } },
      { name: "free", va: 0x1b290n, fn: (ctx) => { try { bionicHeap.free(ctx.getX(0)); } catch {} return 0n; } },
      { name: "realloc", va: 0x1b378n, fn: (ctx) => { const sz = Number(ctx.getX(1) & 0xffffffffn); return __heapTry(ctx, () => { const p = BigInt(bionicHeap.realloc(ctx.getX(0), sz)); __traceBig(ctx, "realloc", sz, p); return p; }); } },
      { name: "calloc", va: 0x1b680n, fn: (ctx) => { const sz = Number((ctx.getX(0) & 0xffffffffn) * (ctx.getX(1) & 0xffffffffn)); return __heapTry(ctx, () => { const p = BigInt(bionicHeap.calloc(Number(ctx.getX(0) & 0xffffffffn), Number(ctx.getX(1) & 0xffffffffn))); __traceBig(ctx, "calloc", sz, p); return p; }); } },
      { name: "memalign", va: 0x1b574n, fn: (ctx) => BigInt(bionicHeap.memalign(Number(ctx.getX(1) & 0xffffffffn), Number(ctx.getX(0) & 0xffffffffn))) },
      { name: "malloc_usable_size", va: 0x1b484n, fn: (ctx) => BigInt(bionicHeap.mallocUsableSize(ctx.getX(0))) },
      { name: "strdup", va: 0x1bc80n, fn: (ctx) => BigInt(bionicHeap.strdup(ctx.getX(0))) },
      { name: "posix_memalign", va: 0x1bc18n, fn: (ctx) => {
          const memptr = ctx.getX(0);
          const result = bionicHeap.posixMemalign(Number(ctx.getX(1) & 0xffffffffn), Number(ctx.getX(2) & 0xffffffffn));
          if (result.error === 0 && memptr !== 0n) {
            const bytes = new Uint8Array(8);
            new DataView(bytes.buffer).setBigUint64(0, result.pointer, true);
            try { ctx.writeGuest(memptr, bytes); }
            catch { return 22n; }
          }
          return BigInt(result.error);
        } }
    ];
    if (mallocRedirect?.loadBias !== undefined) {
      const base = BigInt(mallocRedirect.loadBias);
      logFileOutput(4, "[patch:" + stage + "] libMallocRedirect loadBias @0x" + base.toString(16));
      for (const r of routes) {
        const addr = base + r.va;
        try {
          runtime.registerFunctionOverride(addr, (ctx) => { ctx.setX(0, r.fn(ctx)); });
          logFileOutput(4, "[patch:" + stage + "] mallocRedirect." + r.name + " @0x" + addr.toString(16) + " -> bionic");
        } catch (e) {
          logFileOutput(4, "[patch:" + stage + "] failed mallocRedirect." + r.name + ": " + (e?.message || e));
        }
      }
    } else {
      logFileOutput(2, "[patch:" + stage + "] libMallocRedirect load bias unavailable; bionic allocator routes not installed");
    }

    // libmaesdk static initializers recursively enter the redirect allocator
    // until the guest dispatch budget is exhausted. Two consecutive entries
    // hit the same recursion, so bypass the rest of this SDK
    // library's init array while keeping every other library native.
    const maesdk = librarySet.initializationOrder.find(library => library.name === "libmaesdk.so");
    const maesdkInits = maesdk?.initArray ?? [];
    for (let index = 2; index < maesdkInits.length; index++) {
      const maesdkInit = maesdkInits[index];
      try {
        runtime.registerFunctionOverride(maesdkInit, ctx => {
          ctx.setX(0, 0n);
          logFileOutput(4, "[patch:" + stage + "] stubbed libmaesdk.so init_array[" + index + "] @0x" + BigInt(maesdkInit).toString(16));
        });
      } catch (e) {
        logFileOutput(4, "[patch:" + stage + "] failed to stub libmaesdk init_array[" + index + "]: " + (e?.message || e));
      }
    }

  }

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
    try { await runLibraryConstructors({ maxDispatchesPerInit: 1000, yieldOnInitBudget: false,
      stubFailedInitializers: true, tolerateErrors: true }); } catch (error) { jniOnLoadState = "failed"; throw error; }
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
      const result = await runtime.invokeGuest(entry.address, { args: [jniRuntime.javaVmPointer, 0n], maxDispatches: 1000000 });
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
    bionicStdioImports,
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
    spawnThread: (entryPoint, arg, stackPointer) => runtime.spawnThread(entryPoint, arg, stackPointer),
    runScheduler: (options) => runtime.runScheduler(options),
    requestYield: () => runtime.requestYield(),
    blockThread: (tid, reason, blockOn) => runtime.blockThread(tid, reason, blockOn),
    unblockThread: (tid) => runtime.unblockThread(tid),
    signalCondVar: (condPtr) => signalCondVar(condPtr),
    signalVsync: (fd) => signalVsync(fd),
    getCurrentThread: () => runtime.getCurrentThread(),
    getThreads: () => runtime.getThreads(),
    getReadyQueue: () => runtime.getReadyQueue(),
    getGameActivityThreadStruct: () => __gameActivityThreadStruct,
    initializeGameActivity: async () => {
      applyKnownGuestPatches("initializeGameActivity");
      const gameActivity = createGameActivityRuntime();
      return gameActivity.initializeNativeCodeAsync();
    },
    launchGameActivity: async ({ width = nativeWindowRuntime?.width,
      height = nativeWindowRuntime?.height, format = 4, focused = true, options = {} } = {}) => {
      if (!nativeWindowRuntime) throw new Error("GameActivity launch requires a browser-backed ANativeWindow");
      const gameActivity = createGameActivityRuntime();
      // Single-thread harness: no real GameActivity worker thread.
      // Emulate command queue processing by handling android_app_write_cmd synchronously.
      const appWriteCmd = 0x7000000000n + 0x74b4754n;
      const appPreExec  = 0x7000000000n + 0x74b45c8n;
      const appPostExec = 0x7000000000n + 0x74b46b4n;
      const appSetState = 0x7000000000n + 0x74b4840n; // best-effort; may differ, guarded
      const origWrite = null;
      // The guest's own android_app_write_cmd only needs a working msgpipe
      // (write rfd=9/wfd=10 into the bionic pipe). Emulating it hides the real
      // pipeline, so allow callers to opt out and take the genuine path.
      const emulateWriteCmd = options.emulateAppCommands !== false;
      if (!emulateWriteCmd) { /* real guest write_cmd writes into the msgpipe */ }
      else try {
        runtime.registerFunctionOverride(appWriteCmd, (ctx) => {
          const app = ctx.getX(0);
          const cmd = ctx.getX(1);
          const cmdI8 = BigInt.asIntN(8, cmd);
          logFileOutput(4, "[appcmd] write_cmd app=0x" + app.toString(16) + " cmd=" + cmdI8.toString());
          __pendingAppCmds.push({ app, cmd: cmd & 0xffn });
          try {
            const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(cmd & 0xffn), true);
            guestMemory.writeGuest(app + 0x58n, b);
            try { const cur = guestMemory.readGuest(app + 0x158n, 8); guestMemory.writeGuest(app + 0x38n, cur); } catch {}
          } catch {}
          ctx.setX(0, 1n);
        });
        logFileOutput(4, "[patch:launch] emulating android_app_write_cmd @0x" + appWriteCmd.toString(16));
      } catch (e) { logFileOutput(4, "[patch:launch] failed write_cmd override: " + (e?.message || e)); }

      let launched;
      launched = await gameActivity.launchAsync({ width, height, format, focused, options: { ...options, maxDispatches: Math.min(Number(options.maxDispatches ?? 500000), 500000) } });

      // Single-thread harness: try to drive worker to process window/init commands for first frame.
      if (__gameActivityThreadStruct && emulateWriteCmd) {
        try {
          const cmds = [10,11,1,6,3,2,4,8,5,13,12,7,9]; // broad sweep: START,RESUME,INIT_WINDOW,GAINED_FOCUS,WINDOW_RESIZED plus standard native_app_glue numbers
          for (const cmd of cmds) {
            try {
              const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, cmd, true);
              guestMemory.writeGuest(__gameActivityThreadStruct + 0x58n, b);
              try { const cur = guestMemory.readGuest(__gameActivityThreadStruct + 0x158n, 8); guestMemory.writeGuest(__gameActivityThreadStruct + 0x38n, cur); } catch {}
              const r = await jniHost.callGuestFunctionAsync(__appPreExec, [__gameActivityThreadStruct, BigInt(cmd)]);
              logFileOutput(4, "[appcmd] pre_exec cmd=" + cmd + " dispatches=" + (r?.dispatches ?? 0));
            } catch (e) { logFileOutput(4, "[appcmd] pre_exec cmd=" + cmd + " err " + (e?.message||e)); }
            try {
              const r = await jniHost.callGuestFunctionAsync(__appPostExec, [__gameActivityThreadStruct, BigInt(cmd)]);
              logFileOutput(4, "[appcmd] post_exec cmd=" + cmd + " dispatches=" + (r?.dispatches ?? 0));
            } catch (e) { logFileOutput(4, "[appcmd] post_exec cmd=" + cmd + " err " + (e?.message||e)); }
          }
        } catch (e) {
          logFileOutput(4, "[appcmd] worker-drive err " + (e?.message || e));
        }
      }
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
      return Object.freeze({ ...launched, lifecycleBound: gameActivityLifecycleBinding !== null, pumpLooper: __pumpLooper });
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
    initialize: (options) => runLibraryConstructors(options),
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
      unresolvedWeakImports: librarySet.unresolvedWeakImports?.length ?? 0,
      assets: assetManager.stats(),
      guestMemory: { mappedRegions: guestMemory.mappings.length, runtimeBytes: guestMemory.runtimeBytes, usedBytes: guestMemory.usedBytes, allocations: guestMemory.runtimeAllocationStats }
    }),
    close: () => { gameActivityLifecycleBinding?.dispose(); inputBinding?.dispose(); androidInputRuntime.destroy(); bionicFileSystem.closeAll(); assetManager.closeAll(); nativeWindowRuntime?.destroy(); jniRuntime.cleanupCurrentThread(); bionicHeap.close(); return runtime.close(); }
  });
}

