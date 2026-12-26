import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";

const port = Number(process.env.PORT ?? 8080);
const timeout = Number(process.env.VERIFY_TIMEOUT_MS ?? 2400000);
if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new RangeError("Invalid VERIFY_TIMEOUT_MS");
const initDispatchBudget = Number(process.env.VERIFY_INIT_DISPATCH_BUDGET ?? 1000);
if (!Number.isSafeInteger(initDispatchBudget) || initDispatchBudget < 1 || initDispatchBudget > 10000000) {
  throw new RangeError("Invalid VERIFY_INIT_DISPATCH_BUDGET");
}
const continueAfterBootstrap = process.env.VERIFY_CONTINUE_AFTER_BOOTSTRAP === "1";

const browser = await chromium.launch({
  headless: true,
  args: ["--enable-unsafe-swiftshader", "--renderer-process-limit=1",
    "--js-flags=--expose-gc --max-old-space-size=384"]
});
const page = await browser.newPage();
const verifierGc = setInterval(() => global.gc?.(), 5000);
verifierGc.unref?.();
const verifierMemory = setInterval(() => {
  const memory = process.memoryUsage();
  console.log(`[browser-verify] host memory rss=${memory.rss} heap=${memory.heapUsed} external=${memory.external}`);
}, 30000);
verifierMemory.unref?.();

if (process.env.VERIFY_THREADS === "1") {
  await page.addInitScript(() => {
    // Sample from a separate worker so a long synchronous WASM call is visible.
    const worker = new Worker(URL.createObjectURL(new Blob([`
      let state;
      onmessage = event => { state = event.data; };
      setInterval(() => {
        if (!state) return;
        const view = new DataView(state.memory.buffer);
        const hex = (ptr, offset) => view.getBigUint64(ptr + offset, true).toString(16);
        console.log("[web] sample age=" + (Date.now()-state.at) + "ms draws=" + state.draws +
          " threads=" + state.total + " " + state.threads.map(([id,ptr,status,stack]) =>
            id + ":" + status + " pc=" + hex(ptr,256) + " lr=" + hex(ptr,240) +
            " x0=" + hex(ptr,0) + " stack=" + stack).join(" | "));
      }, 10000);
    `], { type: "text/javascript" })));
    setInterval(() => {
      const rt = globalThis.__runtime;
      if (!rt) return;
      const threads = [...rt.getThreads()];
      worker.postMessage({
        memory: rt.runtime.memory, at: Date.now(), draws: rt.androidGlesRuntime?.drawCalls,
        total: threads.length,
        threads: threads.filter(([id,t]) => id === 2 || !t.blockReason && t.status !== "exited")
          .map(([id,t]) => [id, Number(t.statePointer), t.blockReason ?? t.status,
            t.callStack?.slice(-4).map(frame => frame.returnSite?.toString(16)).join("/")])
      });
    }, 1000);
  });
}

const milestones = {
  firstFrame: false, consecutiveFrames: false, worker: false, choreographer: false,
  swapBuffers: false, constructors: false, jni: false, gameActivity: false,
  gameActivityLaunched: false, androidMainStarted: false, bootstrapOpened: false,
  bootstrapRead: false, androidMainReturned: false,
  initArrayEntries: 0, initArrayFailures: 0, initArrayStubs: 0, initArraySkips: 0,
  preStubbedMalesdk: 0,
  constructorElapsedMs: null
};
page.on("console", (msg) => {
  const text = msg.text();
  const constructorSummary = text.match(/Constructor pass finished: (\d+) init_array entries; (\d+) total constructor entries; (\d+) handled init_array failures; (\d+) init_array stubs; elapsed (\d+)ms\./);
  if (constructorSummary) {
    milestones.initArrayEntries = Number(constructorSummary[1]);
    milestones.initArrayFailures = Number(constructorSummary[3]);
    milestones.initArrayStubs = Number(constructorSummary[4]);
    milestones.constructorElapsedMs = Number(constructorSummary[5]);
  }
  if (text.includes("[patch:runLibraryConstructors] stubbed libmaesdk.so init_array[")) milestones.preStubbedMalesdk++;
  if (text.includes("[guest-init] init_array ")) {
    milestones.initArrayEntries++;
    if (milestones.initArrayEntries % 100 === 0) {
      console.log(`[browser-verify] Constructor progress: ${milestones.initArrayEntries} init_array entries visited`);
    }
  }
  if (text.includes("[guest-init] tolerated init_array failure")) milestones.initArrayFailures++;
  if (text.includes("[guest-init] stubbed init_array after failure")) milestones.initArrayStubs++;
  if (text.includes("[guest-init] skipped init_array")) milestones.initArraySkips++;
  if (text.startsWith("[web] FIRST_FRAME_PRESENTED guest swap #")) milestones.firstFrame = true;
  if (text.startsWith("[web] Guest swap #")) {
    milestones.swapBuffers = true;
    if (text.endsWith("consecutive drawn frames=3")) milestones.consecutiveFrames = true;
  }
  if (text.includes("worker") || text.includes("0x70074b5a48") || text.includes("GameActivity worker")) milestones.worker = true;
  if (text.includes("Choreographer") || text.includes("0x70074d87f4")) milestones.choreographer = true;
  if (text.includes("Constructor pass finished")) milestones.constructors = true;
  if (text.includes("JNI_OnLoad done")) milestones.jni = true;
  if (text.includes("GameActivity initialized")) milestones.gameActivity = true;
  if (text.includes("GameActivity launched")) milestones.gameActivityLaunched = true;
  if (text.includes("ANDROID_MAIN_STARTED")) milestones.androidMainStarted = true;
  if (text.includes("BOOTSTRAP_JSON_OPENED")) milestones.bootstrapOpened = true;
  if (text.includes("BOOTSTRAP_JSON_READ")) milestones.bootstrapRead = true;
  if (text.includes("android_main returned")) milestones.androidMainReturned = true;

  const keep = /Constructor pass finished|JNI_OnLoad done|GameActivity init scheduler pump|GameActivity initialized|GameActivity launched|ANDROID_MAIN_STARTED|BOOTSTRAP_JSON_(OPENED|READ)|android_main returned|FIRST_FRAME_PRESENTED|Guest swap #|Choreographer|worker|stubbed libmaesdk|Fatal|TRAPMSG|responded with a 404/.test(text);
  // Per-second register samples and periodic heap heartbeats are available in
  // the page itself; forwarding every one through Playwright grows the verifier
  // heap during long native startup probes. Keep startup and failure milestones.
  if (keep || text.startsWith("[web] Running library constructors")
      || text.startsWith("[web] Runtime created") || text.startsWith("[web] Runtime heartbeat")
      || text.startsWith("[web] Initializing GameActivity") || text.startsWith("[web] Launching GameActivity")
      || text.startsWith("[web] GameActivity surface callbacks") || text.startsWith("Fatal")) {
    console.log(`[PAGE][${msg.type()}] ${text}`);
  }
});
page.on("pageerror", (err) => {
  console.error(`[PAGE][ERROR] ${err.message}`);
});

