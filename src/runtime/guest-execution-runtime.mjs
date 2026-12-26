import { createGuestMemoryMapper } from "./guest-memory.mjs";
import { createWasmFunctionDispatcher } from "./wasm-function-dispatcher.mjs";
const LC_ENV = typeof process !== "undefined" ? process.env : {};

const REGISTER_COUNT = 31;
const SP_OFFSET = 31 * 8;
const PC_OFFSET = 32 * 8;
const NZCV_OFFSET = 264;
const GUEST_MEMORY_BASE_OFFSET = 272;
const CALL_STATUS_OFFSET = 280;
const VECTOR_REGISTER_OFFSET = 288;
const TPIDR_EL0_OFFSET = 800;
const EXCLUSIVE_ADDRESS_OFFSET = 808;
const EXCLUSIVE_SIZE_OFFSET = 816;
const STATE_BYTES = 824;

function asUint64(value, label) {
  let result;
  try { result = BigInt(value); }
  catch { throw new TypeError(label + " must be an integer"); }
  if (result < 0n || result > 0xffffffffffffffffn) {
    throw new RangeError(label + " is outside uint64");
  }
  return result;
}

/**
 * Owns the first executable browser-side guest runtime layer:
 * shared memory, guest-address mapping, register state, and lazy WASM dispatch.
 *
 * This is deliberately a function-entry execution engine, not an Android
 * process emulator. Callers must supply a fully prepared dispatch manifest.
 */
