const DISPATCH_FORMAT = "eaglerrock-wasm-dispatch-v1";
const STATE_BYTES = 824;
const PC_OFFSET = 256;
const CALL_STATUS_OFFSET = 280;
const RETURN_SENTINEL = 0xfffffffffffffff0n;

function parseAddress(value, label) {
  let result;
  try { result = BigInt(value); } catch { throw new TypeError("Invalid " + label + " address: " + value); }
  if (result < 0n || result > 0xffffffffffffffffn) throw new RangeError(label + " address must be uint64");
  return result;
}

function validateManifest(manifest) {
  if (!manifest || manifest.format !== DISPATCH_FORMAT || manifest.sharedMemory !== true
      || !Array.isArray(manifest.batches) || manifest.batches.length === 0) {
    throw new TypeError("Unsupported EaglerRock WASM dispatch manifest");
  }
  let previousEnd = null;
  return manifest.batches.map((batch, index) => {
    if (!batch || typeof batch.file !== "string" || !batch.file || batch.file.startsWith("/")
        || batch.file.includes("\\") || batch.file.split("/").some(part => !part || part === "." || part === "..")) {
      throw new TypeError("Invalid WASM dispatch batch path at index " + index);
    }
    const start = parseAddress(batch.start, "batch start");
    const end = parseAddress(batch.end, "batch end");
    if (end <= start || (previousEnd !== null && start < previousEnd)
        || !Number.isSafeInteger(batch.functions) || batch.functions < 1) {
      throw new RangeError("WASM dispatch batches must be ordered, non-overlapping, and non-empty");
    }
    previousEnd = end;
    return { ...batch, start, end, index };
  });
}

