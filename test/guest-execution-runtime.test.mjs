import test from "node:test";
import assert from "node:assert/strict";
import { createGuestExecutionRuntime } from "../src/runtime/guest-execution-runtime.mjs";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";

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

function sleb(input) {
  let value = BigInt(input), out = [];
  for (;;) {
    let byte = Number(value & 0x7fn);
    value >>= 7n;
    const done = (value === 0n && (byte & 0x40) === 0)
      || (value === -1n && (byte & 0x40) !== 0);
    if (!done) byte |= 0x80;
    out.push(byte);
    if (done) return out;
  }
}
function callImportModule(start, returnPc, importAddress) {
  const bytes = [0,97,115,109,1,0,0,0];
  bytes.push(...section(1,[1,0x60,1,0x7f,0]));
  bytes.push(...section(2,[1,...wasmName("env"),...wasmName("memory"),2,3,16,0x80,0x80,4]));
  bytes.push(...section(3,[1,0]));
  bytes.push(...section(7,[2,...wasmName("memory"),2,0,...wasmName("run"),0,0]));
  const set64 = (offset, value) => [
    0x20,0,0x41,...sleb(offset),0x6a,0x42,...sleb(value),0x37,0x03,0x00
  ];
  const body = [
    0,
    0x20,0,0x41,...sleb(256),0x6a,0x29,0x03,0x00,
    0x42,...sleb(start),0x51,
    0x04,0x40,
    ...set64(240, returnPc),
    ...set64(256, importAddress),
    ...set64(280, 1n),
    0x05,
    ...set64(280, 2n),
    0x0b,
    0x0b
  ];
  bytes.push(...section(10,[1,body.length,...body]));
  return Uint8Array.from(bytes);
}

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

function redirectPcModule(nextPc) {
  const bytes = [0,97,115,109,1,0,0,0];
  bytes.push(...section(1,[1,0x60,1,0x7f,0]));
  bytes.push(...section(2,[1,...wasmName("env"),...wasmName("memory"),2,3,16,0x80,0x80,4]));
  bytes.push(...section(3,[1,0]));
  bytes.push(...section(7,[2,...wasmName("memory"),2,0,...wasmName("run"),0,0]));
  const body = [0,0x20,0,0x41,...sleb(256),0x6a,0x42,...sleb(nextPc),0x37,0x03,0x00,0x0b];
  bytes.push(...section(10,[1,body.length,...body]));
  return Uint8Array.from(bytes);
}

const manifest = {
  format: "eaglerrock-wasm-dispatch-v1",
  sharedMemory: true,
  batches: [{ file: "batch-000000.wasm", start: "0x7000001000", end: "0x7000001004", functions: 1 }]
};

test("creates shared guest memory and rejects an entrypoint without translated code", async () => {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 2,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: manifest,
    loadBytes: async () => emptyRunModule()
  });
  assert.ok(runtime.memory.buffer instanceof SharedArrayBuffer);
  assert.equal(runtime.stateGuestAddress, 0x7000000000n);
  assert.equal(runtime.stack, null);
  await assert.rejects(runtime.invokeGuest(0x7000002000n), /reason=unmapped-pc/);
  assert.equal(runtime.stats().invocations, 0);
  assert.equal(runtime.stack.size, 4096);
  assert.equal(runtime.close(), true);
  assert.throws(() => runtime.readRegister(0), /outside shared|closed/);
});

test("dispatches one translated guest function with its AArch64 argument state", async () => {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 16,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: manifest,
    loadBytes: async () => emptyRunModule()
  });
  const result = await runtime.invokeGuest(0x7000001000n, { args: [123n, 456n] });
  assert.equal(result.x0, 123n);
  assert.equal(result.x1, 456n);
  assert.equal(result.entrypoint, 0x7000001000n);
  assert.equal(result.batch, 0);
  assert.equal(runtime.stats().invocations, 1);
  runtime.close();
});

