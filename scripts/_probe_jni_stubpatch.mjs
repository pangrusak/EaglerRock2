import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const mod = await import(pathToFileURL(path.join(root, "src/runtime/package-runtime.mjs")).href);
const { createPackagedGuestRuntime } = mod;
const payloadRoot = path.join(root, "build/android/payload");
const readPkg = async (p) => { const direct = path.join(payloadRoot, p); try { return new Uint8Array(await readFile(direct)); } catch (e) { if (e?.code === 'ENOENT' && !p.startsWith('code/')) return new Uint8Array(await readFile(path.join(payloadRoot, 'code', p))); throw e; } };
const logs=[]; console.warn=()=>{};
const runtime = await createPackagedGuestRuntime({ readFile: readPkg, listFiles: async()=>[], logFileOutput: (...a)=>{const l=a.join(' '); logs.push(l); if(l.includes('[jni]')) console.log('[guest]',l);}, maxGuestDispatches: 50000 });
// patch the specific stalled JNI_OnLoad thunks to return 0
const stubAddrs = [0x700d9d67ecn,0x700d9d6760n,0x700d9fbbdcn,0x700d9fbbe0n,0x700d9dc610n,0x700d9fbbe4n,0x700d9fbbe8n,0x700d9fbbecn,0x700d9ce154n];
for (const a of stubAddrs) {
  try { runtime.runtime.registerRuntimeImport?.(a, (ctx)=>{ ctx.setX(0,0n); }, 'jni_stub_'+a.toString(16)); console.log('runtime import', a.toString(16)); } catch(e) { console.log('runtime import fail', e.message); }
}
// also try dispatcher override via internal access is not exposed; try registerImport
for (const a of stubAddrs) {
  try { runtime.runtime.registerImport(a, (ctx)=>{ ctx.setX(0,0n); }, 'jni_stub_'+a.toString(16)); console.log('import', a.toString(16)); } catch(e) { console.log('import fail', e.message); }
}
const skip = [0x7009226cecn,0x7008ccf68cn,0x7008d3e678n,0x701368641cn];
await runtime.initialize({ skipInitAddresses: skip, maxDispatchesPerInit: 20000 });
try {
  const j = await runtime.invokeJniOnLoad();
  console.log('jni=', j);
} catch(e) { console.log('ERR', (e?.message||String(e)).slice(0,300)); }
try{runtime.close();}catch{}
