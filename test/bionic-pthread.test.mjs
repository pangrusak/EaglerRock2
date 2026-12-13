import test from "node:test";
import assert from "node:assert/strict";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";
import { createGuestExecutionRuntime } from "../src/runtime/guest-execution-runtime.mjs";
import { registerBionicPthreadImports } from "../src/android/bionic-pthread.mjs";

const manifest = { format:"eaglerrock-wasm-dispatch-v1", sharedMemory:true,
  batches:[{file:"empty.wasm",start:"0x7000001000",end:"0x7000001004",functions:1}] };
function uleb(value) {
  const out = [];
  do { let byte = value & 0x7f; value >>>= 7; if (value) byte |= 0x80; out.push(byte); } while (value);
  return out;
}
function wasmName(value) {
  const bytes = [...new TextEncoder().encode(value)];
  return [...uleb(bytes.length), ...bytes];
}
function section(id, payload) { return [id, ...uleb(payload.length), ...payload]; }
function emptyRunModule() {
  const bytes = [0,97,115,109,1,0,0,0];
  bytes.push(...section(1,[1,0x60,1,0x7f,0]));
  bytes.push(...section(2,[1,...wasmName("env"),...wasmName("memory"),2,3,16,0x80,0x80,4]));
  bytes.push(...section(3,[1,0]));
  bytes.push(...section(7,[2,...wasmName("memory"),2,0,...wasmName("run"),0,0]));
  const body = [0,0x20,0,0x41,0x98,0x02,0x6a,0x42,0x02,0x37,0x03,0x00,0x0b];
  bytes.push(...section(10,[1,body.length,...body]));
  return Uint8Array.from(bytes);
}
const wasm = emptyRunModule();

