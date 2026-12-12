import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const s=b.toString('latin1');
for(const name of ["android_app_entry","android_main","onAppCmd","onInputEvent","sourceAndroidApp","_Z24android_app_entry"]){
  let i=0; const hits=[];
  while(true){ i=s.indexOf(name,i); if(i<0) break; hits.push(i); i++; if(hits.length>5) break; }
  if(hits.length) console.log(name, hits.length);
}
