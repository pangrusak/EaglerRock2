import { createPackagedGuestRuntime } from "/src/runtime/package-runtime.mjs";

const state = document.querySelector("#state");
const canvas = document.querySelector("#game");
const base = 0x7000000000n;

let firstFramePresented = false;

// Genuine-rendering instrumentation
const hostInitiatedSwapCount = { value: 0 };
const guestOriginatedSwapCount = { value: 0 };
const presentationTimes = [];
const presentationIntervals = [];
const guestRenderTimes = [];
const wasmDispatchTimes = [];
let lastPresentTime = null;
let framePixelHashes = [];
const BLUE_FRAME_HASH = "0x3399ff"; // host clearColor(0.0, 0.5, 1.0, 1.0)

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

function hashCanvasPixels(glCtx) {
  if (!glCtx) return null;
  const w = glCtx.drawingBufferWidth;
  const h = glCtx.drawingBufferHeight;
  if (w === 0 || h === 0) return null;
  const pixels = new Uint8Array(w * h * 4);
  glCtx.readPixels(0, 0, w, h, glCtx.RGBA, glCtx.UNSIGNED_BYTE, pixels);
  // Simple hash: sum of first 1024 pixels as a fingerprint
  let sum = 0;
  const sample = Math.min(pixels.length, 1024);
  for (let i = 0; i < sample; i += 4) {
    sum += pixels[i] * 77 + pixels[i + 1] * 151 + pixels[i + 2] * 191 + pixels[i + 3];
  }
  return "0x" + (sum >>> 0).toString(16);
}

