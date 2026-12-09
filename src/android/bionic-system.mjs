const EINVAL = 22;
const ENAMETOOLONG = 36;
const MAX_RANDOM_BYTES = 1024 * 1024;
const PAGE_SIZE = 4096;
const EFAULT = 14;
const ENOSYS = 38;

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
  }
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

  const handlers = {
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
        [83, 1], // _SC_NPROCESSORS_CONF: single execution agent currently exposed
        [84, 1] // _SC_NPROCESSORS_ONLN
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
      const pointer = guest.getX(0), length = Number(guest.getX(1)), flags = Number(guest.getX(2));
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
