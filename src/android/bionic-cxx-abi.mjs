/**
 * Bionic-compatible subset of the Itanium C++ ABI used by Android shared libraries.
 *
 * Destructor callbacks are retained per DSO and invoked in reverse registration
 * order by __cxa_finalize. Guard words use shared-memory atomics; recursive
 * initialization on the same guest thread is reported instead of silently
 * pretending the static object was initialized.
 */

const EINVAL = 22;
const ENOTSUP = 95;
const MAX_ATEXIT = 65536;
const GUARD_INITIALIZED = 1;
const GUARD_IN_PROGRESS = 0x100;

// Itanium C++ ABI exception tracking. Exception objects are keyed by guest
// pointer; handlerCount tracks active catches; rethrown marks rethrow state.
// State is created per registerBionicCxxAbiImports call to avoid cross-test leakage.
function createCxxExceptionState() {
  const cxaExceptions = new Map();
  const cxaCaughtExceptions = [];
  return { cxaExceptions, cxaCaughtExceptions };
}

function threadId(guest) {
  const id = Number(guest.activeThreadContext?.threadId ?? 1);
  if (!Number.isSafeInteger(id) || id < 1) throw new RangeError("Invalid C++ ABI guest thread ID");
  return id;
}

function guardWord(guest, pointer) {
  if (pointer === 0n || (pointer & 7n) !== 0n) throw new RangeError("C++ guard pointer must be nonzero and 8-byte aligned");
  if (!(guest.memory instanceof WebAssembly.Memory)
      || !(guest.memory.buffer instanceof SharedArrayBuffer)
      || typeof guest.guestOffset !== "function") {
    throw new RangeError("C++ guard requires shared WebAssembly memory");
  }
  const offset = guest.guestOffset(pointer, 8);
  if ((offset & 7) !== 0) throw new RangeError("C++ guard storage is not 8-byte aligned");
  return new Int32Array(guest.memory.buffer, offset, 2);
}

