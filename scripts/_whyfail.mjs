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
const readC=(p)=>{try{if(!p||p<0x1000n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const base=0x7000000000n;
function dump(name,p, len=0x90){ console.log("=="+name); for(let o=0;o<len;o+=8){ const a=BigInt(p)+BigInt(o); console.log(" +"+o.toString(16)+" u32="+readU32(a)+" i32="+((readU32(a)??0)|0)+" u64=0x"+((readU64(a))??0n).toString(16)); } }
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async ()=>{ console.log("[ABORT]"); throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ const fmt=String(readC(ctx.getX(2))); const a=String(readC(ctx.getX(3))); console.log("[LOG] "+fmt+(a&&a!=='<e>'&&a!=='<null>'?" :: "+a.slice(0,120):"")); ctx.setX(0,0n); }); }
}
let gObj=0n; let parseCCount=0;
runtime.runtime.registerFunctionOverride(base+0x13617004n, async (ctx)=>{ gObj=ctx.getX(0); console.log("[parseA] g=0x"+gObj.toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x1361715cn, async (ctx)=>{ parseCCount++; console.log("[parseC#"+parseCCount+"] src=0x"+ctx.getX(1).toString(16)+" len="+ctx.getX(2)); console.log(" text="+JSON.stringify(readC(ctx.getX(1)).slice(0,120))); dump("G before", ctx.getX(0),0x90); return false; });
runtime.runtime.registerFunctionOverride(base+0x13616ff4n, async (ctx)=>{ console.log("[parseD] +0xc="+readU32(ctx.getX(0)+0xcn)+" +0x50="+readU32(ctx.getX(0)+0x50n)); dump("LOCAL", ctx.getX(0),0x90); dump("GLOBAL", gObj,0xd0); return false; });
runtime.runtime.registerFunctionOverride(base+0x1361a9acn, async (ctx)=>{
  const p=ctx.getX(0); console.log("[jsonErr] x0=0x"+p.toString(16));
  // dump error struct
  for(let o=0;o<0x60;o+=8){ const a=p+BigInt(o); const v=readU64(a); console.log(" err+"+o.toString(16)+"=0x"+((v??0n).toString(16))+" s="+JSON.stringify(readC(v??0n)).slice(0,90)); }
  return false;
});
for (const n of ["eglCreateWindowSurface","eglMakeCurrent","eglSwapBuffers"]) {
  for (const [addr,name] of runtime.runtime.importNames.entries()) if(name===n){ const orig=runtime.runtime.imports.get(addr); runtime.runtime.imports.set(addr, async(ctx)=>{ console.log("[EGL]",n); return await orig(ctx); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ const r=await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 10000000 }); console.log("ANDROID_MAIN_RETURNED", JSON.stringify(r)); }
catch(e){ console.log("ERR",e?.message); console.log(e?.stack?.split("\n").slice(0,4).join("\n")); }
