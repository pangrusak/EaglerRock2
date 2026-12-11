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
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles: async()=>[], logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<400;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print" || name === "__android_log_write" || name === "__android_log_vprint") {
    runtime.runtime.imports.set(addr, async (ctx) => {
      const fmt = readC(ctx.getX(1));
      if (fmt.includes("android_main starting")) {
        console.log("[FOUND] fmt="+JSON.stringify(fmt));
        console.log("[FOUND] lastPc="+runtime.runtime.lastPc);
        console.log("[FOUND] lr="+ctx.getX(30));
        console.log("[FOUND] sp="+ctx.getX(29));
        // dump backtrace-ish: print a few stack slots
        const sp=Number(ctx.getX(29));
        try{ for(let i=0;i<16;i++){ const v=runtime.guestMemory.readGuestU64(ctx.getX(29)+BigInt(i*8)); console.log("  stk["+i+"]="+v.toString(16)); } }catch(e){ console.log("stk err",e.message); }
      }
      if (fmt.includes("android_main")) console.log("[LOG]",fmt.slice(0,120));
      ctx.setX(0,0n);
    });
  }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
// call the known android_main-looking function? no, wrong one. Instead call worker start directly? it will block.
// try calling it with small dispatch budget to see where it goes
console.log("calling worker start 0x74b5a48");
try{
  const r=await runtime.runtime.invokeGuest(0x7000000000n+0x74b5a48n, { args:[0x7021823480n], maxDispatches: 50000 });
  console.log("worker returned", r);
} catch(e){ console.log("worker err", (e?.message||String(e)).slice(0,300), "lastPc="+runtime.runtime.lastPc); }
