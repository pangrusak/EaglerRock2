import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const s=b.toString('latin1');
let i=0; const out=[];
while(true){ i=s.indexOf('bootstrap', i); if(i<0) break; const start=Math.max(0,i-60); const end=Math.min(s.length,i+120); out.push(JSON.stringify(s.slice(start,end).replace(/\0/g,'\\0'))); i++; if(out.length>20) break; }
console.log(out.join('\n'));
