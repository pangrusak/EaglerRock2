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
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: (l,m)=>{ if(m.includes("GA_LAUNCH")||m.includes("EGL")||m.includes("GLES")||m.includes("surface")||m.includes("render")||m.includes("swapBuffers")||m.includes("present")) console.log("[guest]",m); }, maxGuestDispatches: 10000000, surfaceWidth:960, surfaceHeight:540 });

console.log("[INIT] Running library constructors...");
await runtime.initialize({ maxDispatchesPerInit: 500000, yieldOnInitBudget: true, maxConstructors: 100, tolerateErrors: true });
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
console.log("[INIT] Launching GameActivity...");
const launched = await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true });
const nativeCodeHandle = launched.nativeCodeHandle;
const gm = runtime.guestMemory;
const surfaceObj = launched.surface;
const surfaceHandle = surfaceObj.surface;

console.log("[GA] nativeCodeHandle=0x" + nativeCodeHandle.toString(16));
console.log("[GA] surfaceHandle=0x" + surfaceHandle.toString(16));

// Check what's at surfaceHandle + 0x140
try {
  const surf140 = gm.readGuest(surfaceHandle + 0x140n, 8);
  const surf140val = new DataView(surf140.buffer).getBigUint64(0, true);
  console.log("[GA] surface+0x140 = 0x" + surf140val.toString(16));
} catch(e) {
  console.log("[GA] surface+0x140 read error: " + e.message);
}

// Check what's at nativeCodeHandle + 0x10 (used by onSurfaceCreatedNative)
try {
  const obj10 = gm.readGuest(nativeCodeHandle + 0x10n, 8);
  const obj10val = new DataView(obj10.buffer).getBigUint64(0, true);
  console.log("[GA] obj+0x10 = 0x" + obj10val.toString(16));
} catch(e) {
  console.log("[GA] obj+0x10 read error: " + e.message);
}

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

// Do NOT create our own EGL context - let Minecraft do it through onSurfaceCreatedNative
console.log("[EGL] Skipping manual EGL setup - letting Minecraft create its own");

// Call onSurfaceCreatedNative to let Minecraft set up EGL
const jni = runtime.jniRuntime;
const gaMethods = jni.registeredNatives.get("com/google/androidgamesdk/GameActivity");
const createMethod = gaMethods ? gaMethods.find(m => m.name === "onSurfaceCreatedNative") : null;
if (createMethod) {
  console.log("[JNI] Calling onSurfaceCreatedNative at 0x" + createMethod.address.toString(16));
  try {
    const result = await runtime.runtime.invokeGuest(createMethod.address, {
      args: [jni.jniEnvPointer, nativeCodeHandle, surfaceHandle],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    console.log("[JNI] onSurfaceCreatedNative result: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason);
  } catch(e) {
    console.log("[JNI] onSurfaceCreatedNative error: " + e.message);
  }
}

// Check surface+0x140 again after onSurfaceCreatedNative
try {
  const surf140 = gm.readGuest(surfaceHandle + 0x140n, 8);
  const surf140val = new DataView(surf140.buffer).getBigUint64(0, true);
  console.log("[GA] surface+0x140 after create = 0x" + surf140val.toString(16));
} catch(e) {
  console.log("[GA] surface+0x140 read error after create: " + e.message);
}

// Now try onSurfaceRedrawNeededNative to trigger a render
const redrawMethod = gaMethods ? gaMethods.find(m => m.name === "onSurfaceRedrawNeededNative") : null;
if (redrawMethod) {
  console.log("[JNI] Calling onSurfaceRedrawNeededNative at 0x" + redrawMethod.address.toString(16));
  try {
    const prevCount = presentCount;
    const result = await runtime.runtime.invokeGuest(redrawMethod.address, {
      args: [jni.jniEnvPointer, nativeCodeHandle, surfaceHandle],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    const newPresents = presentCount - prevCount;
    console.log("[JNI] onSurfaceRedrawNeededNative result: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason + " newPresents=" + newPresents);
  } catch(e) {
    console.log("[JNI] onSurfaceRedrawNeededNative error: " + e.message);
  }
}

console.log("[DONE] total presentCount=" + presentCount);
