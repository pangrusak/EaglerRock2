import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const s=b.toString('latin1');
let i=0; const out=[];
while(true){ i=s.toLowerCase().indexOf('bootstrap', i); if(i<0) break; const start=Math.max(0,i-80); const end=Math.min(s.length,i+180); out.push(s.slice(start,end).replace(/\0/g,'|')); i++; if(out.length>30) break; }
console.log(out.join('\n---\n'));
