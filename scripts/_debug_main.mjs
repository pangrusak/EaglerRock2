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
let logs=0;
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles: async()=>[], logFileOutput: (...a)=>{const m=a.join(" "); if(/patch|appcmd|pthread_create|EGL|frame|abort/i.test(m)) console.log("[rt]",m.slice(0,300));}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<500;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print" || name === "__android_log_write" || name === "__android_log_vprint") {
    runtime.runtime.imports.set(addr, async (ctx) => { if(logs++<400){ console.log("[LOG]",readC(ctx.getX(1)),"|",readC(ctx.getX(2)).slice(0,260)); } ctx.setX(0,0n); });
  }
  if (name === "abort") {
    const orig = runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx) => { console.log("[ABORT] lastPc=", runtime.runtime.lastPc, "x0=",ctx.getX(0)); console.trace("abort trace"); return await orig(ctx); });
  }
  if (name === "eglCreateWindowSurface"||name==="eglMakeCurrent"||name==="eglSwapBuffers") {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[EGL]",name); return await orig(ctx); });
  }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
const launched = await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
console.log("launched status="+launched?.status);
// don't call worker start; call android_main directly (it's what worker would call)
const app = 0x7021823480n; // from earlier logs
console.log("calling android_main 0x7007ba0594");
try{
  const r=await runtime.runtime.invokeGuest(0x7000000000n+0x7ba0594n, { args:[app], maxDispatches: 2000000 });
  console.log("android_main returned", JSON.stringify(r,(_,v)=>typeof v==='bigint'?v.toString():v));
} catch(e){
  console.log("android_main ERR", (e?.message||String(e)).slice(0,500));
  console.log("lastPc=", runtime.runtime.lastPc);
}
