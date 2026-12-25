import test from "node:test";
import assert from "node:assert/strict";
import { AndroidGlesRuntime, registerAndroidGlesImports } from "../src/android/android-gles.mjs";

function makeHost() {
  const memory = new Uint8Array(1 << 20);
  let cursor = 0x1000n;
  const registers = Array.from({length:32},()=>0n);
  const vectorRegisters = Array.from({length:32},()=>0n);
  const host = {
    memory, imports:new Map(), importNames:new Map(),
    allocateRuntime(size,alignment=8){const mask=BigInt(alignment-1);cursor=(cursor+mask)&~mask;const p=cursor;cursor+=BigInt(size);return p;},
    readGuest(address,length){const start=Number(address);if(start<0||start+length>memory.length)throw new RangeError("read OOB");return memory.slice(start,start+length);},
    writeGuest(address,bytes){const start=Number(address);if(start<0||start+bytes.length>memory.length)throw new RangeError("write OOB");memory.set(bytes,start);},
    registerImport(address,handler,name){this.imports.set(BigInt(address),handler);this.importNames.set(BigInt(address),name);},
    getX(i){return registers[i];},setX(i,v){registers[i]=BigInt.asUintN(64,BigInt(v));},
    getV(i){return {low:vectorRegisters[i],high:0n};},
    setV(i,v){const bytes=new Uint8Array(4);new DataView(bytes.buffer).setFloat32(0,v,true);vectorRegisters[i]=BigInt(new DataView(bytes.buffer).getUint32(0,true));}
  };
  return host;
}
function writeI32(host,address,value){
  const bytes=new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0,value,true);
  host.writeGuest(address,bytes);
}


test("enforces GLES matrix-uniform transpose=false and forwards exact matrix data",()=>{
  const host=makeHost(),calls=[];
  const gl={uniformMatrix4fv:(...args)=>calls.push(args)};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([["glUniformMatrix4fv",0xb000n],["glGetError",0xb008n]]);
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.locations.set(7,{program:1,location:{uniform:"matrix"},attribute:false});
  const pointer=0x7000n;
  const values=Float32Array.from({length:16},(_,i)=>i+0.5);
  host.writeGuest(pointer,new Uint8Array(values.buffer));
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glUniformMatrix4fv",[7,1,0,pointer]);
  assert.equal(calls.length,1);
  assert.equal(calls[0][0].uniform,"matrix");
  assert.equal(calls[0][1],false);
  assert.deepEqual([...calls[0][2]],[...values]);
  invoke("glUniformMatrix4fv",[7,1,1,pointer]);
  assert.equal(calls.length,1);
  assert.equal(invoke("glGetError",[]),0x0501n);
});

test("isolates GLES object handles and errors between EGL contexts",()=>{
  const host=makeHost();
  const firstGl={createShader:type=>({context:1,type})};
  const secondGl={createShader:type=>({context:2,type})};
  const first={gl:firstGl},second={gl:secondGl};
  const egl={currentContext:1n,contexts:new Map([[1n,first],[2n,second]])};
  host.androidEglRuntime=egl;
  const runtime=new AndroidGlesRuntime(host);
  const firstHandle=runtime.createShader(0x8b31);
  const firstObject=runtime.shaders.get(firstHandle);
  assert.equal(firstObject.context,1);
  runtime.fail(0x0502);
  egl.currentContext=2n;
  const secondHandle=runtime.createShader(0x8b31);
  assert.equal(secondHandle,firstHandle);
  assert.equal(runtime.shaders.get(secondHandle).context,2);
  assert.equal(runtime.error,0);
  egl.currentContext=1n;
  runtime.gl;
  assert.equal(runtime.shaders.get(firstHandle),firstObject);
  assert.equal(runtime.error,0x0502);
  egl.currentContext=0n;
  assert.equal(runtime.gl,null);
  assert.equal(runtime.error,0);
  egl.currentContext=1n;
  runtime.gl;
  assert.equal(runtime.shaders.get(firstHandle),firstObject);
  assert.equal(runtime.error,0x0502);
});

