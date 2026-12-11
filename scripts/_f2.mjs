import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u64=(o)=>dv.getBigUint64(o,true); const u32=(o)=>dv.getUint32(o,true); const u16=(o)=>dv.getUint16(o,true);
const e_phoff=Number(u64(0x20)); const e_shoff=Number(u64(0x28)); const e_phentsize=u16(0x36); const e_phnum=u16(0x38); const e_shentsize=u16(0x3a); const e_shnum=u16(0x3c); const e_shstrndx=u16(0x3e);
function sh(i){ const o=e_shoff+i*e_shentsize; return {nameOff:u32(o), type:u32(o+4), flags:u64(o+8), addr:u64(o+16), offset:u64(o+24), size:u64(o+32), link:u32(o+40), info:u32(o+44), addralign:u64(o+48), entsize:u64(o+56)}; }
const shstr=sh(e_shstrndx); const strtab=b.subarray(Number(shstr.offset), Number(shstr.offset+shstr.size));
const name=(i)=>{ let end=i; while(end<strtab.length && strtab[end]) end++; return Buffer.from(strtab.subarray(i,end)).toString("utf8"); };
const sections=[]; for(let i=0;i<e_shnum;i++){ const s=sh(i); sections.push({...s, idx:i, name:name(s.nameOff)}); }
const target=0x1f25c75n;
for(const s of sections){ if(s.offset<=target && target < s.offset+s.size){ console.log("section",s.name,"addr=0x"+s.addr.toString(16),"off=0x"+s.offset.toString(16),"size=0x"+s.size.toString(16)); const va=s.addr + (target - s.offset); console.log("va=0x"+va.toString(16)); } }
