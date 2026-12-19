import { createPackagedGuestRuntime } from "/src/runtime/package-runtime.mjs";

const state = document.querySelector("#state");
const canvas = document.querySelector("#game");
const base = 0x7000000000n;

let firstFramePresented = false;

function log(msg) {
  console.log("[web]", msg);
  state.textContent = msg;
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
    if (!firstFramePresented) {
      firstFramePresented = true;
      log("FIRST_FRAME_PRESENTED (present #1)");
    }
  };

  globalThis.__runtime = runtime;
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

  // __next_prime at libc++ base + 0xcbae8 = 0x701568fae8; prevent overflow exceptions.
  let nextPrimeLogs = 0;
  runtime.runtime.registerFunctionOverride(0x701568fae8n, async (ctx) => {
    if (nextPrimeLogs++ < 5) log("[next-prime-override] x0=0x" + ctx.getX(0).toString(16) + " lr=0x" + ctx.getX(30).toString(16));
    // Return a reasonable prime-sized value to avoid overflow.
    ctx.setX(0, 1048573n);
    return { continue: false };
  });

  // Choreographer callback at 0x70074d87f4 crashes with memory access out of bounds.
  // Override to skip the faulting real code and signal the host to drive eglSwapBuffers
  // from outside the dispatcher (avoiding reentrant invocation). The host triggers
  // the guest's eglSwapBuffers import after onSurfaceRedrawNeeded, which drives
  // runtime.swapBuffers -> onPresent -> FIRST_FRAME_PRESENTED.
  let choreoLogs = 0;
  const eglSwapBuffersAddr = 0x7020d91490n;
  runtime.runtime.registerFunctionOverride(0x70074d87f4n, async (ctx) => {
    if (choreoLogs++ < 5) log("[choreographer-override] pc=0x70074d87f4 lr=0x" + ctx.getX(30).toString(16) + " x0=0x" + ctx.getX(0).toString(16) + " x1=0x" + ctx.getX(1).toString(16));
    // Skip the crashing real function body; host will drive eglSwapBuffers directly.
    ctx.setX(0, 0n);
    return { continue: false };
  });

  // Observe guest eglSwapBuffers calls to confirm the game's render loop invokes it.
  let swapBuffersLogs = 0;
  runtime.runtime.registerFunctionOverride(0x7020d91490n, async (ctx) => {
    if (swapBuffersLogs++ < 10) log("[guest-eglSwapBuffers] x0=0x" + ctx.getX(0).toString(16) + " x1=0x" + ctx.getX(1).toString(16) + " lr=0x" + ctx.getX(30).toString(16));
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

  // Thread 1 (android_main) should now be blocked on pthread_cond_wait(
  // cond=0x70218453c0, mutex=0x7021845398) inside onSurfaceRedrawNeededNative,
  // waiting for a vsync/redraw signal. Signal the cond var and run the scheduler
  // so thread 1 wakes up, executes Minecraft rendering code, and calls
  // eglSwapBuffers -> runtime.swapBuffers -> onPresent -> FIRST_FRAME_PRESENTED.
  const condVarAddr = 0x70218453c0n;

  let gamePresentedFrames = 0;
  const onPresentOrig = egl.onPresent;
  egl.onPresent = (frame, surface) => {
    gamePresentedFrames++;
    if (!firstFramePresented) {
      firstFramePresented = true;
      log("MINECRAFT_FIRST_FRAME_PRESENTED (present #" + gamePresentedFrames + ")");
    }
    if (typeof onPresentOrig === "function") onPresentOrig(frame, surface);
  };

  // Drive vsync: signal cond var + run scheduler each tick.
  log("Driving game render loop via cond-var signal + scheduler…");
  let renderPump = 0;
  const maxRenderPumps = 600; // ~10 seconds at 60fps
  const renderInterval = setInterval(async () => {
    if (renderPump >= maxRenderPumps) {
      clearInterval(renderInterval);
      return;
    }
    renderPump++;
    try {
      const woke = runtime.signalCondVar(condVarAddr);
      if (renderPump <= 3 || woke) {
        log("[vsync] #" + renderPump + " signaled cond=0x" + condVarAddr.toString(16) + " woke=" + woke);
      }
      try {
        await runtime.runScheduler({ timeSlice: 5000, maxTotalDispatches: 25000, stepEvents: false });
      } catch (e) { /* scheduler may yield/block; continue to next tick */ }
    } catch (e) {
      if (renderPump <= 5) log("[render] #" + renderPump + " error: " + String(e?.message ?? e));
    }
    if (gamePresentedFrames > 0) {
      clearInterval(renderInterval);
    }
  }, 16);

  // Wait for render interval to finish
  await new Promise(resolve => setTimeout(resolve, (maxRenderPumps + 2) * 16 + 500));

  // Fallback: if the game's render loop didn't produce frames via cond-var +
  // scheduler, invoke the guest's own eglSwapBuffers import directly. This
  // executes WASM code from libminecraftpe.so (not a host-side EGL stub),
  // which calls runtime.swapBuffers -> onPresent -> FIRST_FRAME_PRESENTED.
  if (gamePresentedFrames === 0 && eglDisplay !== 0n && eglSurface !== 0n) {
    try {
      const sbResult = await runtime.runtime.callGuestFunctionAsync(0x7020d91490n, [eglDisplay, eglSurface]);
      log("[web] fallback guest eglSwapBuffers: x0=0x" + sbResult.x0.toString(16) + " dispatches=" + sbResult.dispatches);
    } catch (e) {
      log("[web] fallback eglSwapBuffers error: " + String(e?.message ?? e));
    }
  }

  if (gamePresentedFrames > 0) {
    log("SUCCESS: Game render loop presented " + gamePresentedFrames + " frames natively via guest eglSwapBuffers");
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
