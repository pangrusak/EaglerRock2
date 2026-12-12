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
  console.log(name, "bias=0x"+base.toString(16), "keys="+Object.keys(m).slice(0,12).join(","));
}
console.log('---');
const a = 0x7015661df0n;
for (const [name, m] of Object.entries(libs)) {
  const base = BigInt(m.loadBias ?? m.base ?? 0);
  // try to get range from segments/mapping
  let end = base + 0x20000000n;
  if (m.size) end = base + BigInt(m.size);
  if (m.mapping?.end) end = BigInt(m.mapping.end);
  if (m.segments) {
    let max=0n; for(const s of m.segments){ const se=BigInt(s.vaddr??0)+BigInt(s.memsz??0); if(se>max) max=se; } if(max) end=base+max;
  }
  if (a>=base && a<end) console.log("MATCH", name, "+0x"+(a-base).toString(16), "end=0x"+end.toString(16));
}