test("retries a failed initializer through an explicit no-op override", async () => {
  const start = 0x7000001000n;
  const runtime = createGuestExecutionRuntime({
    memory: new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true }),
    initialMemoryPages: 16,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: {
      ...manifest,
      batches: [{ file: "redirect-pc.wasm", start: "0x7000001000", end: "0x7000001004", functions: 1 }]
    },
    loadBytes: async () => redirectPcModule(0x7000002000n),
    librarySet: {
      initializationOrder: [{ name: "lib-test.so", external: false, init: null, initArray: [start] }]
    }
  });
  const result = await runtime.initialize({ maxDispatchesPerInit: 64,
    yieldOnInitBudget: false, stubFailedInitializers: true, tolerateErrors: true });
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].stubbed, true);
  assert.match(result.errors[0].message, /reason=unmapped-pc/);
  assert.equal(runtime.stats().initialized, true);
  runtime.close();
});

test("validates AArch64 argument count and register bounds", () => {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 2,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: manifest,
    loadBytes: async () => emptyRunModule()
  });
  assert.throws(() => runtime.writeRegister(31, 1n), /index must be 0 through 30/);
  assert.throws(() => runtime.writeRegister(0, -1n), /outside uint64/);
  return assert.rejects(runtime.invokeGuest(0x7000001000n, { args: Array(9).fill(0n) }), /at most eight/);
});

test("dispatches a registered synchronous host import through the guest ABI", async () => {
  const address = 0x7000003000n;
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 2,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    importStubs: [{ name: "test_import", address: "0x7000003000" }],
    dispatchManifest: manifest,
    loadBytes: async () => emptyRunModule()
  });
  runtime.registerImport(address, guest => {
    guest.setX(0, guest.getX(0) + 1n);
  }, "test_import");
  const result = await runtime.invokeGuest(address, { args: [40n] });
  assert.equal(result.x0, 41n);
  assert.equal(runtime.stats().registeredImports, 1);
  assert.ok(runtime.stack.end <= address || runtime.stack.start >= address + 4n);
  runtime.close();
});

test("returns from a host import into the caller and resumes translated code", async () => {
  const start = 0x7000001000n;
  const returnPc = 0x7000001004n;
  const importAddress = 0x7000003000n;
  const callManifest = {
    format: "eaglerrock-wasm-dispatch-v1",
    sharedMemory: true,
    batches: [{ file: "call-import.wasm", start: "0x7000001000", end: "0x7000001008", functions: 2 }]
  };
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 16,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    importStubs: [{ name: "increment", address: "0x7000003000" }],
    dispatchManifest: callManifest,
    loadBytes: async () => callImportModule(start, returnPc, importAddress)
  });
  runtime.registerImport(importAddress, guest => {
    guest.setX(0, guest.getX(0) + 1n);
  }, "increment");
  const result = await runtime.invokeGuest(start, { args: [40n] });
  assert.equal(result.x0, 41n);
  assert.equal(result.dispatches, 3);
  runtime.close();
});

test("supports bounded nested guest callbacks and restores the caller register state",async()=>{
  const runtime=createGuestExecutionRuntime({
    initialMemoryPages:2,
    maximumMemoryPages:16,
    stackBytes:4096,
    guestMemoryBase:0x7000000000n,
    dispatchManifest:manifest,
    loadBytes:async()=>emptyRunModule()
  });
  const base=0x7000003000n;
  runtime.guestMemory.mapRegion({guestAddress:base,size:8,permissions:"rw",name:"nested-imports"});
  runtime.registerRuntimeImport(base,async guest=>{
    const nested=await guest.callGuestFunction(base+4n,[21n]);
    assert.equal(guest.getX(1),77n);
    guest.setX(0,nested.x0+1n);
  },"nested_outer");
  runtime.registerRuntimeImport(base+4n,guest=>{
    guest.setX(0,guest.getX(0)*2n);
    guest.setX(1,999n);
  },"nested_inner");
  const result=await runtime.invokeGuest(base,{args:[0n,77n]});
  assert.equal(result.x0,43n);
  assert.equal(runtime.stats().nestedInvocationDepth,0);
  runtime.close();
});


