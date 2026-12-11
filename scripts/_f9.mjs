import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u32=(o)=>dv.getUint32(o,true);
const target=0x1f25c75n;
function decodeAdrp(insn, pc){ if((insn & 0x9f000000) !== 0x90000000) return null; const rd=insn&31; let immlo=(insn>>>29)&3; let immhi=(insn>>>5)&0x7ffff; let imm=(immhi<<2)|immlo; if(imm&(1<<20)) imm-=(1<<21); const pcPage=BigInt(pc)&~0xfffn; return {rd,target:pcPage+(BigInt(imm)<<12n)}; }
function decodeAddImm(insn){ if((insn & 0xff800000) !== 0x91000000) return null; const rn=(insn>>>5)&31; const rd=insn&31; let imm=(insn>>>10)&0xfff; const shift=(insn>>>22)&3; if(shift===1) imm<<=12; return {rn,rd,imm}; }
const hits=[];
for(let off=0; off+4<=b.length; off+=4){
  const a=decodeAdrp(u32(off), off);
  if(!a) continue;
  const need = target - a.target;
  if(need < 0n || need > 0xfffn) continue;
  // look for add
  for(let j=1;j<16;j++){
    const off2=off+j*4; if(off2+4>b.length) break;
    const add=decodeAddImm(u32(off2));
    if(add && add.rn===a.rd && BigInt(add.imm)===need){ hits.push({adrpOff:off,addOff:off2,rd:a.rd,need:Number(need)}); break; }
  }
}
console.log("hits",hits.length);
for(const h of hits) console.log("adrp@0x"+h.adrpOff.toString(16)+" add@0x"+h.addOff.toString(16)+" need=0x"+h.need.toString(16));
