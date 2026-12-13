import fs from "node:fs";
import path from "node:path";
const dir = "build/android/payload/code/wasm/wasm-batches";
const baks = fs.readdirSync(dir).filter(f => f.endsWith(".wasm.bak"));
console.log("bak count", baks.length);
let bad = 0, checked = 0;
for (const bak of baks) {
  const f = bak.slice(0, -4);
  const b = fs.readFileSync(path.join(dir, f));
  checked++;
  if (!WebAssembly.validate(b)) { console.log("INVALID", f); bad++; }
}
console.log("checked", checked, "invalid", bad);
