import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

class GL{ isContextLost(){return false;} flush(){} getParameter(){return 0;} getExtension(){return null;} createShader(){return 1} shaderSource(){} compileShader(){} getShaderParameter(){return true} getShaderInfoLog(){return""} createProgram(){return 2} attachShader(){} linkProgram(){} getProgramParameter(){return true} getProgramInfoLog(){return""} useProgram(){} getAttribLocation(){return 0} getUniformLocation(){return {}} enableVertexAttribArray(){} vertexAttribPointer(){} createBuffer(){return 3} bindBuffer(){} bufferData(){} bufferSubData(){} createTexture(){return 4} bindTexture(){} texParameteri(){} texImage2D(){} texSubImage2D(){} activeTexture(){} pixelStorei(){} createFramebuffer(){return 5} bindFramebuffer(){} framebufferTexture2D(){} checkFramebufferStatus(){return 36053} viewport(){} clearColor(){} clear(){} enable(){} disable(){} blendFunc(){} depthFunc(){} depthMask(){} cullFace(){} frontFace(){} drawArrays(){} drawElements(){} scissor(){} getError(){return 0} createVertexArray(){return 6} bindVertexArray(){} uniform1i(){} uniform1f(){} uniform2f(){} uniform3f(){} uniform4f(){} uniformMatrix4fv(){} deleteShader(){} deleteProgram(){} deleteBuffer(){} deleteTexture(){} deleteFramebuffer(){} deleteVertexArray(){} drawBuffers(){} readBuffer(){} getShaderPrecisionFormat(){return {precision:23,rangeMin:127,rangeMax:127};} getContextAttributes(){return {alpha:true};}}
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
const launched = await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true });
const nativeCodeHandle = launched.nativeCodeHandle;
const gm = runtime.guestMemory;

// Set up EGL onPresent hook
let presentCount = 0;
const egl = runtime.androidEglRuntime;
egl.onPresent = (frame, surface) => {
  presentCount++;
  console.log("[PRESENT] eglSwapBuffers called #" + presentCount);
};
egl.onPresentationCommit = (frame, surface) => {
  console.log("[COMMIT] eglSwapBuffers commit");
};

// EGL setup
const eglDisplay = egl.getDisplay(0n);
const majorPtr = gm.allocateRuntime(4, 4);
const minorPtr = gm.allocateRuntime(4, 4);
egl.initialize(eglDisplay, majorPtr, minorPtr);
const attribsPtr = gm.allocateRuntime(48, 4);
const configPtr = gm.allocateRuntime(8, 8);
const numConfigPtr = gm.allocateRuntime(4, 4);
const attribsData = new Int32Array([0x3024,8,0x3023,8,0x3022,8,0x3021,8,0x3025,24,0x3038,0]);
gm.writeGuest(attribsPtr, new Uint8Array(attribsData.buffer));
egl.chooseConfig(eglDisplay, attribsPtr, configPtr, 1, numConfigPtr);
const config = new DataView(gm.readGuest(configPtr, 8).buffer).getBigUint64(0, true);
const ctxAttribsPtr = gm.allocateRuntime(16, 4);
const ctxAttribsData = new Int32Array([0x3098,2,0x3038,0]);
gm.writeGuest(ctxAttribsPtr, new Uint8Array(ctxAttribsData.buffer));
const eglContext = egl.createContext(eglDisplay, config, 0n, ctxAttribsPtr);
const nativeWindowPtr = egl.windowRuntime.pointer;
const eglSurface = egl.createWindowSurface(eglDisplay, config, nativeWindowPtr, 0n);
egl.makeCurrent(eglDisplay, eglSurface, eglSurface, eglContext);
console.log("[EGL] Ready");

// Try calling 0x700d9f2ca4 - called from onSurfaceRedrawNeededNative with ANativeWindow ptr
const addr = 0x700d9f2ca4n;
console.log("\n[TRY] Calling 0x" + addr.toString(16) + " with this=0x" + nativeCodeHandle.toString(16) + " window=0x" + nativeWindowPtr.toString(16));
try {
  const prevCount = presentCount;
  const result = await runtime.runtime.invokeGuest(addr, {
    args: [nativeCodeHandle, nativeWindowPtr],
    threadId: 1n,
    maxDispatches: 500000,
    yieldOnBudget: true,
  });
  const newPresents = presentCount - prevCount;
  console.log("[RESULT] x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason + " newPresents=" + newPresents);
} catch(e) {
  console.log("[ERROR] " + e.message);
}

// Also try with just window ptr
console.log("\n[TRY] Calling 0x" + addr.toString(16) + " with window=0x" + nativeWindowPtr.toString(16));
try {
  const prevCount = presentCount;
  const result = await runtime.runtime.invokeGuest(addr, {
    args: [nativeWindowPtr],
    threadId: 1n,
    maxDispatches: 500000,
    yieldOnBudget: true,
  });
  const newPresents = presentCount - prevCount;
  console.log("[RESULT] x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason + " newPresents=" + newPresents);
} catch(e) {
  console.log("[ERROR] " + e.message);
}

// Try android_main
const base = 0x7000000000n;
const androidMainAddr = base + 0x7ba0594n;
console.log("\n[TRY] Calling android_main at 0x" + androidMainAddr.toString(16));
// Build minimal android_app struct
const appPtr = gm.allocateRuntime(0x200, 8);
// Write some minimal fields
// android_app struct fields: userData, onAppCmd, onInputEvent, activity, savedState, savedStateSize, looper, inputQueue, window, contentRect, state, destroyRequested, ...
// We need at least: activity, window
// x0 = app pointer
// Actually, let's look at what android_main expects
// In Android NativeActivity, ANativeActivity_onCreate creates android_app and calls android_main(app)
// The android_app struct has: activity at offset 0x80 (approx), window at offset 0x58 (approx)

// Let's try setting up the app struct
try {
  // Write activity handle at some offset
  const activityHandle = launched.surface ? 0n : 0n; // we don't have activity handle easily
  
  const prevCount = presentCount;
  const result = await runtime.runtime.invokeGuest(androidMainAddr, {
    args: [appPtr],
    threadId: 1n,
    maxDispatches: 5000000,
    yieldOnBudget: true,
    onDispatch: (d) => { 
      if ((d.dispatches % 1000000) === 0) {
        console.log("[AM] dispatches=" + d.dispatches + " pc=0x" + d.pc.toString(16));
      }
    },
  });
  const newPresents = presentCount - prevCount;
  console.log("[AM RESULT] x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason + " newPresents=" + newPresents);
} catch(e) {
  console.log("[AM ERROR] " + e.message);
}

console.log("\n[DONE] total presentCount=" + presentCount);
