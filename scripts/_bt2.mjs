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
  const scope = runtime.runtime?.linkerScope;
  const all = [];
  if (scope?.modules) for (const m of scope.modules) all.push(m);
  for (const m of all) {
    const base = BigInt(m.loadBias ?? m.base ?? 0);
    const size = BigInt(m.size ?? m.imageSize ?? 0x2000000);
    if (a>=base && a < base+size) return (m.name||m.path||"?")+"+0x"+(a-base).toString(16);
  }
  return "unmapped(0x"+(a-0x7000000000n>=0n?(a-0x7000000000n).toString(16):a.toString(16))+")";
}
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print") {
    runtime.runtime.imports.set(addr, async (ctx)=>{ const fmt=readC(ctx.getX(2)); console.log("[LOG]",readC(ctx.getX(1)),"|",fmt,"| x3="+JSON.stringify(readC(ctx.getX(3)).slice(0,120)),"x4="+JSON.stringify(readC(ctx.getX(4)).slice(0,120))); ctx.setX(0,0n); });
  }
  if (name === "abort") {
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const lr=ctx.getX(30); const sp=ctx.getX(29);
      console.log("[ABORT] lr=0x"+lr.toString(16)+" "+resolveAddr(lr));
      console.log("  x0="+ctx.getX(0).toString(16)+" x29=0x"+ctx.getX(29).toString(16)+" x30=0x"+lr.toString(16));
      // walk frame pointers
      let cur = ctx.getX(29);
      for(let i=0;i<24;i++){
        const savedFp = readU64(cur);
        const savedLr = readU64(cur+8n);
        if (savedFp===null || savedLr===null) { console.log(" frame["+i+"] unreadable @0x"+cur.toString(16)); break; }
        console.log(" frame["+i+"] fp=0x"+savedFp.toString(16)+" lr=0x"+savedLr.toString(16)+" "+resolveAddr(savedLr));
        if (savedFp===0n || savedFp<=cur) break;
        cur=savedFp;
      }
      // also dump some raw stack words
      for(let i=0;i<24;i++){ const v=readU64(sp+BigInt(i*8)); if(v!==null) console.log(" stk["+i+"]=0x"+v.toString(16)+" "+resolveAddr(v)); }
      throw new Error("ABORT_HIT");
    });
  }
  if (name.startsWith("AAsset_") || name.startsWith("AAssetManager_open")) {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{ const p=name.includes("open")?JSON.stringify(readC(ctx.getX(1))):""; const r=await orig(ctx); console.log("[A]",name,p,"ret="+ctx.getX(0).toString()+" len="+(name.includes("getLength")?ctx.getX(0).toString():"")); return r; });
  }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(0x7000000000n+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 2000000 }); }
catch(e){ console.log("ERR"); }
