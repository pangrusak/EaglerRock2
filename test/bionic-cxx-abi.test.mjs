import test from "node:test";
import assert from "node:assert/strict";
import { registerBionicCxxAbiImports } from "../src/android/bionic-cxx-abi.mjs";

function fixture() {
  const handlers = new Map();
  const runtime = { registerImport(address, handler, name) { handlers.set(name, handler); } };
  const names = [
    "__cxa_atexit","__cxa_finalize","__cxa_guard_acquire","__cxa_guard_release",
    "__cxa_guard_abort","__cxa_thread_atexit","__cxa_thread_atexit_impl",
    "__cxa_pure_virtual","__cxa_deleted_virtual"
  ];
  const stubs = names.map((name,index)=>({name,address:"0x"+(0x7000003000n+BigInt(index*4)).toString(16)}));
  const report = registerBionicCxxAbiImports(runtime,stubs);
  const memory = new WebAssembly.Memory({initial:1,maximum:1,shared:true});
  const calls=[];
  const guest={
    memory,
    activeThreadContext:{threadId:1},
    registers:[],
    getX(index){return this.registers[index]??0n;},
    setX(index,value){this.registers[0]=BigInt(value);},
    guestOffset(address){return Number(address);},
    async callGuestFunction(address,args){calls.push({address,args});return {x0:0n};}
  };
  const invoke=async(name,args=[])=>{
    guest.registers=args.map(BigInt);
    await handlers.get(name)(guest);
    return guest.registers[0]??0n;
  };
  return {handlers,stubs,report,memory,calls,guest,invoke};
}

test("registers C++ destructor callbacks and finalizes them once in reverse DSO order",async()=>{
  const f=fixture();
  assert.equal(f.report.registered.length,9);
  assert.equal(await f.invoke("__cxa_atexit",[0x1000n,11n,0xaaa0n]),0n);
  assert.equal(await f.invoke("__cxa_atexit",[0x2000n,22n,0xaaa0n]),0n);
  assert.equal(await f.invoke("__cxa_atexit",[0x3000n,33n,0xbbb0n]),0n);
  await f.invoke("__cxa_finalize",[0xaaa0n]);
  assert.deepEqual(f.calls.map(call=>[call.address,call.args]),[
    [0x2000n,[22n]],[0x1000n,[11n]]
  ]);
  await f.invoke("__cxa_finalize",[0xaaa0n]);
  assert.equal(f.calls.length,2);
  await f.invoke("__cxa_finalize",[0n]);
  assert.deepEqual(f.calls.at(-1),{address:0x3000n,args:[33n]});
  assert.equal(f.report.stats().registeredDestructors,0);
});

test("C++ guard acquire, abort and release preserve the ABI initialized bit",async()=>{
  const f=fixture(), guard=64n;
  assert.equal(await f.invoke("__cxa_guard_acquire",[guard]),1n);
  await assert.rejects(f.invoke("__cxa_guard_acquire",[guard]),/Recursive C\+\+ static initialization/);
  await f.invoke("__cxa_guard_abort",[guard]);
  assert.equal(await f.invoke("__cxa_guard_acquire",[guard]),1n);
  await f.invoke("__cxa_guard_release",[guard]);
  assert.equal(await f.invoke("__cxa_guard_acquire",[guard]),0n);
  assert.equal(new DataView(f.memory.buffer).getInt32(64,true)&1,1);
});

test("C++ thread-local destructors run in reverse registration order",async()=>{
  const f=fixture();
  await f.invoke("__cxa_thread_atexit",[0x4000n,1n,0n]);
  await f.invoke("__cxa_thread_atexit_impl",[0x5000n,2n,0n]);
  assert.equal(f.report.stats().registeredThreadDestructors,2);
  assert.equal(await f.report.cleanupThread(f.guest),2);
  assert.deepEqual(f.calls.map(call=>[call.address,call.args]),[
    [0x5000n,[2n]],[0x4000n,[1n]]
  ]);
  assert.equal(f.report.stats().registeredThreadDestructors,0);
});

test("C++ pure and deleted virtual calls stop execution explicitly",()=>{
  const f=fixture();
  assert.throws(()=>f.handlers.get("__cxa_pure_virtual")(f.guest),/pure virtual/);
  assert.throws(()=>f.handlers.get("__cxa_deleted_virtual")(f.guest),/deleted virtual/);
});

test("process shutdown finalizes C++ callbacks that were not handled by a DSO fini routine",async()=>{
  const f=fixture();
  await f.invoke("__cxa_atexit",[0x6000n,44n,0xaaa0n]);
  const count=await f.report.finalizeAll(async(address,args)=>{
    f.calls.push({address,args});
  });
  assert.equal(count,1);
  assert.deepEqual(f.calls,[{address:0x6000n,args:[44n]}]);
  assert.equal(await f.report.finalizeAll(async()=>{throw new Error("already finalized");}),0);
});
