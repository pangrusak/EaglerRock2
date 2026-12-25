import { chromium } from "playwright";

const port = Number(process.env.PORT ?? 8080);
const timeout = Number(process.env.VERIFY_TIMEOUT_MS ?? 1200000);
if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new RangeError("Invalid VERIFY_TIMEOUT_MS");

const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage();

const logs = [];
page.on("console", (msg) => {
  const text = msg.text();
  logs.push({ type: msg.type(), text });
  if (text.startsWith("[guest]") || text.startsWith("[web]") || text.startsWith("[warning]") || text.startsWith("[error]")) {
    console.log(`[PAGE][${msg.type()}] ${text}`);
  }
});
page.on("pageerror", (err) => {
  logs.push({ type: "pageerror", text: err.message });
  console.error(`[PAGE][ERROR] ${err.message}`);
});

try {
  console.log(`[browser-verify] Navigating to http://localhost:${port}/`);
  const response = await page.goto(`http://localhost:${port}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
  console.log(`[browser-verify] Main response status: ${response?.status()}`);

  const sabAvailable = await page.evaluate(() => typeof SharedArrayBuffer !== "undefined");
  console.log(`[browser-verify] SharedArrayBuffer available: ${sabAvailable}`);

  console.log(`[browser-verify] Waiting up to ${timeout / 1000}s for three guest-drawn frames`);
  let verified = false;
  try {
    const outcome = await page.waitForFunction(() => {
      if (document.querySelector("#state")?.textContent.startsWith("Fatal")) return "fatal";
      if (document.querySelector("#game")?.dataset.threeDrawnFrames === "true") return "drawn";
      return false;
    }, null, { timeout });
    verified = await outcome.jsonValue() === "drawn";
    if (verified) await page.locator("#game").screenshot({ path: "build/android/guest-frame.png" });
  } catch (e) {
    if (e.name !== "TimeoutError") throw e;
    verified = false;
    console.error("[browser-verify]", e.message);
  }

  console.log(`\n=== Full Boot Log (${logs.length} entries) ===`);
  for (const entry of logs) {
    console.log(`[${entry.type}] ${entry.text}`);
  }

  const ffp = logs.some(l => l.text.startsWith("[web] FIRST_FRAME_PRESENTED guest swap #"));
  const consecutive = logs.some(l => l.text.startsWith("[web] Guest swap #")
    && l.text.endsWith("consecutive drawn frames=3"));
  const worker = logs.some(l => l.text.includes("worker") || l.text.includes("0x70074b5a48") || l.text.includes("GameActivity worker"));
  const choreographer = logs.some(l => l.text.includes("Choreographer") || l.text.includes("0x70074d87f4"));
  const swapBuffers = logs.some(l => l.text.startsWith("[web] Guest swap #"));
  const constructorsDone = logs.some(l => l.text.includes("Constructor pass finished"));
  const jniDone = logs.some(l => l.text.includes("JNI_OnLoad done"));
  const gaInit = logs.some(l => l.text.includes("GameActivity initialized"));
  const gaLaunch = logs.some(l => l.text.includes("GameActivity launched"));
  const androidMainReturned = logs.some(l => l.text.includes("android_main returned"));

  console.log(`\n=== Results ===`);
  console.log(`Library constructors done: ${constructorsDone}`);
  console.log(`JNI_OnLoad done: ${jniDone}`);
  console.log(`GameActivity initialized: ${gaInit}`);
  console.log(`GameActivity launched: ${gaLaunch}`);
  console.log(`android_main returned: ${androidMainReturned}`);
  console.log(`Worker thread activity: ${worker}`);
  console.log(`Choreographer callback: ${choreographer}`);
  console.log(`eglSwapBuffers: ${swapBuffers}`);
  console.log(`FIRST_FRAME_PRESENTED: ${ffp}`);
  console.log(`Three consecutive drawn frames: ${consecutive}`);
  if (!verified || !ffp || !consecutive) process.exitCode = 1;
} finally {
  await browser.close();
  console.log("[browser-verify] Done");
}
