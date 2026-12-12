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
function dump(label,obj){ console.log("=="+label+" 0x"+BigInt(obj).toString(16)); for(const o of [0,8,0x10,0x18,0x50,0x60,0x68]){ const a=BigInt(obj)+BigInt(o); console.log(" +0x"+o.toString(16)+" u32="+readU32(a)+" u64=0x"+((readU64(a))??0n).toString(16))); } }

await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();

const malloc = [...runtime.runtime.importNames.entries()].find(([,n])=>n==="malloc")?.[0];
async function gmalloc(sz){
  // call malloc by registering a temp override to capture return? Easier: use invokeGuest and then read x0 from guest context is not possible.
  // workaround: allocate by using the import handler directly via a fake context
  let ret=0n;
  const orig = runtime.runtime.imports.get(malloc);
  const ctx = { getX:(i)=> i===0?BigInt(sz):0n, setX:(i,v)=>{ if(i===0) ret=BigInt(v); } };
  await orig(ctx);
  return ret;
}

const g = await gmalloc(0x200);
const l = await gmalloc(0x200);
for(const p of [g,l]){ const off=runtime.guestMemory.guestToOffset(p,0x200); new Uint8Array(runtime.guestMemory.memory.buffer).fill(0,off,off+0x200); }
// setup local like caller: +0=end? +10=begin +18=size
const buf = await gmalloc(0x200);
const json = Buffer.from('{"a":1}',"utf8");
const off=runtime.guestMemory.guestToOffset(buf,json.length+1); new Uint8Array(runtime.guestMemory.memory.buffer).set(json,off);
const dv = (p)=>{ const o=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer,o,8); };
const setU64=(p,v)=>{ const o=runtime.guestMemory.guestToOffset(p,8); new DataView(runtime.guestMemory.memory.buffer).setBigUint64(o,BigInt(v),true); };
const setU32=(p,v)=>{ const o=runtime.guestMemory.guestToOffset(p,4); new DataView(runtime.guestMemory.memory.buffer).setUint32(o,Number(v),true); };
setU64(l+0x0n, buf+BigInt(json.length));
setU64(l+0x10n, buf);
setU32(l+0x18n, 0xea8);
setU32(l+0x50n, 0);
dump("L before", l);
dump("G before", g);
await runtime.runtime.invokeGuest(base+0x13617004n,{args:[g,l],maxDispatches:100000});
dump("G after parseA", g);
await runtime.runtime.invokeGuest(base+0x13617148n,{args:[g,l],maxDispatches:100000});
dump("G after parseB", g);
await runtime.runtime.invokeGuest(base+0x1361715cn,{args:[g,buf,BigInt(json.length)],maxDispatches:2000000});
dump("G after parseC", g);
dump("L after parseC", l);
console.log("L+0xc", readU32(l+0xcn));
