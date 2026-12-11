import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u32=(o)=>dv.getUint32(o,true);
function decodeAdrp(insn, pc){ if((insn & 0x9f000000) !== 0x90000000) return null; const rd=insn&31; let immlo=(insn>>>29)&3; let immhi=(insn>>>5)&0x7ffff; let imm=(immhi<<2)|immlo; if(imm&(1<<20)) imm-=(1<<21); const pcPage=BigInt(pc)&~0xfffn; return {rd,target:pcPage+(BigInt(imm)<<12n)}; }
function decodeAddImm(insn){ if((insn & 0xff800000) !== 0x91000000) return null; const rn=(insn>>>5)&31; const rd=insn&31; let imm=(insn>>>10)&0xfff; const shift=(insn>>>22)&3; if(shift===1) imm<<=12; return {rn,rd,imm}; }
const page=0x1f25000n;
let count=0;
for(let off=0; off+8<=b.length; off+=4){
  const a=decodeAdrp(u32(off), off);
  if(!a || a.target!==page) continue;
  // collect adds in next 12 insns
  const adds=[];
  for(let j=1;j<12;j++){
    const off2=off+j*4; if(off2+4>b.length) break;
    const add=decodeAddImm(u32(off2));
    if(add && add.rn===a.rd) adds.push(add.imm);
  }
  if(adds.some(v=>v>=0xc00 && v<=0xd00)) console.log("candidate adrp@0x"+off.toString(16)+" adds="+adds.map(x=>"0x"+x.toString(16)).join(","));
  count++;
}
console.log("total adrp to page",count);
