const MAX_MEMORY_OPERATION = 64 * 1024 * 1024;
const MAX_C_STRING = 16 * 1024 * 1024;
const UTF8_DECODER = new TextDecoder("utf-8");
const UTF8_ENCODER = new TextEncoder();

function lengthArgument(value, label = "length", limit = MAX_MEMORY_OPERATION) {
  let unsigned;
  try { unsigned = BigInt.asUintN(64, BigInt(value)); }
  catch { throw new TypeError(label + " must be an integer"); }
  if (unsigned > BigInt(limit)) throw new RangeError(label + " exceeds the Bionic memory-operation limit");
  return Number(unsigned);
}

function returnValue(guest, value) {
  guest.setX(0, BigInt.asUintN(64, BigInt(value)));
}

function byteArgument(value) {
  return Number(BigInt.asUintN(8, BigInt(value)));
}

export function readCString(guest, address, limit = MAX_C_STRING) {
  const start = BigInt(address);
  const bytes = [];
  for (let index = 0; index < limit; index++) {
    const byte = guest.readGuest(start + BigInt(index), 1)[0];
    if (byte === 0) return { bytes: Uint8Array.from(bytes), terminated: true };
    bytes.push(byte);
  }
  return { bytes: Uint8Array.from(bytes), terminated: false };
}

function readGuestU64(guest, address) {
  const b = guest.readGuest(BigInt(address), 8);
  return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
}
function readGuestI32(guest, address) {
  const b = guest.readGuest(BigInt(address), 4);
  return new DataView(b.buffer, b.byteOffset, 4).getInt32(0, true);
}

export function createAarch64VaListReader(guest, vaListPtr) {
  const base = BigInt(vaListPtr);
  let stack = readGuestU64(guest, base);
  const grTop = readGuestU64(guest, base + 8n);
  let grOffs = readGuestI32(guest, base + 24n); // negative offset from gr_top
  const nextGp = () => {
    if (grOffs < 0) {
      const ptr = grTop + BigInt(grOffs);
      grOffs += 8;
      return readGuestU64(guest, ptr);
    }
    const ptr = stack;
    stack += 8n;
    return readGuestU64(guest, ptr);
  };
  return { nextGp };
}

export function formatGuestPrintf(guest, fmtPtr, getArg) {
  const fmt = readCString(guest, fmtPtr, 64 * 1024).bytes;
  let out = "";
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch !== 0x25 /* % */) { out += String.fromCharCode(ch); continue; }
    i++;
    if (i >= fmt.length) { out += "%"; break; }
    // flags/width/precision
    while (i < fmt.length && "-+ #0".includes(String.fromCharCode(fmt[i]))) i++;
    while (i < fmt.length && ((fmt[i] >= 0x30 && fmt[i] <= 0x39) || fmt[i] === 0x2a /* * */)) {
      if (fmt[i] === 0x2a) getArg();
      i++;
    }
    if (i < fmt.length && fmt[i] === 0x2e /* . */) {
      i++;
      while (i < fmt.length && ((fmt[i] >= 0x30 && fmt[i] <= 0x39) || fmt[i] === 0x2a)) { if (fmt[i] === 0x2a) getArg(); i++; }
    }
    // length
    let longCount = 0;
    let sizeT = false;
    while (i < fmt.length && "hljztL".includes(String.fromCharCode(fmt[i]))) {
      const lc = String.fromCharCode(fmt[i]);
      if (lc === "l") longCount++;
      if (lc === "z" || lc === "j" || lc === "t") sizeT = true;
      i++;
    }
    if (i >= fmt.length) break;
    const spec = String.fromCharCode(fmt[i]);
    if (spec === "%") { out += "%"; continue; }
    const arg = getArg();
    switch (spec) {
      case "s": {
        if (arg === 0n) { out += "(null)"; break; }
        try { out += UTF8_DECODER.decode(readCString(guest, arg, 1024 * 1024).bytes); }
        catch { out += "<invalid>"; }
        break;
      }
      case "d": case "i":
        out += String((longCount >= 2 || sizeT) ? BigInt.asIntN(64, arg) : BigInt.asIntN(32, arg));
        break;
      case "u":
        out += String((longCount >= 2 || sizeT) ? BigInt.asUintN(64, arg) : BigInt.asUintN(32, arg));
        break;
      case "x":
        out += ((longCount >= 2 || sizeT) ? BigInt.asUintN(64, arg) : BigInt.asUintN(32, arg)).toString(16);
        break;
      case "X":
        out += ((longCount >= 2 || sizeT) ? BigInt.asUintN(64, arg) : BigInt.asUintN(32, arg)).toString(16).toUpperCase();
        break;
      case "p": out += "0x" + BigInt.asUintN(64, arg).toString(16); break;
      case "c": out += String.fromCharCode(Number(arg & 0xffn)); break;
      default:
        out += "%" + spec;
        break;
    }
  }
  return out;
}

