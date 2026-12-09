import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const html = await readFile(new URL("../harness/eaglerrock/index.html", import.meta.url), "utf8");
const worker = await readFile(new URL("../harness/eaglerrock/sw.js", import.meta.url), "utf8");
const moduleLoader = await readFile(new URL("../harness/eaglerrock/package-module-loader.js", import.meta.url));
const server = await readFile(new URL("../harness/eaglerrock/server.py", import.meta.url), "utf8");

test("launcher defaults to generated EaglerRock package metadata and index", () => {
  assert.match(html, /const artifactMode = q\.get\("artifact"\) !== "0"/);
  assert.match(html, /artifacts\/eaglerrock-index\.json/);
  assert.match(html, /artifacts\/eaglerrock-package\.json/);
  assert.match(html, /artifacts\/eaglerrock\.pak/);
  assert.match(html, /q\.get\("program"\) \|\| "eaglerrock_boot"/);
  assert.match(html, /caches\.open\("eaglerrock-package"\)/);
  assert.doesNotMatch(html, /caches\.open\("cronus-package"\)/);
});

test("service worker caches and serves EaglerRock PAK byte ranges", () => {
  assert.match(worker, /const PACKAGE_CACHE = "eaglerrock-package"/);
  assert.ok(worker.includes("eaglerrock(?:-extra)?\\.pak"));
  assert.match(worker, /key === "cronus-package"/);
});

test("offline shell SHA-256 exactly matches the launcher bytes", async () => {
  const htmlBytes = await readFile(new URL("../harness/eaglerock/index.html", import.meta.url));
  const html = htmlBytes.toString("utf8");
  const worker = await readFile(new URL("../harness/eaglerock/sw.js", import.meta.url), "utf8");
  assert.equal(worker.match(/const INDEX_SHA256 = "([a-f0-9]+)";/)[1],
    createHash("sha256").update(htmlBytes).digest("hex"));
  assert.match(worker, /path: "\.\/package-module-loader\.js"/);
  assert.equal(Number(worker.match(/path: "\.\/package-module-loader\.js"[^}]*size: (\d+)/s)[1]), moduleLoader.byteLength);
  assert.equal(worker.match(/path: "\.\/package-module-loader\.js"[^}]*sha256: "([a-f0-9]+)"/s)[1],
    createHash("sha256").update(moduleLoader).digest("hex"));
});

test("local harness server exposes only the generated package directory", () => {
  assert.match(server, /ARTIFACT_ROOT = REPO_ROOT \/ "build" \/ "android" \/ "package"/);
  assert.match(server, /candidate\.relative_to\(ARTIFACT_ROOT\.resolve\(\)\)/);
  assert.match(server, /Content-Range/);
  assert.match(server, /Cross-Origin-Embedder-Policy/);
});
