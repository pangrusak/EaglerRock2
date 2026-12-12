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
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<4000;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
function resolveAddr(a){ const libs=runtime.librarySet?.libraries; if(!libs) return "0x"+a.toString(16); for(const [name,m] of libs){ const map=m.mapping; if(!map) continue; const start=BigInt(map.guestStart??0), end=BigInt(map.guestEnd??0), bias=BigInt(map.loadBias??0); if(a>=start&&a<end) return name+"+0x"+(a-bias).toString(16);} return "0x"+a.toString(16); }
function fmtStr(fmt, args){ let i=0,out=""; for(let j=0;j<fmt.length;j++){ if(fmt[j]!=="%"){out+=fmt[j];continue;} let k=j+1; while(k<fmt.length && "-+ #0".includes(fmt[k])) k++; while(k<fmt.length && /[0-9.*hlz]/.test(fmt[k])) {k++;} const c=fmt[k]; if(!c){out+=fmt.slice(j);break;} j=k; if(c=="%"){out+="%";continue;} const v=args[i++]??0n; if(c=="s") out+=readC(v); else if(c=="d"||c=="i") out+=String(BigInt.asIntN(64,v)); else if(c=="u") out+=String(BigInt.asUintN(64,v)); else if(c=="p") out+="0x"+BigInt.asUintN(64,v).toString(16); else if(c=="c") out+=String.fromCharCode(Number(v&0xffn)); else if(c=="z") { /*size_t, next char likely u*/ out+=String(BigInt.asUintN(64,v)); } else out+="%"+c; } return out; }

const base=0x7000000000n;
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "__android_log_print") {
    let n=0; runtime.runtime.imports.set(addr, async (ctx)=>{ const tag=readC(ctx.getX(1)); const fmt=readC(ctx.getX(2)); const msg=fmtStr(fmt,[ctx.getX(3),ctx.getX(4),ctx.getX(5),ctx.getX(6),ctx.getX(7),ctx.getX(8)]); if(n++<300) console.log(`[LOG ${tag}] ${msg}`); ctx.setX(0,0n); });
  }
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT]"); throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
}

// hook fatal/message formatting function 0x133ef648 (va in libminecraftpe)
// signature-ish from disasm: x0=dest?, x1=size, x2=fmt, then varargs in x3-x7 + stack
runtime.runtime.imports.set(base+0x133ef648n, async (ctx)=>{
  const dst=ctx.getX(0); const size=ctx.getX(1); const fmt=readC(ctx.getX(2));
  const args=[ctx.getX(3),ctx.getX(4),ctx.getX(5),ctx.getX(6),ctx.getX(7)];
  // also read stack args
  const sp=ctx.getX(31);
  for(let i=0;i<8;i++){ try{ const off=runtime.guestMemory.guestToOffset(sp+BigInt(i*8),8); args.push(new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true)); }catch{} }
  console.log("[FMT648] fmt="+JSON.stringify(fmt));
  console.log("[FMT648] msg="+JSON.stringify(fmtStr(fmt,args).slice(0,500)));
  console.log("[FMT648] lr="+resolveAddr(ctx.getX(30)));
  // call original? we don't have easy trampoline; emulate as snprintf-like into dst
  const msg=fmtStr(fmt,args);
  try {
    const bytes = Buffer.from(msg, "utf8");
    const n = Math.min(bytes.length, Math.max(0, Number(size)-1));
    const off = runtime.guestMemory.guestToOffset(dst, n+1);
    const mem = new Uint8Array(runtime.guestMemory.memory.buffer);
    for(let i=0;i<n;i++) mem[off+i]=bytes[i];
    mem[off+n]=0;
    ctx.setX(0, BigInt(bytes.length));
  } catch(e) { console.log("[FMT648] write failed", e?.message); ctx.setX(0,0n); }
});

await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 2000000 }); }
catch(e){ console.log("ERR",e?.message); }
