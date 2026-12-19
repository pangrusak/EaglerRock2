import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

class GL{ isContextLost(){return false;} flush(){} getParameter(){return 0;} getExtension(){return null;} createShader(){return 1} shaderSource(){} compileShader(){} getShaderParameter(){return true} getShaderInfoLog(){return ""} createProgram(){return 2} attachShader(){} linkProgram(){} getProgramParameter(){return true} getProgramInfoLog(){return ""} useProgram(){} getAttribLocation(){return 0} getUniformLocation(){return {}} enableVertexAttribArray(){} vertexAttribPointer(){} createBuffer(){return 3} bindBuffer(){} bufferData(){} bufferSubData(){} createTexture(){return 4} bindTexture(){} texParameteri(){} texImage2D(){} texSubImage2D(){} activeTexture(){} pixelStorei(){} createFramebuffer(){return 5} bindFramebuffer(){} framebufferTexture2D(){} checkFramebufferStatus(){return 36053} viewport(){} clearColor(){} clear(){} enable(){} disable(){} blendFunc(){} depthFunc(){} depthMask(){} cullFace(){} frontFace(){} drawArrays(){} drawElements(){} scissor(){} getError(){return 0} createVertexArray(){return 6} bindVertexArray(){} uniform1i(){} uniform1f(){} uniform2f(){} uniform3f(){} uniform4f(){} uniformMatrix4fv(){} deleteShader(){} deleteProgram(){} deleteBuffer(){} deleteTexture(){} deleteFramebuffer(){} deleteVertexArray(){} drawBuffers(){} readBuffer(){} getShaderPrecisionFormat(){return {precision:23,rangeMin:127,rangeMax:127};} getContextAttributes(){return {alpha:true};}}
class OffscreenCanvas{ constructor(w,h){this.width=w; this.height=h; this._gl=new GL(); } getContext(t){ return t==="webgl2"?this._gl:null; } transferToImageBitmap(){ return {close(){}}; } addEventListener(){} removeEventListener(){} }
globalThis.OffscreenCanvas=OffscreenCanvas; globalThis.window=globalThis; globalThis.document={createElement:(t)=>new OffscreenCanvas(960,540), body:{appendChild(){},removeChild(){}}, addEventListener(){}, removeEventListener(){}, hidden:false, hasFocus:()=>true}; globalThis.addEventListener=()=>{}; globalThis.removeEventListener=()=>{};

const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 10000000, surfaceWidth:960, surfaceHeight:540 });

console.log("[INIT] Running library constructors...");
await runtime.initialize({ maxDispatchesPerInit: 500000, yieldOnInitBudget: true, maxConstructors: 100, tolerateErrors: true });
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();

// Hook EGL onPresent to detect FIRST_FRAME_PRESENTED from the game's render loop
const egl = runtime.androidEglRuntime;
let presentCount = 0;
let firstFramePresented = false;
egl.onPresent = (frame, surface) => {
  presentCount++;
  if (!firstFramePresented) {
    firstFramePresented = true;
    console.log("[SUCCESS] FIRST_FRAME_PRESENTED (present #" + presentCount + ")");
  } else {
    console.log("[PRESENT] eglSwapBuffers called #" + presentCount);
  }
};

// Register C++ exception overrides (including the crash site at 0x7015660ad8)
if (runtime.bionicCxxAbiImports) {
  console.log("[CXX] Registering C++ exception overrides...");
  runtime.bionicCxxAbiImports.registerCxxExceptionOverrides({
    "__cxa_throw": "0x701566c088",
    // Crash site at 0x7015660ad8 - likely __cxa_begin_catch or similar
    "0x7015660ad8": "0x7015660ad8",
  });
}

// Also register directly on runtime
const crashAddr = 0x7015660ad8n;
let crashHits = 0;
runtime.runtime.registerFunctionOverride(crashAddr, async (ctx) => {
  crashHits++;
  if (crashHits <= 5) {
    console.log("[CRASH_OVERRIDE] Hit at 0x" + crashAddr.toString(16) + " lr=0x" + ctx.getX(30).toString(16) + " sp=0x" + ctx.getSp().toString(16) + " x0=0x" + ctx.getX(0).toString(16) + " x1=0x" + ctx.getX(1).toString(16));
  }
  // Return 0 to continue
  ctx.setX(0, 0n);
  return { continue: false };
});
console.log("[CRASH_OVERRIDE] Registered at 0x" + crashAddr.toString(16));

console.log("[LAUNCH] Launching GameActivity...");
await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true, options: { emulateAppCommands: false } });
console.log("[LAUNCH] GameActivity launched.");

// GameActivity's worker thread runs android_main itself; drive it through the scheduler
console.log("[SCHEDULER] Running android_main in GameActivity worker via scheduler...");
let pump = 0;
while (!firstFramePresented && pump < 100) {
  const sched = await runtime.runScheduler({ 
    timeSlice: 5000, 
    maxTotalDispatches: 250000, 
    stepEvents: false,
    onDispatch: (ev) => {
      if (ev.type === "bad-pc-resync" || ev.type === "unmapped-pc") {
        let where = "?";
        try {
          const pc = BigInt(ev.pc);
          const m = runtime.guestMemory.mappings.find(x => pc >= x.guestStart && pc < x.guestEnd);
          where = m ? m.name + " [" + "0x" + m.guestStart.toString(16) + "+0x" + m.size.toString(16) + "]" : "none";
        } catch (e) { where = "err " + e.message; }
        if (!globalThis.__badPcLogged) globalThis.__badPcLogged = new Set();
        const key = ev.type + ":" + String(ev.pc);
        if (!globalThis.__badPcLogged.has(key)) {
          globalThis.__badPcLogged.add(key);
          console.log("[DISPATCH] " + ev.type + " pc=0x" + BigInt(ev.pc).toString(16) + " map=" + where
            + " x0=0x" + BigInt(ev.x0 ?? 0n).toString(16) + " x1=0x" + BigInt(ev.x1 ?? 0n).toString(16)
            + " x2=0x" + BigInt(ev.x2 ?? 0n).toString(16) + " x19=0x" + BigInt(ev.x19 ?? 0n).toString(16)
            + " lr=0x" + BigInt(ev.lr ?? 0n).toString(16) + " sp=0x" + BigInt(ev.sp ?? 0n).toString(16));
        }
      }
    } 
  });
  pump++;
  if (pump <= 20 || pump % 10 === 0) console.log("[SCHEDULER] #" + pump + ": totalDispatches=" + sched.totalDispatches + " threadsRemaining=" + sched.threadsRemaining + " frames=" + presentCount);
  if (sched.totalDispatches === 0 && sched.threadsRemaining === 0) break;
  await new Promise(r => setTimeout(r, 0));
}

if (firstFramePresented) {
  console.log("SUCCESS: Native FIRST_FRAME_PRESENTED achieved from game render loop");
} else {
  console.log("FIRST_FRAME_PRESENTED not reached (threads exhausted after " + pump + " scheduler slices)");
}