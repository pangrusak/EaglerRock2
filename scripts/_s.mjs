import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
function readC(off){ let s=""; for(let i=0;i<400;i++){ const c=b[off+i]; if(!c) break; s+=String.fromCharCode(c);} return s; }
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u64=(o)=>dv.getBigUint64(o,true); const u32=(o)=>dv.getUint32(o,true); const u16=(o)=>dv.getUint16(o,true);
const e_phoff=Number(u64(0x20)); const e_phentsize=u16(0x36); const e_phnum=u16(0x38);
function vaToOff(va){
  for(let i=0;i<e_phnum;i++){ const o=e_phoff+i*e_phentsize; const type=u32(o); if(type!==1) continue; const offset=Number(u64(o+8)); const vaddr=Number(u64(o+16)); const filesz=Number(u64(o+32));
    if(va>=vaddr && va < vaddr+filesz) return offset + (va-vaddr);
  }
  return null;
}
for(const va of [0x1f25c6b, 0x1f25c75, 0x1f828ca, 0x22cae29]){
  const off=vaToOff(va); console.log("va 0x"+va.toString(16)+" off="+(off===null?"null":"0x"+off.toString(16))+" => "+JSON.stringify(off===null?null:readC(off)));
}
