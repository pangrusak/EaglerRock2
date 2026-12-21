const m = require("C:/Users/sriha.ranimwk/Desktop/eaglerrock2/build/android/payload/code/eaglerrock-dispatch-manifest.json");
const targets = ["0x7013636a14","0x7013636a28","0x70136f7dcc","0x70147efbf4","0x70137b4140","0x70137b41c0","0x70137b43c0","0x700d9ce324","0x70156955f0","0x7009829914","0x700982fe34","0x7013442290"];
for (const t of targets) {
  const a = BigInt(t);
  const b = m.batches.find(x => BigInt(x.start) <= a && a < BigInt(x.end));
  console.log(t, "->", b ? b.file.replace("wasm/wasm-batches/", "") : "NONE");
}
