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
console.log("[INIT] Constructors done.");

console.log("[INIT] Running JNI_OnLoad...");
await runtime.invokeJniOnLoad();
console.log("[INIT] JNI_OnLoad done. state=" + runtime.jniOnLoadState);

console.log("[INIT] Initializing GameActivity...");
await runtime.initializeGameActivity();
console.log("[INIT] GameActivity initialized.");

console.log("[INIT] Launching GameActivity...");
const launched = await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true });
console.log("[INIT] GameActivity launched. nativeCodeHandle=0x" + launched.nativeCodeHandle.toString(16));
const surfaceObj = launched.surface;
const surfaceHandle = surfaceObj.surface;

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
const makeCurrent = egl.makeCurrent(eglDisplay, eglSurface, eglSurface, eglContext);
console.log("[EGL] context=0x" + eglContext.toString(16) + " surface=0x" + eglSurface.toString(16) + " makeCurrent=" + makeCurrent);

// Read nativeCodeHandle + 0x98 to get the render function pointer
const nativeCodeHandle = launched.nativeCodeHandle;
const vtableEntryPtr = nativeCodeHandle + 0x98n;
const renderFnPtr = gm.readGuest(vtableEntryPtr, 8);
const renderFnAddr = new DataView(renderFnPtr.buffer).getBigUint64(0, true);
console.log("[VFUNC] nativeCodeHandle=0x" + nativeCodeHandle.toString(16));
console.log("[VFUNC] render fn ptr at 0x" + vtableEntryPtr.toString(16) + " = 0x" + renderFnAddr.toString(16));

// Also read nativeCodeHandle + 0x140
const obj140Ptr = gm.readGuest(nativeCodeHandle + 0x140n, 8);
const obj140 = new DataView(obj140Ptr.buffer).getBigUint64(0, true);
console.log("[VFUNC] obj+0x140 = 0x" + obj140.toString(16));

// Read nativeCodeHandle + 0xa0 (used in second code path)
const objA0Ptr = gm.readGuest(nativeCodeHandle + 0xa0n, 8);
const objA0 = new DataView(objA0Ptr.buffer).getBigUint64(0, true);
console.log("[VFUNC] obj+0xa0 = 0x" + objA0.toString(16));

// Call the render function
if (renderFnAddr !== 0n) {
  console.log("[RENDER] Calling render function at 0x" + renderFnAddr.toString(16) + " with this=0x" + nativeCodeHandle.toString(16));
  try {
    const result = await runtime.runtime.invokeGuest(renderFnAddr, {
      args: [nativeCodeHandle],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    console.log("[RENDER] Result: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason);
  } catch(e) {
    console.log("[RENDER] Error: " + e.message);
  }
} else {
  console.log("[RENDER] Render function pointer is NULL, cannot call");
}

// Also try calling onSurfaceRedrawNeededNative directly
const jni = runtime.jniRuntime;
const gaMethods = jni.registeredNatives.get("com/google/androidgamesdk/GameActivity");
const redrawMethod = gaMethods ? gaMethods.find(m => m.name === "onSurfaceRedrawNeededNative") : null;
if (redrawMethod) {
  console.log("[REDRAW] Calling onSurfaceRedrawNeededNative at 0x" + redrawMethod.address.toString(16));
  try {
    const result = await runtime.runtime.invokeGuest(redrawMethod.address, {
      args: [jni.jniEnvPointer, nativeCodeHandle, surfaceHandle],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    console.log("[REDRAW] Result: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason);
  } catch(e) {
    console.log("[REDRAW] Error: " + e.message);
  }
}

console.log("[DONE] presentCount=" + presentCount);
