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

const gm = runtime.guestMemory;
const readU64=(p)=>{try{const off=gm.guestToOffset(p,8); return new DataView(gm.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const egl = runtime.androidEglRuntime;

console.log("[DEBUG] androidEglRuntime.display = 0x" + egl.display.toString(16));
console.log("[DEBUG] androidEglRuntime.config = 0x" + egl.config.toString(16));
console.log("[DEBUG] androidEglRuntime.initialized = " + egl.initialized);
console.log("[DEBUG] androidEglRuntime.windowRuntime.pointer = 0x" + egl.windowRuntime.pointer.toString(16));

// eglGetDisplay
const eglDisplay = egl.getDisplay(0n);
console.log("[DEBUG] eglGetDisplay -> 0x" + eglDisplay.toString(16));

// eglInitialize
const majorPtr = gm.allocateRuntime(4, 4);
const minorPtr = gm.allocateRuntime(4, 4);
const eglInitResult = egl.initialize(eglDisplay, majorPtr, minorPtr);
console.log("[DEBUG] eglInitialize -> " + eglInitResult + ", initialized=" + egl.initialized);

// eglChooseConfig
const attribsPtr = gm.allocateRuntime(48, 4);
const configPtr = gm.allocateRuntime(8, 8);
const numConfigPtr = gm.allocateRuntime(4, 4);
const attribsData = new Int32Array([0x3024,8,0x3023,8,0x3022,8,0x3021,8,0x3025,24,0x3038,0]);
gm.writeGuest(attribsPtr, new Uint8Array(attribsData.buffer));
console.log("[DEBUG] configPtr = 0x" + configPtr.toString(16) + " (before chooseConfig, readU64=" + readU64(configPtr) + ")");
const eglChooseResult = egl.chooseConfig(eglDisplay, attribsPtr, configPtr, 1, numConfigPtr);
console.log("[DEBUG] eglChooseConfig -> " + eglChooseResult);
const configAfter = readU64(configPtr);
console.log("[DEBUG] config after chooseConfig = " + (configAfter === null ? "NULL" : "0x" + configAfter.toString(16)));
console.log("[DEBUG] reading raw bytes at configPtr:");
const bytes = gm.readGuest(configPtr, 8);
console.log("[DEBUG]   bytes: " + Array.from(bytes).map(b=>b.toString(16).padStart(2,'0')).join(" "));
console.log("[DEBUG]   as u64 LE: 0x" + new DataView(bytes.buffer).getBigUint64(0,true).toString(16));

// eglCreateContext
const ctxAttribsPtr = gm.allocateRuntime(16, 4);
const ctxAttribsData = new Int32Array([0x3098,2,0x3038,0]);
gm.writeGuest(ctxAttribsPtr, new Uint8Array(ctxAttribsData.buffer));
const eglContext = egl.createContext(eglDisplay, configAfter, 0n, ctxAttribsPtr);
console.log("[DEBUG] eglCreateContext(config=0x" + configAfter.toString(16) + ") -> 0x" + eglContext.toString(16));

// Also try with config=null to see what happens
const eglContextNull = egl.createContext(eglDisplay, 0n, 0n, ctxAttribsPtr);
console.log("[DEBUG] eglCreateContext(config=0) -> 0x" + eglContextNull.toString(16));

// eglCreateWindowSurface
const nativeWindowPtr = egl.windowRuntime.pointer;
const eglSurface = egl.createWindowSurface(eglDisplay, configAfter, nativeWindowPtr, 0n);
console.log("[DEBUG] eglCreateWindowSurface(config=0x" + configAfter.toString(16) + ") -> 0x" + eglSurface.toString(16));

// eglMakeCurrent
const eglMakeCurrentResult = egl.makeCurrent(eglDisplay, eglSurface, eglSurface, eglContext);
console.log("[DEBUG] eglMakeCurrent -> " + eglMakeCurrentResult);

// eglSwapBuffers
const eglSwapResult = egl.swapBuffers(eglDisplay, eglSurface);
console.log("[DEBUG] eglSwapBuffers -> " + eglSwapResult);