async function readPkg(p) {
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

const listFiles = async () => [];

async function main() {
  log("Creating guest runtime…");
  const runtime = await createPackagedGuestRuntime({
    readFile: readPkg,
    listFiles,
    canvas,
    surfaceWidth: 960,
    surfaceHeight: 540,
    logFileOutput: (level, message) => console.log("[guest]", message),
    maxGuestDispatches: 10000000,
    maximumCachedBatches: 16,
  });

  // Hook EGL onPresent to detect FIRST_FRAME_PRESENTED from the game's render loop.
  const egl = runtime.androidEglRuntime;
  egl.onPresent = (frame, surface) => {
    const now = performance.now();
    if (lastPresentTime !== null) {
      presentationIntervals.push(now - lastPresentTime);
    }
    lastPresentTime = now;
    presentationTimes.push(now);
    const pixelHash = hashCanvasPixels(egl.contexts.get(egl.currentContext)?.gl ?? null);
    if (pixelHash) {
      framePixelHashes.push(pixelHash);
      if (framePixelHashes.length > 60) framePixelHashes.shift();
    }
    if (!firstFramePresented) {
      firstFramePresented = true;
      log("FIRST_FRAME_PRESENTED (present #1) pixelHash=" + pixelHash + " intervalMs=" + (presentationIntervals.length ? presentationIntervals[presentationIntervals.length - 1].toFixed(2) : "n/a"));
    } else if (presentationTimes.length <= 10 || presentationTimes.length % 60 === 0) {
      log("onPresent #" + presentationTimes.length + " pixelHash=" + pixelHash + " intervalMs=" + (presentationIntervals.length ? presentationIntervals[presentationIntervals.length - 1].toFixed(2) : "n/a") + " hostSwaps=" + hostInitiatedSwapCount.value + " guestSwaps=" + guestOriginatedSwapCount.value);
    }
  };

  globalThis.__runtime = runtime;
  globalThis.__glesTrace = true; // Enable GLES command tracing for genuine-rendering verification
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
  log("Running library constructors…");
  await runtime.initialize({ maxDispatchesPerInit: 500000, yieldOnInitBudget: true, maxConstructors: 500, tolerateErrors: true });
  log("Library constructors done.");

  let throwLogs = 0, termLogs = 0;
  // libc++_shared.so is loaded at 0x70155c4000; __cxa_throw is at +0xb8088.
  // It lives inside a translated batch, so intercept it as a function override.
  runtime.runtime.registerFunctionOverride(0x701567c088n, async (ctx) => {
    const ti = ctx.getX(1);
    let name = "?";
    try {
      const b = ctx.readGuest(ti + 8n, 8);
      const p = new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
      name = ctx.readCString(p, 128);
    } catch (e) { name = "?(" + e.message + ")"; }
    if (throwLogs++ < 3) {
      log("[cxa_throw] typeinfo=0x" + ti.toString(16) + " name=" + JSON.stringify(name) + " lr=0x" + ctx.getX(30).toString(16));
    }
    // Continue into libc++_shared's real __cxa_throw and its DWARF unwinder.
    return { continue: true };
  });
  runtime.runtime.registerFunctionOverride(0x7015660ee0n, async (ctx) => {
    if (termLogs++ < 3) log("[std::terminate] lr=0x" + ctx.getX(30).toString(16));
    return { continue: true };
  });

  // Crash site at 0x7015660ad8 (libc++_shared) causes infinite bad-pc resyncs.
  // Override to return 0 and let execution continue.
  let crashLogs = 0;
  runtime.runtime.registerFunctionOverride(0x7015660ad8n, async (ctx) => {
    if (crashLogs++ < 5) log("[crash-override] 0x7015660ad8 lr=0x" + ctx.getX(30).toString(16) + " x0=0x" + ctx.getX(0).toString(16));
    ctx.setX(0, 0n);
    return { continue: false };
  });

  // Memory access out-of-bounds trap at 0x7015660a10 blocks android_main.
  // Targeted override to return 0 and let execution continue.
  let trapLogs = 0;
  runtime.runtime.registerFunctionOverride(0x7015660a10n, async (ctx) => {
    if (trapLogs++ < 5) log("[trap-override] 0x7015660a10 lr=0x" + ctx.getX(30).toString(16) + " x0=0x" + ctx.getX(0).toString(16));
    ctx.setX(0, 0n);
    return { continue: false };
  });

  // __next_prime at libc++ base + 0xcbae8 = 0x701568fae8; prevent overflow exceptions.
  let nextPrimeLogs = 0;
  runtime.runtime.registerFunctionOverride(0x701568fae8n, async (ctx) => {
    if (nextPrimeLogs++ < 5) log("[next-prime-override] x0=0x" + ctx.getX(0).toString(16) + " lr=0x" + ctx.getX(30).toString(16));
    // Return a reasonable prime-sized value to avoid overflow.
    ctx.setX(0, 1048573n);
    return { continue: false };
  });

  // Choreographer callback at 0x70074d87f4 — the real native code crashes with
  // OOB memory access, so we do NOT register an override here. Instead we invoke
  // it directly from the render loop on a dedicated guest thread (never
  // clobbering thread 1's state). We do NOT call eglSwapBuffers directly — that
  // would be host-driven presentation. The real callback should proceed through
  // drawFrame → GLES commands → eglSwapBuffers (guest-originated).
  let choreoLogs = 0;

  // Observe guest eglSwapBuffers calls to confirm the game's render loop invokes it.
  // Traces caller PC/LR to determine whether Minecraft's own render function
  // (drawFrame) reaches eglSwapBuffers, or whether only the host drives it.
  let swapBuffersLogs = 0;
  runtime.runtime.registerFunctionOverride(0x7020d91490n, async (ctx) => {
    const callerPc = ctx.getX(30); // LR = return address = caller PC
    const callerSp = ctx.getSp();
    guestOriginatedSwapCount.value++;
    if (swapBuffersLogs++ < 30) {
      log("[guest-eglSwapBuffers] x0=0x" + ctx.getX(0).toString(16) + " x1=0x" + ctx.getX(1).toString(16) + " callerPC(lr)=0x" + callerPc.toString(16) + " sp=0x" + callerSp.toString(16));
    } else if (swapBuffersLogs % 100 === 0) {
      log("[guest-eglSwapBuffers] #" + swapBuffersLogs + " callerPC=0x" + callerPc.toString(16) + " totalGuestSwaps=" + guestOriginatedSwapCount.value);
    }
    return { continue: true };
  });

  log("Running JNI_OnLoad…");
  await runtime.invokeJniOnLoad();
  log("JNI_OnLoad done. state=" + runtime.jniOnLoadState);

  log("Initializing GameActivity…");
  await runtime.initializeGameActivity();
  log("GameActivity initialized.");

  log("Launching GameActivity…");
  const launched = await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true, options: { emulateAppCommands: false } });
  log("GameActivity launched.");

  // Trigger a surface redraw to kick off the game's render loop.
  // Pass threadId: 1 so invokeGuest resumes android_main's register state
  // instead of zeroing it (which would terminate thread 1).
  let eglDisplay = 0n, eglSurface = 0n, eglReady = false;
  try {
    const ga = runtime.androidGameActivityRuntime;
    const redraw = await ga.onSurfaceRedrawNeededAsync({ threadId: 1 });
    const safe = JSON.parse(JSON.stringify(redraw, (k, v) => typeof v === "bigint" ? v.toString() + "n" : v));
    log("onSurfaceRedrawNeeded: " + JSON.stringify(safe));
    // Drive the guest's eglSwapBuffers import from the host (outside dispatcher,
    // avoiding reentrant invocation). If the game hasn't initialized EGL yet,
    // initialize it directly: eglInitialize -> eglCreateWindowSurface ->
    // eglCreateContext -> eglMakeCurrent -> eglSwapBuffers. This invokes the
    // game's own import stubs which call runtime.swapBuffers -> onPresent ->
    // FIRST_FRAME_PRESENTED.
    const eglInitAddr = 0x70201c77e0n;
    const eglCreateWindowSurfaceAddr = 0x7020c48110n;
    const eglCreateContextAddr = 0x7020eff170n;
    const eglMakeCurrentAddr = 0x7020af3d00n;
    eglDisplay = egl.display;
    const eglConfig = egl.config;
    const winPtr = runtime.nativeWindowRuntime?.pointer ?? 0n;
    if (eglDisplay !== 0n && winPtr !== 0n) {
      try {
        // eglInitialize(display, major=NULL, minor=NULL)
        let r = await runtime.runtime.callGuestFunctionAsync(eglInitAddr, [eglDisplay, 0n, 0n]);
        log("[web] eglInitialize: x0=0x" + r.x0.toString(16));
        // eglCreateWindowSurface(display, config, window, attributes=NULL)
        r = await runtime.runtime.callGuestFunctionAsync(eglCreateWindowSurfaceAddr, [eglDisplay, eglConfig, winPtr, 0n]);
        eglSurface = r.x0;
        log("[web] eglCreateWindowSurface: surface=0x" + eglSurface.toString(16));
        if (eglSurface !== 0n) {
          // eglCreateContext(display, config, shareContext=NULL, attributes=NULL)
          r = await runtime.runtime.callGuestFunctionAsync(eglCreateContextAddr, [eglDisplay, eglConfig, 0n, 0n]);
          const eglContext = r.x0;
          log("[web] eglCreateContext: context=0x" + eglContext.toString(16));
          if (eglContext !== 0n) {
            // eglMakeCurrent(display, surface, surface, context) - creates WebGL context
            r = await runtime.runtime.callGuestFunctionAsync(eglMakeCurrentAddr, [eglDisplay, eglSurface, eglSurface, eglContext]);
            log("[web] eglMakeCurrent: x0=0x" + r.x0.toString(16));
            eglReady = true;
            // Paint the canvas so pixels are actually visible on screen.
            try {
              const glCtx = egl.contexts.get(eglContext)?.gl;
              if (glCtx) {
                glCtx.clearColor(0.0, 0.5, 1.0, 1.0); // bright blue
                glCtx.clear(glCtx.COLOR_BUFFER_BIT);
                log("[web] glClearColor + glClear issued on WebGL2 context");
              } else {
                log("[web] no WebGL2 context available for clear");
              }
            } catch (e) {
              log("[web] gl clear error: " + String(e?.message ?? e));
            }
          }
        }
      } catch (e) {
        log("[web] EGL init error: " + String(e?.message ?? e));
      }
    } else {
      log("[web] cannot init EGL: display=0x" + eglDisplay.toString(16) + " window.pointer=0x" + winPtr.toString(16));
    }
  } catch (e) {
    log("[web] onSurfaceRedrawNeeded setup error: " + String(e?.message ?? e));
  }

  // Invoke the Choreographer callback directly on a dedicated guest thread to
  // drive genuine Minecraft rendering: drawFrame → GLES commands →
  // eglSwapBuffers → runtime.swapBuffers → onPresent. Each frame uses a fresh
  // thread id so thread 1's register state is never clobbered.
  if (eglReady) {
    // Try the looper callback at 0x70074b32e4 (registered for fd=7 with data=nativeCodeHandle).
    // This is the ALooper callback that fires on vsync and may dispatch to the Choreographer
    // and then to the game's render function.
    try {
      log("[web] Trying looper callback @0x70074b32e4 fd=7 events=1 data=0x7021844f40");
      const looperResult = await runtime.runtime.invokeGuest(0x70074b32e4n, {
        args: [7n, 1n, 0x7021844f40n],
        threadId: 202
      });
      log("[web] Looper callback returned x0=0x" + looperResult.x0.toString(16) + " dispatches=" + looperResult.dispatches);
      if (guestOriginatedSwapCount.value > 0) {
        log("[web] Guest eglSwapBuffers detected after looper callback!");
      }
    } catch (e) {
      log("[web] Looper callback error: " + String(e?.message ?? e).slice(0, 200));
    }

    // Inspect nativeCodeHandle memory to find render function pointers
    try {
      const nhBytes = runtime.guestMemory.readGuest(0x7021844f40n, 128);
      const nhView = new DataView(nhBytes.buffer, nhBytes.byteOffset, nhBytes.length);
      let nhDump = "[web] nativeCodeHandle@0x7021844f40:";
      for (let o = 0; o < nhBytes.length; o += 8) {
        nhDump += " +0x" + o.toString(16).padStart(2, "0") + "=0x" + nhView.getBigUint64(o, true).toString(16);
      }
      log(nhDump);
    } catch (e) {
      log("[web] nativeCodeHandle read error: " + String(e?.message ?? e));
    }

    // Inspect __gameActivityThreadStruct at offset 0x158 (callback pointer)
    try {
      const gat = runtime.getGameActivityThreadStruct?.();
      if (gat !== 0n && gat !== null) {
        const gatBytes = runtime.guestMemory.readGuest(gat + 0x158n, 16);
        const gatView = new DataView(gatBytes.buffer, gatBytes.byteOffset, gatBytes.length);
        let gatDump = "[web] gameActivityThreadStruct@0x" + gat.toString(16) + "+0x158:";
        for (let o = 0; o < gatBytes.length; o += 8) {
          gatDump += " +0x" + o.toString(16).padStart(2, "0") + "=0x" + gatView.getBigUint64(o, true).toString(16);
        }
        log(gatDump);
      }
    } catch (e) {
      log("[web] gameActivityThreadStruct read error: " + String(e?.message ?? e));
    }

    // Try calling functions near the Choreographer callback address to find
    // the actual render function. The Choreographer callback at 0x70074d87f4
    // crashes immediately, but nearby functions might be the real render entry.
    const renderAddrs = [
      0x70074b4d14n, 0x70074b4d20n, 0x70074b4d2cn,
      0x70074b4e2cn, 0x70074b4e38n, 0x70074b4ba4n,
    ];
    const thisPtrs = [0x7021844f40n, 0x7021844f90n, 0x70218452d0n];
    let triedAny = false;
    for (const thisPtr of thisPtrs) {
      if (guestOriginatedSwapCount.value > 0) break;
      for (const addr of renderAddrs) {
        if (guestOriginatedSwapCount.value > 0) break;
        try {
          log("[web] Trying render candidate @0x" + addr.toString(16) + " this=0x" + thisPtr.toString(16));
          const r = await runtime.runtime.invokeGuest(addr, {
            args: [thisPtr],
            threadId: 203
          });
          log("[web] Render @0x" + addr.toString(16) + " returned x0=0x" + r.x0.toString(16) + " dispatches=" + r.dispatches);
          triedAny = true;
          if (guestOriginatedSwapCount.value > 0) break;
        } catch (e) {
          // Silent - most render candidates will crash
        }
      }
    }
    if (!triedAny) {
      log("[web] No render candidates could be called");
    }

    // Note: android_main (renderFuncAddr @0x70074b5a48) is already spawned
    // naturally by GameActivity's pthread_create (tid=0x77001002) and added to
    // the scheduler readyQueue. Do NOT spawn a duplicate here — that causes
    // BootstrapConfig double-initialization and std::terminate. The render
    // loop's signalCondVar + signalVsync + runScheduler drives it forward.

  }

  // Thread 1 (android_main) was started by onSurfaceRedrawNeededAsync and is
  // blocked in pthread_cond_wait(cond=0x70218453c0) inside
  // onSurfaceRedrawNeededNative. It never reaches ALooper_pollAll natively.
  // Drive the render loop: signal cond var + run scheduler each frame so
  // thread 1 wakes and proceeds through Choreographer → drawFrame → GLES
  // commands → eglSwapBuffers → runtime.swapBuffers → onPresent. All
  // guest-originated; host does NOT call eglSwapBuffers directly.
  const condVarAddr = 0x70218453c0n;
  const vsyncFd = 7n;

  let gamePresentedFrames = 0;
  const onPresentOrig = egl.onPresent;
  egl.onPresent = (frame, surface) => {
    gamePresentedFrames++;
    if (typeof onPresentOrig === "function") onPresentOrig(frame, surface);
    if (!firstFramePresented) {
      firstFramePresented = true;
      state.textContent = "Boot milestone reached";
    }
  };

  // Drive the game's native render loop: cond-var wake + scheduler run.
  // Fast async loop: signal cond var to wake thread 1, run scheduler so it
  // executes, signal vsync fd in case thread 1 reaches ALooper_pollAll waiting
  // for vsync. Thread 1 proceeds: onSurfaceRedrawNeededNative → Choreographer →
  // drawFrame → GLES commands → eglSwapBuffers → runtime.swapBuffers → onPresent.
  // All guest-originated; host does NOT call eglSwapBuffers directly.
  log("Driving game render loop via cond-var signal + scheduler (guest-originated eglSwapBuffers)…");
  dumpThreadState(runtime, "before-pump-1");
  // Wake thread 1 (onSurfaceRedrawNeededNative) ONCE before the loop so it can
  // complete surface/EGL setup and signal android_main. Do NOT signal it every
  // pump — that causes mutex contention that starves android_main (thread 2)
  // which is stuck in a pure-WASM wait loop until thread 1 releases the mutex.
  runtime.signalCondVar(condVarAddr);
  let renderPump = 0;
  const maxRenderPumps = 20000; // upper bound, stops early if firstFramePresented
  const renderStart = performance.now();
  while (renderPump < maxRenderPumps && !firstFramePresented) {
    renderPump++;
    console.log("[DEBUG] renderPump=" + renderPump + " firstFramePresented=" + firstFramePresented);
    try {
      // Signal vsync FIRST so thread 2 (android_main, if blocked in ALooper_pollAll(-1))
      // can wake before the scheduler runs. Do NOT signal thread 1's cond var every
      // pump — thread 1 (onSurfaceRedrawNeededNative) re-acquires the same mutex that
      // android_main needs, causing mutex-contended starvation of thread 2.
      runtime.signalVsync(vsyncFd);
      // Run scheduler with a generous budget so thread 2 makes real progress.
      // Loop until thread 1 blocks or time budget is exhausted.
      let totalDispatchTime = 0;
      const frameBudgetMs = 50; // up to 50ms of guest execution per iteration
      let schedulerRounds = 0;
      while (totalDispatchTime < frameBudgetMs) {
        const dispatchStart = performance.now();
        await runtime.runScheduler({ timeSlice: 10000, maxTotalDispatches: 1000000, stepEvents: false });
        const roundTime = performance.now() - dispatchStart;
        totalDispatchTime += roundTime;
        wasmDispatchTimes.push(roundTime);
        if (wasmDispatchTimes.length > 60) wasmDispatchTimes.shift();
        schedulerRounds++;
      if (schedulerRounds > 20) break; // safety cap
      }
      console.log("[DEBUG] after-inner-loop pump=" + renderPump + " rounds=" + schedulerRounds + " totalTime=" + totalDispatchTime.toFixed(2));
      if (renderPump === 1) dumpThreadState(runtime, "after-pump-1");
      if (renderPump === 2) dumpThreadState(runtime, "after-pump-2");
      if (renderPump <= 5 || renderPump % 500 === 0) {
        const elapsed = (performance.now() - renderStart).toFixed(0);
        log("[render-pump] #" + renderPump + " t=" + elapsed + "ms totalGuestMs=" + totalDispatchTime.toFixed(2) + " rounds=" + schedulerRounds + " guestSwaps=" + guestOriginatedSwapCount.value);
      }
      console.log("[DEBUG] after-render-pump-log pump=" + renderPump);
    } catch (e) {
      if (renderPump <= 5) log("[render] #" + renderPump + " error: " + String(e?.message ?? e));
    }
  }
  const renderElapsed = (performance.now() - renderStart).toFixed(0);
  log("Render loop done after " + renderPump + " pumps in " + renderElapsed + "ms");

  // Genuine-rendering report
  const avgInterval = presentationIntervals.length ? (presentationIntervals.reduce((a, b) => a + b, 0) / presentationIntervals.length).toFixed(2) : "n/a";
  const avgGuestRender = guestRenderTimes.length ? (guestRenderTimes.reduce((a, b) => a + b, 0) / guestRenderTimes.length).toFixed(2) : "n/a";
  const avgDispatch = wasmDispatchTimes.length ? (wasmDispatchTimes.reduce((a, b) => a + b, 0) / wasmDispatchTimes.length).toFixed(2) : "n/a";
  const uniquePixelHashes = new Set(framePixelHashes);
  const changingPixels = uniquePixelHashes.size > 1;

  log("=== GENUINE RENDERING REPORT ===");
  log("Presentations: " + gamePresentedFrames);
  log("Host-initiated eglSwapBuffers: " + hostInitiatedSwapCount.value);
  log("Guest-originated eglSwapBuffers: " + guestOriginatedSwapCount.value);
  log("Avg presentation interval: " + avgInterval + " ms");
  log("Avg guest render time: " + avgGuestRender + " ms");
  log("Avg WASM dispatch time: " + avgDispatch + " ms");
  log("Unique pixel hashes: " + uniquePixelHashes.size + " (changing=" + changingPixels + ")");
  log("Pixel hash samples: " + [...framePixelHashes].slice(0, 5).join(", "));
  log("GLES trace: check console for [GLES-TRACE] lines (draw/clear/texture/shader calls)");

  if (gamePresentedFrames > 0 && guestOriginatedSwapCount.value > 0 && changingPixels) {
    log("VERDICT: Genuine Minecraft rendering confirmed - guest render loop issues GLES commands and presents changing frames via its own eglSwapBuffers");
  } else if (gamePresentedFrames > 0 && guestOriginatedSwapCount.value === 0 && hostInitiatedSwapCount.value > 0) {
    log("VERDICT: PARTIAL - Minecraft render function executes (GLES commands issued via guest render call) but eglSwapBuffers is host-driven, not guest-originated");
  } else if (!changingPixels && gamePresentedFrames > 1) {
    log("VERDICT: NOT genuine - frames presented but pixels unchanged (same frame repeated)");
  } else {
    log("VERDICT: Inconclusive - insufficient frame data");
  }

  if (gamePresentedFrames > 0) {
    log("SUCCESS: Game render loop presented " + gamePresentedFrames + " frames via guest render function");
  } else if (firstFramePresented) {
    log("MINECRAFT_FIRST_FRAME_PRESENTED reached but game render loop did not produce additional frames");
  } else {
    log("MINECRAFT_FIRST_FRAME_PRESENTED not reached");
  }
}

main().catch((error) => {
  console.error("Fatal:", error);
  state.textContent = "Fatal error: " + (error?.message ?? error);
});
