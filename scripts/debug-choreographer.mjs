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
console.log("[INIT] Constructors done.");

console.log("[INIT] Running JNI_OnLoad...");
await runtime.invokeJniOnLoad();
console.log("[INIT] JNI_OnLoad done. state=" + runtime.jniOnLoadState);

console.log("[INIT] Initializing GameActivity...");
await runtime.initializeGameActivity();
console.log("[INIT] GameActivity initialized.");

console.log("[INIT] Launching GameActivity...");
const launched = await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true });
console.log("[INIT] GameActivity launched. surface=" + launched.surface);

// Check registered natives for ChoreographerCallback
const jni = runtime.jniRuntime;
const cbMethods = jni.registeredNatives.get("com/google/androidgamesdk/ChoreographerCallback");
console.log("[JNI] ChoreographerCallback natives:", cbMethods ? cbMethods.map(m => m.name + " " + m.signature + " @0x" + m.address.toString(16)) : "NOT REGISTERED");

const gaMethods = jni.registeredNatives.get("com/google/androidgamesdk/GameActivity");
console.log("[JNI] GameActivity natives:", gaMethods ? gaMethods.map(m => m.name + " " + m.signature) : "NOT REGISTERED");

// Try to find ChoreographerCallback class in registered natives
for (const [cls, methods] of jni.registeredNatives.entries()) {
  if (cls.includes("Choreographer")) {
    console.log("[JNI] Found Choreographer class:", cls, methods.map(m => m.name + " " + m.signature + " @0x" + m.address.toString(16)));
  }
}

// Try calling the Choreographer callback directly via invokeGuest
const base = 0x7000000000n;
const choreographerAddr = base + 0x74d87f4n;
console.log("[CHOREO] Attempting to invoke Choreographer callback at 0x" + choreographerAddr.toString(16));

// Try with x0=JNIEnv, x1=jobject, x2=jobject (as this pointer)
try {
  const jniEnvPtr = jni.jniEnvPointer;
  console.log("[CHOREO] JNIEnv pointer: 0x" + jniEnvPtr.toString(16));
  
  // Create a dummy jobject for ChoreographerCallback
  const cbObj = jni.createJavaObject("com/google/androidgamesdk/ChoreographerCallback");
  console.log("[CHOREO] ChoreographerCallback object: 0x" + cbObj.toString(16));
  
  const result = await runtime.invokeGuest(choreographerAddr, {
    args: [jniEnvPtr, cbObj, 0n],
    threadId: 1n,
    maxDispatches: 100000,
    yieldOnBudget: true,
  });
  console.log("[CHOREO] Result: x0=0x" + result.x0.toString(16) + " dispatches=" + result.dispatches + " returned=" + result.returned + " reason=" + result.reason);
} catch(e) {
  console.log("[CHOREO] Error: " + e.message);
}

// Now try EGL setup and see if swapBuffers was called
const egl = runtime.androidEglRuntime;
console.log("[EGL] display=0x" + egl.display.toString(16) + " initialized=" + egl.initialized);
console.log("[EGL] contexts=" + egl.contexts.size + " surfaces=" + egl.surfaces.size);
