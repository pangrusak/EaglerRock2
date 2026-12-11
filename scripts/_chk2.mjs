import path from "node:path";
import { readFile } from "node:fs/promises";
const payloadRoot = path.join(process.cwd(), "build/android/payload");
const readPkg = async (p) => { const direct = path.join(payloadRoot, p); try { return new Uint8Array(await readFile(direct)); } catch (e) { if (e?.code === 'ENOENT' && !p.startsWith('code/')) return new Uint8Array(await readFile(path.join(payloadRoot, 'code', p))); throw e; } };
for (const p of ["assets/bootstrap.json","assets/assets/bootstrap.json"]) {
  try { const r=await readPkg(p); console.log(p,"->",r.byteLength); } catch(e){ console.log(p,"-> ERR",e.code||e.message); }
}
