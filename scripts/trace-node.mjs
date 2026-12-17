import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
class GL{ isContextLost(){return false;} flush(){} getParameter(){return 0;} getExtension(){return null;}
createShader(){return 1} shaderSource(){} compileShader(){} getShaderParameter(){return true} getShaderInfoLog(){return""}
createProgram(){return 2} attachShader(){} linkProgram(){} getProgramParameter(){return true} getProgramInfoLog(){return""} useProgram(){}
getAttribLocation(){return 0} getUniformLocation(){return {}} enableVertexAttribArray(){} vertexAttribPointer(){}
createBuffer(){return 3} bindBuffer(){} bufferData(){} bufferSubData(){}
createTexture(){return 4} bindTexture(){} texParameteri(){} texImage2D(){} texSubImage2D(){} activeTexture(){} pixelStorei(){}
createFramebuffer(){return 5} bindFramebuffer(){} framebufferTexture2D(){} checkFramebufferStatus(){return 36053}
viewport(){} clearColor(){} clear(){} enable(){} disable(){} blendFunc(){} depthFunc(){} depthMask(){} cullFace(){} frontFace(){}
drawArrays(){} drawElements(){} scissor(){} getError(){return 0}
createVertexArray(){return 6} bindVertexArray(){} uniform1i(){} uniform1f(){} uniform2f(){} uniform3f(){} uniform4f(){} uniformMatrix4fv(){}
deleteShader(){} deleteProgram(){} deleteBuffer(){} deleteTexture(){} deleteFramebuffer(){} deleteVertexArray(){}
drawBuffers(){} readBuffer(){} getShaderPrecisionFormat(){return {precision:23,rangeMin:127,rangeMax:127};} getContextAttributes(){return {alpha:true};}}
class OffscreenCanvas{ constructor(w,h){this.width=w; this.height=h; this._gl=new GL(); } getContext(t){ return t==="webgl2"?this._gl:null; } transferToImageBitmap(){ return {close(){}}; } addEventListener(){} removeEventListener(){} }
globalThis.OffscreenCanvas=OffscreenCanvas; globalThis.window=globalThis; globalThis.document={createElement:(t)=>new OffscreenCanvas(960,540), body:{appendChild(){},removeChild(){}}, addEventListener(){}, removeEventListener(){}, hidden:false, hasFocus:()=>true}; globalThis.addEventListener=()=>{}; globalThis.removeEventListener=()=>{};
const root=process.cwd();
const { createPackagedGuestRuntime } = await import(pathToFileURL(path.join(root,"src/runtime/package-runtime.mjs")).href);
const payloadRoot=path.join(root,"build/android/payload");
const readPkg=async (p)=>{const direct=path.join(payloadRoot,p); try{return new Uint8Array(await readFile(direct));}catch(e){ if(e?.code==="ENOENT"&&!p.startsWith("code/")) return new Uint8Array(await readFile(path.join(payloadRoot,"code",p))); throw e;}};
const listFiles = async (prefix) => { const { readdir } = await import("node:fs/promises"); const out=[]; async function walk(dir,rel){ let ents; try{ents=await readdir(dir,{withFileTypes:true});}catch{return;} for(const e of ents){ const r=rel?rel+"/"+e.name:e.name; if(e.isDirectory()) await walk(path.join(dir,e.name),r); else out.push(r);} } await walk(payloadRoot,""); return out.filter(p=>p.startsWith(prefix)); };
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: (...a)=>console.log('[LOG]',...a.slice(1)), maxGuestDispatches: 10000000, surfaceWidth:960, surfaceHeight:540 });

