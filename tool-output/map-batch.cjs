const fs = require("fs");
const batches = ["791","793","475","832"];
const base = "C:/Users/sriha.ranimwk/Desktop/eaglerrock2/build/android/payload/code/wasm/wasm-batches/";
function leb(buf, off){ let r=0,s=0,b; do { b=buf[off++]; r|=(b&0x7f)<<s; s+=7; } while(b&0x80); return {val:r,off}; }
function names(buf){ const out=[]; let off=8; while(off<buf.length){ const id=buf[off++]; const {val:size,off:no}=leb(buf,off); const start=no; if(id===10){ // code section: count then bodies
    let p=start; const {val:cnt,off:p2}=leb(buf,p); p=p2; const bodies=[]; for(let i=0;i<cnt;i++){ const {val:bsize,off:p3}=leb(buf,p); bodies.push({off:p3,size:bsize}); p=p3+bsize; } return bodies; } off=start+size; } return out; }
for(const b of batches){
  const buf=fs.readFileSync(base+"batch-000"+b+".wasm");
  const bodies=names(buf);
  console.log("batch-000"+b+": "+bodies.length+" funcs");
  // build function address ranges from dispatch manifest
}
const manifest=require("C:/Users/sriha.ranimwk/Desktop/eaglerrock2/build/android/payload/code/eaglerrock-dispatch-manifest.json");
for(const b of batches){
  const ent=manifest.batches.find(x=>x.file.includes(b));
  console.log("batch-000"+b+" manifest range: "+ent.start+".."+ent.end+" funcs="+ent.functions);
}
