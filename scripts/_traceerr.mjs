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
const readC=(p)=>{try{if(!p||p<0x1000n)return"<null>";const off=runtime.guestMemory.guestToOffset(p,1);const mem=new Uint8Array(runtime.guestMemory.memory.buffer);let s="";for(let i=0;i<200;i++){const b=mem[off+i]; if(!b) break; s+=String.fromCharCode(b);} return s;}catch{return"<e>";}};
for (const [addr] of runtime.runtime.importNames.entries()) { const name=runtime.runtime.importNames.get(addr); if(name==="abort") runtime.runtime.imports.set(addr, async()=>{throw new Error("ABORT");}); if(name==="__android_log_print") runtime.runtime.imports.set(addr, async(ctx)=>{ctx.setX(0,0n);}); }
await runtime.invokeJniOnLoad();
await runtime.initializeGameActivity();

const jsonText = Buffer.from(await readFile(path.join(payloadRoot,"assets/assets/bootstrap.json"))).toString('utf8');
const g = alloc(0x200); const src = alloc(jsonText.length+16);
zero(g,0x200); const bytes=Buffer.from(jsonText,'utf8'); writeBytes(src,bytes);
const dv = (p,o)=> new DataView(runtime.guestMemory.memory.buffer, runtime.guestMemory.guestToOffset(p+BigInt(o),8), 8);
dv(g,0).setBigUint64(0, base+0x143bc7e8n, true);
dv(g,0x10).setBigUint64(0, src, true);
dv(g,0x18).setBigUint64(0, 0xea8n, true);
dv(g,0x60).setBigUint64(0, 1n, true);
dv(g,0x68).setBigUint64(0, 0x101n, true);

for (const a of [0x13617b04n,0x13617b14n,0x13617b50n,0x13617b60n,0x13617af0n,0x13617a1cn,0x136175d4n,0x13617684n]) {
  runtime.runtime.registerFunctionOverride(base+a, async (ctx)=>{
    const sp=ctx.getX(31);
    console.log('[hit 0x'+a.toString(16)+'] x0=0x'+ctx.getX(0).toString(16)+' x8=0x'+ctx.getX(8).toString(16)+' x9=0x'+ctx.getX(9).toString(16)+' sp=0x'+sp.toString(16));
    return false;
  });
}
try { const r=await runtime.runtime.invokeGuest(base+0x1361715cn,{args:[g,src,BigInt(bytes.length)],maxDispatches:5000000}); console.log('ok '+r?.dispatches); }
catch(e){ console.log('err '+e?.message); }
console.log('g50='+readU32(g+0x50n)+' g28=0x'+((readU64(g+0x28n)??0n).toString(16)));
