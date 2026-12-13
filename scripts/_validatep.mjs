import fs from "node:fs";
import path from "node:path";
const log = fs.readFileSync("build/android/movi-apply.txt", "utf16le");
const files = [];
for (const line of log.split(/\r?\n/)) {
  if (!line.startsWith("{")) continue;
  const d = JSON.parse(line.replaceAll("'", '"'));
  if (d.patched > 0) files.push(d.file);
}
console.log("patched batches", files.length);
let bad = 0;
for (const f of files) {
  const b = fs.readFileSync(path.join("build/android/payload/code", f));
  if (!WebAssembly.validate(b)) { console.log("INVALID", f); bad++; }
}
console.log("invalid count", bad);
