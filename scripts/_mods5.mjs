import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const libs = runtime.librarySet?.libraries || {};
for (const [name, m] of Object.entries(libs)) {
  const base = BigInt(m.loadBias ?? m.base ?? 0);
  const segs = m.segments || m.programHeaders || m.mapping?.segments || [];
  let min=BigInt.asUintN(64,-1n), max=0n;
  for(const s of segs){ const v=BigInt(s.vaddr??s.virtualAddress??0); const ms=BigInt(s.memsz??s.memSize??s.size??0); if(ms===0n) continue; if(v<min) min=v; if(v+ms>max) max=v+ms; }
  console.log(name,"bias=0x"+base.toString(16),"range=0x"+min.toString(16)+"-0x"+max.toString(16),"endBias=0x"+(base+max).toString(16));
}
const a = 0x7015661df0n;
for (const [name, m] of Object.entries(libs)) {
  const base = BigInt(m.loadBias ?? m.base ?? 0);
  const segs = m.segments || m.programHeaders || m.mapping?.segments || [];
  let max=0n; for(const s of segs){ const v=BigInt(s.vaddr??s.virtualAddress??0); const ms=BigInt(s.memsz??s.memSize??s.size??0); if(v+ms>max) max=v+ms; }
  if(max===0n) max=0x30000000n;
  if(a>=base && a<base+max) console.log("MATCH",name,"+0x"+(a-base).toString(16));
}
