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

  async function run(statePointer, {
    imports = new Map(),
    createGuestContext = null,
    maxDispatches = 1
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
    const view = () => new DataView(memory.buffer);
    const getX = index => view().getBigUint64(statePointer + index * 8, true);
    const setX = (index, value) => view().setBigUint64(statePointer + index * 8, BigInt.asUintN(64, BigInt(value)), true);
    const getPc = () => view().getBigUint64(statePointer + PC_OFFSET, true);
    const setPc = value => view().setBigUint64(statePointer + PC_OFFSET, BigInt.asUintN(64, BigInt(value)), true);
    const setStatus = value => view().setBigUint64(statePointer + CALL_STATUS_OFFSET, BigInt(value), true);

    while (dispatches < maxDispatches) {
      const pc = getPc();
      const batch = findBatch(pc);
      if (!batch) {
        const importHandler = imports.get(pc);
        if (!importHandler) {
          return { executed, returned: false, reason: "unmapped-pc", pc, dispatches, callDepth: callStack.length };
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
        const result = importHandler(context);
        if (result != null && typeof result.then === "function") {
          throw new Error("Asynchronous host imports are not supported by the synchronous AArch64 call ABI");
        }
        executed = true;
        dispatches++;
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
      instance.exports.run(statePointer);
      executed = true;
      dispatches++;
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
        return { executed: true, returned: false, reason: "stalled-pc", pc: nextPc, nextPc, dispatches, callDepth: callStack.length, batch: batch.index };
      }
      // A normal branch or tail call can move directly into another batch.
      // The next loop iteration resolves that PC or reports a true unmapped edge.
    }

    return { executed, returned: false, reason: "dispatch-budget", pc: getPc(), nextPc: getPc(), dispatches, callDepth: callStack.length };
  }

  return Object.freeze({
    run,
    clear() { cache.clear(); },
    stats() { return { cachedBatches: cache.size, loadingBatches: inflight.size, cacheHits, loads }; },
    batchCount: batches.length
  });
}
