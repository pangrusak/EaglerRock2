import { chromium } from "playwright";

const port = 8080;

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu"] });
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

  // Wait up to 10 minutes for boot - constructors can be very slow
  console.log("[browser-verify] Waiting for boot (timeout: 600s)...");
  try {
    await page.waitForFunction(() => {
      const el = document.querySelector("#state");
      return el && el.textContent && (
        el.textContent.includes("FIRST_FRAME_PRESENTED") ||
        el.textContent.includes("SUCCESS") ||
        el.textContent.includes("Fatal") ||
        el.textContent.includes("not reached") ||
        el.textContent.includes("Library constructors done") ||
        el.textContent.includes("JNI_OnLoad done") ||
        el.textContent.includes("GameActivity initialized") ||
        el.textContent.includes("GameActivity launched") ||
        el.textContent.includes("android_main returned")
      );
    }, { timeout: 600000 });
    console.log("[browser-verify] Boot milestone reached");
  } catch (e) {
    console.log("[browser-verify] Timeout waiting for boot completion");
  }

  await new Promise((r) => setTimeout(r, 5000));

  console.log(`\n=== Full Boot Log (${logs.length} entries) ===`);
  for (const entry of logs) {
    console.log(`[${entry.type}] ${entry.text}`);
  }

  const ffp = logs.some(l => l.text.includes("FIRST_FRAME_PRESENTED"));
  const worker = logs.some(l => l.text.includes("worker") || l.text.includes("0x70074b5a48") || l.text.includes("GameActivity worker"));
  const choreographer = logs.some(l => l.text.includes("Choreographer") || l.text.includes("0x70074d87f4"));
  const swapBuffers = logs.some(l => l.text.includes("eglSwapBuffers"));
  const constructorsDone = logs.some(l => l.text.includes("Library constructors done"));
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
} finally {
  await browser.close();
  console.log("[browser-verify] Done");
}
