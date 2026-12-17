const EBUSY = 16;
const ESRCH = 3;
const ERANGE = 34;
const EINVAL = 22;
const EPERM = 1;
const EDEADLK = 35;
const ENOTSUP = 95;

function setReturn(guest, value) {
  guest.setX(0, BigInt.asUintN(64, BigInt(value)));
}

function word(host, address) {
  if (!(host.memory instanceof WebAssembly.Memory)
      || !(host.memory.buffer instanceof SharedArrayBuffer)
      || typeof host.guestOffset !== "function") return null;
  const offset = host.guestOffset(address, 4);
  if ((offset & 3) !== 0) throw new RangeError("pthread synchronization word is not 4-byte aligned");
  return new Int32Array(host.memory.buffer, offset, 1);
}

function readU32(host, address) {
  const bytes = host.readGuest(address, 4);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
}

function writeU32(host, address, value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  host.writeGuest(address, bytes);
}

function threadId(guest) {
  const id = Number(guest.activeThreadContext?.threadId ?? 1);
  if (!Number.isSafeInteger(id) || id < 1 || id > 0x7fffffff) throw new RangeError("Invalid guest thread ID");
  return id;
}

function mutexMetadata(guest, pointer) {
  return { type: word(guest, pointer + 4n), recursion: word(guest, pointer + 8n) };
}

function mutexInit(guest, pointer, attributeMap, attributes = 0n) {
  if (pointer === 0n) return EINVAL;
  let type = 0;
  if (attributes !== 0n) {
    const entry = attributeMap.get(attributes);
    if (!entry) return EINVAL;
    type = entry.type;
  }
  try {
    const owner = word(guest, pointer);
    if (!owner) return ENOTSUP;
    const meta = mutexMetadata(guest, pointer);
    Atomics.store(owner, 0, 0);
    Atomics.store(meta.type, 0, type);
    Atomics.store(meta.recursion, 0, 0);
    return 0;
  } catch { return EINVAL; }
}

function mutexLock(guest, pointer, tryOnly = false) {
  if (pointer === 0n) return EINVAL;
  try {
    const owner = word(guest, pointer);
    if (!owner) return ENOTSUP;
    const meta = mutexMetadata(guest, pointer);
    const tid = threadId(guest);
    for (;;) {
      const observed = Atomics.compareExchange(owner, 0, 0, tid);
      if (observed === 0) {
        Atomics.store(meta.recursion, 0, 1);
        return 0;
      }
      if (observed === tid) {
        const type = Atomics.load(meta.type, 0);
        if (type === 2) return EDEADLK;
        Atomics.add(meta.recursion, 0, 1);
        return 0;
      }
      if (tryOnly) return EBUSY;
      // Atomics.wait blocks the calling agent. Never block the browser UI thread.
      if (typeof document !== "undefined") return ENOTSUP;
      Atomics.wait(owner, 0, observed);
    }
  } catch { return EINVAL; }
}

function mutexUnlock(guest, pointer) {
  if (pointer === 0n) return EINVAL;
  try {
    const owner = word(guest, pointer);
    if (!owner) return ENOTSUP;
    const meta = mutexMetadata(guest, pointer);
    const tid = threadId(guest);
    if (Atomics.load(owner, 0) !== tid) return EPERM;
    const depth = Atomics.load(meta.recursion, 0);
    if (depth > 1) {
      Atomics.sub(meta.recursion, 0, 1);
      return 0;
    }
    if (Atomics.compareExchange(owner, 0, tid, 0) !== tid) return EPERM;
    Atomics.store(meta.recursion, 0, 0);
    Atomics.notify(owner, 0, 1);
    return 0;
  } catch { return EINVAL; }
}

function spinLock(guest, pointer, tryOnly = false) {
  try {
    const state = word(guest, pointer);
    if (!state) return ENOTSUP;
    const tid = threadId(guest);
    for (;;) {
      const observed = Atomics.compareExchange(state, 0, 0, tid);
      if (observed === 0) return 0;
      if (observed === tid) return EDEADLK;
      if (tryOnly) return EBUSY;
      if (typeof document !== "undefined") return ENOTSUP;
      Atomics.wait(state, 0, observed);
    }
  } catch { return EINVAL; }
}

function spinUnlock(guest, pointer) {
  try {
    const state = word(guest, pointer);
    if (!state) return ENOTSUP;
    const tid = threadId(guest);
    if (Atomics.compareExchange(state, 0, tid, 0) !== tid) return EPERM;
    Atomics.notify(state, 0, 1);
    return 0;
  } catch { return EINVAL; }
}

