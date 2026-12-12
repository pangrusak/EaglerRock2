import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
let swaps=0;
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
globalThis.OffscreenCanvas=OffscreenCanvas; globalThis.document={createElement:(t)=>{ if(t==="canvas") return new OffscreenCanvas(960,540); return {style:{},addEventListener(){},removeEventListener(){}}; }, body:{appendChild(){},removeChild(){}}, addEventListener(){}, removeEventListener(){}};
globalThis.window=globalThis; globalThis.requestAnimationFrame=(cb)=>setTimeout(()=>cb(Date.now()),16); globalThis.cancelAnimationFrame=clearTimeout;
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: (...a)=>{ const m=a.join(" "); if(/patch|appcmd|pthread_create|EGL|frame|first|looper|write_cmd/i.test(m)) console.log("[rt]",m.slice(0,300)); }, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
let pollCount=0; let workerApp=0n;
for (const [addr] of runtime.runtime.imports) {
  const name = runtime.runtime.importNames.get(addr) || "";
  if (name === "eglCreateWindowSurface"||name==="eglMakeCurrent"||name==="eglSwapBuffers") {
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[EGL]",name); if(name==="eglSwapBuffers"){ swaps++; console.log("FIRST_FRAME",swaps); throw new Error("FIRST_FRAME"); } return await orig(ctx); });
  }
  if (name === "__android_log_print") {
    let n=0; runtime.runtime.imports.set(addr, async (ctx)=>{ if(n++<200){ console.log("[LOG]",readC(ctx.getX(1)),"|",readC(ctx.getX(2)).slice(0,120)); } ctx.setX(0,0n); });
  }
  if (name === "ALooper_pollOnce" || name === "ALooper_pollAll") {
    runtime.runtime.imports.set(addr, async (ctx)=>{
      pollCount++;
      if (pollCount % 100 === 0) console.log("[poll]",name,"count="+pollCount);
      // return timeout (-3) so main loop can continue; occasionally return -1
      ctx.setX(0, -3n & 0xffffffffffffffffn);
    });
  }
  if (name === "AConfiguration_new" || name === "AConfiguration_fromAssetManager" || name === "AConfiguration_delete" || name === "AConfiguration_getLanguage" || name === "AConfiguration_getCountryCode") {
    // leave defaults
  }
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT] lr=0x"+ctx.getX(30).toString(16)); throw new Error("ABORT_HIT"); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
const launched = await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
console.log("launched status="+launched?.status+" native="+launched?.nativeHandle);
workerApp = 0x7021823480n; // from earlier
console.log("running worker start");
try{
  const r = await runtime.runtime.invokeGuest(0x7000000000n + 0x74b5a48n, { args:[workerApp], maxDispatches: 5000000 });
  console.log("worker returned", r);
} catch(e){
  if (String(e?.message||e).includes("FIRST_FRAME")) console.log("GOT FIRST FRAME");
  else console.log("ERR", (e?.message||String(e)).slice(0,400));
}
console.log("swaps="+swaps+" pollCount="+pollCount);
process.exit(swaps>0?0:2);
