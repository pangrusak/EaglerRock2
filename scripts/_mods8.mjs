import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const libs = runtime.librarySet?.libraries;
console.log('type', typeof libs, libs?.constructor?.name);
if (libs instanceof Map) {
  for (const [name,m] of libs) console.log(name, 'bias=0x'+BigInt(m.loadBias??0).toString(16), 'end=0x'+BigInt(m.loadEnd??0).toString(16));
} else {
  console.log('entries', Object.entries(libs||{}).slice(0,3));
  console.log('keys', Object.keys(libs||{}).slice(0,5));
}
console.log('lookupOrder', runtime.librarySet?.lookupOrder?.length);
for(const m of (runtime.librarySet?.lookupOrder||[]).slice(0,5)){
  console.log('  ', m.name||m.soname, 'bias=0x'+BigInt(m.loadBias??0).toString(16), Object.keys(m).slice(0,8));
}
