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
  const second=await dispatcher.run(0);
  assert.equal(second.executed,true);
  assert.equal(second.nextPc,startB);
  assert.equal(view.getBigUint64(512,true),22n);
  view.setBigUint64(512,0n,true);
  view.setBigUint64(256,startA,true);
  await dispatcher.run(0);
  assert.equal(view.getBigUint64(512,true),11n);
  assert.equal(fetches,1);
  assert.deepEqual(dispatcher.stats(),{cachedBatches:1,loadingBatches:0,cacheHits:1,loads:1});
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

test("awaits asynchronous host imports before resuming the guest caller", async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const state = 0;
  const view = new DataView(memory.buffer);
  const caller = makeModule(memory, [
    [0x1000, [{ op: "call_import", address: "0x2000" }, { op: "return" }]],
  ]);
  const dispatcher = createWasmFunctionDispatcher({
    memory,
    manifest: { format: "eaglerrock-wasm-dispatch-v1", sharedMemory: true,
      batches: [{ file: "async.wasm", start: "0x1000", end: "0x1004", functions: 1 }] },
    loadBytes: async () => caller,
  });
  view.setBigUint64(256, 0x1000n, true);
  view.setBigUint64(240, 0xfffffffffffffff0n, true);
  let settled = false;
  const result = await dispatcher.run(state, {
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