try {
  console.log(`[browser-verify] Navigating to http://localhost:${port}/ with init dispatch budget ${initDispatchBudget}`);
  const response = await page.goto(`http://localhost:${port}/?gles&capture&initDispatchBudget=${initDispatchBudget}`, { waitUntil: "domcontentloaded", timeout: 30000 });
  console.log(`[browser-verify] Main response status: ${response?.status()}`);

  const sabAvailable = await page.evaluate(() => typeof SharedArrayBuffer !== "undefined");
  console.log(`[browser-verify] SharedArrayBuffer available: ${sabAvailable}`);

  console.log(`[browser-verify] Waiting up to ${timeout / 1000}s for three guest-drawn frames${continueAfterBootstrap ? " (continuing after bootstrap)" : " or android_main + bootstrap.json"}`);
  let verified = false;
  let reachedBootstrap = false;
  try {
    const outcome = await page.waitForFunction((continueAfterBootstrap) => {
      if (document.querySelector("#state")?.textContent.startsWith("Fatal")) return "fatal";
      if (document.querySelector("#game")?.dataset.threeDrawnFrames === "true") return "drawn";
      const game = document.querySelector("#game");
      if (!continueAfterBootstrap && game?.dataset.androidMainStarted === "true"
          && game?.dataset.bootstrapJsonRead === "true") return "bootstrap";
      return false;
    }, continueAfterBootstrap, { timeout });
    const result = await outcome.jsonValue();
    verified = result === "drawn" || result === "bootstrap";
    reachedBootstrap = result === "bootstrap";
    if (result === "drawn") {
      const frames = await page.evaluate(() => globalThis.__guestFrames);
      if (frames?.length !== 3) throw new Error("Missing consecutive canvas captures");
      for (const [index, url] of frames.entries()) {
        await writeFile(`build/android/guest-frame-${index + 1}.png`, Buffer.from(url.split(",")[1], "base64"));
      }
      await page.locator("#game").screenshot({ path: "build/android/guest-frame.png" });
    }
  } catch (e) {
    if (e.name !== "TimeoutError") throw e;
    verified = false;
    console.error("[browser-verify]", e.message);
  }

  const ffp = milestones.firstFrame;
  const consecutive = milestones.consecutiveFrames;
  const worker = milestones.worker;
  const choreographer = milestones.choreographer;
  const swapBuffers = milestones.swapBuffers;
  const constructorsDone = milestones.constructors;
  const jniDone = milestones.jni;
  const gaInit = milestones.gameActivity;
  const gaLaunch = milestones.gameActivityLaunched;
  const androidMainReturned = milestones.androidMainReturned;

  console.log(`\n=== Results ===`);
  console.log(`DT_INIT_ARRAY entries visited: ${milestones.initArrayEntries}; handled failures: ${milestones.initArrayFailures}; stubbed after failure: ${milestones.initArrayStubs}; pre-stubbed libmaesdk: ${milestones.preStubbedMalesdk}; explicitly skipped: ${milestones.initArraySkips}`);
  console.log(`Constructor pass duration: ${milestones.constructorElapsedMs ?? "not observed"} ms`);
  console.log(`Library constructors done: ${constructorsDone}`);
  console.log(`JNI_OnLoad done: ${jniDone}`);
  console.log(`GameActivity initialized: ${gaInit}`);
  console.log(`GameActivity launched: ${gaLaunch}`);
  console.log(`android_main started: ${milestones.androidMainStarted}`);
  console.log(`bootstrap.json opened: ${milestones.bootstrapOpened}`);
  console.log(`bootstrap.json read: ${milestones.bootstrapRead}`);
  console.log(`android_main returned: ${androidMainReturned}`);
  console.log(`Worker thread activity: ${worker}`);
  console.log(`Choreographer callback: ${choreographer}`);
  console.log(`eglSwapBuffers: ${swapBuffers}`);
  console.log(`FIRST_FRAME_PRESENTED: ${ffp}`);
  console.log(`Three consecutive drawn frames: ${consecutive}`);
  if (!reachedBootstrap && (!verified || !ffp || !consecutive)) process.exitCode = 1;
} finally {
  clearInterval(verifierGc);
  clearInterval(verifierMemory);
  await browser.close();
  console.log("[browser-verify] Done");
}
