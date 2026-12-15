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
console.log("[INIT] GameActivity launched");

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
egl.makeCurrent(eglDisplay, eglSurface, eglSurface, eglContext);
console.log("[EGL] Ready context=0x" + eglContext.toString(16) + " surface=0x" + eglSurface.toString(16));

// Import addresses from runtime manifest
const GL_CLEAR_COLOR = 0x7020ec9730n;
const GL_CLEAR = 0x70205d8c70n;
const EGL_SWAP_BUFFERS = 0x7020d91490n;

// Call glClearColor(0, 1, 0, 1) - GREEN instead of blue
console.log("[GLES] Calling glClearColor(0, 1, 0, 1) at 0x" + GL_CLEAR_COLOR.toString(16));
try {
  const r1 = await runtime.runtime.invokeGuest(GL_CLEAR_COLOR, {
    args: [0n, 0x3F800000n, 0n, 0x3F800000n], // R=0, G=1, B=0, A=1
    threadId: 1n,
    maxDispatches: 10000,
    yieldOnBudget: true,
  });
  console.log("[GLES] glClearColor result: x0=0x" + r1.x0.toString(16) + " dispatches=" + r1.dispatches);
} catch(e) {
  console.log("[GLES] glClearColor error: " + e.message);
}

// Call glClear(GL_COLOR_BUFFER_BIT)
console.log("[GLES] Calling glClear(GL_COLOR_BUFFER_BIT) at 0x" + GL_CLEAR.toString(16));
try {
  const r2 = await runtime.runtime.invokeGuest(GL_CLEAR, {
    args: [0x4000n], // GL_COLOR_BUFFER_BIT
    threadId: 1n,
    maxDispatches: 10000,
    yieldOnBudget: true,
  });
  console.log("[GLES] glClear result: x0=0x" + r2.x0.toString(16) + " dispatches=" + r2.dispatches);
} catch(e) {
  console.log("[GLES] glClear error: " + e.message);
}

// Call eglSwapBuffers
console.log("[EGL] Calling eglSwapBuffers at 0x" + EGL_SWAP_BUFFERS.toString(16));
try {
  const r3 = await runtime.runtime.invokeGuest(EGL_SWAP_BUFFERS, {
    args: [eglDisplay, eglSurface],
    threadId: 1n,
    maxDispatches: 10000,
    yieldOnBudget: true,
  });
  console.log("[EGL] eglSwapBuffers result: x0=0x" + r3.x0.toString(16) + " dispatches=" + r3.dispatches);
} catch(e) {
  console.log("[EGL] eglSwapBuffers error: " + e.message);
}

console.log("[DONE] presentCount=" + presentCount);
