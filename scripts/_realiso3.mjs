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
const base=0x7000000000n;
function alloc(sz){ return BigInt(runtime.guestMemory.allocateRuntime(sz,16,"t")); }
function writeBytes(p, bytes){ const off=runtime.guestMemory.guestToOffset(BigInt(p),bytes.length); new Uint8Array(runtime.guestMemory.memory.buffer).set(bytes,off); }
function zero(p,len){ const off=runtime.guestMemory.guestToOffset(BigInt(p),len); new Uint8Array(runtime.guestMemory.memory.buffer).fill(0,off,off+len); }
const readU32=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,4); return new DataView(runtime.guestMemory.memory.buffer).getUint32(off,true);}catch{return null;}};
const readU64=(p)=>{try{const off=runtime.guestMemory.guestToOffset(p,8); return new DataView(runtime.guestMemory.memory.buffer).getBigUint64(off,true);}catch{return null;}};
const readC=(p)=>{try{if(!p||p<0x1000n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<1200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
for (const [addr] of runtime.runtime.importNames.entries()) { const name=runtime.runtime.importNames.get(addr); if(name==="abort") runtime.runtime.imports.set(addr, async()=>{throw new Error("ABORT");}); if(name==="__android_log_print") runtime.runtime.imports.set(addr, async(ctx)=>{ctx.setX(0,0n);}); }
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();
await runtime.launchGameActivity({ width:960,height:540,format:1,focused:true,options:{maxDispatches:500000} });
// run android_main to get globals initialized by the real guarded init
try{ await runtime.runtime.invokeGuest(base+0x7ba0594n, { args:[0x7021823480n], maxDispatches: 10000000 }); } catch(e){ /* expected abort */ }

// now globals at 0x143bc690.. are initialized by real init. Reuse them.
const g = base+0x143bd890n; // this is where real code used? wait no.
const g2 = alloc(0x200); const l = alloc(0x200); const src=alloc(512);
zero(g2,0x200); zero(l,0x200);
const json = Buffer.from('{"profile":{"default_verbosity":"default","category_verbosity":{}}}\0','utf8');
writeBytes(src,json);
const dv=(p,o)=>new DataView(runtime.guestMemory.memory.buffer,runtime.guestMemory.guestToOffset(p+BigInt(o),8),8);
// copy initialized context from global into g2
const gsrcOff = runtime.guestMemory.guestToOffset(base+0x143bc7e8n, 0x100);
const g2Off = runtime.guestMemory.guestToOffset(g2,0x100);
new Uint8Array(runtime.guestMemory.memory.buffer).copyWithin(g2Off,gsrcOff,gsrcOff+0x100);
// but also need to set source pointer/len like real code does before parseC
dv(g2,0x10).setBigUint64(0, src, true);
dv(g2,0x18).setBigUint64(0, 0xea8n, true); // keep
dv(g2,0x60).setBigUint64(0, 1n, true);
dv(g2,0x68).setBigUint64(0, 0x101n, true);
dv(g2,0x50).setBigUint64(0, 0n, true);
dv(g2,0x28).setBigUint64(0, 0n, true);
dv(l,0).setBigUint64(0, base+0x143bc7e8n, true);
dv(l,0x10).setBigUint64(0, src, true);
dv(l,0x18).setBigUint64(0, 0xea8n, true);

runtime.runtime.registerFunctionOverride(base+0x13616ff4n, async (ctx)=>{ console.log('[parseD] +0xc='+readU32(ctx.getX(0)+0xcn)+' +0x50='+readU32(ctx.getX(0)+0x50n)); return false; });
try { const r=await runtime.runtime.invokeGuest(base+0x1361715cn,{args:[g2,src,BigInt(json.length-1)],maxDispatches:5000000}); console.log('ok dispatches='+r?.dispatches); }
catch(e){ console.log('err '+e?.message); }
console.log('G+0x50='+readU32(g2+0x50n)+' G+0x28=0x'+((readU64(g2+0x28n)??0n).toString(16)));
