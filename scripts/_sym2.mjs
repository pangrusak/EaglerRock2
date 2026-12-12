import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const base=0x7000000000n;
for (const [name, lib] of runtime.librarySet?.libraries || []) {
  const ex = lib.exports || lib.dynsym || lib.symbols;
  if (ex && typeof ex.get === 'function') {
    const v = ex.get('__emutls_get_address');
    if (v) console.log(name, v);
  } else if (ex && typeof ex === 'object') {
    if (ex.__emutls_get_address) console.log(name, ex.__emutls_get_address);
  }
}
// also check runtime export maps
console.log('runtime keys', Object.keys(runtime).filter(k=>k.toLowerCase().includes('symbol')||k.toLowerCase().includes('export')));
