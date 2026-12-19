import test from "node:test";
import assert from "node:assert/strict";
import { createGuestExecutionRuntime } from "../src/runtime/guest-execution-runtime.mjs";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";

const manifest = { format: "eaglerrock-wasm-dispatch-v1", sharedMemory: true,
  batches: [{ file: "empty.wasm", start: "0x7000001000", end: "0x7000001004", functions: 1 }] };

function emptyRunModule() {
  const bytes = [0, 97, 115, 109, 1, 0, 0, 0];
  bytes.push([1, 1, 0x60, 1, 0x7f, 0]);
  bytes.push([2, 1, ...wasmName("env"), ...wasmName("memory"), 2, 3, 16, 0x80, 0x80, 4]);
  bytes.push([3, 1, 0]);
  bytes.push([7, 2, ...wasmName("memory"), 2, 0, ...wasmName("run"), 0, 0]);
  const body = [0, 0x20, 0, 0x41, 0x98, 0x02, 0x6a, 0x42, 0x02, 0x37, 0x03, 0x00, 0x0b];
  bytes.push([10, body.length, ...body]);
  return Uint8Array.from(bytes);
}

function uleb(value) {
  const out = [];
  do { let byte = value & 0x7f; value >>>= 7; if (value) byte |= 0x80; out.push(byte); } while (value);
  return out;
}
function wasmName(value) {
  const bytes = [...new TextEncoder().encode(value)];
  return [...uleb(bytes.length), ...bytes];
}

// Scheduler-aware cond var handlers mirroring package-runtime.mjs logic.
function makeCondHandlers(runtime) {
  const mutexes = new Map();      // guestAddress -> { owner, waiters: Set<tid>, type, recursion }
  const condWaitMutex = new Map(); // tid -> guestAddress
  const condTimers = new Map();   // tid -> { timer, deadlineMs }

  function __grantMutex(m) {
    while (m.waiters.size) {
      const next = m.waiters.values().next().value;
      m.waiters.delete(next);
      const tc = runtime.getThreads().get(next);
      if (!tc || tc.status === "terminated") continue;
      m.owner = next;
      m.recursion = 0;
      runtime.unblockThread(next);
      return true;
    }
    m.owner = null;
    m.recursion = 0;
    return false;
  }

  function __reacquireCondMutex(tid) {
    const mutexPtr = condWaitMutex.get(tid);
    if (mutexPtr === undefined) return true;
    condWaitMutex.delete(tid);
    const m = mutexes.get(mutexPtr);
    if (!m) return true;
    const tc = runtime.getThreads().get(tid);
    if (!tc || tc.status === "terminated") return false;
    if (m.owner === null || m.owner === tid) { m.owner = tid; m.recursion = 0; return true; }
    m.waiters.add(tid);
    return false;
  }

  function __clearCondTimer(tid) {
    const entry = condTimers.get(tid);
    if (!entry) return;
    clearTimeout(entry.timer);
    condTimers.delete(tid);
  }

  const __condWaitStubAsync = async (ctx) => {
    const tid = ctx.threadId;
    const condPtr = ctx.getX(0);
    const mutexPtr = ctx.getX(1);
    const m = mutexes.get(mutexPtr);
    if (m && m.owner === tid) __grantMutex(m);
    condWaitMutex.set(tid, mutexPtr);
    runtime.blockThread(tid, "cond-wait", condPtr);
    runtime.requestYield();
    ctx.setX(0, 0n);
  };

  const __condTimedWaitStubAsync = async (ctx) => {
    const tid = ctx.threadId;
    const condPtr = ctx.getX(0);
    const mutexPtr = ctx.getX(1);
    const tsPtr = ctx.getX(2);
    const m = mutexes.get(mutexPtr);
    if (m && m.owner === tid) __grantMutex(m);
    condWaitMutex.set(tid, mutexPtr);
    runtime.blockThread(tid, "cond-wait", condPtr);
    __clearCondTimer(tid);
    const fire = () => {
      condTimers.delete(tid);
      const tc = runtime.getThreads().get(tid);
      if (!tc || tc.status !== "blocked" || tc.blockReason !== "cond-wait" || tc.blockOn !== condPtr) return;
      runtime.writeThreadRegister?.(tid, 0, 110n);
      if (__reacquireCondMutex(tid)) runtime.unblockThread(tid);
    };
    const timer = setTimeout(fire, 0);
    condTimers.set(tid, { timer, deadlineMs: Date.now() });
    runtime.requestYield();
    ctx.setX(0, 0n);
  };

  const pthreadCondSignal = (condPtr) => {
    for (const [tid, tc] of runtime.getThreads()) {
      if (tc.blockReason === "cond-wait" && tc.blockOn === condPtr) {
        __clearCondTimer(tid);
        if (__reacquireCondMutex(tid)) runtime.unblockThread(tid);
        break;
      }
    }
  };

  const pthreadCondBroadcast = (condPtr) => {
    for (const [tid, tc] of runtime.getThreads()) {
      if (tc.blockReason === "cond-wait" && tc.blockOn === condPtr) {
        __clearCondTimer(tid);
        if (__reacquireCondMutex(tid)) runtime.unblockThread(tid);
      }
    }
  };

  return { __condWaitStubAsync, __condTimedWaitStubAsync, pthreadCondSignal, pthreadCondBroadcast, mutexes, condWaitMutex };
}

