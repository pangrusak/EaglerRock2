import { createHash } from "node:crypto";
import { readdir, readFile, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodePak } from "../src/artifact/pak-format.mjs";

const MAX_ARTIFACT_BYTES = 0x7fffffff;
const MIME_TYPES = new Map([
  [".wasm", "application/wasm"], [".json", "application/json"],
  [".js", "text/javascript"], [".mjs", "text/javascript"],
  [".html", "text/html"], [".css", "text/css"],
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".webp", "image/webp"], [".svg", "image/svg+xml"],
  [".ogg", "audio/ogg"], [".mp3", "audio/mpeg"], [".bin", "application/octet-stream"]
]);

async function collectFiles(root, current = root, result = []) {
  const items = await readdir(current, { withFileTypes: true });
  items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const item of items) {
    const absolute = path.join(current, item.name);
    const metadata = await lstat(absolute);
    if (metadata.isSymbolicLink()) throw new TypeError("Refusing symlink in artifact input: " + absolute);
    if (metadata.isDirectory()) {
      await collectFiles(root, absolute, result);
    } else if (metadata.isFile()) {
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (!relative || relative.split("/").some(part => part === "." || part === "..")) {
        throw new TypeError("Invalid artifact input path: " + relative);
      }
      result.push({ path: relative, absolute, size: metadata.size });
    } else {
      throw new TypeError("Unsupported filesystem entry in artifact input: " + absolute);
    }
  }
  return result;
}

export async function buildPakFromDirectory(inputDirectory, outputFile) {
  const root = path.resolve(inputDirectory);
  const destination = path.resolve(outputFile);
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new TypeError("Artifact input must be a real directory");
  }
  const files = await collectFiles(root);
  if (files.length === 0) throw new TypeError("Artifact input directory is empty");
  const totalBytes = files.reduce((sum, item) => sum + item.size, 0);
  if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_ARTIFACT_BYTES) {
    throw new RangeError("Artifact payload exceeds the 2-GiB format limit");
  }
  const entries = [];
  for (const file of files) {
    const bytes = await readFile(file.absolute);
    if (bytes.byteLength !== file.size) throw new Error("Input changed while packaging: " + file.path);
    entries.push({
      path: file.path,
      contentType: MIME_TYPES.get(path.extname(file.path).toLowerCase()) ?? "application/octet-stream",
      bytes: new Uint8Array(bytes)
    });
  }
  const pak = await encodePak(entries);
  await mkdir(path.dirname(destination), { recursive: true });
  const temporary = destination + ".tmp-" + process.pid;
  try {
    await writeFile(temporary, pak, { flag: "wx" });
    await rename(temporary, destination);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return {
    output: destination,
    files: files.length,
    payloadBytes: totalBytes,
    pakBytes: pak.byteLength,
    sha256: createHash("sha256").update(pak).digest("hex")
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , input, output] = process.argv;
  if (!input || !output) {
    process.stderr.write("Usage: node scripts/build-pak.mjs <input-directory> <output.pak>\n");
    process.exitCode = 2;
  } else {
    try {
      const result = await buildPakFromDirectory(input, output);
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    } catch (error) {
      process.stderr.write("Artifact build failed: " + (error?.stack ?? error) + "\n");
      process.exitCode = 1;
    }
  }
}
