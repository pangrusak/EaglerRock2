import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const scope = runtime.runtime?.linkerScope;
const mods = scope?.modules || [];
for(const m of mods){
  const base = BigInt(m.loadBias ?? m.base ?? 0);
  const size = BigInt(m.size ?? m.imageSize ?? 0);
  console.log((m.name||m.path||"?"), "base=0x"+base.toString(16), "size=0x"+size.toString(16), "end=0x"+(base+size).toString(16));
}
console.log('---');
console.log('runtime keys', Object.keys(runtime));
console.log('runtime.runtime keys', Object.keys(runtime.runtime||{}).slice(0,30));
