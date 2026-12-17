const EINVAL = 22;
const ENOMEM = 12;
const ENOSYS = 38;
const MAP_FAILED = 0xffffffffffffffffn;
const MAX_MMAP_BYTES = 1024 * 1024 * 1024;

function setErrno(guest, value) {
  const threadPointer = guest.getTpidrEl0?.() ?? 0n;
  if (threadPointer === 0n) return;
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  guest.writeGuest(threadPointer + 0x100n, bytes);
}

const f32Buf = new DataView(new ArrayBuffer(4));
const f64Buf = new DataView(new ArrayBuffer(8));
function argF32(guest, i) {
  f32Buf.setUint32(0, Number(guest.getV(i).low & 0xffffffffn), true);
  return f32Buf.getFloat32(0, true);
}
function retF32(guest, value) {
  f32Buf.setFloat32(0, value, true);
  guest.setV(0, BigInt(f32Buf.getUint32(0, true)));
}
function argF64(guest, i) {
  f64Buf.setBigUint64(0, guest.getV(i).low, true);
  return f64Buf.getFloat64(0, true);
}
function retF64(guest, value) {
  f64Buf.setFloat64(0, value, true);
  guest.setV(0, f64Buf.getBigUint64(0, true));
}

// libm imports: the game's math-heavy init loops (sin/cos tables, vector
// normalization) never terminate when these fall through to the return-0 stub.
function installLibm(handlers) {
  const unaryF32 = { sinf: Math.sin, cosf: Math.cos, tanf: Math.tan, asinf: Math.asin, acosf: Math.acos, atanf: Math.atan, expf: Math.exp, exp2f: (x) => 2 ** x, expm1f: Math.expm1, logf: Math.log, log2f: Math.log2, log10f: Math.log10, log1pf: Math.log1p, sqrtf: Math.sqrt, cbrtf: Math.cbrt, fabsf: Math.abs, roundf: Math.round, floorf: Math.floor, ceilf: Math.ceil, truncf: Math.trunc };
  const unaryF64 = { sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, asinh: Math.asinh, acosh: Math.acosh, atanh: Math.atanh, exp: Math.exp, exp2: (x) => 2 ** x, expm1: Math.expm1, log: Math.log, log2: Math.log2, log10: Math.log10, log1p: Math.log1p, sqrt: Math.sqrt, cbrt: Math.cbrt, fabs: Math.abs };
  const binaryF32 = { atan2f: Math.atan2, powf: Math.pow, fmodf: (x, y) => x % y, hypotf: Math.hypot, fminf: Math.min, fmaxf: Math.max };
  const binaryF64 = { atan2: Math.atan2, pow: Math.pow, fmod: (x, y) => x % y, hypot: Math.hypot, fmin: Math.min, fmax: Math.max };
  for (const [name, fn] of Object.entries(unaryF32)) {
    handlers[name] = (guest) => retF32(guest, Math.fround(fn(argF32(guest, 0))));
  }
  for (const [name, fn] of Object.entries(unaryF64)) {
    handlers[name] = (guest) => retF64(guest, fn(argF64(guest, 0)));
  }
  for (const [name, fn] of Object.entries(binaryF32)) {
    handlers[name] = (guest) => retF32(guest, Math.fround(fn(argF32(guest, 0), argF32(guest, 1))));
  }
  for (const [name, fn] of Object.entries(binaryF64)) {
    handlers[name] = (guest) => retF64(guest, fn(argF64(guest, 0), argF64(guest, 1)));
  }
  handlers.ldexpf = (guest) => retF32(guest, argF32(guest, 0) * 2 ** Number(BigInt.asIntN(32, guest.getX(0))));
  handlers.ldexp = (guest) => retF64(guest, argF64(guest, 0) * 2 ** Number(BigInt.asIntN(32, guest.getX(0))));
  handlers.scalbn = handlers.ldexp;
  handlers.nanf = (guest) => retF32(guest, NaN);
  handlers.nan = (guest) => retF64(guest, NaN);
  handlers.frexpf = (guest) => {
    const x = argF32(guest, 0);
    let e = 0;
    const m = x === 0 || !Number.isFinite(x) ? x : (() => { const s = Math.sign(x); const a = Math.abs(x); const p = Math.floor(Math.log2(a)) + 1; e = p; return s * (a / 2 ** p); })();
    const out = new DataView(new ArrayBuffer(4)); out.setInt32(0, e, true);
    guest.writeGuest(guest.getX(0), new Uint8Array(out.buffer));
    return retF32(guest, m);
  };
  handlers.frexp = (guest) => {
    const x = argF64(guest, 0);
    let e = 0;
    const m = x === 0 || !Number.isFinite(x) ? x : (() => { const s = Math.sign(x); const a = Math.abs(x); const p = Math.floor(Math.log2(a)) + 1; e = p; return s * (a / 2 ** p); })();
    const out = new DataView(new ArrayBuffer(4)); out.setInt32(0, e, true);
    guest.writeGuest(guest.getX(0), new Uint8Array(out.buffer));
    return retF64(guest, m);
  };
  handlers.modff = (guest) => {
    const x = argF32(guest, 0); const ip = Math.trunc(x);
    const out = new DataView(new ArrayBuffer(4)); out.setFloat32(0, ip, true);
    guest.writeGuest(guest.getX(0), new Uint8Array(out.buffer));
    return retF32(guest, Math.fround(x - ip));
  };
  handlers.modf = (guest) => {
    const x = argF64(guest, 0); const ip = Math.trunc(x);
    const out = new DataView(new ArrayBuffer(8)); out.setFloat64(0, ip, true);
    guest.writeGuest(guest.getX(0), new Uint8Array(out.buffer));
    return retF64(guest, x - ip);
  };
  handlers.sincosf = (guest) => {
    const x = argF32(guest, 0);
    const s = new DataView(new ArrayBuffer(4)); s.setFloat32(0, Math.sin(x), true);
    const c = new DataView(new ArrayBuffer(4)); c.setFloat32(0, Math.cos(x), true);
    guest.writeGuest(guest.getX(0), new Uint8Array(s.buffer));
    guest.writeGuest(guest.getX(1), new Uint8Array(c.buffer));
  };
  handlers.ilogbf = (guest) => {
    const x = argF32(guest, 0);
    guest.setX(0, BigInt(x === 0 ? 0x80000000 - 0x100000000 : Math.floor(Math.log2(Math.abs(x))) + 1));
  };
}

