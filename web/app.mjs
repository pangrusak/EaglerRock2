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
    url = "/payload/code/" + p;
    response = await fetch(url);
  }
  if (!response.ok) throw new Error("Fetch failed: " + url + " HTTP " + response.status);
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
  });

  // Hook EGL onPresent to detect FIRST_FRAME_PRESENTED from the game's render loop.
  const egl = runtime.androidEglRuntime;
  let presentCount = 0;
  egl.onPresent = (frame, surface) => {
    presentCount++;
    if (!firstFramePresented) {
      firstFramePresented = true;
      log("FIRST_FRAME_PRESENTED (present #" + presentCount + ")");
    }
  };

  log("Runtime created. stats: " + JSON.stringify(runtime.stats()));

  log("Running library constructors…");
  await runtime.initialize({ maxDispatchesPerInit: 500000, yieldOnInitBudget: true, maxConstructors: 100, tolerateErrors: true });
  log("Library constructors done (limited to 100 constructors).");

  log("Running JNI_OnLoad…");
  await runtime.invokeJniOnLoad();
  log("JNI_OnLoad done. state=" + runtime.jniOnLoadState);

  log("Initializing GameActivity…");
  await runtime.initializeGameActivity();
  log("GameActivity initialized.");

  log("Launching GameActivity…");
  await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true });
  log("GameActivity launched.");

  // Build android_app for android_main. Use hardcoded paths like the probe fallback.
  const gm = runtime.guestMemory;
  const enc = new TextEncoder();
  const allocStr = (s) => { const bytes = enc.encode(s + "\0"); const p = gm.allocateRuntime(bytes.length, 16, "str"); gm.writeGuest(p, bytes); return p; };
  const put64 = (addr, val) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(val)), true); gm.writeGuest(addr, b); };

  const internalPath = allocStr("/data/user/0/com.mojang.minecraftpe/files");
  const externalPath = allocStr("/storage/emulated/0/Android/data/com.mojang.minecraftpe/files");
  const activity = gm.allocateRuntime(0x80, 16, "activity");
  put64(activity + 0x20n, internalPath);
  put64(activity + 0x28n, externalPath);

  const app = gm.allocateRuntime(0x100, 16, "android-app");
  put64(app + 0x00n, activity);
  put64(app + 0x10n, activity);
  put64(app + 0x20n, internalPath);
  put64(app + 0x28n, externalPath);

  log("android_app=0x" + app.toString(16) + " activity=0x" + activity.toString(16));
  log("Running android_main…");

  let result = await runtime.runtime.invokeGuest(base + 0x7ba0594n, {
    args: [app],
    threadId: 1n,
    maxDispatches: 10000000,
    yieldOnBudget: true,
  });

  let yields = 0;
  while (result.yielded && !firstFramePresented) {
    yields++;
    log("android_main yielded #" + yields + " reason=" + result.reason + " frames=" + presentCount);
    const sched = await runtime.runScheduler({ maxTotalDispatches: 5000000 });
    log("Scheduler: totalDispatches=" + sched.totalDispatches + " threadsRemaining=" + sched.threadsRemaining);
    result = await runtime.runtime.invokeGuest(base + 0x7ba0594n, {
      args: [app],
      threadId: 1n,
      maxDispatches: 10000000,
      yieldOnBudget: true,
    });
  }

  // Run the scheduler after android_main returns so spawned threads
  // (e.g. GameActivity worker) can execute and potentially drive the render loop.
  if (!firstFramePresented && result.returned) {
    log("android_main returned; running scheduler for spawned threads…");
    const sched = await runtime.runScheduler({ maxTotalDispatches: 5000000 });
    log("Scheduler: totalDispatches=" + sched.totalDispatches + " threadsRemaining=" + sched.threadsRemaining + " frames=" + presentCount);
  }

  if (firstFramePresented) {
    log("SUCCESS: Native FIRST_FRAME_PRESENTED achieved from game render loop");
  } else if (result.returned) {
    log("android_main returned x0=" + result.x0 + " dispatches=" + result.dispatches);
    log("FIRST_FRAME_PRESENTED not reached (android_main exited without presenting)");
  } else {
    log("android_main stopped: reason=" + result.reason);
  }
}

main().catch((error) => {
  console.error("Fatal:", error);
  state.textContent = "Fatal error: " + (error?.message ?? error);
});