export function registerBionicCxxAbiImports(runtime, importStubs) {
  if (!runtime || typeof runtime.registerImport !== "function" || !Array.isArray(importStubs)) {
    throw new TypeError("A guest runtime and C++ ABI import stubs are required");
  }

  const destructors = [];
  const threadDestructors = new Map();
  const guardOwners = new Map();
  const registered = [], unhandled = [], seen = new Set();
  const { cxaExceptions, cxaCaughtExceptions } = createCxxExceptionState();

  const handlers = {
    __cxa_atexit(guest) {
      const destructor = guest.getX(0), argument = guest.getX(1), dso = guest.getX(2);
      if (destructor === 0n || destructors.length >= MAX_ATEXIT) {
        guest.setX(0, BigInt(EINVAL));
        return;
      }
      destructors.push({ destructor, argument, dso, called: false });
      guest.setX(0, 0n);
    },

    async __cxa_finalize(guest) {
      const dso = guest.getX(0);
      for (let index = destructors.length - 1; index >= 0; index--) {
        const entry = destructors[index];
        if (entry.called || (dso !== 0n && entry.dso !== dso)) continue;
        entry.called = true;
        await guest.callGuestFunction(entry.destructor, [entry.argument]);
      }
      guest.setX(0, 0n);
    },

    async __cxa_guard_acquire(guest) {
      const pointer = guest.getX(0);
      let words;
      try { words = guardWord(guest, pointer); }
      catch { guest.setX(0, BigInt(EINVAL)); return; }
      const key = pointer.toString(), tid = threadId(guest);
      for (;;) {
        const state = Atomics.load(words, 0);
        if ((state & GUARD_INITIALIZED) !== 0) {
          guest.setX(0, 0n);
          return;
        }
        if ((state & GUARD_IN_PROGRESS) !== 0) {
          if (guardOwners.get(key) === tid) {
            throw new Error("Recursive C++ static initialization detected at 0x" + pointer.toString(16));
          }
          if (typeof Atomics.waitAsync !== "function") {
            guest.setX(0, BigInt(ENOTSUP));
            return;
          }
          const waiting = Atomics.waitAsync(words, 0, state);
          if (waiting.async) await waiting.value;
          continue;
        }
        if (Atomics.compareExchange(words, 0, state, state | GUARD_IN_PROGRESS) === state) {
          guardOwners.set(key, tid);
          guest.setX(0, 1n);
          return;
        }
      }
    },

    __cxa_guard_release(guest) {
      const pointer = guest.getX(0), key = pointer.toString();
      const words = guardWord(guest, pointer);
      const owner = guardOwners.get(key);
      if (owner !== undefined && owner !== threadId(guest)) {
        throw new Error("C++ guard released by a different guest thread");
      }
      Atomics.store(words, 0, (Atomics.load(words, 0) & ~GUARD_IN_PROGRESS) | GUARD_INITIALIZED);
      guardOwners.delete(key);
      Atomics.notify(words, 0);
      guest.setX(0, 0n);
    },

    __cxa_guard_abort(guest) {
      const pointer = guest.getX(0), key = pointer.toString();
      const words = guardWord(guest, pointer);
      const owner = guardOwners.get(key);
      if (owner !== undefined && owner !== threadId(guest)) {
        throw new Error("C++ guard aborted by a different guest thread");
      }
      Atomics.store(words, 0, Atomics.load(words, 0) & ~GUARD_IN_PROGRESS);
      guardOwners.delete(key);
      Atomics.notify(words, 0);
      guest.setX(0, 0n);
    },

    __cxa_thread_atexit(guest) { return registerThreadDestructor(guest); },
    __cxa_thread_atexit_impl(guest) { return registerThreadDestructor(guest); },

    __cxa_pure_virtual() {
      throw new Error("C++ pure virtual function was invoked");
    },
    __cxa_deleted_virtual() {
      throw new Error("C++ deleted virtual function was invoked");
    },

    __cxa_throw(guest) {
      const object = guest.getX(0), typeInfo = guest.getX(1), destructor = guest.getX(2);
      if (object === 0n || typeInfo === 0n) {
        throw new Error("__cxa_throw: invalid exception object or type_info");
      }
      cxaExceptions.set(object, { typeInfo, destructor, handlerCount: 0, rethrown: false });
      const err = new Error("C++ exception thrown");
      err.__eaglerockCxxException = true;
      err.exceptionObject = object;
      err.typeInfo = typeInfo;
      err.destructor = destructor;
      throw err;
    },

    __cxa_begin_catch(guest) {
      const unwindHeader = guest.getX(0);
      for (const [object, info] of cxaExceptions) {
        if (!info.rethrown && info.handlerCount === 0) {
          info.handlerCount++;
          info.rethrown = false;
          cxaCaughtExceptions.push({ object, unwindHeader });
          guest.setX(0, object);
          return;
        }
      }
      throw new Error("__cxa_begin_catch: no matching exception");
    },

    __cxa_end_catch(guest) {
      const caught = cxaCaughtExceptions.pop();
      if (!caught) throw new Error("__cxa_end_catch: no exception caught");
      const info = cxaExceptions.get(caught.object);
      if (!info || info.handlerCount < 1) throw new Error("__cxa_end_catch: corrupt handler count");
      info.handlerCount--;
      if (info.handlerCount === 0) cxaExceptions.delete(caught.object);
      guest.setX(0, 0n);
    },

    __cxa_rethrow(guest) {
      const caught = cxaCaughtExceptions.pop();
      if (!caught) {
        return { continue: true };
      }
      const info = cxaExceptions.get(caught.object);
      if (!info || info.handlerCount < 1) {
        return { continue: true };
      }
      info.rethrown = true;
      const err = new Error("C++ exception rethrown");
      err.__eaglerockCxxException = true;
      err.exceptionObject = caught.object;
      err.typeInfo = info.typeInfo;
      err.destructor = info.destructor;
      throw err;
    },

    __cxa_allocate_exception(guest) {
      const size = Number(guest.getX(0));
      if (!Number.isSafeInteger(size) || size <= 0 || size > 16 * 1024 * 1024) {
        throw new Error("__cxa_allocate_exception: invalid size");
      }
      let ptr;
      try { ptr = guest.allocateRuntime ? guest.allocateRuntime(size, 16, "cxa-exception") : null; }
      catch { ptr = null; }
      if (!ptr) throw new Error("__cxa_allocate_exception: allocation failed");
      const key = BigInt(ptr);
      cxaExceptions.set(key, { typeInfo: 0n, destructor: 0n, handlerCount: 0, rethrown: false });
      guest.setX(0, key);
    },

    __cxa_free_exception(guest) {
      const object = guest.getX(0);
      cxaExceptions.delete(object);
      guest.setX(0, 0n);
    },

    async _Unwind_RaiseException(guest) {
      const object = guest.getX(0);
      const info = cxaExceptions.get(object);
      if (!info || info.typeInfo === 0n) {
        throw new Error("_Unwind_RaiseException: unknown or uninitialized exception");
      }
      const err = new Error("C++ unwind exception");
      err.__eaglerockCxxException = true;
      err.exceptionObject = object;
      err.typeInfo = info.typeInfo;
      err.destructor = info.destructor;
      throw err;
    },

    _ZSt9terminatev(guest) {
      throw new Error("std::terminate called");
    }
  };

  // Function override handlers: continue to real batch implementation instead of throwing
  const overrideHandlers = {
    __cxa_throw(guest) {
      const object = guest.getX(0), typeInfo = guest.getX(1), destructor = guest.getX(2);
      if (object === 0n || typeInfo === 0n) {
        throw new Error("__cxa_throw: invalid exception object or type_info");
      }
      cxaExceptions.set(object, { typeInfo, destructor, handlerCount: 0, rethrown: false });
      return { continue: true };
    },

    __cxa_begin_catch(guest) {
      const unwindHeader = guest.getX(0);
      for (const [object, info] of cxaExceptions) {
        if (!info.rethrown && info.handlerCount === 0) {
          info.handlerCount++;
          info.rethrown = false;
          cxaCaughtExceptions.push({ object, unwindHeader });
          guest.setX(0, object);
          return;
        }
      }
      return { continue: true };
    },

    __cxa_end_catch(guest) {
      const caught = cxaCaughtExceptions.pop();
      if (!caught) return { continue: true };
      const info = cxaExceptions.get(caught.object);
      if (!info || info.handlerCount < 1) return { continue: true };
      info.handlerCount--;
      if (info.handlerCount === 0) cxaExceptions.delete(caught.object);
      guest.setX(0, 0n);
    },

    __cxa_rethrow(guest) {
      const caught = cxaCaughtExceptions.pop();
      if (!caught) return { continue: true };
      const info = cxaExceptions.get(caught.object);
      if (!info || info.handlerCount < 1) return { continue: true };
      info.rethrown = true;
      const err = new Error("C++ exception rethrown");
      err.__eaglerockCxxException = true;
      err.exceptionObject = caught.object;
      err.typeInfo = info.typeInfo;
      err.destructor = info.destructor;
      throw err;
    },

    __cxa_allocate_exception(guest) {
      const size = Number(guest.getX(0));
      if (!Number.isSafeInteger(size) || size <= 0 || size > 16 * 1024 * 1024) {
        throw new Error("__cxa_allocate_exception: invalid size");
      }
      let ptr;
      try { ptr = guest.allocateRuntime ? guest.allocateRuntime(size, 16, "cxa-exception") : null; }
      catch { ptr = null; }
      if (!ptr) throw new Error("__cxa_allocate_exception: allocation failed");
      const key = BigInt(ptr);
      cxaExceptions.set(key, { typeInfo: 0n, destructor: 0n, handlerCount: 0, rethrown: false });
      guest.setX(0, key);
    },

    __cxa_free_exception(guest) {
      const object = guest.getX(0);
      cxaExceptions.delete(object);
      guest.setX(0, 0n);
    },

    async _Unwind_RaiseException(guest) {
      const object = guest.getX(0);
      const info = cxaExceptions.get(object);
      if (!info || info.typeInfo === 0n) {
        throw new Error("_Unwind_RaiseException: unknown or uninitialized exception");
      }
      const err = new Error("C++ unwind exception");
      err.__eaglerockCxxException = true;
      err.exceptionObject = object;
      err.typeInfo = info.typeInfo;
      err.destructor = info.destructor;
      throw err;
    },

    _ZSt9terminatev(guest) {
      // std::terminate never returns; override takes over completely
      return { continue: false };
    }
  };

  function registerThreadDestructor(guest) {
    const destructor = guest.getX(0), argument = guest.getX(1), dso = guest.getX(2);
    if (destructor === 0n) { guest.setX(0, BigInt(EINVAL)); return; }
    const tid = threadId(guest);
    let entries = threadDestructors.get(tid);
    if (!entries) { entries = []; threadDestructors.set(tid, entries); }
    if (entries.length >= MAX_ATEXIT) { guest.setX(0, BigInt(EINVAL)); return; }
    entries.push({ destructor, argument, dso, called: false });
    guest.setX(0, 0n);
  }

  async function finalizeAll(callGuestFunction) {
    if (typeof callGuestFunction !== "function") throw new TypeError("A guest-call callback is required to finalize C++ destructors");
    let count = 0;
    for (let index = destructors.length - 1; index >= 0; index--) {
      const entry = destructors[index];
      if (entry.called) continue;
      entry.called = true;
      await callGuestFunction(entry.destructor, [entry.argument]);
      count++;
    }
    return count;
  }

  async function cleanupThread(guest) {
    const tid = threadId(guest), entries = threadDestructors.get(tid) ?? [];
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      if (entry.called) continue;
      entry.called = true;
      await guest.callGuestFunction(entry.destructor, [entry.argument]);
    }
    threadDestructors.delete(tid);
    return entries.length;
  }

  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || stub.address === undefined) {
      throw new TypeError("Malformed C++ ABI import stub");
    }
    const address = BigInt(stub.address), key = address.toString(16) + ":" + stub.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const handler = handlers[stub.name];
    if (!handler) {
      unhandled.push({ name: stub.name, address: "0x" + address.toString(16) });
      continue;
    }
    runtime.registerImport(address, handler, stub.name);
    registered.push({ name: stub.name, address: "0x" + address.toString(16) });
  }

  /**
   * Register C++ exception handlers at addresses that lie inside translated
   * WASM batches (where registerImport is rejected due to overlap checks).
   * Uses registerFunctionOverride so the override takes priority over batch
   * execution. __cxa_throw and related libc++_shared.so functions commonly
   * fall into this category.
   */
  function registerCxxExceptionOverrides(overrideMap) {
    if (!overrideMap || typeof overrideMap !== "object") throw new TypeError("overrideMap must be an object");
    const ovRegistered = [], ovUnhandled = [];
    for (const [name, address] of Object.entries(overrideMap)) {
      const handler = overrideHandlers[name];
      if (!handler) { ovUnhandled.push({ name, address }); continue; }
      try {
        // Wrap import-stub handler (expects guest) for function-override ctx interface
        const wrapped = (ctx) => {
          const guest = {
            getX: (i) => ctx.getX(i),
            setX: (i, v) => ctx.setX(i, v),
            getSp: () => ctx.getSp(),
            // Stub out guest-only methods that exception handlers don't actually use
            allocateRuntime: (size, align, name) => { throw new Error("allocateRuntime not available in override"); },
            guestOffset: (addr, size) => Number(addr),
            memory: null,
            activeThreadContext: { threadId: 1n },
            callGuestFunction: async () => { throw new Error("callGuestFunction not available in override"); },
          };
          return handler(guest);
        };
        runtime.registerFunctionOverride(BigInt(address), wrapped);
        ovRegistered.push({ name, address });
      } catch (e) {
        ovUnhandled.push({ name, address, reason: String(e?.message ?? e) });
      }
    }
    return { registered: Object.freeze(ovRegistered), unhandled: Object.freeze(ovUnhandled) };
  }

  return Object.freeze({
    registered: Object.freeze(registered),
    unhandled: Object.freeze(unhandled),
    stats: () => Object.freeze({
      registeredDestructors: destructors.filter(entry => !entry.called).length,
      registeredThreadDestructors: [...threadDestructors.values()].reduce((sum, entries) => sum + entries.filter(entry => !entry.called).length, 0),
      initializedGuards: guardOwners.size,
      trackedExceptions: cxaExceptions.size,
      caughtExceptions: cxaCaughtExceptions.length
    }),
    cleanupThread,
    finalizeAll,
    registerCxxExceptionOverrides
  });
}
