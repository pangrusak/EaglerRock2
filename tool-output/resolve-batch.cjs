const m = require("C:/Users/sriha.ranimwk/Desktop/eaglerrock2/build/android/payload/code/eaglerrock-dispatch-manifest.json");
console.log("keys:", Object.keys(m).join(","));
console.log("batches:", m.batches.length);
const targets = ["0x70137b41b0","0x70136f7dcc","0x700d9ce324","0x70156955f0","0x70147efbf4","0x70133c5634","0x70133ea9a4","0x70074b5a48"];
for (const t of targets) {
  const a = BigInt(t);
  const b = m.batches.find(b => BigInt(b.start) <= a && a < BigInt(b.end));
  console.log(t, "->", b ? b.file + " funcs=" + b.functions + " range=" + b.start + ".." + b.end : "NONE");
}