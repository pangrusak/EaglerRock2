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
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print") {
    runtime.runtime.imports.set(addr, async (ctx)=>{ const tag=readC(ctx.getX(1)); const fmt=readC(ctx.getX(2)); console.log(`[LOG ${tag}] ${fmt}`); ctx.setX(0,0n); });
  }
  if (name === "__cxa_throw") {
    const orig = runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const thrown=ctx.getX(0); const typeinfo=ctx.getX(1); const destr=ctx.getX(2);
      console.log("[CXX_THROW] thrown=0x"+thrown.toString(16)+" typeinfo=0x"+typeinfo.toString(16)+" destr=0x"+destr.toString(16));
      // try to read common exception layouts
      // std::exception / std::runtime_error: vptr at +0, then char* what at +8 (libc++ layout varies)
      const vptr=readU64(thrown);
      const p1=readU64(thrown+8n);
      const p2=readU64(thrown+16n);
      const p3=readU64(thrown+24n);
      console.log("  vptr="+(vptr&&("0x"+vptr.toString(16)))+" p1="+(p1&&("0x"+p1.toString(16)))+" p2="+(p2&&("0x"+p2.toString(16)))+" p3="+(p3&&("0x"+p3.toString(16))));
      // try strings
      for (const cand of [p1,p2,p3,thrown+8n,thrown+16n]){
        if(!cand) continue;
        try { const s=readC(cand); if(s && s.length>2 && s.length<300 && /^[\x20-\x7e\t\n\r]+$/.test(s)) console.log("  str@"+("0x"+BigInt(cand).toString(16))+": "+JSON.stringify(s.slice(0,200))); } catch {}
      }
      // also try reading what() via vtable? skip
      return await orig(ctx);
    });
  }
  if (name === "__cxa_allocate_exception") {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{ const sz=ctx.getX(0); const r=await orig(ctx); console.log("[CXX_ALLOC] size="+sz+" -> 0x"+ctx.getX(0).toString(16)); return r; });
  }
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT] lr=0x"+ctx.getX(30).toString(16)); throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(0x7000000000n+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 2000000 }); }
catch(e){ console.log("ERR",e?.message); }