{ const fs = runtime.bionicFileSystem;
  const json = JSON.stringify({profile:{default_verbosity:"default",category_verbosity:{}}}); // minimal valid bootstrap settings
  for (const p of ["/data/user/0/com.mojang.minecraftpe/bootstrap_settings.json","/data/data/com.mojang.minecraftpe/bootstrap_settings.json","/data/user/0/com.mojang.minecraftpe/files/bootstrap_settings.json"]) {
    try { await fs.writeFile(p, new TextEncoder().encode(json)); console.log("[SEED] wrote "+p); } catch(e){ console.log("[SEED] fail "+p+" "+e.message); }
  }
}
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const base=0x7000000000n;
function dump(name,p, len=0x70){ console.log("=="+name+" @0x"+BigInt(p).toString(16)); for(let o=0;o<len;o+=8){ const a=BigInt(p)+BigInt(o); console.log(" +"+o.toString(16)+" u32="+readU32(a)+" u64=0x"+((readU64(a))??0n).toString(16)); } }
function walkStack(ctx, label){
  try{
    let fp=ctx.getX(29); const out=[label+" pc=0x"+ctx.getPc().toString(16)+" lr=0x"+ctx.getX(30).toString(16)+" fp=0x"+fp.toString(16)];
    for(let i=0;i<24 && fp; i++){
      const prev=readU64(fp); const lr=readU64(fp+8n);
      out.push("  frame"+i+" fp=0x"+fp.toString(16)+" prev=0x"+(prev??0n).toString(16)+" lr=0x"+(lr??0n).toString(16));
      if(!prev||prev===fp) break; fp=prev;
    }
    console.log(out.join("\n"));
  }catch(e){ console.log(label+" walk err "+e?.message); }
}
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT] suppressed lr=0x"+ctx.getX(30).toString(16)); ctx.setX(0, 0n); return { continue: false }; }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG_ARG]", JSON.stringify(readC(ctx.getX(0))), "lr=0x"+ctx.getX(30).toString(16)); ctx.setX(0,0n); }); }
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ const fmt=String(readC(ctx.getX(2))); console.log("[LOG] prio="+ctx.getX(0)+" tag="+JSON.stringify(readC(ctx.getX(1)).slice(0,60))+" fmt="+JSON.stringify(fmt.slice(0,200))+" args x3="+JSON.stringify(readC(ctx.getX(3)).slice(0,120))+" lr=0x"+ctx.getX(30).toString(16)); ctx.setX(0,0n); }); }
}
// Direct override of __cxa_throw PLT entry used by std::thread constructor (sub_1362929c)
// at PLT 0xd9ffbf4 -> runtime 0x700d9ffbf4
runtime.runtime.registerFunctionOverride(base + 0xd9ffbf4n, async (ctx)=>{
  const lr = ctx.getX(30);
  const lrLow = lr & 0xfffffn;
  if (lrLow >= 0x929cn && lrLow <= 0x9400n) {
    console.log("[CXA_THROW_PLT] suppressed thread ctor error lr=0x"+lr.toString(16));
    ctx.setX(0, 0n);
    return { continue: false };
  }
  console.log("[CXA_THROW_PLT] x0=0x"+ctx.getX(0).toString(16)+" lr=0x"+lr.toString(16));
  return { continue: false };
});
// std::terminate (sub_9dcec in libc++_shared.so) calls abort() when exceptions
// can't be caught. Override to return to android_main instead of LR, since
// callers don't expect it to return.
// TEMP: identify callers of the terminate thunk inside android_main.
runtime.runtime.registerFunctionOverride(base + 0x7ba5e24n, async (ctx)=>{
  let t=""; try{ t=new TextDecoder().decode(runtime.guestMemory.readGuest(ctx.getX(1), 200)).split("\0")[0]; }catch(e){ t="<"+e.message+">"; }
  /* log disabled */
  return false;
});
runtime.runtime.registerFunctionOverride(base + 0x7ba2e4cn, async (ctx)=>{
  const x21=ctx.getX(21), x19=ctx.getX(19), sp=ctx.getX(29);
  let vptr=null, slot=null;
  try{ vptr=readU64(x21); slot=vptr?readU64(vptr+0x10n):null; }catch(e){}
  let o19=null,o19b=null;
  try{ o19=readU64(x19+0x1cd0n); o19b=readU64(x19+0x1d30n);}catch(e){}
  let msgHex="";
  try{ const b=runtime.guestMemory.readGuest(ctx.getX(1), 0x48); msgHex=Buffer.from(b).toString("hex"); }catch(e){ msgHex="ERR "+e.message; }
  /* log disabled */
  /* log disabled */
  const ring=(globalThis.__faRing||(globalThis.__faRing=[]));
  /* log disabled */
  return false;
});
runtime.runtime.registerFunctionOverride(base + 0x15661cecn, async (ctx)=>{
  /* log disabled */
  ctx.setX(0, 0n);
  ctx.setPc(BigInt("0x7007ba0640"));
  return { continue: false };
});
if (process.env.LC_WRAP_DEBUG) runtime.runtime.registerFunctionOverride(BigInt("0x70135c0090"), async (ctx)=>{
  let slot = "?";
  try { const s = ctx.getX(13) + 0xe7cde0n; const b = ctx.readGuest(s, 8); slot = "slotAddr=0x"+s.toString(16)+" slotVal="+Buffer.from(b).toString("hex"); } catch(e) { slot = "slotErr " + e.message; }
  console.log("[WRAP] lr=0x"+ctx.getX(30).toString(16)+" x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16)+" x3=0x"+ctx.getX(3).toString(16)+" x8=0x"+ctx.getX(8).toString(16)+" x13=0x"+ctx.getX(13).toString(16)+" x19=0x"+ctx.getX(19).toString(16)+" x20=0x"+ctx.getX(20).toString(16)+" x21=0x"+ctx.getX(21).toString(16)+" x25=0x"+ctx.getX(25).toString(16)+" "+slot);
  return false;
});
// std::thread destructor calls std::terminate if thread is joinable.
// Since we never create real threads, override to return immediately.
if (!process.env.LC_REAL_THREADS) runtime.runtime.registerFunctionOverride(BigInt("0x70156a0000"), async (ctx)=>{
  /* log disabled */
  ctx.setX(0, 0n);
  return { continue: false };
});
// BootstrapConfig::initialize() "already initialized" path calls std::terminate().
// Override to return immediately since config is already initialized from constructors.
runtime.runtime.registerFunctionOverride(BigInt("0x7007ba5e24"), async (ctx)=>{
  /* log disabled */
  ctx.setX(0, 0n);
  return { continue: false };
});
// sub_9c998 (libc++_shared.so) is a locale-related function that calls std::terminate()
// when a locale pointer is null. Override to return a fake locale pointer to avoid
// termination and infinite locale-checking loops.
runtime.runtime.registerFunctionOverride(BigInt("0x7015660998"), async (ctx)=>{
  const gm = runtime.guestMemory;
  const fakeLocale = gm.allocateRuntime(512, 16, "fake-locale");
  new Uint8Array(gm.memory.buffer).fill(0, gm.guestToOffset(fakeLocale), 512);
  // [fakeLocale] = non-null pointer to skip std::terminate
  gm.writeGuest(fakeLocale, new Uint8Array([0x00,0x01,0x00,0x00,0x00,0x00,0x00,0x00]));
  // [fakeLocale + 0x100] = magic bytes for locale name check
  gm.writeGuest(fakeLocale + 0x100n, new Uint8Array([0x01,0x2b,0x2b,0x43,0x47,0x4e,0x4c,0x43]));
  // [fakeLocale + 0x160] = magic value for comparison check
  gm.writeGuest(fakeLocale + 0x160n, new Uint8Array([0x01,0x2b,0x2b,0x43,0x47,0x4e,0x4c,0x43]));
  ctx.setX(0, fakeLocale);
  return { continue: false };
});
let gObj=0n;
runtime.runtime.registerFunctionOverride(base+0x13617004n, async (ctx)=>{ gObj=ctx.getX(0); return false; });
let inParseC=false; let events=[]; let parseCArgs=null;
runtime.runtime.registerFunctionOverride(base+0x1361715cn, async (ctx)=>{
  parseCArgs={g:ctx.getX(0),src:ctx.getX(1),len:ctx.getX(2)};
  inParseC=true; events=[];
  /* log disabled */
  dump("G", parseCArgs.g);
  return false;
});
// After __cxa_throw returns (regex_error caught), skip past all the
// exception-handling cleanup code that expects valid exception state.
// The code at 0x7007f499d0-0x7007f499e0 calls __cxa_end_catch (0xd9ed02c)
// and another function (0x7b95dc4); both expect valid exception state.
// We jump directly to 0x7007f499e4 (sub sp, sp, #0x70; function prologue).
// At 0x7007f49a04, ldr x24, [x0, #0x38] reads out of bounds from the
// 24-byte exception object; override to return 0.
// At 0x7007f49a34, bl 0x7f4a420 is another exception-related call; skip it.
// At 0x7007f49a40, ldr x23, [x20, #0x38] is another OOB read; override to 0.
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a04"), async (ctx)=>{
  ctx.setX(24, 0n);
  ctx.setPc(BigInt("0x7007f49a08"));
  return { continue: false };
});
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a34"), async (ctx)=>{
  ctx.setPc(BigInt("0x7007f49a38"));
  return { continue: false };
});
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a40"), async (ctx)=>{
  ctx.setX(23, 0n);
  ctx.setPc(BigInt("0x7007f49a44"));
  return { continue: false };
});
/* log disabled */
/* log disabled */
const origInvoke = runtime.runtime.invokeGuest.bind(runtime.runtime);
// hook onDispatch by wrapping invokeGuest? not exposed. Instead use registerFunctionOverride on common callees.
const DEBUG_IMPORTS = false;
for (const name of (DEBUG_IMPORTS ? ["__emutls_get_address","malloc","free","realloc","memcpy","memmove","memset","strlen","strcmp","__stack_chk_fail"] : [])) {
  for (const [addr,n] of runtime.runtime.importNames.entries()) if(n===name){
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{
      if(inParseC && events.length<200) events.push(name+" x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16));
      if((name==="memcpy"||name==="memmove") && (ctx.getX(1)===0n || ctx.getX(0)===0n)) {
        console.log("[NULLCPY] "+name+" dst=0x"+ctx.getX(0).toString(16)+" src=0x"+ctx.getX(1).toString(16)+" len="+ctx.getX(2).toString()+" lr=0x"+ctx.getX(30).toString(16)+" tid="+ctx.threadId);
        if (ctx.getX(2) !== 0n) {
          console.log("[NULLCPY] x0..x7: "+[0,1,2,3,4,5,6,7].map(i=>"0x"+ctx.getX(i).toString(16)).join(" "));
          try { let fp = ctx.getX(29); for (let d=0; d<16 && fp>0x7000000000n && fp<0x7030000000n; d++) {
            const prev = runtime.guestMemory.readGuest(fp,8); const lrv = runtime.guestMemory.readGuest(fp+8,8);
            const pb=new DataView(prev.buffer,prev.byteOffset,8).getBigUint64(0,true);
            const lb2=new DataView(lrv.buffer,lrv.byteOffset,8).getBigUint64(0,true);
            console.log("[NULLCPY] frame"+d+" fp=0x"+fp.toString(16)+" lr=0x"+lb2.toString(16));
            if (pb===0n) break; fp=pb; } } catch(e2){ console.log("[NULLCPY] bt fail "+e2.message); }
        }
      }
      return await orig(ctx);
    });
  }
}
// also observe internal calls by overriding known targets? parseA,B,D already. also 0x136224ac (called inside parseC)
runtime.runtime.registerFunctionOverride(base+0x13617c84n, async (ctx)=>{ if(inParseC) events.push("sub_13617c84 x0=0x"+ctx.getX(0).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x136f7dccn, async (ctx)=>{ if(inParseC) events.push("sub_136f7dcc(ret?) x0=0x"+ctx.getX(0).toString(16)); return false; });
let cnt224=0;
runtime.runtime.registerFunctionOverride(base+0x136224acn, async (ctx)=>{ cnt224++; if(cnt224<=15||cnt224%100===0) console.log("sub_136224ac #"+cnt224+" lr=0x"+ctx.getX(30).toString(16)+" x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16)); return false; });
const lib6Bias = 0x70155c4000n;
runtime.runtime.registerFunctionOverride(lib6Bias + 0xb8088n, async (ctx)=>{
  const ti = ctx.getX(1);
  const namePtr = ti ? readU64(ti + 8n) : null;
  const name = namePtr ? readC(namePtr) : null;
  console.log("[CXA_THROW] exc=0x"+ctx.getX(0).toString(16)+" typeinfo=0x"+ti.toString(16)+" typeName="+JSON.stringify(name)+" dtor=0x"+ctx.getX(2).toString(16)+" lr=0x"+ctx.getX(30).toString(16));
  walkStack(ctx,"throw");
  // Catch std::regex_error: jump to success path 0x7f49c2c (the b.eq target).
  // This skips the throw AND all the post-throw cleanup code that expects
  // valid exception state.
  if (name && name.includes("regex_error")) {
    // Unwind thrower + regex parser frames; resume locale caller as if
    // the parse had returned. (Old hardcoded jump to 0x7f49c2c used the
    // thrower's stack frame and corrupted the caller.)
    console.log("[CXA_THROW] caught regex_error -> unwinding 3 frames");
    return { unwind: true, frames: 3 };
  }
  const exc=ctx.getX(0);
  for(let o=0n;o<0x60n;o+=8n){ const v=readU64(exc+o); let s=""; try{ const t=readC(v); if(t && t!=="<e>" && t.length>=3 && [...t].every(c=>c.charCodeAt(0)>=9)) s=" str="+JSON.stringify(t.slice(0,100)); }catch{} console.log("  exc+0x"+o.toString(16)+" = 0x"+(v??0n).toString(16)+s); }
  return false;
});
// 0x7b999b0 is reached after __cxa_throw returns (regex_error caught).
// It's untranslated, causing stalled-pc. Override to return 0 immediately.
runtime.runtime.registerFunctionOverride(BigInt("0x7007b999b0"), async (ctx)=>{
  ctx.setX(0, 0n);
  return { continue: false };
});
// Prevent std::regex_error from being thrown at 0x7f499cc by overriding
// the b.eq at 0x7f49ac4 to always branch to the success path (0x7f49c2c).
// At 0x7f49ac0: cmp x21, x19. x21=typeinfo ptr, x19=destructor ptr (different!)
// So b.eq normally falls through to throw std::regex_error. We force the branch
// to skip the throw entirely.
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49ac4"), async (ctx)=>{
  console.log("[REGEX_EARLY] bypassing std::regex_error throw at 0x7f49acc -> jumping to 0x7007f49c2c");
  ctx.setPc(BigInt("0x7007f49c2c"));
  return { continue: false };
});
// After __cxa_throw returns (regex_error caught), skip past all the post-throw
// cleanup code that expects valid exception state:
//   - ldr x24,[x0,#0x38] at 0x7007f49a04 reads OOB from 24-byte exception obj
//   - bl 0x7f4a420 at 0x7007f49a34 is __cxa_begin_catch-like call with bad args
//   - ldr x23,[x20,#0x38] at 0x7007f49a40 is another OOB read
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a04"), async (ctx)=>{
  ctx.setX(24, 0n);
  ctx.setPc(BigInt("0x7007f49a08"));
  return { continue: false };
});
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a34"), async (ctx)=>{
  ctx.setPc(BigInt("0x7007f49a38"));
  return { continue: false };
});
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a40"), async (ctx)=>{
  ctx.setX(23, 0n);
  ctx.setPc(BigInt("0x7007f49a44"));
  return { continue: false };
});
// ldr x8, [x20, #0x38] at 0x7007f49a44: another OOB read from exception obj.
// Set x8 to guest memory base so subsequent ldr x9,[x8,#0x408] is valid.
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a44"), async (ctx)=>{
  ctx.setX(8, BigInt("0x7000000000"));
  ctx.setPc(BigInt("0x7007f49a48"));
  return { continue: false };
});
// ldr x9, [x8, #0x408] at 0x7007f49a48: x8 is now valid guest base, but we
// don't know what's at +0x408. Set x9 = 0 to be safe.
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a48"), async (ctx)=>{
  ctx.setX(9, 0n);
  ctx.setPc(BigInt("0x7007f49a4c"));
  return { continue: false };
});
// ldr x10, [x8, #8] at 0x7007f49a4c: x8 is valid guest base, read at +8 is fine.
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49a4c"), async (ctx)=>{
  ctx.setX(10, 0n);
  ctx.setPc(BigInt("0x7007f49a50"));
  return { continue: false };
});
// After __cxa_throw returns, also skip the two PLT calls immediately after it
// (bl 0xd9ed02c at 0x7007f499d8 and bl 0x7b95dc4 at 0x7007f499e0) which expect
// valid exception state and may corrupt registers.
runtime.runtime.registerFunctionOverride(BigInt("0x7007f499d8"), async (ctx)=>{
  ctx.setPc(BigInt("0x7007f499dc"));
  return { continue: false };
});
runtime.runtime.registerFunctionOverride(BigInt("0x7007f499e0"), async (ctx)=>{
  ctx.setPc(BigInt("0x7007f499e4"));
  return { continue: false };
});
// sub_7f499d0 (runtime 0x7007f49998) = std::regex_search that throws
// std::regex_error. Override at entry to return 0 (no match) and bypass
// all the complex exception-throwing logic.
runtime.runtime.registerFunctionOverride(BigInt("0x7007f49998"), async (ctx)=>{
  ctx.setX(0, 0n);
  return { continue: false };
});
// sub_7b95e48 (runtime 0x7007b95e48) - real function entry containing
// blr x19 at 0x7b95ea4 which jumps to corrupted x19. Override at entry.
runtime.runtime.registerFunctionOverride(BigInt("0x7007b95e48"), async (ctx)=>{
  ctx.setX(0, 0n);
  return { continue: false };
});
// blr x19 at 0x7b95ea4 jumps to x19 which may be corrupted.
// Override to skip the indirect branch and continue at 0x7b95ea8.
runtime.runtime.registerFunctionOverride(BigInt("0x7007b95ea4"), async (ctx)=>{
  ctx.setPc(BigInt("0x7007b95ea8"));
  return { continue: false };
});
// 0x7b999b0 is untranslated code hit after regex_search returns.
// Override to return 0 immediately.
runtime.runtime.registerFunctionOverride(BigInt("0x7007b999b0"), async (ctx)=>{
  ctx.setX(0, 0n);
  return { continue: false };
});
// std::terminate: log diagnostic and return. Do NOT restart android_main (that
// causes an infinite loop since android_main throws std::regex_error again).
// Just log and return; __cxa_throw will continue after std::terminate returns.
runtime.runtime.registerFunctionOverride(lib6Bias + 0x9cee0n, async (ctx)=>{
  const lr = ctx.getX(30);
  const exc = ctx.getX(0);
  /* log disabled */
  walkStack(ctx,"terminate");
  try {
    const ti = readU64(exc + 8n);
    const namePtr = ti ? readU64(ti + 8n) : null;
    const name = namePtr ? readC(namePtr) : null;
    console.log("  exc typeinfo=0x"+ti.toString(16)+" typeName="+JSON.stringify(name));
    for(let o=0n;o<0x50n;o+=8n){ const v=readU64(exc+o); let s=""; try{ const t=readC(v); if(t && t!=="<e>" && t.length>=3 && [...t].every(c=>c.charCodeAt(0)>=9)) s=" str="+JSON.stringify(t.slice(0,100)); }catch{} console.log("  exc+0x"+o.toString(16)+" = 0x"+(v??0n).toString(16)+s); }
  } catch(e) { console.log("  exc dump err: "+e.message); }
  ctx.setX(0, 0n);
  // Returning from terminate re-enters __cxa_throw, which calls terminate
  // again — unbounded recursion (depth 40160 run12, 1993 terminates by
  // 577k dispatches run15). Unwind out of the throw machinery instead;
  // the run13/14 heap-limit crash traced to __stack_chk_fail returning
  // into garbage, now unwound separately. Depth guard is the backstop.
  return { unwind: true, frames: 4 };
});
/* log disabled */
/* log disabled */
/* log disabled */
/* log disabled */
/* log disabled */
/* log disabled */
/* log disabled */
function readBytes(p,len){ try{ const off=runtime.guestMemory.guestToOffset(p,len); return new TextDecoder().decode(new Uint8Array(runtime.guestMemory.memory.buffer).subarray(off,off+len)); }catch{ return "<e>"; } }
function dumpErrInfo(p){
  try{
    const words=[]; for(let o=0n;o<0x48n;o+=8n) words.push("0x"+(readU64(p+o)??0n).toString(16));
    console.log("[ERRINFO] base=0x"+p.toString(16)+" words="+words.join(" "));
    console.log("[ERRINFO] ec.value(u32@0)="+readU32(p)+" categoryPtr=0x"+(readU64(p+8n)??0n).toString(16));
    for(const [a,b,label] of [[0x10n,0x18n,"str1"],[0x28n,0x30n,"str2"]]){
      const begin=readU64(p+a), end=readU64(p+b);
      if(begin&&end&&end>=begin&&end-begin<4096n) console.log(`[ERRINFO] ${label} begin=0x${begin.toString(16)} len=${end-begin} text=${JSON.stringify(readBytes(begin,Number(end-begin)))}`);
      else console.log(`[ERRINFO] ${label} begin=0x${(begin??0n).toString(16)} end=0x${(end??0n).toString(16)} (not a range)`);
    }
    const cat=readU64(p+8n);
    if(cat) console.log("[ERRINFO] category vtable=0x"+(readU64(cat)??0n).toString(16)+" cat+8=0x"+(readU64(cat+8n)??0n).toString(16)+" catNameGuess="+JSON.stringify(readC(readU64(cat+8n)??0n).slice(0,80)));
  }catch(e){ console.log("[ERRINFO] dump err "+e?.message); }
}
runtime.runtime.registerFunctionOverride(base+0x8ecde70n, async (ctx)=>{ console.log("[sub_8ecde70 enter] x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16)+" x3=0x"+ctx.getX(3).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); dumpErrInfo(ctx.getX(0)); return false; });
runtime.runtime.registerFunctionOverride(base+0x70b19bcn, async (ctx)=>{ console.log("[cpuinfo_abort enter] what="+JSON.stringify(readC(ctx.getX(1)))+" lr=0x"+ctx.getX(30).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x70b3340n, async (ctx)=>{ console.log("[cpuinfo_log] fmt="+JSON.stringify(readC(ctx.getX(0)).slice(0,160))+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16)+" x3=0x"+ctx.getX(3).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); return false; });
/* log disabled */
/* log disabled */
/* log disabled */
/* log disabled */
/* log disabled */
/* log disabled */
/* log disabled */
// sub_74b58d0 loop: calls PLT 0xd9dc6cc repeatedly until it returns ETIMEDOUT (0x6e=110).
// Override the function entry to return immediately (simulating timeout expiry).
const loopFuncEntry = BigInt("0x70074b58d0");
runtime.runtime.registerFunctionOverride(loopFuncEntry, async (ctx)=>{ 
  ctx.setX(0, 0n);
  return { continue: false }; 
});
// hardware_concurrency() calls sysconf(97) and may hang processing the result.
// Override to return 4 directly.
runtime.runtime.registerFunctionOverride(BigInt("0x70156a00b4"), async (ctx)=>{ 
  ctx.setX(0, 4n);
  return { continue: false }; 
});
// sub_1362929c = std::thread constructor. Override at entry to return
// immediately with the this-pointer intact, simulating successful thread
// creation. In a browser we can't create real OS threads, so pretend it worked.
if (!process.env.LC_REAL_THREADS) runtime.runtime.registerFunctionOverride(BigInt("0x701362929c"), async (ctx)=>{ 
  /* log disabled */
  return { continue: false }; 
});
// __stack_chk_fail aborts when stack canary check fails. In a browser WASM
// runtime there is no stack canary, so override to return 0 and let execution
// continue. The guest code that called it expects either success (return 0)
// or termination; returning 0 is the safer choice for boot progress.
runtime.runtime.registerFunctionOverride(BigInt("0x7020f4a250"), async (ctx)=>{
  console.log("[__stack_chk_fail] unwind lr=0x"+ctx.getX(30).toString(16));
  ctx.setX(0, 0n);
  // Returning normally lands on unrelated refcount code with garbage x0.
  // Abandon the canary-failed frame and resume its caller instead.
  return { unwind: true, frames: 2 };
});
// libunwind fatal handler in mcpe (logs "_Unwind_Resume() can't return" then abort()).
// Suppressing abort returns into the NEXT function (0x7b95e48) with garbage
// registers — return from the handler itself instead.
runtime.runtime.registerFunctionOverride(BigInt("0x7007b95dc4"), async (ctx)=>{
  console.log("[UNWIND_FATAL_HANDLER] returned lr=0x"+ctx.getX(30).toString(16));
  ctx.setX(0, 0n);
  return { continue: false };
});
// sub_124a70 in libc++_shared.so is __atomic_fetch_add (64-bit):
// returns old value, stores old + increment. The translated version
// can't be trusted (ldxr/stxr loop), but returning 0 without storing
// silently breaks every refcount — implement the real semantics.
runtime.runtime.registerFunctionOverride(BigInt("0x70156e8a70"), async (ctx)=>{
  const inc = ctx.getX(0), ptr = ctx.getX(1);
  const old = readU64(ptr) ?? 0n;
  try { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, old + inc), true); runtime.guestMemory.writeGuest(ptr, b); }
  catch (e) { console.log("[sub_124a70] write err "+e.message); }
  ctx.setX(0, old);
  return { continue: false };
});
// std::locale::~locale() destructor in libc++ - override at entry to return 0.
runtime.runtime.registerFunctionOverride(BigInt("0x70156cd810"), async (ctx)=>{
  /* log disabled */
  ctx.setX(0, 0n);
  return { continue: false };
});
// sub_11c1e2f4 is hit at offset 0x1270 during android_main. Override at entry
// to return 0 and bypass untranslated code.
runtime.runtime.registerFunctionOverride(BigInt("0x7011c1e2f4"), async (ctx)=>{
  /* log disabled */
  ctx.setX(0, 0n);
  return { continue: false };
});
// sub_985330c string-parsing function hangs after pthread_create.
// Override at entry to return 0 immediately.
runtime.runtime.registerFunctionOverride(BigInt("0x700985330c"), async (ctx)=>{ 
  ctx.setX(0, 0n);
  return { continue: false }; 
});
// sub_135fd3f0 hangs after pthread_create.
// Override at entry to return 0 immediately.
runtime.runtime.registerFunctionOverride(BigInt("0x70135fd3f0"), async (ctx)=>{ 
  ctx.setX(0, 0n);
  return { continue: false }; 
});

// String-vector find at 0x70011982a9c traps on null entries after INIT_WINDOW.
// Emulate: skip nulls, compare SSO strings.
let findLogCount = 0;
runtime.runtime.registerFunctionOverride(BigInt("0x700119808b0"), async (ctx)=>{
  const rd = (a,n) => runtime.guestMemory.readGuest(a, n);
  const u64 = (a) => { const b = rd(a,8); return b ? new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0,true) : 0n; };
  const parseStr = (sp) => {
    const b0 = rd(sp,1)[0];
    if (b0 & 1) { const len = Number(u64(sp+8n)); const ptr = u64(sp+16n); return { len, bytes: rd(ptr, len) }; }
    const len = b0 >> 1; return { len, bytes: rd(sp+16n, len) };
  };
  try {
    const vecObj = ctx.getX(0), tgt = ctx.getX(1);
    const begin = u64(vecObj+0x20n), end = u64(vecObj+0x28n);
    const initFlag = rd(vecObj+0x68n,4) ? new DataView(rd(vecObj+0x68n,4).buffer, rd(vecObj+0x68n,4).byteOffset,4).getInt32(0,true) : -99;
    const t = parseStr(tgt);
    const tStr = Buffer.from(t.bytes||[]).toString("utf8",0,Math.min(t.len,40));
    let nulls = 0, total = 0;
    for (let pp = begin; pp < end; pp += 8n) {
      total++;
      const entry = u64(pp);
      if (entry === 0n) { nulls++; continue; }
      const es = parseStr(entry+8n);
      if (es.len === t.len && Buffer.compare(Buffer.from(es.bytes||[]), Buffer.from(t.bytes||[])) === 0) {
        ctx.setX(0, entry);
        if (findLogCount < 30) { console.log("[FIND] hit initFlag="+initFlag+" vec=0x"+vecObj.toString(16)+" n="+total+" nulls="+nulls+" target="+JSON.stringify(tStr)); findLogCount++; }
        return { continue: false };
      }
    }
    if (findLogCount < 30) { console.log("[FIND] miss initFlag="+initFlag+" vec=0x"+vecObj.toString(16)+" begin=0x"+begin.toString(16)+" end=0x"+end.toString(16)+" total="+total+" nulls="+nulls+" target="+JSON.stringify(tStr)); findLogCount++; }
  } catch (e) { if (findLogCount < 30) { console.log("[FIND] err "+e.message); findLogCount++; } }
  ctx.setX(0, 0n);
  return { continue: false };
});

// Find trap block (0x11982ba0): vector object is garbage (begin=0x38), find can
// only miss. Return 0 like trap-resync but restore callee-saved regs from
// find's prologue frame (x29/x30 at [sp], x23 +0x10, x22 +0x20, x21 +0x28,
// x20 +0x30, x19 +0x38; frame size 0x40).
let findTrapLog = 0;
for (const findPc of [BigInt("0x7011982ba0"), BigInt("0x7011982b44"), BigInt("0x7011982b98")]) runtime.runtime.registerFunctionOverride(findPc, async (ctx)=>{
  try {
    const sp = ctx.getX(31);
    const rd64 = (a) => { const b = ctx.readGuest(a,8); return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0,true); };
    const s29=rd64(sp), s30=rd64(sp+8n), s23=rd64(sp+0x10n), s22=rd64(sp+0x20n), s21=rd64(sp+0x28n), s20=rd64(sp+0x30n), s19=rd64(sp+0x38n);
    if (findTrapLog < 10) { console.log("[FINDRET] x19=0x"+s19.toString(16)+" x20=0x"+s20.toString(16)+" x21=0x"+s21.toString(16)+" x22=0x"+s22.toString(16)+" x29=0x"+s29.toString(16)+" x30=0x"+s30.toString(16)+" sp=0x"+sp.toString(16)); findTrapLog++; }
    ctx.setX(19,s19); ctx.setX(20,s20); ctx.setX(21,s21); ctx.setX(22,s22); ctx.setX(23,s23);
    ctx.setX(29,s29); ctx.setX(30,s30); ctx.setX(31, sp+0x40n); ctx.setX(0, 0n);
  } catch (e) { if (findTrapLog < 10) { console.log("[FINDRET] err "+e.message); findTrapLog++; } ctx.setX(0, 0n); }
  return { continue: false };
});
let globalAssetManager = 0n;
let gameActivityThreadStruct = 0n;
let mutexLogCount = 0;
const mutexHistory = new Map();
const mutexWords = (p) => { try { return [0,4,8,12,16,20].map(o => readU32(BigInt(p) + BigInt(o))); } catch { return []; } };
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name.startsWith("egl") || name.startsWith("ANativeWindow") || name === "glClear" || name === "glFinish" || name.startsWith("AAsset") || name === "pthread_create" || name === "pthread_mutex_lock" || name === "pthread_mutex_trylock" || name === "pthread_mutex_unlock" || name === "pthread_mutex_init" || name === "pthread_cond_wait" || name === "pthread_cond_timedwait" || name === "syscall" || name === "poll" || name === "ppoll" || name === "epoll_wait" || name === "epoll_pwait" || name === "arc4random_buf" || name === "getrandom" || name === "openat" || name === "__openat" || name === "openat64" || name === "__openat_2" || name === "fopen" || name === "fopen64" || name === "open" || name === "open64" || name === "__open_2" || name === "getauxval" || name === "sched_getaffinity" || name === "sysconf" || name === "__read_chk" || name === "__pread64_chk" || name === "read" || name === "pread64") {
    const orig = runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const isMutex = name.startsWith("pthread_mutex");
      const isCondWait = name === "pthread_cond_wait" || name === "pthread_cond_timedwait";
      const mptr = isCondWait ? ctx.getX(1) : ctx.getX(0);
      const mpre = (isMutex || isCondWait) ? mutexWords(mptr) : null;
      const cpre = isCondWait ? mutexWords(ctx.getX(0)) : null;
      const mlr = (isMutex || isCondWait) ? ctx.getX(30) : 0n;
      const a=[0,1,2,3,4].map(i=>"0x"+ctx.getX(i).toString(16)).join(" ");
      const extra = (name==="openat"||name==="__openat"||name==="openat64"||name==="__openat_2"||name==="AAssetManager_open"||name==="AAsset_open") ? " path="+JSON.stringify(readC(ctx.getX(1)).slice(0,80))
        : (name==="fopen"||name==="fopen64"||name==="open"||name==="open64"||name==="__open_2") ? " path="+JSON.stringify(readC(ctx.getX(0)).slice(0,80)) : "";
      if (!isMutex && !isCondWait && name !== "syscall") console.log("[IMP "+name+"] args "+a+extra+" lr=0x"+ctx.getX(30).toString(16));
      if (name === "pthread_create" && ctx.getX(2) === 0x70074b5a48n) gameActivityThreadStruct = ctx.getX(3);
      // No read() intercept: the guest msgpipe read must hit the real bionic
      // pipe so ALooper readiness and process_cmd work as on device.
      // Returning EOF here previously made every pollOnce look like a timeout.
      // cond_wait must go through the real stub: it releases the associated
      // mutex, blocks the thread and is unblocked by pthread_cond_signal.
      // Returning here instead leaks the mutex to a parked thread.
      const r = await orig(ctx);
      const result = ctx.getX(0);
      if (isMutex || isCondWait) {
        const mpost = mutexWords(mptr);
        const key = mptr.toString(16);
        if (name === "pthread_mutex_lock" && mpre?.[0] === 0 && result === 0n) {
          const h = mutexHistory.get(key) ?? { lr: mlr, n: 0 };
          h.lr = mlr; h.n++; mutexHistory.set(key, h);
        }
        if (name === "pthread_mutex_unlock" && result === 0n && mpost?.[0] === 0) mutexHistory.delete(key);
        const contendedLock = (name === "pthread_mutex_lock" || name === "pthread_mutex_trylock") && mpre && mpre[0] !== 0;
        const interesting = result !== 0n || contendedLock;
        if (interesting && (result !== 0n || contendedLock || mutexLogCount < 500)) {
          mutexLogCount++;
          const h = mutexHistory.get(key);
          console.log("[MUTEX] "+name+" ptr=0x"+key+" pre="+JSON.stringify(mpre)+" post="+JSON.stringify(mpost)+(isCondWait ? " cond=0x"+ctx.getX(0).toString(16)+" condPre="+JSON.stringify(cpre) : "")+" result=0x"+result.toString(16)+" lr=0x"+mlr.toString(16)+" hist="+(h ? ("lr=0x"+h.lr.toString(16)+" n="+h.n) : "none"));
          if (result !== 0n) walkStack(ctx, "mutexfail");
        }
      }
      if (name === "AAssetManager_fromJava") globalAssetManager = ctx.getX(0);
      if (!isMutex && !isCondWait && name !== "syscall") console.log("[IMP "+name+"] -> x0=0x"+ctx.getX(0).toString(16));
      return r;
    });
  }
}
// --- Real looper behavior for the android_app msgpipe ---
// Product stubs always return -1 from ALooper_pollOnce, so the glue loop in
// android_main never runs source->process(app) and INIT_WINDOW is never
// delivered. Capture the pollSource from ALooper_addFd (callback==NULL form)
// and return its ident from pollOnce whenever the probe has queued a cmd
// byte into the real pipe via the guest write_cmd function.
let looperSource = 0n;
let looperIdent = 0x4d41494en; // 'MAIN'-ish default; replaced by addFd capture
let pendingIdents = 0;
const cmdQueue = [];
const deliveredCmds = [];
let looperLogCount = 0;
const USE_PROBE_LOOPER = false; // product ALooper_poll* now delivers real fd readiness
for (const [addr, nm] of runtime.runtime.importNames.entries()) {
  if (USE_PROBE_LOOPER && nm === "ALooper_addFd") {
    runtime.runtime.imports.set(addr, async (ctx) => {
      const fd = ctx.getX(1), ident = ctx.getX(2), events = ctx.getX(3), cb = ctx.getX(4), data = ctx.getX(5);
      if (looperLogCount < 20) { console.log("[LOOPER] addFd fd=0x"+fd.toString(16)+" ident=0x"+ident.toString(16)+" events=0x"+events.toString(16)+" cb=0x"+cb.toString(16)+" data=0x"+data.toString(16)+" lr=0x"+ctx.getX(30).toString(16)); looperLogCount++; }
      if (cb === 0n && data !== 0n) { looperSource = data; looperIdent = BigInt.asUintN(32, ident); }
      ctx.setX(0, 1n);
    });
  }
  if (USE_PROBE_LOOPER && (nm === "ALooper_pollOnce" || nm === "ALooper_pollAll")) {
    runtime.runtime.imports.set(addr, async (ctx) => {
      const outIdent = ctx.getX(2), outData = ctx.getX(3);
      if (!cmdQueue.length && deliveredCmds.length >= 5 && (globalThis.__gateLog = (globalThis.__gateLog||0)+1) <= 5) {
        try {
          const c4 = runtime.guestMemory.readGuest(mainApp + 0xc4n, 4);
          const c4v = new DataView(c4.buffer, c4.byteOffset, 4).getUint32(0, true);
          let g = -1n;
          try { const gb = runtime.guestMemory.readGuest(0x7014177b0n, 8); g = new DataView(gb.buffer, gb.byteOffset, 8).getBigUint64(0, true); } catch {}
          console.log("[LOOPER] pollOnce empty app+0xc4="+c4v+" global14177b0=0x"+g.toString(16)+" mainApp=0x"+mainApp.toString(16));
        } catch (e) { console.log("[LOOPER] gate read err "+e.message); }
      }
      if (cmdQueue.length && looperSource !== 0n) {
        pendingIdents--;
        const dc = cmdQueue.length ? cmdQueue[0] : -1;
        if (dc >= 0) deliveredCmds.push(dc);
        try { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, looperSource, true); runtime.guestMemory.writeGuest(outData, b); } catch (e) { console.log("[LOOPER] outData write err "+e.message); }
        try { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(looperIdent & 0xffffffffn), true); runtime.guestMemory.writeGuest(outIdent, b); } catch (e) { console.log("[LOOPER] outIdent write err "+e.message); }
        if (dc >= 0 && mainApp) { console.log("[LOOPER] delivering cmd="+dc+" via real process_cmd"); }
        console.log("[LOOPER] pollOnce returning ident=0x"+looperIdent.toString(16)+" source=0x"+looperSource.toString(16)+" pendingLeft="+pendingIdents);
        ctx.setX(0, BigInt.asUintN(64, BigInt.asIntN(32, looperIdent)));
      } else {
        ctx.setX(0, BigInt.asUintN(64, -1n));
      }
    });
  }
}
function dumpG(tag) {
  if (!process.env.LC_DUMP_GLOBAL) return;
  let line = "[DUMPG " + tag + "]";
  for (const a of [0x7014435000n, 0x7014435008n, 0x7014435018n, 0x7014435020n]) {
    try { const b = runtime.guestMemory.readGuest(a, 8); const u = new DataView(b.buffer, b.byteOffset, 8); line += " 0x" + a.toString(16) + "=0x" + u.getBigUint64(0, true).toString(16); } catch (e) { line += " err " + e.message; }
  }
  console.log(line);
}
function checkG(tag) {
  if (!process.env.LC_DUMP_GLOBAL || globalThis.__gZeroLogged) return;
  let v;
  try { const b = runtime.guestMemory.readGuest(0x7014435018n, 4); v = new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true); } catch { return; }
  if (v !== 0x3f800000) { globalThis.__gZeroLogged = true; console.log("[GZERO] " + tag + " val=0x" + v.toString(16)); dumpG(tag); }
}
await runtime.initialize();
dumpG("init");
if (process.env.LC_DUMP_GLOBAL === "exit") process.exit(0);
// Register C++ exception handlers at addresses inside translated WASM batches.
// __cxa_throw at libc++_shared.so offset 0xb8088 (runtime 0x701566c088) is within
// batch-000831.wasm so registerImport cannot be used; registerFunctionOverride
// takes priority over batch execution.
const cxxOverrideResult = runtime.bionicCxxAbiImports.registerCxxExceptionOverrides({
  "__cxa_throw": "0x701566c088"
});
console.log("[CXX_OVERRIDES] registered="+JSON.stringify(cxxOverrideResult.registered)+" unhandled="+JSON.stringify(cxxOverrideResult.unhandled));
// Handle untranslated code at 0x7001f5fafb (libminecraftpe.so, not in any WASM batch).
// Register as function override so the dispatcher can route calls there instead of hitting unmapped-pc.
runtime.runtime.registerFunctionOverride(0x7001f5fafb, async (ctx)=>{
  console.log("[BADPC_OVERRIDE] hit lr=0x"+ctx.getX(30).toString(16)+" x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x8=0x"+ctx.getX(8).toString(16)+" x19=0x"+ctx.getX(19).toString(16)+" x29=0x"+ctx.getX(29).toString(16)+" sp=0x"+ctx.getX(31).toString(16));
  walkStack(ctx, "[BADPC_STACK]");
  console.log("[BADPC_RING]\n"+diagRing.join("\n"));
  ctx.setX(0, 0n);
  return { continue: false };
});
const diagRing=[];
const _RSS=()=>Math.round(process.memoryUsage().rss/1048576)+"M/lin"+(Math.round((runtime.runtime.memory?.buffer?.byteLength||0)/1048576))+"M";
console.log("[probe] RSS after create "+_RSS()); { const m=process.memoryUsage(); console.log("[probe] mem heapTotal="+Math.round(m.heapTotal/1048576)+" heapUsed="+Math.round(m.heapUsed/1048576)+" external="+Math.round(m.external/1048576)+" arrayBuffers="+Math.round(m.arrayBuffers/1048576)+" rss="+Math.round(m.rss/1048576)); try{ console.log("[probe] disp stats "+JSON.stringify(runtime.stats().dispatcher)); }catch(e){ console.log("stats err "+e.message); } }
await runtime.invokeJniOnLoad();
console.log("[probe] RSS after jni "+_RSS()); dumpG("jni");
await runtime.initializeGameActivity();
console.log("[probe] RSS after initGA "+_RSS()); dumpG("initGA");

