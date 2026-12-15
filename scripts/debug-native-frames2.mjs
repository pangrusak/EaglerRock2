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
console.log("[INIT] Launching GameActivity...");
const launched = await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true });
const nativeCodeHandle = launched.nativeCodeHandle;
const gm = runtime.guestMemory;
const surfaceObj = launched.surface;
const surfaceHandle = surfaceObj.surface;

console.log("[GA] nativeCodeHandle=0x" + nativeCodeHandle.toString(16));
console.log("[GA] surfaceHandle=0x" + surfaceHandle.toString(16));

// Map memory at surface + 0x140 so Minecraft can read native window pointer
const mapAddr = surfaceHandle & ~0xfn; // align down to 16
const mapSize = 0x148 + 0x10; // enough to cover surface + 0x140 + 8
try {
  gm.mapRegion({
    guestAddress: mapAddr,
    size: mapSize,
    permissions: "rw",
    zeroFill: true,
    alignment: 16,
    name: "surface-ext"
  });
  console.log("[MAP] Mapped 0x" + mapAddr.toString(16) + " size=0x" + mapSize.toString(16));
} catch(e) {
  console.log("[MAP] Map error: " + e.message);
}

// Write ANativeWindow pointer at surface + 0x140
const nativeWindowPtr = egl.windowRuntime.pointer; // from EGL runtime
const put64 = (addr, val) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(val)), true); gm.writeGuest(addr, b); };
put64(surfaceHandle + 0x140n, nativeWindowPtr);
console.log("[WIN] Wrote nativeWindowPtr=0x" + nativeWindowPtr.toString(16) + " at surface+0x140");

// Verify read back
try {
  const check = gm.readGuest(surfaceHandle + 0x140n, 8);
  const val = new DataView(check.buffer).getBigUint64(0, true);
  console.log("[WIN] Read back: 0x" + val.toString(16));
} catch(e) {
  console.log("[WIN] Read back error: " + e.message);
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

// EGL setup (do this BEFORE onSurfaceCreatedNative so Minecraft's EGL calls use our runtime)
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
const nwp = egl.windowRuntime.pointer;
const eglSurface = egl.createWindowSurface(eglDisplay, config, nwp, 0n);
egl.makeCurrent(eglDisplay, eglSurface, eglSurface, eglContext);
console.log("[EGL] Ready context=0x" + eglContext.toString(16) + " surface=0x" + eglSurface.toString(16));

// Call onSurfaceCreatedNative
const jni = runtime.jniRuntime;
const gaMethods = jni.registeredNatives.get("com/google/androidgamesdk/GameActivity");
const createMethod = gaMethods ? gaMethods.find(m => m.name === "onSurfaceCreatedNative") : null;
if (createMethod) {
  console.log("[JNI] Calling onSurfaceCreatedNative at 0x" + createMethod.address.toString(16));
  try {
    const prevCount = presentCount;
    const result = await runtime.runtime.invokeGuest(createMethod.address, {
      args: [jni.jniEnvPointer, nativeCodeHandle, surfaceHandle],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    const newPresents = presentCount - prevCount;
    console.log("[JNI] onSurfaceCreatedNative: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " newPresents=" + newPresents);
  } catch(e) {
    console.log("[JNI] onSurfaceCreatedNative error: " + e.message);
  }
}

// Call onSurfaceChangedNative
const changeMethod = gaMethods ? gaMethods.find(m => m.name === "onSurfaceChangedNative") : null;
if (changeMethod) {
  console.log("[JNI] Calling onSurfaceChangedNative at 0x" + changeMethod.address.toString(16));
  try {
    const prevCount = presentCount;
    const result = await runtime.runtime.invokeGuest(changeMethod.address, {
      args: [jni.jniEnvPointer, nativeCodeHandle, surfaceHandle, 960n, 540n],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    const newPresents = presentCount - prevCount;
    console.log("[JNI] onSurfaceChangedNative: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " newPresents=" + newPresents);
  } catch(e) {
    console.log("[JNI] onSurfaceChangedNative error: " + e.message);
  }
}

// Call onSurfaceRedrawNeededNative to trigger render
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
    console.log("[JNI] onSurfaceRedrawNeededNative: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " newPresents=" + newPresents);
  } catch(e) {
    console.log("[JNI] onSurfaceRedrawNeededNative error: " + e.message);
  }
}

console.log("[DONE] total presentCount=" + presentCount);