test("creates isolated guest execution state with shared imports and a per-thread TLS pointer",()=>{
  const memory=new WebAssembly.Memory({initial:16,maximum:32,shared:true});
  const guestMemory=createGuestMemoryMapper({memory,maximumBytes:32*65536,linearBaseGuestAddress:0x6ffff00000n});
  const imports=new Map(), importNames=new Map();
  const threadPointer=0x6ffff02000n;
  guestMemory.mapRegion({guestAddress:threadPointer,size:4096,permissions:"rw",name:"thread-two-tls"});
  const runtime=createGuestExecutionRuntime({
    memory,guestMemory,guestMemoryBase:0x6ffff00000n,initialMemoryPages:16,maximumMemoryPages:32,
    stackBytes:4096,dispatchManifest:manifest,loadBytes:async()=>emptyRunModule(),
    sharedImports:imports,sharedImportNames:importNames,
    threadContext:Object.freeze({threadId:2}),threadPointer
  });
  assert.equal(runtime.activeThreadContext.threadId,2);
  assert.equal(runtime.getTpidrEl0(),threadPointer);
  assert.equal(runtime.imports,imports);
  assert.equal(runtime.importNames,importNames);
  runtime.close();
});

// A resumed slice must continue at the PC the guest yielded on, not re-run the
// thread's entry point: re-priming a spawned thread each slice restarted
// android_main from the top forever.
const resumeManifest = {
  format: "eaglerrock-wasm-dispatch-v1",
  sharedMemory: true,
  batches: [{ file: "batch-000000.wasm", start: "0x7000001000", end: "0x7000001008", functions: 2 }]
};

// Two-state module: run() yields (status 1) on the first dispatch and reports a
// normal return on the next, so runScheduler requeues the thread once.
function yieldingRunModule() {
  const bytes = [0,97,115,109,1,0,0,0];
  bytes.push(...section(1,[1,0x60,1,0x7f,0]));
  bytes.push(...section(2,[1,...wasmName("env"),...wasmName("memory"),2,3,16,0x80,0x80,4]));
  bytes.push(...section(3,[1,0]));
  bytes.push(...section(7,[2,...wasmName("memory"),2,0,...wasmName("run"),0,0]));
  const store = (offset, value) => [0x20,0,0x41,...sleb(offset),0x6a,0x42,...sleb(value),0x37,0x03,0x00];
  const body = [
    0,
    0x20,0,0x41,...sleb(256),0x6a,0x29,0x03,0x00,
    0x42,...sleb(0x7000001000n),0x51,
    0x04,0x40,
    ...store(240, 0x7000001004n),
    ...store(256, 0x7000001004n),
    ...store(280, 1n),
    0x05,
    ...store(280, 2n),
    0x0b,
    0x0b
  ];
  bytes.push(...section(10,[1,body.length,...body]));
  return Uint8Array.from(bytes);
}

test("a suspended host callback returns once and leaves the main thread available for the next callback", async () => {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 16, maximumMemoryPages: 16, stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: resumeManifest, loadBytes: async () => yieldingRunModule()
  });
  const result = await runtime.invokeGuest(0x7000001000n, {
    threadId: 1, maxDispatches: 1, yieldOnBudget: true, noTerminateOnReturn: true
  });
  assert.equal(result.yielded, true);
  await runtime.runScheduler({ timeSlice: 1, maxTotalDispatches: 8 });
  assert.equal(runtime.getThreads().get(1).status, "idle");
  assert.deepEqual(runtime.getReadyQueue(), []);
  const next = await runtime.invokeGuest(0x7000001004n, {
    threadId: 1, args: [42n], noTerminateOnReturn: true
  });
  assert.equal(next.x0, 42n);
  assert.deepEqual(runtime.getReadyQueue(), []);
  runtime.close();
});

