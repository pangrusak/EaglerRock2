import { chromium } from "playwright";

const port = 8080;

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage();

// Capture response headers for the main document
page.on("response", (response) => {
  if (response.url().endsWith("/") || response.url().includes("/index.html")) {
    const headers = response.headers();
    console.log(`[RESPONSE] ${response.url()} status=${response.status()}`);
    console.log(`[RESPONSE] COOP=${headers["cross-origin-opener-policy"]}`);
    console.log(`[RESPONSE] COEP=${headers["cross-origin-embedder-policy"]}`);
    console.log(`[RESPONSE] CORP=${headers["cross-origin-resource-policy"]}`);
  }
});

const logs = [];
page.on("console", (msg) => {
  const text = msg.text();
  logs.push({ type: msg.type(), text });
  console.log(`[PAGE][${msg.type()}] ${text}`);
});
page.on("pageerror", (err) => {
  logs.push({ type: "pageerror", text: err.message });
  console.error(`[PAGE][ERROR] ${err.message}`);
});

try {
  console.log(`[browser-verify] Navigating to http://localhost:${port}/`);
  const response = await page.goto(`http://localhost:${port}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
  console.log(`[browser-verify] Main response status: ${response?.status()}`);
  console.log(`[browser-verify] Main response headers:`, JSON.stringify(response?.headers(), null, 2));

  // Check if SharedArrayBuffer is available
  const sabAvailable = await page.evaluate(() => typeof SharedArrayBuffer !== "undefined");
  console.log(`[browser-verify] SharedArrayBuffer available: ${sabAvailable}`);

  await browser.close();
} catch (e) {
  console.error(`[browser-verify] Error: ${e.message}`);
  await browser.close();
}