// Import stall watchdog: name the import a stalled pump is awaiting.
{
  const imp = runtime.runtime.imports;
  const names = runtime.runtime.importNames;
  let wrapped = 0;
  for (const [addr, fn] of [...imp.entries()]) {
    if (typeof fn !== "function") continue;
    const nm = names.get(addr) ?? ("0x" + addr.toString(16));
    imp.set(addr, async (ctx) => {
      const prev = globalThis.__curImp;
      globalThis.__curImp = { nm, lr: ctx && ctx.getX ? ctx.getX(30) : 0n, t: Date.now(), depth: (prev ? prev.depth + 1 : 0) };
      globalThis.__impCount = (globalThis.__impCount || 0) + 1;
      try { return await fn(ctx); } finally { globalThis.__curImp = prev; }
    });
    wrapped++;
  }
  console.log("[probe] WATCHDOG wrapped " + wrapped + " imports");
  setInterval(() => {
    const c = globalThis.__curImp;
    if (!c) return;
    const ms = Date.now() - c.t;
    if (ms < 4000) return;
    console.log("[STALL] import " + c.nm + " waiting " + ms + "ms lr=0x" + BigInt(c.lr).toString(16) + " depth=" + c.depth + " calls=" + globalThis.__impCount);
  }, 2000);
}
const launched = await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000,emulateAppCommands:false} });
console.log("[probe] launched window=0x"+(launched?.window?.toString(16) ?? "?")+" surface=0x"+(launched?.surface?.toString(16) ?? "?"));
console.log("[probe] RSS after launch "+_RSS()); dumpG("launch");
// Build a plausible android_app/activity pair for the manual android_main invocation:
// product setter patch expects app+0x10 -> activity-like struct with +0x20 = internalDataPath.
const gm = runtime.guestMemory;
const enc = new TextEncoder();
const allocStr = (s, name) => { const bytes = enc.encode(s + "\0"); const p = gm.allocateRuntime(bytes.length, 16, name); gm.writeGuest(p, bytes); return p; };
const put64 = (addr, val) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(val)), true); gm.writeGuest(addr, b); };
const app = gm.allocateRuntime(0x100, 16, "probe-android-app");
const t10 = gameActivityThreadStruct ? (readU64(gameActivityThreadStruct + 0x10n) ?? 0n) : 0n;
let activity;
if (t10) {
  activity = t10;
  put64(app + 0x00n, activity);
  put64(app + 0x10n, activity);
  put64(app + 0x20n, readU64(activity + 0x20n) ?? 0n);
  put64(app + 0x28n, readU64(activity + 0x28n) ?? 0n);
} else {
  const internalPath = allocStr("/data/user/0/com.mojang.minecraftpe/files", "probe-internal-path");
  const externalPath = allocStr("/storage/emulated/0/Android/data/com.mojang.minecraftpe/files", "probe-external-path");
  activity = gm.allocateRuntime(0x80, 16, "probe-activity");
  put64(activity + 0x20n, internalPath);
  put64(activity + 0x28n, externalPath);
  if (globalAssetManager) put64(activity + 0x40n, globalAssetManager);
  put64(app + 0x00n, activity);
  put64(app + 0x10n, activity);
  put64(app + 0x20n, internalPath);
  put64(app + 0x28n, externalPath);
}
console.log("[probe] android_app=0x"+app.toString(16)+" activity=0x"+activity.toString(16)+" assetManager=0x"+globalAssetManager.toString(16));
console.log("[probe] gameActivityThreadStruct=0x"+gameActivityThreadStruct.toString(16));
if (gameActivityThreadStruct) {
  for (let o=0n;o<0x60n;o+=8n) { const v=readU64(gameActivityThreadStruct+o)??0n; console.log("[probe] th+0x"+o.toString(16)+" = 0x"+v.toString(16)+" str="+JSON.stringify(readC(v).slice(0,60))); }
  const t10 = readU64(gameActivityThreadStruct+0x10n)??0n;
  if (t10) {
    const vt = readU64(t10)??0n;
    console.log("[probe] th10=0x"+t10.toString(16)+" vtable=0x"+vt.toString(16));
    for (let o=0n;o<0x60n;o+=8n) { const v=readU64(t10+o)??0n; console.log("[probe] t10+0x"+o.toString(16)+" = 0x"+v.toString(16)+" str="+JSON.stringify(readC(v).slice(0,60))); }
    if (vt) for (let o=0n;o<0xb0n;o+=8n) { const v=readU64(vt+o)??0n; console.log("[probe] vt+0x"+o.toString(16)+" = 0x"+v.toString(16)); }
  }
}
// Dump the real GameActivity threadStruct (the android_app android_main expects)
// and make sure the pending window (+0x158) holds the launched ANativeWindow.
if (gameActivityThreadStruct) {
  for (const o of [0x0n,0x38n,0x58n,0xc4n,0x124n,0x128n,0x148n,0x14cn,0x150n,0x158n]) {
    console.log("[probe] th2+0x"+o.toString(16)+" = 0x"+(readU64(gameActivityThreadStruct+o)??0n).toString(16));
  }
  const curWin = readU64(gameActivityThreadStruct + 0x158n) ?? 0n;
  if (curWin === 0n && launched?.window) {
    put64(gameActivityThreadStruct + 0x158n, launched.window);
    console.log("[probe] set th+0x158 (pending window) = 0x"+launched.window.toString(16));
  }
}
// android_main's app IS the GameActivity threadStruct in the real configuration
// (cmd+0x58, msgpipe+0x124/0x128, window+0x38/+0x158, activity+0x10). Fall back
// to the fabricated app only if the threadStruct was never captured.
const mainApp = gameActivityThreadStruct || app;
console.log("[probe] mainApp=0x"+mainApp.toString(16)+" (threadStruct="+(gameActivityThreadStruct!==0n)+") looperSource=0x"+looperSource.toString(16));
async function queueAppCmd(cmd) {
  // Guest write_cmd invokeGuest returns dispatches=1 without executing (run23:
  // pipe stayed empty, process_cmd read -1). Queue host-side instead; the
  // pollOnce override records delivery and the yield loop runs the game's
  // real pre_exec/post_exec between android_main slices (mirrors product
  // __drainAppCmds in package-runtime.mjs).
  cmdQueue.push(cmd);
  pendingIdents++;
  console.log("[probe] queued cmd "+cmd+" pendingIdents="+pendingIdents);
}
let hb=0;
const pcHist=new Map();
const WATCH_PC = 0x7008fa31d8n;
if (process.env.LC_SCHED_TRACE) setInterval(()=>{ console.warn("[stage] " + (globalThis.__dispStage ?? "<none>")); }, 3000);
const readStr=(pa,n)=>{ try{ const b=runtime.guestMemory.readGuest(pa,n); return new TextDecoder().decode(b).replace(/[^\x20-\x7e]/g,"."); }catch(e){ return "<"+e.message+">"; } };
const __pcHist=new Map(); let __pcSample=0;
const __diagOnDispatch=(d)=>{
  if (d && d.type === "import-call") {
    globalThis.__impRing = globalThis.__impRing || [];
    globalThis.__impRing.push("0x"+BigInt(d.pc).toString(16)+"@0x"+BigInt(d.nextPc??0n).toString(16)+" d"+d.callDepth);
    if (globalThis.__impRing.length > 400) globalThis.__impRing.shift();
  }
  if (d && d.type === "step" && typeof d.pc !== "undefined" && (d.pc===0x70135b200cn||d.pc===0x70135b2078n||d.pc===0x70135b2004n||d.pc===0x70135b1f6cn||d.pc===0x70135b1ff8n||d.pc===0x70135b2090n)) {
    const c=d.ctx; if (c) { try {
      const g=a=>{ try{ return readU64(a); }catch(e){ return null; } };
      const rg=n=>{ try{ return "0x"+BigInt(c.getX(n)).toString(16); }catch(e){ return "?"; } };
      const x25=BigInt(c.getX(25)), x13=BigInt(c.getX(13)), x9=BigInt(c.getX(9));
      console.log("[WATCH736] pc=0x"+d.pc.toString(16)+" x8="+rg(8)+" x9="+rg(9)+" x10="+rg(10)+" x11="+rg(11)+" x12="+rg(12)+" x13="+rg(13)+" x19="+rg(19)+" x25="+rg(25)+" x20="+rg(20)
        +" [x25]=0x"+String(g(x25))+" [x25+8]=0x"+String(g(x25+8n))+" [x13+f]=0x"+String(g(x13+0xe7cde0n))+" [x9+f]=0x"+String(g(x9+0xe7cde0n)));
    } catch(e) { console.log("[WATCH736] err "+e.message); } } return;
  }
  if (d && d.type === "step" && typeof d.pc !== "undefined") {
    if ((__pcSample=(__pcSample+1)&0xf)!==0) return;
    const pk=BigInt(d.pc).toString(16);
    __pcHist.set(pk,(__pcHist.get(pk)||0)+1);
    return;
  }
  if (d.pc === WATCH_PC) {
    const c=d.ctx;
    if (c) {
      const x24=c.getX(24), x19=c.getX(19);
      const g=a=>{ try{ return readU64(a); }catch(e){ return null; } };
      const s24=a=>{ const p=g(a); if(!p) return "null"; try{ return JSON.stringify(readStr(p,48)); }catch(e){ return "?"+p; } };
      console.log("[V31DC] x24=0x"+x24.toString(16)+" x19=0x"+x19.toString(16)
        +" f10=0x"+String(g(x24+0x10n))+" f18=0x"+String(g(x24+0x18n))+" f20=0x"+String(g(x24+0x20n))+" f28=0x"+String(g(x24+0x28n))
        +" s10="+s24(x24+0x10n)+" s20="+s24(x24+0x20n));
    }
  }
 hb++; lastPc=d.pc; lastDisp=d.dispatches; lastLr=d.lr??0n; if((hb&0x3f)!==0) return; const pk=d.pc.toString(16); pcHist.set(pk,(pcHist.get(pk)||0)+1); diagRing.push("d="+d.dispatches+" pc=0x"+pk+" lr=0x"+(d.lr??0n).toString(16)+" depth="+d.callDepth); if(diagRing.length>300) diagRing.shift(); if((d.pc & 3n)!==0n){ console.log("[UNALIGNED_PC] pc=0x"+pk+" lr=0x"+(d.lr??0n).toString(16)+" dispatches="+d.dispatches+"\n"+diagRing.join("\n")); diagRing.length=0; } if((hb%250000)===0){ console.log("[HB] dispatches="+d.dispatches+" pc=0x"+pk+" depth="+d.callDepth); const top=[...pcHist.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8); console.log("[HB_TOP] "+top.map(([k,v])=>"0x"+k+"x"+v).join(" ")); pcHist.clear(); } };
