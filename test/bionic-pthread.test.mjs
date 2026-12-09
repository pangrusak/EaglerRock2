import test from "node:test";
import assert from "node:assert/strict";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";
import { createGuestExecutionRuntime } from "../src/runtime/guest-execution-runtime.mjs";
import { registerBionicPthreadImports } from "../src/android/bionic-pthread.mjs";

const manifest = { format:"eaglerrock-wasm-dispatch-v1", sharedMemory:true,
  batches:[{file:"empty.wasm",start:"0x7000001000",end:"0x7000001004",functions:1}] };
const wasm = Uint8Array.from([0,97,115,109,1,0,0,0,1,5,1,96,1,127,0,2,17,1,3,101,110,118,6,109,101,109,111,114,121,2,3,16,128,128,4,3,2,1,0,7,12,2,6,109,101,109,111,114,121,2,3,114,117,110,0,0,10,9,1,7,0,32,0,11]);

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
    ["pthread_cond_destroy",0x7000003050n]
  ].map(([name,address])=>({name,address:"0x"+address.toString(16)}));
  const report=registerBionicPthreadImports(runtime,stubs);
  assert.equal(report.registered.length,stubs.length);
  const call=async(name,args=[])=>runtime.invokeGuest(BigInt(stubs.find(s=>s.name===name).address),{args:[base,...args]});
  assert.equal((await call("pthread_mutex_init")).x0,0n);
  assert.equal((await call("pthread_mutex_lock")).x0,0n);
  assert.equal((await call("pthread_mutex_trylock")).x0,16n);
  assert.equal((await call("pthread_mutex_unlock")).x0,0n);
  assert.equal((await call("pthread_mutex_trylock")).x0,0n);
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
  runtime.close();
});

test("rejects malformed mutex pointers and does not unlock another thread's mutex", async () => {
  const memory = new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const guestMemory = createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const runtime = createGuestExecutionRuntime({memory,guestMemory,guestMemoryBase:0x6ffff00000n,
    initialMemoryPages:16,maximumMemoryPages:32,stackBytes:4096,dispatchManifest:manifest,loadBytes:async()=>wasm});
  const base=0x6ffff00000n+0x2000n;
  guestMemory.mapRegion({guestAddress:base,size:64,permissions:"rw",name:"pthread-test"});
  const stubs=[{name:"pthread_mutex_lock",address:"0x7000003000"},{name:"pthread_mutex_unlock",address:"0x7000003004"}];
  registerBionicPthreadImports(runtime,stubs);
  assert.equal((await runtime.invokeGuest(0x7000003000n,{args:[base]})).x0,0n);
  const word=new Int32Array(memory.buffer,guestMemory.guestToOffset(base),1);
  Atomics.store(word,0,2);
  assert.equal((await runtime.invokeGuest(0x7000003004n,{args:[base]})).x0,1n);
  runtime.close();
});