test("resumes a spawned thread from its yielded pc instead of re-running its entry point", async () => {
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 16,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: resumeManifest,
    loadBytes: async () => yieldingRunModule()
  });
  const threadId = runtime.spawnThread(0x7000001000n, 0n);
  const seen = [];
  const summary = await runtime.runScheduler({
    timeSlice: 1,
    onDispatch: event => { if (event.type === "step") seen.push(event.pc); }
  });
  const ctx = runtime.getCurrentThread ? null : null;
  assert.ok(seen.length >= 1, "expected the guest to dispatch");
  // Entry point ran once; the second slice resumed at the return site instead.
  assert.equal(seen.filter(pc => pc === 0x7000001000n).length, 1);
  assert.ok(summary.totalDispatches >= 1);
  runtime.close();
  void threadId; void ctx;
});

test("a thread that returns from its entry runs exit cleanup exactly once", async () => {
  const exited = [];
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 16,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    dispatchManifest: resumeManifest,
    loadBytes: async () => yieldingRunModule(),
    onThreadExit: threadId => exited.push(threadId)
  });
  const threadId = runtime.spawnThread(0x7000001000n, 0n);
  await runtime.runScheduler({ timeSlice: 1 });
  assert.deepEqual(exited, [threadId]);
  assert.equal(runtime.getThreads().get(threadId).status, "terminated");
  // The scheduler must not terminate a thread twice.
  await runtime.runScheduler({ timeSlice: 1 });
  assert.deepEqual(exited, [threadId]);
  runtime.close();
});

// A guest thread that calls pthread_create often busy-waits on the new
// thread's state word inside a single non-returning wasm call. The spawner
// must yield (and be requeued, not blocked) so the scheduler runs the newly
// spawned thread before resuming the spawner.
test("a spawned thread runs before the thread that spawned it resumes", async () => {
  const start = 0x7000001000n;
  const returnPc = 0x7000001004n;
  const importAddress = 0x7000003000n;
  const callManifest = {
    format: "eaglerrock-wasm-dispatch-v1",
    sharedMemory: true,
    batches: [{ file: "call-import.wasm", start: "0x7000001000", end: "0x7000001008", functions: 2 }]
  };
  const runtime = createGuestExecutionRuntime({
    initialMemoryPages: 16,
    maximumMemoryPages: 16,
    stackBytes: 4096,
    guestMemoryBase: 0x7000000000n,
    importStubs: [{ name: "spawn_import", address: "0x7000003000" }],
    dispatchManifest: callManifest,
    loadBytes: async () => callImportModule(start, returnPc, importAddress)
  });
  const order = [];
  let sawSchedulerRunning = false;
  let childTid = null;
  runtime.registerImport(importAddress, guest => {
    // Both threads start at the same entry and hit this import. First call:
    // the parent spawns the child and yields. Second: the child runs to
    // completion. Third: the parent resumes where it yielded.
    if (order.length === 0) {
      sawSchedulerRunning = runtime.isSchedulerRunning();
      order.push("parent:spawn");
      childTid = runtime.spawnThread(start, 0n);
      runtime.requestYield();
      return;
    }
    order.push("child:run:" + guest.threadId);
    guest.setX(0, 77n);
  }, "spawn_import");

  const parentTid = runtime.spawnThread(start, 0n);
  await runtime.runScheduler({ timeSlice: 100000 });
  assert.equal(sawSchedulerRunning, true);
  assert.ok(childTid !== null && childTid !== parentTid);
  // The child ran its entry before the parent was allowed to continue (the
  // parent's wasm call returns at returnPc and its entry then finishes).
  assert.deepEqual(order, ["parent:spawn", "child:run:" + childTid]);
  // The spawner was rescheduled, not blocked, and ran to completion.
  assert.equal(runtime.getThreads().get(childTid).status, "terminated");
  assert.equal(runtime.getThreads().get(parentTid).status, "terminated");
  assert.equal(runtime.stats().blockedThreads, 0);
  runtime.close();
});
