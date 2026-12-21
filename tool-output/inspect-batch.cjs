const fs = require("fs");
const f = "C:/Users/sriha.ranimwk/Desktop/eaglerrock2/build/android/payload/code/wasm/wasm-batches/batch-000780.wasm";
const buf = fs.readFileSync(f);
let off = 0;
function u32(){ let r=0, shift=0; while(true){ const b=buf[off++]; r |= (b & 0x7f) << shift; if(!(b & 0x80)) break; shift += 7; } return r; }
console.log("magic", buf.readUInt32LE(0).toString(16), "version", buf.readUInt32LE(4));
off = 8;
while (off < buf.length) {
  const id = buf[off++];
  const size = u32();
  const start = off;
  let extra = "";
  if (id === 0) {
    // custom section: name
    let p = start; const nl = u32_at(buf, p); p += nl;
    let name = ""; while (p < start + size) { name += String.fromCharCode(buf[p++]); }
    extra = " name='" + name.slice(0, 60) + "'";
  }
  console.log("section id=" + id + " size=" + size + extra);
  off = start + size;
}
function u32_at(b, p){ let r=0, s=0; while(true){ const x=b[p++]; r |= (x & 0x7f) << s; if(!(x & 0x80)) break; s += 7; } return r; }