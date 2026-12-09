import test from "node:test";
import assert from "node:assert/strict";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";
import { createGuestExecutionRuntime } from "../src/runtime/guest-execution-runtime.mjs";
import { registerBionicSystemImports } from "../src/android/bionic-system.mjs";

const manifest={format:"eaglerrock-wasm-dispatch-v1",sharedMemory:true,
  batches:[{file:"empty.wasm",start:"0x7000001000",end:"0x7000001004",functions:1}]};
const wasm=Uint8Array.from([0,97,115,109,1,0,0,0,1,5,1,96,1,127,0,2,17,1,3,101,110,118,6,109,101,109,111,114,121,2,3,16,128,128,4,3,2,1,0,7,12,2,6,109,101,109,111,114,121,2,3,114,117,110,0,0,10,9,1,7,0,32,0,11]);

test("reports deterministic process, page, and uname information",async()=>{
  const memory=new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const mapper=createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const runtime=createGuestExecutionRuntime({memory,guestMemory:mapper,guestMemoryBase:0x6ffff00000n,
    initialMemoryPages:16,maximumMemoryPages:32,stackBytes:4096,dispatchManifest:manifest,loadBytes:async()=>wasm});
  const base=0x6ffff02000n;
  mapper.mapRegion({guestAddress:base,size:1024,permissions:"rw",name:"system-test"});
  mapper.setTpidrEl0(base);
  const stubs=[["getpid",0x7000003000n],["getpagesize",0x7000003004n],["uname",0x7000003008n],["gethostname",0x700000300cn],["sysconf",0x7000003010n],["__android_log_write",0x7000003020n],["__android_log_print",0x7000003024n],["__android_log_buf_write",0x7000003028n],["__android_log_is_loggable",0x700000302cn],["__android_log_set_minimum_priority",0x7000003030n],["__android_log_get_minimum_priority",0x7000003034n]]
    .map(([name,address])=>({name,address:"0x"+address.toString(16)}));
  const logs=[];
  const report=registerBionicSystemImports(runtime,stubs,{hostname:"er2-test",monotonicNow:()=>1234.5,realtimeNow:()=>1700000000123,onLog:entry=>logs.push(entry)});
  assert.equal(report.registered.length,stubs.length);
  assert.equal((await runtime.invokeGuest(0x7000003000n)).x0,1n);
  assert.equal((await runtime.invokeGuest(0x7000003004n)).x0,4096n);
  assert.equal((await runtime.invokeGuest(0x7000003010n,{args:[30n]})).x0,4096n);
  await runtime.invokeGuest(0x7000003008n,{args:[base]});
  const uname=mapper.readGuest(base,390);
  const decode=offset=>new TextDecoder().decode(uname.slice(offset,offset+65)).replace(/\0.*$/s,"");
  assert.deepEqual([decode(0),decode(65),decode(260)],["Linux","er2-test","aarch64"]);
  await runtime.invokeGuest(0x700000300cn,{args:[base+512n,16n]});
  assert.equal(new TextDecoder().decode(mapper.readGuest(base+512n,9)).replace(/\0.*$/s,""),"er2-test");
  const putString=(address,value)=>mapper.writeGuest(address,new TextEncoder().encode(value+"\\0"));
  const tag=base+600n, message=base+640n, format=base+680n, word=base+720n;
  putString(tag,"Game"); putString(message,"ready"); putString(word,"Bedrock");
  assert.equal((await runtime.invokeGuest(0x7000003020n,{args:[4n,tag,message]})).x0,1n);
  putString(format,"%s:%d/%llx");
  assert.equal((await runtime.invokeGuest(0x7000003024n,{args:[5n,tag,format,word,42n,0x1234n]})).x0,15n);
  assert.equal((await runtime.invokeGuest(0x7000003028n,{args:[1n,6n,tag,message]})).x0,1n);
  assert.deepEqual(logs.map(entry=>[entry.priority,entry.tag,entry.message]),[
    [4,"Game","ready"],[5,"Game","Bedrock:42/1234"],[6,"Game","ready"]
  ]);
  assert.equal((await runtime.invokeGuest(0x700000302cn,{args:[5n,tag,0n]})).x0,1n);
  assert.equal((await runtime.invokeGuest(0x7000003030n,{args:[6n]})).x0,2n);
  assert.equal((await runtime.invokeGuest(0x7000003034n)).x0,6n);
  assert.equal((await runtime.invokeGuest(0x700000302cn,{args:[5n,tag,0n]})).x0,0n);

  assert.equal((await runtime.invokeGuest(0x700000300cn,{args:[base+600n,3n]})).x0,0xffffffffffffffffn);
  assert.equal(new DataView(mapper.readGuest(base+0x100n,4).buffer).getInt32(0,true),36);
  runtime.close();
});

