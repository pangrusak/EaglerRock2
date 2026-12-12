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
const addrs = [0x7015661df0n,0x70156609c8n,0x7015660f7cn,0x7015660f08n,0x70133ec494n,0x7007ba063cn,0x7007ba5e48n];
for (const [name,m] of libs) {
  const map=m.mapping;
  if(!map) continue;
  const start=BigInt(map.guestStart??0);
  const end=BigInt(map.guestEnd??0);
  const bias=BigInt(map.loadBias??0);
  for(const a of addrs){
    if(a>=start && a<end) console.log('0x'+a.toString(16), '->', name, 'bias=0x'+bias.toString(16), 'off=0x'+(a-bias).toString(16));
  }
}
