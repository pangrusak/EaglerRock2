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
const writeBytes=(p,bytes)=>{const off=runtime.guestMemory.guestToOffset(p,bytes.length); new Uint8Array(runtime.guestMemory.memory.buffer).set(bytes,off);};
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
async function gmalloc(sz){
  const r = await runtime.runtime.invokeGuest(malloc,{args:[BigInt(sz)], maxDispatches:100000});
  // invokeGuest returns x0 in result? depends. fallback read register
  return (r && typeof r === 'bigint') ? r : (r?.x0 ?? r?.value ?? runtime.runtime.registers?.getX?.(0) ?? 0n);
}
function dump(label,obj,fields=[0,8,0xc,0x10,0x18,0x20,0x28,0x30,0x38,0x40,0x48,0x50,0x58,0x60,0x68]){
  console.log("=="+label);
  for(const o of fields){ const v=readU64(obj+BigInt(o)); console.log(" +0x"+o.toString(16)+" u32="+readU32(obj+BigInt(o))+" u64=0x"+((v??0n).toString(16))); }
}

async function test(name, json) {
  console.log("\n###",name);
  const g = await gmalloc(0x200);
  const l = await gmalloc(0x200);
  const buf = await gmalloc(json.length + 16);
  console.log("alloc g=0x"+g.toString(16)+" l=0x"+l.toString(16)+" buf=0x"+buf.toString(16));
  // zero
  for (const p of [g,l]) { const off=runtime.guestMemory.guestToOffset(p,0x200); new Uint8Array(runtime.guestMemory.memory.buffer).fill(0,off,off+0x200); }
  writeBytes(buf, Buffer.from(json,'utf8'));
  // call parseA(g,l)
  await runtime.runtime.invokeGuest(base+0x13617004n,{args:[g,l], maxDispatches:100000});
  dump("after parseA G",g); dump("after parseA L",l);
  // call parseB(g,l)
  await runtime.runtime.invokeGuest(base+0x13617148n,{args:[g,l], maxDispatches:100000});
  dump("after parseB G",g); dump("after parseB L",l);
  // call parseC(g,buf,len)
  const r = await runtime.runtime.invokeGuest(base+0x1361715cn,{args:[g,buf,BigInt(json.length)], maxDispatches:2000000});
  console.log("parseC returned", r);
  dump("after parseC G",g); dump("after parseC L",l);
  // call parseD on local
  const rd = await runtime.runtime.invokeGuest(base+0x13616ff4n,{args:[l], maxDispatches:100000});
  console.log("parseD returned", rd);
}

const original = await readFile(path.join(payloadRoot,"assets/assets/bootstrap.json"), "utf8");
await test("original", original);
await test("minimal", '{"profile":{"default_verbosity":"default","category_verbosity":{}}}\n');
