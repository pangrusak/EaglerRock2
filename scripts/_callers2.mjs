import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u32=(o)=>dv.getUint32(o,true);
const targets=[0x7ba5e24];
for(const target of targets){
  const hits=[];
  for(let off=0; off+4<=b.length; off+=4){
    const insn=u32(off);
    if((insn & 0xfc000000) === 0x94000000){
      let imm = insn & 0x03ffffff;
      if(imm & 0x02000000) imm -= 0x04000000;
      const dest = off + imm*4;
      if(dest === target) hits.push(off);
    }
    if((insn & 0xfc000000) === 0x14000000){
      let imm = insn & 0x03ffffff;
      if(imm & 0x02000000) imm -= 0x04000000;
      const dest = off + imm*4;
      if(dest === target) hits.push(off);
    }
  }
  console.log('0x'+target.toString(16), hits.map(h=>'0x'+h.toString(16)));
}
