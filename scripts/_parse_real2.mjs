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
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const base=0x7000000000n;
function resolveAddr(a){ const libs=runtime.librarySet?.libraries; if(!libs) return "0x"+a.toString(16); for(const [name,m] of libs){ const map=m.mapping; if(!map) continue; const start=BigInt(map.guestStart??0), end=BigInt(map.guestEnd??0), bias=BigInt(map.loadBias??0); if(a>=start&&a<end) return name+"+0x"+(a-bias).toString(16);} return "0x"+a.toString(16); }
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[ABORT]"); throw new Error("ABORT_HIT"); }); }
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ ctx.setX(0,0n); }); }
  if (name === "__strncpy_chk2") { const orig=runtime.runtime.imports.get(addr); runtime.runtime.imports.set(addr, async (ctx)=>{ console.log("[CHK2] lr="+resolveAddr(ctx.getX(30))+" n="+ctx.getX(2)+" dstLen="+ctx.getX(3)+" osrc="+ctx.getX(4)); try{return await orig(ctx);}catch(e){ console.log(" CHK2 throw",e?.message); throw e;} }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();

const malloc = [...runtime.runtime.importNames.entries()].find(([,n])=>n==="malloc")?.[0];
async function gmalloc(sz){ const r = await runtime.runtime.invokeGuest(malloc,{args:[BigInt(sz)], maxDispatches:100000}); return r; }
function writeBytes(p, bytes){ const off=runtime.guestMemory.guestToOffset(BigInt(p),bytes.length); new Uint8Array(runtime.guestMemory.memory.buffer).set(bytes,off); }
function dump(obj, name){ console.log("=="+name); for(const o of [0,8,0xc,0x10,0x18,0x20,0x28,0x30,0x38,0x40,0x48,0x50,0x58,0x60,0x68]){ const a=BigInt(obj)+BigInt(o); console.log(" +"+o.toString(16)+" u32="+readU32(a)+" u64=0x"+((readU64(a))??0n).toString(16))); } }

async function test(name,json){
  console.log("\n###",name,"len="+json.length);
  const g = BigInt(await gmalloc(0x200));
  const l = BigInt(await gmalloc(0x200));
  const buf = BigInt(await gmalloc(json.length+32));
  for(const p of [g,l]){ const off=runtime.guestMemory.guestToOffset(p,0x200); new Uint8Array(runtime.guestMemory.memory.buffer).fill(0,off,off+0x200); }
  const bytes=Buffer.from(json,"utf8");
  writeBytes(buf, bytes);
  // also put NUL
  const off=runtime.guestMemory.guestToOffset(buf+BigInt(bytes.length),1); new Uint8Array(runtime.guestMemory.memory.buffer)[off]=0;
  await runtime.runtime.invokeGuest(base+0x13617004n,{args:[g,l],maxDispatches:100000});
  await runtime.runtime.invokeGuest(base+0x13617148n,{args:[g,l],maxDispatches:100000});
  try {
    await runtime.runtime.invokeGuest(base+0x1361715cn,{args:[g,buf,BigInt(bytes.length)],maxDispatches:2000000});
    console.log("parseC ok");
  } catch(e){ console.log("parseC err", e?.message); }
  dump(g,"G"); dump(l,"L");
  try {
    const r = await runtime.runtime.invokeGuest(base+0x13616ff4n,{args:[l],maxDispatches:100000});
    console.log("parseD returned", r);
  } catch(e){ console.log("parseD err", e?.message); }
  console.log("L+0xc =", readU32(l+0xcn));
}

await test("empty","{}");
await test("simple", '{"a":1}');
await test("profile-empty", '{"profile":{}}');
await test("bootstrap-min", '{"profile":{"default_verbosity":"default","category_verbosity":{}}}');