/** Register libc/libm imports that used to fall through to the return-0 stub. */
export function registerBionicLibcImports(runtime, importStubs) {
  if (runtime == null || typeof runtime.registerImport !== "function") {
    throw new TypeError("A guest execution runtime with registerImport() is required");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");

  const handlers = {
    // Linux mmap(addr, length, prot, flags, fd, offset). The runtime allocator
    // already hands out zero-filled RW pages, so anonymous mappings need no
    // separate permission tracking; munmap/mprotect/madvise are no-ops.
    mmap(guest) {
      const length = Number(guest.getX(1));
      const flags = Number(guest.getX(3));
      const fd = BigInt.asIntN(64, guest.getX(4));
      const offset = guest.getX(5);
      if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_MMAP_BYTES
          || (fd !== -1n && (flags & 0x20) === 0) || ((flags & 0x20) === 0 && offset !== 0n)) {
        setErrno(guest, EINVAL);
        guest.setX(0, MAP_FAILED);
        return;
      }
      try {
        const aligned = Math.ceil(length / 4096) * 4096;
        const allocated = runtime.guestMemory?.allocateRuntime(aligned, 4096, "mmap");
        if (allocated === undefined) {
          setErrno(guest, ENOMEM);
          guest.setX(0, MAP_FAILED);
          return;
        }
        guest.setX(0, BigInt(allocated));
      } catch {
        setErrno(guest, ENOMEM);
        guest.setX(0, MAP_FAILED);
      }
    },
    munmap(guest) {
      guest.setX(0, 0n);
    },
    mprotect(guest) {
      guest.setX(0, 0n);
    },
    madvise(guest) {
      guest.setX(0, 0n);
    },
    __errno(guest) {
      const threadPointer = guest.getTpidrEl0?.() ?? 0n;
      guest.setX(0, threadPointer === 0n ? 0n : threadPointer + 0x100n);
    },
    // Epoll is used only by background network worker threads. The emulated
    // socket layer never produces events, so a negative timeout must park the
    // caller (a tight return-0 loop starves the cooperative scheduler).
    epoll_create(guest) {
      guest.setX(0, 1000n + BigInt(epollFds++));
    },
    epoll_create1(guest) {
      return handlers.epoll_create(guest);
    },
    epoll_ctl(guest) {
      guest.setX(0, 0n);
    },
    epoll_wait(guest) {
      const timeout = Number(BigInt.asIntN(32, guest.getX(3)));
      if (timeout < 0) {
        const tid = runtime.getCurrentThread?.() ?? null;
        if (tid !== null && runtime.blockThread?.(tid, "epoll-wait") === true) {
          runtime.requestYield?.();
          return;
        }
      }
      guest.setX(0, 0n);
    },
  };
  let epollFds = 0;
  installLibm(handlers);

  const registered = [];
  const seen = new Set();
  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || stub.address === undefined) {
      throw new TypeError("Malformed Bionic libc import stub");
    }
    const address = BigInt(stub.address);
    const key = address.toString(16) + ":" + stub.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const handler = handlers[stub.name];
    if (!handler) continue;
    runtime.registerImport(address, handler, stub.name);
    registered.push({ name: stub.name, address: "0x" + address.toString(16) });
  }
  return Object.freeze({ registered: Object.freeze(registered) });
}
