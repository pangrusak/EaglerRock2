import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

class GL{ isContextLost(){return false;} flush(){} getParameter(){return 0;} getExtension(){return null;} createShader(){return 1} shaderSource(){} compileShader(){} getShaderParameter(){return true} getShaderInfoLog(){return ""} createProgram(){return 2} attachShader(){} linkProgram(){} getProgramParameter(){return true} getProgramInfoLog(){return ""} useProgram(){} getAttribLocation(){return 0} getUniformLocation(){return {}} enableVertexAttribArray(){} vertexAttribPointer(){} createBuffer(){return 3} bindBuffer(){} bufferData(){} bufferSubData(){} createTexture(){return 4} bindTexture(){} texParameteri(){} texImage2D(){} texSubImage2D(){} activeTexture(){} pixelStorei(){} createFramebuffer(){return 5} bindFramebuffer(){} framebufferTexture2D(){} checkFramebufferStatus(){return 36053} viewport(){} clearColor(){} clear(){} enable(){} disable(){} blendFunc(){} depthFunc(){} depthMask(){} cullFace(){} frontFace(){} drawArrays(){} drawElements(){} scissor(){} getError(){return 0} createVertexArray(){return 6} bindVertexArray(){} uniform1i(){} uniform1f(){} uniform2f(){} uniform3f(){} uniform4f(){} uniformMatrix4fv(){} deleteShader(){} deleteProgram(){} deleteBuffer(){} deleteTexture(){} deleteFramebuffer(){} deleteVertexArray(){} drawBuffers(){} readBuffer(){} getShaderPrecisionFormat(){return {precision:23,rangeMin:127,rangeMax:127};} getContextAttributes(){return {alpha:true};}}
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

// Hook EGL onPresent to detect FIRST_FRAME_PRESENTED from the game's render loop
const egl = runtime.androidEglRuntime;
let presentCount = 0;
let firstFramePresented = false;
egl.onPresent = (frame, surface) => {
  presentCount++;
  if (!firstFramePresented) {
    firstFramePresented = true;
    console.log("[SUCCESS] FIRST_FRAME_PRESENTED (present #" + presentCount + ")");
  } else {
    console.log("[PRESENT] eglSwapBuffers called #" + presentCount);
  }
};



// NOTE: do not install JS-throwing __cxa_throw override; it breaks dispatcher.
// We log throws below and let real unwind attempt.

const crashAddr = 0x7015660ad8n;
let crashHits = 0;
runtime.runtime.registerFunctionOverride(crashAddr, async (ctx) => {
  crashHits++;
  if (crashHits <= 5) {
    console.log("[CRASH_OVERRIDE] Hit at 0x" + crashAddr.toString(16) + " lr=0x" + ctx.getX(30).toString(16) + " sp=0x" + ctx.getSp().toString(16) + " x0=0x" + ctx.getX(0).toString(16) + " x1=0x" + ctx.getX(1).toString(16));
  }
  ctx.setX(0, 0n);
  return { continue: false };
});
console.log("[CRASH_OVERRIDE] Registered at 0x" + crashAddr.toString(16));

// Init-bypass disabled by default; enable with ENABLE_INIT_BYPASS=1.
if (process.env.ENABLE_INIT_BYPASS === "1") {
  for (const addr of [0x70133ec6f0n, 0x70133ec6e0n, 0x70133ec458n]) {
    try {
      runtime.runtime.registerFunctionOverride(addr, async (ctx) => {
        ctx.setX(0, 0n);
        console.log("[init-bypass] hit 0x" + addr.toString(16) + " lr=0x" + ctx.getX(30).toString(16));
        return { continue: false, value: 0n };
      });
      console.log("[init-bypass] registered 0x" + addr.toString(16));
    } catch (e) {
      console.log("[init-bypass] failed 0x" + addr.toString(16) + ": " + (e?.message ?? e));
    }
  }
}

// cxa_throw handled by runtime C++ ABI overrides.
runtime.runtime.registerFunctionOverride(0x7015660ee0n, async (ctx) => {
  console.log("[terminate] lr=0x" + ctx.getX(30).toString(16) + " (blocked)");
  try { runtime.blockThread?.(runtime.getCurrentThread?.()?.threadId ?? 2, "terminate", 0n); } catch {}
  return { continue: false, yielded: true };
});

