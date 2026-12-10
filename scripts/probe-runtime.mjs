import path from "node:path";
import { readFile, readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const mod = await import(pathToFileURL(path.join(root, "src/runtime/package-runtime.mjs")).href);
const { createPackagedGuestRuntime } = mod;
const payloadRoot = path.join(root, "build/android/payload");
const readPkg = async (p) => {
  const direct = path.join(payloadRoot, p);
  try { return new Uint8Array(await readFile(direct)); }
  catch (e) { if (e?.code === 'ENOENT' && !p.startsWith('code/')) return new Uint8Array(await readFile(path.join(payloadRoot, 'code', p))); throw e; }
};
const listFiles = async (prefix) => {
  const out = [];
  async function walk(dir, rel) {
    let ents;
    try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const child = path.join(dir, e.name);
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) await walk(child, r);
      else out.push(r.replace(/\\/g, "/"));
    }
  }
  await walk(payloadRoot, "");
  return out.filter(p => p.startsWith(prefix));
};

const logs = [];
const runtime = await createPackagedGuestRuntime({
  readFile: readPkg,
  listFiles,
  logFileOutput: (...args) => { logs.push(args.join(" ")); console.log("[guest]", ...args); },
  maxGuestDispatches: 200000,
});
console.log("constructed");
console.log("stats", runtime.stats());
try {
  const r = await runtime.initialize();
  console.log("initialized", r);
  console.log("stats after init", runtime.stats());
} catch (e) {
  console.error("INIT ERROR", e?.stack || e);
  console.log("stats after error", runtime.stats());
  // show last logs
  console.log("--- last logs ---");
  for (const l of logs.slice(-40)) console.log(l);
}
try { runtime.close(); } catch {}
