import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
class GL{ isContextLost(){return false;} flush(){} getParameter(){return 0;} getExtension(){return null;}
createShader(){return 1} shaderSource(){} compileShader(){} getShaderParameter(){return true} getShaderInfoLog(){return""}
createProgram(){return 2} attachShader(){} linkProgram(){} getProgramParameter(){return true} getProgramInfoLog(){return""} useProgram(){}
getAttribLocation(){return 0} getUniformLocation(){return {}} enableVertexAttribArray(){} vertexAttribPointer(){}
createBuffer(){return 3} bindBuffer(){} bufferData(){} bufferSubData(){}
createTexture(){return 4} bindTexture(){} texParameteri(){} texImage2D(){} texSubImage2D(){} activeTexture(){} pixelStorei(){}
createFramebuffer(){return 5} bindFramebuffer(){} framebufferTexture2D(){} checkFramebufferStatus(){return 36053}
viewport(){} clearColor(){} clear(){} enable(){} disable(){} blendFunc(){} depthFunc(){} depthMask(){} cullFace(){} frontFace(){}
drawArrays(){} drawElements(){} scissor(){} getError(){return 0}
createVertexArray(){return 6} bindVertexArray(){} uniform1i(){} uniform1f(){} uniform2f(){} uniform3f(){} uniform4f(){} uniformMatrix4fv(){}
deleteShader(){} deleteProgram(){} deleteBuffer(){} deleteTexture(){} deleteFramebuffer(){} deleteVertexArray(){}
drawBuffers(){} readBuffer(){} getShaderPrecisionFormat(){return {precision:23,rangeMin:127,rangeMax:127};} getContextAttributes(){return {alpha:true};}}
class OffscreenCanvas{ constructor(w,h){this.width=w; this.height=h; this._gl=new GL(); } getContext(t){ return t==="webgl2"?this._gl:null; } transferToImageBitmap(){ return {close(){}}; } addEventListener(){} removeEventListener(){} }
globalThis.OffscreenCanvas=OffscreenCanvas; globalThis.window=globalThis; globalThis.document={createElement:(t)=>new OffscreenCanvas(960,540), body:{appendChild(){},removeChild(){}}, addEventListener(){}, removeEventListener(){}, hidden:false, hasFocus:()=>true}; globalThis.addEventListener=()=>{}; globalThis.removeEventListener=()=>{};
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const base=0x7000000000n;
function resolveAddr(a){ const libs=runtime.librarySet?.libraries; if(!libs) return "0x"+a.toString(16); for(const [name,m] of libs){ const map=m.mapping; if(!map) continue; const start=BigInt(map.guestStart??0), end=BigInt(map.guestEnd??0), bias=BigInt(map.loadBias??0); if(a>=start&&a<end) return name+"+0x"+(a-bias).toString(16);} return "0x"+a.toString(16); }
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT] lr="+resolveAddr(ctx.getX(30))); throw new Error("ABORT_HIT"); }); }
  if (name === "__android_log_print") { const orig=runtime.runtime.imports.get(addr); runtime.runtime.imports.set(addr, async (ctx)=>{ return await orig(ctx); }); }
}
let count=0;
const emutlsAddr = base + 0x137b4120n;
// wrap existing by reimplementing with logging - need to replicate logic
const emutlsObjects = new Map();
runtime.runtime.registerFunctionOverride(emutlsAddr, async (guest) => {
  const control = BigInt.asUintN(64, BigInt(guest.getX(0)));
  const cached = emutlsObjects.get(control);
  if (cached !== undefined) { if(count<20) console.log("[EMUTLS cache] control=0x"+control.toString(16)+" -> 0x"+cached.toString(16)); guest.setX(0, cached); return; }
  const ctrl = runtime.guestMemory.readGuest(control, 32);
  const view = new DataView(ctrl.buffer, ctrl.byteOffset, ctrl.byteLength);
  const size = Number(view.getBigUint64(0, true));
  const align = Number(view.getBigUint64(8, true)) || 1;
  const existing = view.getBigUint64(16, true);
  const valuePtr = view.getBigUint64(24, true);
  console.log("[EMUTLS new]",++count,"control=0x"+control.toString(16),"size="+size,"align="+align,"existing=0x"+existing.toString(16),"value=0x"+valuePtr.toString(16),"lr="+resolveAddr(guest.getX(30)));
  if (existing !== 0n) { emutlsObjects.set(control, existing); guest.setX(0, existing); return; }
  const alignN = Math.max(align, 1);
  const allocSize = size + alignN;
  // need heap - use malloc import
  // find malloc
  const mallocAddr = [...runtime.runtime.importNames.entries()].find(([,n])=>n==="malloc")?.[0];
  let raw = 0n;
  if (mallocAddr) {
    await runtime.runtime.invokeGuest(mallocAddr, { args:[BigInt(allocSize)], maxDispatches:100000 });
    // can't easily get x0 from invokeGuest return in this script shape; use global hack:
  }
  // fallback: allocate from a simple bump in known heap-ish area not safe.
  // easier: call exported malloc via dispatcher
  // Actually invokeGuest returns result; but we don't know shape. Let's use runtime.runtime.getX? no.
  // Simpler: use guestMemory to allocate by calling through the normal path - but we are inside override.
  // We can just use a static bump pointer in a safe high area.
  if (!globalThis.__emBump) globalThis.__emBump = 0x7030000000n;
  raw = globalThis.__emBump;
  globalThis.__emBump += BigInt(allocSize + 16);
  const aligned = (raw + BigInt(alignN - 1)) & ~(BigInt(alignN - 1));
  if (size > 0) {
    const out = new Uint8Array(size);
    if (valuePtr !== 0n) out.set(runtime.guestMemory.readGuest(valuePtr, size));
    runtime.guestMemory.writeGuest(aligned, out);
  }
  const ptrBuf = new Uint8Array(8);
  new DataView(ptrBuf.buffer).setBigUint64(0, aligned, true);
  runtime.guestMemory.writeGuest(control + 16n, ptrBuf);
  emutlsObjects.set(control, aligned);
  console.log("  -> allocated 0x"+aligned.toString(16));
  guest.setX(0, aligned);
});
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 5000000 }); console.log("ANDROID_MAIN_RETURNED"); }
catch(e){ console.log("ERR",e?.message); console.log(e?.stack?.split("\n").slice(0,4).join("\n")); }
