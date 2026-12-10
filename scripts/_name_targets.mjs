import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const { parseElf64 } = await import(pathToFileURL(path.join(root,'src/elf/reader.mjs')).href);
const { parseElfDynamic } = await import(pathToFileURL(path.join(root,'src/elf/dynamic-linker.mjs')).href);
const bytes = new Uint8Array(await readFile(path.join(root,'build/android/payload/lib/libminecraftpe.so')));
const elf = parseElf64(bytes); const dyn = parseElfDynamic(bytes, elf);
const syms = (dyn.symbols||[]).filter(s=>s.name && s.sectionIndex!==0).map(s=>({name:s.name,addr:0x7000000000n+BigInt(s.value),size:BigInt(s.size)})).sort((a,b)=>a.addr<b.addr?-1:a.addr>b.addr?1:0);
for (const pc of [0x700d9d67ecn,0x700d9d6760n,0x700d9fbbdcn,0x700d9fbbe0n,0x700d9dc610n,0x700d9fbbe4n,0x700d9fbbe8n]) {
  let lo=0,hi=syms.length-1,ans=null; while(lo<=hi){ const mid=(lo+hi)>>1; if(syms[mid].addr<=pc){ans=syms[mid]; lo=mid+1;} else hi=mid-1; }
  console.log('0x'+pc.toString(16), ans ? `${ans.name}+0x${(pc-ans.addr).toString(16)} size=0x${ans.size.toString(16)}` : 'none');
}
