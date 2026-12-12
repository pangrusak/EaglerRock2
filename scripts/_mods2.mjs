import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
console.log('librarySet keys', Object.keys(runtime.librarySet||{}).slice(0,20));
const ls = runtime.librarySet;
if (ls?.modules) {
  for (const m of ls.modules) console.log('mod', m.name, 'bias=0x'+BigInt(m.loadBias??0).toString(16), 'size=0x'+BigInt(m.size??0).toString(16));
} else if (Array.isArray(ls)) {
  for (const m of ls) console.log('mod', m.name||m.path, 'bias=0x'+BigInt(m.loadBias??m.base??0).toString(16));
} else {
  console.log('ls type', typeof ls, ls?.constructor?.name);
  // try to inspect
  for (const [k,v] of Object.entries(ls||{})) {
    if (Array.isArray(v)) console.log('  ',k,'len',v.length, v[0] && typeof v[0]==='object' ? Object.keys(v[0]).slice(0,8):'');
    else console.log('  ',k, typeof v);
  }
}
console.log('runtimeManifest keys', Object.keys(runtime.runtimeManifest||{}).slice(0,20));
