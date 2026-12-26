import { createPackagedGuestRuntime } from "/src/runtime/package-runtime.mjs";

const state = document.querySelector("#state");
const canvas = document.querySelector("#game");
function log(msg) {
  console.log("[web]", msg);
  state.textContent = msg;
}

// Diagnostic: dump full state of all scheduler threads
function dumpThreadState(pkgRuntime, label) {
  const runtime = pkgRuntime.runtime;
  const threadMap = pkgRuntime.getThreads();
  const readyQueue = pkgRuntime.getReadyQueue ? pkgRuntime.getReadyQueue() : [];
  const stats = pkgRuntime.stats ? pkgRuntime.stats() : {};
  console.log("[THREAD-DUMP] " + label + " threads=" + threadMap.size + " readyQueue=" + JSON.stringify(readyQueue) + " stats=" + JSON.stringify(stats));
  for (const [tid, ctx] of threadMap) {
    const pc = runtime.readThreadRegister(tid, "pc");
    const sp = runtime.readThreadRegister(tid, "sp");
    const x0 = runtime.readThreadRegister(tid, 0);
    const lr = runtime.readThreadRegister(tid, 30);
    console.log("[THREAD-DUMP] tid=" + tid + " status=" + (ctx.status ?? "?") + " blockReason=" + (ctx.blockReason ?? "-") + " blockOn=" + (ctx.blockOn != null ? "0x" + ctx.blockOn.toString(16) : "-") + " started=" + ctx.started + " initialized=" + ctx.initialized + " pc=" + (pc != null ? "0x" + pc.toString(16) : "null") + " sp=" + (sp != null ? "0x" + sp.toString(16) : "null") + " x0=0x" + (x0 != null ? x0.toString(16) : "null") + " lr=0x" + (lr != null ? lr.toString(16) : "null") + " callStackDepth=" + (ctx.callStack ? ctx.callStack.length : 0));
  }
}

let pixelReadback = null;
function hashCanvasPixels(glCtx) {
  if (!glCtx) return null;
  const w = glCtx.drawingBufferWidth;
  const h = glCtx.drawingBufferHeight;
  if (w === 0 || h === 0) return null;
  const byteLength = w * h * 4;
  if (!pixelReadback || pixelReadback.byteLength !== byteLength) pixelReadback = new Uint8Array(byteLength);
  const pixels = pixelReadback;
  // A guest may leave a texture framebuffer or a pack buffer bound at swap.
  // Only the default framebuffer is actually presented to the canvas.
  const fbo = glCtx.getParameter(glCtx.READ_FRAMEBUFFER_BINDING);
  const pack = glCtx.getParameter(glCtx.PIXEL_PACK_BUFFER_BINDING);
  const params = [glCtx.PACK_ALIGNMENT, glCtx.PACK_ROW_LENGTH, glCtx.PACK_SKIP_PIXELS, glCtx.PACK_SKIP_ROWS];
  const saved = params.map(param => glCtx.getParameter(param));
  try {
    glCtx.bindFramebuffer(glCtx.READ_FRAMEBUFFER, null);
    glCtx.bindBuffer(glCtx.PIXEL_PACK_BUFFER, null);
    params.forEach((param, i) => glCtx.pixelStorei(param, i === 0 ? 1 : 0));
    glCtx.readPixels(0, 0, w, h, glCtx.RGBA, glCtx.UNSIGNED_BYTE, pixels);
  } finally {
    params.forEach((param, i) => glCtx.pixelStorei(param, saved[i]));
    glCtx.bindBuffer(glCtx.PIXEL_PACK_BUFFER, pack);
    glCtx.bindFramebuffer(glCtx.READ_FRAMEBUFFER, fbo);
  }
  const colors = new Uint32Array(pixels.buffer);
  let hash = 2166136261, varied = false;
  for (const color of colors) {
    if ((color & 0xffffff) !== (colors[0] & 0xffffff)) varied = true;
    hash = Math.imul(hash ^ color, 16777619);
  }
  return varied ? (hash >>> 0).toString(16) : null;
}

