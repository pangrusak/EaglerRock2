import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
// search for adrp/add references to 0x1f25c75
// adrp imm is page-aligned; target page = 0x1f25000, add imm = 0xc75
const target=0x1f25c75n; const page=target & ~0xfffn; const lo=Number(target & 0xfffn);
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u32=(o)=>dv.getUint32(o,true);
function decodeAdrp(insn, pc){
  if((insn & 0x9f000000) !== 0x90000000) return null;
  const rd = insn & 31;
  let immlo = (insn>>>29)&3;
  let immhi = (insn>>>5)&0x7ffff;
  let imm = (immhi<<2)|immlo;
  if(imm & (1<<20)) imm -= (1<<21);
  const pcPage = BigInt(pc) & ~0xfffn;
  return {rd, target: pcPage + (BigInt(imm)<<12n)};
}
function decodeAddImm(insn){
  if((insn & 0xff800000) !== 0x91000000) return null;
  const rn=(insn>>>5)&31; const rd=insn&31; let imm=(insn>>>10)&0xfff; const shift=(insn>>>22)&3; if(shift===1) imm<<=12; return {rn,rd,imm};
}
const hits=[];
for(let off=0; off+8<=b.length; off+=4){
  const insn=u32(off);
  const a=decodeAdrp(insn, off);
  if(!a || a.target!==page) continue;
  // look ahead for add rd, rd, lo
  for(let j=1;j<8;j++){
    const off2=off+j*4; if(off2+4>b.length) break;
    const insn2=u32(off2);
    const add=decodeAddImm(insn2);
    if(add && add.rn===a.rd && add.imm===lo){ hits.push({adrpOff:off, addOff:off2, reg:a.rd}); break; }
  }
}
console.log("hits", hits.length);
for(const h of hits.slice(0,10)) console.log("adrp@0x"+h.adrpOff.toString(16)+" add@0x"+h.addOff.toString(16)+" reg=x"+h.reg);
