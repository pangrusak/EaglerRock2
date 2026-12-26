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

const DL_PHDR_INFO_SIZE = 64;
const ELF64_PHDR_SIZE = 56;

function writeU64(view, offset, value) {
  view.setBigUint64(offset, BigInt(value), true);
}

/** Encode a library's ELF program headers into the guest layout expected by libc++'s unwinder. */
function encodeDlIteratePhdrRecord(library) {
  const phdrs = library.programHeaders ?? [];
  const nameBytes = new TextEncoder().encode(library.soname + "\0");
  const phdrOffset = DL_PHDR_INFO_SIZE;
  const nameOffset = phdrOffset + phdrs.length * ELF64_PHDR_SIZE;
  const bytes = new Uint8Array(nameOffset + nameBytes.length);
  const view = new DataView(bytes.buffer);
  bytes.set(nameBytes, nameOffset);
  for (let index = 0; index < phdrs.length; index++) {
    const phdr = phdrs[index], offset = phdrOffset + index * ELF64_PHDR_SIZE;
    view.setUint32(offset, phdr.type, true);
    view.setUint32(offset + 4, phdr.flags, true);
    writeU64(view, offset + 8, phdr.fileOffset);
    writeU64(view, offset + 16, phdr.virtualAddress);
    writeU64(view, offset + 24, 0);
    writeU64(view, offset + 32, phdr.fileSize);
    writeU64(view, offset + 40, phdr.memorySize);
    writeU64(view, offset + 48, phdr.alignment);
  }
  return { bytes, phdrOffset, nameOffset, phdrCount: phdrs.length };
}

