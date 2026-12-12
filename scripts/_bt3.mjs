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
drawBuffers(){} readBuffer(){}}
class OffscreenCanvas{ constructor(w,h){this.width=w;this.height=h;this._gl=new GL();} getContext(t){return t==="webgl2"?this._gl:null;} transferToImageBitmap(){return {close(){}};} }
globalThis.OffscreenCanvas=OffscreenCanvas;
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); const dv=new DataView(runtime.guestMemory.memory.buffer); return dv.getBigUint64(off,true);}catch(e){return null;}};
function resolveAddr(a){
  const libs = runtime.librarySet?.libraries || {};
  for (const [name, m] of Object.entries(libs)) {
    const base = BigInt(m.loadBias ?? m.base ?? 0);
    // estimate size from segments? use 0x2000000 fallback
    const size = 0x2000000n;
    if (a>=base && a < base+size) return name+"+0x"+(a-base).toString(16);
  }
  return "unmapped";
}
let n=0;
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print") {
    runtime.runtime.imports.set(addr, async (ctx)=>{ const fmt=readC(ctx.getX(2)); console.log("[LOG]",readC(ctx.getX(1)),"|",fmt,"| x3="+JSON.stringify(readC(ctx.getX(3)).slice(0,160)),"x4="+JSON.stringify(readC(ctx.getX(4)).slice(0,160))); ctx.setX(0,0n); });
  }
  if (name === "abort") {
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const lr=ctx.getX(30); console.log("[ABORT] lr=0x"+lr.toString(16)+" "+resolveAddr(lr));
      let cur=ctx.getX(29);
      for(let i=0;i<20;i++){ const fp=readU64(cur); const rl=readU64(cur+8n); if(fp===null||rl===null) break; console.log(" frame["+i+"] lr=0x"+rl.toString(16)+" "+resolveAddr(rl)); if(fp===0n||fp<=cur) break; cur=fp; }
      throw new Error("ABORT_HIT");
    });
  }
  if (name.startsWith("AAsset")) {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{ const p=name.includes("open")?JSON.stringify(readC(ctx.getX(1))):""; const r=await orig(ctx); console.log("[A]",name,p,"ret="+ctx.getX(0).toString()); return r; });
  }
  if (["fopen","open","openat","access","stat","stat64","fstatat","__openat","AConfiguration_new","AConfiguration_fromAssetManager"].includes(name)) {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{ const p=JSON.stringify(readC(ctx.getX(name.includes("at")?1:0)).slice(0,120)); const r=await orig(ctx); console.log("[FS]",name,p,"ret=0x"+ctx.getX(0).toString(16)); return r; });
  }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(0x7000000000n+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 2000000 }); }
catch(e){ console.log("ERR"); }
