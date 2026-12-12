import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const needle = Buffer.from('Failed to load JSON in bootstrap file %s');
const idx = b.indexOf(needle);
console.log('off=0x'+idx.toString(16));
// find va
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u64=(o)=>dv.getBigUint64(o,true); const u32=(o)=>dv.getUint32(o,true); const u16=(o)=>dv.getUint16(o,true);
const e_phoff=Number(u64(0x20)); const e_phentsize=u16(0x36); const e_phnum=u16(0x38);
for(let i=0;i<e_phnum;i++){ const o=e_phoff+i*e_phentsize; const type=u32(o); if(type!==1) continue; const offset=Number(u64(o+8)); const vaddr=Number(u64(o+16)); const filesz=Number(u64(o+32));
  if(idx>=offset && idx < offset+filesz){ console.log('va=0x'+(vaddr+(idx-offset)).toString(16)); }
}