// Register override for sub_11e0c (malloc redirect function that failed translation)
try {
  runtime.runtime.registerFunctionOverride(0x70147e5e0cn, async (ctx) => {
    console.log("[FUNC-OVERRIDE] sub_11e0c called lr=0x" + ctx.getX(30).toString(16));
    // Return a reasonable default: the input pointer cast to size_t, or 0x1000
    const inVal = ctx.getX(0);
    // For malloc_usable_size-like behavior, return a small default
    await writeFile('/tmp/override-hit.txt', 'override-hit\n'); await writeFile('/tmp/override-log.txt', 'override-called\n'+JSON.stringify({pc: pc.toString(16), x0: ctx.getX(0).toString(16)})+'\n'); ctx.setX(0, BigInt(0x1000));
    return { continue: false, value: BigInt(0x1000) };
  });
  console.log("[FUNC-OVERRIDE] registered at 0x70147e5e0c");
  // Test if override is findable
  const testOverride = runtime.runtime.functionOverrides?.get ? runtime.runtime.functionOverrides.get(0x70147e5e0cn) : (typeof functionOverrides !== "undefined" ? functionOverrides.get(0x70147e5e0cn) : "N/A");
  console.log("[FUNC-OVERRIDE] test find: " + (testOverride !== undefined ? "yes, type=" + typeof testOverride : "no"));
} catch (e) { console.log("[FUNC-OVERRIDE] fail: " + (e?.message ?? e)); }

// Probe stalled synthetic-return address
try {
  let shits=0;
  runtime.runtime.registerFunctionOverride(0x70147e5e0cn, async (ctx) => {
    shits++;
    if (shits <= 10) console.log("[STALL-PROBE] hit #" + shits + " lr=0x" + ctx.getX(30).toString(16) + " x0=0x" + ctx.getX(0).toString(16) + " x1=0x" + ctx.getX(1).toString(16));
    return { continue: false, value: 0n };
  });
  console.log("[STALL-PROBE] registered");
} catch (e) { console.log("[STALL-PROBE] fail: " + (e?.message ?? e)); }

// __next_prime overflow guard
try {
  const __isPrime = (n) => { if (n < 2n) return false; if (n === 2n) return true; if ((n & 1n) === 0n) return false; for (let d = 3n; d * d <= n; d += 2n) if (n % d === 0n) return false; return true; };
  const __nextPrime = (n) => { n = BigInt(n); if (n <= 2n) return 2n; if ((n & 1n) === 0n) n++; let tries = 0; while (!__isPrime(n) && tries < 100000) { n += 2n; tries++; } return n; };
  runtime.runtime.registerFunctionOverride(0x701568fae8n, async (ctx) => {
    const inVal = ctx.getX(0);
    let out = inVal;
    try { out = (inVal === 0xffffffffffffffffn || inVal > 0x7fffffffn) ? 2n : __nextPrime(inVal); } catch { out = 1048573n; }
    console.log("[next-prime] in=" + inVal.toString() + " out=" + out.toString() + " lr=0x" + ctx.getX(30).toString(16));
    ctx.setX(0, out);
    return { continue: false, value: out };
  });
} catch {}

// overflow_error throw site observed in logs; suppress.
try {
  runtime.runtime.registerFunctionOverride(0x7015690248n, async (ctx) => {
    console.log("[overflow-throw-site] lr=0x" + ctx.getX(30).toString(16) + " suppressed");
    ctx.setX(0, 0n);
    return { continue: false, value: 0n };
  });
} catch {}

// Suppress abort to keep guest alive (block thread).
for (const [name, addr] of [["abort", 0x70202b5950n], ["__android_log_assert", 0x70203f46e0n]]) {
  try {
    runtime.runtime.registerFunctionOverride(addr, async (ctx) => {
      console.log("[" + name + " called] lr=0x" + ctx.getX(30).toString(16) + " (blocking thread)");
      const tid = runtime.getCurrentThread?.()?.threadId ?? 2;
      try { runtime.blockThread?.(tid, name, BigInt(addr)); } catch {}
      return { continue: false, yielded: true };
    });
  } catch {}
}