test("writes clock_gettime and time structures in little-endian AArch64 layout",async()=>{
  const memory=new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const mapper=createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const runtime=createGuestExecutionRuntime({memory,guestMemory:mapper,guestMemoryBase:0x6ffff00000n,
    initialMemoryPages:16,maximumMemoryPages:32,stackBytes:4096,dispatchManifest:manifest,loadBytes:async()=>wasm});
  const base=0x6ffff02000n;
  mapper.mapRegion({guestAddress:base,size:128,permissions:"rw",name:"clock-test"});
  registerBionicSystemImports(runtime,[
    {name:"clock_gettime",address:"0x7000003000"},
    {name:"time",address:"0x7000003004"},
    {name:"nanosleep",address:"0x7000003008"},
    {name:"clock_nanosleep",address:"0x700000300c"}
  ],{monotonicNow:()=>1234.5,realtimeNow:()=>1700000000123});
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[1n,base]})).x0,0n);
  const timespec=mapper.readGuest(base,16), view=new DataView(timespec.buffer);
  assert.equal(view.getBigInt64(0,true),1n);
  assert.equal(view.getBigInt64(8,true),234500000n);
  assert.equal((await runtime.invokeGuest(0x7000003004n,{args:[base+32n]})).x0,1700000000n);
  const timeval=mapper.readGuest(base+32n,8);
  assert.equal(new DataView(timeval.buffer).getBigInt64(0,true),1700000000n);
  const request=new Uint8Array(16), requestView=new DataView(request.buffer);
  requestView.setBigInt64(0,0n,true); requestView.setBigInt64(8,1_000_000n,true);
  mapper.writeGuest(base+64n,request);
  assert.equal((await runtime.invokeGuest(0x7000003008n,{args:[base+64n,0n]})).x0,0n);
  const deadline=new Uint8Array(16), deadlineView=new DataView(deadline.buffer);
  deadlineView.setBigInt64(0,1n,true); deadlineView.setBigInt64(8,235_500_000n,true);
  mapper.writeGuest(base+96n,deadline);
  assert.equal((await runtime.invokeGuest(0x700000300cn,{args:[1n,1n,base+96n,0n]})).x0,0n);
  runtime.close();
});

test("secure random imports fill guest memory and enforce getentropy limits",async()=>{
  const memory=new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const mapper=createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const runtime=createGuestExecutionRuntime({memory,guestMemory:mapper,guestMemoryBase:0x6ffff00000n,
    initialMemoryPages:16,maximumMemoryPages:32,stackBytes:4096,dispatchManifest:manifest,loadBytes:async()=>wasm});
  const base=0x6ffff02000n;
  mapper.mapRegion({guestAddress:base,size:512,permissions:"rw",name:"random-test"});
  registerBionicSystemImports(runtime,[
    {name:"getrandom",address:"0x7000003000"},
    {name:"getentropy",address:"0x7000003004"}
  ],{randomBytes:length=>new Uint8Array(length).fill(0x5a)});
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[base,32n,0n]})).x0,32n);
  assert.deepEqual([...mapper.readGuest(base,32)],Array(32).fill(0x5a));
  assert.equal((await runtime.invokeGuest(0x7000003004n,{args:[base,257n]})).x0,0xffffffffffffffffn);
  runtime.close();
});
