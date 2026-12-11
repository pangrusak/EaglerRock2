import { readFileSync } from "node:fs";
const b=JSON.parse(readFileSync("build/android/payload/assets/assets/bootstrap.json","utf8"));
console.log(Object.keys(b).slice(0,10));
console.log(JSON.stringify(b).slice(0,200));
