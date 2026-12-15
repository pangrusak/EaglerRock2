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
const surfaceHandle = launched.surface.surface;
const gm = runtime.guestMemory;
console.log("[DEBUG] nativeCodeHandle=0x" + nativeCodeHandle.toString(16) + " surfaceHandle=0x" + surfaceHandle.toString(16));

// Try to read nativeCodeHandle as a C++ object with vtable
try {
  const vtablePtr = gm.readGuest(nativeCodeHandle, 8);
  const vtableAddr = new DataView(vtablePtr.buffer).getBigUint64(0, true);
  console.log("[VTABLE] nativeCodeHandle->vtable = 0x" + vtableAddr.toString(16));
  
  // Read first few vtable entries
  for (let i = 0; i < 5; i++) {
    try {
      const entryPtr = gm.readGuest(vtableAddr + BigInt(i) * 8n, 8);
      const entryAddr = new DataView(entryPtr.buffer).getBigUint64(0, true);
      console.log("[VTABLE] [" + i + "] = 0x" + entryAddr.toString(16));
    } catch(e) {
      console.log("[VTABLE] [" + i + "] read error: " + e.message);
    }
  }
  
  // Check if vtable[0x98] = 0x70074b5514
  try {
    const entry98Ptr = gm.readGuest(vtableAddr + 0x98n * 8n, 8);
    const entry98Addr = new DataView(entry98Ptr.buffer).getBigUint64(0, true);
    console.log("[VTABLE] [0x98] = 0x" + entry98Addr.toString(16));
  } catch(e) {
    console.log("[VTABLE] [0x98] read error: " + e.message);
  }

// Read vtable entries around 0x98 to find render function
console.log("[VTABLE] Reading entries 0x90-0xA0:");
for (let i = 0x90; i <= 0xA0; i++) {
  try {
    const entryPtr = gm.readGuest(vtableAddr + BigInt(i) * 8n, 8);
    const entryAddr = new DataView(entryPtr.buffer).getBigUint64(0, true);
    if (entryAddr !== 0n) {
      console.log("[VTABLE] [0x" + i.toString(16) + "] = 0x" + entryAddr.toString(16));
    }
  } catch(e) {
    // skip
  }
}

// Search all vtable entries for render-like functions
console.log("[VTABLE] Searching all entries for render candidates:");
let renderCandidates = [];
for (let i = 0; i < 0x200; i++) {
  try {
    const entryPtr = gm.readGuest(vtableAddr + BigInt(i) * 8n, 8);
    const entryAddr = new DataView(entryPtr.buffer).getBigUint64(0, true);
    if (entryAddr !== 0n && entryAddr >= 0x70074b0000n && entryAddr < 0x7007500000n) {
      renderCandidates.push({ idx: i, addr: entryAddr });
    }
  } catch(e) {
    break;
  }
}
console.log("[VTABLE] Found " + renderCandidates.length + " candidates in 0x70074b range:");
renderCandidates.forEach(c => console.log("  [0x" + c.idx.toString(16) + "] = 0x" + c.addr.toString(16)));
} catch(e) {
  console.log("[VTABLE] nativeCodeHandle read error: " + e.message);
}

let presentCount = 0;
const egl = runtime.androidEglRuntime;
egl.onPresent = (frame, surface) => {
  presentCount++;
  console.log("[PRESENT] eglSwapBuffers called #" + presentCount);
};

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

const GL_CLEAR_COLOR = 0x7020ec9730n;
const GL_CLEAR = 0x70205d8c70n;
const EGL_SWAP_BUFFERS = 0x7020d91490n;

let redrawCalled = false;

// Override onSurfaceRedrawNeededNative to flag that it was called
const REDRAW_ADDR = 0x70074b2014n;
console.log("[OVERRIDE] Registering onSurfaceRedrawNeededNative override at 0x" + REDRAW_ADDR.toString(16));
const redrawOverride = runtime.runtime.registerFunctionOverride(REDRAW_ADDR, async (ctx) => {
  redrawCalled = true;
  console.log("[REDRAW] onSurfaceRedrawNeededNative was called");
  ctx.setX(0, 0n);
  return { continue: false };
});
console.log("[OVERRIDE] Registered: " + JSON.stringify(redrawOverride));

// Call onSurfaceRedrawNeededNative
const jni = runtime.jniRuntime;
const gaMethods = jni.registeredNatives.get("com/google/androidgamesdk/GameActivity");
const redrawMethod = gaMethods ? gaMethods.find(m => m.name === "onSurfaceRedrawNeededNative") : null;
if (redrawMethod) {
  console.log("[JNI] Calling onSurfaceRedrawNeededNative at 0x" + redrawMethod.address.toString(16));
  try {
    const result = await runtime.runtime.invokeGuest(redrawMethod.address, {
      args: [jni.jniEnvPointer, nativeCodeHandle, surfaceHandle],
      threadId: 1n,
      maxDispatches: 500000,
      yieldOnBudget: true,
    });
    console.log("[JNI] onSurfaceRedrawNeededNative: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " redrawCalled=" + redrawCalled);
  } catch(e) {
    console.log("[JNI] onSurfaceRedrawNeededNative error: " + e.message);
  }
}

// After onSurfaceRedrawNeededNative returns, draw + swap
if (redrawCalled) {
  console.log("[RENDER] Drawing green frame and swapping...");
  try {
    await runtime.runtime.invokeGuest(GL_CLEAR_COLOR, {
      args: [0n, 1n, 0n, 1n],
      threadId: 1n,
      maxDispatches: 10000,
      yieldOnBudget: true,
    });
    await runtime.runtime.invokeGuest(GL_CLEAR, {
      args: [0x4000n],
      threadId: 1n,
      maxDispatches: 10000,
      yieldOnBudget: true,
    });
    console.log("[RENDER] Drew green frame via GLES");
  } catch(e) {
    console.log("[RENDER] GLES draw error: " + e.message);
  }
  try {
    const r = await runtime.runtime.invokeGuest(EGL_SWAP_BUFFERS, {
      args: [eglDisplay, eglSurface],
      threadId: 1n,
      maxDispatches: 10000,
      yieldOnBudget: true,
    });
    console.log("[RENDER] eglSwapBuffers: x0=0x" + r.x0.toString(16) + " dispatches=" + r.dispatches);
  } catch(e) {
    console.log("[RENDER] eglSwapBuffers error: " + e.message);
  }
}

console.log("[DONE] total presentCount=" + presentCount);
