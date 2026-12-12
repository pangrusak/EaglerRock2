import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
class GL{ isContextLost(){return false;} flush(){} getParameter(p){ if(p===0x1F02) return "WebGL2"; return 0;} getExtension(){return null;}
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
globalThis.OffscreenCanvas=OffscreenCanvas; globalThis.window=globalThis; globalThis.document={createElement:(t)=>new OffscreenCanvas(960,540), body:{appendChild(){},removeChild(){}}, addEventListener(){}, removeEventListener(){}}; globalThis.requestAnimationFrame=(cb)=>setTimeout(()=>cb(Date.now()),16);
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<2000;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
function resolveAddr(a){ const libs=runtime.librarySet?.libraries; if(!libs) return "0x"+a.toString(16); for(const [name,m] of libs){ const map=m.mapping; if(!map) continue; const start=BigInt(map.guestStart??0), end=BigInt(map.guestEnd??0), bias=BigInt(map.loadBias??0); if(a>=start&&a<end) return name+"+0x"+(a-bias).toString(16);} return "0x"+a.toString(16); }
function fmtStr(fmt, args){ let i=0,out=""; for(let j=0;j<fmt.length;j++){ if(fmt[j]!=="%"){out+=fmt[j];continue;} let k=j+1; while(k<fmt.length && "-+ #0".includes(fmt[k])) k++; while(k<fmt.length && /[0-9.*]/.test(fmt[k])) k++; if(k<fmt.length && "zlh".includes(fmt[k])) k++; if(k<fmt.length && "lh".includes(fmt[k])) k++; const c=fmt[k]; if(!c){out+=fmt.slice(j);break;} j=k; if(c=="%"){out+="%";continue;} const v=args[i++]??0n; if(c=="s") out+=readC(v); else if(c=="d"||c=="i") out+=String(BigInt.asIntN(64,v)); else if(c=="u") out+=String(BigInt.asUintN(64,v)); else if(c=="p") out+="0x"+BigInt.asUintN(64,v).toString(16); else if(c=="z"||c=="l") { /*handled*/ out+="%"+c; } else out+="%"+c; } return out; }
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "__android_log_print") {
    let n=0; runtime.runtime.imports.set(addr, async (ctx)=>{
      const tag=readC(ctx.getX(1)); const fmt=readC(ctx.getX(2)); const msg=fmtStr(fmt,[ctx.getX(3),ctx.getX(4),ctx.getX(5),ctx.getX(6),ctx.getX(7),ctx.getX(8)]);
      if(n++<400) console.log(`[LOG${ctx.getX(0)} ${tag}] ${msg}`);
      ctx.setX(0,0n);
    });
  }
  if (name === "AAssetManager_open") {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const pathArg=readC(ctx.getX(1));
      if (pathArg === "assets/bootstrap.json") {
        // serve a richer bootstrap
        const bootstrap = JSON.stringify({profile:{default_verbosity:"default",category_verbosity:{"Main Loop":"default"}},logging:{enabled:false},bootstrap:{}}) + "\n";
        const bytes = new TextEncoder().encode(bootstrap);
        const ptr = BigInt(runtime.guestMemory.allocateRuntime(bytes.byteLength + 1, 16));
        runtime.guestMemory.writeGuest(ptr, bytes);
        // store as fake asset by using normal open path? easier: monkeypatch by writing to a temp location via fs overlay
        console.log("[A] bootstrap override bytes="+bytes.byteLength);
        // fall back to original but we need to override content; easiest is to patch the read
      }
      return await orig(ctx);
    });
  }
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT] lr="+resolveAddr(ctx.getX(30))); let cur=ctx.getX(29); for(let i=0;i<12;i++){ const fp=readU64(cur); const lr=readU64(cur+8n); if(fp===null||lr===null) break; console.log(" frame["+i+"] "+resolveAddr(lr)); if(fp===0n||fp<=cur) break; cur=fp;} throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
  if (name==="eglCreateWindowSurface"||name==="eglMakeCurrent"||name==="eglSwapBuffers") {
    const orig=runtime.runtime.imports.get(addr); runtime.runtime.imports.set(addr, async(ctx)=>{ console.log("[EGL]",name); return await orig(ctx); });
  }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
try{ await runtime.runtime.invokeGuest(0x7000000000n+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 2000000 }); console.log("returned"); }
catch(e){ console.log("ERR",e?.message); }
