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
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 10000000, surfaceWidth:960, surfaceHeight:540 });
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
  if (name === "__cxa_throw") { 
    runtime.runtime.imports.set(addr, async (ctx)=>{
      const lr = ctx.getX(30);
      // Suppress all C++ exceptions - in a browser we can't unwind properly,
      // so pretend the throwing call succeeded.
      console.log("[CXA_THROW] suppressed lr=0x"+lr.toString(16));
      ctx.setX(0, 0n);
      return { continue: false };
    }); 
  }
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
runtime.runtime.registerFunctionOverride(base + 0x15661cecn, async (ctx)=>{
  console.log("[STD_TERMINATE] suppressed lr=0x"+ctx.getX(30).toString(16));
  ctx.setX(0, 0n);
  ctx.setPc(BigInt("0x7007ba0640"));
  return { continue: false };
});
// std::thread destructor calls std::terminate if thread is joinable.
// Since we never create real threads, override to return immediately.
runtime.runtime.registerFunctionOverride(BigInt("0x70156a0000"), async (ctx)=>{
  console.log("[THREAD_DTOR] suppressed x0=0x"+ctx.getX(0).toString(16)+" lr=0x"+ctx.getX(30).toString(16));
  ctx.setX(0, 0n);
  return { continue: false };
});
// BootstrapConfig::initialize() "already initialized" path calls std::terminate().
// Override to return immediately since config is already initialized from constructors.
runtime.runtime.registerFunctionOverride(BigInt("0x7007ba5e24"), async (ctx)=>{
  console.log("[BOOTSTRAP_CTOR] suppressed double-init lr=0x"+ctx.getX(30).toString(16));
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
  console.log("[parseC enter] g=0x"+parseCArgs.g.toString(16)+" src=0x"+parseCArgs.src.toString(16)+" len="+parseCArgs.len);
  dump("G", parseCArgs.g);
  return false;
});
runtime.runtime.registerFunctionOverride(base+0x13616ff4n, async (ctx)=>{ console.log("[parseD] obj+0xc="+readU32(ctx.getX(0)+0xcn)+" obj+0x50="+readU32(ctx.getX(0)+0x50n)); return false; });
runtime.runtime.registerFunctionOverride(base+0x1361a9acn, async (ctx)=>{ console.log("[jsonErr] x0=0x"+ctx.getX(0).toString(16)); if(inParseC){ console.log(" events(last20):"); for(const e of events.slice(-20)) console.log("  "+e); inParseC=false; } return false; });
const origInvoke = runtime.runtime.invokeGuest.bind(runtime.runtime);
// hook onDispatch by wrapping invokeGuest? not exposed. Instead use registerFunctionOverride on common callees.
for (const name of ["__emutls_get_address","malloc","free","realloc","memcpy","memmove","memset","strlen","strcmp","__stack_chk_fail"]) {
  for (const [addr,n] of runtime.runtime.importNames.entries()) if(n===name){
    const orig=runtime.runtime.imports.get(addr);
    runtime.runtime.imports.set(addr, async (ctx)=>{
      if(inParseC && events.length<200) events.push(name+" x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" x2=0x"+ctx.getX(2).toString(16));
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
  console.log("[CXA_THROW] exc=0x"+ctx.getX(0).toString(16)+" typeinfo=0x"+ti.toString(16)+" typeName="+JSON.stringify(namePtr?readC(namePtr):null)+" dtor=0x"+ctx.getX(2).toString(16)+" lr=0x"+ctx.getX(30).toString(16));
  walkStack(ctx,"throw");
  const exc=ctx.getX(0);
  for(let o=0n;o<0x60n;o+=8n){ const v=readU64(exc+o); let s=""; try{ const t=readC(v); if(t && t!=="<e>" && t.length>=3 && [...t].every(c=>c.charCodeAt(0)>=9)) s=" str="+JSON.stringify(t.slice(0,100)); }catch{} console.log("  exc+0x"+o.toString(16)+" = 0x"+(v??0n).toString(16)+s); }
  return false;
});
runtime.runtime.registerFunctionOverride(lib6Bias + 0x9cee0n, async (ctx)=>{ console.log("[STD_TERMINATE] lr=0x"+ctx.getX(30).toString(16)); walkStack(ctx,"terminate"); return false; });
runtime.runtime.registerFunctionOverride(lib6Bias + 0xcbae8n, async (ctx)=>{ const bc=readU64(base+0x14435000n); const bk=readU64(base+0x14434ff8n); const sz=readU32(base+0x14435010n); const mlf=readU32(base+0x14435018n); console.log("[__next_prime] n=0x"+ctx.getX(0).toString(16)+" ("+ctx.getX(0)+") lr=0x"+ctx.getX(30).toString(16)+" bucketCount=0x"+(bc??0n).toString(16)+" buckets=0x"+(bk??0n).toString(16)+" size="+sz+" mlfBits=0x"+(mlf??0).toString(16)+" mlfFloat="+new DataView(new Uint32Array([mlf??0]).buffer).getFloat32(0,true)); return false; });
runtime.runtime.registerFunctionOverride(base+0x136cff70n, async (ctx)=>{ const tp=ctx.getX(0); const nc=ctx.getX(1); try{ const b8=ctx.readGuest(tp+8n,8); const cur=new DataView(b8.buffer).getBigUint64(0,true); console.log("[sub_136cff70] ENTER tablePtr=0x"+tp.toString(16)+" newCount="+nc+" curBucketCount=0x"+cur.toString(16)); }catch(e){ console.log("[sub_136cff70] ENTER tablePtr=0x"+tp.toString(16)+" newCount="+nc+" readErr="+e.message); } return false; });
runtime.runtime.registerFunctionOverride(base+0x137a4784n, async (ctx)=>{ console.log("[table_ctor enter] mlfBits=0x"+(readU32(base+0x14435018n)??0).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x137b4600n, async (ctx)=>{ console.log("[mutex_init_137b4600] x0=0x"+ctx.getX(0).toString(16)+" mlfBits=0x"+(readU32(base+0x14435018n)??0).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x133c5ea4n, async (ctx)=>{ const S=readU64(base+0x143bba78n); const f10=S?readU64(S+0x10n):null; const f20=f10?readU64(f10+0x20n):null; console.log("[trapfn_133c5ea4 enter] x0=0x"+ctx.getX(0).toString(16)+" S=0x"+(S??0n).toString(16)+" *(S+0x10)=0x"+(f10??0n).toString(16)+" *(f10+0x20)=0x"+(f20??0n).toString(16)+" path="+JSON.stringify(f20?readC(f20):null)+" lr=0x"+ctx.getX(30).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x133ec410n, async (ctx)=>{ console.log("[sub_133ec410 enter] x0=0x"+ctx.getX(0).toString(16)+" x8(sret)=0x"+ctx.getX(8).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x133ec060n, async (ctx)=>{ console.log("[sub_133ec060 enter] x0=0x"+ctx.getX(0).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); return false; });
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
runtime.runtime.registerFunctionOverride(base+0x70ba60cn, async (ctx)=>{ console.log("[cpufileA] path="+JSON.stringify(readC(ctx.getX(0)).slice(0,80))); return false; });
runtime.runtime.registerFunctionOverride(base+0x70ba7c0n, async (ctx)=>{ console.log("[cpufileB] path="+JSON.stringify(readC(ctx.getX(0)).slice(0,80))); return false; });
runtime.runtime.registerFunctionOverride(base+0x70b2420n, async (ctx)=>{ console.log("[cpuinfo_init_routine enter] lr=0x"+ctx.getX(30).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x70b2330n, async (ctx)=>{ console.log("[cpuinfo_initialize enter] lr=0x"+ctx.getX(30).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x70b1a2cn, async (ctx)=>{ console.log("[cpuinfo_get_cores enter] lr=0x"+ctx.getX(30).toString(16)+" initFlag="+(readU32(base+0x1413cb1cn)&0xff)); return false; });
runtime.runtime.registerFunctionOverride(base+0x137026c4n, async (ctx)=>{ console.log("[producer 137026c4 enter] w0=0x"+ctx.getX(0).toString(16)+" x8(out)=0x"+ctx.getX(8).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); return false; });
runtime.runtime.registerFunctionOverride(base+0x13701bc8n, async (ctx)=>{ console.log("[worker 13701bc8 enter] x0=0x"+ctx.getX(0).toString(16)+" x1=0x"+ctx.getX(1).toString(16)+" w2=0x"+ctx.getX(2).toString(16)+" w3=0x"+ctx.getX(3).toString(16)+" lr=0x"+ctx.getX(30).toString(16)); return false; });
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
runtime.runtime.registerFunctionOverride(BigInt("0x701362929c"), async (ctx)=>{ 
  console.log("[THREAD_CTOR] suppressed sub_1362929c x0=0x"+ctx.getX(0).toString(16)+" lr=0x"+ctx.getX(30).toString(16));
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
let globalAssetManager = 0n;
let gameActivityThreadStruct = 0n;
let mutexLogCount = 0;
const mutexHistory = new Map();
const mutexWords = (p) => { try { return [0,4,8,12,16,20].map(o => readU32(BigInt(p) + BigInt(o))); } catch { return []; } };
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name.startsWith("AAsset") || name === "pthread_create" || name === "pthread_mutex_lock" || name === "pthread_mutex_trylock" || name === "pthread_mutex_unlock" || name === "pthread_mutex_init" || name === "pthread_cond_wait" || name === "pthread_cond_timedwait" || name === "syscall" || name === "arc4random_buf" || name === "getrandom" || name === "openat" || name === "__openat" || name === "openat64" || name === "__openat_2" || name === "fopen" || name === "fopen64" || name === "open" || name === "open64" || name === "__open_2" || name === "getauxval" || name === "sched_getaffinity" || name === "sysconf" || name === "__read_chk" || name === "__pread64_chk" || name === "read" || name === "pread64") {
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
      if (!isMutex && !isCondWait) console.log("[IMP "+name+"] args "+a+extra+" lr=0x"+ctx.getX(30).toString(16));
      if (name === "pthread_create" && ctx.getX(2) === 0x70074b5a48n) gameActivityThreadStruct = ctx.getX(3);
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
      if (!isMutex && !isCondWait) console.log("[IMP "+name+"] -> x0=0x"+ctx.getX(0).toString(16));
      return r;
    });
  }
}
await runtime.initialize();
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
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
let hb=0;
let androidMainYields = 0;
let androidMainCrashes = 0;
try{
  let result = await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[app], threadId: 1n, maxDispatches: 1000000, yieldOnBudget: true, onDispatch: (d)=>{ hb++; if((hb%500000)===0) console.log("[HB] dispatches="+d.dispatches+" pc=0x"+d.pc.toString(16)+" depth="+d.callDepth); } });
  while (result.yielded) {
    androidMainYields++;
    console.log("[PROBE] android_main yielded (yield#"+androidMainYields+", reason="+result.reason+"), running scheduler...");
    const sched = await runtime.runScheduler({ maxTotalDispatches: 5000000 });
    console.log("[PROBE] scheduler done: totalDispatches="+sched.totalDispatches+" threadsRemaining="+sched.threadsRemaining);
    result = await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[app], threadId: 1n, maxDispatches: 1000000, yieldOnBudget: true, onDispatch: (d)=>{ hb++; if((hb%500000)===0) console.log("[HB] dispatches="+d.dispatches+" pc=0x"+d.pc.toString(16)+" depth="+d.callDepth); } });
  }
  console.log("ANDROID_MAIN_RETURNED");
}
catch(e){
  androidMainCrashes++;
  console.log("ERR: android_main crash #"+androidMainCrashes+": "+e?.message);
  console.log("Running scheduler to let other threads progress...");
  const sched = await runtime.runScheduler({ maxTotalDispatches: 5000000 });
  console.log("Scheduler done: totalDispatches="+sched.totalDispatches+" threadsRemaining="+sched.threadsRemaining);
  if (androidMainCrashes < 3) {
    console.log("Retrying android_main...");
    try {
      let result2 = await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[app], threadId: 1n, maxDispatches: 1000000, yieldOnBudget: true, onDispatch: (d)=>{ hb++; if((hb%500000)===0) console.log("[HB] dispatches="+d.dispatches+" pc=0x"+d.pc.toString(16)+" depth="+d.callDepth); } });
      while (result2.yielded) {
        androidMainYields++;
        const sched2 = await runtime.runScheduler({ maxTotalDispatches: 5000000 });
        result2 = await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[app], threadId: 1n, maxDispatches: 1000000, yieldOnBudget: true, onDispatch: (d)=>{ hb++; if((hb%500000)===0) console.log("[HB] dispatches="+d.dispatches+" pc=0x"+d.pc.toString(16)+" depth="+d.callDepth); } });
      }
      console.log("ANDROID_MAIN_RETURNED on retry");
    } catch(e2) {
      console.log("ERR: android_main retry crash: "+e2?.message);
    }
  }
  console.log("Probe complete. androidMainYields="+androidMainYields+" crashes="+androidMainCrashes);
}
