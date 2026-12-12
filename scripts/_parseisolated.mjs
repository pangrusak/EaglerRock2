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
function writeBytes(p, bytes){ const off=runtime.guestMemory.guestToOffset(BigInt(p),bytes.length); new Uint8Array(runtime.guestMemory.memory.buffer).set(bytes,off); }
function alloc(sz){ return runtime.guestMemory.allocateRuntime(sz,16,"t"); }
for (const [addr] of runtime.runtime.importNames.entries()) {
  const name = runtime.runtime.importNames.get(addr);
  if (name === "__android_log_print") { runtime.runtime.imports.set(addr, async (ctx)=>{ const fmt=String(readC(ctx.getX(2))); const a=String(readC(ctx.getX(3))); console.log("[LOG] "+fmt+(a&&a!=='<e>'&&a!=='<null>'?" :: "+a.slice(0,120):"")); ctx.setX(0,0n); }); }
}
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();

async function testParse(label, jsonText) {
  console.log("\n### "+label);
  const g = BigInt(alloc(0x200));
  const l = BigInt(alloc(0x200));
  const buf = BigInt(alloc(jsonText.length+16));
  for(const p of [g,l]){ const off=runtime.guestMemory.guestToOffset(p,0x200); new Uint8Array(runtime.guestMemory.memory.buffer).fill(0,off,off+0x200); }
  const bytes = Buffer.from(jsonText,'utf8');
  writeBytes(buf, bytes);
  // mimic parseA: copies q0/q1 from l (16 bytes each) into g and sets g+0x50=0 etc (from disasm: movi v0.2d,#0; ldp q2,q1,[x1]; str wzr,[x0,#0x50]; stp q2,q1,[x0]; stp q0,q0,[x0,#0x20]; str q0,[x0,#0x40])
  // but easier: set l up then call parseA
  // parseA reads 32 bytes from l and writes to g; also zeros g+0x50 etc.
  // set l as: begin=buf, end=buf+len (common pattern) - but need to match what real code does.
  // From earlier: L in parseA had +0x10=0 +0x18=0x100000000 (weird). Better to use real state captured from android_main.
  // Instead call through real bootstrap path by invoking just the bootstrap function? easier to use the captured args.
  // Simpler: manually set l to {cur=buf, end=buf+len} like a string view
  const dv = (p)=> new DataView(runtime.guestMemory.memory.buffer, runtime.guestMemory.guestToOffset(p,8), 8);
  dv(l+0n).setBigUint64(0,0n,true);
  dv(l+8n).setBigUint64(0,0n,true);
  dv(l+0x10n).setBigUint64(0,buf,true); // begin
  dv(l+0x18n).setBigUint64(0,BigInt(jsonText.length),true); // not sure; but parseA copies raw 32 bytes
  // better: run parseA then parseB as real code
  await runtime.runtime.invokeGuest(base+0x13617004n,{args:[g,l],maxDispatches:100000});
  await runtime.runtime.invokeGuest(base+0x13617148n,{args:[g,l],maxDispatches:100000});
  // but parseA/B expect l prepared by caller. Let's instead seed l like real state:
  // Real L at parseA: all zero except +0x18 had 0x100000000. Then after parseA? we didn't dump.
  // Use a safer approach: copy the structure from the actual run by invoking a tiny helper.
  // Alternative: just call parseC with g that was set up by parseA from a zeroed l and with src/len.
  try {
    const r = await runtime.runtime.invokeGuest(base+0x1361715cn,{args:[g,buf,BigInt(bytes.length)],maxDispatches:2000000});
    console.log("parseC dispatches="+r?.dispatches);
  } catch(e){ console.log("parseC err", e?.message); }
  console.log("L+0xc="+readU32(l+0xcn)+" L+0x50="+readU32(l+0x50n)+" G+0x50="+readU32(g+0x50n)+" G+0x28=0x"+((readU64(g+0x28n)??0n).toString(16)));
  dump('G', g, 0x70);
}

const bootstrap = Buffer.from(await readFile(path.join(payloadRoot,"assets/assets/bootstrap.json"))).toString('utf8');
await testParse('bootstrap.json', bootstrap);
await testParse('simple', '{"profile":{}}');
await testParse('simple2', '{"a":1}');