function rwlock(guest, pointer, mode, tryOnly = false) {
  try {
    const state = word(guest, pointer);
    if (!state) return ENOTSUP;
    if (mode === "read") {
      for (;;) {
        const observed = Atomics.load(state, 0);
        if (observed >= 0 && observed < 0x7fffffff
            && Atomics.compareExchange(state, 0, observed, observed + 1) === observed) return 0;
        if (tryOnly) return EBUSY;
        if (typeof document !== "undefined") return ENOTSUP;
        Atomics.wait(state, 0, observed);
      }
    }
    if (mode === "write") {
      for (;;) {
        const observed = Atomics.compareExchange(state, 0, 0, -1);
        if (observed === 0) return 0;
        if (tryOnly) return EBUSY;
        if (typeof document !== "undefined") return ENOTSUP;
        Atomics.wait(state, 0, observed);
      }
    }
    for (;;) {
      const observed = Atomics.load(state, 0);
      if (observed === 0) return EPERM;
      const next = observed < 0 ? 0 : observed - 1;
      if (Atomics.compareExchange(state, 0, observed, next) === observed) {
        if (next === 0) Atomics.notify(state, 0);
        return 0;
      }
    }
  } catch { return EINVAL; }
}

/**
 * Explicit single-agent pthread synchronization subset. Shared-memory atomics
 * are ABI-visible and safe across Workers; blocking operations return ENOTSUP
 * on the browser UI thread rather than freezing it or pretending to schedule.
 */
