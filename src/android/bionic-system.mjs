const EINVAL = 22;
const LC_ENV = typeof process !== "undefined" ? process.env : {};
const ENAMETOOLONG = 36;
const MAX_RANDOM_BYTES = 1024 * 1024;
const PAGE_SIZE = 4096;
const EPERM = 1;
const ENOMEM = 12;
const EFAULT = 14;
const EIO = 5;
const ENOSYS = 38;
const MAX_SLEEP_NS = 31536000000000000n;

function asBigInt(value, label) {
  try { return BigInt(value); } catch { throw new TypeError(label + " must be an integer"); }
}

function writeI64(guest, address, value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigInt64(0, BigInt.asIntN(64, BigInt(value)), true);
  guest.writeGuest(address, bytes);
}

function writeU32(guest, address, value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  guest.writeGuest(address, bytes);
}

function setErrno(guest, value) {
  const threadPointer = guest.getTpidrEl0?.() ?? 0n;
  if (threadPointer === 0n) return;
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  guest.writeGuest(threadPointer + 0x100n, bytes);
}

function fail(guest, error) {
  setErrno(guest, error);
  guest.setX(0, 0xffffffffffffffffn);
}

function readTimespec(guest, address) {
  if (address === 0n) throw new TypeError("timespec pointer is null");
  const bytes = guest.readGuest(address, 16);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seconds = view.getBigInt64(0, true);
  const nanoseconds = view.getBigInt64(8, true);
  if (seconds < 0n || nanoseconds < 0n || nanoseconds >= 1_000_000_000n) {
    throw new RangeError("timespec has invalid seconds or nanoseconds");
  }
  return seconds * 1_000_000_000n + nanoseconds;
}

async function sleepNanoseconds(total) {
  const maxChunk = 2_147_483_647_000_000n;
  let remaining = total;
  while (remaining > 0n) {
    const chunk = remaining > maxChunk ? maxChunk : remaining;
    const milliseconds = Number(chunk / 1_000_000n) + (chunk % 1_000_000n ? 1 : 0);
    await new Promise(resolve => setTimeout(resolve, milliseconds));
    remaining -= chunk;
  }
}

function readCString(guest, address, maximum = 1024 * 1024) {
  if (address === 0n) throw new TypeError("C string pointer is null");
  const bytes = [];
  for (let offset = 0; offset < maximum; offset++) {
    const byte = guest.readGuest(address + BigInt(offset), 1)[0];
    if (byte === 0) return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
    bytes.push(byte);
  }
  throw new RangeError("C string exceeds the configured read limit");
}

function writeCString(guest, address, capacity, value) {
  if (address === 0n || capacity <= 0) return false;
  const encoded = new TextEncoder().encode(value);
  if (encoded.length + 1 > capacity) return false;
  const bytes = new Uint8Array(encoded.length + 1);
  bytes.set(encoded);
  guest.writeGuest(address, bytes);
  return true;
}

function fillRandom(guest, address, length, randomBytes) {
  if (address === 0n || length < 0 || length > MAX_RANDOM_BYTES) return false;
  let offset = 0;
  while (offset < length) {
    const count = Math.min(65536, length - offset);
    const bytes = randomBytes(count);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== count) {
      throw new TypeError("Secure random provider returned an invalid byte array");
    }
    guest.writeGuest(address + BigInt(offset), bytes);
    offset += count;
  }
  return true;
}

