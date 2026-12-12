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
const base=0x7000000000n;
function alloc(sz){ return BigInt(runtime.guestMemory.allocateRuntime(sz,16,"t")); }
function zero(p,len){ const off=runtime.guestMemory.guestToOffset(BigInt(p),len); new Uint8Array(runtime.guestMemory.memory.buffer).fill(0,off,off+len); }
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
for (const [addr] of runtime.runtime.importNames.entries()) { const name=runtime.runtime.importNames.get(addr); if(name==="abort") runtime.runtime.imports.set(addr, async()=>{throw new Error("ABORT");}); if(name==="__android_log_print") runtime.runtime.imports.set(addr, async(ctx)=>{ctx.setX(0,0n);}); }
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();

const g = alloc(0x200); zero(g,0x200);
const dv = (p,o)=> new DataView(runtime.guestMemory.memory.buffer, runtime.guestMemory.guestToOffset(p+BigInt(o),8), 8);
dv(g,0).setBigUint64(0, base+0x143bc7e8n, true);
dv(g,0x18).setBigUint64(0, 0xea8n, true);
dv(g,0x60).setBigUint64(0, 1n, true);
dv(g,0x68).setBigUint64(0, 0x101n, true);

for (const [addr,name] of runtime.runtime.importNames.entries()) {
  const n=String(name);
  if (n==='malloc' || n==='calloc' || n==='free' || n==='realloc' || n.includes('malloc')) {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async(ctx)=>{ 
      const a0=ctx.getX(0), a1=ctx.getX(1);
      await orig(ctx);
      console.log('[alloc '+n+'] x0in=0x'+a0.toString(16)+' x1=0x'+a1.toString(16)+' -> 0x'+ctx.getX(0).toString(16));
    });
  }
}
// hook initMallocRedirect functions
for (const a of [0x136f7cd4n,0x136f7d20n,0x136f7dccn,0x136f7dd8n]) {
  runtime.runtime.registerFunctionOverride(base+a, async(ctx)=>{ console.log('[hit 0x'+a.toString(16)+'] x0=0x'+ctx.getX(0).toString(16)+' x1=0x'+ctx.getX(1).toString(16)); return false; });
}
try { await runtime.runtime.invokeGuest(base+0x13617c84n,{args:[g],maxDispatches:500000}); } catch(e){ console.log('err'); }
console.log('g28=0x'+((readU64(g+0x28n)??0n).toString(16))+' g40=0x'+((readU64(g+0x40n)??0n).toString(16))+' g48=0x'+((readU64(g+0x48n)??0n).toString(16)));