/** Register libc/libm imports that used to fall through to the return-0 stub. */
export function registerBionicLibcImports(runtime, importStubs, options = {}) {
  if (runtime == null || typeof runtime.registerImport !== "function") {
    throw new TypeError("A guest execution runtime with registerImport() is required");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");
  const librarySet = options?.librarySet ?? null;
  const errorBuffers = new Map();
  const errorMessages = new Map([
    [0, "Success"], [1, "Operation not permitted"], [2, "No such file or directory"],
    [4, "Interrupted system call"], [5, "Input/output error"], [9, "Bad file descriptor"],
    [11, "Resource temporarily unavailable"], [12, "Cannot allocate memory"],
    [13, "Permission denied"], [14, "Bad address"], [17, "File exists"],
    [20, "Not a directory"], [21, "Is a directory"], [22, "Invalid argument"],
    [28, "No space left on device"], [32, "Broken pipe"], [34, "Numerical result out of range"],
    [38, "Function not implemented"], [110, "Connection timed out"]
  ]);
  function writeError(guest, dest, capacity) {
    const number = Number(BigInt.asIntN(32, guest.getX(0)));
    const text = errorMessages.get(number) ?? "Unknown error " + number;
    const bytes = new TextEncoder().encode(text + "\0");
    const size = Math.min(bytes.length, Number(capacity));
    if (size > 0) {
      bytes[size - 1] = 0;
      guest.writeGuest(dest, bytes.subarray(0, size));
    }
    return size < bytes.length ? 34 : errorMessages.has(number) ? 0 : EINVAL;
  }

  const handlers = {
    ldiv(guest) {
      const n = BigInt.asIntN(64, guest.getX(0));
      const d = BigInt.asIntN(64, guest.getX(1));
      // AArch64 returns both long fields of ldiv_t in general registers.
      const quotient = d === 0n ? 0n : n / d;
      guest.setX(0, BigInt.asUintN(64, quotient));
      guest.setX(1, BigInt.asUintN(64, n - quotient * d));
    },
    socket(guest) {
      // No browser transport for POSIX sockets. A zero result would give
      // callers a valid-looking descriptor referring to stdin.
      setErrno(guest, ENOSYS);
      guest.setX(0, 0xffffffffn);
    },
    atoi(guest) {
      const prefix = /^[\t-\r ]*([+-]?\d+)/.exec(guest.readCString(guest.getX(0)));
      guest.setX(0, BigInt.asUintN(32, BigInt(prefix?.[1] ?? 0)));
    },
    strtof(guest) {
      const start = guest.getX(0), end = guest.getX(1);
      const match = /^[\t-\r ]*([+-]?)(inf(?:inity)?|nan(?:\(\w*\))?|0x(?:[\da-f]+\.?[\da-f]*|\.[\da-f]+)(?:p[+-]?\d+)?|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i.exec(guest.readCString(start));
      if (end !== 0n) {
        const pointer = new DataView(new ArrayBuffer(8));
        pointer.setBigUint64(0, start + BigInt(match?.[0].length ?? 0), true);
        guest.writeGuest(end, new Uint8Array(pointer.buffer));
      }
      if (!match) return retF32(guest, 0);
      const token = match[2].toLowerCase();
      let value;
      if (token.startsWith("inf")) value = Infinity;
      else if (token.startsWith("nan")) value = NaN;
      else if (token.startsWith("0x")) {
        const [digits, exponent = "0"] = token.slice(2).split("p");
        const fraction = digits.includes(".") ? digits.length - digits.indexOf(".") - 1 : 0;
        value = parseInt(digits.replace(".", ""), 16) * 2 ** (Number(exponent) - 4 * fraction);
      } else value = Number(token);
      const result = Math.fround(match[1] === "-" ? -value : value);
      if (!/^(inf|nan)/.test(token) && (!Number.isFinite(result) || (result === 0 && value !== 0))) {
        setErrno(guest, 34);
      }
      retF32(guest, result);
    },
    strerror(guest) {
      const thread = guest.getTpidrEl0?.() ?? 0n;
      if (!errorBuffers.has(thread)) {
        errorBuffers.set(thread, runtime.guestMemory.allocateRuntime(128, 8, "strerror"));
      }
      const dest = errorBuffers.get(thread);
      writeError(guest, dest, 128);
      guest.setX(0, dest);
    },
    strerror_r(guest) {
      guest.setX(0, BigInt(writeError(guest, guest.getX(1), guest.getX(2))));
    },
    // Linux mmap(addr, length, prot, flags, fd, offset). The runtime allocator
    // already hands out zero-filled RW pages, so anonymous mappings need no
    // separate permission tracking; munmap/mprotect/madvise are no-ops.
    mmap(guest) {
      const length = Number(guest.getX(1));
      const flags = Number(guest.getX(3));
      const fd = BigInt.asIntN(64, guest.getX(4));
      const offset = guest.getX(5);
      const window = runtime.guestMemory?.reservationWindow;
      if (length >= 64 * 1024 * 1024) {
        options.logFileOutput?.(4, "[mmap] length=" + length + " hint=0x" + guest.getX(0).toString(16)
          + " prot=" + guest.getX(2) + " flags=0x" + flags.toString(16)
          + " used=" + runtime.guestMemory?.usedBytes + " lr=0x" + guest.getX(30).toString(16));
      }
      if (window && (flags & 0x20) && (flags & 0x10) && window.contains(guest.getX(0))) {
        try {
          if (guest.getX(2) === 0n || window.commit(guest.getX(0), length)) return;
        } catch (error) { options.logFileOutput?.(5, "[mmap] " + error.message); }
        setErrno(guest, ENOMEM);
        guest.setX(0, MAP_FAILED);
        return;
      }
      if (window?.allocate && (flags & 0x20) && !(flags & 0x10) && (flags & 0x4000)
          && guest.getX(2) !== 0n) {
        const aligned = Math.ceil(length / 4096) * 4096;
        const arena = 32 * 1024 * 1024;
        const hint = guest.getX(0);
        const alignment = aligned >= arena && hint !== 0n && hint % BigInt(arena) === 0n ? arena : 4096;
        const allocated = window.allocate(aligned, alignment, false);
        if (allocated !== null) {
          guest.setX(0, allocated);
          options.logFileOutput?.(4, "[mmap] no-reserve arena addr=0x" + allocated.toString(16)
            + " length=" + aligned + " used=" + runtime.guestMemory?.usedBytes);
          return;
        }
      }
      if (window && (flags & 0x20) && !(flags & 0x10) && guest.getX(2) === 0n && length > MAX_MMAP_BYTES) {
        const address = window.reserve(length);
        if (address !== null) {
          guest.setX(0, address);
          return;
        }
      }
      if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_MMAP_BYTES
          || (fd !== -1n && (flags & 0x20) === 0) || ((flags & 0x20) === 0 && offset !== 0n)) {
        setErrno(guest, EINVAL);
        guest.setX(0, MAP_FAILED);
        return;
      }
      try {
        const aligned = Math.ceil(length / 4096) * 4096;
        // Preserve 32 MiB arena alignment when relocating large anonymous hints.
        const arena = 32 * 1024 * 1024;
        const hint = guest.getX(0);
        const alignment = (flags & 0x20) && !(flags & 0x10) && aligned >= arena &&
          hint !== 0n && hint % BigInt(arena) === 0n ? arena : 4096;
        const allocated = runtime.guestMemory?.allocateRuntime(aligned, 4096, "mmap", alignment);
        if (allocated === undefined) {
          setErrno(guest, ENOMEM);
          guest.setX(0, MAP_FAILED);
          return;
        }
        guest.setX(0, BigInt(allocated));
      } catch (error) {
        options.logFileOutput?.(5, "[mmap] failed length=" + length + " " + error.message);
        setErrno(guest, ENOMEM);
        guest.setX(0, MAP_FAILED);
      }
    },
    munmap(guest) {
      const address = guest.getX(0);
      const length = Number(guest.getX(1));
      const releasedLength = Number.isSafeInteger(length) && length > 0
        ? Math.ceil(length / 4096) * 4096 : 0;
      const window = runtime.guestMemory?.reservationWindow;
      const releasedWindow = releasedLength > 0 && (address & 4095n) === 0n
        && window?.release?.(address, releasedLength) === true;
      if (!releasedLength || (address & 4095n) !== 0n
          || (!releasedWindow && !runtime.guestMemory?.freeRuntime(address, releasedLength))) {
        setErrno(guest, EINVAL);
        guest.setX(0, 0xffffffffffffffffn);
        return;
      }
      if (releasedLength >= 64 * 1024 * 1024) {
        options.logFileOutput?.(4, "[munmap] length=" + releasedLength + " addr=0x" + address.toString(16)
          + " used=" + runtime.guestMemory?.usedBytes);
      }
      guest.setX(0, 0n);
    },
    mprotect(guest) {
      const window = runtime.guestMemory?.reservationWindow;
      if (window?.contains(guest.getX(0)) && guest.getX(2) !== 0n) {
        try {
          if (!window.commit(guest.getX(0), Number(guest.getX(1)))) throw new RangeError("Invalid guest commit");
        } catch (error) {
          options.logFileOutput?.(5, "[mprotect] " + error.message);
          setErrno(guest, ENOMEM);
          guest.setX(0, 0xffffffffn);
          return;
        }
      }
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
    // libc++_shared links its own DWARF unwinder, which locates FDEs by
    // walking loaded DSOs through dl_iterate_phdr. Without this callback
    // every C++ exception fails to find a handler.
    async dl_iterate_phdr(guest) {
      const callback = guest.getX(0), data = guest.getX(1);
      const libraries = (librarySet?.initializationOrder ?? [])
        .filter(library => !library.external && (library.programHeaders?.length ?? 0) > 0);
      let result = 0n;
      for (const library of libraries) {
        const record = encodeDlIteratePhdrRecord(library);
        let scratch = null;
        try {
          scratch = runtime.guestMemory.allocateRuntime(record.bytes.byteLength, 16, "dl-phdr");
          guest.writeGuest(scratch, record.bytes);
          const info = new Uint8Array(DL_PHDR_INFO_SIZE);
          const view = new DataView(info.buffer);
          writeU64(view, 0, library.loadBias);
          writeU64(view, 8, scratch + BigInt(record.nameOffset));
          writeU64(view, 16, scratch + BigInt(record.phdrOffset));
          view.setUint16(24, record.phdrCount, true);
          writeU64(view, 32, BigInt(libraries.length));
          writeU64(view, 40, 0n);
          writeU64(view, 48, BigInt(library.tlsModuleId ?? 0));
          writeU64(view, 56, 0n);
          guest.writeGuest(scratch, info);
          const reply = await guest.callGuestFunction(callback,
            [scratch, BigInt(DL_PHDR_INFO_SIZE), data]);
          result = BigInt.asIntN(32, reply.x0);
          if (result !== 0n) break;
        } finally {
          if (scratch !== null) runtime.guestMemory.freeRuntime(scratch);
        }
      }
      guest.setX(0, BigInt.asUintN(64, result));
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
