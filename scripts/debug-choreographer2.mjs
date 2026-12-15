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
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: (l,m)=>{ if(m.includes("GA_LAUNCH")||m.includes("EGL")||m.includes("GLES")||m.includes("surface")||m.includes("render")) console.log("[guest]",m); }, maxGuestDispatches: 10000000, surfaceWidth:960, surfaceHeight:540 });

console.log("[INIT] Running library constructors...");
await runtime.initialize({ maxDispatchesPerInit: 500000, yieldOnInitBudget: true, maxConstructors: 100, tolerateErrors: true });
console.log("[INIT] Constructors done.");

console.log("[INIT] Running JNI_OnLoad...");
await runtime.invokeJniOnLoad();
console.log("[INIT] JNI_OnLoad done. state=" + runtime.jniOnLoadState);

console.log("[INIT] Initializing GameActivity...");
await runtime.initializeGameActivity();
console.log("[INIT] GameActivity initialized.");

console.log("[INIT] Launching GameActivity...");
const launched = await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true });
console.log("[INIT] GameActivity launched.");

// Set up EGL onPresent hook
let presentCount = 0;
const egl = runtime.androidEglRuntime;
egl.onPresent = (frame, surface) => {
  presentCount++;
  console.log("[PRESENT] eglSwapBuffers called #" + presentCount);
};
egl.onPresentationCommit = (frame, surface) => {
  console.log("[COMMIT] eglSwapBuffers commit #" + presentCount);
};

// EGL setup
const gm = runtime.guestMemory;
const eglDisplay = egl.getDisplay(0n);
console.log("[EGL] getDisplay -> 0x" + eglDisplay.toString(16));
const majorPtr = gm.allocateRuntime(4, 4);
const minorPtr = gm.allocateRuntime(4, 4);
egl.initialize(eglDisplay, majorPtr, minorPtr);
console.log("[EGL] initialize -> true");
const attribsPtr = gm.allocateRuntime(48, 4);
const configPtr = gm.allocateRuntime(8, 8);
const numConfigPtr = gm.allocateRuntime(4, 4);
const attribsData = new Int32Array([0x3024,8,0x3023,8,0x3022,8,0x3021,8,0x3025,24,0x3038,0]);
gm.writeGuest(attribsPtr, new Uint8Array(attribsData.buffer));
egl.chooseConfig(eglDisplay, attribsPtr, configPtr, 1, numConfigPtr);
const config = new DataView(gm.readGuest(configPtr, 8).buffer).getBigUint64(0, true);
console.log("[EGL] config = 0x" + config.toString(16));
const ctxAttribsPtr = gm.allocateRuntime(16, 4);
const ctxAttribsData = new Int32Array([0x3098,2,0x3038,0]);
gm.writeGuest(ctxAttribsPtr, new Uint8Array(ctxAttribsData.buffer));
const eglContext = egl.createContext(eglDisplay, config, 0n, ctxAttribsPtr);
console.log("[EGL] createContext -> 0x" + eglContext.toString(16));
const nativeWindowPtr = egl.windowRuntime.pointer;
const eglSurface = egl.createWindowSurface(eglDisplay, config, nativeWindowPtr, 0n);
console.log("[EGL] createWindowSurface -> 0x" + eglSurface.toString(16));
const makeCurrent = egl.makeCurrent(eglDisplay, eglSurface, eglSurface, eglContext);
console.log("[EGL] makeCurrent -> " + makeCurrent);

// Try calling onSurfaceRedrawNeededNative to trigger a render
const jni = runtime.jniRuntime;
const gaMethods = jni.registeredNatives.get("com/google/androidgamesdk/GameActivity");
const redrawMethod = gaMethods ? gaMethods.find(m => m.name === "onSurfaceRedrawNeededNative") : null;
console.log("[JNI] onSurfaceRedrawNeededNative:", redrawMethod ? "@0x" + redrawMethod.address.toString(16) : "NOT FOUND");

if (redrawMethod) {
  console.log("[JNI] Calling onSurfaceRedrawNeededNative...");
  try {
    const result = await runtime.runtime.invokeGuest(redrawMethod.address, {
      args: [jni.jniEnvPointer, launched.nativeCodeHandle, launched.surface],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    console.log("[JNI] onSurfaceRedrawNeededNative result: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned);
  } catch(e) {
    console.log("[JNI] onSurfaceRedrawNeededNative error: " + e.message);
  }
}

// Try calling the Choreographer callback directly
const base = 0x7000000000n;
const choreographerAddr = base + 0x74d87f4n;
console.log("[CHOREO] Attempting Choreographer callback at 0x" + choreographerAddr.toString(16));

// Create a dummy ChoreographerCallback native object
// We need x2 to point to an object with a function pointer at offset 0x20
const cbObjAddr = gm.allocateRuntime(0x40, 8);
// Write a dummy function pointer at offset 0x20 - point to eglSwapBuffers or similar
// Actually, let's just try calling with x0=jniEnv, x1=cbObj, x2=cbObj
try {
  const jniEnvPtr = jni.jniEnvPointer;
  console.log("[CHOREO] JNIEnv: 0x" + jniEnvPtr.toString(16) + " cbObj: 0x" + cbObjAddr.toString(16));
  const result = await runtime.runtime.invokeGuest(choreographerAddr, {
    args: [jniEnvPtr, cbObjAddr, cbObjAddr],
    threadId: 1n,
    maxDispatches: 100000,
    yieldOnBudget: true,
  });
  console.log("[CHOREO] Result: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason);
} catch(e) {
  console.log("[CHOREO] Error: " + e.message);
}

console.log("[DONE] presentCount=" + presentCount);
