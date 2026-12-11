import path from "node:path";
import { readdir } from "node:fs/promises";
const payloadRoot = path.join(process.cwd(), "build/android/payload");
const listFiles = async (prefix) => {
  const out = [];
  async function walk(dir, rel) {
    let ents;
    try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const child = path.join(dir, e.name);
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) await walk(child, r);
      else out.push(r);
    }
  }
  await walk(payloadRoot, "");
  return out.filter(p => p.startsWith(prefix));
};
const files = await listFiles("assets/");
console.log(files.filter(f=>f.includes("bootstrap")).slice(0,10));
console.log(files.length);
console.log(files.slice(0,5));