/** Register a bounded set of Android/Linux process and clock imports. */
export function registerBionicSystemImports(runtime, importStubs, {
  apiLevel = null,
  hostname = "eaglerrock",
  release = "5.10.0-eaglerrock",
  version = "#1 SMP PREEMPT",
  machine = "aarch64",
  monotonicNow = () => globalThis.performance?.now?.() ?? null,
  realtimeNow = () => Date.now(),
  randomBytes = length => {
    if (typeof globalThis.crypto?.getRandomValues !== "function") return null;
    const bytes = new Uint8Array(length);
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  },
  onLog = () => {}
} = {}) {
  if (runtime == null || typeof runtime.registerImport !== "function") {
    throw new TypeError("A guest execution runtime with registerImport() is required");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");
  if (apiLevel !== null && (!Number.isInteger(apiLevel) || apiLevel < 1 || apiLevel > 1000)) {
    throw new RangeError("Android API level must be a positive integer");
  }
  if (typeof hostname !== "string" || hostname.length === 0 || hostname.length > 64) {
    throw new TypeError("Invalid guest hostname");
  }

  if (typeof onLog !== "function") throw new TypeError("onLog must be a function");
  let minimumLogPriority = 2;
  const emitLog = (priority, tag, message) => {
    const entry = Object.freeze({ priority: Number(priority) | 0, tag: String(tag || "EaglerRock"), message: String(message ?? "") });
    if (entry.priority >= minimumLogPriority) onLog(entry);
    return entry.message.length;
  };
  function formatLog(guest, formatPointer, vaList = 0n) {
    const format = readCString(guest, formatPointer, 65536);
    let argument = 3;
    let stack, grTop, grOffs;
    if (vaList) {
      // AAPCS64 va_list has separate integer and vector register save areas.
      const bytes = guest.readGuest(vaList, 32);
      const va = new DataView(bytes.buffer, bytes.byteOffset, 32);
      stack = va.getBigUint64(0, true);
      grTop = va.getBigUint64(8, true);
      grOffs = va.getInt32(24, true);
    }
    const nextArgument = () => {
      if (vaList) {
        const address = grOffs < 0 ? grTop + BigInt(grOffs) : stack;
        if (grOffs < 0) grOffs += 8;
        else stack += 8n;
        const bytes = guest.readGuest(address, 8);
        return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
      }
      if (argument <= 7) return guest.getX(argument++);
      const stackPointer = guest.getSp?.();
      if (stackPointer == null) throw new RangeError("Variadic Android log arguments exceed available registers");
      const value = new DataView(guest.readGuest(stackPointer + BigInt((argument++ - 8) * 8), 8).buffer).getBigUint64(0, true);
      return value;
    };
    return format.replace(/%%|%([-+ #0]*)(\d*)(?:\.(\d+))?(hh|h|ll|l|z|t|j)?([diuoxXpcsfFeEgGaA])/g,
      (token, flags = "", width = "", precision = "", length = "", specifier = "") => {
        if (token === "%%") return "%";
        if ("fFeEgGaA".includes(specifier)) return "<float>";
        const value = nextArgument();
        const is64 = ["l", "ll", "z", "t", "j"].includes(length);
        const signed = BigInt.asIntN(is64 ? 64 : 32, value);
        let rendered;
        if (specifier === "s") rendered = value === 0n ? "(null)" : readCString(guest, value, 65536);
        else if (specifier === "c") rendered = String.fromCharCode(Number(value & 0xffn));
        else if (specifier === "p") rendered = "0x" + value.toString(16);
        else if (specifier === "d" || specifier === "i") rendered = signed.toString(10);
        else if (specifier === "u") rendered = BigInt.asUintN(is64 ? 64 : 32, value).toString(10);
        else if (specifier === "x") rendered = BigInt.asUintN(is64 ? 64 : 32, value).toString(16);
        else if (specifier === "X") rendered = BigInt.asUintN(length === "ll" || length === "j" ? 64 : 32, value).toString(16).toUpperCase();
        else if (specifier === "o") rendered = BigInt.asUintN(is64 ? 64 : 32, value).toString(8);
        else rendered = token;
        if (precision) rendered = rendered.length < Number(precision) ? rendered.padStart(Number(precision), "0") : rendered;
        if (width) rendered = rendered.length < Number(width)
          ? (flags.includes("-") ? rendered.padEnd(Number(width), " ") : rendered.padStart(Number(width), flags.includes("0") ? "0" : " "))
          : rendered;
        return rendered;
      });
  }

  let abortMessage = "";
  function fillGuestRandom(guest, pointer, length, flags) {
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RANDOM_BYTES
        || (flags & ~3) !== 0 || (length > 0 && pointer === 0n)) {
      return fail(guest, EINVAL);
    }
    if (length === 0) return guest.setX(0, 0n);
    try {
      let offset = 0;
      while (offset < length) {
        const count = Math.min(65536, length - offset);
        const bytes = randomBytes(count);
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== count) {
          return fail(guest, ENOSYS);
        }
        guest.writeGuest(pointer + BigInt(offset), bytes);
        offset += count;
      }
      guest.setX(0, BigInt(length));
    } catch (error) {
      if (error instanceof RangeError) fail(guest, EFAULT);
      else throw error;
    }
  }
  const handlers = {
    __android_log_write(guest) {
      try { emitLog(guest.getX(0), readCString(guest, guest.getX(1)), readCString(guest, guest.getX(2))); guest.setX(0, 1n); }
      catch (error) { fail(guest, error instanceof RangeError ? EINVAL : EFAULT); }
    },
    __android_log_buf_write(guest) {
      try { emitLog(guest.getX(1), readCString(guest, guest.getX(2)), readCString(guest, guest.getX(3))); guest.setX(0, 1n); }
      catch (error) { fail(guest, error instanceof RangeError ? EINVAL : EFAULT); }
    },
    __android_log_print(guest) {
      try { guest.setX(0, BigInt(emitLog(guest.getX(0), readCString(guest, guest.getX(1)), formatLog(guest, guest.getX(2))))); }
      catch (error) { fail(guest, error instanceof RangeError ? EINVAL : EFAULT); }
    },
    __android_log_vprint(guest) {
      try {
        let message;
        try { message = formatLog(guest, guest.getX(2), guest.getX(3)); }
        catch { message = readCString(guest, guest.getX(2), 65536); }
        guest.setX(0, BigInt(emitLog(guest.getX(0), readCString(guest, guest.getX(1)), message)));
      }
      catch (error) { fail(guest, error instanceof RangeError ? EINVAL : EFAULT); }
    },
    __android_log_assert(guest) {
      try {
        const condition = guest.getX(0) === 0n ? "" : readCString(guest, guest.getX(0), 65536);
        const tag = readCString(guest, guest.getX(1), 256);
        const message = guest.getX(2) === 0n ? "" : readCString(guest, guest.getX(2), 65536);
        emitLog(6, tag, (condition ? "(" + condition + ") " : "") + message);
      } catch {}
      guest.setX(0, 0n);
      return;
    },
    __android_log_is_loggable(guest) {
      guest.setX(0, guest.getX(0) >= BigInt(minimumLogPriority) ? 1n : 0n);
    },
    __android_log_set_minimum_priority(guest) {
      const previous = minimumLogPriority;
      minimumLogPriority = Math.max(2, Math.min(7, Number(BigInt.asIntN(32, guest.getX(0)))));
      guest.setX(0, BigInt(previous));
    },
    __android_log_get_minimum_priority(guest) { guest.setX(0, BigInt(minimumLogPriority)); },
    android_set_abort_message(guest) {
      try { abortMessage = guest.getX(0) === 0n ? "" : readCString(guest, guest.getX(0), 65536); } catch { abortMessage = "<unreadable>"; }
      try { onLog({ priority: 6, tag: "libc", message: "android_set_abort_message: " + abortMessage }); } catch {}
      guest.setX(0, 0n);
    },
    syslog(guest) {
      try {
        const priority = Number(BigInt.asIntN(32, guest.getX(0)));
        const format = guest.getX(1) === 0n ? "" : readCString(guest, guest.getX(1), 65536);
        let argument = 2;
        const nextArgument = () => {
          if (argument <= 7) return guest.getX(argument++);
          const stackPointer = guest.getSp?.();
          if (stackPointer == null) return 0n;
          const value = new DataView(guest.readGuest(stackPointer + BigInt((argument++ - 8) * 8), 8).buffer).getBigUint64(0, true);
          return value;
        };
        const message = format.replace(/%%|%([-+ #0]*)(\d*)(?:\.(\d+))?(hh|h|ll|l|z|t|j)?([diuoxXpsc])/g,
          (token, _flags = "", _width = "", _precision = "", length = "", specifier = "") => {
            if (token === "%%") return "%";
            const value = nextArgument();
            const is64 = ["l", "ll", "z", "t", "j"].includes(length);
            if (specifier === "s") return value === 0n ? "(null)" : readCString(guest, value, 65536);
            if (specifier === "c") return String.fromCharCode(Number(value & 0xffn));
            if (specifier === "p") return "0x" + BigInt.asUintN(64, value).toString(16);
            if (specifier === "d" || specifier === "i") return BigInt.asIntN(is64 ? 64 : 32, value).toString(10);
            if (specifier === "u") return BigInt.asUintN(is64 ? 64 : 32, value).toString(10);
            if (specifier === "x") return BigInt.asUintN(is64 ? 64 : 32, value).toString(16);
            if (specifier === "o") return BigInt.asUintN(is64 ? 64 : 32, value).toString(8);
            return token;
          });
        emitLog(priority, "syslog", message);
      } catch {}
      guest.setX(0, 0n);
    },
    getpid(guest) { guest.setX(0, 1n); },
    android_get_device_api_level(guest) { guest.setX(0, BigInt(apiLevel ?? 0)); },
    getppid(guest) { guest.setX(0, 1n); },
    gettid(guest) { guest.setX(0, BigInt(guest.activeThreadContext?.threadId ?? 1)); },
    getpagesize(guest) { guest.setX(0, BigInt(PAGE_SIZE)); },
    gethostname(guest) {
      const address = guest.getX(0), capacity = Number(guest.getX(1));
      if (address === 0n) return fail(guest, EFAULT);
      if (!Number.isSafeInteger(capacity) || capacity <= 0) return fail(guest, ENAMETOOLONG);
      guest.setX(0, writeCString(guest, address, capacity, hostname) ? 0n : (setErrno(guest, ENAMETOOLONG), 0xffffffffffffffffn));
    },
    sysconf(guest) {
      const selector = Number(BigInt.asIntN(32, guest.getX(0)));
      const values = new Map([
        [0, 131072], // _SC_ARG_MAX
        [2, 100], // _SC_CLK_TCK
        [4, 1024], // _SC_OPEN_MAX
        [30, PAGE_SIZE], // _SC_PAGESIZE / _SC_PAGE_SIZE
        [39, 65536], // _SC_PHYS_PAGES
        [40, 65536], // _SC_AVPHYS_PAGES
        [83, 4], // _SC_NPROCESSORS_CONF: four virtual cores exposed
        [84, 4], // _SC_NPROCESSORS_ONLN
        [97, 4] // _SC_NPROCESSORS_ONLN (Bionic variant): four virtual cores
      ]);
      guest.setX(0, values.has(selector) ? BigInt(values.get(selector)) : 0xffffffffffffffffn);
    },
    sched_getcpu(guest) { guest.setX(0, 0n); },
    time(guest) {
      const seconds = BigInt(Math.floor(realtimeNow() / 1000));
      if (guest.getX(0) !== 0n) writeI64(guest, guest.getX(0), seconds);
      guest.setX(0, seconds);
    },
    gettimeofday(guest) {
      const pointer = guest.getX(0);
      if (pointer === 0n) return fail(guest, EFAULT);
      const milliseconds = Math.floor(realtimeNow());
      const seconds = Math.floor(milliseconds / 1000);
      const microseconds = (milliseconds - seconds * 1000) * 1000;
      writeI64(guest, pointer, seconds);
      writeI64(guest, pointer + 8n, microseconds);
      if (guest.getX(1) !== 0n) {
        writeU32(guest, guest.getX(1), 0);
        writeU32(guest, guest.getX(1) + 4n, 0);
      }
      guest.setX(0, 0n);
    },
    async nanosleep(guest) {
      try {
        const duration = readTimespec(guest, guest.getX(0));
        if (duration > MAX_SLEEP_NS) throw new RangeError("sleep duration exceeds the one-year runtime limit");
        await sleepNanoseconds(duration);
        guest.setX(0, 0n);
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) fail(guest, error instanceof TypeError ? EFAULT : EINVAL);
        else throw error;
      }
    },
    async clock_nanosleep(guest) {
      const clockId = Number(BigInt.asIntN(32, guest.getX(0)));
      const flags = Number(BigInt.asIntN(32, guest.getX(1)));
      if (![0, 1].includes(clockId) || ![0, 1].includes(flags)) return guest.setX(0, BigInt(EINVAL));
      try {
        const requested = readTimespec(guest, guest.getX(2));
        let duration = requested;
        if (flags === 1) {
          const now = clockId === 0 ? realtimeNow() : monotonicNow();
          if (!Number.isFinite(now) || now < 0) return guest.setX(0, BigInt(EINVAL));
          const nowNs = BigInt(Math.floor(now * 1_000_000));
          duration = requested > nowNs ? requested - nowNs : 0n;
        }
        if (duration > MAX_SLEEP_NS) return guest.setX(0, BigInt(EINVAL));
        await sleepNanoseconds(duration);
        guest.setX(0, 0n);
      } catch (error) {
        if (error instanceof TypeError) guest.setX(0, BigInt(EFAULT));
        else if (error instanceof RangeError) guest.setX(0, BigInt(EINVAL));
        else throw error;
      }
    },
    async usleep(guest) {
      const microseconds = asBigInt(guest.getX(0), "usleep duration");
      if (LC_ENV.LC_SCHED_TRACE) console.warn("[usleep] us=" + microseconds + " lr=0x" + BigInt(guest.getX(30)).toString(16));
      if (microseconds > MAX_SLEEP_NS / 1000n) return fail(guest, EINVAL);
      try {
        await sleepNanoseconds(microseconds * 1000n);
        guest.setX(0, 0n);
      } catch (error) {
        if (error instanceof RangeError) fail(guest, EINVAL);
        else throw error;
      }
    },
    async sleep(guest) {
      const seconds = asBigInt(guest.getX(0), "sleep duration");
      if (seconds * 1_000_000_000n > MAX_SLEEP_NS) return guest.setX(0, seconds);
      await sleepNanoseconds(seconds * 1_000_000_000n);
      guest.setX(0, 0n);
    },
    clock_gettime(guest) {
      const clockId = Number(BigInt.asIntN(32, guest.getX(0)));
      const pointer = guest.getX(1);
      if (pointer === 0n || ![0, 1].includes(clockId)) {
        return fail(guest, pointer === 0n ? EFAULT : EINVAL);
      }
      const milliseconds = clockId === 0 ? realtimeNow() : monotonicNow();
      if (!Number.isFinite(milliseconds) || milliseconds < 0) {
        return fail(guest, EINVAL);
      }
      const seconds = Math.floor(milliseconds / 1000);
      const nanoseconds = Math.floor((milliseconds - seconds * 1000) * 1_000_000);
      writeI64(guest, pointer, seconds);
      writeI64(guest, pointer + 8n, nanoseconds);
      guest.setX(0, 0n);
    },
    uname(guest) {
      const pointer = guest.getX(0);
      if (pointer === 0n) return fail(guest, EFAULT);
      const fields = ["Linux", hostname, release, version, machine, "(none)"];
      const bytes = new Uint8Array(390);
      const encoder = new TextEncoder();
      fields.forEach((field, index) => {
        const encoded = encoder.encode(field);
        if (encoded.length > 64) throw new RangeError("uname field exceeds 64 bytes");
        bytes.set(encoded, index * 65);
      });
      guest.writeGuest(pointer, bytes);
      guest.setX(0, 0n);
    },
    getrandom(guest) {
      fillGuestRandom(guest, guest.getX(0), Number(guest.getX(1)), Number(guest.getX(2)));
    },
    syscall(guest) {
      const number = Number(guest.getX(0));
      if (number === 278) { // SYS_getrandom (arm64): buf, length, flags in x1..x3
        fillGuestRandom(guest, guest.getX(1), Number(guest.getX(2)), Number(guest.getX(3)));
        return;
      }
      if (number === 178) { // SYS_gettid
        guest.setX(0, BigInt(guest.activeThreadContext?.threadId ?? 1));
        return;
      }
      if (number === 140) { // SYS_set_tid_address
        const tid = guest.activeThreadContext?.threadId ?? 1;
        const pointer = guest.getX(1);
        if (pointer !== 0n) writeU32(guest, pointer, tid);
        guest.setX(0, BigInt(tid));
        return;
      }
      if (number === 131 || number === 167) { // SYS_tgkill, SYS_prctl: accepted, no signal delivery modeled
        guest.setX(0, 0n);
        return;
      }
      if (number === 98) { // SYS_futex: simulate no contention
        const op = Number(guest.getX(1));
        if (op === 0) { // FUTEX_WAIT: simulate timeout
          guest.setX(0, 0xffffffffffffffffn);
          setErrno(guest, 110); // ETIMEDOUT
        } else if (op === 1) { // FUTEX_WAKE: no waiters
          guest.setX(0, 0n);
        } else {
          guest.setX(0, 0n);
        }
        return;
      }
      if (number === 132) { // SYS_sigaltstack(ss, oss)
        const oss = guest.getX(2);
        if (oss !== 0n) {
          const cleared = new Uint8Array(24);
          new DataView(cleared.buffer).setUint32(8, 2, true); // SS_DISABLE
          guest.writeGuest(oss, cleared);
        }
        guest.setX(0, 0n);
        return;
      }
      if (number === 134) { // SYS_rt_sigaction(signum, act, oact, sigsetsize)
        if (Number(guest.getX(4)) !== 8) return fail(guest, EINVAL);
        const oact = guest.getX(3);
        if (oact !== 0n) guest.writeGuest(oact, new Uint8Array(32));
        guest.setX(0, 0n);
        return;
      }
      if (number === 135) { // SYS_rt_sigprocmask(how, set, oset, sigsetsize)
        if (Number(guest.getX(4)) !== 8) return fail(guest, EINVAL);
        const oset = guest.getX(3);
        if (oset !== 0n) guest.writeGuest(oset, new Uint8Array(8));
        guest.setX(0, 0n);
        return;
      }
      if (number === 215 || number === 226) { // SYS_munmap, SYS_mprotect: mappings are retained
        guest.setX(0, 0n);
        return;
      }
      if (number === 222) { // SYS_mmap(addr, length, prot, flags, fd, offset)
        const addr = guest.getX(1);
        const length = Number(guest.getX(2));
        if (addr !== 0n || !Number.isSafeInteger(length) || length < 0 || length > MAX_RANDOM_BYTES) {
          return fail(guest, EINVAL);
        }
        try {
          const aligned = Math.ceil(length / 4096) * 4096;
          const allocated = runtime.guestMemory?.allocateRuntime(aligned, 4096, "syscall-mmap");
          if (allocated === undefined) return fail(guest, ENOMEM);
          guest.setX(0, BigInt(allocated));
        } catch {
          return fail(guest, ENOMEM);
        }
        return;
      }
      if (number === 93 || number === 94) { // SYS_exit, SYS_exit_group: tolerated, return
        guest.setX(0, guest.getX(1));
        return;
      }
      if (number === 117) return fail(guest, EPERM); // SYS_ptrace
      if (number === 172) { // SYS_pselect6: report immediate timeout
        guest.setX(0, 0n);
        return;
      }
      fail(guest, ENOSYS);
    },
    arc4random_buf(guest) {
      const pointer = guest.getX(0), length = Number(guest.getX(1));
      if (pointer === 0n || !Number.isSafeInteger(length) || length < 0 || length > MAX_RANDOM_BYTES) return;
      try {
        fillRandom(guest, pointer, length, randomBytes);
      } catch {
        guest.writeGuest(pointer, new Uint8Array(length));
      }
    },
    getentropy(guest) {
      const pointer = guest.getX(0), length = Number(guest.getX(1));
      if (!Number.isSafeInteger(length) || length < 0 || length > 256) return fail(guest, EINVAL);
      if (length > 0 && pointer === 0n) return fail(guest, EFAULT);
      if (length === 0) return guest.setX(0, 0n);
      try {
        const bytes = randomBytes(length);
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length) {
          return fail(guest, ENOSYS);
        }
        guest.writeGuest(pointer, bytes);
        guest.setX(0, 0n);
      } catch (error) {
        if (error instanceof RangeError) fail(guest, EFAULT);
        else throw error;
      }
    }
  };

  const registered = [], unhandled = [], seen = new Set();
  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || stub.address === undefined) {
      throw new TypeError("Malformed Bionic system import stub");
    }
    const address = BigInt(stub.address), key = address.toString(16) + ":" + stub.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const handler = stub.name === "android_get_device_api_level" && apiLevel === null
      ? null : handlers[stub.name];
    if (!handler) { unhandled.push({ name: stub.name, address: "0x" + address.toString(16) }); continue; }
    runtime.registerImport(address, handler, stub.name);
    registered.push({ name: stub.name, address: "0x" + address.toString(16) });
  }
  return Object.freeze({
    registered: Object.freeze(registered),
    unhandled: Object.freeze(unhandled),
    configuredApiLevel: apiLevel
  });
}