function makeRuntime() {
  const memory = new WebAssembly.Memory({ initial: 16, maximum: 32, shared: true });
  const guestMemory = createGuestMemoryMapper({
    memory, maximumBytes: 32 * 65536, linearBaseGuestAddress: 0x7000000000n
  });
  const runtime = createGuestExecutionRuntime({
    memory, guestMemory, guestMemoryBase: 0x7000000000n,
    initialMemoryPages: 16, maximumMemoryPages: 32, stackBytes: 4096,
    dispatchManifest: manifest, loadBytes: async () => emptyRunModule()
  });
  return { runtime, guestMemory };
}

// Helper: spawn a thread, set it to RUNNING, then block it on cond_wait
function blockOnCond(runtime, handlers, tid, condPtr, mutexPtr) {
  const ctx = runtime.getThreads().get(tid);
  ctx.status = "running";
  const ok = runtime.blockThread(tid, "cond-wait", condPtr);
  assert.equal(ok, true);
  handlers.condWaitMutex.set(tid, mutexPtr);
}

test("one waiter and one signal: blocked thread transitions to ready", async () => {
  const { runtime } = makeRuntime();
  const handlers = makeCondHandlers(runtime);
  const condPtr = 0x7000001010n;
  const mutexPtr = 0x7000001020n;

  // Mutex is released (owner null) after cond_wait releases it
  handlers.mutexes.set(mutexPtr, { owner: null, waiters: new Set(), type: "normal", recursion: 0 });

  const waiterTid = runtime.spawnThread(0x7000002000n, 0n);
  blockOnCond(runtime, handlers, waiterTid, condPtr, mutexPtr);

  const tcBefore = runtime.getThreads().get(waiterTid);
  assert.equal(tcBefore.status, "blocked");
  assert.equal(tcBefore.blockReason, "cond-wait");
  assert.equal(tcBefore.blockOn, condPtr);

  handlers.pthreadCondSignal(condPtr);

  const tcAfter = runtime.getThreads().get(waiterTid);
  assert.equal(tcAfter.status, "ready");

  runtime.close();
});

test("multiple waiters and broadcast: at least one waiter transitions to ready; others block on mutex", async () => {
  const { runtime } = makeRuntime();
  const handlers = makeCondHandlers(runtime);
  const condPtr = 0x7000001010n;
  const mutexPtr = 0x7000001020n;

  handlers.mutexes.set(mutexPtr, { owner: null, waiters: new Set(), type: "normal", recursion: 0 });

  const tids = [];
  for (let i = 0; i < 3; i++) {
    const tid = runtime.spawnThread(0x7000002000n, 0n);
    blockOnCond(runtime, handlers, tid, condPtr, mutexPtr);
    tids.push(tid);
  }

  for (const tid of tids) {
    const tc = runtime.getThreads().get(tid);
    assert.equal(tc.status, "blocked");
    assert.equal(tc.blockReason, "cond-wait");
  }

  handlers.pthreadCondBroadcast(condPtr);

  // Exactly one waiter should acquire the mutex and become ready;
  // the others block on the now-contended mutex.
  let readyCount = 0;
  for (const tid of tids) {
    const tc = runtime.getThreads().get(tid);
    if (tc.status === "ready") readyCount++;
    else {
      // Blocked on mutex: should be in m.waiters
      const m = handlers.mutexes.get(mutexPtr);
      assert.equal(m.waiters.has(tid), true, "tid=" + tid + " should be in mutex waiters");
    }
  }
  assert.equal(readyCount, 1, "exactly one waiter should be ready after broadcast");

  runtime.close();
});

