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
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: (p,msg)=>{ if(String(msg).includes("emutls")) console.log("[RT]",msg); }, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU16=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,2); return new DataView(runtime.guestMemory.memory.buffer).getUint16(off,true);}catch{return null;}};
const base=0x7000000000n;
function resolveAddr(a){ const libs=runtime.librarySet?.libraries; if(!libs) return "0x"+a.toString(16); for(const [name,m] of libs){ const map=m.mapping; if(!map) continue; const start=BigInt(map.guestStart??0), end=BigInt(map.guestEnd??0), bias=BigInt(map.loadBias??0); if(a>=start&&a<end) return name+"+0x"+(a-bias).toString(16);} return "0x"+a.toString(16); }
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT] lr="+resolveAddr(ctx.getX(30))); throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ const fmt=readC(ctx.getX(2)); if(fmt.includes("bootstrap")||fmt.includes("starting")||fmt.includes("Failed")) console.log(`[LOG] ${readC(ctx.getX(1))} ${fmt} x3=${JSON.stringify(readC(ctx.getX(3)).slice(0,140))}`); ctx.setX(0,0n); }); }
}
function dump(label,obj,fields){
  console.log("=="+label+" 0x"+BigInt(obj).toString(16));
  for(const o of fields){ const a=BigInt(obj)+BigInt(o); console.log(" +0x"+o.toString(16)+" u32="+readU32(a)+" i32="+((readU32(a)??0)|0)+" u64=0x"+((readU64(a))??0n).toString(16)); }
}
let seq=0; let globalState=0n; let localState=0n;
for (const [label, va] of [["parseA",0x13617004n],["parseB",0x13617148n],["parseC",0x1361715cn],["parseD",0x13616ff4n],["jsonErr",0x1361a9acn]]) {
  runtime.runtime.registerFunctionOverride(base+va, async (ctx)=>{
    const n=++seq;
    const x0=ctx.getX(0), x1=ctx.getX(1), x2=ctx.getX(2);
    console.log(`[${n}] ${label} x0=0x${x0.toString(16)} x1=0x${x1.toString(16)} x2=0x${x2.toString(16)} lr=${resolveAddr(ctx.getX(30))}`);
    if(label==="parseA"){ globalState=x0; localState=x1; }
    if(label==="parseC"){
      console.log("  src head="+JSON.stringify(readC(x1).slice(0,60)));
      console.log("  src tail="+JSON.stringify(readC(x1+BigInt(Number(x2))-20n).slice(0,40)));
      dump("G before C", globalState, [0,8,0xc,0x10,0x18,0x20,0x28,0x30,0x38,0x40,0x48,0x50,0x60,0x68]);
      dump("L before C", localState, [0,8,0xc,0x10,0x18,0x20,0x28,0x30,0x38,0x40,0x48,0x50,0x60,0x68]);
    }
    if(label==="parseD"){
      dump("G at D", globalState, [0,8,0xc,0x10,0x18,0x20,0x28,0x30,0x38,0x40,0x48,0x50,0x58,0x60,0x68]);
      dump("L at D (x0)", x0, [0,8,0xc,0x10,0x18,0x20,0x28,0x30,0x38,0x40,0x48,0x50,0x58,0x60,0x68,0x70,0x78]);
    }
    if(label==="jsonErr"){
      dump("errObj", x0, [0,8,0x10,0x18,0x20,0x28,0x30,0x38]);
      console.log("  err str? "+JSON.stringify(readC(x0).slice(0,120)));
    }
    return false;
  });
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 5000000 }); console.log("ANDROID_MAIN_RETURNED"); }
catch(e){ console.log("ERR",e?.message); }