export function registerBionicPthreadImports(runtime, importStubs) {
  if (runtime == null || typeof runtime.registerImport !== "function"
      || !(runtime.memory instanceof WebAssembly.Memory)
      || typeof runtime.guestMemory?.guestToOffset !== "function") {
    throw new TypeError("A shared-memory guest runtime is required");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");

  const attributes = new Map();
  const threadAttributes = new Map();
  const keys = new Map();
  const threadSpecific = new Map();
  const conditionWaiters = new Map();
  const conditionClocks = new Map();
  const threadNames = new Map([[1, "main"]]);
  let nextKey = 1;
  function valuesFor(guest) {
    const tid = threadId(guest);
    let values = threadSpecific.get(tid);
    if (!values) { values = new Map(); threadSpecific.set(tid, values); }
    return values;
  }
  const handlers = {
    pthread_attr_init(guest) {
      const pointer = guest.getX(0);
      if (!pointer) return setReturn(guest, EINVAL);
      threadAttributes.set(pointer, { detachState: 0, stackSize: 1024 * 1024, guardSize: 4096 });
      setReturn(guest, 0);
    },
    pthread_attr_destroy(guest) {
      setReturn(guest, threadAttributes.delete(guest.getX(0)) ? 0 : EINVAL);
    },
    pthread_attr_setdetachstate(guest) {
      const entry = threadAttributes.get(guest.getX(0)), value = Number(BigInt.asIntN(32, guest.getX(1)));
      if (!entry || ![0, 1].includes(value)) return setReturn(guest, EINVAL);
      entry.detachState = value; setReturn(guest, 0);
    },
    pthread_attr_getdetachstate(guest) {
      const entry = threadAttributes.get(guest.getX(0)), output = guest.getX(1);
      if (!entry || !output) return setReturn(guest, EINVAL);
      try { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setInt32(0, entry.detachState, true); guest.writeGuest(output, bytes); setReturn(guest, 0); }
      catch { setReturn(guest, EINVAL); }
    },
    pthread_attr_setstacksize(guest) {
      const entry = threadAttributes.get(guest.getX(0)), size = guest.getX(1);
      if (!entry || size < 16384n || size > BigInt(Number.MAX_SAFE_INTEGER)) return setReturn(guest, EINVAL);
      entry.stackSize = Number(size); setReturn(guest, 0);
    },
    pthread_attr_getstacksize(guest) {
      const entry = threadAttributes.get(guest.getX(0)), output = guest.getX(1);
      if (!entry || !output) return setReturn(guest, EINVAL);
      try { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setBigUint64(0, BigInt(entry.stackSize), true); guest.writeGuest(output, bytes); setReturn(guest, 0); }
      catch { setReturn(guest, EINVAL); }
    },
    pthread_attr_setguardsize(guest) {
      const entry = threadAttributes.get(guest.getX(0)), size = guest.getX(1);
      if (!entry || size > BigInt(Number.MAX_SAFE_INTEGER)) return setReturn(guest, EINVAL);
      entry.guardSize = Number(size); setReturn(guest, 0);
    },
    pthread_attr_getguardsize(guest) {
      const entry = threadAttributes.get(guest.getX(0)), output = guest.getX(1);
      if (!entry || !output) return setReturn(guest, EINVAL);
      try { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setBigUint64(0, BigInt(entry.guardSize), true); guest.writeGuest(output, bytes); setReturn(guest, 0); }
      catch { setReturn(guest, EINVAL); }
    },
    pthread_mutexattr_init(guest) {
      const pointer = guest.getX(0);
      if (!pointer) return setReturn(guest, EINVAL);
      attributes.set(pointer, { type: 0 });
      setReturn(guest, 0);
    },
    pthread_mutexattr_destroy(guest) {
      setReturn(guest, attributes.delete(guest.getX(0)) ? 0 : EINVAL);
    },
    pthread_mutexattr_settype(guest) {
      const entry = attributes.get(guest.getX(0));
      const type = Number(BigInt.asIntN(32, guest.getX(1)));
      if (!entry || ![0,1,2].includes(type)) return setReturn(guest, EINVAL);
      entry.type = type;
      setReturn(guest, 0);
    },
    pthread_mutex_init(guest) { setReturn(guest, mutexInit(guest, guest.getX(0), attributes, guest.getX(1))); },
    pthread_mutex_destroy(guest) {
      try {
        const pointer = guest.getX(0), owner = word(guest, pointer);
        if (!owner) return setReturn(guest, EINVAL);
        if (Atomics.load(owner, 0) !== 0) return setReturn(guest, EBUSY);
        const meta = mutexMetadata(guest, pointer);
        Atomics.store(meta.type, 0, 0);
        Atomics.store(meta.recursion, 0, 0);
        setReturn(guest, 0);
      } catch { setReturn(guest, EINVAL); }
    },
    pthread_mutex_lock(guest) { setReturn(guest, mutexLock(guest, guest.getX(0))); },
    pthread_mutex_trylock(guest) { setReturn(guest, mutexLock(guest, guest.getX(0), true)); },
    pthread_mutex_unlock(guest) { setReturn(guest, mutexUnlock(guest, guest.getX(0))); },
    pthread_rwlock_init(guest) {
      try { writeU32(guest, guest.getX(0), 0); setReturn(guest, 0); } catch { setReturn(guest, EINVAL); }
    },
    pthread_rwlock_destroy(guest) {
      try { setReturn(guest, readU32(guest, guest.getX(0)) === 0 ? 0 : EBUSY); } catch { setReturn(guest, EINVAL); }
    },
    pthread_rwlock_rdlock(guest) { setReturn(guest, rwlock(guest, guest.getX(0), "read")); },
    pthread_rwlock_tryrdlock(guest) { setReturn(guest, rwlock(guest, guest.getX(0), "read", true)); },
    pthread_rwlock_wrlock(guest) { setReturn(guest, rwlock(guest, guest.getX(0), "write")); },
    pthread_rwlock_trywrlock(guest) { setReturn(guest, rwlock(guest, guest.getX(0), "write", true)); },
    pthread_rwlock_unlock(guest) { setReturn(guest, rwlock(guest, guest.getX(0), "unlock")); },
    pthread_condattr_init(guest) {
      const pointer = guest.getX(0);
      if (!pointer) return setReturn(guest, EINVAL);
      try { guest.writeGuest(pointer, new Uint8Array(4)); } catch { return setReturn(guest, EINVAL); }
      setReturn(guest, 0);
    },
    pthread_condattr_destroy(guest) { setReturn(guest, 0); },
    pthread_condattr_setclock(guest) {
      const pointer = guest.getX(0);
      const clock = Number(BigInt.asIntN(32, guest.getX(1)));
      if (!pointer || (clock !== 0 && clock !== 1)) return setReturn(guest, EINVAL);
      try {
        const bytes = new DataView(new ArrayBuffer(4));
        bytes.setInt32(0, clock, true);
        guest.writeGuest(pointer, new Uint8Array(bytes.buffer));
      } catch { return setReturn(guest, EINVAL); }
      setReturn(guest, 0);
    },
    pthread_cond_init(guest) {
      try {
        const pointer = guest.getX(0), state = word(guest, pointer);
        if (!state) return setReturn(guest, EINVAL);
        let clock = 0;
        const attr = guest.getX(1);
        if (attr !== 0n) {
          try {
            const bytes = guest.readGuest(attr, 4);
            clock = new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true) === 1 ? 1 : 0;
          } catch { clock = 0; }
        }
        Atomics.store(state, 0, 0);
        conditionWaiters.set(pointer.toString(), 0);
        conditionClocks.set(pointer.toString(), clock);
        setReturn(guest, 0);
      } catch { setReturn(guest, EINVAL); }
    },
    pthread_cond_destroy(guest) {
      const pointer = guest.getX(0);
      if ((conditionWaiters.get(pointer.toString()) ?? 0) !== 0) return setReturn(guest, EBUSY);
      conditionWaiters.delete(pointer.toString());
      conditionClocks.delete(pointer.toString());
      setReturn(guest, 0);
    },
    pthread_cond_signal(guest) {
      try {
        const state = word(guest, guest.getX(0));
        if (!state) return setReturn(guest, EINVAL);
        Atomics.add(state, 0, 1);
        Atomics.notify(state, 0, 1);
        setReturn(guest, 0);
      } catch { setReturn(guest, EINVAL); }
    },
    pthread_cond_broadcast(guest) {
      try {
        const state = word(guest, guest.getX(0));
        if (!state) return setReturn(guest, EINVAL);
        Atomics.add(state, 0, 1);
        Atomics.notify(state, 0);
        setReturn(guest, 0);
      } catch { setReturn(guest, EINVAL); }
    },
    async pthread_cond_wait(guest) { await conditionWait(guest, false); },
    async pthread_cond_timedwait(guest) { await conditionWait(guest, true); },
    pthread_spin_init(guest) { try { writeU32(guest, guest.getX(0), 0); setReturn(guest, 0); } catch { setReturn(guest, EINVAL); } },
    pthread_spin_destroy(guest) {
      try { setReturn(guest, readU32(guest, guest.getX(0)) === 0 ? 0 : EBUSY); } catch { setReturn(guest, EINVAL); }
    },
    pthread_spin_lock(guest) { setReturn(guest, spinLock(guest, guest.getX(0))); },
    pthread_spin_trylock(guest) { setReturn(guest, spinLock(guest, guest.getX(0), true)); },
    pthread_spin_unlock(guest) { setReturn(guest, spinUnlock(guest, guest.getX(0))); },
    async pthread_once(guest) {
      const pointer = guest.getX(0), initializer = guest.getX(1);
      if (pointer === 0n || initializer === 0n) return setReturn(guest, EINVAL);
      try {
        const state = word(guest, pointer);
        if (!state) return setReturn(guest, ENOTSUP);
        const observed = Atomics.load(state, 0);
        if (observed === 2) return setReturn(guest, 0);
        if (observed === 1) {
          if (typeof Atomics.waitAsync !== "function") return setReturn(guest, ENOTSUP);
          const waiting = Atomics.waitAsync(state, 0, 1);
          if (waiting.async) await waiting.value;
          if (Atomics.load(state, 0) !== 2) return setReturn(guest, ENOTSUP);
          return setReturn(guest, 0);
        }
        if (observed !== 0) return setReturn(guest, EINVAL);
        if (Atomics.compareExchange(state, 0, 0, 1) !== 0) return handlers.pthread_once(guest);
        try {
          await guest.callGuestFunction(initializer, []);
          Atomics.store(state, 0, 2);
          Atomics.notify(state, 0);
          setReturn(guest, 0);
        } catch (error) {
          Atomics.store(state, 0, 0);
          Atomics.notify(state, 0);
          throw error;
        }
      } catch (error) {
        if (error?.errno) return setReturn(guest, error.errno);
        throw error;
      }
    },
    pthread_setname_np(guest) {
      const tid = Number(BigInt.asIntN(32, guest.getX(0)));
      const namePointer = guest.getX(1);
      if (tid !== threadId(guest) || namePointer === 0n) return setReturn(guest, EPERM);
      try {
        const bytes = [];
        for (let i = 0; i < 16; i++) {
          const byte = guest.readGuest(namePointer + BigInt(i), 1)[0];
          if (byte === 0) break;
          bytes.push(byte);
        }
        if (bytes.length === 16) return setReturn(guest, EINVAL);
        const name = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
        if (!name) return setReturn(guest, EINVAL);
        threadNames.set(tid, name);
        setReturn(guest, 0);
      } catch { setReturn(guest, EINVAL); }
    },
    pthread_getname_np(guest) {
      const tid = Number(BigInt.asIntN(32, guest.getX(0)));
      const output = guest.getX(1), capacity = Number(guest.getX(2));
      if (tid !== threadId(guest)) return setReturn(guest, ESRCH);
      if (output === 0n || !Number.isSafeInteger(capacity) || capacity < 1) return setReturn(guest, ERANGE);
      const encoded = new TextEncoder().encode((threadNames.get(tid) ?? "main") + "\0");
      if (encoded.length > capacity) return setReturn(guest, ERANGE);
      try { guest.writeGuest(output, encoded); setReturn(guest, 0); }
      catch { setReturn(guest, EINVAL); }
    },
    pthread_gettid_np(guest) { setReturn(guest, threadId(guest)); },
    pthread_key_create(guest) {
      const output = guest.getX(0);
      if (output === 0n) return setReturn(guest, EINVAL);
      if (nextKey > 1024) return setReturn(guest, 12);
      const key = nextKey++;
      keys.set(key, { destructor: guest.getX(1) });
      try {
        const bytes = new Uint8Array(4);
        new DataView(bytes.buffer).setUint32(0, key, true);
        guest.writeGuest(output, bytes);
        setReturn(guest, 0);
      } catch {
        keys.delete(key);
        setReturn(guest, EINVAL);
      }
    },
    pthread_key_delete(guest) {
      const key = Number(BigInt.asUintN(32, guest.getX(0)));
      if (!keys.delete(key)) return setReturn(guest, EINVAL);
      for (const values of threadSpecific.values()) values.delete(key);
      setReturn(guest, 0);
    },
    pthread_setspecific(guest) {
      const key = Number(BigInt.asUintN(32, guest.getX(0)));
      if (!keys.has(key)) return setReturn(guest, EINVAL);
      valuesFor(guest).set(key, guest.getX(1));
      setReturn(guest, 0);
    },
    pthread_getspecific(guest) {
      const key = Number(BigInt.asUintN(32, guest.getX(0)));
      if (!keys.has(key)) return setReturn(guest, 0);
      setReturn(guest, valuesFor(guest).get(key) ?? 0n);
    },
    pthread_self(guest) { setReturn(guest, guest.getTpidrEl0?.() ?? 1n); },
    pthread_equal(guest) { setReturn(guest, guest.getX(0) === guest.getX(1) ? 1 : 0); },
    sched_yield(guest) { setReturn(guest, 0); }
  };

  async function conditionWait(guest, timed) {
    const condition = guest.getX(0), mutex = guest.getX(1);
    try {
      if (typeof Atomics.waitAsync !== "function") return setReturn(guest, ENOTSUP);
      const conditionWord = word(guest, condition);
      const mutexWords = mutexMetadata(guest, mutex);
      if (Atomics.load(mutexWords.recursion, 0) > 1) return setReturn(guest, EINVAL);
      let timeout = Infinity;
      if (timed) {
        const pointer = guest.getX(2);
        if (pointer === 0n) return setReturn(guest, EINVAL);
        const bytes = guest.readGuest(pointer, 16);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const seconds = view.getBigInt64(0, true), nanoseconds = view.getBigInt64(8, true);
        if (seconds < 0n || nanoseconds < 0n || nanoseconds >= 1_000_000_000n) return setReturn(guest, EINVAL);
        const deadlineMs = Number(seconds) * 1000 + Number(nanoseconds) / 1_000_000;
        const clock = conditionClocks.get(condition.toString()) ?? 0;
        const nowMs = clock === 1 ? performance.now() : Date.now();
        timeout = Math.max(0, deadlineMs - nowMs);
      }
      const expected = Atomics.load(conditionWord, 0);
      const unlocked = mutexUnlock(guest, mutex);
      if (unlocked !== 0) return setReturn(guest, unlocked);
      const key = condition.toString();
      conditionWaiters.set(key, (conditionWaiters.get(key) ?? 0) + 1);
      let waitResult;
      try {
        const waiting = Atomics.waitAsync(conditionWord, 0, expected, timeout);
        waitResult = waiting.async ? await waiting.value : waiting.value;
      } finally {
        conditionWaiters.set(key, Math.max(0, (conditionWaiters.get(key) ?? 1) - 1));
      }
      const relock = mutexLock(guest, mutex);
      if (relock !== 0) return setReturn(guest, relock);
      setReturn(guest, timed && waitResult === "timed-out" ? 110 : 0);
    } catch {
      setReturn(guest, EINVAL);
    }
  }

  const registered = [], unhandled = [], seen = new Set();
  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || stub.address === undefined) throw new TypeError("Malformed pthread import stub");
    const address = BigInt(stub.address), key = address.toString(16) + ":" + stub.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const handler = handlers[stub.name];
    if (!handler) { unhandled.push({ name: stub.name, address: "0x" + address.toString(16) }); continue; }
    runtime.registerImport(address, handler, stub.name);
    registered.push({ name: stub.name, address: "0x" + address.toString(16) });
  }
  return Object.freeze({ registered: Object.freeze(registered), unhandled: Object.freeze(unhandled) });
}
