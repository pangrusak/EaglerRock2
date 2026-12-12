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
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
function resolveAddr(a){ const libs=runtime.librarySet?.libraries; if(!libs) return "0x"+a.toString(16); for(const [name,m] of libs){ const map=m.mapping; if(!map) continue; const start=BigInt(map.guestStart??0), end=BigInt(map.guestEnd??0), bias=BigInt(map.loadBias??0); if(a>=start&&a<end) return name+"+0x"+(a-bias).toString(16);} return "0x"+a.toString(16); }
const base=0x7000000000n;
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async ()=>{ throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ ctx.setX(0,0n); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });

let parserState=0n;
runtime.runtime.registerFunctionOverride(base+0x13617004n, async (ctx)=>{ parserState=ctx.getX(0); console.log("[parseA] state=0x"+parserState.toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x1361715cn, async (ctx)=>{
  console.log("[parseC] state=0x"+ctx.getX(0).toString(16)+" src=0x"+ctx.getX(1).toString(16)+" len="+ctx.getX(2).toString());
  // dump state before
  for(const o of [0n,8n,0x10n,0x18n,0x20n,0x28n,0x30n,0x38n,0x40n,0x48n,0x50n]) console.log(" pre+"+o.toString(16)+"="+(readU64(ctx.getX(0)+o)??'null'));
  return false;
});
runtime.runtime.registerFunctionOverride(base+0x13616ff4n, async (ctx)=>{
  // emulate original: return w0 = ([x0+0xc] != 0)
  const v = readU32(ctx.getX(0)+0xcn);
  console.log("[parseD] state=0x"+ctx.getX(0).toString(16)+" [c]="+v+" => "+(v!==0));
  // also dump more state
  for(const o of [0n,8n,0x10n,0x18n,0x20n,0x28n,0x30n,0x38n,0x40n,0x48n,0x50n,0x58n,0x60n]) console.log(" post+"+o.toString(16)+"="+(readU64(ctx.getX(0)+o)??'null')+" / u32="+readU32(ctx.getX(0)+o));
  // let real run
  return false;
});
runtime.runtime.registerFunctionOverride(base+0x1361a9acn, async (ctx)=>{
  const obj=ctx.getX(0);
  console.log("[jsonErr] obj=0x"+obj.toString(16));
  for(const o of [0n,8n,16n,24n,32n,40n,48n,56n,64n]) console.log(" err+"+o+"=0x"+((readU64(obj+o))??0n).toString(16)+" str="+JSON.stringify(readC(readU64(obj+o)??0n).slice(0,80)));
  return false;
});
try{ await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 2000000 }); }catch(e){ console.log("ERR",e?.message); }
