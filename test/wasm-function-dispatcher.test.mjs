import test from "node:test";
import assert from "node:assert/strict";
import { combineWasmFunctionModules } from "../src/wasm/function-module-bundler.mjs";
import { createWasmFunctionDispatcher } from "../src/runtime/wasm-function-dispatcher.mjs";

function uleb(value) { const out=[]; do { let b=value%128; value=Math.floor(value/128); if(value)b|=128; out.push(b); } while(value); return out; }
function sleb(input) { let v=BigInt(input),out=[]; for(;;){let b=Number(v&0x7fn);v>>=7n;const done=(v===0n&&(b&64)===0)||(v===-1n&&(b&64)!==0);if(!done)b|=128;out.push(b);if(done)return out;} }
function name(value) { const b=[...new TextEncoder().encode(value)]; return [...uleb(b.length),...b]; }
function section(id,payload) { return [id,...uleb(payload.length),...payload]; }
function functionModule(value, entry) {
  const out=[0,97,115,109,1,0,0,0];
  out.push(...section(1,[1,0x60,1,0x7f,0]));
  out.push(...section(2,[1,...name("env"),...name("memory"),2,3,16,0x80,0x80,4]));
  out.push(...section(3,[1,0]));
  out.push(...section(7,[2,...name("memory"),2,0,...name("run"),0,0]));
  const body=[0,0x20,0,0x41,...sleb(256),0x6a,0x29,3,0,0x50,0x04,0x40,
    0x20,0,0x41,...sleb(256),0x6a,0x42,...sleb(entry),0x37,3,0,0x0b,
    0x20,0,0x41,...sleb(512),0x6a,0x42,...sleb(value),0x37,3,0,0x0b];
  out.push(...section(10,[1,...uleb(body.length),...body]));
  return Uint8Array.from(out);
}

test("lazily loads and dispatches shared-memory WASM batches by guest PC", async () => {
  const startA=0x7000001000n,startB=0x7000002000n;
  const combined=combineWasmFunctionModules([
    {bytes:functionModule(11,startA),start:startA,end:startA+4n},
    {bytes:functionModule(22,startB),start:startB,end:startB+4n}
  ]);
  const memory=new WebAssembly.Memory({initial:16,maximum:65536,shared:true});
  let fetches=0;
  const dispatcher=createWasmFunctionDispatcher({
    memory,
    manifest:{format:"eaglerrock-wasm-dispatch-v1",sharedMemory:true,batches:[
      {file:"batch-0.wasm",start:"0x7000001000",end:"0x7000002004",functions:2}
    ]},
    loadBytes:async file=>{assert.equal(file,"batch-0.wasm");fetches++;return combined;}
  });
  const view=new DataView(memory.buffer);
  view.setBigUint64(256,startB,true);
  view.setBigUint64(240,startB,true);
  const second=await dispatcher.run(0);
  assert.equal(second.executed,true);
  assert.equal(second.nextPc,startB);
  assert.equal(view.getBigUint64(512,true),22n);
  view.setBigUint64(512,0n,true);
  view.setBigUint64(256,startA,true);
  await dispatcher.run(0);
  assert.equal(view.getBigUint64(512,true),11n);
  assert.equal(fetches,1);
  assert.deepEqual(dispatcher.stats(),{cachedBatches:1,loadingBatches:0,cacheHits:1,loads:1,functionOverrides:0,trapRecoveries:0,stalledSyntheticTotal:1});
  view.setBigUint64(256,0x7000003000n,true);
  assert.equal((await dispatcher.run(0)).executed,false);
});

test("rejects unsafe batch paths, overlapping ranges, and non-shared memory", () => {
  const manifest={format:"eaglerrock-wasm-dispatch-v1",sharedMemory:true,batches:[
    {file:"../escape.wasm",start:"0x1000",end:"0x1004",functions:1}
  ]};
  const memory=new WebAssembly.Memory({initial:1,maximum:4,shared:true});
  assert.throws(()=>createWasmFunctionDispatcher({memory,manifest,loadBytes:async()=>new Uint8Array()}),/Invalid WASM dispatch batch path/);
  assert.throws(()=>createWasmFunctionDispatcher({memory,manifest:{...manifest,batches:[
    {file:"a.wasm",start:"0x1000",end:"0x1010",functions:1},
    {file:"b.wasm",start:"0x1008",end:"0x1018",functions:1}
  ]},loadBytes:async()=>new Uint8Array()}),/ordered, non-overlapping/);
  const normal=new WebAssembly.Memory({initial:1,maximum:4});
  assert.throws(()=>createWasmFunctionDispatcher({memory:normal,manifest:{format:"eaglerrock-wasm-dispatch-v1",sharedMemory:true,batches:[
    {file:"a.wasm",start:"0x1000",end:"0x1004",functions:1}
  ]},loadBytes:async()=>new Uint8Array()}),/shared WebAssembly.Memory/);
});

test("awaits asynchronous host imports before returning to the caller", async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const view = new DataView(memory.buffer);
  const dispatcher = createWasmFunctionDispatcher({
    memory,
    manifest: { format: "eaglerrock-wasm-dispatch-v1", sharedMemory: true,
      batches: [{ file: "unused.wasm", start: "0x1000", end: "0x1004", functions: 1 }] },
    loadBytes: async () => { throw new Error("No WASM batch should be needed for an import entry"); }
  });
  view.setBigUint64(256, 0x2000n, true);
  view.setBigUint64(240, 0xfffffffffffffff0n, true);
  let settled = false;
  const result = await dispatcher.run(0, {
    imports: new Map([[0x2000n, async guest => {
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
      settled = true;
      guest.setX(0, 42n);
    }]])
  });
  assert.equal(settled, true);
  assert.equal(result.returned, true);
  assert.equal(view.getBigUint64(0, true), 42n);
});

