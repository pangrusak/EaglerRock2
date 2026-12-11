import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u64=(o)=>dv.getBigUint64(o,true); const u32=(o)=>dv.getUint32(o,true); const u16=(o)=>dv.getUint16(o,true);
const e_phoff=Number(u64(0x20)); const e_phentsize=u16(0x36); const e_phnum=u16(0x38);
for(let i=0;i<e_phnum;i++){
  const o=e_phoff+i*e_phentsize;
  const type=u32(o); if(type!==1) continue; // PT_LOAD
  const flags=u32(o+4); const offset=u64(o+8); const vaddr=u64(o+16); const filesz=u64(o+32); const memsz=u64(o+40);
  console.log("LOAD flags=0x"+flags.toString(16)+" off=0x"+offset.toString(16)+" va=0x"+vaddr.toString(16)+" filesz=0x"+filesz.toString(16));
}
const fileOff=0x1f25c75n;