async function readPkg(p) {
  if (p.startsWith("assets/") && assetPaths && !assetPaths.has(p)) {
    throw Object.assign(new Error("Missing APK asset " + p), { code: "ENOENT" });
  }
  let url = "/payload/" + p;
  let response = await fetch(url);
  if (!response.ok && !p.startsWith("code/")) {
    const fallback = "/payload/code/" + p;
    const r2 = await fetch(fallback);
    if (r2.ok) { response = r2; url = fallback; }
  }
  if (!response.ok) {
    const err = new Error("Fetch failed: " + url + " HTTP " + response.status);
    if (response.status === 404) err.code = "ENOENT";
    throw err;
  }
  return new Uint8Array(await response.arrayBuffer());
}

let assetIndex, assetPaths;
async function listFiles(prefix) {
  if (!assetIndex) {
    const bytes = await readPkg("eaglerrock-apk-manifest.json");
    assetIndex = JSON.parse(new TextDecoder().decode(bytes)).files.map(file => file.path);
    assetPaths = new Set(assetIndex);
  }
  return assetIndex.filter(file => file.startsWith(prefix));
}

async function main() {
  log("Creating guest runtime...");
  const runtime = await createPackagedGuestRuntime({
    readFile: readPkg,
    listFiles,
    canvas,
    surfaceWidth: 960,
    surfaceHeight: 540,
    logFileOutput: (level, message) => {
      const text = String(message);
      console.log("[guest]", text);
      if (text.toLowerCase().includes("android_main starting")
          && canvas.dataset.androidMainStarted !== "true") {
        canvas.dataset.androidMainStarted = "true";
        log("ANDROID_MAIN_STARTED guest-log=" + text);
      }
    },
    maxGuestDispatches: 10000000,
    maximumCachedBatches: 1,
    maxCachedSourceBytes: 512 * 1024,
    maximumMemoryPages: 262144,
  });

  const bootstrapHandles = new Map();
  const markBootstrapRead = (handle, via, bytes = null) => {
    const path = bootstrapHandles.get(handle);
    if (!path || canvas.dataset.bootstrapJsonRead === "true") return;
    canvas.dataset.bootstrapJsonRead = "true";
    canvas.dataset.bootstrapJsonReadVia = via;
    if (bytes !== null) canvas.dataset.bootstrapJsonReadBytes = String(bytes);
    log("BOOTSTRAP_JSON_READ path=" + path + " via=" + via
      + (bytes === null ? "" : " bytes=" + bytes));
  };
  for (const [address, name] of runtime.runtime.importNames.entries()) {
    const original = runtime.runtime.imports.get(address);
    if (typeof original !== "function") continue;
    if (name === "AAssetManager_open" || name === "AAssetManager_openNonAsset") {
      runtime.runtime.imports.set(address, async (ctx) => {
        let path = "";
        try { path = ctx.readCString(ctx.getX(1), 2048); } catch {}
        const result = await original(ctx);
        const handle = ctx.getX(0);
        if (path.toLowerCase().endsWith("bootstrap.json") && handle !== 0n) {
          bootstrapHandles.set(handle, path);
          canvas.dataset.bootstrapJsonOpened = "true";
          log("BOOTSTRAP_JSON_OPENED path=" + path + " handle=0x" + handle.toString(16));
        }
        return result;
      });
    } else if (name === "AAsset_read") {
      runtime.runtime.imports.set(address, async (ctx) => {
        const handle = ctx.getX(0);
        const result = await original(ctx);
        if (bootstrapHandles.has(handle)) {
          const bytes = BigInt.asIntN(64, ctx.getX(0));
          if (bytes > 0n) markBootstrapRead(handle, "AAsset_read", bytes);
        }
        return result;
      });
    } else if (name === "AAsset_getBuffer") {
      runtime.runtime.imports.set(address, async (ctx) => {
        const handle = ctx.getX(0);
        const result = await original(ctx);
        if (bootstrapHandles.has(handle) && ctx.getX(0) !== 0n) {
          markBootstrapRead(handle, "AAsset_getBuffer");
        }
        return result;
      });
    }
  }

  const egl = runtime.androidEglRuntime;
  // One guest frame may span many browser paints while loading WASM batches.
  egl.webglAttributes.preserveDrawingBuffer = true;
  const capture = new URLSearchParams(location.search).has("capture");
  if (capture) globalThis.__guestFrames = [];
  let lastDrawCount = 0, consecutive = 0, presents = 0;
  egl.onPresent = () => {
    const draws = runtime.androidGlesRuntime.drawCalls;
    const hash = draws > lastDrawCount ? hashCanvasPixels(egl.contexts.get(egl.currentContext)?.gl) : null;
    consecutive = hash ? consecutive + 1 : 0;
    presents++;
    if (hash && !canvas.dataset.firstFrame) {
      canvas.dataset.firstFrame = String(presents);
      log("FIRST_FRAME_PRESENTED guest swap #" + presents + " hash=" + hash);
    }
    canvas.dataset.consecutiveDraws = String(consecutive);
    if (capture && !canvas.dataset.threeDrawnFrames) {
      if (hash) globalThis.__guestFrames.push(canvas.toDataURL("image/png"));
      else globalThis.__guestFrames.length = 0;
    }
    if (consecutive === 3) canvas.dataset.threeDrawnFrames = "true";
    if (presents <= 10 || presents % 60 === 0 || consecutive === 3) {
      log("Guest swap #" + presents + " draws=" + (draws - lastDrawCount) + " hash=" + hash
        + " consecutive drawn frames=" + consecutive);
    }
    lastDrawCount = draws;
  };

  globalThis.__runtime = runtime;
  setInterval(() => {
    if (typeof globalThis.gc === "function") globalThis.gc();
    const heap = performance.memory ? {
      usedBytes: performance.memory.usedJSHeapSize,
      totalBytes: performance.memory.totalJSHeapSize,
      limitBytes: performance.memory.jsHeapSizeLimit
    } : null;
    const stateView = new DataView(runtime.runtime.memory.buffer);
    const guestThreads = [...runtime.getThreads()].map(([id, thread]) => {
      const state = Number(thread.statePointer);
      return {
        id,
        status: thread.status,
        blockReason: thread.blockReason ?? null,
        pc: "0x" + stateView.getBigUint64(state + 32 * 8, true).toString(16),
        lr: "0x" + stateView.getBigUint64(state + 30 * 8, true).toString(16),
        stackFrames: thread.callStack?.length ?? 0
      };
    });
    log("Runtime heartbeat: " + JSON.stringify({ runtime: runtime.stats(), heap,
      wasmMemoryBytes: runtime.runtime.memory.buffer.byteLength, gcAvailable: typeof globalThis.gc === "function",
      guestThreads }));
  }, 30000);
  setInterval(() => {
    if (typeof globalThis.gc === "function") globalThis.gc();
  }, 10000);
  const query = new URLSearchParams(location.search);
  globalThis.__glesTrace = query.has("gles") || query.has("trace");
  log("Runtime created. stats: " + JSON.stringify(runtime.stats()));
  if (new URLSearchParams(globalThis.location?.search ?? "").has("trace")) {
    const G3 = 0x70141798e8n;
    const Q = (ctx, a) => { try { const b = ctx.readGuest(a, 8); return "0x" + new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true).toString(16); } catch (e) { return "?"; } };
    let helperHits = 0;
    const watch = (addr, label, cond) => runtime.runtime.registerFunctionOverride(BigInt(addr), (ctx) => {
      if (!cond || cond(ctx)) log("[watch " + label + "] x0=0x" + ctx.getX(0).toString(16) + " x1=0x" + ctx.getX(1).toString(16) + " x2=0x" + ctx.getX(2).toString(16) + " lr=0x" + ctx.getX(30).toString(16) + " sp=0x" + ctx.getSp().toString(16) + " g1=" + Q(ctx, 0x70141798d8n) + " d8=" + Q(ctx, 0x70141798d8n) + " e8=" + Q(ctx, G3));
      return { continue: true };
    });
    watch(0x700b520bb8n, "ctor", () => true);
    watch(0x700b520cf0n, "setter", () => true);
    watch(0x700c72fbe0n, "helper", (ctx) => ctx.getX(0) === 0n || (helperHits++ < 5));
    watch(0x7008cba530n, "frag530", () => true);
    watch(0x7008cba558n, "frag558", () => true);
  }
  const initDispatchBudget = Number(new URLSearchParams(location.search).get("initDispatchBudget") ?? 1000);
  if (!Number.isSafeInteger(initDispatchBudget) || initDispatchBudget < 1 || initDispatchBudget > 10000000) {
    throw new RangeError("Invalid initDispatchBudget URL parameter");
  }
  log("Running library constructors with per-entry dispatch budget " + initDispatchBudget + "...");
  const constructorStartedAt = performance.now();
  const init = await runtime.initialize({ maxDispatchesPerInit: initDispatchBudget, yieldOnInitBudget: false,
    stubFailedInitializers: true, tolerateErrors: true, logInitDiagnostics: false });
  const constructorElapsedMs = Math.round(performance.now() - constructorStartedAt);
  const initArrayErrors = init.errors.filter(error => error.kind === "init_array");
  const initArrayStubs = initArrayErrors.filter(error => error.stubbed).length;
  log("Constructor pass finished: " + init.initArrayCount + " init_array entries; "
    + init.constructorCount + " total constructor entries; " + initArrayErrors.length
    + " handled init_array failures; " + initArrayStubs + " init_array stubs; elapsed "
    + constructorElapsedMs + "ms.");

  log("Running JNI_OnLoad...");
  await runtime.invokeJniOnLoad();
  log("JNI_OnLoad done. state=" + runtime.jniOnLoadState);

  log("Initializing GameActivity...");
  let gaInitDone = false, gaInitValue, gaInitError;
  const gaInitPromise = runtime.initializeGameActivity().then(value => {
    gaInitValue = value;
    gaInitDone = true;
  }, error => {
    gaInitError = error;
    gaInitDone = true;
  });
  let gaPumpRuns = 0, gaPumpLogAt = performance.now();
  const gaVsyncPump = setInterval(() => runtime.signalVsync(7n), 16);
  try {
    while (!gaInitDone) {
      const ready = runtime.runtime.getReadyQueue();
      if (ready.length > 0 && !runtime.runtime.isSchedulerRunning()) {
        await runtime.runtime.runScheduler({
          timeSlice: 10000, maxTotalDispatches: 100000, stepEvents: false
        });
        gaPumpRuns++;
      } else {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (performance.now() - gaPumpLogAt >= 30000) {
        const gaRuntime = runtime.androidGameActivityRuntime;
        const nativeHandle = gaRuntime?.nativeCodeHandle == null
          ? "null" : "0x" + BigInt(gaRuntime.nativeCodeHandle).toString(16);
        log("GameActivity init scheduler pump runs=" + gaPumpRuns
          + " state=" + (gaRuntime?.state ?? "not-created")
          + " nativeHandle=" + nativeHandle
          + " stats=" + JSON.stringify(runtime.runtime.stats()));
        gaPumpLogAt = performance.now();
      }
    }
    await gaInitPromise;
  } finally {
    clearInterval(gaVsyncPump);
  }
  if (gaInitError) throw gaInitError;
  void gaInitValue;
  log("GameActivity initialized.");

  log("Launching GameActivity...");
  // Keep delivering vsync while an asynchronous looper poll is suspended.
  function tick() {
    // The guest registered its Choreographer callback on ALooper fd 7.
    // Signal that descriptor so pollOnce invokes the guest callback each frame.
    runtime.signalVsync(7n);
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true, options: { emulateAppCommands: true } });
  log("GameActivity launched.");

  log("GameActivity surface callbacks completed; entering guest scheduler.");
  dumpThreadState(runtime, "before scheduler");
  let ticks = 0;
  while (true) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    await runtime.runScheduler({ timeSlice: 10000, maxTotalDispatches: 50000, stepEvents: false });
    if (++ticks % 300 === 0) dumpThreadState(runtime, "tick " + ticks);
  }
}

main().catch((error) => {
  console.error("Fatal:", error);
  state.textContent = "Fatal error: " + (error?.message ?? error);
});
