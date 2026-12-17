import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 10000000, surfaceWidth:960, surfaceHeight:540 });
const gm = runtime.guestMemory;

console.log("runtimeBytes=0x" + gm.runtimeBytes.toString(16) + " usedBytes=0x" + gm.usedBytes.toString(16));
console.log("linearBase=0x" + gm.linearBaseGuestAddress.toString(16));
console.log("capacityBytes=" + gm.capacityBytes);
console.log("Number of mappings: " + gm.mappings.length);

// Find mappings near surface handle area
const surfaceHandle = 0x7022143840n; // from previous run
for (const m of gm.mappings) {
  if (m.guestStart >= 0x7022000000n && m.guestStart < 0x7022200000n) {
    console.log("Mapping: 0x" + m.guestStart.toString(16) + " - 0x" + m.guestEnd.toString(16) + " name=" + m.name + " perms=" + m.permissions);
  }
}

// Check surface+0x140
try {
  const val = gm.readGuest(surfaceHandle + 0x140n, 8);
  console.log("surface+0x140 is readable: 0x" + new DataView(val.buffer).getBigUint64(0,true).toString(16));
} catch(e) {
  console.log("surface+0x140 NOT readable: " + e.message);
}

// Check surface+8
try {
  const val = gm.readGuest(surfaceHandle + 8n, 8);
  console.log("surface+8 is readable: 0x" + new DataView(val.buffer).getBigUint64(0,true).toString(16));
} catch(e) {
  console.log("surface+8 NOT readable: " + e.message);
}