/** Lazy shared-memory module loader and AArch64 BL/BLR/RET handoff dispatcher. */
export function createWasmFunctionDispatcher({
  memory,
  manifest,
  loadBytes,
  maxCachedBatches = 16
}) {
  if (!(memory instanceof WebAssembly.Memory) || !(memory.buffer instanceof SharedArrayBuffer)) {
    throw new TypeError("A shared WebAssembly.Memory is required");
  }
  if (typeof loadBytes !== "function") throw new TypeError("loadBytes must be a function");
  if (!Number.isSafeInteger(maxCachedBatches) || maxCachedBatches < 1 || maxCachedBatches > 1024) {
    throw new RangeError("maxCachedBatches must be an integer from 1 through 1024");
  }

  const batches = validateManifest(manifest);
  const cache = new Map();
  const inflight = new Map();
  const functionOverrides = new Map();
  let cacheHits = 0;
  let loads = 0;

  const findBatch = pc => {
    let low = 0, high = batches.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (batches[middle].start <= pc) low = middle + 1;
      else high = middle;
    }
    const candidate = batches[low - 1];
    return candidate && pc < candidate.end ? candidate : null;
  };

  const getInstance = async batch => {
    if (cache.has(batch.index)) {
      const instance = cache.get(batch.index);
      cache.delete(batch.index);
      cache.set(batch.index, instance);
      cacheHits++;
      return instance;
    }
    if (inflight.has(batch.index)) return inflight.get(batch.index);

    const pending = (async () => {
      const source = await loadBytes(batch.file);
      const bytes = source instanceof Uint8Array ? source
        : source instanceof ArrayBuffer ? new Uint8Array(source) : null;
      if (!bytes || bytes.length < 8) throw new TypeError("WASM loader returned invalid bytes for " + batch.file);
      const module = await WebAssembly.compile(bytes);
      const instance = await WebAssembly.instantiate(module, { env: { memory } });
      if (instance.exports.memory !== memory || typeof instance.exports.run !== "function") {
        throw new TypeError("WASM batch has an incompatible EaglerRock runtime ABI: " + batch.file);
      }
      cache.set(batch.index, instance);
      loads++;
      while (cache.size > maxCachedBatches) cache.delete(cache.keys().next().value);
      return instance;
    })();
    inflight.set(batch.index, pending);
    try { return await pending; }
    finally { inflight.delete(batch.index); }
  };

  function registerFunctionOverride(guestAddress, handler) {
    const addr = parseAddress(guestAddress, "function override");
    if (typeof handler !== "function") throw new TypeError("function override handler must be a function");
    functionOverrides.set(addr, handler);
    return () => { if (functionOverrides.get(addr) === handler) functionOverrides.delete(addr); };
  }

  async function run(statePointer, {
    imports = new Map(),
    createGuestContext = null,
    maxDispatches = 1,
    guestToOffset = null
  } = {}) {
    if (!Number.isSafeInteger(statePointer) || statePointer < 0
        || statePointer + STATE_BYTES > memory.buffer.byteLength) {
      throw new RangeError("Guest register-state block is outside shared WebAssembly memory");
    }
    if (!(imports instanceof Map)) throw new TypeError("imports must be a Map keyed by guest address");
    if (createGuestContext !== null && typeof createGuestContext !== "function") {
      throw new TypeError("createGuestContext must be a function");
    }
    if (!Number.isSafeInteger(maxDispatches) || maxDispatches < 1 || maxDispatches > 10_000_000) {
      throw new RangeError("maxDispatches must be an integer from 1 through 10000000");
    }

    const callStack = [];
    let dispatches = 0;
    let executed = false;
    let lastBatch = null;
    let lastPc = null;
    const view = () => new DataView(memory.buffer);
    const getX = index => view().getBigUint64(statePointer + index * 8, true);
    const setX = (index, value) => view().setBigUint64(statePointer + index * 8, BigInt.asUintN(64, BigInt(value)), true);
    const getPc = () => view().getBigUint64(statePointer + PC_OFFSET, true);
    const setPc = value => view().setBigUint64(statePointer + PC_OFFSET, BigInt.asUintN(64, BigInt(value)), true);
    const setStatus = value => view().setBigUint64(statePointer + CALL_STATUS_OFFSET, BigInt(value), true);

    function readU64(addr) {
      let a;
      try {
        a = typeof guestToOffset === "function"
          ? guestToOffset(BigInt.asUintN(64, BigInt(addr)), 8)
          : Number(BigInt.asUintN(64, BigInt(addr)));
      } catch {
        return null;
      }
      if (!Number.isInteger(a) || a < 0 || a + 8 > memory.buffer.byteLength) return null;
      return view().getBigUint64(a, true);
    }
    function readU32(addr) {
      let a;
      try {
        a = typeof guestToOffset === "function"
          ? guestToOffset(BigInt.asUintN(64, BigInt(addr)), 4)
          : Number(BigInt.asUintN(64, BigInt(addr)));
      } catch {
        return null;
      }
      if (!Number.isInteger(a) || a < 0 || a + 4 > memory.buffer.byteLength) return null;
      return view().getUint32(a, true);
    }
    function resolvePltImport(pcValue) {
      const ins0 = readU32(pcValue);
      const ins1 = readU32(pcValue + 4n);
      const ins2 = readU32(pcValue + 8n);
      const ins3 = readU32(pcValue + 12n);
      if (ins0 == null || ins1 == null || ins2 == null || ins3 == null) return null;
      const isAdrp = ((ins0 & 0x9f000000) >>> 0) === 0x90000000;
      const isLdr  = ((ins1 & 0xffc003ff) >>> 0) === 0xf9400211; // ldr x17, [x16, #pimm]
      const isAdd  = ((ins2 & 0xffc003ff) >>> 0) === 0x91000210; // add x16, x16, #imm
      const brRn = (ins3 >>> 5) & 0x1f;
      const isBr   = ((ins3 & 0xfffffc1f) >>> 0) === 0xd61f0000;
      if (!isAdrp || !isLdr || !isAdd || !isBr) return null;
      const rd = ins0 & 0x1f;
      const ldrRt = ins1 & 0x1f;
      const ldrRn = (ins1 >>> 5) & 0x1f;
      const addRd = ins2 & 0x1f;
      const addRn = (ins2 >>> 5) & 0x1f;
      if (rd !== 16 || ldrRn !== 16 || addRd !== 16 || addRn !== 16 || brRn !== ldrRt) return null;
      const immlo = (ins0 >>> 29) & 3;
      const immhi = (ins0 >>> 5) & 0x7ffff;
      let imm = (immhi << 2) | immlo;
      if (imm & (1 << 20)) imm -= (1 << 21);
      const pcPage = BigInt.asUintN(64, pcValue) & ~0xfffn;
      const adrpTarget = BigInt.asUintN(64, pcPage + BigInt(imm * 4096));
      const ldrImm12 = (ins1 >>> 10) & 0xfff;
      const gotSlot = BigInt.asUintN(64, adrpTarget + BigInt(ldrImm12 * 8));
      const target = readU64(gotSlot);
      if (target == null) return null;
      const handler = imports.get(target);
      return { target, handler: typeof handler === "function" ? handler : null, gotSlot };
    }

    while (dispatches < maxDispatches) {
      const pc = getPc();
      const override = functionOverrides.get(pc);
      if (override) {
        const returnAddress = getX(30);
        const topLevel = callStack.length === 0;
        const rootReturn = returnAddress === RETURN_SENTINEL || (topLevel && returnAddress === 0n);
        if (topLevel && !rootReturn) {
          return { executed, returned: false, reason: "override-entry", pc, dispatches, callDepth: 0 };
        }
        const callerLr = topLevel ? null : callStack.pop();
        const context = createGuestContext
          ? createGuestContext({ statePointer, callStack, pc, dispatches })
          : Object.freeze({ memory, statePointer, getX, setX, getPc, setPc });
        await override(context);
        executed = true;
        dispatches++;
        lastPc = pc;
        setPc(returnAddress);
        if (topLevel) {
          return { executed: true, returned: true, reason: "override-return", pc: returnAddress, nextPc: returnAddress, dispatches, callDepth: 0 };
        }
        if (returnAddress === 0n) throw new Error("Override handler returned with invalid zero return address");
        setX(30, callerLr);
        setStatus(0);
        continue;
      }
      const batch = findBatch(pc);
      if (!batch) {
        let importHandler = imports.get(pc);
        if (!importHandler) {
          const plt = resolvePltImport(pc);
          if (plt) {
            setX(16, plt.gotSlot);
            setX(17, plt.target);
            if (plt.target === pc) {
              return { executed, returned: false, reason: "plt-self-target", pc, dispatches, callDepth: callStack.length, lastBatch, lastPc };
            }
            executed = true;
            dispatches++;
            setPc(plt.target);
            continue;
          }
        }
        if (!importHandler) {
          // Null/invalid indirect target: synthesize return-0 for nested calls.
          if (pc === 0n || pc < 0x1000n) {
            const lr = getX(30);
            const topLevel = callStack.length === 0;
            const rootReturn = lr === RETURN_SENTINEL || (topLevel && lr === 0n);
            if (!rootReturn && lr !== 0n) {
              console.warn("[dispatcher] null-pc synthetic return-0 at pc=0x" + pc.toString(16) + " lr=0x" + lr.toString(16) + " lastPc=" + (lastPc==null?null:"0x"+BigInt(lastPc).toString(16)));
              setX(0, 0n);
              setPc(lr);
              executed = true;
              dispatches++;
              if (topLevel) {
                return { executed: true, returned: true, reason: "null-pc-return", pc: lr, nextPc: lr, dispatches, callDepth: 0, lastBatch, lastPc };
              }
              setX(30, callStack.pop());
              setStatus(0);
              continue;
            }
            if (rootReturn) {
              console.warn("[dispatcher] null-pc synthetic root return-0 at pc=0x" + pc.toString(16));
              setX(0, 0n);
              setPc(lr);
              executed = true;
              dispatches++;
              return { executed: true, returned: true, reason: "null-pc-root-return", pc: lr, nextPc: lr, dispatches, callDepth: 0, lastBatch, lastPc };
            }
          }
          let pltProbe = null;
          try {
            const ins0 = readU32(pc), ins1 = readU32(pc + 4n), ins2 = readU32(pc + 8n), ins3 = readU32(pc + 12n);
            pltProbe = { ins0: ins0==null?null:"0x"+ins0.toString(16), ins1: ins1==null?null:"0x"+ins1.toString(16), ins2: ins2==null?null:"0x"+ins2.toString(16), ins3: ins3==null?null:"0x"+ins3.toString(16) };
          } catch (e) { pltProbe = { error: String(e) }; }
          return { executed, returned: false, reason: "unmapped-pc", pc, dispatches, callDepth: callStack.length, lastBatch, lastPc, pltProbe };
        }
        if (typeof importHandler !== "function") throw new TypeError("Import handler for 0x" + pc.toString(16) + " is not callable");
        const returnAddress = getX(30);
        const topLevel = callStack.length === 0;
        const rootReturn = returnAddress === RETURN_SENTINEL || (topLevel && returnAddress === 0n);
        if (topLevel && !rootReturn) {
          return { executed, returned: false, reason: "import-entry", pc, dispatches, callDepth: 0 };
        }
        const callerLr = topLevel ? null : callStack.pop();
        const context = createGuestContext
          ? createGuestContext({ statePointer, callStack, pc, dispatches })
          : Object.freeze({ memory, statePointer, getX, setX, getPc, setPc });
        let shouldReturn = false;
        try {
          await importHandler(context);
        } catch (e) {
          if (e && e.__eaglerockGuestReturn === true) {
            shouldReturn = true;
          } else {
            throw e;
          }
        }
        executed = true;
        dispatches++;
        if (shouldReturn) {
          // Host requested forced return (e.g. abort stub) - unwind to caller if possible.
          if (topLevel) {
            setPc(returnAddress);
            return { executed: true, returned: true, reason: "import-forced-return", pc: returnAddress, nextPc: returnAddress, dispatches, callDepth: 0 };
          }
          if (returnAddress === 0n) throw new Error("Host import has an invalid zero return address");
          setPc(returnAddress);
          setX(30, callerLr);
          setStatus(0);
          continue;
        }
        setPc(returnAddress);
        if (topLevel) {
          return { executed: true, returned: true, reason: "import-return", pc: returnAddress, nextPc: returnAddress, dispatches, callDepth: 0 };
        }
        if (returnAddress === 0n) throw new Error("Host import has an invalid zero return address");
        setX(30, callerLr);
        setStatus(0);
        continue;
      }

      const previousLr = getX(30);
      setStatus(0);
      const instance = await getInstance(batch);
      try {
        instance.exports.run(statePointer);
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        let regs = "";
        try {
          const v = () => new DataView(memory.buffer);
          const gx = (i) => "0x" + v().getBigUint64(statePointer + i*8, true).toString(16);
          regs = " x0=" + gx(0) + " x1=" + gx(1) + " x2=" + gx(2) + " x3=" + gx(3)
            + " x4=" + gx(4) + " x5=" + gx(5) + " x8=" + gx(8)
            + " x16=" + gx(16) + " x17=" + gx(17) + " x19=" + gx(19) + " x20=" + gx(20)
            + " x21=" + gx(21) + " x22=" + gx(22) + " x23=" + gx(23) + " x24=" + gx(24)
            + " x29=" + gx(29) + " x30=" + gx(30)
            + " sp=" + gx(31) + " pcState=0x" + v().getBigUint64(statePointer + 256, true).toString(16);
        } catch {}
        const err = new Error("WASM trap in batch " + batch.file + " at guestPc=0x" + pc.toString(16)
          + " dispatches=" + dispatches + " callDepth=" + callStack.length
          + " lastPc=" + (lastPc == null ? null : "0x" + BigInt(lastPc).toString(16))
          + " lastBatch=" + (lastBatch ? lastBatch.file : null)
          + regs
          + ": " + msg);
        err.cause = e;
        throw err;
      }
      executed = true;
      dispatches++;
      lastBatch = batch;
      lastPc = pc;
      const handoff = view().getBigUint64(statePointer + CALL_STATUS_OFFSET, true);
      const nextPc = getPc();

      if (handoff === 1n) {
        callStack.push(previousLr);
        continue;
      }
      if (handoff === 2n) {
        if (callStack.length === 0) {
          return { executed: true, returned: true, reason: "guest-return", pc: nextPc, nextPc, dispatches, callDepth: 0, batch: batch.index };
        }
        setX(30, callStack.pop());
        setStatus(0);
        continue;
      }
      if (handoff !== 0n) {
        throw new Error("Translated WASM returned an unknown host handoff status: " + handoff);
      }
      if (nextPc === pc) {
        const plt = resolvePltImport(pc);
        if (plt) {
          setX(16, plt.gotSlot);
          setX(17, plt.target);
          if (plt.target === pc) {
            return { executed: true, returned: false, reason: "plt-self-target", pc, dispatches, callDepth: callStack.length, batch: batch.index, lastBatch: batch, lastPc: pc };
          }
          executed = true;
          dispatches++;
          setPc(plt.target);
          continue;
        }
        // Untranslated/stub body in a translated batch can make no progress.
        const lr = getX(30);
        const topLevel = callStack.length === 0;
        const rootReturn = lr === RETURN_SENTINEL || (topLevel && lr === 0n);
        if (!rootReturn && lr !== 0n && lr !== pc) {
          console.warn("[dispatcher] stalled-pc synthetic return-0 at 0x" + pc.toString(16) + " lr=0x" + lr.toString(16) + " batch=" + batch.file);
          setX(0, 0n);
          setPc(lr);
          executed = true;
          dispatches++;
          if (topLevel) {
            return { executed: true, returned: true, reason: "stalled-fallback-return", pc: lr, nextPc: lr, dispatches, callDepth: 0, batch: batch.index };
          }
          setX(30, callStack.pop());
          setStatus(0);
          continue;
        }
        if (rootReturn) {
          console.warn("[dispatcher] stalled-pc synthetic root return-0 at 0x" + pc.toString(16) + " batch=" + batch.file);
          setX(0, 0n);
          setPc(lr);
          executed = true;
          dispatches++;
          return { executed: true, returned: true, reason: "stalled-root-noop", pc: lr, nextPc: lr, dispatches, callDepth: 0, batch: batch.index };
        }
        let pltProbe = null;
        try {
          const ins0 = readU32(pc), ins1 = readU32(pc + 4n), ins2 = readU32(pc + 8n), ins3 = readU32(pc + 12n);
          pltProbe = { ins0: ins0==null?null:"0x"+ins0.toString(16), ins1: ins1==null?null:"0x"+ins1.toString(16), ins2: ins2==null?null:"0x"+ins2.toString(16), ins3: ins3==null?null:"0x"+ins3.toString(16) };
        } catch (e) { pltProbe = { error: String(e) }; }
        return { executed: true, returned: false, reason: "stalled-pc", pc: nextPc, nextPc, dispatches, callDepth: callStack.length, batch: batch.index, lastBatch: batch, lastPc: pc, pltProbe };
      }
      // A normal branch or tail call can move directly into another batch.
      // The next loop iteration resolves that PC or reports a true unmapped edge.
    }

    return { executed, returned: false, reason: "dispatch-budget", pc: getPc(), nextPc: getPc(), dispatches, callDepth: callStack.length };
  }

  return Object.freeze({
    run,
    registerFunctionOverride,
    clear() { cache.clear(); },
    stats() { return { cachedBatches: cache.size, loadingBatches: inflight.size, cacheHits, loads, functionOverrides: functionOverrides.size }; },
    batchCount: batches.length
  });
}