test("registers and executes pthread mutex and rwlock imports using guest shared-memory atomics", async () => {
  const memory = new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const guestMemory = createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const runtime = createGuestExecutionRuntime({memory,guestMemory,guestMemoryBase:0x6ffff00000n,
    initialMemoryPages:16,maximumMemoryPages:32,stackBytes:4096,dispatchManifest:manifest,
    loadBytes:async()=>wasm});
  const base=0x6ffff00000n+0x2000n;
  guestMemory.mapRegion({guestAddress:base,size:128,permissions:"rw",name:"pthread-test"});
  const stubs=[
    ["pthread_mutex_init",0x7000003000n],["pthread_mutex_lock",0x7000003004n],
    ["pthread_mutex_trylock",0x7000003008n],["pthread_mutex_unlock",0x700000300cn],
    ["pthread_rwlock_init",0x7000003010n],["pthread_rwlock_rdlock",0x7000003014n],
    ["pthread_rwlock_wrlock",0x7000003018n],["pthread_rwlock_unlock",0x700000301cn],
    ["pthread_rwlock_trywrlock",0x7000003020n],
    ["pthread_mutexattr_init",0x7000003024n],["pthread_mutexattr_settype",0x7000003028n],
    ["pthread_mutexattr_destroy",0x700000302cn],
    ["pthread_key_create",0x7000003030n],["pthread_setspecific",0x7000003034n],
    ["pthread_getspecific",0x7000003038n],["pthread_key_delete",0x700000303cn],
    ["pthread_cond_init",0x7000003040n],["pthread_cond_wait",0x7000003044n],
    ["pthread_cond_signal",0x7000003048n],["pthread_cond_timedwait",0x700000304cn],
    ["pthread_cond_destroy",0x7000003050n],
    ["pthread_once",0x7000003054n],["pthread_setname_np",0x7000003058n],
    ["pthread_getname_np",0x700000305cn],["pthread_gettid_np",0x7000003060n],
    ["pthread_attr_init",0x7000003064n],["pthread_attr_destroy",0x7000003068n],
    ["pthread_attr_setdetachstate",0x700000306cn],["pthread_attr_getdetachstate",0x7000003070n],
    ["pthread_attr_setstacksize",0x7000003074n],["pthread_attr_getstacksize",0x7000003078n],
    ["pthread_attr_setguardsize",0x700000307cn],["pthread_attr_getguardsize",0x7000003080n]
  ].map(([name,address])=>({name,address:"0x"+address.toString(16)}));
  const report=registerBionicPthreadImports(runtime,stubs);
  assert.equal(report.registered.length,stubs.length);
  const call=async(name,args=[])=>runtime.invokeGuest(BigInt(stubs.find(s=>s.name===name).address),{args:[base,...args]});
  assert.equal((await call("pthread_mutex_init")).x0,0n);
  assert.equal((await call("pthread_mutex_lock")).x0,0n);
  assert.equal((await call("pthread_mutex_trylock")).x0,0n);
  assert.equal((await call("pthread_mutex_unlock")).x0,0n);
  assert.equal((await call("pthread_mutex_trylock")).x0,0n);
  assert.equal((await call("pthread_mutex_unlock")).x0,0n);
  assert.equal((await call("pthread_mutex_unlock")).x0,0n);
  assert.equal((await call("pthread_rwlock_init",[0n])).x0,0n);
  assert.equal((await call("pthread_rwlock_rdlock",[0n])).x0,0n);
  assert.equal((await call("pthread_rwlock_trywrlock",[0n])).x0,16n);
  assert.equal((await call("pthread_rwlock_unlock",[0n])).x0,0n);
  const attributeAddress=base+32n;
  assert.equal((await runtime.invokeGuest(0x7000003024n,{args:[attributeAddress]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003028n,{args:[attributeAddress,1n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[base+16n,attributeAddress]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003004n,{args:[base+16n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003004n,{args:[base+16n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x700000300cn,{args:[base+16n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x700000300cn,{args:[base+16n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x700000302cn,{args:[attributeAddress]})).x0,0n);
  const onceAddress=base+80n;
  assert.equal((await runtime.invokeGuest(0x7000003054n,{args:[onceAddress,0x7000001000n]})).x0,0n);
  assert.equal(new DataView(guestMemory.readGuest(onceAddress,4).buffer).getInt32(0,true),2);
  assert.equal((await runtime.invokeGuest(0x7000003054n,{args:[onceAddress,0x7000001000n]})).x0,0n);
  guestMemory.writeGuest(base+96n,new TextEncoder().encode("render-main\0"));
  assert.equal((await runtime.invokeGuest(0x7000003058n,{args:[1n,base+96n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003060n,{args:[]})).x0,1n);
  assert.equal((await runtime.invokeGuest(0x700000305cn,{args:[1n,base+112n,16n]})).x0,0n);
  assert.equal(new TextDecoder().decode(guestMemory.readGuest(base+112n,12)),"render-main\0");
  runtime.close();
});

test("rejects malformed mutex pointers and does not unlock another thread's mutex", async () => {
  const memory = new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const guestMemory = createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const runtime = createGuestExecutionRuntime({memory,guestMemory,guestMemoryBase:0x6ffff00000n,
    initialMemoryPages:16,maximumMemoryPages:32,stackBytes:4096,dispatchManifest:manifest,loadBytes:async()=>wasm});
  const base=0x6ffff00000n+0x2000n;
  guestMemory.mapRegion({guestAddress:base,size:64,permissions:"rw",name:"pthread-test"});
  const stubs=[{name:"pthread_mutex_lock",address:"0x7000003000"},{name:"pthread_mutex_unlock",address:"0x7000003004"},{name:"pthread_mutex_trylock",address:"0x7000003008"}];
  registerBionicPthreadImports(runtime,stubs);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[base]})).x0,0n);
  const word=new Int32Array(memory.buffer,guestMemory.guestToOffset(base),1);
  Atomics.store(word,0,2);
  assert.equal((await runtime.invokeGuest(0x7000003008n,{args:[base]})).x0,16n);
  assert.equal((await runtime.invokeGuest(0x7000003004n,{args:[base]})).x0,1n);
  runtime.close();
});

test("mutex leaked by a finished sync thread can be re-locked by the same single-agent thread", async () => {
  const memory = new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const guestMemory = createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const runtime = createGuestExecutionRuntime({memory,guestMemory,guestMemoryBase:0x6ffff00000n,
    initialMemoryPages:16,maximumMemoryPages:32,stackBytes:4096,dispatchManifest:manifest,loadBytes:async()=>wasm});
  const base=0x6ffff00000n+0x2000n;
  guestMemory.mapRegion({guestAddress:base,size:128,permissions:"rw",name:"pthread-test"});
  const stubs=[
    ["pthread_mutex_init",0x7000003000n],["pthread_mutex_lock",0x7000003004n],
    ["pthread_mutex_trylock",0x7000003008n],["pthread_mutex_unlock",0x700000300cn],
    ["pthread_mutexattr_init",0x7000003010n],["pthread_mutexattr_settype",0x7000003014n],
    ["pthread_mutexattr_destroy",0x7000003018n]
  ].map(([name,address])=>({name,address:"0x"+address.toString(16)}));
  registerBionicPthreadImports(runtime,stubs);
  const call=async(name,args=[])=>runtime.invokeGuest(BigInt(stubs.find(s=>s.name===name).address),{args:[base,...args]});
  assert.equal((await call("pthread_mutex_init",[0n])).x0,0n);
  assert.equal((await call("pthread_mutex_lock")).x0,0n);
  assert.equal((await call("pthread_mutex_lock")).x0,0n);
  assert.equal((await call("pthread_mutex_unlock")).x0,0n);
  assert.equal((await call("pthread_mutex_unlock")).x0,0n);
  assert.equal((await call("pthread_mutex_trylock")).x0,0n);
  assert.equal((await call("pthread_mutex_unlock")).x0,0n);
  const attributeAddress=base+32n;
  assert.equal((await runtime.invokeGuest(0x7000003010n,{args:[attributeAddress]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003014n,{args:[attributeAddress,2n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[base+16n,attributeAddress]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003004n,{args:[base+16n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003004n,{args:[base+16n]})).x0,35n);
  assert.equal((await runtime.invokeGuest(0x700000300cn,{args:[base+16n]})).x0,0n);
  assert.equal((await runtime.invokeGuest(0x7000003018n,{args:[attributeAddress]})).x0,0n);
  runtime.close();
});