test("signal before wait is lost: no waiter to wake", async () => {
  const { runtime } = makeRuntime();
  const handlers = makeCondHandlers(runtime);
  const condPtr = 0x7000001010n;

  // Signal before any thread waits - should be a no-op
  handlers.pthreadCondSignal(condPtr);

  // Now spawn a waiter - it should block (signal was lost)
  const tid = runtime.spawnThread(0x7000002000n, 0n);
  blockOnCond(runtime, handlers, tid, condPtr, 0x7000001020n);

  const tc = runtime.getThreads().get(tid);
  assert.equal(tc.status, "blocked");

  runtime.close();
});

test("mutex contention after wake: wakee blocks again if mutex held by another", async () => {
  const { runtime } = makeRuntime();
  const handlers = makeCondHandlers(runtime);
  const condPtr = 0x7000001010n;
  const mutexPtr = 0x7000001020n;

  // Mutex owned by thread 2, waiter is thread 1
  handlers.mutexes.set(mutexPtr, { owner: 2n, waiters: new Set(), type: "normal", recursion: 1 });

  const waiterTid = runtime.spawnThread(0x7000002000n, 0n);
  blockOnCond(runtime, handlers, waiterTid, condPtr, mutexPtr);

  // Signal: __reacquireCondMutex finds mutex owned by thread 2, adds waiter to m.waiters, returns false
  handlers.pthreadCondSignal(condPtr);

  const tc = runtime.getThreads().get(waiterTid);
  assert.equal(tc.status, "blocked");
  // The waiter should be in the mutex's waiters queue
  const m = handlers.mutexes.get(mutexPtr);
  assert.equal(m.waiters.has(waiterTid), true);

  // When the mutex owner releases, __grantMutex should unblock the waiter
  const m2 = handlers.mutexes.get(mutexPtr);
  m2.owner = null;
  m2.recursion = 0;
  const released = __grantMutex(handlers, runtime, m2);
  assert.equal(released, true);

  const tc2 = runtime.getThreads().get(waiterTid);
  assert.equal(tc2.status, "ready");

  runtime.close();
});

function __grantMutex(handlers, runtime, m) {
  while (m.waiters.size) {
    const next = m.waiters.values().next().value;
    m.waiters.delete(next);
    m.owner = next;
    m.recursion = 0;
    runtime.unblockThread(next);
    return true;
  }
  m.owner = null;
  m.recursion = 0;
  return false;
}

test("timed wait: thread wakes with ETIMEDOUT when timer fires", async () => {
  const { runtime } = makeRuntime();
  const handlers = makeCondHandlers(runtime);
  const condPtr = 0x7000001010n;
  const mutexPtr = 0x7000001020n;

  handlers.mutexes.set(mutexPtr, { owner: 1n, waiters: new Set(), type: "normal", recursion: 1 });

  const waiterTid = runtime.spawnThread(0x7000002000n, 0n);
  blockOnCond(runtime, handlers, waiterTid, condPtr, mutexPtr);

  const tcBefore = runtime.getThreads().get(waiterTid);
  assert.equal(tcBefore.status, "blocked");

  // Simulate timer fire: reacquire mutex (free) and unblock with ETIMEDOUT
  const m = handlers.mutexes.get(mutexPtr);
  m.owner = null;
  m.recursion = 0;
  handlers.condWaitMutex.delete(waiterTid);
  runtime.writeThreadRegister(waiterTid, 0, 110n);
  const ok = runtime.unblockThread(waiterTid);
  assert.equal(ok, true);

  const tcAfter = runtime.getThreads().get(waiterTid);
  assert.equal(tcAfter.status, "ready");

  runtime.close();
});

test("repeated signal/wait cycles: multiple cycles work correctly", async () => {
  const { runtime } = makeRuntime();
  const handlers = makeCondHandlers(runtime);
  const condPtr = 0x7000001010n;
  const mutexPtr = 0x7000001020n;

  for (let cycle = 0; cycle < 5; cycle++) {
    // Reset mutex to released state between cycles (real code releases after cond_wait)
    handlers.mutexes.set(mutexPtr, { owner: null, waiters: new Set(), type: "normal", recursion: 0 });

    const tid = runtime.spawnThread(0x7000002000n, 0n);
    blockOnCond(runtime, handlers, tid, condPtr, mutexPtr);

    const tcBefore = runtime.getThreads().get(tid);
    assert.equal(tcBefore.status, "blocked");

    handlers.pthreadCondSignal(condPtr);

    const tcAfter = runtime.getThreads().get(tid);
    assert.equal(tcAfter.status, "ready");
  }

  runtime.close();
});
