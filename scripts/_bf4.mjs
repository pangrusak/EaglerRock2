import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u32=(o)=>dv.getUint32(o,true);
const target=0x1f828can;
const page=target & ~0xfffn;
const lo=Number(target & 0xfffn);
function decodeAdrp(insn, pc){ if((insn & 0x9f000000) !== 0x90000000) return null; const rd=insn&31; let immlo=(insn>>>29)&3; let immhi=(insn>>>5)&0x7ffff; let imm=(immhi<<2)|immlo; if(imm&(1<<20)) imm-=(1<<21); const pcPage=BigInt(pc)&~0xfffn; return {rd,target:pcPage+(BigInt(imm)<<12n)}; }
function decodeAddImm(insn){ if((insn & 0xff800000) !== 0x91000000) return null; const rn=(insn>>>5)&31; const rd=insn&31; let imm=(insn>>>10)&0xfff; const shift=(insn>>>22)&3; if(shift===1) imm<<=12; return {rn,rd,imm}; }
let found=0;
for(let off=0; off+4<=b.length; off+=4){
  const a=decodeAdrp(u32(off), off);
  if(!a || a.target!==page) continue;
  for(let j=1;j<20;j++){
    const off2=off+j*4; if(off2+4>b.length) break;
    const add=decodeAddImm(u32(off2));
    if(add && add.rn===a.rd && add.imm===lo){
      console.log("hit adrp@0x"+off.toString(16)+" add@0x"+off2.toString(16));
      found++;
    }
  }
}
console.log("found",found);
