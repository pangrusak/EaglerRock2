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
console.log("[DEBUG] nativeCodeHandle=0x" + nativeCodeHandle.toString(16));

// Find the nativeCodeAddress used by GameActivity
const jniNativeExports = runtime.jniHost?.jniNativeExports;
const initExport = jniNativeExports?.get("Java_com_google_androidgamesdk_GameActivity_initializeNativeCode");
console.log("[DEBUG] initializeNativeCode export: " + JSON.stringify(initExport));
const gm = runtime.guestMemory;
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
console.log("[EGL] Ready context=0x" + eglContext.toString(16) + " surface=0x" + eglSurface.toString(16));

// Register function override at onSurfaceRedrawNeededNative (0x70074b2014)
// to bypass surface+0x140 check and call obj->0x98 directly
const REDRAW_ADDR = 0x70074b2014n;
const OVERRIDE_ADDR = 0x70074b5514n; // obj->0x98

console.log("[OVERRIDE] Registering function override at 0x" + REDRAW_ADDR.toString(16));
const overrideResult = runtime.runtime.registerFunctionOverride(REDRAW_ADDR, async (ctx) => {
  const obj = ctx.getX(2); // x2 = nativeCodeHandle (this)
  console.log("[OVERRIDE] Called with obj=0x" + obj.toString(16));
  
  // Read obj->0x98 to get the render function pointer
  try {
    const fnPtr = gm.readGuest(obj + 0x98n, 8);
    const fnAddr = new DataView(fnPtr.buffer).getBigUint64(0, true);
    console.log("[OVERRIDE] obj->0x98 = 0x" + fnAddr.toString(16));
    
    if (fnAddr !== 0n) {
      // Call the render function
      const result = await runtime.runtime.invokeGuest(fnAddr, {
        args: [obj],
        threadId: 1n,
        maxDispatches: 500000,
        yieldOnBudget: true,
      });
      console.log("[OVERRIDE] Render fn result: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason);
      ctx.setX(0, result.x0);
    } else {
      console.log("[OVERRIDE] obj->0x98 is NULL");
      ctx.setX(0, 0n);
    }
  } catch(e) {
    console.log("[OVERRIDE] Error reading obj->0x98: " + e.message);
    ctx.setX(0, 0n);
  }
  
  return { continue: false };
});
console.log("[OVERRIDE] Registered: " + JSON.stringify(overrideResult));

// Now call onSurfaceRedrawNeededNative (which will hit the override)
const jni = runtime.jniRuntime;
const gaMethods = jni.registeredNatives.get("com/google/androidgamesdk/GameActivity");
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

// ALSO: try calling the render function directly at 0x70074b5514
console.log("[DIRECT] Calling render function at 0x70074b5514 with nativeCodeHandle=0x" + nativeCodeHandle.toString(16));
try {
  const prevCount2 = presentCount;
  const result2 = await runtime.runtime.invokeGuest(0x70074b5514n, {
    args: [nativeCodeHandle],
    threadId: 1n,
    maxDispatches: 500000,
    yieldOnBudget: true,
  });
  const newPresents2 = presentCount - prevCount2;
  console.log("[DIRECT] Render fn(handle): x0=0x" + result2.x0.toString(16) + " dispatches=" + result2.dispatches + " newPresents=" + newPresents2);
} catch(e) {
  console.log("[DIRECT] Render fn(handle) error: " + e.message);
}

// Try with null this
console.log("[DIRECT] Calling render function at 0x70074b5514 with null this");
try {
  const prevCount3 = presentCount;
  const result3 = await runtime.runtime.invokeGuest(0x70074b5514n, {
    args: [0n],
    threadId: 1n,
    maxDispatches: 500000,
    yieldOnBudget: true,
  });
  const newPresents3 = presentCount - prevCount3;
  console.log("[DIRECT] Render fn(null): x0=0x" + result3.x0.toString(16) + " dispatches=" + result3.dispatches + " newPresents=" + newPresents3);
} catch(e) {
  console.log("[DIRECT] Render fn(null) error: " + e.message);
}

// Try with __gameActivityThreadStruct as this
const gats = runtime.getGameActivityThreadStruct?.();
console.log("[DIRECT] __gameActivityThreadStruct=0x" + gats.toString(16));
if (gats && gats !== 0n) {
  console.log("[DIRECT] Calling render function at 0x70074b5514 with gats=0x" + gats.toString(16));
  try {
    const prevCount = presentCount;
    const result = await runtime.runtime.invokeGuest(0x70074b5514n, {
      args: [gats],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    const newPresents = presentCount - prevCount;
    console.log("[DIRECT] Render fn(gats): x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " newPresents=" + newPresents);
  } catch(e) {
    console.log("[DIRECT] Render fn(gats) error: " + e.message);
  }

  // Try gats + various offsets as this
  for (const off of [0x0n, 0x8n, 0x10n, 0x20n, 0x98n, 0x100n, 0x140n]) {
    const thisPtr = gats + off;
    try {
      const prevCount = presentCount;
      const result = await runtime.runtime.invokeGuest(0x70074b5514n, {
        args: [thisPtr],
        threadId: 1n,
        maxDispatches: 500000,
        yieldOnBudget: true,
      });
      const newPresents = presentCount - prevCount;
      console.log("[DIRECT] Render fn(gats+0x" + off.toString(16) + "): x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " newPresents=" + newPresents);
    } catch(e) {
      console.log("[DIRECT] Render fn(gats+0x" + off.toString(16) + ") error: " + e.message);
    }
  }
}

// Try with surface handle as this
console.log("[DIRECT] Calling render function at 0x70074b5514 with surfaceHandle=0x" + surfaceHandle.toString(16));
try {
  const prevCount4 = presentCount;
  const result4 = await runtime.runtime.invokeGuest(0x70074b5514n, {
    args: [surfaceHandle],
    threadId: 1n,
    maxDispatches: 500000,
    yieldOnBudget: true,
  });
  const newPresents4 = presentCount - prevCount4;
  console.log("[DIRECT] Render fn(surface): x0=0x" + result4.x0.toString(16) + " dispatches=" + result4.dispatches + " newPresents=" + newPresents4);
} catch(e) {
  console.log("[DIRECT] Render fn(surface) error: " + e.message);
}

console.log("[DONE] total presentCount=" + presentCount);
