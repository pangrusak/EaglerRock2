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
  const dv = (p,o)=> new DataView(runtime.guestMemory.memory.buffer, runtime.guestMemory.guestToOffset(p+BigInt(o),8), 8);
  // Use real captured pre-state
  // G@C: +0=0x70143bc7e8 +10=src +18=0xea8 +60=1 +68=0x101
  dv(g,0).setBigUint64(0, base+0x143bc7e8n, true);
  dv(g,0x10).setBigUint64(0, src, true);
  dv(g,0x18).setBigUint64(0, 0xea8n, true);
  dv(g,0x60).setBigUint64(0, 1n, true);
  dv(g,0x68).setBigUint64(0, 0x101n, true);
  // L@A was mostly zero except +18=0x100000000 ; but parseA/parseB transform it.
  // Reproduce real sequence: call parseA(g,l) then parseB(g,l) then parseC(g,src,len)
  // setup l as real L@A
  dv(l,0x18).setBigUint64(0, 0x100000000n, true); // as seen
  // But also l needs to carry the src/end pointers? parseA copies 32 bytes from l to g (ldp q2,q1 from [x1] => loads [x1+0..+0x1f]).
  // Real G before parseC had +0=0x70143bc7e8,+10=src,+18=0xea8 which came from l via parseA/B.
  // So l before parseA must have had those values at 0/8/10/18.
  dv(l,0).setBigUint64(0, base+0x143bc7e8n, true);
  dv(l,8).setBigUint64(0, 0n, true);
  dv(l,0x10).setBigUint64(0, src, true);
  dv(l,0x18).setBigUint64(0, 0xea8n, true);

  await runtime.runtime.invokeGuest(base+0x13617004n,{args:[g,l],maxDispatches:100000});
  await runtime.runtime.invokeGuest(base+0x13617148n,{args:[g,l],maxDispatches:100000});
  try {
    const r = await runtime.runtime.invokeGuest(base+0x1361715cn,{args:[g,src,BigInt(bytes.length)],maxDispatches:5000000});
    console.log('dispatches='+r?.dispatches);
  } catch(e){ console.log('err '+e?.message); }
  console.log('G+0x50='+readU32(g+0x50n)+' G+0x28=0x'+((readU64(g+0x28n)??0n).toString(16))+' G+0x40=0x'+((readU64(g+0x40n)??0n).toString(16)));
  dump('G',g,0x90);
}
const bootstrap = Buffer.from(await readFile(path.join(payloadRoot,"assets/assets/bootstrap.json"))).toString('utf8');
await runCase('bootstrap.json', bootstrap);
await runCase('empty', '{}');