export function writeFormattedString(guest, dst, size, text) {
  const bytes = UTF8_ENCODER.encode(text);
  if (size > 0 && dst !== 0n) {
    const n = Math.min(bytes.length, size - 1);
    guest.writeGuest(dst, bytes.subarray(0, n));
    guest.writeGuest(dst + BigInt(n), new Uint8Array([0]));
  }
  return BigInt(bytes.length);
}

function writeBytes(guest, address, bytes) {
  if (bytes.byteLength > 0) guest.writeGuest(address, bytes);
}

function compareBytes(left, right, limit = Math.max(left.length, right.length), stopAtNull = false) {
  for (let index = 0; index < limit; index++) {
    const a = index < left.length ? left[index] : 0;
    const b = index < right.length ? right[index] : 0;
    if (a !== b) return a < b ? -1 : 1;
    if (stopAtNull && a === 0) return 0;
  }
  return 0;
}

function findBytes(haystack, needle) {
  if (needle.length === 0) return 0;
  outer: for (let index = 0; index <= haystack.length - needle.length; index++) {
    for (let offset = 0; offset < needle.length; offset++) {
      if (haystack[index + offset] !== needle[offset]) continue outer;
    }
    return index;
  }
  return -1;
}

/** Register bounded Bionic libc memory/string imports at linker-assigned stub PCs. */
export function registerBionicMemoryImports(runtime, importStubs) {
  if (runtime == null || typeof runtime.registerImport !== "function") {
    throw new TypeError("A guest execution runtime with registerImport() is required");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");

  const handlers = {
    memcpy(guest) {
      const dst = guest.getX(0), src = guest.getX(1), length = lengthArgument(guest.getX(2));
      if (length) writeBytes(guest, dst, guest.readGuest(src, length));
      returnValue(guest, dst);
    },
    memmove(guest) {
      const dst = guest.getX(0), src = guest.getX(1), length = lengthArgument(guest.getX(2));
      if (length) {
        try { writeBytes(guest, dst, guest.readGuest(src, length)); }
        catch (error) {
          throw new RangeError("memmove failed dst=0x" + dst.toString(16)
            + " src=0x" + src.toString(16) + " len=" + length
            + " lr=0x" + guest.getX(30).toString(16)
            + " pc=0x" + guest.getPc().toString(16) + ": " + error.message);
        }
      }
      returnValue(guest, dst);
    },
    memset(guest) {
      const dst = guest.getX(0), value = byteArgument(guest.getX(1));
      const count = guest.getX(2);
      if (count > MAX_MEMORY_OPERATION) {
        throw new RangeError("memset length exceeds the Bionic memory-operation limit"
          + " length=0x" + count.toString(16) + " dst=0x" + dst.toString(16)
          + " lr=0x" + guest.getX(30).toString(16));
      }
      const length = lengthArgument(count);
      if (length) writeBytes(guest, dst, new Uint8Array(length).fill(value));
      returnValue(guest, dst);
    },
    bzero(guest) {
      const dst = guest.getX(0), length = lengthArgument(guest.getX(1));
      if (length) writeBytes(guest, dst, new Uint8Array(length));
      returnValue(guest, 0n);
    },
    memcmp(guest) {
      const length = lengthArgument(guest.getX(2));
      if (!length) { returnValue(guest, 0n); return; }
      returnValue(guest, compareBytes(guest.readGuest(guest.getX(0), length), guest.readGuest(guest.getX(1), length)));
    },
    memchr(guest) {
      const address = guest.getX(0), value = byteArgument(guest.getX(1));
      const length = lengthArgument(guest.getX(2));
      const bytes = length ? guest.readGuest(address, length) : new Uint8Array();
      const index = bytes.indexOf(value);
      returnValue(guest, index < 0 ? 0n : BigInt(address) + BigInt(index));
    },
    memrchr(guest) {
      const address = guest.getX(0), value = byteArgument(guest.getX(1));
      const length = lengthArgument(guest.getX(2));
      const bytes = length ? guest.readGuest(address, length) : new Uint8Array();
      const index = bytes.lastIndexOf(value);
      returnValue(guest, index < 0 ? 0n : BigInt(address) + BigInt(index));
    },
    memmem(guest) {
      const hayAddress = guest.getX(0), hayLength = lengthArgument(guest.getX(1));
      const needleAddress = guest.getX(2), needleLength = lengthArgument(guest.getX(3));
      const haystack = hayLength ? guest.readGuest(hayAddress, hayLength) : new Uint8Array();
      const needle = needleLength ? guest.readGuest(needleAddress, needleLength) : new Uint8Array();
      const index = findBytes(haystack, needle);
      returnValue(guest, index < 0 ? 0n : BigInt(hayAddress) + BigInt(index));
    },
    strlen(guest) {
      const result = readCString(guest, guest.getX(0));
      if (!result.terminated) throw new RangeError("strlen exceeded the bounded C-string scan limit");
      returnValue(guest, result.bytes.length);
    },
    strnlen(guest) {
      const maximum = lengthArgument(guest.getX(1), "strnlen maximum", MAX_C_STRING);
      if (!maximum) returnValue(guest, 0n);
      const result = readCString(guest, guest.getX(0), maximum);
      returnValue(guest, result.bytes.length);
    },
    strcmp(guest) {
      const left = readCString(guest, guest.getX(0));
      const right = readCString(guest, guest.getX(1));
      if (!left.terminated || !right.terminated) throw new RangeError("strcmp exceeded the bounded C-string scan limit");
      returnValue(guest, compareBytes(left.bytes, right.bytes, Math.max(left.bytes.length, right.bytes.length), true));
    },
    strncmp(guest) {
      const maximum = lengthArgument(guest.getX(2), "strncmp maximum", MAX_C_STRING);
      if (!maximum) returnValue(guest, 0n);
      const left = readCString(guest, guest.getX(0), maximum);
      const right = readCString(guest, guest.getX(1), maximum);
      returnValue(guest, compareBytes(left.bytes, right.bytes, maximum, true));
    },
    strcpy(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      if (!src.terminated) throw new RangeError("strcpy source exceeded the bounded C-string scan limit");
      const output = new Uint8Array(src.bytes.length + 1);
      output.set(src.bytes);
      writeBytes(guest, dst, output);
      returnValue(guest, dst);
    },
    strncpy(guest) {
      const dst = guest.getX(0), srcAddress = guest.getX(1);
      const length = lengthArgument(guest.getX(2), "strncpy length");
      const src = length ? readCString(guest, srcAddress, length) : { bytes: new Uint8Array(), terminated: true };
      const output = new Uint8Array(length);
      output.set(src.bytes.subarray(0, length));
      writeBytes(guest, dst, output);
      returnValue(guest, dst);
    },
    strcat(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      const current = readCString(guest, dst);
      if (!src.terminated || !current.terminated) throw new RangeError("strcat exceeded the bounded C-string scan limit");
      const output = new Uint8Array(current.bytes.length + src.bytes.length + 1);
      output.set(current.bytes);
      output.set(src.bytes, current.bytes.length);
      writeBytes(guest, dst, output);
      returnValue(guest, dst);
    },
    strncat(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      const maximum = lengthArgument(guest.getX(2), "strncat maximum");
      const current = readCString(guest, dst);
      if (!src.terminated || !current.terminated) throw new RangeError("strncat exceeded the bounded C-string scan limit");
      const append = src.bytes.subarray(0, maximum);
      const output = new Uint8Array(current.bytes.length + append.length + 1);
      output.set(current.bytes);
      output.set(append, current.bytes.length);
      writeBytes(guest, dst, output);
      returnValue(guest, dst);
    },
    strchr(guest) {
      const address = guest.getX(0), value = byteArgument(guest.getX(1));
      const result = readCString(guest, address);
      if (!result.terminated) throw new RangeError("strchr exceeded the bounded C-string scan limit");
      const bytes = new Uint8Array(result.bytes.length + 1);
      bytes.set(result.bytes);
      const index = bytes.indexOf(value);
      returnValue(guest, index < 0 ? 0n : BigInt(address) + BigInt(index));
    },
    strrchr(guest) {
      const address = guest.getX(0), value = byteArgument(guest.getX(1));
      const result = readCString(guest, address);
      if (!result.terminated) throw new RangeError("strrchr exceeded the bounded C-string scan limit");
      const bytes = new Uint8Array(result.bytes.length + 1);
      bytes.set(result.bytes);
      const index = bytes.lastIndexOf(value);
      returnValue(guest, index < 0 ? 0n : BigInt(address) + BigInt(index));
    },
    strstr(guest) {
      const hayAddress = guest.getX(0);
      const hay = readCString(guest, hayAddress);
      const needle = readCString(guest, guest.getX(1));
      if (!hay.terminated || !needle.terminated) throw new RangeError("strstr exceeded the bounded C-string scan limit");
      const index = findBytes(hay.bytes, needle.bytes);
      returnValue(guest, index < 0 ? 0n : BigInt(hayAddress) + BigInt(index));
    },
    stpcpy(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      if (!src.terminated) throw new RangeError("stpcpy source exceeded the bounded C-string scan limit");
      const output = new Uint8Array(src.bytes.length + 1);
      output.set(src.bytes);
      writeBytes(guest, dst, output);
      returnValue(guest, BigInt(dst) + BigInt(src.bytes.length));
    },
    strlcpy(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      if (!src.terminated) throw new RangeError("strlcpy source exceeded the bounded C-string scan limit");
      const size = lengthArgument(guest.getX(2), "strlcpy size");
      if (size) {
        const copied = src.bytes.subarray(0, size - 1);
        const output = new Uint8Array(copied.length + 1);
        output.set(copied);
        writeBytes(guest, dst, output);
      }
      returnValue(guest, src.bytes.length);
    },
    strlcat(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      const size = lengthArgument(guest.getX(2), "strlcat size");
      if (!src.terminated) throw new RangeError("strlcat source exceeded the bounded C-string scan limit");
      const current = size ? readCString(guest, dst, size) : { bytes: new Uint8Array(), terminated: false };
      if (current.bytes.length < size) {
        const available = size - current.bytes.length - 1;
        const append = src.bytes.subarray(0, Math.max(0, available));
        const output = new Uint8Array(current.bytes.length + append.length + 1);
        output.set(current.bytes);
        output.set(append, current.bytes.length);
        writeBytes(guest, dst, output);
        returnValue(guest, current.bytes.length + src.bytes.length);
      } else {
        returnValue(guest, size + src.bytes.length);
      }
    },
    __memcpy_chk(guest) {
      const length = lengthArgument(guest.getX(2));
      const destinationSize = lengthArgument(guest.getX(3), "memcpy destination size");
      if (length > destinationSize) throw new RangeError("__memcpy_chk destination overflow");
      handlers.memcpy(guest);
    },
    __memmove_chk(guest) {
      const length = lengthArgument(guest.getX(2));
      const destinationSize = lengthArgument(guest.getX(3), "memmove destination size");
      if (length > destinationSize) throw new RangeError("__memmove_chk destination overflow");
      handlers.memmove(guest);
    },
    __memset_chk(guest) {
      const length = lengthArgument(guest.getX(2));
      const destinationSize = lengthArgument(guest.getX(3), "memset destination size");
      if (length > destinationSize) throw new RangeError("__memset_chk destination overflow");
      handlers.memset(guest);
    },
    __strcpy_chk(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      const destinationSize = lengthArgument(guest.getX(2), "strcpy destination size");
      if (!src.terminated || src.bytes.length + 1 > destinationSize) throw new RangeError("__strcpy_chk destination overflow");
      const output = new Uint8Array(src.bytes.length + 1);
      output.set(src.bytes);
      writeBytes(guest, dst, output);
      returnValue(guest, dst);
    },
    __strncpy_chk(guest) {
      const length = lengthArgument(guest.getX(2), "strncpy length");
      const destinationSize = lengthArgument(guest.getX(3), "strncpy destination size");
      if (length > destinationSize) throw new RangeError("__strncpy_chk destination overflow");
      handlers.strncpy(guest);
    },
    __strncpy_chk2(guest) {
      const dst = guest.getX(0), src = guest.getX(1);
      const n = lengthArgument(guest.getX(2), "__strncpy_chk2 length");
      const dstLen = lengthArgument(guest.getX(3), "__strncpy_chk2 dstlen");
      const srcSize = lengthArgument(guest.getX(4), "__strncpy_chk2 osrc");
      if (n > dstLen) throw new RangeError("__strncpy_chk2 buffer overflow");
      const readN = srcSize !== 0xffffffff ? Math.min(n, srcSize) : n;
      let copyLength = 0;
      for (; copyLength < readN; copyLength += 1) {
        if (guest.readGuest(src + BigInt(copyLength), 1)[0] === 0) break;
      }
      const output = new Uint8Array(n);
      if (copyLength > 0) output.set(guest.readGuest(src, copyLength));
      writeBytes(guest, dst, output);
      returnValue(guest, dst);
    },
    __strlcpy_chk(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      const size = lengthArgument(guest.getX(2), "strlcpy size");
      const destSize = lengthArgument(guest.getX(3), "strlcpy dest size");
      if (!src.terminated) throw new RangeError("strlcpy source exceeded the bounded C-string scan limit");
      if (size > destSize) throw new RangeError("__strlcpy_chk destination overflow");
      if (size) {
        const copied = src.bytes.subarray(0, size - 1);
        const output = new Uint8Array(copied.length + 1);
        output.set(copied);
        writeBytes(guest, dst, output);
      }
      returnValue(guest, src.bytes.length);
    },
    __strcat_chk(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      const destinationSize = lengthArgument(guest.getX(2), "strcat destination size");
      const current = readCString(guest, dst, destinationSize);
      if (!src.terminated || !current.terminated
          || current.bytes.length + src.bytes.length + 1 > destinationSize) {
        throw new RangeError("__strcat_chk destination overflow");
      }
      const output = new Uint8Array(current.bytes.length + src.bytes.length + 1);
      output.set(current.bytes);
      output.set(src.bytes, current.bytes.length);
      writeBytes(guest, dst, output);
      returnValue(guest, dst);
    },
    __strncat_chk(guest) {
      const dst = guest.getX(0), src = readCString(guest, guest.getX(1));
      const maximum = lengthArgument(guest.getX(2), "strncat maximum");
      const destinationSize = lengthArgument(guest.getX(3), "strncat destination size");
      const current = readCString(guest, dst, destinationSize);
      if (!src.terminated || !current.terminated) throw new RangeError("__strncat_chk destination overflow");
      const append = src.bytes.subarray(0, maximum);
      if (current.bytes.length + append.length + 1 > destinationSize) {
        throw new RangeError("__strncat_chk destination overflow");
      }
      const output = new Uint8Array(current.bytes.length + append.length + 1);
      output.set(current.bytes);
      output.set(append, current.bytes.length);
      writeBytes(guest, dst, output);
      returnValue(guest, dst);
    },
    __strlen_chk(guest) {
      const objectSize = lengthArgument(guest.getX(1), "strlen object size", MAX_C_STRING);
      const result = readCString(guest, guest.getX(0), objectSize);
      if (!result.terminated) throw new RangeError("__strlen_chk object-size overflow");
      returnValue(guest, result.bytes.length);
    },
    __strchr_chk(guest) {
      const ptr = guest.getX(0);
      const needle = Number(guest.getX(1) & 0xffn);
      const max = lengthArgument(guest.getX(2), "__strchr_chk maximum", MAX_C_STRING);
      const scanned = readCString(guest, ptr, max);
      for (let index = 0; index < scanned.bytes.length; index++) {
        if (scanned.bytes[index] === needle) return returnValue(guest, ptr + BigInt(index));
      }
      if (needle === 0 && scanned.terminated) return returnValue(guest, ptr + BigInt(scanned.bytes.length));
      returnValue(guest, 0n);
    },
    __strrchr_chk(guest) {
      const ptr = guest.getX(0);
      const needle = Number(guest.getX(1) & 0xffn);
      const bytes = readCString(guest, ptr).bytes;
      for (let index = bytes.length; index >= 0; index--) {
        const value = index === bytes.length ? 0 : bytes[index];
        if (value === needle) return returnValue(guest, ptr + BigInt(index));
      }
      returnValue(guest, 0n);
    },
    __vsnprintf_chk(guest) {
      const dst = guest.getX(0);
      const size = lengthArgument(guest.getX(1), "vsnprintf size");
      const fmt = guest.getX(3);
      const vaList = guest.getX(4);
      try {
        const reader = createAarch64VaListReader(guest, vaList);
        const text = formatGuestPrintf(guest, fmt, () => reader.nextGp());
        returnValue(guest, writeFormattedString(guest, dst, size, text));
      } catch {
        if (size > 0 && dst !== 0n) guest.writeGuest(dst, new Uint8Array([0]));
        returnValue(guest, 0n);
      }
    },
    __vsprintf_chk(guest) {
      const dst = guest.getX(0);
      if (dst !== 0n) guest.writeGuest(dst, new Uint8Array([0]));
      returnValue(guest, 0n);
    },
    __snprintf_chk(guest) {
      const dst = guest.getX(0);
      const size = lengthArgument(guest.getX(1), "snprintf size");
      const fmt = guest.getX(4);
      try {
        let i = 5;
        const text = formatGuestPrintf(guest, fmt, () => guest.getX(i++));
        returnValue(guest, writeFormattedString(guest, dst, size, text));
      } catch {
        if (size > 0 && dst !== 0n) guest.writeGuest(dst, new Uint8Array([0]));
        returnValue(guest, 0n);
      }
    },
    __sprintf_chk(guest) {
      const dst = guest.getX(0);
      if (dst !== 0n) guest.writeGuest(dst, new Uint8Array([0]));
      returnValue(guest, 0n);
    },
    snprintf(guest) {
      const dst = guest.getX(0);
      const size = lengthArgument(guest.getX(1), "snprintf size");
      const fmt = guest.getX(2);
      try {
        let i = 3;
        const text = formatGuestPrintf(guest, fmt, () => guest.getX(i++));
        returnValue(guest, writeFormattedString(guest, dst, size, text));
      } catch {
        if (size > 0 && dst !== 0n) guest.writeGuest(dst, new Uint8Array([0]));
        returnValue(guest, 0n);
      }
    },
    sprintf(guest) {
      const dst = guest.getX(0);
      if (dst !== 0n) guest.writeGuest(dst, new Uint8Array([0]));
      returnValue(guest, 0n);
    },
    vsnprintf(guest) {
      const dst = guest.getX(0);
      const size = lengthArgument(guest.getX(1), "vsnprintf size");
      const fmt = guest.getX(2);
      const vaList = guest.getX(3);
      try {
        const reader = createAarch64VaListReader(guest, vaList);
        const text = formatGuestPrintf(guest, fmt, () => reader.nextGp());
        returnValue(guest, writeFormattedString(guest, dst, size, text));
      } catch {
        if (size > 0 && dst !== 0n) guest.writeGuest(dst, new Uint8Array([0]));
        returnValue(guest, 0n);
      }
    },
    vsprintf(guest) {
      const dst = guest.getX(0);
      if (dst !== 0n) guest.writeGuest(dst, new Uint8Array([0]));
      returnValue(guest, 0n);
    }
  };

  const registered = [];
  const unhandled = [];
  const delegated = [];
  const seen = new Set();
  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || stub.address === undefined) {
      throw new TypeError("Malformed Bionic import stub");
    }
    const address = BigInt(stub.address);
    const key = address.toString(16) + ":" + stub.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const handler = handlers[stub.name];
    if (!handler) {
      const item = { name: stub.name, address: "0x" + address.toString(16) };
      if (["__tls_get_addr", "__tlsdesc_resolver"].includes(stub.name)) delegated.push(item);
      else unhandled.push(item);
      continue;
    }
    runtime.registerImport(address, handler, stub.name);
    registered.push({ name: stub.name, address: "0x" + address.toString(16) });
  }
  return Object.freeze({
    registered: Object.freeze(registered),
    unhandled: Object.freeze(unhandled),
    delegated: Object.freeze(delegated)
  });
}
