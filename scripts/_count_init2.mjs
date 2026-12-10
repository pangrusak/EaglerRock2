import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const mod = await import(pathToFileURL(path.join(root, "src/runtime/package-runtime.mjs")).href);
const { createPackagedGuestRuntime } = mod;
const payloadRoot = path.join(root, "build/android/payload");
const readPkg = async (p) => { const direct = path.join(payloadRoot, p); try { return new Uint8Array(await readFile(direct)); } catch (e) { if (e?.code === 'ENOENT' && !p.startsWith('code/')) return new Uint8Array(await readFile(path.join(payloadRoot, 'code', p))); throw e; } };
const runtime = await createPackagedGuestRuntime({ readFile: readPkg, listFiles: async()=>[], logFileOutput: ()=>{}, maxGuestDispatches: 50000 });
const skip = [0x7009226cecn,0x7008ccf68cn,0x7008d3e678n,0x701368641cn];
const r = await runtime.initialize({ skipInitAddresses: skip, maxDispatchesPerInit: 20000 });
const errs=r.errors||[];
const skipped=errs.filter(e=>e.skipped);
const fatal=errs.filter(e=>!e.skipped);
console.log('initialized=', r.ok);
console.log('total recorded errors=', errs.length, 'skipped=', skipped.length, 'nonSkipped=', fatal.length);
const byKind={}; for(const e of fatal){ const k=(e.library||'?')+':'+e.kind; byKind[k]=(byKind[k]||0)+1; }
console.log('by kind:', byKind);
const byMsg={};
for(const e of fatal){ const m=(e.message||'').split('\n')[0].slice(0,90); byMsg[m]=(byMsg[m]||0)+1; }
console.log('top msgs:');
for(const [k,v] of Object.entries(byMsg).sort((a,b)=>b[1]-a[1]).slice(0,10)) console.log(v, k);
try{runtime.close();}catch{}
