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
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<2000;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
function fmtStr(fmt, args){
  let i=0; let out="";
  for(let j=0;j<fmt.length;j++){
    if(fmt[j]!=="%") { out+=fmt[j]; continue; }
    let k=j+1; while(k<fmt.length && "-+ #0".includes(fmt[k])) {flags=""; k++;}
    while(k<fmt.length && /[0-9.*]/.test(fmt[k])) k++;
    if(k<fmt.length && (fmt[k]==='z'||fmt[k]==='l'||fmt[k]==='h')) k++;
    if(k<fmt.length && (fmt[k]==='l'||fmt[k]==='h')) k++;
    const c=fmt[k]; if(!c){ out+=fmt.slice(j); break; }
    j=k;
    if(c==="%") { out+="%"; continue; }
    const v=args[i++]??0n;
    if(c==="s"){ out+=readC(v); continue; }
    if(c==="d"||c==="i"){ out+=String(BigInt.asIntN(64,v)); continue; }
    if(c==="u"){ out+=String(BigInt.asUintN(64,v)); continue; }
    if(c==="p"){ out+="0x"+BigInt.asUintN(64,v).toString(16); continue; }
    if(c==="c"){ out+=String.fromCharCode(Number(v&0xffn)); continue; }
    out+="%"+c;
  }
  return out;
}
let logN=0;
const watched = new Set(["AAssetManager_open","AAssetManager_fromJava","AAsset_getLength","AAsset_getLength64","AAsset_read","AAsset_close","AAsset_getBuffer","AAsset_openFileDescriptor","AAssetManager_openDir","AConfiguration_new","AConfiguration_fromAssetManager","AConfiguration_getCountryCode","AConfiguration_getLanguage","AConfiguration_delete","AAssetDir_getNextFileName","AAssetDir_close"]);
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print") {
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const tag=readC(ctx.getX(1)); const fmt=readC(ctx.getX(2));
      const msg = fmtStr(fmt,[ctx.getX(3),ctx.getX(4),ctx.getX(5),ctx.getX(6),ctx.getX(7),ctx.getX(8)]);
      if(logN++<400) console.log(`[LOG ${tag}] ${msg}`);
      ctx.setX(0,0n);
    });
  }
  if (watched.has(name) || name.startsWith("AConfiguration_") || name.startsWith("AAssetDir_")) {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const a0=ctx.getX(0),a1=ctx.getX(1),a2=ctx.getX(2);
      const r=await orig(ctx);
      const ret=ctx.getX(0);
      const extra = name.includes("open") ? " path="+JSON.stringify(readC(a1)).slice(0,120) : "";
      console.log(`[A] ${name}${extra} ret=0x${ret.toString(16)} a0=0x${a0.toString(16)} a1=0x${a1.toString(16)}`);
      return r;
    });
  }
  if (["fopen","open","openat","access","stat","stat64","fstatat","__openat","mkdir","mkdirat","opendir","readlink","dlopen"].includes(name)) {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{ const idx = (name.includes("at")||name==="mkdirat")?1:0; const p=JSON.stringify(readC(ctx.getX(idx)).slice(0,200)); const r=await orig(ctx); console.log("[FS]",name,p,"ret=0x"+ctx.getX(0).toString(16)); return r; });
  }
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT] lr=0x"+ctx.getX(30).toString(16)); throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(0x7000000000n+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 2000000 }); console.log("returned"); }
catch(e){ console.log("ERR",e?.message||e); }
