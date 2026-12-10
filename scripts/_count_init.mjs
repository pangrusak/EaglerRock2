import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const mod = await import(pathToFileURL(path.join(root, "src/runtime/package-runtime.mjs")).href);
const { createPackagedGuestRuntime } = mod;
const payloadRoot = path.join(root, "build/android/payload");
const readPkg = async (p) => { const direct = path.join(payloadRoot, p); try { return new Uint8Array(await readFile(direct)); } catch (e) { if (e?.code === 'ENOENT' && !p.startsWith('code/')) return new Uint8Array(await readFile(path.join(payloadRoot, 'code', p))); throw e; } };
const runtime = await createPackagedGuestRuntime({ readFile: readPkg, listFiles: async()=>[], logFileOutput: ()=>{}, maxGuestDispatches: 1000 });
const libs = [...runtime.librarySet.libraries.values()].filter(l=>!l.external);
let total=0;
for (const l of libs) {
  const n = l.initArray?.length ?? 0;
  total += n;
  console.log((l.name||l.soname).padEnd(28), 'init=', l.init? 'yes':'no', 'init_array=', n);
}
console.log('TOTAL init_array=', total, 'libs=', libs.length);
try{runtime.close();}catch{}
