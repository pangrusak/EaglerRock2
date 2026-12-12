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
const base=0x7000000000n;
function resolveAddr(a){ const libs=runtime.librarySet?.libraries; if(!libs) return "0x"+a.toString(16); for(const [name,m] of libs){ const map=m.mapping; if(!map) continue; const start=BigInt(map.guestStart??0), end=BigInt(map.guestEnd??0), bias=BigInt(map.loadBias??0); if(a>=start&&a<end) return name+"+0x"+(a-bias).toString(16);} return "0x"+a.toString(16); }
let logs=0;
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT] lr="+resolveAddr(ctx.getX(30))); let cur=ctx.getX(29); for(let i=0;i<16;i++){ try{ const off=runtime.guestMemory.guestToOffset(cur,16); const dv=new DataView(runtime.guestMemory.memory.buffer); const fp=dv.getBigUint64(off,true); const lr=dv.getBigUint64(off+8,true); console.log(" frame["+i+"] "+resolveAddr(lr)); if(fp===0n||fp<=cur) break; cur=fp; }catch{break;} } throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
  if (name === "__android_log_print") {
    const orig = runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const prio=Number(ctx.getX(0)); const tag=readC(ctx.getX(1)); const fmt=readC(ctx.getX(2));
      const msg = (()=>{ try { // minimal format for %s
        let i=3,out=""; for(let j=0;j<fmt.length;j++){ if(fmt[j]!=="%"){out+=fmt[j];continue;} let k=j+1; while(k<fmt.length&&"-+ #0".includes(fmt[k]))k++; while(k<fmt.length&&/[0-9.*]/.test(fmt[k]))k++; while(k<fmt.length&&"hlz".includes(fmt[k]))k++; const c=fmt[k]; if(!c){out+=fmt.slice(j);break;} j=k; if(c=="%"){out+="%";continue;} const v=ctx.getX(i++); if(c=="s") out+=readC(v); else if(c=="d"||c=="i") out+=String(BigInt.asIntN(64,v)); else if(c=="p") out+="0x"+BigInt.asUintN(64,v).toString(16); else if(c=="u") out+=String(BigInt.asUintN(64,v)); else out+="%"+c; } return out; }catch{return fmt;}
      })();
      if (logs++ < 300) console.log(`[LOG${prio} ${tag}] ${msg}`);
      if ((tag==="Minecraft" && fmt==="%s\n") || prio>=6) console.log("  x3="+JSON.stringify(readC(ctx.getX(3)).slice(0,240)));
      return await orig(ctx);
    });
  }
}
runtime.runtime.registerFunctionOverride(base+0x13616ff4n, async (ctx)=>{ console.log("[parseD] +0xc="+new DataView(runtime.guestMemory.memory.buffer).getUint32(runtime.guestMemory.guestToOffset(ctx.getX(0)+0xcn,4),true)+" obj=0x"+ctx.getX(0).toString(16)); return false; });
for (const n of ["eglCreateWindowSurface","eglMakeCurrent","eglSwapBuffers"]) {
  for (const [addr,name] of runtime.runtime.importNames.entries()) if(name===n){ const orig=runtime.runtime.imports.get(addr); runtime.runtime.imports.set(addr, async(ctx)=>{ console.log("[EGL]",n); return await orig(ctx); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 5000000 }); console.log("ANDROID_MAIN_RETURNED"); }
catch(e){ console.log("ERR",e?.message); console.log(e?.stack?.split("\n").slice(0,6).join("\n")); }
