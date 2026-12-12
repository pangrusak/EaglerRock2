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
const runtime=await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: ()=>{}, maxGuestDispatches: 500000, surfaceWidth:960, surfaceHeight:540 });
const readC=(p)=>{try{if(!p||p===0n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU16=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,2); return new DataView(runtime.guestMemory.memory.buffer).getUint16(off,true);}catch{return null;}};
const writeBytes=(p,bytes)=>{const off=runtime.guestMemory.guestToOffset(p,bytes.length); new Uint8Array(runtime.guestMemory.memory.buffer).set(bytes,off);};
function resolveAddr(a){ const libs=runtime.librarySet?.libraries; if(!libs) return "0x"+a.toString(16); for(const [name,m] of libs){ const map=m.mapping; if(!map) continue; const start=BigInt(map.guestStart??0), end=BigInt(map.guestEnd??0), bias=BigInt(map.loadBias??0); if(a>=start&&a<end) return name+"+0x"+(a-bias).toString(16);} return "0x"+a.toString(16); }
const base=0x7000000000n;
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async ()=>{ throw new Error("ABORT_HIT"); }); }
  if (name === "android_set_abort_message") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT_MSG]", JSON.stringify(readC(ctx.getX(0)))); ctx.setX(0,0n); }); }
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ ctx.setX(0,0n); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();

const malloc = [...runtime.runtime.importNames.entries()].find(([,n])=>n==="malloc")?.[0];
async function gmalloc(sz){ const r=await runtime.runtime.invokeGuest(malloc,{args:[BigInt(sz)]}); return r; } // invokeGuest returns x0? no returns result object
// easier use internal alloc
function readX0(){ return runtime.runtime.registers?.getX?.(0); }

// allocate via guest malloc import
async function callMalloc(sz){
  // use invokeGuest on the import address? imports are registered by addr; invokeGuest works on function addresses.
  // but malloc is an import; easier call through a tiny wrapper: just use runtime.runtime.invokeGuest on malloc plt? not easy.
  // alternative: use guestMemory allocator
  return 0n;
}

// simplest: reuse the known bootstrap global buffer/state
const globalState = base + 0x143bd890n;
const jsonBuf = base + 0x143bc690n;
const localState = base + 0x7021811d20n; // from earlier (stack addr) - but stack not stable. bad.

// Better: manually do the same sequence as game.
function dumpState(label, obj, n=0x80){
  console.log("== "+label+" ==");
  for(let o=0;o<n;o+=8){ const u64=readU64(obj+BigInt(o)); const u32=readU32(obj+BigInt(o)); console.log(" +0x"+o.toString(16)+" u64=0x"+((u64??0n).toString(16))+" u32="+u32); }
}

async function testParse(name, jsonStr){
  console.log("\n### TEST",name);
  // reset global state like parseA would copy local
  // call parseA: x0=globalState, x1=localStateSrc. But we need local state prepared.
  // Easier: emulate parseA by zeroing global state first 0x58 bytes and copying from a prepared local
  const mem = new Uint8Array(runtime.guestMemory.memory.buffer);
  // zero global state
  const gsOff = runtime.guestMemory.guestToOffset(globalState, 0x100);
  mem.fill(0, gsOff, gsOff+0x100);
  // write json
  const bytes = Buffer.from(jsonStr, "utf8");
  const jbOff = runtime.guestMemory.guestToOffset(jsonBuf, bytes.length+16);
  mem.set(bytes, jbOff);
  mem[jbOff+bytes.length]=0;
  // setup globalState as parseA would: it copies 0x20 bytes from x1 (q2,q1) then sets rest
  // parseA: ldur q0,[x1,#0xd] etc? Wait look at parseA disasm: ldurb/ldp q2,q1 from [x1], stores to [x0], zeros [x0+0x50], stores q2,q1,q0,q0,q0...
  // Actually easier to just call the real bootstrap init path? no, it reads from asset.
  // Let's call parseC directly with globalState as x0.
  // But parseC expects globalState to have certain fields initialized (reads [x19+0x10] etc).
  // From dump: globalState+0x10 = buf ptr (start), +0x18 = something (3752/0xea8). +0x68 = 0x101. +0 was end ptr.
  // parseA sets up local state from [x1] (a source state struct). 
  // Simpler: construct the state manually.
  const dv = new DataView(runtime.guestMemory.memory.buffer);
  // mimic state seen before parseC: +0=end ptr, +8=?, +10=start ptr, +18=cap/size? +68=flags?
  // before parseC in real run: pre+0=481375799272 (end), pre+8=0, pre+10=start, pre+18=3752, pre+50=0, pre+68 not shown
  // but parseC reads [x19+0x10] (x8) and uses it as parse pointer.
  dv.setBigUint64(gsOff+0x10, jsonBuf, true); // start/current
  dv.setBigUint64(gsOff+0x0, jsonBuf + BigInt(bytes.length), true); // end
  dv.setBigUint64(gsOff+0x18, 0xea8n, true);
  dv.setUint32(gsOff+0x50, 0, true);
  dv.setUint32(gsOff+0x68, 0x101, true);
  // call parseC: (state, begin, len?)
  try {
    const r = await runtime.runtime.invokeGuest(base+0x1361715cn, { args:[globalState, jsonBuf, BigInt(bytes.length)] , maxDispatches: 500000 });
    console.log("parseC returned");
  } catch(e) {
    console.log("parseC err", e?.message);
  }
  dumpState("globalState after", globalState, 0x90);
  // call parseD on a local-state-like object? in real run parseD got local state 0x7021811d20
  // but maybe check globalState+0xc directly
  console.log("global +0xc =", readU32(globalState+0xcn));
}

await testParse("original", '{"profile":{"default_verbosity":"default","category_verbosity":{"Example1":"default","Example2":"none","Example3":"retail","Example4":"retailplus","Example5":"dev","Example6":"verbose","Example7":"trace","Main Loop":"default"}}}');
await testParse("minimal", '{"profile":{}}');
await testParse("empty", '{}');
