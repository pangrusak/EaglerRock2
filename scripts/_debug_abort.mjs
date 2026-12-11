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
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles: async()=>[], logFileOutput: (...a)=>{const m=a.join(" "); if(/patch|appcmd|pthread_create|EGL|abort/i.test(m)) console.log("[rt]",m.slice(0,300));}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<800;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print" || name === "__android_log_write" || name === "__android_log_vprint") {
    runtime.runtime.imports.set(addr, async (ctx) => {
      if(logs++<500){
        const tag=readC(ctx.getX(1)); const fmt=readC(ctx.getX(2));
        // try to read a few args as strings/ints
        const a3=ctx.getX(3),a4=ctx.getX(4),a5=ctx.getX(5);
        console.log("[LOG]",tag,"|",fmt,"| x3="+a3.toString(16),"x4="+a4.toString(16),"x5="+a5.toString(16));
        // if fmt has %s, try reading x3 as cstr
        if(fmt.includes("%s")){
          console.log("  x3str="+JSON.stringify(readC(a3).slice(0,200)));
          console.log("  x4str="+JSON.stringify(readC(a4).slice(0,200)));
        }
      }
      ctx.setX(0,0n);
    });
  }
  if (name === "android_set_abort_message") {
    runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); });
  }
  if (name === "abort") {
    runtime.runtime.imports.set(addr, async (ctx) => {
      console.log("[ABORT] lastPc="+runtime.runtime.lastPc+" lr="+ctx.getX(30));
      // dump stack
      const sp=ctx.getX(29); for(let i=0;i<12;i++){ try{ console.log(" stk["+i+"]="+runtime.guestMemory.readGuestU64(sp+BigInt(i*8)).toString(16)); }catch{} }
      throw new Error("ABORT_HIT");
    });
  }
  if (name === "eglCreateWindowSurface"||name==="eglMakeCurrent"||name==="eglSwapBuffers") {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[EGL]",name); return await orig(ctx); });
  }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
console.log("launched");
const app=0x7021823480n;
try{
  await runtime.runtime.invokeGuest(0x7000000000n+0x7ba0594n, { args:[app], maxDispatches: 2000000 });
  console.log("android_main returned");
} catch(e){
  console.log("ERR", (e?.message||String(e)).slice(0,300), "lastPc="+runtime.runtime.lastPc);
}