test("does not mutate stale GLES objects when no EGL context is current",()=>{
  const host=makeHost();
  const gl={createShader:type=>({type}),deleteShader(){},createProgram:()=>({}),deleteProgram(){},createBuffer:()=>({}),deleteBuffer(){}};
  const egl={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  host.androidEglRuntime=egl;
  const names=["glDeleteShader","glDeleteProgram","glIsShader","glIsProgram","glGenBuffers","glDeleteBuffers","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xa800n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  const shader=runtime.createShader(0x8b31),program=runtime.createProgram();
  const buffer=runtime.id();runtime.buffers.set(buffer,{});
  writeI32(host,0x7010n,buffer);
  egl.currentContext=0n;
  const invoke=(name,args)=>{
    args.forEach((value,index)=>host.setX(index,value));
    host.imports.get(addresses.get(name))(host);
    return host.getX(0);
  };
  invoke("glDeleteShader",[shader]);
  invoke("glDeleteProgram",[program]);
  assert.equal(invoke("glIsShader",[shader]),0n);
  assert.equal(invoke("glIsProgram",[program]),0n);
  invoke("glGenBuffers",[1,0x7000n]);
  invoke("glDeleteBuffers",[1,0x7010n]);
  egl.currentContext=1n;
  runtime.gl;
  assert.ok(runtime.shaders.has(shader));
  assert.ok(runtime.programs.has(program));
  assert.ok(runtime.buffers.has(buffer));
  assert.equal(runtime.buffers.size,1);
});

test("reports buffer allocation failure without publishing an invalid guest handle",()=>{
  const host=makeHost();
  const gl={createBuffer:()=>null};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0xa900n;
  registerAndroidGlesImports(host,new Map([["glGenBuffers",address],["glGetError",0xa908n]]));
  host.setX(0,1n);host.setX(1,0x7000n);
  host.imports.get(address)(host);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getUint32(0,true),0);
  host.setX(0,0n);host.imports.get(0xa908n)(host);
  assert.equal(host.getX(0),0x0505n);
});

test("registers GLES calls and forwards fixed-function state to the current WebGL2 context",()=>{
  const host=makeHost(), calls=[];
  const gl={clearColor(...a){calls.push(["clearColor",...a]);},clear(...a){calls.push(["clear",...a]);},
    viewport(...a){calls.push(["viewport",...a]);},enable(...a){calls.push(["enable",...a]);},
    flush(){calls.push(["flush"]);},getParameter(){return "WebGL 2.0";}};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glClearColor","glClear","glViewport","glEnable","glFlush","glGetError","glGetString"];
  const addresses=new Map(names.map((n,i)=>[n,0x8000n+BigInt(i*8)]));
  const result=registerAndroidGlesImports(host,addresses);
  assert.deepEqual(result.registered,names);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  [0.25,0.5,0.75,1].forEach((v,i)=>host.setV(i,v));
  invoke("glClearColor",[]);
  invoke("glClear",[0x4000]);
  invoke("glViewport",[0,0,1280,720]);
  invoke("glEnable",[0x0b71]);
  invoke("glFlush",[]);
  assert.deepEqual(calls.slice(0,4),[
    ["clearColor",0.25,0.5,0.75,1],["clear",0x4000],["viewport",0,0,1280,720],["enable",0x0b71]
  ]);
  assert.equal(invoke("glGetError",[]),0n);
  const textPointer=invoke("glGetString",[0x1f02]);
  const expectedVersion=new TextEncoder().encode("OpenGL ES 3.0 EaglerRock/WebGL2\0");
  assert.deepEqual([...host.readGuest(textPointer,expectedVersion.length)],[...expectedVersion]);
});

test("compiles, links, binds, and draws using guest-visible GLES object handles",()=>{
  const host=makeHost(), calls=[];
  const shader=type=>({type,source:"",compiled:false});
  const gl={
    createShader:type=>shader(type),shaderSource:(s,src)=>s.source=src,compileShader:s=>s.compiled=true,
    getShaderParameter:(s,p)=>p===0x8b81?s.compiled:1,
    createProgram:()=>({shaders:[],linked:false}),attachShader:(p,s)=>p.shaders.push(s),
    linkProgram:p=>p.linked=true,getProgramParameter:(p,k)=>p.linked,
    useProgram:p=>calls.push(["useProgram",p]),
    getAttribLocation:()=>3,getUniformLocation:()=>({name:"u"}),
    createBuffer:()=>({buffer:true}),bindBuffer:(...a)=>calls.push(["bindBuffer",...a]),
    bufferData:(...a)=>calls.push(["bufferData",...a]),
    enableVertexAttribArray:(...a)=>calls.push(["enableAttrib",...a]),
    vertexAttribPointer:(...a)=>calls.push(["attribPointer",...a]),
    drawArrays:(...a)=>calls.push(["drawArrays",...a])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const runtime=new AndroidGlesRuntime(host);
  const vertex=runtime.createShader(0x8b31), fragment=runtime.createShader(0x8b30);
  const source=host.allocateRuntime(32,1);host.writeGuest(source,new TextEncoder().encode("void main(){}\0"));
  const strings=host.allocateRuntime(8,8);new DataView(host.memory.buffer).setBigUint64(Number(strings),source,true);
  runtime.shaderSource(vertex,1,strings,0n);runtime.compileShader(vertex);
  runtime.shaderSource(fragment,1,strings,0n);runtime.compileShader(fragment);
  const program=runtime.createProgram();runtime.attachShader(program,vertex);runtime.attachShader(program,fragment);runtime.linkProgram(program);runtime.useProgram(program);
  assert.equal(runtime.getShaderParameter(vertex,0x8b81),1);
  assert.equal(runtime.getProgramParameter(program,0x8b82),1);
  assert.equal(runtime.getLocation(program,"position",true),3);
  const buffer=runtime.id();runtime.buffers.set(buffer,gl.createBuffer());gl.bindBuffer(0x8892,runtime.buffers.get(buffer));
  const data=host.allocateRuntime(12,4);host.writeGuest(data,new Uint8Array(12));
  runtime.bufferData(0x8892,12,data,0x88e4);
  gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,3,0x1406,false,0,0);
  gl.drawArrays(4,0,3);
  assert.ok(calls.some(c=>c[0]==="bufferData"));
  assert.ok(calls.some(c=>c[0]==="drawArrays"&&c[3]===3));
});


test("supports GLES framebuffer and renderbuffer allocation, attachment, and completeness checks",()=>{
  const host=makeHost(), calls=[],boundFramebuffers=new Set(),boundRenderbuffers=new Set();
  const gl={
    createFramebuffer:()=>({kind:"framebuffer"}),
    bindFramebuffer:(...a)=>{calls.push(["bindFramebuffer",...a]);if(a[1])boundFramebuffers.add(a[1]);},
    isFramebuffer:object=>boundFramebuffers.has(object),
    checkFramebufferStatus:target=>{calls.push(["checkFramebufferStatus",target]);return 0x8cd5;},
    framebufferTexture2D:(...a)=>calls.push(["framebufferTexture2D",...a]),
    deleteFramebuffer:o=>calls.push(["deleteFramebuffer",o]),
    createRenderbuffer:()=>({kind:"renderbuffer"}),
    bindRenderbuffer:(...a)=>{calls.push(["bindRenderbuffer",...a]);if(a[1])boundRenderbuffers.add(a[1]);},
    isRenderbuffer:object=>boundRenderbuffers.has(object),
    renderbufferStorage:(...a)=>calls.push(["renderbufferStorage",...a]),
    framebufferRenderbuffer:(...a)=>calls.push(["framebufferRenderbuffer",...a]),
    deleteRenderbuffer:o=>calls.push(["deleteRenderbuffer",o]),
    getRenderbufferParameter:()=>256,getFramebufferAttachmentParameter:()=>0x8ce0
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const runtime=registerAndroidGlesImports(host,new Map([
    ["glGenFramebuffers",0x9000n],["glBindFramebuffer",0x9008n],
    ["glCheckFramebufferStatus",0x9010n],["glGenRenderbuffers",0x9018n],
    ["glBindRenderbuffer",0x9020n],["glRenderbufferStorage",0x9028n],
    ["glFramebufferRenderbuffer",0x9030n],["glFramebufferTexture2D",0x9048n],
    ["glIsFramebuffer",0x9038n],["glIsRenderbuffer",0x9040n]
  ])).runtime;
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(new Map([
    ["glGenFramebuffers",0x9000n],["glBindFramebuffer",0x9008n],
    ["glCheckFramebufferStatus",0x9010n],["glGenRenderbuffers",0x9018n],
    ["glBindRenderbuffer",0x9020n],["glRenderbufferStorage",0x9028n],
    ["glFramebufferRenderbuffer",0x9030n],["glFramebufferTexture2D",0x9048n],
    ["glIsFramebuffer",0x9038n],["glIsRenderbuffer",0x9040n]
  ]).get(name))(host);return host.getX(0);};
  invoke("glGenFramebuffers",[1,0x5000]);
  const framebuffer=new DataView(host.readGuest(0x5000n,4).buffer).getUint32(0,true);
  assert.ok(framebuffer>0);
  assert.equal(invoke("glIsFramebuffer",[framebuffer]),0n);
  invoke("glBindFramebuffer",[0x8d40,framebuffer]);
  assert.equal(invoke("glIsFramebuffer",[framebuffer]),1n);
  assert.equal(invoke("glCheckFramebufferStatus",[0x8d40]),0x8cd5n);
  invoke("glGenRenderbuffers",[1,0x5004]);
  const renderbuffer=new DataView(host.readGuest(0x5004n,4).buffer).getUint32(0,true);
  assert.ok(renderbuffer>0);
  assert.equal(invoke("glIsRenderbuffer",[renderbuffer]),0n);
  invoke("glBindRenderbuffer",[0x8d41,renderbuffer]);
  assert.equal(invoke("glIsRenderbuffer",[renderbuffer]),1n);
  invoke("glRenderbufferStorage",[0x8d41,0x8056,256,256]);
  invoke("glFramebufferRenderbuffer",[0x8d40,0x8d00,0x8d41,renderbuffer]);
  const texture={kind:"texture"};
  runtime.textures.set(91,texture);
  invoke("glFramebufferTexture2D",[0x8d40,0x8ce0,0x0de1,91,0]);
  assert.ok(calls.some(call=>call[0]==="framebufferTexture2D"
    &&call[1]===0x8d40&&call[2]===0x8ce0&&call[3]===0x0de1&&call[4]===texture&&call[5]===0));
  assert.equal(invoke("glIsFramebuffer",[framebuffer]),1n);
  assert.equal(invoke("glIsRenderbuffer",[renderbuffer]),1n);
  assert.ok(calls.some(call=>call[0]==="renderbufferStorage"&&call[3]===256&&call[4]===256));
  assert.ok(calls.some(call=>call[0]==="framebufferRenderbuffer"));
});


test("forwards GLES multisample renderbuffer storage parameters",()=>{
  const host=makeHost(),calls=[];
  const gl={renderbufferStorageMultisample:(...args)=>calls.push(args)};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0x9050n;
  registerAndroidGlesImports(host,new Map([["glRenderbufferStorageMultisample",address]]));
  [0x8d41,4,0x8058,640,360].forEach((value,index)=>host.setX(index,value));
  host.imports.get(address)(host);
  assert.deepEqual(calls,[[0x8d41,4,0x8058,640,360]]);
});

test("returns guest GLES names for framebuffer texture and renderbuffer attachments",()=>{
  const host=makeHost(),texture={kind:"texture"},renderbuffer={kind:"renderbuffer"};
  let attachmentObject=texture;
  const gl={
    getFramebufferAttachmentParameter:(_target,_attachment,pname)=>pname===0x8cd1?attachmentObject:0x1702
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0x9880n;
  registerAndroidGlesImports(host,new Map([["glGetFramebufferAttachmentParameteriv",address]]));
  const runtime=host.androidGlesRuntime;
  runtime.textures.set(41,texture);
  runtime.renderbuffers.set(73,renderbuffer);
  const invoke=()=>{
    host.setX(0,0x8d40n);host.setX(1,0x8ce0n);host.setX(2,0x8cd1n);host.setX(3,0x7200n);
    host.imports.get(address)(host);
    return new DataView(host.readGuest(0x7200n,4).buffer).getInt32(0,true);
  };
  assert.equal(invoke(),41);
  attachmentObject=renderbuffer;
  assert.equal(invoke(),73);
  attachmentObject=null;
  assert.equal(invoke(),0);
});

test("reads framebuffer pixels into guest memory and returns shader diagnostics",()=>{
  const host=makeHost(), pixels=new Uint8Array([1,2,3,4,5,6,7,8]);
  const shader={source:"void main() {}",log:"shader diagnostic"};
  const gl={
    readPixels:(x,y,w,h,format,type,out)=>{assert.deepEqual([x,y,w,h,format,type],[2,3,2,1,0x1908,0x1401]);out.set(pixels);},
    getShaderInfoLog:()=>shader.log,getShaderSource:()=>shader.source,deleteShader:()=>{}
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([["glReadPixels",0xa000n],["glGetShaderInfoLog",0xa008n],["glGetShaderSource",0xa010n],["glDeleteShader",0xa018n],["glIsShader",0xa020n]]);
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.shaders.set(7,shader);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glReadPixels",[2,3,2,1,0x1908,0x1401,0x6000]);
  assert.deepEqual([...host.readGuest(0x6000n,8)], [...pixels]);
  invoke("glGetShaderInfoLog",[7,64,0x6100,0x6200]);
  assert.equal(new TextDecoder().decode(host.readGuest(0x6200n,18)),"shader diagnostic\0");
  assert.equal(new DataView(host.readGuest(0x6100n,4).buffer).getInt32(0,true),17);
  invoke("glGetShaderSource",[7,64,0x6104,0x6300]);
  assert.equal(new TextDecoder().decode(host.readGuest(0x6300n,15)),"void main() {}\0");
  assert.equal(invoke("glIsShader",[7]),1n);
  invoke("glDeleteShader",[7]);
  assert.equal(invoke("glIsShader",[7]),0n);
});


test("applies GLES pack row length and skip state to RGB readback",()=>{
  const host=makeHost();
  const state=new Map([[0x0d05,4],[0x0d02,4],[0x0d03,1],[0x0d04,1]]);
  let readback;
  const gl={
    getParameter:name=>state.get(name)??0,
    readPixels:(x,y,width,height,format,type,out)=>{
      assert.deepEqual([x,y,width,height,format,type],[0,0,2,2,0x1907,0x1401]);
      readback=out;
      out.set([1,2,3,4,5,6],15);
      out.set([7,8,9,10,11,12],27);
    }
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0xa100n;
  registerAndroidGlesImports(host,new Map([["glReadPixels",address]]));
  [0,0,2,2,0x1907,0x1401,0x6400].forEach((value,index)=>host.setX(index,value));
  host.imports.get(address)(host);
  assert.equal(readback.length,33);
  assert.deepEqual([...host.readGuest(0x6400n,33)], [...readback]);
});

test("registers the Bedrock GLES imports for shader reflection, precision, uniforms, and state",()=>{
  const host=makeHost(),calls=[];
  const program={};
  const gl={
    getActiveUniform:()=>({name:"u_color",size:1,type:0x8b52}),
    getActiveAttrib:()=>({name:"a_position",size:1,type:0x8b51}),
    getShaderPrecisionFormat:()=>({rangeMin:127,rangeMax:127,precision:23}),
    uniform4fv:(...a)=>calls.push(["uniform4fv",...a]),
    uniformMatrix3fv:(...a)=>calls.push(["uniformMatrix3fv",...a]),
    uniform1iv:(...a)=>calls.push(["uniform1iv",...a]),
    blendColor:(...a)=>calls.push(["blendColor",...a]),
    blendEquationSeparate:(...a)=>calls.push(["blendEquationSeparate",...a]),
    stencilFuncSeparate:(...a)=>calls.push(["stencilFuncSeparate",...a]),
    stencilOpSeparate:(...a)=>calls.push(["stencilOpSeparate",...a]),
    clearStencil:(...a)=>calls.push(["clearStencil",...a]),
    getParameter:()=>[1,2,3,4]
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetActiveUniform","glGetActiveAttrib","glGetShaderPrecisionFormat","glUniform4fv","glUniformMatrix3fv","glUniform1iv","glBlendColor","glBlendEquationSeparate","glStencilFuncSeparate","glStencilOpSeparate","glClearStencil","glGetFloatv"];
  const addresses=new Map(names.map((n,i)=>[n,0xb000n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.programs.set(7,program);
  runtime.locations.set(1,{program,location:{},attribute:false});
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetActiveUniform",[7,0,64,0xc000,0xc004,0xc008,0xc100]);
  assert.equal(new TextDecoder().decode(host.readGuest(0xc100n,8)),"u_color\0");
  assert.equal(new DataView(host.readGuest(0xc004n,4).buffer).getInt32(0,true),1);
  assert.equal(new DataView(host.readGuest(0xc008n,4).buffer).getInt32(0,true),0x8b52);
  invoke("glGetActiveAttrib",[7,0,64,0xc010,0,0,0xc100]);
  assert.equal(new TextDecoder().decode(host.readGuest(0xc100n,11)),"a_position\0");
  invoke("glGetShaderPrecisionFormat",[0x8b31,0x8df2,0xc020,0xc028]);
  assert.deepEqual([...new Int32Array(host.readGuest(0xc020n,8).buffer)],[127,127]);
  assert.equal(new DataView(host.readGuest(0xc028n,4).buffer).getInt32(0,true),23);
  const floats=host.allocateRuntime(36,4);
  host.writeGuest(floats,new Uint8Array(36));
  invoke("glUniform4fv",[1,1,floats]);
  invoke("glUniformMatrix3fv",[1,1,0,floats]);
  invoke("glUniform1iv",[1,1,floats]);
  [0.1,0.2,0.3,0.4].forEach((v,i)=>host.setV(i,v));
  invoke("glBlendColor",[]);
  invoke("glBlendEquationSeparate",[1,2]);
  invoke("glStencilFuncSeparate",[1,2,3,4]);
  invoke("glStencilOpSeparate",[1,2,3,4]);
  invoke("glClearStencil",[5]);
  invoke("glGetFloatv",[0x0ba2,0xc040]);
  assert.deepEqual([...new Float32Array(host.readGuest(0xc040n,16).buffer)],[1,2,3,4]);
  assert.ok(calls.some(c=>c[0]==="uniformMatrix3fv"));
  assert.ok(calls.some(c=>c[0]==="blendColor"&&Math.abs(c[1]-0.1)<1e-6));
});

 
test("rejects GLES offsets that cannot be represented exactly by WebGL",()=>{
  const host=makeHost(),calls=[];
  const gl={drawElements:(...args)=>calls.push(args)};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([["glDrawElements",0xdc00n],["glGetError",0xdc08n]]);
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{
    args.forEach((value,index)=>host.setX(index,value));
    host.imports.get(addresses.get(name))(host);
    return host.getX(0);
  };
  invoke("glDrawElements",[4,3,0x1403,0x0020000000000001n]);
  assert.equal(calls.length,0);
  assert.equal(invoke("glGetError",[]),0x0501n);
  invoke("glDrawElements",[4,3,0x1403,0xffffffffffffffffn]);
  assert.equal(calls.length,0);
  assert.equal(invoke("glGetError",[]),0x0501n);
  invoke("glDrawElements",[4,3,0x1403,16n]);
  assert.deepEqual(calls,[[4,3,0x1403,16]]);
});

test("reports invalid enums for unsupported GLES state queries",()=>{
  const host=makeHost(),gl={getParameter:()=>null};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetIntegerv","glGetFloatv","glGetBooleanv","glGetError"];
  const addresses=new Map(names.map((name,index)=>[name,0xdb00n+BigInt(index*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{
    args.forEach((value,index)=>host.setX(index,value));
    host.imports.get(addresses.get(name))(host);
    return host.getX(0);
  };
  for(const name of names.slice(0,3)){
    invoke(name,[0xdead,0x7000]);
    assert.equal(invoke("glGetError",[]),0x0500n);
  }
});

test("rejects reversed GLES glDrawRangeElements bounds",()=>{
  const host=makeHost(),calls=[];
  const gl={drawElements:(...args)=>calls.push(args)};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([["glDrawRangeElements",0xda00n],["glGetError",0xda08n]]);
  const {runtime}=registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{
    args.forEach((value,index)=>host.setX(index,value));
    host.imports.get(addresses.get(name))(host);
    return host.getX(0);
  };
  invoke("glDrawRangeElements",[4,10,9,3,0x1403,0]);
  assert.equal(runtime.drawCalls,0);
  assert.equal(calls.length,0);
  assert.equal(invoke("glGetError",[]),0x0501n);
  invoke("glDrawRangeElements",[4,9,10,3,0x1403,0]);
  assert.equal(runtime.drawCalls,1);
  assert.deepEqual(calls,[[4,3,0x1403,0]]);
});

test("supports GLES 3 vertex arrays, instanced draws, vector uniforms, and framebuffer blits",()=>{
  const host=makeHost(),calls=[],boundVaos=new Set();
  const gl={
    createVertexArray:()=>({vao:true}),
    bindVertexArray:value=>{calls.push(["bindVertexArray",value]);if(value)boundVaos.add(value);},
    isVertexArray:value=>boundVaos.has(value),
    deleteVertexArray:value=>calls.push(["deleteVertexArray",value]),
    vertexAttribDivisor:(...args)=>calls.push(["vertexAttribDivisor",...args]),
    drawArraysInstanced:(...args)=>calls.push(["drawArraysInstanced",...args]),
    drawElementsInstanced:(...args)=>calls.push(["drawElementsInstanced",...args]),
    uniform2fv:(...args)=>calls.push(["uniform2fv",...args]),
    uniformMatrix2fv:(...args)=>calls.push(["uniformMatrix2fv",...args]),
    blitFramebuffer:(...args)=>calls.push(["blitFramebuffer",...args]),
    drawBuffers:values=>calls.push(["drawBuffers",values]),
    getSupportedExtensions:()=>["EXT_color_buffer_float"]
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGenVertexArrays","glBindVertexArray","glIsVertexArray",
    "glVertexAttribDivisor","glDrawArraysInstanced","glDrawElementsInstanced",
    "glUniform2fv","glUniformMatrix2fv","glBlitFramebuffer","glDrawBuffers","glGetStringi"];
  const addresses=new Map(names.map((name,index)=>[name,0xd000n+BigInt(index*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  const invoke=(name,args)=>{args.forEach((value,index)=>host.setX(index,value));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGenVertexArrays",[1,0x7000]);
  const vao=new DataView(host.readGuest(0x7000n,4).buffer).getUint32(0,true);
  assert.ok(vao>0);
  assert.equal(invoke("glIsVertexArray",[vao]),0n);
  invoke("glBindVertexArray",[vao]);
  assert.equal(invoke("glIsVertexArray",[vao]),1n);
  invoke("glVertexAttribDivisor",[2,1]);
  invoke("glDrawArraysInstanced",[4,0,6,3]);
  invoke("glDrawElementsInstanced",[4,12,0x1403,24,2]);
  runtime.locations.set(4,{program:1,location:{uniform:"v"},attribute:false});
  const floats=host.allocateRuntime(32,4);host.writeGuest(floats,new Uint8Array(32));
  invoke("glUniform2fv",[4,2,floats]);
  invoke("glUniformMatrix2fv",[4,2,0,floats]);
  invoke("glBlitFramebuffer",[0,0,16,16,0,0,16,16,0x4000,0x2600]);
  const drawBuffers=host.allocateRuntime(8,4);
  const view=new DataView(host.memory.buffer);
  view.setUint32(Number(drawBuffers),0x8ce0,true);view.setUint32(Number(drawBuffers)+4,0x8ce1,true);
  invoke("glDrawBuffers",[2,drawBuffers]);
  assert.equal(runtime.drawCalls,2);
  const extensionPointer=invoke("glGetStringi",[0x1f03,0]);
  assert.equal(new TextDecoder().decode(host.readGuest(extensionPointer,26)),"GL_EXT_color_buffer_float\0");
  assert.ok(calls.some(call=>call[0]==="drawArraysInstanced"&&call[4]===3));
  assert.ok(calls.some(call=>call[0]==="uniform2fv"));
  assert.ok(calls.some(call=>call[0]==="uniformMatrix2fv"));
  assert.ok(calls.some(call=>call[0]==="blitFramebuffer"));
  assert.ok(calls.some(call=>call[0]==="drawBuffers"&&call[1].length===2));
});


test("returns raw GLES attribute indices for vertex-array state calls",()=>{
  const host=makeHost(),calls=[];
  const gl={
    getAttribLocation:(_program,name)=>{assert.equal(name,"a_position");return 5;},
    enableVertexAttribArray:index=>calls.push(["enable",index]),
    vertexAttribPointer:(...args)=>calls.push(["pointer",...args])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([
    ["glGetAttribLocation",0xe000n],
    ["glEnableVertexAttribArray",0xe008n],
    ["glVertexAttribPointer",0xe010n]
  ]);
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.programs.set(7,{});
  const name=host.allocateRuntime(16,1);
  host.writeGuest(name,new TextEncoder().encode("a_position\0"));
  const invoke=(symbol,args)=>{
    args.forEach((value,index)=>host.setX(index,value));
    host.imports.get(addresses.get(symbol))(host);
    return host.getX(0);
  };
  assert.equal(invoke("glGetAttribLocation",[7,name]),5n);
  invoke("glEnableVertexAttribArray",[5]);
  invoke("glVertexAttribPointer",[5,2,0x1406,0,0,0]);
  assert.deepEqual(calls,[
    ["enable",5],
    ["pointer",5,2,0x1406,false,0,0]
  ]);
});


test("returns NUL-terminated GLES 3 extension strings from glGetStringi",()=>{
  const host=makeHost();
  const gl={getSupportedExtensions:()=>["EXT_color_buffer_float","OES_texture_float_linear"]};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0x9800n;
  const runtime=registerAndroidGlesImports(host,new Map([["glGetStringi",address]])).runtime;
  host.setX(0,0x1f03n);host.setX(1,1n);
  host.imports.get(address)(host);
  const pointer=host.getX(0);
  assert.ok(pointer>0n);
  const expected=new TextEncoder().encode("GL_OES_texture_float_linear\0");
  assert.deepEqual([...host.readGuest(pointer,expected.length)],[...expected]);
});


test("reports only GLES-compatible extension names and a matching extension count",()=>{
  const host=makeHost();
  const gl={getSupportedExtensions:()=>[
    "WEBGL_lose_context","OES_texture_float_linear","EXT_color_buffer_float"
  ]};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([["glGetString",0x9810n],["glGetIntegerv",0x9818n]]);
  registerAndroidGlesImports(host,addresses);
  host.setX(0,0x1f03n);
  host.imports.get(addresses.get("glGetString"))(host);
  const pointer=host.getX(0);
  const expected=new TextEncoder().encode("GL_EXT_color_buffer_float GL_OES_texture_float_linear\0");
  assert.deepEqual([...host.readGuest(pointer,expected.length)],[...expected]);
  host.setX(0,0x821dn);host.setX(1,0x7000n);
  host.imports.get(addresses.get("glGetIntegerv"))(host);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),2);
});

test("sizes GLES texture uploads by pixel format, type, and unpack alignment",()=>{
  const host=makeHost(),calls=[];
  const gl={
    getParameter:name=>name===0x0cf5?4:0,
    texImage2D:(...args)=>calls.push(["image",...args]),
    texSubImage2D:(...args)=>calls.push(["sub",...args])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glTexImage2D","glTexSubImage2D"];
  const addresses=new Map(names.map((name,index)=>[name,0xf000n+BigInt(index*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{
    args.forEach((value,index)=>host.setX(index,value));
    host.imports.get(addresses.get(name))(host);
  };

  // RGB rows are three bytes wide, but GLES' default unpack alignment pads
  // each row to four bytes. The final row has no trailing padding requirement.
  const rgb=host.allocateRuntime(7,1);
  host.writeGuest(rgb,new Uint8Array([1,2,3,99,4,5,6]));
  invoke("glTexImage2D",[0x0de1,0,0x1907,1,2,0,0x1907,0x1401,rgb]);
  assert.deepEqual([...calls[0][9]],[1,2,3,99,4,5,6]);
  assert.equal(calls[0][7],0x1907);
  assert.equal(calls[0][9] instanceof Uint8Array,true);

  // Non-byte pixel types must be forwarded as the matching typed-array view.
  const rgba16=host.allocateRuntime(8,2);
  host.writeGuest(rgba16,new Uint8Array([1,0,2,0,3,0,4,0]));
  invoke("glTexSubImage2D",[0x0de1,0,0,0,1,1,0x1908,0x1403,rgba16]);
  assert.equal(calls[1][7],0x1908);
  assert.deepEqual([...calls[1][9]],[1,2,3,4]);
  assert.equal(calls[1][9] instanceof Uint16Array,true);
});


test("reads signed integer and packed GLES texture uploads with matching typed arrays",()=>{
  const host=makeHost(),calls=[];
  const gl={
    getParameter:name=>name===0x0cf5?4:0,
    texImage2D:(...args)=>calls.push(args)
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([["glTexImage2D",0xf100n],["glGetError",0xf108n]]);
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{
    args.forEach((value,index)=>host.setX(index,value));
    host.imports.get(addresses.get(name))(host);
    return host.getX(0);
  };

  const signed=host.allocateRuntime(6,2);
  host.writeGuest(signed,new Uint8Array([0xff,0xff,0x02,0x00,0xfd,0xff]));
  invoke("glTexImage2D",[0x0de1,0,0x8d98,1,1,0,0x8d98,0x1402,signed]);
  assert.ok(calls[0][8] instanceof Int16Array);
  assert.deepEqual([...calls[0][8]],[-1,2,-3]);

  const packed=host.allocateRuntime(4,4);
  host.writeGuest(packed,new Uint8Array([0x11,0x22,0x33,0x44]));
  invoke("glTexImage2D",[0x0de1,0,0x1908,1,1,0,0x1908,0x8368,packed]);
  assert.ok(calls[1][8] instanceof Uint32Array);
  assert.deepEqual([...calls[1][8]],[0x44332211]);
});

test("rejects GLES unpack row lengths smaller than the uploaded width",()=>{
  const host=makeHost();
  const gl={getParameter:name=>name===0x0cf5?4:name===0x0cf2?1:0,texImage2D:()=>assert.fail("invalid upload reached WebGL")};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([["glTexImage2D",0xf180n],["glGetError",0xf188n]]);
  registerAndroidGlesImports(host,addresses);
  host.setX(0,0x0de1n);host.setX(1,0n);host.setX(2,0x1908n);
  host.setX(3,2n);host.setX(4,1n);host.setX(5,0n);
  host.setX(6,0x1908n);host.setX(7,0x1401n);host.setX(8,0x5000n);
  host.imports.get(addresses.get("glTexImage2D"))(host);
  host.imports.get(addresses.get("glGetError"))(host);
  assert.equal(host.getX(0),0x0501n);
});

test("writes complete GLES integer state vectors and guest object bindings",()=>{
  const host=makeHost(),framebuffer={kind:"framebuffer"},texture={kind:"texture"},
    buffer={kind:"buffer"},cubeTexture={kind:"cube-texture"};
  const gl={getParameter:name=>name===0x0ba2?[4,8,640,480]:name===0x0d33?4096
    :name===0x8ca6?framebuffer:name===0x8069?texture
      :name===0x88ed?buffer:name===0x8514?cubeTexture:0};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0xfa00n;
  const runtime=registerAndroidGlesImports(host,new Map([["glGetIntegerv",address]])).runtime;
  runtime.framebuffers.set(11,framebuffer);runtime.textures.set(12,texture);
  runtime.buffers.set(13,buffer);runtime.textures.set(14,cubeTexture);
  host.setX(0,0x0ba2n);host.setX(1,0x7100n);
  host.imports.get(address)(host);
  assert.deepEqual([...new Int32Array(host.readGuest(0x7100n,16).buffer)],[4,8,640,480]);
  host.setX(0,0x0d33n);host.setX(1,0x7110n);
  host.imports.get(address)(host);
  assert.equal(new DataView(host.readGuest(0x7110n,4).buffer).getInt32(0,true),4096);
  host.setX(0,0x8ca6n);host.setX(1,0x7114n);
  host.imports.get(address)(host);
  assert.equal(new DataView(host.readGuest(0x7114n,4).buffer).getInt32(0,true),11);
  host.setX(0,0x8069n);host.setX(1,0x7118n);
  host.imports.get(address)(host);
  assert.equal(new DataView(host.readGuest(0x7118n,4).buffer).getInt32(0,true),12);
  host.setX(0,0x88edn);host.setX(1,0x711cn);
  host.imports.get(address)(host);
  assert.equal(new DataView(host.readGuest(0x711cn,4).buffer).getInt32(0,true),13);
  host.setX(0,0x8514n);host.setX(1,0x7120n);
  host.imports.get(address)(host);
  assert.equal(new DataView(host.readGuest(0x7120n,4).buffer).getInt32(0,true),14);
});


test("accounts for GLES unpack row length and skipped rows and pixels",()=>{
  const host=makeHost(),calls=[];
  const state=new Map([[0x0cf5,4],[0x0cf2,4],[0x0cf3,1],[0x0cf4,1]]);
  const gl={
    getParameter:name=>state.get(name)??0,
    texImage2D:(...args)=>calls.push(args),
    pixelStorei:(name,value)=>state.set(name,value)
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map([["glTexImage2D",0xfb00n],["glPixelStorei",0xfb08n]]);
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((value,index)=>host.setX(index,value));host.imports.get(addresses.get(name))(host);};
  const pixels=host.allocateRuntime(18,1);
  host.writeGuest(pixels,Uint8Array.from({length:18},(_,i)=>i));
  invoke("glTexImage2D",[0x0de1,0,0x1907,1,1,0,0x1907,0x1401,pixels]);
  assert.equal(calls.length,1);
  // The bridge advances the host view to the first requested pixel, then
  // temporarily clears WebGL's own skip state to avoid applying skips twice.
  assert.equal(calls[0][8].length,3);
  assert.deepEqual([...calls[0][8]],[15,16,17]);
  assert.equal(state.get(0x0cf3),1);
  assert.equal(state.get(0x0cf4),1);
  invoke("glPixelStorei",[0x0cf2,0]);
  assert.equal(state.get(0x0cf2),0);
});

test("returns WebGL-generated errors through GLES glGetError without losing bridge errors",()=>{
  const host=makeHost();
  const queued=[];
  const gl={getError(){return queued.shift()??0;}};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0xb100n;
  const runtime=registerAndroidGlesImports(host,new Map([["glGetError",address]])).runtime;
  const invoke=()=>{host.imports.get(address)(host);return host.getX(0);};

  runtime.fail(0x0501);
  queued.push(0x0500,0x0502,0);
  assert.equal(invoke(),0x0501n);
  assert.equal(invoke(),0x0500n);
  assert.equal(invoke(),0x0502n);
  assert.equal(invoke(),0n);
});

test("maps WebGL context-loss errors to the GLES context-lost enum",()=>{
  const host=makeHost();
  const gl={getError:()=>0x9242};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0xb108n;
  registerAndroidGlesImports(host,new Map([["glGetError",address]]));
  host.imports.get(address)(host);
  assert.equal(host.getX(0),0x0507n);
});

test("reports invalid integer, float, and boolean state-query enums",()=>{
  const host=makeHost();
  const gl={getParameter:()=>null};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetIntegerv","glGetFloatv","glGetBooleanv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xb200n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  for(const name of names.slice(0,3)){
    invoke(name,[0xdead,0x7000]);
    assert.equal(invoke("glGetError",[]),0x0500n);
  }
});

test("supports GLES indexed and 64-bit integer state queries",()=>{
  const host=makeHost();
  const buffer={name:"uniform-buffer"};
  const gl={
    getParameter:pname=>pname===0x8a34?4294967295: new Int32Array([1,2,3,4]),
    getIndexedParameter:(pname,index)=>pname===0x8a28&&index===2?buffer:64
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetInteger64v","glGetIntegeri_v","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xb300n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.buffers.set(9,buffer);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};

  invoke("glGetInteger64v",[0x8a34,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,8).buffer).getBigInt64(0,true),4294967295n);
  invoke("glGetInteger64v",[0x0ba2,0x7010n]);
  const vector=new DataView(host.readGuest(0x7010n,32).buffer);
  assert.deepEqual([0,1,2,3].map(i=>vector.getBigInt64(i*8,true)),[1n,2n,3n,4n]);
  invoke("glGetIntegeri_v",[0x8a28,2,0x7040n]);
  assert.equal(new DataView(host.readGuest(0x7040n,4).buffer).getInt32(0,true),9);
  assert.equal(invoke("glGetError",[]),0n);
});

test("translates guest buffer handles for indexed GLES buffer bindings",()=>{
  const host=makeHost(),calls=[];
  const buffer={id:"buffer"};
  const gl={
    bindBufferBase:(...args)=>calls.push(["base",...args]),
    bindBufferRange:(...args)=>calls.push(["range",...args])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glBindBufferBase","glBindBufferRange","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xb400n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.buffers.set(17,buffer);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glBindBufferBase",[0x8a11,2,17]);
  invoke("glBindBufferRange",[0x8a11,3,17,16,128]);
  assert.deepEqual(calls,[
    ["base",0x8a11,2,buffer],
    ["range",0x8a11,3,buffer,16,128]
  ]);
  invoke("glBindBufferRange",[0x8a11,3,17,-1,128]);
  assert.equal(invoke("glGetError",[]),0x0501n);
});

test("uses GLES pixel buffer offsets for texture uploads and framebuffer readback",()=>{
  const host=makeHost(),calls=[];
  const unpack={},pack={};
  const gl={
    getParameter:pname=>pname===0x88ef?unpack:pname===0x88ed?pack:4,
    texImage2D:(...args)=>calls.push(["image",...args]),
    texSubImage2D:(...args)=>calls.push(["subimage",...args]),
    readPixels:(...args)=>calls.push(["read",...args])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glTexImage2D","glTexSubImage2D","glReadPixels"];
  const addresses=new Map(names.map((name,i)=>[name,0xb500n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);};
  invoke("glTexImage2D",[0x0de1,0,0x1908,2,2,0,0x1908,0x1401,64]);
  invoke("glTexSubImage2D",[0x0de1,0,0,0,2,2,0x1908,0x1401,96]);
  invoke("glReadPixels",[0,0,2,2,0x1908,0x1401,128]);
  assert.equal(calls[0][calls[0].length-1],64);
  assert.equal(calls[1][calls[1].length-1],96);
  assert.equal(calls[2][calls[2].length-1],128);
});

test("exposes GLES vertex attribute state and guest buffer bindings",()=>{
  const host=makeHost();
  const buffer={id:"array-buffer"};
  const gl={
    getVertexAttrib:(index,pname)=>pname===0x889f?buffer:pname===0x8626?new Float32Array([1,2,3,4]):1,
    getVertexAttribOffset:()=>24
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetVertexAttribiv","glGetVertexAttribfv","glGetVertexAttribPointerv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xb600n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.buffers.set(23,buffer);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetVertexAttribiv",[2,0x889f,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),23);
  invoke("glGetVertexAttribfv",[2,0x8626,0x7010n]);
  const floats=new Float32Array(host.readGuest(0x7010n,16).buffer);
  assert.deepEqual([...floats],[1,2,3,4]);
  invoke("glGetVertexAttribPointerv",[2,0x8645,0x7030n]);
  assert.equal(new DataView(host.readGuest(0x7030n,8).buffer).getBigUint64(0,true),24n);
  assert.equal(invoke("glGetError",[]),0n);
});

test("supports integer and float GLES texture parameter queries",()=>{
  const host=makeHost();
  const gl={getTexParameter:(target,pname)=>pname===0x2801?9729:0.5};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetTexParameteriv","glGetTexParameterfv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xb700n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetTexParameteriv",[0x0de1,0x2801,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),9729);
  invoke("glGetTexParameterfv",[0x0de1,0x2800,0x7010n]);
  assert.equal(new DataView(host.readGuest(0x7010n,4).buffer).getFloat32(0,true),0.5);
  assert.equal(invoke("glGetError",[]),0n);
});

test("treats an unbound vertex attribute buffer as guest object zero",()=>{
  const host=makeHost();
  const gl={getVertexAttrib:()=>null};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetVertexAttribiv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xb800n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetVertexAttribiv",[0,0x889f,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),0);
  assert.equal(invoke("glGetError",[]),0n);
});

test("maps GLES sync objects and forwards fence wait operations",()=>{
  const host=makeHost(),calls=[];
  const sync={id:"fence"};
  const gl={
    fenceSync:(...args)=>{calls.push(["fence",...args]);return sync;},
    isSync:value=>value===sync,
    deleteSync:value=>calls.push(["delete",value]),
    clientWaitSync:(...args)=>{calls.push(["clientWait",...args]);return 0x911c;},
    waitSync:(...args)=>calls.push(["wait",...args]),
    getSyncParameter:(value,pname)=>pname===0x9114?0x911c:0x9117
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glFenceSync","glIsSync","glClientWaitSync","glWaitSync","glGetSynciv","glDeleteSync","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xb900n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  const handle=invoke("glFenceSync",[0x9117,0]);
  assert.equal(handle,1n);
  assert.equal(invoke("glIsSync",[handle]),1n);
  assert.equal(invoke("glClientWaitSync",[handle,1,1000]),0x911cn);
  invoke("glWaitSync",[handle,0,0xffffffffffffffffn]);
  invoke("glGetSynciv",[handle,0x9114,1,0x7000n,0x7010n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),1);
  assert.equal(new DataView(host.readGuest(0x7010n,4).buffer).getInt32(0,true),0x911c);
  invoke("glDeleteSync",[handle]);
  assert.equal(invoke("glIsSync",[handle]),0n);
  assert.equal(calls[0][0],"fence");
  assert.deepEqual(calls.find(call=>call[0]==="wait"),["wait",sync,0,-1]);
  assert.equal(invoke("glGetError",[]),0n);
});

test("validates GLES fence condition and rejects deletion of unknown sync handles",()=>{
  const host=makeHost();
  const gl={fenceSync:()=>({}),deleteSync(){}};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glFenceSync","glDeleteSync","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xba00n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  assert.equal(invoke("glFenceSync",[0,0]),0n);
  assert.equal(invoke("glGetError",[]),0x0500n);
  invoke("glDeleteSync",[0]);
  assert.equal(invoke("glGetError",[]),0x0501n);
});

test("returns earlier WebGL errors before later bridge validation errors",()=>{
  const host=makeHost();
  const queued=[0x0500,0];
  const gl={getError(){return queued.shift()??0;}};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const address=0xbb00n;
  const runtime=registerAndroidGlesImports(host,new Map([["glGetError",address]])).runtime;
  runtime.fail(0x0501);
  const invoke=()=>{host.imports.get(address)(host);return host.getX(0);};
  assert.equal(invoke(),0x0500n);
  assert.equal(invoke(),0x0501n);
  assert.equal(invoke(),0n);
});

test("supports GLES sampler object creation, binding, parameters, and deletion",()=>{
  const host=makeHost(),calls=[];
  const sampler={id:"sampler"};
  const gl={
    createSampler:()=>sampler,
    bindSampler:(...args)=>calls.push(["bind",...args]),
    samplerParameteri:(...args)=>calls.push(["parameteri",...args]),
    samplerParameterf:(...args)=>calls.push(["parameterf",...args]),
    getSamplerParameter:()=>9729,
    deleteSampler:value=>calls.push(["delete",value]),
    isSampler:value=>value===sampler
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGenSamplers","glBindSampler","glSamplerParameteri","glSamplerParameterf","glGetSamplerParameteriv","glDeleteSamplers","glIsSampler","glGetError","glGetIntegeri_v"];
  const addresses=new Map(names.map((name,i)=>[name,0xbc00n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGenSamplers",[1,0x7000n]);
  const id=new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true);
  assert.equal(id,1);
  assert.equal(invoke("glIsSampler",[id]),0n);
  invoke("glBindSampler",[2,id]);
  assert.equal(invoke("glIsSampler",[id]),1n);
  invoke("glGetIntegeri_v",[0x8919,2,0x7010n]);
  assert.equal(new DataView(host.readGuest(0x7010n,4).buffer).getInt32(0,true),id);
  invoke("glBindSampler",[2,0]);
  invoke("glGetIntegeri_v",[0x8919,2,0x7010n]);
  assert.equal(new DataView(host.readGuest(0x7010n,4).buffer).getInt32(0,true),0);
  invoke("glBindSampler",[2,id]);
  invoke("glSamplerParameteri",[id,0x2801,9729]);
  host.setV(0,0.5);
  invoke("glSamplerParameterf",[id,0x2800]);
  invoke("glGetSamplerParameteriv",[id,0x2801,0x7010n]);
  assert.equal(new DataView(host.readGuest(0x7010n,4).buffer).getInt32(0,true),9729);
  assert.equal(invoke("glIsSampler",[id]),1n);
  invoke("glDeleteSamplers",[1,0x7000n]);
  assert.equal(invoke("glIsSampler",[id]),0n);
  assert.equal(invoke("glGetError",[]),0n);
  assert.equal(calls[0][0],"bind");
});

test("forwards integer-vector texture and sampler parameters",()=>{
  const host=makeHost(),calls=[];
  const sampler={};
  const gl={
    texParameteri:(...args)=>calls.push(["texture",...args]),
    samplerParameteri:(...args)=>calls.push(["sampler",...args])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glTexParameteriv","glSamplerParameteriv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xbd00n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.samplers.set(3,sampler);
  writeI32(host,0x7000n,0x1903);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glTexParameteriv",[0x0de1,0x8e42,0x7000n]);
  invoke("glSamplerParameteriv",[3,0x8e42,0x7000n]);
  assert.deepEqual(calls,[
    ["texture",0x0de1,0x8e42,0x1903],
    ["sampler",sampler,0x8e42,0x1903]
  ]);
  assert.equal(invoke("glGetError",[]),0n);
});

test("silently ignores GLES uniform updates with location minus one",()=>{
  const host=makeHost(),calls=[];
  const gl={uniform1i:(...args)=>calls.push(args)};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glUniform1i","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xbe00n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glUniform1i",[-1,7]);
  assert.deepEqual(calls,[]);
  assert.equal(invoke("glGetError",[]),0n);
});

test("reports GLES shader and program info-log/source lengths",()=>{
  const host=makeHost();
  const shader={source:"void main(){}",log:"shader warning"};
  const program={log:"link warning",shaders:[shader]};
  const gl={
    getShaderInfoLog:s=>s.log,getShaderSource:s=>s.source,
    getShaderParameter:()=>1,
    getProgramInfoLog:p=>p.log,getAttachedShaders:p=>p.shaders,
    getProgramParameter:(p,pname)=>pname===0x8b86?0:pname===0x8b89?0:1,
    getActiveUniform:()=>null,getActiveAttrib:()=>null
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetShaderiv","glGetProgramiv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xbf00n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.shaders.set(1,shader);runtime.programs.set(2,program);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetShaderiv",[1,0x8b84,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),"shader warning".length+1);
  invoke("glGetShaderiv",[1,0x8b88,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),"void main(){}".length+1);
  invoke("glGetProgramiv",[2,0x8b84,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),"link warning".length+1);
  invoke("glGetProgramiv",[2,0x8b85,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),1);
  assert.equal(invoke("glGetError",[]),0n);
});

test("reads float, signed, and unsigned GLES uniform values through guest locations",()=>{
  const host=makeHost();
  const program={};
  const location={};
  const gl={getUniform:(p,l)=>new Float32Array([1.5,2.5,3.5,4.5])};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetUniformfv","glGetUniformiv","glGetUniformuiv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xc000n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.programs.set(4,program);
  runtime.locations.set(9,{program:4,location,attribute:false});
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetUniformfv",[4,9,0x7000n]);
  assert.deepEqual([...new Float32Array(host.readGuest(0x7000n,16).buffer)],[1.5,2.5,3.5,4.5]);
  invoke("glGetUniformiv",[4,9,0x7020n]);
  assert.deepEqual([...new Int32Array(host.readGuest(0x7020n,16).buffer)],[1,2,3,4]);
  invoke("glGetUniformuiv",[4,9,0x7040n]);
  assert.deepEqual([...new Uint32Array(host.readGuest(0x7040n,16).buffer)],[1,2,3,4]);
  assert.equal(invoke("glGetError",[]),0n);
});

test("caches GLES uniform locations and invalidates them after program relinking",()=>{
  const host=makeHost(),calls=[];
  const program={};
  const gl={
    getUniformLocation:(p,name)=>{calls.push(name);return {name,serial:calls.length};},
    linkProgram:()=>calls.push("link")
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetUniformLocation","glLinkProgram"];
  const addresses=new Map(names.map((name,i)=>[name,0xc100n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.programs.set(5,program);
  const stringPointer=0x7000n;
  host.writeGuest(stringPointer,new TextEncoder().encode("u_color\0"));
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  const first=invoke("glGetUniformLocation",[5,stringPointer]);
  const second=invoke("glGetUniformLocation",[5,stringPointer]);
  assert.equal(first,second);
  assert.equal(calls.filter(value=>value==="u_color").length,1);
  invoke("glLinkProgram",[5]);
  const third=invoke("glGetUniformLocation",[5,stringPointer]);
  assert.notEqual(third,first);
  assert.equal(calls.filter(value=>value==="u_color").length,2);
});

test("reports invalid GLES shader and program query enums",()=>{
  const host=makeHost();
  const shader={},program={};
  const gl={getShaderParameter:()=>null,getProgramParameter:()=>null};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetShaderiv","glGetProgramiv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xc200n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.shaders.set(1,shader);runtime.programs.set(2,program);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetShaderiv",[1,0xdead,0x7000n]);
  assert.equal(invoke("glGetError",[]),0x0500n);
  invoke("glGetProgramiv",[2,0xdead,0x7000n]);
  assert.equal(invoke("glGetError",[]),0x0500n);
});

test("rejects negative GLES info-log output capacities",()=>{
  const host=makeHost();
  const shader={};
  const gl={getShaderInfoLog:()=>"log"};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetShaderInfoLog","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xc300n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.shaders.set(1,shader);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetShaderInfoLog",[1,-1,0,0x7000n]);
  assert.equal(invoke("glGetError",[]),0x0501n);
});

test("returns zero lengths for empty GLES shader and program logs and source",()=>{
  const host=makeHost(),shader={},program={};
  const gl={getShaderInfoLog:()=>"",getShaderSource:()=>"",getProgramInfoLog:()=>""};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetShaderiv","glGetProgramiv"];
  const addresses=new Map(names.map((name,i)=>[name,0xc400n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.shaders.set(1,shader);runtime.programs.set(2,program);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);};
  for(const pname of [0x8b84,0x8b88]){
    invoke("glGetShaderiv",[1,pname,0x7000n]);
    assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),0);
  }
  invoke("glGetProgramiv",[2,0x8b84,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,4).buffer).getInt32(0,true),0);
});

test("supports GLES uniform block and active-uniform introspection",()=>{
  const host=makeHost(),calls=[];
  const program={};
  const gl={
    getUniformBlockIndex:(p,name)=>name==="SceneBlock"?2:0xffffffff,
    uniformBlockBinding:(...args)=>calls.push(["binding",...args]),
    getActiveUniformBlockParameter:(p,index,pname)=>pname===0x8a43?new Uint32Array([1,3]):16,
    getActiveUniformBlockName:()=>"SceneBlock",
    getUniformIndices:(p,names)=>Uint32Array.from(names.map(name=>name==="u_color"?3:0xffffffff)),
    getActiveUniforms:(p,indices,pname)=>Int32Array.from(indices,()=>pname===0x8a37?16:1)
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetUniformBlockIndex","glUniformBlockBinding","glGetActiveUniformBlockiv",
    "glGetActiveUniformBlockName","glGetUniformIndices","glGetActiveUniformsiv"];
  const addresses=new Map(names.map((name,i)=>[name,0xc500n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.programs.set(6,program);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  const blockName=0x7000n;host.writeGuest(blockName,new TextEncoder().encode("SceneBlock\0"));
  assert.equal(invoke("glGetUniformBlockIndex",[6,blockName]),2n);
  invoke("glUniformBlockBinding",[6,2,4]);
  invoke("glGetActiveUniformBlockiv",[6,2,0x8a43,0x7010n]);
  assert.deepEqual([...new Uint32Array(host.readGuest(0x7010n,8).buffer)],[1,3]);
  invoke("glGetActiveUniformBlockName",[6,2,32,0,0x7020n]);
  assert.equal(new TextDecoder().decode(host.readGuest(0x7020n,10)).replace(/\0.*$/s,""),"SceneBlock");
  const namePointer=0x7040n;host.writeGuest(namePointer,new TextEncoder().encode("u_color\0"));
  const namesPointer=0x7060n;new DataView(host.memory.buffer).setBigUint64(Number(namesPointer),namePointer,true);
  invoke("glGetUniformIndices",[6,1,namesPointer,0x7070n]);
  assert.equal(new DataView(host.readGuest(0x7070n,4).buffer).getUint32(0,true),3);
  writeI32(host,0x7080n,3);
  invoke("glGetActiveUniformsiv",[6,1,0x7080n,0x8a37,0x7090n]);
  assert.equal(new DataView(host.readGuest(0x7090n,4).buffer).getInt32(0,true),16);
  assert.deepEqual(calls,[["binding",program,2,4]]);
});

test("supports GLES 3D texture uploads with image-height and skipped-image state",()=>{
  const host=makeHost(),calls=[];
  const unpack = new Map([[0x0cf5,4],[0x0cf2,3],[0x0cf3,1],[0x0cf4,1],[0x806e,3],[0x806d,1]]);
  const gl={
    getParameter:pname=>unpack.get(pname)??null,
    pixelStorei:(pname,value)=>unpack.set(pname,value),
    texImage3D:(...args)=>{
      assert.equal(unpack.get(0x0cf3),0);
      assert.equal(unpack.get(0x0cf4),0);
      assert.equal(unpack.get(0x806d),0);
      calls.push(["image",...args]);
    },
    texSubImage3D:(...args)=>calls.push(["subimage",...args]),
    texStorage3D:(...args)=>calls.push(["storage",...args]),
    copyTexSubImage3D:(...args)=>calls.push(["copy",...args])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glTexImage3D","glTexSubImage3D","glTexStorage3D","glCopyTexSubImage3D"];
  const addresses=new Map(names.map((name,i)=>[name,0xc600n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);};
  const required=104; // unpack image height, skipped image/row/pixel, and trailing rows
  const pointer=0x7000n;
  host.writeGuest(pointer,new Uint8Array(required));
  invoke("glTexImage3D",[0x806f,0,0x8058,1,2,2,0,0x1908,0x1401,pointer]);
  assert.equal(calls[0][0],"image");
  assert.equal(calls[0][calls[0].length-1].byteLength,required-52);
  assert.deepEqual([...calls[0][calls[0].length-1]],new Array(required-52).fill(0));
  assert.equal(unpack.get(0x0cf3),1);
  assert.equal(unpack.get(0x0cf4),1);
  assert.equal(unpack.get(0x806d),1);
  invoke("glTexSubImage3D",[0x806f,0,0,0,0,1,2,2,0x1908,0x1401,pointer]);
  invoke("glTexStorage3D",[0x806f,1,0x8058,4,4,4]);
  invoke("glCopyTexSubImage3D",[0x806f,0,0,0,0,0,0,2,2]);
  assert.equal(calls.length,4);
});

test("forwards GLES per-buffer clear operations with correctly sized values",()=>{
  const host=makeHost(),calls=[];
  const gl={
    clearBufferfv:(...args)=>calls.push(["f",...args]),
    clearBufferiv:(...args)=>calls.push(["i",...args]),
    clearBufferuiv:(...args)=>calls.push(["u",...args]),
    clearBufferfi:(...args)=>calls.push(["fi",...args])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glClearBufferfv","glClearBufferiv","glClearBufferuiv","glClearBufferfi"];
  const addresses=new Map(names.map((name,i)=>[name,0xc700n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const floats=host.allocateRuntime(16,4);host.writeGuest(floats,new Uint8Array(new Float32Array([1,2,3,4]).buffer));
  const ints=host.allocateRuntime(16,4);host.writeGuest(ints,new Uint8Array(new Int32Array([5,6,7,8]).buffer));
  const uints=host.allocateRuntime(16,4);host.writeGuest(uints,new Uint8Array(new Uint32Array([9,10,11,12]).buffer));
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);};
  invoke("glClearBufferfv",[0x1800,0,floats]);
  invoke("glClearBufferiv",[0x1800,1,ints]);
  invoke("glClearBufferuiv",[0x1800,2,uints]);
  host.setV(0,0.75);
  invoke("glClearBufferfi",[0x84f9,0,3]);
  assert.equal(calls[0][3].length,4);
  assert.equal(calls[1][3].length,4);
  assert.equal(calls[2][3].length,4);
  assert.deepEqual(calls[3],["fi",0x84f9,0,0.75,3]);
});

test("distinguishes invalid buffer and renderbuffer query enums from missing bindings",()=>{
  const host=makeHost();
  const gl={getBufferParameter:()=>null,getRenderbufferParameter:()=>null};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetBufferParameteriv","glGetRenderbufferParameteriv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xc800n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetBufferParameteriv",[0x8892,0x8764,0x7000n]);
  assert.equal(invoke("glGetError",[]),0x0502n);
  invoke("glGetBufferParameteriv",[0x8892,0xdead,0x7000n]);
  assert.equal(invoke("glGetError",[]),0x0500n);
  invoke("glGetRenderbufferParameteriv",[0x8d41,0x8d42,0x7000n]);
  assert.equal(invoke("glGetError",[]),0x0502n);
  invoke("glGetRenderbufferParameteriv",[0x8d41,0xdead,0x7000n]);
  assert.equal(invoke("glGetError",[]),0x0500n);
});

test("supports GLES 64-bit buffer size queries and validates buffer targets",()=>{
  const host=makeHost();
  const gl={getBufferParameter:(target,pname)=>pname===0x8764?65536:null};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glGetBufferParameteri64v","glGetBufferParameteriv","glGetError"];
  const addresses=new Map(names.map((name,i)=>[name,0xc900n+BigInt(i*8)]));
  registerAndroidGlesImports(host,addresses);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("glGetBufferParameteri64v",[0x8892,0x8764,0x7000n]);
  assert.equal(new DataView(host.readGuest(0x7000n,8).buffer).getBigInt64(0,true),65536n);
  invoke("glGetBufferParameteriv",[0xdead,0x8764,0x7000n]);
  assert.equal(invoke("glGetError",[]),0x0500n);
});

test("supports GLES framebuffer texture layers and invalidation",()=>{
  const host=makeHost(),calls=[];
  const texture={};
  const gl={
    framebufferTextureLayer:(...args)=>calls.push(["layer",...args]),
    invalidateFramebuffer:(...args)=>calls.push(["invalidate",...args]),
    invalidateSubFramebuffer:(...args)=>calls.push(["subinvalidate",...args])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const names=["glFramebufferTextureLayer","glInvalidateFramebuffer","glInvalidateSubFramebuffer"];
  const addresses=new Map(names.map((name,i)=>[name,0xca00n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  runtime.textures.set(12,texture);
  const attachments=0x7000n;
  writeI32(host,attachments,0x8ce0);
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);};
  invoke("glFramebufferTextureLayer",[0x8d40,0x8ce0,12,1,2]);
  invoke("glInvalidateFramebuffer",[0x8d40,1,attachments]);
  invoke("glInvalidateSubFramebuffer",[0x8d40,1,attachments,1,2,3,4]);
  assert.deepEqual(calls,[
    ["layer",0x8d40,0x8ce0,texture,1,2],
    ["invalidate",0x8d40,[0x8ce0]],
    ["subinvalidate",0x8d40,[0x8ce0],1,2,3,4]
  ]);
});

test("resolves GLES entry points absent from the link plan once into stable runtime stubs",()=>{
  const host=makeHost();
  const declared=0xb100n;
  const runtime=registerAndroidGlesImports(host,new Map([["glGetError",declared]])).runtime;
  const gl={clearBufferfv:(target,buffer,drawbuffer,value)=>{gl.calls.push([target,buffer,drawbuffer,value]);},calls:[]};
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  assert.equal(runtime.resolveProc("glGetError"),declared);
  assert.equal(host.importNames.get(declared),"glGetError");
  const vao=runtime.resolveProc("glBindVertexArray");
  assert.ok(vao>0n&&vao!==declared,"existing handlers are exposed under a fresh runtime stub");
  const first=runtime.resolveProc("glClearBufferfv");
  assert.ok(first>0n);
  assert.equal(runtime.resolveProc("glClearBufferfv"),first,"same name yields the same stub");
  assert.equal(host.importNames.get(first),"glClearBufferfv");
  host.setX(0,0x0405n);host.setX(1,0n);host.setX(2,0x0004n);host.setX(3,0x9000n);
  host.imports.get(first)(host);
  assert.equal(gl.calls.length,1);
  assert.equal(gl.calls[0][0],0x0405);
  const unknown=runtime.resolveProc("glDispatchCompute");
  assert.ok(unknown>0n&&unknown!==first);
  host.setX(0,0x1234n);
  host.imports.get(unknown)(host);
  assert.equal(host.getX(0),0n);
  assert.equal(runtime.unimplemented.get("glDispatchCompute"),1);
  assert.equal(runtime.resolveProc("not_a_gl_function"),0n);
});

test("bridges GLES 3.0 queries, integer vertex attributes, indexed blending, and internal formats",()=>{
  const host=makeHost(),calls=[];
  const gl={
    createQuery:()=>({query:calls.length,result:7}),
    deleteQuery:q=>calls.push(["deleteQuery",q]),
    beginQuery:(target,query)=>calls.push(["beginQuery",target,query]),
    endQuery:target=>calls.push(["endQuery",target]),
    getQueryParameter:(query,pname)=>pname===0x8867?true:query.result,
    vertexAttribIPointer:(...args)=>calls.push(["vertexAttribIPointer",...args]),
    enablei:(...args)=>calls.push(["enablei",...args]),
    blendFunci:(...args)=>calls.push(["blendFunci",...args]),
    getInternalformatParameter:(target,format,pname)=>Int32Array.from([8,0])
  };
  host.androidEglRuntime={currentContext:1n,contexts:new Map([[1n,{gl}]])};
  const addresses=new Map(["glGenQueries","glBeginQuery","glEndQuery","glGetQueryObjectivEXT","glDeleteQueries",
    "glVertexAttribIPointer","glEnablei","glBlendFunci","glGetInternalformativ"].map((n,i)=>[n,0xa000n+BigInt(i*8)]));
  const runtime=registerAndroidGlesImports(host,addresses).runtime;
  const invoke=(name,args)=>{args.forEach((v,i)=>host.setX(i,v));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  const queryPtr=0x2000n, outPtr=0x2020n;
  invoke("glGenQueries",[1,queryPtr]);
  const id=new DataView(host.memory.buffer).getInt32(Number(queryPtr),true);
  assert.ok(id>0);
  const query=runtime.queries.get(id);
  assert.ok(query);
  invoke("glBeginQuery",[0x8c2f,id]);
  invoke("glEndQuery",[0x8c2f]);
  assert.deepEqual(calls.filter(c=>c[0]==="beginQuery"||c[0]==="endQuery"),
    [["beginQuery",0x8c2f,query],["endQuery",0x8c2f]]);
  invoke("glGetQueryObjectivEXT",[id,0x8867,outPtr]);
  assert.equal(new DataView(host.memory.buffer).getInt32(Number(outPtr),true),1);
  invoke("glGetQueryObjectivEXT",[id,0x8866,outPtr]);
  assert.equal(new DataView(host.memory.buffer).getInt32(Number(outPtr),true),7);
  invoke("glVertexAttribIPointer",[2,4,0x1405,12,8]);
  assert.deepEqual(calls.find(c=>c[0]==="vertexAttribIPointer"),["vertexAttribIPointer",2,4,0x1405,12,8]);
  invoke("glEnablei",[0x0c11,1]);
  invoke("glBlendFunci",[0,1,1]);
  assert.deepEqual(calls.find(c=>c[0]==="enablei"),["enablei",0x0c11,1]);
  assert.deepEqual(calls.find(c=>c[0]==="blendFunci"),["blendFunci",0,1,1]);
  const formatOut=0x2040n;
  invoke("glGetInternalformativ",[0x8d41,0x8058,0x8d57,2,formatOut]);
  assert.equal(new DataView(host.memory.buffer).getInt32(Number(formatOut),true),8);
  assert.equal(new DataView(host.memory.buffer).getInt32(Number(formatOut)+4,true),0);
  invoke("glDeleteQueries",[1,queryPtr]);
  assert.equal(runtime.queries.has(id),false);
  assert.equal(calls.filter(c=>c[0]==="deleteQuery").length,1);
  // Malformed generated ids and query pnames record GL errors, never crash.
  invoke("glBeginQuery",[0x8c2f,9999]);
  assert.equal(runtime.error,0x0502);
});
