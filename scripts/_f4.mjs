import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const target=0x1f25c75n; const page=target & ~0xfffn; const lo=Number(target & 0xfffn);
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u32=(o)=>dv.getUint32(o,true);
function decodeAdrp(insn, pc){ if((insn & 0x9f000000) !== 0x90000000) return null; const rd=insn&31; let immlo=(insn>>>29)&3; let immhi=(insn>>>5)&0x7ffff; let imm=(immhi<<2)|immlo; if(imm&(1<<20)) imm-=(1<<21); const pcPage=BigInt(pc)&~0xfffn; return {rd,target:pcPage+(BigInt(imm)<<12n)}; }
const hits=[];
for(let off=0; off+4<=b.length; off+=4){ const a=decodeAdrp(u32(off), off); if(a && a.target===page) hits.push({off,rd:a.rd}); }
console.log("adrp-page hits", hits.length);
for(const h of hits.slice(0,20)){
  // show next 6 insns
  const words=[]; for(let j=0;j<6;j++){ words.push(u32(h.off+j*4).toString(16).padStart(8,'0')); }
  console.log("0x"+h.off.toString(16), "x"+h.rd, words.join(" "));
}
