import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
const target=0x1f25c75n;
const hits=[];
for(let off=0; off+8<=b.length; off+=8){
  if(dv.getBigUint64(off,true)===target) hits.push(off);
}
console.log("64bit refs",hits.map(h=>"0x"+h.toString(16)));
// also 32-bit? unlikely
for(let off=0; off+4<=b.length; off+=4){
  if(dv.getUint32(off,true)===0x1f25c75) hits.push("32:"+off.toString(16));
}
console.log("total",hits.length);
