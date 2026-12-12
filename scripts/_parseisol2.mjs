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
const readC=(p)=>{try{if(!p||p<0x1000n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const base=0x7000000000n;
function dump(name,p, len=0x90){ console.log("=="+name); for(let o=0;o<len;o+=8){ const a=BigInt(p)+BigInt(o); console.log(" +"+o.toString(16)+" u32="+readU32(a)+" i32="+((readU32(a)??0)|0)+" u64=0x"+((readU64(a))??0n).toString(16)); } }
function alloc(sz){ return BigInt(runtime.guestMemory.allocateRuntime(sz,16,"t")); }
function writeBytes(p, bytes){ const off=runtime.guestMemory.guestToOffset(BigInt(p),bytes.length); new Uint8Array(runtime.guestMemory.memory.buffer).set(bytes,off); }
function zero(p,len){ const off=runtime.guestMemory.guestToOffset(BigInt(p),len); new Uint8Array(runtime.guestMemory.memory.buffer).fill(0,off,off+len); }
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "abort") { runtime.runtime.imports.set(addr, async ()=>{ console.log("[ABORT]"); throw new Error("ABORT_HIT"); }); }
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ ctx.setX(0,0n); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();

async function runCase(label, jsonText) {
  console.log('\n### '+label);
  const g = alloc(0x200); const l = alloc(0x200); const src = alloc(jsonText.length+16);
  zero(g,0x200); zero(l,0x200);
  const bytes=Buffer.from(jsonText,'utf8'); writeBytes(src,bytes);
  // seed g as real parseA would produce when given l with begin/end pointers
  // Real G before parseC: +0=some ptr +10=src +18=len? and +60=1 +68=0x101
  // Easier: call parseA with l containing qwords matching real layout
  // From real trace: G before parseC = {+0:0x70143bc7e8,+10:src,+18:3752(0xea8),+60:1,+68:0x101}
  // L in parseA was {+0:0,+8:0,+10:0,+18:0x100000000,...}
  // parseA does: ldp q2,q1,[x1]; str wzr,[x0,#0x50]; stp q2,q1,[x0]; stp q0,q0,[x0,#0x20]; str q0,[x0,#0x40]
  // So it copies 32 bytes from l to g and zeros g+0x20..0x4f and g+0x50
  // Then parseB copies 32 bytes from l+? (ldur q0,[x1,#0xd] ldr q1,[x1] stur q0,[x0,#0xd] str q1,[x0]) - weird unaligned copy
  // Better to mimic real state directly.
  // set g to real pre-parseC state
  const dv = (p,o)=> new DataView(runtime.guestMemory.memory.buffer, runtime.guestMemory.guestToOffset(p+BigInt(o),8), 8);
  // copy real-ish state
  dv(g,0).setBigUint64(0, 0x7000000000n + 0x143bc7e8n, true); // arbitrary valid-ish ptr? actually points into globals area
  dv(g,8).setBigUint64(0, 0n, true);
  dv(g,0x10).setBigUint64(0, src, true);
  dv(g,0x18).setBigUint64(0, BigInt(bytes.length + 0xea8 - 339), true); // keep similar
  dv(g,0x20).setBigUint64(0, 0n, true);
  dv(g,0x28).setBigUint64(0, 0n, true);
  dv(g,0x30).setBigUint64(0, 0n, true);
  dv(g,0x38).setBigUint64(0, 0n, true);
  dv(g,0x40).setBigUint64(0, 0n, true);
  dv(g,0x48).setBigUint64(0, 0n, true);
  dv(g,0x50).setBigUint64(0, 0n, true);
  dv(g,0x58).setBigUint64(0, 0n, true);
  dv(g,0x60).setBigUint64(0, 1n, true);
  dv(g,0x68).setBigUint64(0, 0x101n, true);
  // set l minimally
  dv(l,0).setBigUint64(0,0n,true); dv(l,8).setBigUint64(0,0n,true);
  dv(l,0x10).setBigUint64(0,src,true); dv(l,0x18).setBigUint64(0,BigInt(bytes.length),true);
  try {
    const r = await runtime.runtime.invokeGuest(base+0x1361715cn,{args:[g,src,BigInt(bytes.length)],maxDispatches:5000000});
    console.log('dispatches='+r?.dispatches+' returned='+r?.returned);
  } catch(e){ console.log('err '+e?.message); }
  console.log('G+0x50='+readU32(g+0x50n)+' G+0x28=0x'+((readU64(g+0x28n)??0n).toString(16))+' G+0x40=0x'+((readU64(g+0x40n)??0n).toString(16))+' G+0x48=0x'+((readU64(g+0x48n)??0n).toString(16)));
  dump('G',g,0x90);
  dump('L',l,0x90);
}
const bootstrap = Buffer.from(await readFile(path.join(payloadRoot,"assets/assets/bootstrap.json"))).toString('utf8');
await runCase('bootstrap.json', bootstrap);
await runCase('emptyobj', '{}');
await runCase('simple', '{"a":1}');
