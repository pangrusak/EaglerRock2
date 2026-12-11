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
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles: async()=>[], logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<800;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print" || name === "__android_log_write" || name === "__android_log_vprint") {
    runtime.runtime.imports.set(addr, async (ctx) => {
      if(logs++<800){ console.log("[LOG]",readC(ctx.getX(1)),"|",readC(ctx.getX(2)),"| x3="+ctx.getX(3).toString(16),"x4="+ctx.getX(4).toString(16)); if(readC(ctx.getX(2)).includes("%s")){ console.log("  x3s="+JSON.stringify(readC(ctx.getX(3)).slice(0,200))); console.log("  x4s="+JSON.stringify(readC(ctx.getX(4)).slice(0,200))); } }
      ctx.setX(0,0n);
    });
  }
  if (name === "android_set_abort_message") {
    runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); });
  }
  if (name === "abort") {
    runtime.runtime.imports.set(addr, async (ctx) => {
      const sp=ctx.getX(29); const lr=ctx.getX(30);
      console.log("[ABORT] lr=0x"+lr.toString(16)+" sp=0x"+sp.toString(16));
      for(let i=0;i<16;i++){ try{ console.log(" stk["+i+"]=0x"+runtime.guestMemory.readGuestU64(sp+BigInt(i*8)).toString(16)); }catch(e){} }
      throw new Error("ABORT_HIT");
    });
  }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
console.log("launched");
try{ await runtime.runtime.invokeGuest(0x7000000000n+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 2000000 }); console.log("returned"); }
catch(e){ console.log("ERR", (e?.message||String(e)).slice(0,200)); }
