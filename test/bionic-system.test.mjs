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
  stubs.push({name:"__android_log_vprint",address:"0x7000003038"});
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
  const putString=(address,value)=>mapper.writeGuest(address,new TextEncoder().encode(value+"\0"));
  const tag=base+600n, message=base+640n, format=base+680n, word=base+720n;
  putString(tag,"Game"); putString(message,"ready"); putString(word,"Bedrock");
  assert.equal((await runtime.invokeGuest(0x7000003020n,{args:[4n,tag,message]})).x0,1n);
  putString(format,"%s:%d/%llx");
  assert.equal((await runtime.invokeGuest(0x7000003024n,{args:[5n,tag,format,word,42n,0x1234n]})).x0,15n);
  assert.equal((await runtime.invokeGuest(0x7000003028n,{args:[1n,6n,tag,message]})).x0,1n);
  assert.deepEqual(logs.map(entry=>[entry.priority,entry.tag,entry.message]),[
    [4,"Game","ready"],[5,"Game","Bedrock:42/1234"],[6,"Game","ready"]
  ]);
  const va = new DataView(new ArrayBuffer(56));
  va.setBigUint64(0, base + 800n + 48n, true);
  va.setBigUint64(8, base + 800n + 48n, true);
  va.setInt32(24, -16, true);
  va.setBigUint64(32, word, true);
  va.setBigUint64(40, 42n, true);
  va.setBigUint64(48, 0x1234n, true);
  mapper.writeGuest(base + 800n, new Uint8Array(va.buffer));
  await runtime.invokeGuest(0x7000003038n,{args:[5n,tag,format,base+800n]});
  assert.equal(logs.at(-1).message,"Bedrock:42/1234");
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

test("syscall dispatches SYS_getrandom and SYS_gettid; arc4random_buf fills the buffer",async()=>{
  const memory=new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const mapper=createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const runtime=createGuestExecutionRuntime({memory,guestMemory:mapper,guestMemoryBase:0x6ffff00000n,
    initialMemoryPages:16,maximumMemoryPages:32,stackBytes:4096,dispatchManifest:manifest,loadBytes:async()=>wasm});
  const base=0x6ffff02000n;
  mapper.mapRegion({guestAddress:base,size:512,permissions:"rw",name:"syscall-test"});
  const report=registerBionicSystemImports(runtime,[
    {name:"syscall",address:"0x7000003000"},
    {name:"arc4random_buf",address:"0x7000003004"}
  ],{randomBytes:length=>new Uint8Array(length).fill(0x5a)});
  assert.equal(report.registered.length,2);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[278n,base,16n,0n]})).x0,16n);
  assert.deepEqual([...mapper.readGuest(base,16)],Array(16).fill(0x5a));
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[278n,base,0n,0n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[178n]})).x0,1n);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[140n,base+64n]})).x0,1n);
  assert.equal(new DataView(mapper.readGuest(base+64n,4).buffer).getUint32(0,true),1);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[9999n]})).x0,0xffffffffffffffffn);
  // rt_sigaction with a bad sigsetsize fails; with 8 it succeeds and clears oact.
  mapper.writeGuest(base+96n,new Uint8Array(32).fill(0x7f));
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[134n,11n,base,base+96n,0n]})).x0,0xffffffffffffffffn);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[134n,11n,base,base+96n,8n]})).x0,0n);
  assert.deepEqual([...mapper.readGuest(base+96n,32)],Array(32).fill(0));
  // rt_sigprocmask saves the (empty) current mask into oset.
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[135n,0n,0n,base+160n,8n]})).x0,0n);
  assert.deepEqual([...mapper.readGuest(base+160n,8)],Array(8).fill(0));
  // sigaltstack reports SS_DISABLE in oss.
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[132n,0n,base+192n]})).x0,0n);
  assert.equal(new DataView(mapper.readGuest(base+192n+8n,4).buffer).getUint32(0,true),2);
  // tgkill and prctl are accepted no-ops.
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[131n,1n,1n,11n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[167n,4n,1n]})).x0,0n);
  // anonymous mmap allocates mapped guest memory; munmap/mprotect are accepted.
  const mapped=(await runtime.invokeGuest(0x7000003000n,{args:[222n,0n,8192n,3n,0x22n,0xffffffffffffffffn,0n]})).x0;
  assert.notEqual(mapped,0n);
  assert.equal(mapped & 0xfffn,0n);
  mapper.writeGuest(mapped,new Uint8Array([1,2,3]));
  assert.deepEqual([...mapper.readGuest(mapped,3)],[1,2,3]);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[215n,mapped,8192n]})).x0,0n);
  await runtime.invokeGuest(0x7000003004n,{args:[base+128n,8n]});
  assert.deepEqual([...mapper.readGuest(base+128n,8)],Array(8).fill(0x5a));
  runtime.close();
});