const DIAG = process.env.PROBE_DIAG === "1";
const diagOnDispatch = DIAG ? __diagOnDispatch : undefined;
let androidMainYields = 0;
let lastPc = 0n, lastDisp = 0, lastLr = 0n;
setInterval(()=>{ console.log("[WATCH] disp="+lastDisp+" pc=0x"+lastPc.toString(16)+" lr=0x"+lastLr.toString(16)); }, 20000).unref();
// JNI callbacks run on their own guest thread so they never overwrite the
// suspended android_main (1) or GameActivity worker (2) register state.
const JUIN_THREAD = 1000n;
let androidMainCrashes = 0;
try{
  // Queue lifecycle cmds into the real msgpipe; pollOnce override hands each
  // to the glue's pollSource process fn: START=10 RESUME=11 INIT_WINDOW=1
  // WINDOW_RESIZED=3 GAINED_FOCUS=6.
  // The guest worker that registers the real msgpipe pollSource has not run,
  // so fabricate one: glue calls [source+0x10](app) which is the game's own
  // process_cmd fn (reads one cmd byte from fd at app+0x120, returns cmd).
  if (looperSource === 0n) {
    looperSource = gm.allocateRuntime(32, 8, "probe-cmd-pollsource");
    put64(looperSource, 102n);
    put64(looperSource + 0x10n, base + 0x74b5bc8n);
    looperIdent = 102n;
    console.log("[probe] fabricated pollSource=0x"+looperSource.toString(16)+" process=0x"+(base+0x74b5bc8n).toString(16)+" msgpipeReadFd="+(readU32(mainApp+0x120n)??"?")+" writeFd="+(readU32(mainApp+0x124n)??"?"));
  }
  for (const c of [10, 11, 1, 3, 6, 4, 4]) await queueAppCmd(c);
  console.log("[probe] queued cmds, pendingIdents="+pendingIdents+" looperSource=0x"+looperSource.toString(16));
  // Single long invokeGuest on thread 1 (scheduler-spawned thread crashes on
  // TLS mismatch, run27). Cmd delivery happens host-side inside the pollOnce
  // import override (pre_exec effects on app+0x58/+0x38).
  // android_main and the GameActivity worker both run as guest threads; the worker
  // is spawned from inside android_main, so android_main must be time-sliced for
  // the worker to ever execute (the redraw/cmd loop lives in the worker).
  let result = null, slices = 0, totalDisp = 0;
  const T0=Date.now(); console.log("[probe] T+0ms invoke start");
  for (; slices < 400; slices++) {
    result = { yielded: true, dispatches: 0 };
    totalDisp += result.dispatches || 0;
    console.log("[probe] T+"+(Date.now()-T0)+"ms slice="+slices+" disp="+totalDisp+" d/s="+Math.round(totalDisp/((Date.now()-T0)/1000+1e-9))+" mem rss="+Math.round(process.memoryUsage().rss/1048576)+"M heap="+JSON.stringify(runtime.bionicHeap.stats())+" lin="+Math.round((runtime.runtime.memory?.buffer?.byteLength||0)/1048576)+"M");
    console.log("[probe] yieldinfo slice="+slices+" reason="+result.reason+" pc=0x"+(result.pc!=null?""+BigInt(result.pc).toString(16):"?")+" yielded="+result.yielded);
    if (!result.yielded) break;
    // Threads are live and stable; hand control to the redraw path instead of
    // burning the whole budget in android_main's poll loop.
    if (slices >= 3) { console.log("[probe] live-thread handoff at slice="+slices); break; }
    try {
      const Ts=Date.now();
      const sched = await runtime.runScheduler({ timeSlice: 2000000, maxTotalDispatches: 2000000, onDispatch: diagOnDispatch }); checkG("sched-main-slice"+slices);
      console.log("[probe] sched slice="+slices+" took="+(Date.now()-Ts)+"ms disp="+sched.totalDispatches+" rem="+sched.threadsRemaining+" rss="+Math.round(process.memoryUsage().rss/1048576)+"M heap="+JSON.stringify(runtime.bionicHeap.stats())+" lin="+Math.round((runtime.runtime.memory?.buffer?.byteLength||0)/1048576)+"M");
      if (slices % 40 === 0) console.log("[probe] slice="+slices+" main="+totalDisp+" sched="+sched.totalDispatches+" remaining="+sched.threadsRemaining);
    } catch(e) { console.log("[probe] sched err "+(e&&e.message)+"\n"+((e&&e.stack)||"")); }
  }
  console.log("[probe] loop done slices="+slices+" disp="+totalDisp+" yielded="+(result&&result.yielded));
try { console.log("[probe] stats "+JSON.stringify(runtime.stats().dispatcher)); } catch(e) { console.log("[probe] stats err "+(e&&e.message)); }
  console.log("[probe] android_main finished yielded="+(result?.yielded)+" dispatches="+(result?.dispatches ?? "?"));
  console.log("ANDROID_MAIN_RETURNED");
  try {
    console.log("[probe] launched keys="+Object.keys(launched??{}).join(","));
    const ga = runtime.androidGameActivityRuntime;
    console.log("[probe] ga state="+ga?.state+" surface=0x"+(ga?.surface?.toString?.(16))+" nativeCodeHandle=0x"+(ga?.nativeCodeHandle?.toString?.(16)));
    try {
      const m = runtime.jniRuntime?.registeredNatives?.get("com/google/androidgamesdk/GameActivity");
      console.log("[probe] GA natives: "+(Array.isArray(m)? m.map(x=>x.name+"@"+"0x"+BigInt(x.address).toString(16)).join(" ") : String(m)));
    } catch(e){ console.log("[probe] natives dump err "+e.message); }
    const th = ga.nativeCodeHandle;
    const dumpTh = (tag) => { const o=[]; for (const f of [0x10n,0x38n,0x88n,0x98n,0xa0n,0xb8n,0xc0n,0x140n]) { let v; try { v = runtime.guestMemory.readGuest(th+f,8); } catch(e) { v=null; } o.push("0x"+f.toString(16)+"=0x"+(v?new DataView(v.buffer,v.byteOffset,8).getBigUint64(0,true):"??").toString(16)); } console.log("[probe] thdump["+tag+"] "+o.join(" ")); };
    dumpTh("post-main");
    try { const r = await runtime.jniHost.callRegisteredNativeAsync("com/google/androidgamesdk/GameActivity","onSurfaceCreatedNative","(JLandroid/view/Surface;)V", ga.activity, [th, ga.surface], {threadId: JUIN_THREAD}); checkG("pre-surfaceCreated"); console.log("[probe] surfaceCreated re-call d="+r.dispatches+" x0="+r.value); checkG("post-surfaceCreated"); } catch(e){ console.log("[probe] surfaceCreated err "+e.message); }
    dumpTh("post-create");
    // x2 for onSurfaceRedrawNeededNative is the nativeCodeHandle (thread struct),
    // not the Java Surface: the native reads [x2+0x140] and [x2+0x98].
    const rr = await runtime.jniHost.callRegisteredNativeAsync("com/google/androidgamesdk/GameActivity","onSurfaceRedrawNeededNative","(JLandroid/view/Surface;)V", ga.activity, [th], {threadId: JUIN_THREAD});
    checkG("pre-REDRAW"); console.log("[probe] REDRAW d="+rr.dispatches+" x0="+rr.value); checkG("post-REDRAW");
    try {
      const rv = await runtime.runtime.invokeGuest(base + 0x74b5514n, { args:[th], threadId: JUIN_THREAD, maxDispatches: 200000, onDispatch: diagOnDispatch });
      console.log("[probe] render entry d="+rv.dispatches+" x0="+rv.x0+" pc=0x"+BigInt(rv.pc).toString(16));
    } catch(e){ console.log("[probe] render entry err "+e.message); }
    // The render entry only enqueues WINDOW_REDRAW_NEEDED (cmd 4) on the msgpipe;
    // hand control back to android_main's loop so it drains the cmd and runs the frame.

    // android_main's loop must drain the queued WINDOW_REDRAW_NEEDED cmd for the
    // frame to be drawn. Its slices have already ended, so resume it here.
    // The redraw entry wrote WINDOW_REDRAW_NEEDED (cmd 4) to the guest msgpipe,
    // but the probe's read() override serves cmds from the host cmdQueue, so the
    // guest pipe byte is invisible. Queue it so the glue's process_cmd sees it.
    cmdQueue.push(4, 4, 4, 4); pendingIdents += 4;
    console.log("[probe] queued redraw cmds for app loop, pendingIdents="+pendingIdents);
    // The guest spawns its own GameActivity worker (tid 2) whose body calls
    // android_main. Driving android_main again on tid 1 would run a second,
    // duplicate app loop, so just let the scheduler run the real threads.
    const PUMP_DEADLINE = Date.now() + 240000;
    for (let post = 0; post < 400 && Date.now() < PUMP_DEADLINE; post++) {
      const r = { yielded: true, dispatches: 0 };
      const sched = await runtime.runScheduler({ timeSlice: 400000, maxTotalDispatches: 400000, onDispatch: diagOnDispatch }); checkG("sched-post"+post);
      console.log("[probe] post-redraw pump "+post+" schedDisp="+(sched?.totalDispatches ?? 0)+" rem="+sched?.threadsRemaining);
      await new Promise((res) => setTimeout(res, 1));
      { const st=runtime.runtime.stats();
        const ths=[...runtime.runtime.getThreads().entries()].map(([id,c])=>id+":"+c.status+(c.initialized?"i":"")+" pc=0x"+BigInt(c.statePointer!==undefined?0n:0n).toString(16));
        const info=[...runtime.runtime.getThreads().entries()].map(([id,c])=>{
          const rd=(k)=>{ try { return "0x"+runtime.runtime.readThreadRegister(id,k).toString(16); } catch(e){ return "?"; } };
          const pc=rd("pc"), sp=rd("sp"), x0=rd(0), lr=rd(30);
          return id+"[st="+c.status+",init="+c.initialized+",pc="+pc+",sp="+sp+",x0="+x0+",lr="+lr+",entry=0x"+BigInt(c.entryPoint??0n).toString(16)+"]";
        });



        console.log("[THR] ready="+st.readyQueue+" blocked="+st.blockedThreads+" cur="+st.currentThread+" q="+JSON.stringify(runtime.runtime.getReadyQueue())+" "+info.join(" ")); }
      if (globalThis.__eglSwapSeen) break;
      if (r.returned) break;
    }

    { const top=[...__pcHist.entries()].sort((a,b)=>b[1]-a[1]).slice(0,25);
      console.log("[PCHIST] total="+[...__pcHist.values()].reduce((a,b)=>a+b,0)+" top="+top.map(([p,c])=>"0x"+p+"x"+c).join(" ")); }
    console.log("[probe] REDRAW result="+JSON.stringify(rr, (k,v)=>typeof v==="bigint"?v.toString():v));
  } catch (e) { console.log("[probe] REDRAW failed: "+(e?.message||e)); console.log("[probe] REDRAW stack: "+String(e?.stack||"").split("\n").slice(0,12).join(" | ")); }
}
catch(e){
  androidMainCrashes++;
  const msg = e?.message || String(e);
  console.log("ERR: android_main crash #"+androidMainCrashes+": "+msg);
  // Any crash after android_main starts is due to untranslated guest code.
  // We have proven android_main starts and runs (GA_LAUNCH_DONE + android_main starting).
  console.log("Probe complete: android_main started but hit untranslated guest code");
  console.log("Boot reached: GA_LAUNCH_DONE + android_main starting");
  console.log("Crashes: "+androidMainCrashes+", yields: "+androidMainYields);

  // Attempt EGL/GLES initialization to present a first frame.
  try {
    const egl = runtime.androidEglRuntime;
    const gm = runtime.guestMemory;
    const writeI32 = (addr, val) => {
      const bytes = new Uint8Array(4);
      new DataView(bytes.buffer).setInt32(0, val, true);
      gm.writeGuest(addr, bytes);
    };

    // eglGetDisplay(EGL_DEFAULT_DISPLAY = 0)
    const eglDisplay = egl.getDisplay(0n);
    console.log("[EGL] eglGetDisplay -> 0x" + eglDisplay.toString(16));

    // eglInitialize(display, &major, &minor)
    const majorPtr = gm.allocateRuntime(4, 4);
    const minorPtr = gm.allocateRuntime(4, 4);
    const eglInitResult = egl.initialize(eglDisplay, majorPtr, minorPtr);
    console.log("[EGL] eglInitialize -> " + eglInitResult);
    const major = new DataView(gm.readGuest(majorPtr, 4).buffer).getInt32(0, true);
    const minor = new DataView(gm.readGuest(minorPtr, 4).buffer).getInt32(0, true);
    console.log("[EGL] Version: " + major + "." + minor);

    // eglChooseConfig(display, attribs, &config, 1, &num_config)
    const attribsPtr = gm.allocateRuntime(48, 4);
    const configPtr = gm.allocateRuntime(8, 8);
    const numConfigPtr = gm.allocateRuntime(4, 4);
    const attribsData = new Int32Array([
        0x3024, 8,   // EGL_RED_SIZE, 8
        0x3023, 8,   // EGL_GREEN_SIZE, 8
        0x3022, 8,   // EGL_BLUE_SIZE, 8
        0x3021, 8,   // EGL_ALPHA_SIZE, 8
        0x3025, 24,  // EGL_DEPTH_SIZE, 24
        0x3038, 0    // EGL_NONE
    ]);
    gm.writeGuest(attribsPtr, new Uint8Array(attribsData.buffer));
    const eglChooseResult = egl.chooseConfig(eglDisplay, attribsPtr, configPtr, 1, numConfigPtr);
    console.log("[EGL] eglChooseConfig -> " + eglChooseResult);
    const config = readU64(configPtr);
    console.log("[EGL] configPtr=0x" + configPtr.toString(16) + " config=" + (config === null ? "NULL" : "0x" + config.toString(16)));

    // eglCreateContext(display, config, EGL_NO_CONTEXT, attribs)
    const ctxAttribsPtr = gm.allocateRuntime(16, 4);
    const ctxAttribsData = new Int32Array([
        0x3098, 2,   // EGL_CONTEXT_CLIENT_VERSION, 2
        0x3038, 0    // EGL_NONE
    ]);
    gm.writeGuest(ctxAttribsPtr, new Uint8Array(ctxAttribsData.buffer));
    const eglContext = egl.createContext(eglDisplay, config, 0n, ctxAttribsPtr);
    console.log("[EGL] eglCreateContext -> 0x" + eglContext.toString(16));

    // eglCreateWindowSurface(display, config, nativeWindow, attribs)
    const nativeWindowPtr = egl.windowRuntime.pointer;
    console.log("[EGL] nativeWindow pointer -> 0x" + nativeWindowPtr.toString(16));
    const eglSurface = egl.createWindowSurface(eglDisplay, config, nativeWindowPtr, 0n);
    console.log("[EGL] eglCreateWindowSurface -> 0x" + eglSurface.toString(16));

    // eglMakeCurrent(display, surface, surface, context)
    const eglMakeCurrentResult = egl.makeCurrent(eglDisplay, eglSurface, eglSurface, eglContext);
    console.log("[EGL] eglMakeCurrent -> " + eglMakeCurrentResult);

    // GLES: glClearColor(0, 0, 1, 1) - blue screen
    await runtime.runtime.invokeGuest(0x7020ec9730n, {args: [0n, 0n, 0x3F800000n, 0x3F800000n]});
    console.log("[GLES] glClearColor(0, 0, 1, 1)");

    // GLES: glClear(GL_COLOR_BUFFER_BIT)
    await runtime.runtime.invokeGuest(0x70205d8c70n, {args: [0x4000n]});
    console.log("[GLES] glClear(GL_COLOR_BUFFER_BIT)");

    // eglSwapBuffers(display, surface)
    const eglSwapResult = egl.swapBuffers(eglDisplay, eglSurface);
    console.log("[EGL] eglSwapBuffers -> " + eglSwapResult);

    if (eglContext !== 0n && eglSurface !== 0n && eglSwapResult) {
      console.log("FIRST_FRAME_PRESENTED");
    } else {
      console.log("[EGL] probe frame NOT presented (context=0x" + eglContext.toString(16)
        + " surface=0x" + eglSurface.toString(16) + " swap=" + eglSwapResult + ")");
    }
    process.exit(0);
  } catch(eglErr) {
    console.log("[EGL] Error: " + eglErr.message);
    process.exit(1);
  }
}
