import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const u64=(o)=>dv.getBigUint64(o,true); const u32=(o)=>dv.getUint32(o,true); const u16=(o)=>dv.getUint16(o,true);
const e_shoff=Number(u64(0x28)); const e_shentsize=u16(0x3a); const e_shnum=u16(0x3c); const e_shstrndx=u16(0x3e);
function sh(i){ const o=e_shoff+i*e_shentsize; return {nameOff:u32(o), type:u32(o+4), flags:u64(o+8), addr:Number(u64(o+16)), offset:Number(u64(o+24)), size:Number(u64(o+32)), link:u32(o+40), entsize:Number(u64(o+56))}; }
const shstr=sh(e_shstrndx); const strtab=b.subarray(shstr.offset, shstr.offset+shstr.size);
const name=(i)=>{ let end=i; while(end<strtab.length && strtab[end]) end++; return Buffer.from(strtab.subarray(i,end)).toString("utf8"); };
const sections=[]; for(let i=0;i<e_shnum;i++){ const s=sh(i); sections.push({...s, idx:i, name:name(s.nameOff)}); }
const dynsym = sections.find(s=>s.name===".dynsym");
const dynstr = sections.find(s=>s.name===".dynstr");
const symstr = b.subarray(dynstr.offset, dynstr.offset+dynstr.size);
const symname=(i)=>{ let end=i; while(end<symstr.length && symstr[end]) end++; return Buffer.from(symstr.subarray(i,end)).toString("utf8"); };
for(let o=dynsym.offset; o+24<=dynsym.offset+dynsym.size; o+=dynsym.entsize||24){
  const st_name=u32(o); const st_value=Number(u64(o+8));
  const nm=symname(st_name);
  if(["ALooper_pollOnce","ALooper_pollAll","ALooper_prepare","ALooper_addFd","android_app_read_cmd","pipe","ALooper_acquire"].includes(nm))
    console.log(nm, "0x"+st_value.toString(16));
}
