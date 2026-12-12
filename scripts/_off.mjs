import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u64=(o)=>dv.getBigUint64(o,true); const u32=(o)=>dv.getUint32(o,true); const u16=(o)=>dv.getUint16(o,true);
const e_phoff=Number(u64(0x20)); const e_phentsize=u16(0x36); const e_phnum=u16(0x38);
function vaToOff(va){ for(let i=0;i<e_phnum;i++){ const o=e_phoff+i*e_phentsize; const type=u32(o); if(type!==1) continue; const offset=Number(u64(o+8)); const vaddr=Number(u64(o+16)); const filesz=Number(u64(o+32)); if(va>=vaddr && va < vaddr+filesz) return offset + (va-vaddr); } return null; }
function readC(off){ let s=""; for(let i=0;i<400;i++){ const c=b[off+i]; if(!c) break; s+=String.fromCharCode(c);} return s; }
for(const va of [0x15661df0,0x156609c8,0x15660f7c,0x15660f08,0x133ec494,0x7ba063c,0x7ba5e48]){
  const off=vaToOff(va); console.log("va 0x"+va.toString(16)+" off="+(off===null?"null":"0x"+off.toString(16)));
}
