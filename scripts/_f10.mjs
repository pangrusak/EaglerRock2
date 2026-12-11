import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const target=0x1f25c75n;
const hits=[];
for(let off=0; off+8<=b.length; off+=8){
  const v=dv.getBigUint64(off,true);
  if(v===target) hits.push(off);
}
// also check relocated? sometimes it's offset
console.log("ptr hits", hits.map(h=>"0x"+h.toString(16)));