export function createGuestExecutionRuntime({
  memory = null,
  initialMemoryPages = 256,
  maximumMemoryPages = 262144,
  maximumCachedBatches = 16,
  maxCachedSourceBytes = 8 * 1024 * 1024,
  guestMemoryBase,
  importStubs = [],
  maxGuestDispatches = 1_000_000,
  stackBytes = 8 * 1024 * 1024,
  threadStackBytes = 2 * 1024 * 1024,
  dispatchManifest,
  loadBytes,
  guestMemory = null,
  librarySet = null,
  sharedImports = null,
  sharedImportNames = null,
  threadContext = null,
  threadPointer = null,
  allocateThreadTls = null,
  onThreadExit = null
} = {}) {
  if (memory === null) {
    if (!Number.isSafeInteger(initialMemoryPages) || initialMemoryPages < 1
        || !Number.isSafeInteger(maximumMemoryPages)
        || maximumMemoryPages < initialMemoryPages || maximumMemoryPages > 262144) {
      throw new RangeError("Shared memory64 page limits must satisfy 1 <= initial <= maximum <= 262144");
    }
    memory = new WebAssembly.Memory({
      initial: BigInt(initialMemoryPages),
      maximum: BigInt(maximumMemoryPages),
      shared: true,
      address: "i64"
    });
  }
  if (guestMemoryBase === undefined || guestMemoryBase === null) {
    throw new TypeError("guestMemoryBase from the APK link plan is required for translated guest loads and stores");
  }
  const linearBase = asUint64(guestMemoryBase, "Guest memory base");
  if (!(memory instanceof WebAssembly.Memory) || !(memory.buffer instanceof SharedArrayBuffer)) {
    throw new TypeError("Guest execution requires shared WebAssembly.Memory");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");
  if (!Number.isSafeInteger(stackBytes) || stackBytes < 4096 || stackBytes > 256 * 1024 * 1024) {
    throw new RangeError("stackBytes must be between 4 KiB and 256 MiB");
  }
  if (!Number.isSafeInteger(threadStackBytes) || threadStackBytes < 64 * 1024 || threadStackBytes > 256 * 1024 * 1024) {
    throw new RangeError("threadStackBytes must be between 64 KiB and 256 MiB");
  }
  if (!Number.isSafeInteger(maxGuestDispatches) || maxGuestDispatches < 1 || maxGuestDispatches > 10_000_000) {
    throw new RangeError("maxGuestDispatches must be between 1 and 10000000");
  }
  if (librarySet !== null && !Array.isArray(librarySet.initializationOrder)) {
    throw new TypeError("librarySet must be the result of loadElfLibrarySet");
  }

  const declaredStubs = new Map();
  const reservedGuestRanges = [];
  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || !stub.name) throw new TypeError("Malformed import stub name");
    const address = asUint64(stub.address, "Import stub address");
    const end = address + 4n;
    if ((address & 3n) !== 0n || end > 0x10000000000000000n || declaredStubs.has(address)) {
      throw new RangeError("Import stub addresses must be unique, aligned uint64 ranges");
    }
    declaredStubs.set(address, stub);
    reservedGuestRanges.push({ start: address, end });
  }

  const mapper = guestMemory ?? createGuestMemoryMapper({
    memory,
    maximumBytes: maximumMemoryPages * 65536,
    shared: true,
    memory64: true,
    linearBaseGuestAddress: linearBase,
    reservedGuestRanges
  });
  if (mapper.memory !== memory || typeof mapper.allocateRuntime !== "function"
      || typeof mapper.guestToOffset !== "function"
      || mapper.linearBaseGuestAddress !== linearBase) {
    throw new TypeError("guestMemory must be a mapper backed by the supplied shared memory");
  }

  const stateGuestAddress = mapper.allocateRuntime(STATE_BYTES, 16, "aarch64-register-state");
  let statePointer = mapper.guestToOffset(stateGuestAddress, STATE_BYTES);
  const view = () => new DataView(memory.buffer);
  const dispatcher = createWasmFunctionDispatcher({
    memory,
    manifest: dispatchManifest,
    loadBytes,
    ensureGuestPage: mapper.ensureGuestPage,
    maxCachedBatches: maximumCachedBatches,
    maxCachedSourceBytes
  });

  let closed = false;
  let invocationActive = false;
  let initialized = false;
  let finalized = false;
  let initializationFailed = false;
  let invocationCount = 0;
  let nestedInvocationDepth = 0;
  let stack = null;
  const imports = sharedImports ?? new Map();
  const importNames = sharedImportNames ?? new Map();
  if (!(imports instanceof Map) || !(importNames instanceof Map)) {
    throw new TypeError("Shared guest import registries must be Maps");
  }
  const activeThreadContext = threadContext ?? Object.freeze({ threadId: 1 });
  if (!activeThreadContext || !Number.isSafeInteger(Number(activeThreadContext.threadId))
      || Number(activeThreadContext.threadId) < 1) {
    throw new TypeError("threadContext must contain a positive integer threadId");
  }
  const activeThreadPointer = threadPointer == null ? null : asUint64(threadPointer, "Thread pointer");

  // ---- Multi-threaded scheduler state ----
  const THREAD_READY = "ready";
  const THREAD_RUNNING = "running";
  const THREAD_BLOCKED = "blocked";
  const THREAD_TERMINATED = "terminated";

  const threads = new Map();      // threadId -> ThreadContext
  const readyQueue = [];          // array of threadId
  const blockedThreads = new Map(); // threadId -> { reason, blockOn }
  const persistentThreads = new Set(); // threadIds that must not terminate on return
  let currentThread = null;       // ThreadContext or null
  let nextThreadId = 2;           // thread 1 is the main thread
  const timeSlice = 10000;        // dispatches per quantum
  let yieldRequested = false;     // set by import handlers to request yield
  let schedulerRunning = false;   // whether runScheduler is active

  class ThreadContext {
    constructor(threadId, statePointer, stackPointer, entryPoint, arg) {
      this.threadId = threadId;
      this.statePointer = statePointer;
      this.stackPointer = stackPointer;
      this.entryPoint = entryPoint;
      this.arg = arg;
      this.status = THREAD_READY;
      this.started = false;   // set once the thread's state area holds live registers
      this.initialized = false; // spawned thread's state area has been primed from entryPoint
      this.callStack = [];    // shadow frames carried across a yield/resume
      this.tp = threadPointer ?? 0n; // this thread's TLS block base (TPIDR_EL0)
      this.exitCode = 0n;
      this.joinResolvers = [];
      this.blockReason = null;
      this.blockOn = null;
      this.reentryAddress = null; // address to re-enter at after a persistent return
    }
  }

  function allocateThreadState() {
    const addr = mapper.allocateRuntime(STATE_BYTES, 16, "thread-state");
    return mapper.guestToOffset(addr, STATE_BYTES);
  }

  function allocateThreadStack() {
    const slack = 64 * 1024;
    const total = threadStackBytes + slack * 2;
    const start = mapper.allocateRuntime(total, 16, "thread-stack");
    return start + BigInt(slack + threadStackBytes);
  }

  function spawnThread(entryPoint, arg, stackPointer = null) {
    const threadId = nextThreadId++;
    const statePointer = allocateThreadState();
    const sp = stackPointer ?? allocateThreadStack();
    // Initialize register state in shared memory so the thread starts
    // at the correct entry point with proper SP, X0, and LR.
    // PC_OFFSET=256, SP_OFFSET=248, X0 at offset 0, LR at offset 30*8=240.
    const RETURN_SENTINEL = 0xfffffffffffffff0n;
    try {
      const view = new DataView(memory.buffer);
      view.setBigUint64(statePointer + PC_OFFSET, asUint64(entryPoint, "PC"), true);
      view.setBigUint64(statePointer + SP_OFFSET, asUint64(sp, "SP"), true);
      view.setBigUint64(statePointer + 0, asUint64(arg, "X0"), true);
      view.setBigUint64(statePointer + 30 * 8, RETURN_SENTINEL, true);
    } catch (e) {
      console.warn("[spawnThread] failed to init register state for tid=" + threadId + ": " + (e?.message ?? e));
    }
    const ctx = new ThreadContext(threadId, statePointer, sp, entryPoint, arg);
    // Every thread needs its own TLS block: guest code reads its stack canary,
    // errno and static TLS through `mrs tpidr_el0`, so sharing one block makes
    // one thread's canary checks fail against another thread's saved slot.
    if (typeof allocateThreadTls === "function") {
      try { ctx.tp = BigInt(allocateThreadTls(threadId)) & 0xffffffffffffffffn; }
      catch (error) {
        console.warn("[scheduler] thread " + threadId + " TLS allocation failed: " + (error?.message ?? error));
      }
    }
    threads.set(threadId, ctx);
    readyQueue.push(threadId);
    return threadId;
  }

  // Register main thread (thread 1) with the existing state area
  threads.set(1, new ThreadContext(1, statePointer, null, null, null));
  threads.get(1).status = THREAD_READY;
  nextThreadId = 2;

  // The main thread (tid=1) runs JNI lifecycle callbacks that return to Java;
  // it must not be terminated when a callback returns. Mark it persistent so
  // the scheduler requeues it instead of exiting on return.
  persistentThreads.add(1);

  function markPersistent(threadId) {
    persistentThreads.add(threadId);
  }

  function requestYield() {
    yieldRequested = true;
  }

  function clearYield() {
    yieldRequested = false;
  }

  function markThreadPersistent(threadId) {
    if (!threads.has(threadId)) throw new RangeError("No thread " + threadId + " to mark persistent");
    persistentThreads.add(threadId);
  }

  function blockThread(threadId, reason, blockOn = null) {
    const ctx = threads.get(threadId);
    if (!ctx || ctx.status !== THREAD_RUNNING) {
      console.warn("[blockThread] fail tid=" + threadId + " status=" + (ctx?.status ?? "null") + " found=" + !!ctx);
      return false;
    }
    console.warn("[blockThread] OK tid=" + threadId + " reason=" + reason);
    ctx.status = THREAD_BLOCKED;
    ctx.blockReason = reason;
    ctx.blockOn = blockOn;
    blockedThreads.set(threadId, { reason, blockOn });
    return true;
  }

  function unblockThread(threadId) {
    const ctx = threads.get(threadId);
    if (!ctx || ctx.status !== THREAD_BLOCKED) return false;
    ctx.status = THREAD_READY;
    ctx.blockReason = null;
    ctx.blockOn = null;
    blockedThreads.delete(threadId);
    readyQueue.push(threadId);
    if (LC_ENV.LC_SCHED_TRACE) console.warn("[unblockThread] tid=" + threadId);
    return true;
  }

  function terminateThread(threadId, exitCode = 0n) {
    const ctx = threads.get(threadId);
    if (!ctx) return false;
    // A dying thread must release what it owns, or peers block forever on a
    // mutex whose owner is gone.
    if (typeof onThreadExit === "function") { try { onThreadExit(threadId); } catch {} }
    ctx.status = THREAD_TERMINATED;
    ctx.exitCode = exitCode;
    blockedThreads.delete(threadId);
    for (const resolver of ctx.joinResolvers) resolver(exitCode);
    ctx.joinResolvers = [];
    return true;
  }

  function assertOpen() {
    if (closed) throw new Error("Guest execution runtime is closed");
  }

  function writeRegister(index, value) {
    assertOpen();
    if (!Number.isSafeInteger(index) || index < 0 || index >= REGISTER_COUNT) {
      throw new RangeError("AArch64 general-purpose register index must be 0 through 30");
    }
    view().setBigUint64(statePointer + index * 8, asUint64(value, "x" + index), true);
  }

  function readRegister(index) {
    assertOpen();
    if (!Number.isSafeInteger(index) || index < 0 || index >= REGISTER_COUNT) {
      throw new RangeError("AArch64 general-purpose register index must be 0 through 30");
    }
    return view().getBigUint64(statePointer + index * 8, true);
  }


  function ensureStack() {
    assertOpen();
    if (stack) return stack;
    const slack = 64 * 1024;
    const total = stackBytes + slack * 2;
    const start = mapper.allocateRuntime(total, 16, "aarch64-guest-stack");
    const top = start + BigInt(slack + stackBytes);
    stack = Object.freeze({
      // Report the usable stack separately from the surrounding allocation.
      start: start + BigInt(slack),
      end: top,
      size: stackBytes,
      top
    });
    return stack;
  }


  function registerImport(address, handler, name) {
    assertOpen();
    const guestAddress = asUint64(address, "Import address");
    if ((guestAddress & 3n) !== 0n) throw new RangeError("Import address must be 4-byte aligned");
    if (typeof handler !== "function") throw new TypeError("Import handler must be a function");
    if (typeof name !== "string" || !name) throw new TypeError("Import name must be non-empty");
    const declared = declaredStubs.get(guestAddress);
    if (importStubs.length > 0 && !declared) {
      throw new RangeError("Import address is not declared by the APK link plan: 0x" + guestAddress.toString(16));
    }
    if (declared && declared.name !== name) {
      throw new RangeError("Import handler name does not match the declared stub at 0x" + guestAddress.toString(16));
    }
    if (imports.has(guestAddress)) throw new RangeError("An import handler is already registered at 0x" + guestAddress.toString(16));
    for (const batch of dispatchManifest.batches) {
      if (guestAddress >= BigInt(batch.start) && guestAddress < BigInt(batch.end)) {
        throw new RangeError("Host import address overlaps translated WASM code");
      }
    }
    imports.set(guestAddress, handler);
    importNames.set(guestAddress, name);
    return guestAddress;
  }

  function registerRuntimeImport(address, handler, name) {
    assertOpen();
    const guestAddress = asUint64(address, "Runtime import address");
    if ((guestAddress & 3n) !== 0n) throw new RangeError("Runtime import address must be 4-byte aligned");
    if (typeof handler !== "function") throw new TypeError("Runtime import handler must be a function");
    if (typeof name !== "string" || !name) throw new TypeError("Runtime import name must be non-empty");
    const declared = declaredStubs.get(guestAddress);
    if (declared) {
      if (declared.name !== name) {
        throw new RangeError("Runtime import handler name does not match the declared stub at 0x" + guestAddress.toString(16));
      }
    } else {
      mapper.guestToOffset(guestAddress, 4);
    }
    if (imports.has(guestAddress)) throw new RangeError("An import handler is already registered at 0x" + guestAddress.toString(16));
    for (const batch of dispatchManifest.batches) {
      if (guestAddress >= BigInt(batch.start) && guestAddress < BigInt(batch.end)) {
        throw new RangeError("Runtime import address overlaps translated WASM code");
      }
    }
    imports.set(guestAddress, handler);
    importNames.set(guestAddress, name);
    return guestAddress;
  }

  function createGuestContext({ statePointer: ctxStatePointer = statePointer, threadId = currentThread?.threadId ?? 1 } = {}) {
    const current = () => new DataView(memory.buffer);

    return Object.freeze({
      memory,
      get activeThreadContext() { return { threadId }; },
      getX: index => current().getBigUint64(ctxStatePointer + index * 8, true),
      setX: (index, value) => current().setBigUint64(ctxStatePointer + index * 8, BigInt.asUintN(64, BigInt(value)), true),
      getV: (index) => { const off = ctxStatePointer + VECTOR_REGISTER_OFFSET + (index & 31) * 16; const dv = current(); return { low: dv.getBigUint64(off, true), high: dv.getBigUint64(off + 8, true) }; },
      setV: (index, low, high = 0n) => { const off = ctxStatePointer + VECTOR_REGISTER_OFFSET + (index & 31) * 16; const dv = current(); dv.setBigUint64(off, BigInt.asUintN(64, BigInt(low)), true); dv.setBigUint64(off + 8, BigInt.asUintN(64, BigInt(high)), true); },
      getPc: () => current().getBigUint64(ctxStatePointer + PC_OFFSET, true),
      setPc: value => current().setBigUint64(ctxStatePointer + PC_OFFSET, asUint64(value, "PC"), true),
      getSp: () => current().getBigUint64(ctxStatePointer + SP_OFFSET, true),
      setSp: value => current().setBigUint64(ctxStatePointer + SP_OFFSET, asUint64(value, "SP"), true),
      getNzcv: () => current().getBigUint64(ctxStatePointer + NZCV_OFFSET, true),
      getTpidrEl0: () => current().getBigUint64(ctxStatePointer + TPIDR_EL0_OFFSET, true),
      setNzcv: value => current().setBigUint64(ctxStatePointer + NZCV_OFFSET, asUint64(value, "NZCV"), true),
      readGuest: (address, size) => mapper.readGuest(address, size),
      writeGuest: (address, bytes) => mapper.writeGuest(address, bytes),
      readCString: (address, maxLen = 4096) => {
        let out = '';
        for (let i = 0; i < maxLen; i++) {
          let b;
          try { b = mapper.readGuest(BigInt(address) + BigInt(i), 1)[0]; } catch { break; }
          if (!b) break;
          out += String.fromCharCode(b);
        }
        return out;
      },
      guestOffset: (address, size = 1) => mapper.guestToOffset(address, size),
      imports,
      shouldYield: () => yieldRequested,
      threadId,
      callGuestFunction,
      callGuestFunctionAsync: callGuestFunction,
      moduleFor: address => {
        const pc = BigInt(address);
        return dispatchManifest.batches.find(batch =>
          pc >= BigInt(batch.start) && pc < BigInt(batch.end)) ?? null;
      }
    });
  }

  async function invokeGuest(address, {
    args = [],
    stackPointer = null,
    maxDispatches = maxGuestDispatches,
    onDispatch = null,
    createGuestContext: createGuestContextOverride = null,
    threadId = null,
    yieldOnBudget = false,
    // Calls from the host share the main thread across constructors and JNI.
    noTerminateOnReturn = threadId == null
  } = {}) {
    assertOpen();
    if (invocationActive) throw new Error("Reentrant guest invocation is not supported yet");
    if (!Array.isArray(args) || args.length > 8) {
      throw new RangeError("Guest invocation accepts at most eight integer arguments (x0-x7)");
    }
    if (!Number.isSafeInteger(maxDispatches) || maxDispatches < 1 || maxDispatches > 10_000_000) {
      throw new RangeError("maxDispatches override must be an integer from 1 through 10000000");
    }

    let ctx = null;
    let isResuming = false;

    if (threadId !== null && threadId !== undefined) {
      // Thread ids are numbers; a BigInt id (natural for a 64-bit guest) must
      // still resolve, or the thread silently restarts from its entrypoint
      // instead of resuming where it yielded.
      const key = typeof threadId === "bigint" ? Number(threadId) : threadId;
      ctx = threads.get(key);
      // Resume only a thread whose state area holds a live PC. A thread that
      // already returned sits on the return sentinel, and resuming it there
      // faults as an unmapped pc instead of starting the entrypoint again.
      if (ctx && ctx.started && ctx.status !== THREAD_TERMINATED
        && new DataView(memory.buffer).getBigUint64(ctx.statePointer + PC_OFFSET, true) !== 0xfffffffffffffff0n) {
        isResuming = true;
        statePointer = ctx.statePointer;
        ctx.status = THREAD_RUNNING;
        currentThread = ctx;
      } else if (!ctx) {
        // An explicit thread id that has no context yet is a fresh call, not a
        // resume: give it its own register state and stack so it cannot
        // clobber the suspended main thread (its PC and LR would be lost).
        ctx = new ThreadContext(key, allocateThreadState(), allocateThreadStack(), address, args[0] ?? 0n);
        ctx.started = true;
        ctx.status = THREAD_RUNNING;
        threads.set(key, ctx);
        statePointer = ctx.statePointer;
        currentThread = ctx;
      }
    } else if (threads.has(1)) {
      statePointer = threads.get(1).statePointer;
      ctx = threads.get(1);
      ctx.status = THREAD_RUNNING;
      currentThread = ctx;
    }

    const pc = asUint64(address, "Guest entrypoint");
    if (ctx) {
      ctx.reentryAddress = pc;
      ctx.returnToHost = noTerminateOnReturn;
      if (!isResuming) ctx.callStack = [];
    }
    const sp = stackPointer === null ? ensureStack().top : asUint64(stackPointer, "Guest stack pointer");
    invocationActive = true;
    try {
      const registers = view();
      if (!isResuming) {
        new Uint8Array(memory.buffer, statePointer, STATE_BYTES).fill(0);
        for (let index = 0; index < args.length; index++) {
          writeRegister(index, args[index]);
        }
        registers.setBigUint64(statePointer + SP_OFFSET, sp, true);
        registers.setBigUint64(statePointer + PC_OFFSET, pc, true);
        registers.setBigUint64(statePointer + 30 * 8, 0xfffffffffffffff0n, true);
        registers.setBigUint64(statePointer + NZCV_OFFSET, 0n, true);
        registers.setBigUint64(statePointer + GUEST_MEMORY_BASE_OFFSET, linearBase, true);
        registers.setBigUint64(statePointer + CALL_STATUS_OFFSET, 0n, true);
        registers.setBigUint64(statePointer + TPIDR_EL0_OFFSET, mapper.getTpidrEl0?.() ?? 0n, true);
        registers.setBigUint64(statePointer + EXCLUSIVE_ADDRESS_OFFSET, 0n, true);
        registers.setBigUint64(statePointer + EXCLUSIVE_SIZE_OFFSET, 0n, true);
      }

      if (ctx) {
        ctx.started = true;
        ctx.status = THREAD_RUNNING;
        currentThread = ctx;
      }

      clearYield();
      const result = await dispatcher.run(statePointer, {
        imports,
        createGuestContext: createGuestContextOverride ?? (() => createGuestContext({ threadId: ctx?.threadId ?? 1 })),
        onDispatch,
        maxDispatches,
        guestToOffset: (addr, size = 1) => mapper.guestToOffset(addr, size),
        shouldYield: () => yieldRequested,
        initialCallStack: ctx?.callStack ?? null,
        threadId: ctx?.threadId ?? 0
      });

      if (ctx && Array.isArray(result.callStack)) ctx.callStack = result.callStack;
      if (result.reason === "thread-yield") {
        if (ctx && ctx.status === THREAD_RUNNING) {
          ctx.status = THREAD_READY;
          if (!readyQueue.includes(ctx.threadId)) readyQueue.push(ctx.threadId);
        }
        if (ctx) currentThread = null;
        return { yielded: true, reason: "thread-yield", x0: readRegister(0), pc: result.pc, dispatches: result.dispatches };
      }

      if (!result.returned) {
        if (result.reason === "dispatch-budget" && yieldOnBudget) {
          if (ctx && ctx.status === THREAD_RUNNING) {
            ctx.status = THREAD_READY;
            if (!readyQueue.includes(ctx.threadId)) readyQueue.push(ctx.threadId);
          }
          if (ctx) currentThread = null;
          return { yielded: true, reason: "dispatch-budget", x0: readRegister(0), pc: result.pc, dispatches: result.dispatches };
        }
        const lastBatch = result.lastBatch ? (result.lastBatch.file || (result.lastBatch.start + "-" + result.lastBatch.end)) : null;
        const lastPc = result.lastPc != null ? "0x" + BigInt(result.lastPc).toString(16) : null;
        const returnSites = Array.isArray(result.callStack)
          ? ", returnSites=[" + result.callStack.slice(-16).map(frame =>
            "0x" + BigInt(frame?.returnSite ?? frame).toString(16)).join(",") + "]"
          : "";
        throw new RangeError("Guest execution did not return cleanly (reason=" + result.reason
          + ", pc=0x" + BigInt(result.pc).toString(16)
          + ", dispatches=" + result.dispatches + ", callDepth=" + result.callDepth
          + ", lastPc=" + lastPc + ", lastBatch=" + lastBatch + returnSites
          + (result.pltProbe ? ", pltProbe=" + JSON.stringify(result.pltProbe) : "") + ")");
      }

      // A clean return means this thread's entry function is done, so it is
      // exiting. Run the same exit cleanup the scheduler does, unless the
      // caller asked for a persistent thread (e.g. a JNI native callback that
      // must stay alive after returning to Java).
      if (ctx && ctx.status !== THREAD_TERMINATED) {
        if (noTerminateOnReturn) {
          ctx.status = "idle";
          ctx.started = false;
        } else {
          if (typeof onThreadExit === "function") { try { onThreadExit(ctx.threadId); } catch {} }
          ctx.status = THREAD_TERMINATED;
        }
      }
      if (ctx) currentThread = null;
      invocationCount++;
      return Object.freeze({
        x0: readRegister(0),
        x1: readRegister(1),
        pc: result.nextPc,
        entrypoint: pc,
        batch: result.batch ?? null,
        dispatches: result.dispatches,
        invocation: invocationCount
      });
    } finally {
      invocationActive = false;
    }
  }

  function readRegisterForThread(ctx, offset) {
    try { return new DataView(memory.buffer).getBigUint64(ctx.statePointer + offset, true); } catch { return 0n; }
  }

  async function runScheduler(options = {}) {
    const maxTimeSlice = options.timeSlice ?? timeSlice;
    const maxTotalDispatches = options.maxTotalDispatches;
    const onDispatch = options.onDispatch ?? null;
    // High-frequency step events allocate one object per guest dispatch; callers
    // that only watch rare diagnostics can turn them off.
    const stepEvents = options.stepEvents ?? true;
    let totalDispatches = 0;
    if (LC_ENV.LC_SCHED_TRACE) console.warn("[sched] enter ready=" + readyQueue.length + " blocked=" + blockedThreads.size + " budget=" + maxTotalDispatches);
    schedulerRunning = true;
    try {
      let __schedIters = 0;
      let lastBatchKey = null;
      let dispatchesSinceYield = 0;
      const YIELD_INTERVAL = 2000;
      while (readyQueue.length > 0) {
        const threadId = readyQueue.shift();
        if (LC_ENV.LC_SCHED_TRACE && (++__schedIters & 0x3f) === 0) console.warn("[sched-iter] " + __schedIters + " ready=" + readyQueue.length + " tid=" + threadId);
        const ctx = threads.get(threadId);
        if (!ctx || ctx.status !== THREAD_READY) continue;
        statePointer = ctx.statePointer;

        ctx.status = THREAD_RUNNING;
        currentThread = ctx;
        clearYield();
        if (LC_ENV.LC_SCHED_TRACE) console.warn("[sched-start] tid=" + threadId + " pc=0x" + BigInt(readRegisterForThread(ctx, PC_OFFSET)).toString(16) + " sp=0x" + BigInt(readRegisterForThread(ctx, SP_OFFSET)).toString(16));
        let result;
        // Guest imports read TPIDR_EL0 through the mapper, so point it at the
        // thread that is about to run before dispatching its code.
        if (typeof mapper.setTpidrEl0 === "function" && ctx.tp !== undefined) {
          const own = BigInt(readRegisterForThread(ctx, TPIDR_EL0_OFFSET));
          mapper.setTpidrEl0(own !== 0n ? own : BigInt(ctx.tp ?? 0n));
        }
        try {
          if (!ctx.initialized && ctx.entryPoint) {
            // First run of a spawned thread - initialize state
            const regs = view();
            new Uint8Array(memory.buffer, ctx.statePointer, STATE_BYTES).fill(0);
            regs.setBigUint64(ctx.statePointer + SP_OFFSET, ctx.stackPointer, true);
            regs.setBigUint64(ctx.statePointer + PC_OFFSET, ctx.entryPoint, true);
            // A thread entry function receives its start routine argument in x0.
            regs.setBigUint64(ctx.statePointer, BigInt.asUintN(64, ctx.arg ?? 0n), true);
            regs.setBigUint64(ctx.statePointer + 30 * 8, 0xfffffffffffffff0n, true);
            regs.setBigUint64(ctx.statePointer + NZCV_OFFSET, 0n, true);
            regs.setBigUint64(ctx.statePointer + GUEST_MEMORY_BASE_OFFSET, linearBase, true);
            regs.setBigUint64(ctx.statePointer + CALL_STATUS_OFFSET, 0n, true);
            regs.setBigUint64(ctx.statePointer + TPIDR_EL0_OFFSET, BigInt(ctx.tp ?? 0n), true);
            if (typeof mapper.setTpidrEl0 === "function") mapper.setTpidrEl0(BigInt(ctx.tp ?? 0n));
            regs.setBigUint64(ctx.statePointer + EXCLUSIVE_ADDRESS_OFFSET, 0n, true);
            regs.setBigUint64(ctx.statePointer + EXCLUSIVE_SIZE_OFFSET, 0n, true);
            ctx.initialized = true;
          }
          result = await dispatcher.run(ctx.statePointer, {
            imports,
            threadId: ctx.threadId,
            createGuestContext: () => createGuestContext({ threadId: ctx.threadId, statePointer: ctx.statePointer }),
            maxDispatches: maxTimeSlice,
            yieldOnTimeSlice: true,
            guestToOffset: (addr, size = 1) => mapper.guestToOffset(addr, size),
            onDispatch,
            stepEvents,
            shouldYield: () => {
              if (++dispatchesSinceYield >= YIELD_INTERVAL) {
                dispatchesSinceYield = 0;
                return true;
              }
              return yieldRequested;
            },
            initialCallStack: ctx.callStack
          });
        } catch (error) {
          // A faulting guest thread must not abort the whole scheduler.
          console.warn("[scheduler] thread " + ctx.threadId + " faulted at pc=0x"
            + BigInt(readRegisterForThread(ctx, PC_OFFSET)).toString(16)
            + " lr=0x" + BigInt(readRegisterForThread(ctx, 30 * 8)).toString(16)
            + " x0=0x" + BigInt(readRegisterForThread(ctx, 0)).toString(16)
            + " sp=0x" + BigInt(readRegisterForThread(ctx, SP_OFFSET)).toString(16)
            + " entry=0x" + BigInt(ctx.entryPoint ?? 0n).toString(16) + ": " + (error?.message ?? error)
            + (ctx.callStack && ctx.callStack.length ? " callStack=" + ctx.callStack.slice(-12).map(v => { try { return "0x" + BigInt(v?.returnSite ?? v?.returnAddress ?? v?.pc ?? v).toString(16) + (LC_ENV.LC_FAULT_STACK && v?.savedRegs ? "[" + v.savedRegs.map((r,i) => "x" + (19+i) + "=0x" + BigInt(r).toString(16)).join(" ") + "]" : ""); } catch { return String(v && typeof v === "object" ? Object.keys(v).join("|") : v); } }).join(",") : "")
            + (LC_ENV.LC_FAULT_STACK ? "\n" + (error?.stack ?? "") : ""));
          terminateThread(ctx.threadId, 0n);
          currentThread = null;
          continue;
        }

        // Yield between WASM batches and periodically within a batch so that
        // blocked guest threads (e.g. thread 1 in pthread_cond_wait) can be
        // unblocked by host signals and receive CPU time. Prevents a spinning
        // pure-WASM thread from monopolizing the scheduler and starving peers.
        const batchInfo = result.batch;
        const batchKey = batchInfo != null ? (typeof batchInfo === "object" ? batchInfo.index : batchInfo) : null;
        if (lastBatchKey !== null && batchKey != null && batchKey !== lastBatchKey) {
          await Promise.resolve();
        }
        lastBatchKey = batchKey;
        dispatchesSinceYield += result.dispatches;
        if (dispatchesSinceYield >= YIELD_INTERVAL) {
          dispatchesSinceYield = 0;
          await Promise.resolve();
        }

        // The dispatcher owns the shadow call stack; a thread that stops mid-loop
        // (time slice, stall, yield) must carry it back or the resume starts at
        // depth 0 and the guest's first `ret` terminates the thread early.
        if (LC_ENV.LC_SCHED_TRACE) console.warn("[sched] tid=" + ctx.threadId + " reason=" + result.reason + " returned=" + result.returned + " disp=" + result.dispatches + " pc=0x" + BigInt(result.pc ?? 0n).toString(16));
        if (Array.isArray(result.callStack)) ctx.callStack = result.callStack;
        totalDispatches += result.dispatches;
        if (!result.returned && maxTotalDispatches !== undefined && totalDispatches >= maxTotalDispatches) {
          // Put current thread back and stop
          if (ctx.status === THREAD_RUNNING) {
            ctx.status = THREAD_READY;
            readyQueue.push(threadId);
          }
          break;
        }

        if (result.reason === "thread-yield") {
          // A guest yield is either a wait (the import handler already blocked
          // the thread) or a voluntary reschedule (e.g. pthread_create, which
          // must let the newly queued thread run before the caller spins on
          // its state word). Only the former stays blocked.
          if (ctx.status === THREAD_BLOCKED) {
            // already in blockedThreads via blockThread()
          } else {
            ctx.status = THREAD_READY;
            readyQueue.push(threadId);
          }
        } else if (result.reason === "dispatch-budget") {
          // Time slice expired - requeue
          ctx.status = THREAD_READY;
          readyQueue.push(threadId);
        } else if (result.returned) {
          // Thread finished
          if (ctx.returnToHost) {
            ctx.status = "idle";
            ctx.started = false;
            ctx.callStack = [];
            currentThread = null;
            break;
          } else if (persistentThreads.has(ctx.threadId)) {
            // Persistent thread (e.g. main thread running JNI callbacks):
            // re-enter at the entry point instead of terminating.
            const entryPC = ctx.reentryAddress ?? ctx.entryPoint ?? 0n;
            if (entryPC !== 0n) {
              const regs = view();
              regs.setBigUint64(ctx.statePointer + PC_OFFSET, entryPC, true);
              ctx.status = THREAD_READY;
              if (!readyQueue.includes(ctx.threadId)) readyQueue.push(ctx.threadId);
              console.log("[sched] persistent-reenter tid=" + ctx.threadId + " pc=0x" + entryPC.toString(16) + " reentryAddr=0x" + (ctx.reentryAddress ?? 0n).toString(16) + " entryPoint=0x" + (ctx.entryPoint ?? 0n).toString(16));
            } else {
              console.log("[sched] persistent-but-no-entryPC tid=" + ctx.threadId + " reentryAddr=0x" + (ctx.reentryAddress ?? 0n).toString(16) + " entryPoint=0x" + (ctx.entryPoint ?? 0n).toString(16));
              terminateThread(ctx.threadId, result.x0 ?? 0n);
            }
          } else {
            console.log("[sched] not-persistent tid=" + ctx.threadId + " returning x0=" + (result.x0 ?? 0n));
            terminateThread(ctx.threadId, result.x0 ?? 0n);
          }
        } else {
          // Unexpected - block for safety
          if (LC_ENV.LC_BLOCK_DEBUG) console.warn("[sched] unexpected-block tid=" + ctx.threadId + " reason=" + result.reason + " pc=0x" + BigInt(result.pc ?? 0n).toString(16) + " lr=0x" + BigInt(readRegisterForThread(ctx, 30 * 8)).toString(16) + " x0=0x" + BigInt(readRegisterForThread(ctx, 0)).toString(16) + " callDepth=" + result.callDepth + " disp=" + result.dispatches);
          ctx.status = THREAD_BLOCKED;
        }

        currentThread = null;
      }
    } finally {
      schedulerRunning = false;
    }
    if (LC_ENV.LC_SCHED_TRACE) console.warn("[sched] exit total=" + totalDispatches + " ready=" + readyQueue.length);
    return { totalDispatches, threadsRemaining: readyQueue.length + blockedThreads.size };
  }

  async function callGuestFunction(address, args = [], targetThreadId = null) {
    assertOpen();
    if (!Array.isArray(args) || args.length > 8) {
      throw new RangeError("Guest call accepts at most eight integer arguments (x0-x7)");
    }
    // Use the current thread's state area (not the stale closure statePointer)
    // so host-driven guest calls never clobber a suspended thread's registers.
    const targetCtx = targetThreadId != null ? threads.get(targetThreadId) : currentThread;
    const targetSP = targetCtx?.statePointer ?? statePointer;
    const callThreadId = targetCtx?.threadId ?? (targetThreadId == null ? 1 : Number(targetThreadId));
    const pc = asUint64(address, "Guest entrypoint");
    const dv = new DataView(memory.buffer);
    const state = new Uint8Array(memory.buffer, targetSP, STATE_BYTES);
    const snapshot = state.slice();
    try {
      for (let index = 0; index < 9; index++) dv.setBigUint64(targetSP + index * 8, 0n, true);
      for (let index = 0; index < args.length; index++) dv.setBigUint64(targetSP + index * 8, BigInt.asUintN(64, args[index]), true);
      dv.setBigUint64(targetSP + PC_OFFSET, pc, true);
      dv.setBigUint64(targetSP + 30 * 8, 0xfffffffffffffff0n, true);
      dv.setBigUint64(targetSP + CALL_STATUS_OFFSET, 0n, true);
      dv.setBigUint64(targetSP + EXCLUSIVE_ADDRESS_OFFSET, 0n, true);
      dv.setBigUint64(targetSP + EXCLUSIVE_SIZE_OFFSET, 0n, true);
      const result = await dispatcher.run(targetSP, {
        imports,
        createGuestContext: () => createGuestContext({ statePointer: targetSP, threadId: callThreadId }),
        threadId: callThreadId,
        maxDispatches: maxGuestDispatches,
        guestToOffset: (addr, size = 1) => mapper.guestToOffset(addr, size)
      });
      if (!result.returned) {
        const lastBatch = result.lastBatch ? (result.lastBatch.file || (result.lastBatch.start + "-" + result.lastBatch.end)) : null;
        const lastPc = result.lastPc != null ? "0x" + BigInt(result.lastPc).toString(16) : null;
        const probe = result.pltProbe ? ", pltProbe=" + JSON.stringify(result.pltProbe) : "";
        throw new RangeError("Guest call did not return cleanly (reason=" + result.reason
          + ", pc=0x" + BigInt(result.pc).toString(16)
          + ", dispatches=" + result.dispatches + ", callDepth=" + result.callDepth
          + ", lastPc=" + lastPc + ", lastBatch=" + lastBatch + probe + ")");
      }
      return Object.freeze({
        x0: dv.getBigUint64(targetSP + 0 * 8, true),
        x1: dv.getBigUint64(targetSP + 1 * 8, true),
        pc: result.nextPc,
        entrypoint: pc,
        batch: result.batch ?? null,
        dispatches: result.dispatches
      });
    } finally {
      state.set(snapshot);
    }
  }

  async function initialize(options = {}) {
    assertOpen();
    if (!librarySet) throw new Error("No linked ELF library set was supplied; constructors cannot be run");
    if (initialized || initializationFailed) throw new Error("Guest library initialization has already been attempted");
    if (finalized) throw new Error("Guest runtime has already been finalized");
    const tolerateErrors = options?.tolerateErrors !== false;
    const skipInitAddresses = new Set((options?.skipInitAddresses ?? []).map(v => asUint64(v, "skipInitAddress")));
    const maxDispatchesPerInit = options?.maxDispatchesPerInit;
    const yieldOnInitBudget = options?.yieldOnInitBudget === true;
    const stubFailedInitializers = options?.stubFailedInitializers === true;
    const logInitDiagnostics = options?.logInitDiagnostics !== false;
    const maxConstructors = options?.maxConstructors;
    let constructorCount = 0;
    let initArrayCount = 0;
    const errors = [];
    try {
      for (const library of librarySet.initializationOrder) {
        if (library.external) continue;
        if (maxConstructors !== undefined && constructorCount >= maxConstructors) break;
        const runOne = async (address, kind) => {
          if (maxConstructors !== undefined && constructorCount >= maxConstructors) return;
          constructorCount++;
          if (kind === "init_array") initArrayCount++;
          const addr = BigInt(address);
          if (skipInitAddresses.has(addr)) {
            const msg = "skipped by option";
            errors.push({ library: library.name || library.path || null, kind, address: "0x" + addr.toString(16), message: msg, skipped: true });
            if (logInitDiagnostics && typeof console !== "undefined" && console.warn) {
              console.warn("[guest-init] skipped " + kind + " for " + (library.name || library.path || "library") + " @0x" + addr.toString(16));
            }
            return;
          }
          try {
            if (maxDispatchesPerInit === undefined) await invokeGuest(address);
            else await invokeGuest(address, { maxDispatches: maxDispatchesPerInit, yieldOnBudget: yieldOnInitBudget });
          } catch (error) {
            const msg = error?.message || String(error);
            if (!tolerateErrors) throw error;
            let stubbed = false;
            let stubError = null;
            if (stubFailedInitializers) {
              try {
                dispatcher.registerFunctionOverride(addr, ctx => ctx.setX(0, 0n));
                await invokeGuest(address, { maxDispatches: 64, yieldOnBudget: false });
                stubbed = true;
              } catch (failure) {
                stubError = failure?.message || String(failure);
              }
            }
            errors.push({ library: library.name || library.path || null, kind,
              address: "0x" + BigInt(address).toString(16), message: msg,
              stubbed, ...(stubError ? { stubError } : {}) });
            if (logInitDiagnostics && stubbed && typeof console !== "undefined" && console.warn) {
              console.warn("[guest-init] stubbed " + kind + " after failure for "
                + (library.name || library.path || "library") + " @0x"
                + BigInt(address).toString(16) + ": " + msg);
            } else if (logInitDiagnostics && typeof console !== "undefined" && console.warn) {
              console.warn("[guest-init] tolerated " + kind + " failure for " + (library.name || library.path || "library") + " @0x" + BigInt(address).toString(16) + ": " + msg + (LC_ENV.LC_FAULT_STACK ? "\n" + (error?.stack ?? "") : ""));
              if (stubError) console.warn("[guest-init] failed to install no-op stub for "
                + (library.name || library.path || "library") + " @0x"
                + BigInt(address).toString(16) + ": " + stubError);
            }
          }
        };
        if (library.init !== null) {
          if (logInitDiagnostics && typeof console !== "undefined" && console.warn) console.warn("[guest-init] init " + (library.name || library.path || "library") + " @0x" + BigInt(library.init).toString(16));
          await runOne(library.init, "init");
          if (maxConstructors !== undefined && constructorCount >= maxConstructors) break;
        }
        for (const address of library.initArray) {
          if (logInitDiagnostics && typeof console !== "undefined" && console.warn) console.warn("[guest-init] init_array " + (library.name || library.path || "library") + " @0x" + BigInt(address).toString(16));
          await runOne(address, "init_array");
          if (maxConstructors !== undefined && constructorCount >= maxConstructors) break;
        }
        if (maxConstructors !== undefined && constructorCount >= maxConstructors) break;
      }
      initialized = true;
      return { ok: true, errors, constructorCount, initArrayCount };
    } catch (error) {
      // Constructors are not safely restartable after partial execution.
      initializationFailed = true;
      error.initErrors = errors;
      throw error;
    }
  }

  async function finalize() {
    assertOpen();
    if (!librarySet || !initialized) {
      throw new Error("Guest finalization requires a successfully initialized ELF library set");
    }
    if (finalized) throw new Error("Guest library finalizers have already run");
    for (const library of librarySet.finalizationOrder) {
      if (library.external) continue;
      for (const address of library.finiArray.slice().reverse()) await invokeGuest(address);
      if (library.fini !== null) await invokeGuest(library.fini);
    }
    finalized = true;
    return true;
  }

  function registerFallbackImports(onCall = null) {
    assertOpen();
    let registered = 0;
    const names = [];
    const fallback = (stub, guestAddress) => async context => {
      if (typeof onCall === "function") onCall(stub, guestAddress, context);
      context?.setX?.(0, 0n);
      return 0n;
    };
    for (const [guestAddress, stub] of declaredStubs) {
      if (imports.has(guestAddress)) continue;
      const name = stub?.name ?? stub?.symbol ?? ("stub@" + guestAddress.toString(16));
      imports.set(guestAddress, fallback(stub, guestAddress));
      importNames.set(guestAddress, name);
      registered++;
      names.push(name);
    }
    if (LC_ENV.LC_LIST_FALLBACK) console.error('FALLBACK_NAMES=' + names.join(','));
    return Object.freeze({ registered, names: Object.freeze(names) });
  }

  return Object.freeze({
    memory,
    guestMemory: mapper,
    stateGuestAddress,
    statePointer,
    guestMemoryBase: linearBase,
    imports,
    importNames,
    activeThreadContext,
    getTpidrEl0: () => activeThreadPointer ?? mapper.getTpidrEl0?.() ?? 0n,
    get stack() { return stack; },
    invokeGuest,
    callGuestFunction,
    callGuestFunctionAsync: callGuestFunction,
    registerImport,
    registerRuntimeImport,
    registerFallbackImports,
    registerFunctionOverride: (address, handler) => dispatcher.registerFunctionOverride(address, handler),
    initialize,
    finalize,
    readRegister,
    writeRegister,
    stats() {
      return Object.freeze({
        invocations: invocationCount,
        nestedInvocationDepth,
        initialized,
        finalized,
        closed,
        registeredImports: imports.size,
        declaredImportStubs: declaredStubs.size,
        dispatcher: dispatcher.stats(),
        threads: threads.size,
        readyQueue: readyQueue.length,
        blockedThreads: blockedThreads.size,
        currentThread: currentThread?.threadId ?? null
      });
    },
    spawnThread,
    markThreadPersistent,
    runScheduler,
    isSchedulerRunning: () => schedulerRunning,
    requestYield,
    blockThread,
    unblockThread,
    markPersistent,
    getCurrentThread: () => currentThread?.threadId ?? null,
    getThreads: () => new Map(threads),
    // Read a thread's live register straight out of its state area (a linear-memory
    // offset, not a guest address), so diagnostics can report pc/sp without the guest.
    readThreadRegister: (threadId, index) => {
      const t = threads.get(threadId);
      if (!t) return null;
      const base = index === "pc" ? PC_OFFSET : index === "sp" ? SP_OFFSET : index * 8;
      return readRegisterForThread(t, base);
    },
    // Write a live register into a (blocked) thread's state area, used to set an
    // import's return value when the wake happens after the import already yielded.
    writeThreadRegister: (threadId, index, value) => {
      const t = threads.get(threadId);
      if (!t) return false;
      try { new DataView(memory.buffer).setBigUint64(t.statePointer + index * 8, BigInt.asUintN(64, BigInt(value)), true); return true; } catch { return false; }
    },
    getReadyQueue: () => [...readyQueue],
    close() {
      if (invocationActive) throw new Error("Cannot close the runtime during guest execution");
      if (closed) return false;
      dispatcher.clear();
      closed = true;
      return true;
    }
  });
}
