import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const port = Number(process.env.PORT ?? 8080);
const androidWork = path.resolve(process.env.EAGLERROCK_ANDROID_WORK ?? "build/android");
const payloadRoot = path.join(androidWork, "payload");
const live = process.argv.includes("--translated")
  ? await (await import("./translated-payload.mjs")).openTranslatedPayload(
      androidWork, process.env.EAGLERROCK_ANDROID_TRANSLATED ?? null)
  : null;
const types = new Map([
  [".html", "text/html; charset=utf-8"], [".mjs", "text/javascript; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"], [".css", "text/css; charset=utf-8"],
  [".webmanifest", "application/manifest+json"], [".pak", "application/octet-stream"],
  [".wasm", "application/wasm"], [".json", "application/json"]
]);

createServer(async (request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    let filename;
    if (pathname === "/") filename = path.join(root, "web", "index.html");
    else if (pathname.startsWith("/src/")) filename = path.join(root, pathname.slice(1));
    else if (pathname.startsWith("/payload/")) {
      let relativePath = pathname.slice("/payload/".length);
      // WASM batches are under code/wasm/ in the payload
      if (relativePath.startsWith("wasm/")) {
        relativePath = "code/" + relativePath;
      }
      filename = path.join(payloadRoot, relativePath);
    }
    else filename = path.join(root, "web", pathname.slice(1));
    filename = path.resolve(filename);
    const allowed = [path.join(root, "web") + path.sep, path.join(root, "src") + path.sep, payloadRoot + path.sep];
    if (!allowed.some(prefix => filename.startsWith(prefix))) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    const key = live && pathname.startsWith("/payload/") ? pathname.slice("/payload/".length) : null;
    const local = key && live.localFile(key);
    if (local) filename = local;
    const bytes = key && !local ? await live(key) : null;
    const metadata = bytes ? { size: bytes.length, isFile: () => true } : await stat(filename);
    if (!metadata.isFile()) throw Object.assign(new Error("Not found"), { code: "ENOENT" });
    response.writeHead(200, {
      "Content-Type": types.get(path.extname(filename).toLowerCase()) ?? "application/octet-stream",
      "Content-Length": metadata.size,
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": filename.endsWith(".pak") ? "public, max-age=31536000, immutable" : "no-cache",
      ...(filename.endsWith(path.join("web", "service-worker.js"))
        ? { "Service-Worker-Allowed": "/" } : {})
    });
    if (request.method === "HEAD") response.end();
    else if (bytes) response.end(bytes);
    else createReadStream(filename).pipe(response);
  } catch (error) {
    if (error.code !== "ENOENT") console.error(error);
    response.writeHead(error.code === "ENOENT" ? 404 : 400).end("Not found");
  }
}).listen(port, live ? "127.0.0.1" : "0.0.0.0", () => {
  process.stdout.write("EaglerRock 2 web launcher: http://localhost:" + port + "\n");
});
if (live) {
  let ticks = 0;
  const timer = setInterval(() => {
    if (++ticks % 2 === 0) {
      if (globalThis.gc) globalThis.gc();
      const memory = process.memoryUsage();
      process.stdout.write("[memory] " + JSON.stringify({
        rss: memory.rss,
        heap: memory.heapUsed,
        external: memory.external,
        arrayBuffers: memory.arrayBuffers,
        payload: live.cacheStats()
      }) + "\n");
    }
  }, 30000);
  timer.unref();
}
