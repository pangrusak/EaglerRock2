import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u32=(o)=>dv.getUint32(o,true);
function decodeAddImm(insn){ if((insn & 0xff800000) !== 0x91000000) return null; const rn=(insn>>>5)&31; const rd=insn&31; let imm=(insn>>>10)&0xfff; const shift=(insn>>>22)&3; if(shift===1) imm<<=12; return {rn,rd,imm,shift}; }
const hits=[];
for(let off=0; off+4<=b.length; off+=4){ const a=decodeAddImm(u32(off)); if(a && a.imm===0xc75){ hits.push({off,rn:a.rn,rd:a.rd}); } }
console.log(hits.length);
for(const h of hits.slice(0,20)){
  // show prev insn
  const prev = h.off>=4 ? u32(h.off-4).toString(16).padStart(8,'0') : '';
  const cur = u32(h.off).toString(16).padStart(8,'0');
  // decode prev as adrp?
  const p=u32(h.off-4);
  let adrp=null;
  if((p&0x9f000000)===0x90000000){ const rd=p&31; let immlo=(p>>>29)&3; let immhi=(p>>>5)&0x7ffff; let imm=(immhi<<2)|immlo; if(imm&(1<<20)) imm-=(1<<21); const pcPage=BigInt(h.off-4)&~0xfffn; adrp={rd,target:pcPage+(BigInt(imm)<<12n)}; }
  console.log("0x"+h.off.toString(16),"rn=x"+h.rn,"rd=x"+h.rd,"prev="+prev, adrp?("adrp x"+adrp.rd+" -> 0x"+adrp.target.toString(16)):"");
}
