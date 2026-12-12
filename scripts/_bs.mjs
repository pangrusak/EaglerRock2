import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const needle = Buffer.from("bootstrap.json");
let i=0; while(true){ i=b.indexOf(needle,i); if(i<0) break; console.log("0x"+i.toString(16)); i++; }
