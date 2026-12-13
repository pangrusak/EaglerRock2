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
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const base=0x7000000000n;
function dump(name,p, len=0x70){ console.log("=="+name+" @0x"+BigInt(p).toString(16)); for(let o=0;o<len;o+=8){ const a=BigInt(p)+BigInt(o); console.log(" +"+o.toString(16)+" u32="+readU32(a)+" u64=0x"+((readU64(a))??0n).toString(16)); } }
function walkStack(ctx, label){
  try{
    let fp=ctx.getX(29); const out=[label+" pc=0x"+ctx.getPc().toString(16)+" lr=0x"+ctx.getX(30).toString(16)+" fp=0x"+fp.toString(16)];
    for(let i=0;i<24 && fp; i++){
      const prev=readU64(fp); const lr=readU64(fp+8n);
      out.push("  frame"+i+" fp=0x"+fp.toString(16)+" prev=0x"+(prev??0n).toString(16)+" lr=0x"+(lr??0n).toString(16));
      if(!prev||prev===fp) break; fp=prev;
    }
    console.log(out.join("\n"));
  }catch(e){ console.log(label+" walk err "+e?.message); }
}
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_HIT_IMPORT]"); walkStack(ctx,"abort"); throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG_ARG]", JSON.stringify(readC(ctx.getX(0))), "lr=0x"+ctx.getX(30).toString(16)); ctx.setX(0,0n); }); }
  if (name === "__cxa_throw") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[CXA_THROW] x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); const orig=runtime.runtime.imports.get(addr); return await orig(ctx); }); }
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ const fmt=String(readC(ctx.getX(2))); console.log("[LOG] prio="+ctx.getX(0)+" tag="+JSON.stringify(readC(ctx.getX(1)).slice(0,60))+" fmt="+JSON.stringify(fmt.slice(0,200))+" args x3="+JSON.stringify(readC(ctx.getX(3)).slice(0,120))+" lr=0x"+ctx.getX(30).toString(16)); ctx.setX(0,0n); }); }
}
let gObj=0n;
runtime.runtime.registerFunctionOverride(base+0x13617004n, async (ctx)=>{ gObj=ctx.getX(0); return false; });
let inParseC=false; let events=[]; let parseCArgs=null;
runtime.runtime.registerFunctionOverride(base+0x1361715cn, async (ctx)=>{
  parseCArgs={g:ctx.getX(0),src:ctx.getX(1),len:ctx.getX(2)};
  inParseC=true; events=[];
  console.log("[parseC enter] g=0x"+parseCArgs.g.toString(16)+" src=0x"+parseCArgs.src.toString(16)+" len="+parseCArgs.len);
  dump("G", parseCArgs.g);
  return false;
});
runtime.runtime.registerFunctionOverride(base+0x13616ff4n, async (ctx)=>{ console.log("[parseD] obj+0xc="+readU32(ctx.getX(0)+0xcn)+" obj+0x50="+readU32(ctx.getX(0)+0x50n)); return false; });
runtime.runtime.registerFunctionOverride(base+0x1361a9acn, async (ctx)=>{ console.log("[jsonErr] x0=0x"+ctx.getX(0).toString(16)); if(inParseC){ console.log(" events(last20):"); for(const e of events.slice(-20)) console.log("  "+e); inParseC=false; } return false; });
const origInvoke = runtime.runtime.invokeGuest.bind(runtime.runtime);
// hook onDispatch by wrapping invokeGuest? not exposed. Instead use registerFunctionOverride on common callees.
for (const name of ["__emutls_get_address","malloc","free","realloc","memcpy","memmove","memset","strlen","strcmp","__stack_chk_fail"]) {
  for (const [addr,n] of runtime.runtime.importNames.entries()) if(n===name){
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{
      if(inParseC && events.length<200) events.push(name+" x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16));
      return await orig(ctx);
    });
  }
}
// also observe internal calls by overriding known targets? parseA,B,D already. also 0x136224ac (called inside parseC)
runtime.runtime.registerFunctionOverride(base+0x13617c84n, async (ctx)=>{ if(inParseC) events.push("sub_13617c84 x0=0x"+ctx.getX(0).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x136f7dccn, async (ctx)=>{ if(inParseC) events.push("sub_136f7dcc(ret?) x0=0x"+ctx.getX(0).toString(16)); return false; });
let cnt224=0;
runtime.runtime.registerFunctionOverride(base+0x136224acn, async (ctx)=>{ cnt224++; if(cnt224<=15||cnt224%100===0) console.log("sub_136224ac #"+cnt224+" lr=0x"+ctx.getX(30).toString(16)+" x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16)); return false; });
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 5000000 }); console.log("ANDROID_MAIN_RETURNED"); }
catch(e){ console.log("ERR",e?.message); console.log("inParseC="+inParseC+" events="+events.length); for(const e of events.slice(-30)) console.log("  "+e); console.log(e?.stack?.split("\n").slice(0,3).join("\n")); }
