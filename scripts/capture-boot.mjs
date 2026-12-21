import { chromium } from "playwright-core";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const logs = [];
page.on("console", msg => {
  const text = `[${msg.type()}] ${msg.text()}`;
  logs.push(text);
  process.stdout.write(text + "\n");
});
page.on("pageerror", err => {
  logs.push("[PAGE-ERROR] " + err.message);
  process.stdout.write("[PAGE-ERROR] " + err.message + "\n");
});
page.on("requestfailed", req => {
  if (req.url().includes("/payload/") || req.url().includes("/src/")) {
    logs.push("[REQ-FAIL] " + req.url() + " -> " + (req.failure?.errorText ?? "unknown"));
    process.stdout.write("[REQ-FAIL] " + req.url() + " -> " + (req.failure?.errorText ?? "unknown") + "\n");
  }
});

await page.goto("http://localhost:8080/", { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(Number(process.env.CAPTURE_WAIT ?? 600000));
await browser.close();
process.stdout.write("\n=== TOTAL LOGS: " + logs.length + " ===\n");
