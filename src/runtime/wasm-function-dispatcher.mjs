const DISPATCH_FORMAT = "eaglerrock-wasm-dispatch-v1";
const LC_ENV = typeof process !== "undefined" ? process.env : {};
const STATE_BYTES = 824;
const PC_OFFSET = 256;
const SP_OFFSET = 248;
const VECTOR_REGISTER_BASE_OFFSET = 288;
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
  ensureGuestPage = null,
  maxCachedBatches = 64,
  maxCachedSourceBytes = 8 * 1024 * 1024
}) {
  if (!(memory instanceof WebAssembly.Memory) || !(memory.buffer instanceof SharedArrayBuffer)) {
    throw new TypeError("A shared WebAssembly.Memory is required");
  }
  if (typeof loadBytes !== "function") throw new TypeError("loadBytes must be a function");
  if (!Number.isSafeInteger(maxCachedBatches) || maxCachedBatches < 1 || maxCachedBatches > 1024) {
    throw new RangeError("maxCachedBatches must be an integer from 1 through 1024");
  }
  if (!Number.isSafeInteger(maxCachedSourceBytes) || maxCachedSourceBytes < 64 * 1024 || maxCachedSourceBytes > 512 * 1024 * 1024) {
    throw new RangeError("maxCachedSourceBytes must be between 64 KiB and 512 MiB");
  }

  const batches = validateManifest(manifest);
  const skipped = (manifest.skippedRanges ?? []).map(fn => ({
    ...fn, start: BigInt(fn.start), end: BigInt(fn.end)
  })).sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  const encounteredSkips = new Set();
  function reportSkip(pc, lr) {
    let lo = 0, hi = skipped.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (skipped[mid].start <= pc) lo = mid + 1;
      else hi = mid;
    }
    const fn = skipped[lo - 1];
    if (!fn || pc >= fn.end || encounteredSkips.has(fn.start)) return;
    encounteredSkips.add(fn.start);
    console.warn("[skipped-function] " + fn.name + " pc=0x" + pc.toString(16)
      + " lr=0x" + lr.toString(16) + " " + fn.failure);
  }
  const cache = new Map();
  let cachedSourceBytes = 0;
  // Keep enough source modules hot to avoid recompiling on every scheduler
  // revisit, while placing a firm bound on retained WASM bytes.
  const maxSourceBytes = maxCachedSourceBytes;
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
      const entry = cache.get(batch.index);
      cache.delete(batch.index);
      cache.set(batch.index, entry);
      cacheHits++;
      return entry.instance;
    }
    if (inflight.has(batch.index)) return inflight.get(batch.index);

    const pending = (async () => {
      const t0 = Date.now();
      if (LC_ENV.LC_SCHED_TRACE) globalThis.__dispStage = "load " + batch.file;
      const source = await loadBytes(batch.file);
      if (LC_ENV.LC_SCHED_TRACE) globalThis.__dispStage = "compile " + batch.file;
      if (LC_ENV.LC_SCHED_TRACE) console.warn("[disp] loaded " + batch.file + " in " + (Date.now() - t0) + "ms");
      const bytes = source instanceof Uint8Array ? source
        : source instanceof ArrayBuffer ? new Uint8Array(source) : null;
      if (!bytes || bytes.length < 8) throw new TypeError("WASM loader returned invalid bytes for " + batch.file);
      let module;
      module = await WebAssembly.compile(bytes);
      if (LC_ENV.LC_SCHED_TRACE) globalThis.__dispStage = "instantiate " + batch.file;
      const env = { memory };
      if (typeof ensureGuestPage === "function") {
        env.ensureGuestPage = address => ensureGuestPage(BigInt(address));
      }
      const instance = await WebAssembly.instantiate(module, { env });
      if (instance.exports.memory !== memory || typeof instance.exports.run !== "function") {
        throw new TypeError("WASM batch has an incompatible EaglerRock runtime ABI: " + batch.file);
      }
      cache.set(batch.index, { instance, bytes: bytes.byteLength });
      cachedSourceBytes += bytes.byteLength;
      loads++;
      while (cache.size > maxCachedBatches || (cache.size > 1 && cachedSourceBytes > maxSourceBytes)) {
        const oldest = cache.keys().next().value;
        cachedSourceBytes -= cache.get(oldest).bytes;
        cache.delete(oldest);
      }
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

  // Process-wide diagnostics: these survive across run() slices so stats() reports
  // every synthetic return the dispatcher has had to perform.
  const stalledSyntheticCounts = new Map();
  let stalledSyntheticTotal = 0;
  let trapRecoveries = 0;

  async function run(statePointer, {
    imports = new Map(),
    createGuestContext = null,
    maxDispatches = 1_000_000,
    guestToOffset = null,
    onDispatch = null,
    stepEvents = true,
    yieldOnTimeSlice = false,
    shouldYield = () => false,
    initialCallStack = null,
    threadId = 0
  } = {}) {
    const TID = threadId;
    if (!Number.isSafeInteger(statePointer) || statePointer < 0
        || statePointer + STATE_BYTES > memory.buffer.byteLength) {
      throw new RangeError("Guest register-state block is outside shared WebAssembly memory");
    }
    if (!(imports instanceof Map)) throw new TypeError("imports must be a Map keyed by guest address");
    const isValidDispatchTarget = pc =>
      typeof pc === "bigint" && pc !== 0n && (pc & 3n) === 0n &&
      (findBatch(pc) !== null || imports.has(pc) || functionOverrides.has(pc) ||
        resolvePltImport(pc) !== null);
    if (createGuestContext !== null && typeof createGuestContext !== "function") {
      throw new TypeError("createGuestContext must be a function");
    }
    if (!Number.isSafeInteger(maxDispatches) || maxDispatches < 1 || maxDispatches > 10_000_000) {
      throw new RangeError("maxDispatches must be an integer from 1 through 10000000");
    }

    // A resumed guest thread continues inside a nested call, so it must start
    // with the shadow frames it had when it yielded; an empty stack would make
    // its next import look like a top-level entry. The caller's array is used
    // as-is so the frames it holds when this run stops stay visible to it.
    const callStack = Array.isArray(initialCallStack) ? initialCallStack : [];
  const TR23 = (v) => v >= 0x70135b2300n && v <= 0x70135b23f0n || v >= 0x7007ad9f00n && v <= 0x7007ad9fa0n || v === 0x7013849b00n || v === 0x70137b4120n;
  const isT7 = () => LC_ENV.LC_TRACE_D && callStack.length >= 5 && BigInt(callStack[0]?.returnSite ?? callStack[0]) === 0x7013632768n && BigInt(callStack[1]?.returnSite ?? callStack[1]) === 0x7013629c74n && BigInt(callStack[2]?.returnSite ?? callStack[2]) === 0x7007ba3114n && BigInt(callStack[3]?.returnSite ?? callStack[3]) === 0x701184db74n && BigInt(callStack[4]?.returnSite ?? callStack[4]) === 0x7013598024n;
  const t7 = (m) => { if (isT7()) console.warn("[T7] SP=0x" + statePointer.toString(16) + " " + m + " depth=" + callStack.length + " top=" + (callStack.length ? "0x" + BigInt(callStack[callStack.length-1].returnSite ?? callStack[callStack.length-1]).toString(16) : "-") + " disp=" + dispatches); };
  const tr23 = (tag, pcVal) => { if (LC_ENV.LC_TRACE_23 && TR23(pcVal)) console.warn("[TR23] " + tag + " pc=0x" + BigInt(pcVal).toString(16) + " lr=0x" + BigInt(getX(30)).toString(16) + " depth=" + callStack.length + " disp=" + dispatches + " top=" + (callStack.length ? "0x" + BigInt(callStack[callStack.length-1].returnSite ?? callStack[callStack.length-1]).toString(16) : "-")); };
    let dispatches = 0;
    let executed = false;
    let lastBatch = null;
    let lastPc = null;
    const unmappedPcrecoveries = new Map();
    let veneerSteps = 0;
    // Cache the views against the current buffer: memory.grow replaces the
    // underlying ArrayBuffer, so re-create only when it actually changed.
    let cachedBuffer = null;
    let cachedView = null;
    const view = () => {
      const buf = memory.buffer;
      if (buf !== cachedBuffer) { cachedBuffer = buf; cachedView = new DataView(buf); }
      return cachedView;
    };
    const getX = index => view().getBigUint64(statePointer + index * 8, true);
    const setX = (index, value) => view().setBigUint64(statePointer + index * 8, BigInt.asUintN(64, BigInt(value)), true);
    const getPc = () => view().getBigUint64(statePointer + PC_OFFSET, true);
    const setPc = value => view().setBigUint64(statePointer + PC_OFFSET, BigInt.asUintN(64, BigInt(value)), true);
    const setStatus = value => view().setBigUint64(statePointer + CALL_STATUS_OFFSET, BigInt(value), true);
    const getSp = () => view().getBigUint64(statePointer + SP_OFFSET, true);
    const setSp = value => view().setBigUint64(statePointer + SP_OFFSET, BigInt.asUintN(64, BigInt(value)), true);
    // Abandon the top shadow frame as if the callee had just returned:
    // restore caller's SP/callee-saved regs/LR, resume at its return site.
    const resyncToFrame = frame => {
      if (!frame || typeof frame !== "object") return false;
      if (frame.savedRegs) {
        for (let i = 0; i < frame.savedRegs.length; i++) setX(19 + i, frame.savedRegs[i]);
      }
      if (frame.sp !== undefined) setSp(frame.sp);
      if (frame.savedLr !== null && frame.savedLr !== undefined) setX(30, frame.savedLr);
      setX(0, 0n);
      setPc(frame.returnSite);
      setStatus(0);
      return true;
    };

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

    function guestByteOffset(addr, size) {
      let a;
      try {
        a = typeof guestToOffset === "function"
          ? guestToOffset(BigInt.asUintN(64, BigInt(addr)), size)
          : Number(BigInt.asUintN(64, BigInt(addr)));
      } catch { return null; }
      const n = Number(a);
      if (!Number.isInteger(n) || n < 0 || n + size > memory.buffer.byteLength) return null;
      return n;
    }
    function readGuestBytes(addr, size) {
      const o = guestByteOffset(addr, size);
      if (o == null) return null;
      return new Uint8Array(memory.buffer).slice(o, o + size);
    }
    function writeGuestBytes(addr, bytes) {
      const o = guestByteOffset(addr, bytes.length);
      if (o == null) return false;
      new Uint8Array(memory.buffer).set(bytes, o);
      return true;
    }
    function executeVeneerLoadStore(w) {
      if (((w & 0x3b000000) >>> 0) !== 0x39000000) return false;
      const sizeField = w >>> 30;
      const simd = ((w >>> 26) & 1) === 1;
      const opc = (w >>> 22) & 3;
      const imm12 = (w >>> 10) & 0xfff;
      const rn = (w >>> 5) & 0x1f;
      const rt = w & 0x1f;
      let accessBytes, scale, isLoad;
      if (!simd) {
        if (opc > 1) return false;
        isLoad = opc === 1;
        accessBytes = 1 << sizeField;
        scale = sizeField;
      } else if (opc === 2 || opc === 3) {
        if (sizeField !== 0) return false;
        isLoad = opc === 3;
        accessBytes = 16;
        scale = 4;
      } else {
        isLoad = opc === 1;
        accessBytes = 1 << sizeField;
        scale = sizeField;
      }
      const base = rn === 31 ? view().getBigUint64(statePointer + SP_OFFSET, true) : getX(rn);
      const addr = BigInt.asUintN(64, base + BigInt(imm12 << scale));
      if (!simd) {
        if (isLoad) {
          const bytes = readGuestBytes(addr, accessBytes);
          if (!bytes) return false;
          let value = 0n;
          for (let i = accessBytes - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]);
          if (rt !== 31) setX(rt, value);
          return true;
        }
        const value = rt === 31 ? 0n : getX(rt);
        const bytes = new Uint8Array(accessBytes);
        for (let i = 0; i < accessBytes; i++) bytes[i] = Number((value >> BigInt(i * 8)) & 0xffn);
        return writeGuestBytes(addr, bytes);
      }
      const slot = statePointer + VECTOR_REGISTER_BASE_OFFSET + rt * 16;
      const v = view();
      if (isLoad) {
        const bytes = readGuestBytes(addr, accessBytes);
        if (!bytes) return false;
        for (let i = 0; i < 16; i++) v.setUint8(slot + i, i < accessBytes ? bytes[i] : 0);
        return true;
      }
      const bytes = new Uint8Array(accessBytes);
      for (let i = 0; i < accessBytes; i++) bytes[i] = v.getUint8(slot + i);
      return writeGuestBytes(addr, bytes);
    }

    while (dispatches < maxDispatches) {
      // Depth guard: a suppressed-return cycle (e.g. std::terminate ->
      // __cxa_throw) can grow the shadow stack without bound. Deep-unwind
      // to a shallow frame instead of exhausting host stack/memory.
      if (callStack.length > 4000) {
        let frame = null;
        while (callStack.length > 2) frame = callStack.pop();
        if (frame && resyncToFrame(frame)) {
          console.warn("[dispatcher] depth-guard unwind to depth=2 returnSite=0x" + BigInt(frame.returnSite).toString(16) + " dispatches=" + dispatches);
          continue;
        }
      }
      if (shouldYield()) {
        return { executed, returned: false, reason: "thread-yield", pc: getPc(), dispatches, callDepth: callStack.length, callStack, batch: lastBatch, lastPc };
      }
      const pc = getPc();
      if (globalThis.__dispStatsOn) {
        const m = (globalThis.__dispSeen ||= new Map());
        const k = BigInt.asUintN(64, pc).toString(16) + ":" + callStack.length;
        m.set(k, (m.get(k) || 0) + 1);
      }
      if (globalThis.__dispStatsOn && pc === 0n && !globalThis.__dispatchZeroDumped) {
        globalThis.__dispatchZeroDumped = true;
        const thisPtr = getX(0), vt = readU64(thisPtr), lr0 = getX(30);
        const slots = [0x2a8, 0x9f8].map(o => { const v = vt == null ? null : readU64(vt + BigInt(o)); return "+0x" + o.toString(16) + "=0x" + (v == null ? "?" : v.toString(16)); }).join(",");
        const regs = [19, 20, 21, 22, 23, 24, 25].map(r => "x" + r + "=0x" + getX(r).toString(16)).join(" ");
        let f178 = "?";
        try { const o = getX(20) + 0x178n; f178 = "x20+178=0x" + readU64(o).toString(16) + " x20+168=0x" + readU64(getX(20) + 0x168n).toString(16); } catch (e) { f178 = "err:" + e.message.slice(0, 40); }
        console.warn("[dispatcher] ZERO-PC " + regs + " " + f178 + " r19=0x" + getX(19).toString(16));
        console.warn("[dispatcher] ZERO-PC depth=" + callStack.length + " lr=0x" + lr0.toString(16) + " x0=0x" + thisPtr.toString(16) + " vt=0x" + (vt == null ? "?" : vt.toString(16)) + " " + slots + " lastPc=0x" + (lastPc == null ? "null" : BigInt(lastPc).toString(16)) + " top=" + (callStack.length ? "0x" + BigInt(callStack[callStack.length - 1].returnSite ?? callStack[callStack.length - 1]).toString(16) : "-"));
      }
      t7("LOOP pc=0x" + BigInt(pc).toString(16));
      if (stepEvents && typeof onDispatch === "function") onDispatch({ type: "step", pc, dispatches, callDepth: callStack.length, lr: getX(30) });
      const override = functionOverrides.get(pc);
      if (override) {
        const returnAddress = getX(30);
        const topLevel = callStack.length === 0;
        const rootReturn = returnAddress === RETURN_SENTINEL || (topLevel && returnAddress === 0n);
        const context = createGuestContext
          ? createGuestContext({ statePointer, callStack, pc, dispatches })
          : (() => {
            const memU8 = () => {
              // Reuses one Uint8Array per dispatch loop; re-created only after memory.grow.
              let u8 = null, u8Buf = null;
              return () => {
                const buf = memory.buffer;
                if (buf !== u8Buf) { u8Buf = buf; u8 = new Uint8Array(buf); }
                return u8;
              };
            };
            const off = (addr, size=1) => Number(guestToOffset ? guestToOffset(BigInt(addr), size) : BigInt(addr));
            const readGuest = (address, size) => { const n = Number(size); const o = off(address, n); return memU8().slice(o, o + n); };
            const writeGuest = (address, bytes) => { const o = off(address, bytes.byteLength); memU8().set(bytes, o); };
            const readCString = (address, maxLen = 4096) => { let out=''; for(let i=0;i<maxLen;i++){ const b = memU8()[off(BigInt(address)+BigInt(i),1)] ?? 0; if(!b) break; out += String.fromCharCode(b); } return out; };
            const guestOffset = (address, size = 1) => off(address, size);
            const vget = (index) => { const dv = new DataView(memory.buffer); const o = statePointer + 288 + (index & 31) * 16; return { low: dv.getBigUint64(o, true), high: dv.getBigUint64(o + 8, true) }; };
            const vset = (index, low, high = 0n) => { const dv = new DataView(memory.buffer); const o = statePointer + 288 + (index & 31) * 16; dv.setBigUint64(o, BigInt.asUintN(64, BigInt(low)), true); dv.setBigUint64(o + 8, BigInt.asUintN(64, BigInt(high)), true); };
            return Object.freeze({ memory, statePointer, getX, setX, getPc, setPc, getV: vget, setV: vset,
              readU8: (addr) => memU8()[off(addr,1)] ?? 0,
              readU64: (addr) => new DataView(memory.buffer).getBigUint64(off(addr,8), true),
              writeU8: (addr, v) => { memU8()[off(addr,1)] = v & 0xff; },
              writeU64: (addr, v) => { new DataView(memory.buffer).setBigUint64(off(addr,8), BigInt(v), true); },
              readGuest, writeGuest, readCString, guestOffset, guestToOffset: guestOffset,
            });
          })();
        const to0 = Date.now();
        if (LC_ENV.LC_SCHED_TRACE) globalThis.__dispStage = "override 0x" + BigInt(pc).toString(16);
        const overrideResult = await override(context);
        if (LC_ENV.LC_SCHED_TRACE && Date.now() - to0 > 2000) console.warn("[disp] override 0x" + BigInt(pc).toString(16) + " took " + (Date.now() - to0) + "ms");
        if (overrideResult?.unwind) {
          // Exception-style unwind: abandon `frames` shadow frames and
          // resume the deepest caller as if the callee had returned.
          const n = Math.max(1, overrideResult.frames || 1);
          let frame = null;
          for (let i = 0; i < n && callStack.length > 0; i++) frame = callStack.pop();
          t7("OVERRIDE-UNWIND n=" + n + " pc=0x" + BigInt(pc).toString(16));
          if (frame && typeof frame === "object") {
            console.warn("[dispatcher] override unwind frames=" + n
              + " to returnSite=0x" + BigInt(frame.returnSite).toString(16)
              + " dispatches=" + dispatches);
            if (LC_ENV.LC_TRACE_D) console.warn("[TRD] UNWIND tid=" + TID + " n=" + n + " pc=0x" + BigInt(pc).toString(16) + " depth=" + (callStack.length + n) + " stack=[" + (() => { const tmp = callStack.concat([frame]); return tmp.map(f => "0x" + BigInt(f?.returnSite ?? f).toString(16) + "/lr=0x" + BigInt(f?.savedLr ?? 0).toString(16)).join(","); })() + "]");
            resyncToFrame(frame);
            continue;
          }
        }
        if (overrideResult !== false && overrideResult?.continue !== true) {
          if (topLevel && !rootReturn) {
            if (LC_ENV.LC_BLOCK_DEBUG) console.warn("[override-entry] pc=0x" + BigInt(pc).toString(16) + " lr=0x" + BigInt(returnAddress).toString(16) + " x0=0x" + BigInt(getX(0)).toString(16) + " x1=0x" + BigInt(getX(1)).toString(16) + " disp=" + dispatches);
            return { executed, returned: false, reason: "override-entry", pc, dispatches, callDepth: 0 };
          }
          t7("OVERRIDE-CALL pc=0x" + BigInt(pc).toString(16) + " ret=0x" + BigInt(returnAddress).toString(16));
          const callerFrame = topLevel ? null : callStack.pop();
          const callerLr = callerFrame && typeof callerFrame === "object" ? callerFrame.savedLr : callerFrame;
          executed = true;
          dispatches++;
          lastPc = pc;
          setPc(returnAddress);
          if (topLevel) {
            return { executed: true, returned: true, reason: "override-return", pc: returnAddress, nextPc: returnAddress, dispatches, callDepth: 0 };
          }
          if (returnAddress === 0n) throw new Error("Override handler returned with invalid zero return address");
          if (callerLr !== null && callerLr !== undefined) setX(30, callerLr);
          setStatus(0);
          continue;
        }
        // false/continue:true => observe only, fall through to real function dispatch.
      }
      const batch = findBatch(pc);
      if (!batch) {
        let importHandler = imports.get(pc);
        if (!importHandler) {
          if (skipped.length) reportSkip(pc, getX(30));
          const plt = resolvePltImport(pc);
          if (plt) {
            setX(16, plt.gotSlot);
            setX(17, plt.target);
            if (plt.target === pc) {
              if (typeof onDispatch === "function") onDispatch({ type: "plt-self-target", pc, nextPc: pc, dispatches, callDepth: callStack.length });
              return { executed, returned: false, reason: "plt-self-target", pc, dispatches, callDepth: callStack.length, lastBatch, lastPc };
            }
            executed = true;
            dispatches++;
            tr23("plt->0x" + BigInt(plt.target).toString(16), pc);
            if (typeof onDispatch === "function") onDispatch({ type: "plt", pc, nextPc: plt.target, dispatches, callDepth: callStack.length, gotSlot: plt.gotSlot, target: plt.target });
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
              if (typeof onDispatch === "function") onDispatch({ type: "null-pc-return", pc, nextPc: lr, dispatches, callDepth: callStack.length });
              if (topLevel) {
                return { executed: true, returned: true, reason: "null-pc-return", pc: lr, nextPc: lr, dispatches, callDepth: 0, lastBatch, lastPc };
              }
              // Reconcile shadow stack without forcing guest LR.
              const idx = callStack.lastIndexOf(lr);
              t7("NULLPC-TRIM lr=0x" + BigInt(lr).toString(16) + " idx=" + idx);
              if (idx !== -1) callStack.length = idx;
              setStatus(0);
              continue;
            }
            if (rootReturn) {
              console.warn("[dispatcher] null-pc synthetic root return-0 at pc=0x" + pc.toString(16));
              setX(0, 0n);
              setPc(lr);
              executed = true;
              dispatches++;
              if (typeof onDispatch === "function") onDispatch({ type: "null-pc-root-return", pc, nextPc: lr, dispatches, callDepth: 0 });
              return { executed: true, returned: true, reason: "null-pc-root-return", pc: lr, nextPc: lr, dispatches, callDepth: 0, lastBatch, lastPc };
            }
          }
          if (!isValidDispatchTarget(pc) && callStack.length > 0 && trapRecoveries < 100000) {
            const frame = callStack.pop();
            if (frame && typeof frame === "object") {
              trapRecoveries++;
              console.warn("[dispatcher] bad-pc resync pc=0x" + pc.toString(16)
                + " returnSite=0x" + BigInt(frame.returnSite).toString(16)
                + " dispatches=" + dispatches + " recoveries=" + trapRecoveries);
              if (typeof onDispatch === "function") onDispatch({ type: "bad-pc-resync", pc, returnSite: BigInt(frame.returnSite), dispatches, callDepth: callStack.length, x0: getX(0), x1: getX(1), x2: getX(2), x19: getX(19), lr: getX(30), sp: getSp() });
              resyncToFrame(frame);
              continue;
            }
          }
          let pltProbe = null;
          try {
            const ins0 = readU32(pc), ins1 = readU32(pc + 4n), ins2 = readU32(pc + 8n), ins3 = readU32(pc + 12n);
            pltProbe = { ins0: ins0==null?null:"0x"+ins0.toString(16), ins1: ins1==null?null:"0x"+ins1.toString(16), ins2: ins2==null?null:"0x"+ins2.toString(16), ins3: ins3==null?null:"0x"+ins3.toString(16) };
          } catch (e) { pltProbe = { error: String(e) }; }
          if (typeof onDispatch === "function") onDispatch({ type: "unmapped-pc", pc, nextPc: pc, dispatches, callDepth: callStack.length, pltProbe });
          return { executed, returned: false, reason: "unmapped-pc", pc, dispatches, callDepth: callStack.length, lastBatch, lastPc, pltProbe };
        }
        if (typeof importHandler !== "function") throw new TypeError("Import handler for 0x" + pc.toString(16) + " is not callable");
        const returnAddress = getX(30);
        const topLevel = callStack.length === 0;
        const rootReturn = returnAddress === RETURN_SENTINEL || (topLevel && returnAddress === 0n);
        if (topLevel && !rootReturn) {
          if (typeof onDispatch === "function") onDispatch({ type: "import-entry", pc, nextPc: pc, dispatches, callDepth: 0 });
          return { executed, returned: false, reason: "import-entry", pc, dispatches, callDepth: 0 };
        }
        t7("IMPORT-CALL pc=0x" + BigInt(pc).toString(16) + " ret=0x" + BigInt(returnAddress).toString(16));
        const callerFrame = topLevel ? null : callStack.pop();
        const callerLr = callerFrame && typeof callerFrame === "object" ? callerFrame.savedLr : callerFrame;
        const context = createGuestContext
          ? createGuestContext({ statePointer, callStack, pc, dispatches })
          : (() => {
            const memU8 = () => {
              // Reuses one Uint8Array per dispatch loop; re-created only after memory.grow.
              let u8 = null, u8Buf = null;
              return () => {
                const buf = memory.buffer;
                if (buf !== u8Buf) { u8Buf = buf; u8 = new Uint8Array(buf); }
                return u8;
              };
            };
            const off = (addr, size=1) => Number(guestToOffset ? guestToOffset(BigInt(addr), size) : BigInt(addr));
            const readGuest = (address, size) => { const n = Number(size); const o = off(address, n); return memU8().slice(o, o + n); };
            const writeGuest = (address, bytes) => { const o = off(address, bytes.byteLength); memU8().set(bytes, o); };
            const readCString = (address, maxLen = 4096) => { let out=''; for(let i=0;i<maxLen;i++){ const b = memU8()[off(BigInt(address)+BigInt(i),1)] ?? 0; if(!b) break; out += String.fromCharCode(b); } return out; };
            const guestOffset = (address, size = 1) => off(address, size);
            return Object.freeze({ memory, statePointer, getX, setX, getPc, setPc,
              readU8: (addr) => memU8()[off(addr,1)] ?? 0,
              readU64: (addr) => new DataView(memory.buffer).getBigUint64(off(addr,8), true),
              writeU8: (addr, v) => { memU8()[off(addr,1)] = v & 0xff; },
              writeU64: (addr, v) => { new DataView(memory.buffer).setBigUint64(off(addr,8), BigInt(v), true); },
              readGuest, writeGuest, readCString, guestOffset, guestToOffset: guestOffset,
            });
          })();
        let shouldReturn = false;
        if (typeof onDispatch === "function") onDispatch({ type: "import-call", pc, nextPc: returnAddress, dispatches, callDepth: callStack.length });
        const ti0 = Date.now();
        if (LC_ENV.LC_SCHED_TRACE) globalThis.__dispStage = "import 0x" + BigInt(pc).toString(16);
        try {
          await importHandler(context);
        } catch (e) {
          if (e && e.__eaglerockGuestReturn === true) {
            shouldReturn = true;
          } else {
            throw e;
          }
        }
        if (LC_ENV.LC_SCHED_TRACE && Date.now() - ti0 > 2000) console.warn("[disp] import 0x" + BigInt(pc).toString(16) + " took " + (Date.now() - ti0) + "ms");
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
          if (callerLr !== null && callerLr !== undefined) setX(30, callerLr);
          setStatus(0);
          continue;
        }
        setPc(returnAddress);
        if (topLevel) {
          return { executed: true, returned: true, reason: "import-return", pc: returnAddress, nextPc: returnAddress, dispatches, callDepth: 0 };
        }
        if (returnAddress === 0n) throw new Error("Host import has an invalid zero return address");
        if (callerLr !== null && callerLr !== undefined) setX(30, callerLr);
        setStatus(0);
        continue;
      }

      const previousLr = getX(30);
      setStatus(0);
      if (LC_ENV.LC_SCHED_TRACE) globalThis.__dispStage = "getInstance " + batch.index;
      const instance = await getInstance(batch);
      if (LC_ENV.LC_DBG_HOOK) globalThis.__dbg = { statePointer, pc, batch: batch.file, memory };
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
            + " x25=" + gx(25) + " x26=" + gx(26) + " x27=" + gx(27) + " x28=" + gx(28)
            + " x29=" + gx(29) + " x30=" + gx(30)
            + " sp=" + gx(31) + " pcState=0x" + v().getBigUint64(statePointer + 256, true).toString(16);
        } catch {}
        console.warn("[dispatcher] TRAPMSG batch=" + batch.file + " pc=0x" + pc.toString(16) + " msg=" + msg + " frames=" + callStack.slice(-4).map(f => "0x" + BigInt(f && f.returnSite !== undefined ? f.returnSite : f).toString(16)).join(",") + " stack=" + ((e && e.stack ? e.stack : "").split("\n").slice(0, 4).join(" | ")).slice(0, 400));
        if (msg.includes("memory access out of bounds") && callStack.length > 0 && trapRecoveries < 100000) {
          // Abandon the trapping frame; resume its caller as if it returned 0.
          const frame = callStack.pop();
          trapRecoveries++;
          console.warn("[dispatcher] trap resync batch=" + batch.file + " guestPc=0x" + pc.toString(16)
            + " returnSite=0x" + BigInt(frame.returnSite).toString(16)
            + " dispatches=" + dispatches + " recoveries=" + trapRecoveries + regs);
          resyncToFrame(frame);
          continue;
        }
        const err = new Error("WASM trap in batch " + batch.file + " at guestPc=0x" + pc.toString(16)
          + " dispatches=" + dispatches + " callDepth=" + callStack.length
          + " lastPc=" + (lastPc == null ? null : "0x" + BigInt(lastPc).toString(16))
          + " lastBatch=" + (lastBatch ? lastBatch.file : null)
          + regs
          + ": " + msg);
        err.cause = e;
        throw err;
      }
      if (LC_ENV.LC_SCHED_TRACE) globalThis.__dispStage = "post-run " + batch.index;
      executed = true;
      dispatches++;
      lastBatch = batch;
      lastPc = pc;
      const handoff = view().getBigUint64(statePointer + CALL_STATUS_OFFSET, true);
      const nextPc = getPc();
      t7("POST startPc=0x" + BigInt(pc).toString(16) + " handoff=" + handoff + " nextPc=0x" + BigInt(nextPc).toString(16) + " lr=0x" + BigInt(getX(30)).toString(16));

      if (handoff === 3n) {
        // A tight loop can exhaust its instruction budget at its starting PC.
        // Preserve the shadow stack and resume there even if the PC is unchanged.
        setStatus(0);
        if (!yieldOnTimeSlice) continue;
        return { executed, returned: false, reason: "thread-yield", pc: nextPc,
          dispatches, callDepth: callStack.length, callStack, batch: lastBatch, lastPc };
      }
      if (handoff === 1n) {
        // Save caller's LR; the batch already set x30=returnSite and pc=callee.
        tr23("handoff1 startPc=0x" + BigInt(pc).toString(16) + " nextPc=0x" + BigInt(nextPc).toString(16) + " rs=0x" + BigInt(getX(30)).toString(16), getX(30));
        if (LC_ENV.LC_TRACE_D && (getX(30) === 0x70135b1d60n || (nextPc >= 0x70135b0fb0n && nextPc < 0x70135b2490n) || (pc >= 0x70135b0fb0n && pc < 0x70135b2490n))) console.warn("[TRD] H1 tid=" + TID + " startPc=0x" + pc.toString(16) + " nextPc=0x" + nextPc.toString(16) + " rs=0x" + getX(30).toString(16) + " lr=0x" + previousLr.toString(16) + " depth=" + callStack.length + " top=" + (callStack.length ? "0x" + BigInt(callStack[callStack.length-1].returnSite).toString(16) : "-"));
        callStack.push({
          savedLr: previousLr, returnSite: getX(30), sp: getSp(),
          savedRegs: [19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29].map(i => getX(i))
        });
        t7("H1 startPc=0x" + BigInt(pc).toString(16) + " nextPc=0x" + BigInt(nextPc).toString(16) + " rs=0x" + BigInt(getX(30)).toString(16));
        continue;
      }
      if (handoff === 2n) {
        const retTarget = nextPc;
        tr23("handoff2 ret=0x" + BigInt(retTarget).toString(16) + " startPc=0x" + BigInt(pc).toString(16), retTarget);
        if (LC_ENV.LC_TRACE_D && (retTarget === 0x70135b1d60n || (pc >= 0x70135b0fb0n && pc < 0x70135b2490n) || (retTarget >= 0x70135b0fb0n && retTarget < 0x70135b2490n))) console.warn("[TRD] H2 tid=" + TID + " startPc=0x" + pc.toString(16) + " ret=0x" + retTarget.toString(16) + " lr=0x" + getX(30).toString(16) + " depth=" + callStack.length + " top=" + (callStack.length ? "0x" + BigInt(callStack[callStack.length-1].returnSite).toString(16) : "-"));
        if (retTarget === RETURN_SENTINEL || (callStack.length === 0 && (retTarget === 0n || retTarget === RETURN_SENTINEL))) {
          return { executed: true, returned: true, reason: "guest-return", pc: retTarget, nextPc: retTarget, dispatches, callDepth: callStack.length, batch: batch.index };
        }
        if (callStack.length === 0) {
          return { executed: true, returned: true, reason: "guest-return", pc: retTarget, nextPc: retTarget, dispatches, callDepth: 0, batch: batch.index };
        }
        const top = callStack[callStack.length - 1];
        const topReturnSite = (top && typeof top === "object") ? top.returnSite : top;
        const topSavedLr = (top && typeof top === "object") ? top.savedLr : top;
        if (retTarget === topReturnSite) {
          // Normal return: restore caller's LR.
          t7("H2-normal ret=0x" + BigInt(retTarget).toString(16) + " startPc=0x" + BigInt(pc).toString(16));
          callStack.pop();
          setX(30, topSavedLr);
          setStatus(0);
          continue;
        }
        // Non-matching return target: likely C++ unwind/longjmp landing pad.
        // Find matching frame if one exists; otherwise keep guest LR/PC as-is.
        let found = -1;
        for (let i = callStack.length - 1; i >= 0; i--) {
          const f = callStack[i];
          const rs = (f && typeof f === "object") ? f.returnSite : f;
          if (rs === retTarget) { found = i; break; }
        }
        if (found !== -1) {
          t7("H2-FOUND found=" + found + " ret=0x" + BigInt(retTarget).toString(16) + " startPc=0x" + BigInt(pc).toString(16) + " stack=" + callStack.map(f => "0x" + BigInt(f?.returnSite ?? f).toString(16)).join(","));
          const frame = callStack[found];
          callStack.length = found;
          const saved = (frame && typeof frame === "object") ? frame.savedLr : frame;
          setX(30, saved);
        } else if (!isValidDispatchTarget(retTarget) && callStack.length > 0) {
          // Guest stack corrupted (restored LR points into data/unmapped).
          // Resync to the shadow-stack caller's return site instead of
          // dispatching into garbage; the corrupt frame is abandoned.
          const frame = callStack.pop();
          console.warn("[dispatcher] invalid unwind target 0x" + retTarget.toString(16)
            + " resync to returnSite=0x" + BigInt(frame.returnSite).toString(16) + " dispatches=" + dispatches);
          resyncToFrame(frame);
        } else {
          // Unknown unwind/abnormal target: do not clobber guest LR/PC.
          // Drop stale shadow frames so future normal calls can resync cleanly.
          t7("H2-ABNORMAL ret=0x" + BigInt(retTarget).toString(16) + " startPc=0x" + BigInt(pc).toString(16));
          if (LC_ENV.LC_BLOCK_DEBUG) console.warn("[dispatcher] abnormal-ret target=0x" + BigInt(retTarget).toString(16) + " fromPc=0x" + BigInt(pc).toString(16) + " depth=" + callStack.length + " disp=" + dispatches + " stack=" + callStack.map((f, i) => i + ":rs=0x" + BigInt(f.returnSite ?? f).toString(16) + "/lr=0x" + BigInt(f.savedLr ?? 0n).toString(16)).join(","));
          callStack.length = 0;
        }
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
          veneerSteps = 0;
          if (typeof onDispatch === "function") onDispatch({ type: "stalled-plt", pc, nextPc: plt.target, dispatches, callDepth: callStack.length, gotSlot: plt.gotSlot, target: plt.target });
          setPc(plt.target);
          continue;
        }
        if (skipped.length) reportSkip(pc, getX(30));
        // Some translated batches contain untranslated thunk bodies (e.g. `b` trampolines).
        // Decode simple unconditional branches before falling back to synthetic return-0.
        const ins0 = readU32(pc);
        if (ins0 != null) {
          const op = ins0 >>> 26;
          if (op === 0b000101 || op === 0b100101) { // B / BL imm26
            let imm26 = ins0 & 0x03ffffff;
            if (imm26 & 0x02000000) imm26 -= 0x04000000;
            const target = BigInt.asUintN(64, pc + BigInt(imm26 * 4));
            const isBl = op === 0b100101;
            if (isBl) setX(30, BigInt.asUintN(64, pc + 4n));
            executed = true;
            dispatches++;
            veneerSteps = 0;
            if (typeof onDispatch === "function") onDispatch({ type: isBl ? "stalled-bl" : "stalled-b", pc, nextPc: target, dispatches, callDepth: callStack.length });
            setPc(target);
            continue;
          }
          if (((ins0 & 0xfffffc1f) >>> 0) === 0xd61f0000) { // BR/BLR/RET
            const rn = (ins0 >>> 5) & 0x1f;
            const target = rn === 31 ? (view().getBigUint64(statePointer + SP_OFFSET, true) ?? 0n) : getX(rn);
            const isLink = ((ins0 >>> 21) & 1) === 1; // BLR has bit21 set
            if (isLink) setX(30, BigInt.asUintN(64, pc + 4n));
            executed = true;
            dispatches++;
            veneerSteps = 0;
            if (typeof onDispatch === "function") onDispatch({ type: "stalled-br", pc, nextPc: target, dispatches, callDepth: callStack.length, rn });
            setPc(target);
            continue;
          }
          if (veneerSteps < 8 && executeVeneerLoadStore(ins0)) {
            veneerSteps++;
            executed = true;
            dispatches++;
            if (typeof onDispatch === "function") onDispatch({ type: "stalled-veneer", pc, nextPc: pc + 4n, dispatches, callDepth: callStack.length });
            setPc(pc + 4n);
            continue;
          }
        }
        // Untranslated/stub body in a translated batch can make no progress.
        const lr = getX(30);
        const topLevel = callStack.length === 0;
        const rootReturn = lr === RETURN_SENTINEL || (topLevel && lr === 0n);
        if (!rootReturn && lr !== 0n && lr !== pc) {
          const stallKey = pc.toString(16) + ":" + lr.toString(16);
          const seen = (stalledSyntheticCounts.get(stallKey) ?? 0) + 1;
          stalledSyntheticCounts.set(stallKey, seen);
          const pcKey = "pc:" + pc.toString(16);
          const seenPc = (stalledSyntheticCounts.get(pcKey) ?? 0) + 1;
          stalledSyntheticCounts.set(pcKey, seenPc);
          stalledSyntheticTotal++;
          if (seen === 1 || seen % 256 === 0) {
            console.warn("[dispatcher] stalled-pc synthetic return-0 at 0x" + pc.toString(16) + " lr=0x" + lr.toString(16) + " batch=" + batch.file + (seen > 1 ? " seen=" + seen : ""));
          }
          if (seen > 16 || seenPc > 64 || stalledSyntheticTotal > 256) {
            throw new Error("Stalled-PC synthetic return loop detected at guestPc=0x" + pc.toString(16)
              + " lr=0x" + lr.toString(16) + " batch=" + batch.file + " seen=" + seen + " seenPc=" + seenPc
              + " total=" + stalledSyntheticTotal
              + " dispatches=" + dispatches + " callDepth=" + callStack.length);
          }
          // If there's a registered function override for this PC, call it instead of synthetic return-0.
          const override = functionOverrides.get(pc);
          if (override !== undefined) {
            const result = await override(runtime.getCurrentThread ? runtime.getCurrentThread() : null, {
              getX: (n) => getX(n),
              setX: (n, v) => setX(n, v),
              getPc: () => getPc(),
              setPc: (v) => setPc(v),
              getSp: () => getSp(),
              getLR: () => getLR(),
            });
            if (result?.continue === false) {
              setX(0n, result?.value ?? 0n);
              setPc(result?.nextPc ?? lr);
            }
            executed = true;
            dispatches++;
            veneerSteps = 0;
          } else {
            setX(0, 0n);
            setPc(lr);
            executed = true;
            dispatches++;
            veneerSteps = 0;
          }
          if (topLevel) {
            return { executed: true, returned: true, reason: "stalled-fallback-return", pc: lr, nextPc: lr, dispatches, callDepth: 0, batch: batch.index };
          }
          { const f = callStack.pop(); const saved = (f && typeof f === "object") ? f.savedLr : f; if (saved !== undefined) setX(30, saved); }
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
          const i0 = readU32(pc), i1 = readU32(pc + 4n), i2 = readU32(pc + 8n), i3 = readU32(pc + 12n);
          pltProbe = { ins0: i0==null?null:"0x"+i0.toString(16), ins1: i1==null?null:"0x"+i1.toString(16), ins2: i2==null?null:"0x"+i2.toString(16), ins3: i3==null?null:"0x"+i3.toString(16) };
        } catch (e) { pltProbe = { error: String(e) }; }
        // Truly unmapped PC: not in any batch, not an import, not a decodable
        // instruction. Recover by returning to LR so the guest can continue
        // after an untranslated indirect branch/return landed on a bad address.
        if (lr !== 0n && lr !== pc) {
          const key = "unmapped:" + lr.toString(16);
          const seen = (unmappedPcrecoveries.get(key) ?? 0) + 1;
          unmappedPcrecoveries.set(key, seen);
          if (seen <= 8) {
            console.warn("[dispatcher] unmapped-pc recovery at 0x" + pc.toString(16) + " -> lr=0x" + lr.toString(16) + " batch=" + batch.file + (seen > 1 ? " seen=" + seen : ""));
          }
          setX(0, 0n);
          setPc(lr);
          executed = true;
          dispatches++;
          veneerSteps = 0;
          continue;
        }
        return { executed: true, returned: false, reason: "stalled-pc", pc: nextPc, nextPc, dispatches, callDepth: callStack.length, callStack, batch: batch.index, lastBatch: batch, lastPc: pc, pltProbe };
      }
      veneerSteps = 0;
      // A normal branch or tail call can move directly into another batch.
      // The next loop iteration resolves that PC or reports a true unmapped edge.
    }

    return { executed, returned: false, reason: "dispatch-budget", pc: getPc(), nextPc: getPc(), dispatches, callDepth: callStack.length, callStack };
  }

  return Object.freeze({
    run,
    registerFunctionOverride,
    clear() { cache.clear(); cachedSourceBytes = 0; },
    stats() { return { cachedBatches: cache.size, cachedSourceBytes, maxSourceBytes, loadingBatches: inflight.size, cacheHits, loads, functionOverrides: functionOverrides.size, trapRecoveries, stalledSyntheticTotal }; },
    batchCount: batches.length
  });
}