test("omits per-dispatch step events when stepEvents is false", async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const view = new DataView(memory.buffer);
  const dispatcher = createWasmFunctionDispatcher({
    memory,
    manifest: { format: "eaglerrock-wasm-dispatch-v1", sharedMemory: true,
      batches: [{ file: "unused.wasm", start: "0x1000", end: "0x1004", functions: 1 }] },
    loadBytes: async () => { throw new Error("No WASM batch should be needed for an import entry"); }
  });
  view.setBigUint64(256, 0x2000n, true);
  view.setBigUint64(240, 0xfffffffffffffff0n, true);
  const events = [];
  const onDispatch = event => events.push(event.type);
  const imports = new Map([[0x2000n, async guest => { guest.setX(0, 7n); }]]);
  await dispatcher.run(0, { onDispatch, imports, stepEvents: false });
  assert.ok(events.includes("import-call"));
  assert.ok(!events.includes("step"));
  events.length = 0;
  view.setBigUint64(256, 0x2000n, true);
  view.setBigUint64(240, 0xfffffffffffffff0n, true);
  await dispatcher.run(0, { onDispatch, imports });
  assert.ok(events.includes("step"), "step events stay the default");
});

test("executes untranslated veneer load/store stubs at stalled PCs", async () => {
  const startA=0x7000001000n,startB=0x7000002000n;
  const combined=combineWasmFunctionModules([
    {bytes:functionModule(11,startA),start:startA,end:startA+4n},
    {bytes:functionModule(22,startB),start:startB,end:startB+4n}
  ]);
  const memory=new WebAssembly.Memory({initial:16,maximum:65536,shared:true});
  const dispatcher=createWasmFunctionDispatcher({
    memory,
    manifest:{format:"eaglerrock-wasm-dispatch-v1",sharedMemory:true,batches:[
      {file:"batch-0.wasm",start:"0x7000001000",end:"0x7000006004",functions:2}
    ]},
    loadBytes:async()=>combined
  });
  const view=new DataView(memory.buffer);
  const guestToOffset=addr=>Number(BigInt(addr)-0x7000000000n);
  const bInsn=(from,to)=>(0x14000000|(Number((to-from)/4n)&0x3ffffff))>>>0;
  const put32=(guestAddr,value)=>view.setUint32(Number(guestAddr-0x7000000000n),value>>>0,true);
  const veneerQ=0x7000005000n;
  put32(veneerQ,0x3dc3e520);
  put32(veneerQ+4n,bInsn(veneerQ+4n,startB));
  view.setBigUint64(9*8,0x7000006000n,true);
  const pattern=Uint8Array.from({length:16},(_,i)=>i+1);
  new Uint8Array(memory.buffer).set(pattern,0x6000+0xf90);
  view.setBigUint64(240,startB,true);
  view.setBigUint64(256,veneerQ,true);
  const r1=await dispatcher.run(0,{guestToOffset});
  assert.equal(r1.executed,true);
  assert.equal(r1.nextPc,startB);
  assert.deepEqual([...new Uint8Array(memory.buffer).slice(288,304)],[...pattern]);
  const veneerX=0x7000005010n;
  put32(veneerX,0xf9402120);
  put32(veneerX+4n,bInsn(veneerX+4n,startA));
  view.setBigUint64(0x6000+0x40,0x1122334455667788n,true);
  view.setBigUint64(240,startA,true);
  view.setBigUint64(256,veneerX,true);
  const r2=await dispatcher.run(0,{guestToOffset});
  assert.equal(r2.nextPc,startA);
  assert.equal(view.getBigUint64(0,true),0x1122334455667788n);
  const gapNop=0x7000005020n;
  put32(gapNop,0xd503201f);
  view.setBigUint64(240,startA,true);
  view.setBigUint64(256,gapNop,true);
  view.setBigUint64(0,99n,true);
  const r3=await dispatcher.run(0,{guestToOffset});
  assert.equal(r3.returned,true);
  assert.equal(view.getBigUint64(0,true),0n);
});

test("carries the shadow call stack across a thread yield and accepts it on resume", async () => {
  const startA=0x7000001000n;
  const combined=combineWasmFunctionModules([
    {bytes:functionModule(11,startA),start:startA,end:startA+4n}
  ]);
  const memory=new WebAssembly.Memory({initial:16,maximum:65536,shared:true});
  const dispatcher=createWasmFunctionDispatcher({
    memory,
    manifest:{format:"eaglerrock-wasm-dispatch-v1",sharedMemory:true,batches:[
      {file:"batch-0.wasm",start:"0x7000001000",end:"0x7000001004",functions:1}
    ]},
    loadBytes:async()=>combined
  });
  const view=new DataView(memory.buffer);
  view.setBigUint64(256,startA,true);
  view.setBigUint64(240,startA,true);

  // A yield on the very first step must hand the live stack back to the caller,
  // otherwise the resumed thread restarts at depth 0 and its first `ret` exits.
  const seeded=[{returnSite:0x7000009000n,lr:0x7000009000n}];
  const yielded=await dispatcher.run(0,{shouldYield:()=>true,initialCallStack:seeded.slice()});
  assert.equal(yielded.reason,"thread-yield");
  assert.equal(yielded.returned,false);
  assert.ok(Array.isArray(yielded.callStack),"thread-yield must return the shadow call stack");
  assert.equal(yielded.callStack.length,1);
  assert.equal(yielded.callDepth,1);

  // The resumed run must start at the carried depth, not at 0.
  const resumed=await dispatcher.run(0,{shouldYield:()=>true,initialCallStack:yielded.callStack});
  assert.equal(resumed.callDepth,1);
  assert.equal(resumed.callStack.length,1);
});
