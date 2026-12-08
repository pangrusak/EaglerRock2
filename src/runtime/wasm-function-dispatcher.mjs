const DISPATCH_FORMAT = "eaglerrock-wasm-dispatch-v1";

function parseAddress(value, label) {
  let result;
  try { result = BigInt(value); } catch { throw new TypeError("Invalid " + label + " address: " + value); }
  if (result < 0n) throw new RangeError(label + " address must be non-negative");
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

/**
 * Lazy, bounded dispatcher for the address-dispatched WASM batches produced by
 * EaglerRock's APK build. The caller owns guest memory and the guest register
 * state layout; this component only selects and executes the batch for PC.
 */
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

  const findBatch = (pc) => {
    let low = 0, high = batches.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (batches[middle].start <= pc) low = middle + 1;
      else high = middle;
    }
    const candidate = batches[low - 1];
    return candidate && pc < candidate.end ? candidate : null;
  };

  const getInstance = async (batch) => {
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
    try {
      return await pending;
    } finally {
      inflight.delete(batch.index);
    }
  };

  async function run(statePointer) {
    if (!Number.isSafeInteger(statePointer) || statePointer < 0
        || statePointer + 264 > memory.buffer.byteLength) {
      throw new RangeError("Guest register-state pointer is outside shared WebAssembly memory");
    }
    const view = new DataView(memory.buffer);
    const pc = view.getBigUint64(statePointer + 256, true);
    const batch = findBatch(pc);
    if (!batch) return { executed: false, pc, batch: null };
    const instance = await getInstance(batch);
    instance.exports.run(statePointer);
    return {
      executed: true,
      pc,
      nextPc: new DataView(memory.buffer).getBigUint64(statePointer + 256, true),
      batch: batch.index
    };
  }

  return Object.freeze({
    run,
    clear() { cache.clear(); },
    stats() {
      return { cachedBatches: cache.size, loadingBatches: inflight.size, cacheHits, loads };
    },
    batchCount: batches.length
  });
}
