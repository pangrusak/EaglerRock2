const UTF8_DECODER = new TextDecoder("utf-8");
const UTF8_ENCODER = new TextEncoder();
import { readCString, formatGuestPrintf, createAarch64VaListReader } from "./bionic-memory.mjs";

const EBADF = 9, EINVAL = 22, EIO = 5, ENOENT = 2;
const EOF = 0xffffffffffffffffn;
const FILE_BYTES = 152;
// Bionic struct _IO_FILE: flags at 0x10, file descriptor at 0x14, self at 0x30.
const OFF_FLAGS = 16, OFF_FD = 20, OFF_SELF = 48;
const FLAG_RDONLY = 0x0004, FLAG_WRONLY = 0x0008, FLAG_STDERR = 0x0002;
const SCRATCH_BYTES = 64 * 1024;
const MAX_FREAD = 256 * 1024 * 1024;

const O_RDONLY = 0, O_WRONLY = 1, O_RDWR = 2;
const O_CREAT = 64, O_TRUNC = 512, O_APPEND = 1024;

const u64 = value => BigInt.asUintN(64, BigInt(value));

/** Translate an fopen mode string into open(2) flags, or null when invalid. */
function modeFlags(mode) {
  if (typeof mode !== "string" || mode.length === 0) return null;
  const first = mode[0];
  if (first !== "r" && first !== "w" && first !== "a") return null;
  if (!/^[rwab+]+$/.test(mode)) return null;
  const plus = mode.includes("+");
  if (first === "r") return plus ? O_RDWR : O_RDONLY;
  if (first === "w") return (plus ? O_RDWR : O_WRONLY) | O_CREAT | O_TRUNC;
  return (plus ? O_RDWR : O_WRONLY) | O_CREAT | O_APPEND;
}

export function registerBionicStdioImports(runtime, fileSystem, importStubs, options = {}) {
  if (runtime == null || typeof runtime.registerImport !== "function") {
    throw new TypeError("A guest runtime with registerImport() is required");
  }
  if (fileSystem == null || typeof fileSystem.open !== "function"
    || typeof fileSystem.read !== "function" || typeof fileSystem.write !== "function") {
    throw new TypeError("A Bionic filesystem is required for stdio");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");
  const allocateRuntime = options.allocateRuntime;
  if (typeof allocateRuntime !== "function") {
    throw new TypeError("allocateRuntime() is required to hand out FILE structures");
  }
  const log = typeof options.log === "function" ? options.log : () => {};

  // Guest FILE* -> stream state. The guest only ever needs the pointer value,
  // so the authoritative state stays here and the guest struct is a stub that
  // carries the descriptor and flags for code that peeks at it.
  const streams = new Map();
  const scratch = allocateRuntime(SCRATCH_BYTES, 16, "bionic-stdio-scratch");

  function setErrno(guest, value) {
    const tp = guest.getTpidrEl0?.() ?? 0n;
    if (tp === 0n) return;
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setInt32(0, value, true);
    try { guest.writeGuest(tp + 0x100n, bytes); } catch { /* thread has no TLS block */ }
  }

  function cString(guest, address) {
    return UTF8_DECODER.decode(readCString(guest, address, 64 * 1024).bytes);
  }

  function newFileStruct(guest, fd, readable, writable) {
    const pointer = allocateRuntime(FILE_BYTES, 16, "bionic-FILE");
    const bytes = new Uint8Array(FILE_BYTES);
    const view = new DataView(bytes.buffer);
    let flags = readable && writable ? 0x0012 : readable ? FLAG_RDONLY : FLAG_WRONLY;
    if (fd === 2) flags |= FLAG_STDERR;
    view.setInt32(OFF_FLAGS, flags, true);
    view.setInt32(OFF_FD, fd, true);
    view.setBigUint64(OFF_SELF, pointer, true);
    guest.writeGuest(pointer, bytes);
    const stream = { fd, readable, writable, eof: false, error: false, ungot: -1 };
    streams.set(pointer, stream);
    return pointer;
  }

  function setStream(guest, pointer, stream) { streams.set(pointer, stream); }

  async function repoint(guest, pointer, path, flags) {
    const existing = streams.get(pointer);
    if (existing) { try { await fileSystem.close(BigInt(existing.fd)); } catch { /* already gone */ } }
    const fd = await fileSystem.open(path, BigInt(flags), 0o644n);
    const stream = { fd, readable: (flags & 3) !== O_WRONLY, writable: (flags & 3) !== O_RDONLY, eof: false, error: false, ungot: -1 };
    if (existing) setStream(guest, pointer, stream);
    else { guest.writeGuest(pointer, new Uint8Array(FILE_BYTES)); setStream(guest, pointer, stream); }
    return stream;
  }

  // Writes formatted text to a descriptor by staging it through guest scratch.
  async function writeText(guest, fd, text) {
    const bytes = UTF8_ENCODER.encode(text);
    for (let offset = 0; offset < bytes.length; offset += SCRATCH_BYTES) {
      const chunk = bytes.subarray(offset, offset + SCRATCH_BYTES);
      guest.writeGuest(scratch, chunk);
      await fileSystem.write(BigInt(fd), guest, scratch, BigInt(chunk.length));
    }
    return bytes.length;
  }

  const handlers = {
    async fopen(guest) {
      const pathPointer = guest.getX(0);
      if (pathPointer === 0n) { setErrno(guest, EINVAL); guest.setX(0, 0n); return; }
      const flags = modeFlags(cString(guest, guest.getX(1)));
      if (flags === null) { setErrno(guest, EINVAL); guest.setX(0, 0n); return; }
      try {
        const fd = await fileSystem.open(cString(guest, pathPointer), BigInt(flags), 0o644n);
        guest.setX(0, newFileStruct(guest, fd, (flags & 3) !== O_WRONLY, (flags & 3) !== O_RDONLY));
      } catch (error) {
        setErrno(guest, error?.errno ?? ENOENT);
        guest.setX(0, 0n);
      }
    },
    async freopen(guest) {
      const pathPointer = guest.getX(0);
      const pointer = guest.getX(2);
      const flags = modeFlags(cString(guest, guest.getX(1)));
      if (flags === null) { setErrno(guest, EINVAL); guest.setX(0, 0n); return; }
      if (pathPointer === 0n) {
        const stream = streams.get(pointer);
        if (stream) {
          stream.readable = (flags & 3) !== O_WRONLY;
          stream.writable = (flags & 3) !== O_RDONLY;
        }
        guest.setX(0, pointer);
        return;
      }
      try {
        await repoint(guest, pointer, cString(guest, pathPointer), flags);
        guest.setX(0, pointer);
      } catch (error) {
        setErrno(guest, error?.errno ?? ENOENT);
        guest.setX(0, 0n);
      }
    },
    fdopen(guest) {
      const flags = modeFlags(cString(guest, guest.getX(1)));
      if (flags === null) { setErrno(guest, EINVAL); guest.setX(0, 0n); return; }
      const fd = Number(BigInt.asIntN(32, guest.getX(0)));
      guest.setX(0, newFileStruct(guest, fd, (flags & 3) !== O_WRONLY, (flags & 3) !== O_RDONLY));
    },
    fileno(guest) {
      const pointer = guest.getX(0);
      const stream = streams.get(pointer);
      if (stream) { guest.setX(0, BigInt(stream.fd)); return; }
      setErrno(guest, EBADF);
      guest.setX(0, EOF);
    },
    async fclose(guest) {
      const pointer = guest.getX(0);
      const stream = streams.get(pointer);
      if (!stream) { setErrno(guest, EBADF); guest.setX(0, EOF); return; }
      streams.delete(pointer);
      try { await fileSystem.close(BigInt(stream.fd)); guest.setX(0, 0n); }
      catch { setErrno(guest, EBADF); guest.setX(0, EOF); }
    },
    async fflush(guest) {
      const stream = streams.get(guest.getX(0));
      if (!stream) { guest.setX(0, 0n); return; }
      try { await fileSystem.fsync(BigInt(stream.fd)); guest.setX(0, 0n); }
      catch (error) { stream.error = true; setErrno(guest, error?.errno ?? EBADF); guest.setX(0, EOF); }
    },
    async fread(guest) {
      const buffer = guest.getX(0);
      const size = u64(guest.getX(1)), count = u64(guest.getX(2));
      const stream = streams.get(guest.getX(3));
      if (!stream || !stream.readable) { if (stream) stream.error = true; setErrno(guest, EBADF); guest.setX(0, 0n); return; }
      const total = size * count;
      if (total === 0n || total > BigInt(MAX_FREAD)) { guest.setX(0, 0n); return; }
      try {
        let target = buffer, remaining = total, read = 0n;
        if (stream.ungot >= 0) {
          guest.writeGuest(buffer, new Uint8Array([stream.ungot]));
          stream.ungot = -1;
          target = buffer + 1n;
          remaining = total - 1n;
          read = 1n;
        }
        if (remaining > 0n) read += BigInt(await fileSystem.read(BigInt(stream.fd), guest, target, remaining));
        if (read === 0n) stream.eof = true;
        else if (read < total) stream.eof = true;
        guest.setX(0, size === 0n ? 0n : read / size);
      } catch (error) {
        stream.error = true; setErrno(guest, error?.errno ?? EIO); guest.setX(0, 0n);
      }
    },
    async fwrite(guest) {
      const buffer = guest.getX(0);
      const size = u64(guest.getX(1)), count = u64(guest.getX(2));
      const stream = streams.get(guest.getX(3));
      if (!stream || !stream.writable) { if (stream) stream.error = true; setErrno(guest, EBADF); guest.setX(0, 0n); return; }
      const total = size * count;
      if (total === 0n) { guest.setX(0, 0n); return; }
      try {
        const written = BigInt(await fileSystem.write(BigInt(stream.fd), guest, buffer, total));
        guest.setX(0, size === 0n ? 0n : written / size);
      } catch (error) {
        stream.error = true; setErrno(guest, error?.errno ?? EIO); guest.setX(0, 0n);
      }
    },
    fseek(guest) {
      const stream = streams.get(guest.getX(0));
      if (!stream) { setErrno(guest, EBADF); guest.setX(0, EOF); return; }
      try {
        fileSystem.seek(BigInt(stream.fd), BigInt.asIntN(64, u64(guest.getX(1))), u64(guest.getX(2)) & 0xffffffffn);
        stream.eof = false; stream.ungot = -1;
        guest.setX(0, 0n);
      } catch (error) { setErrno(guest, error?.errno ?? EINVAL); guest.setX(0, EOF); }
    },
    fseeko(guest) { return handlers.fseek(guest); },
    ftell(guest) {
      const stream = streams.get(guest.getX(0));
      if (!stream) { setErrno(guest, EBADF); guest.setX(0, EOF); return; }
      try { guest.setX(0, u64(fileSystem.seek(BigInt(stream.fd), 0n, 1n))); }
      catch (error) { setErrno(guest, error?.errno ?? EINVAL); guest.setX(0, EOF); }
    },
    ftello(guest) { return handlers.ftell(guest); },
    rewind(guest) {
      const stream = streams.get(guest.getX(0));
      if (!stream) return;
      try { fileSystem.seek(BigInt(stream.fd), 0n, 0n); } catch { /* not seekable */ }
      stream.eof = false; stream.error = false; stream.ungot = -1;
    },
    async fgets(guest) {
      const buffer = guest.getX(0);
      const size = u64(guest.getX(1));
      const stream = streams.get(guest.getX(2));
      if (!stream || !stream.readable || size === 0n) { guest.setX(0, 0n); return; }
      const limit = Number(size) - 1;
      const bytes = [];
      try {
        if (stream.ungot >= 0) { bytes.push(stream.ungot); stream.ungot = -1; }
        while (bytes.length < limit) {
          const read = await fileSystem.read(BigInt(stream.fd), guest, scratch, 1n);
          if (read === 0) { stream.eof = true; break; }
          const value = guest.readGuest(scratch, 1)[0];
          bytes.push(value);
          if (value === 0x0a) break;
        }
      } catch (error) { stream.error = true; setErrno(guest, error?.errno ?? EIO); guest.setX(0, 0n); return; }
      if (bytes.length === 0) { guest.setX(0, 0n); return; }
      guest.writeGuest(buffer, Uint8Array.from(bytes));
      guest.writeGuest(buffer + BigInt(bytes.length), new Uint8Array([0]));
      guest.setX(0, buffer);
    },
    async fputs(guest) {
      const text = cString(guest, guest.getX(0));
      const stream = streams.get(guest.getX(1));
      if (!stream || !stream.writable) { if (stream) stream.error = true; setErrno(guest, EBADF); guest.setX(0, EOF); return; }
      try { guest.setX(0, BigInt(await writeText(guest, stream.fd, text))); }
      catch (error) { stream.error = true; setErrno(guest, error?.errno ?? EIO); guest.setX(0, EOF); }
    },
    async fputc(guest) {
      const stream = streams.get(guest.getX(1));
      if (!stream || !stream.writable) { if (stream) stream.error = true; setErrno(guest, EBADF); guest.setX(0, EOF); return; }
      const byte = Number(guest.getX(0) & 0xffn);
      guest.writeGuest(scratch, new Uint8Array([byte]));
      try { await fileSystem.write(BigInt(stream.fd), guest, scratch, 1n); guest.setX(0, BigInt(byte)); }
      catch (error) { stream.error = true; setErrno(guest, error?.errno ?? EIO); guest.setX(0, EOF); }
    },
    async putc(guest) { return handlers.fputc(guest); },
    async getc(guest) {
      const stream = streams.get(guest.getX(0));
      if (!stream || !stream.readable) { if (stream) stream.error = true; setErrno(guest, EBADF); guest.setX(0, EOF); return; }
      if (stream.ungot >= 0) { const value = stream.ungot; stream.ungot = -1; guest.setX(0, BigInt(value)); return; }
      try {
        const read = await fileSystem.read(BigInt(stream.fd), guest, scratch, 1n);
        if (read === 0) { stream.eof = true; guest.setX(0, EOF); return; }
        guest.setX(0, BigInt(guest.readGuest(scratch, 1)[0]));
      } catch (error) { stream.error = true; setErrno(guest, error?.errno ?? EIO); guest.setX(0, EOF); }
    },
    ungetc(guest) {
      const stream = streams.get(guest.getX(1));
      const value = Number(guest.getX(0) & 0xffn);
      if (!stream || !stream.readable) { guest.setX(0, EOF); return; }
      stream.ungot = value;
      stream.eof = false;
      guest.setX(0, BigInt(value));
    },
    feof(guest) { guest.setX(0, streams.get(guest.getX(0))?.eof ? 1n : 0n); },
    ferror(guest) { guest.setX(0, streams.get(guest.getX(0))?.error ? 1n : 0n); },
    clearerr(guest) {
      const stream = streams.get(guest.getX(0));
      if (stream) { stream.eof = false; stream.error = false; }
    },
    setvbuf(guest) { guest.setX(0, 0n); },
    async puts(guest) {
      try { await writeText(guest, 1, cString(guest, guest.getX(0)) + "\n"); guest.setX(0, 0n); }
      catch (error) { setErrno(guest, error?.errno ?? EIO); guest.setX(0, EOF); }
    },
    async printf(guest) {
      try {
        let index = 1;
        const text = formatGuestPrintf(guest, guest.getX(0), () => guest.getX(index++));
        guest.setX(0, BigInt(await writeText(guest, 1, text)));
      } catch (error) { setErrno(guest, error?.errno ?? EINVAL); guest.setX(0, EOF); }
    },
    async vprintf(guest) {
      try {
        const reader = createAarch64VaListReader(guest, guest.getX(1));
        const text = formatGuestPrintf(guest, guest.getX(0), () => reader.nextGp());
        guest.setX(0, BigInt(await writeText(guest, 1, text)));
      } catch (error) { setErrno(guest, error?.errno ?? EINVAL); guest.setX(0, EOF); }
    },
    async fprintf(guest) {
      const stream = streams.get(guest.getX(0));
      const fd = stream ? stream.fd : 2;
      try {
        let index = 2;
        const text = formatGuestPrintf(guest, guest.getX(1), () => guest.getX(index++));
        guest.setX(0, BigInt(await writeText(guest, fd, text)));
      } catch (error) { if (stream) stream.error = true; setErrno(guest, error?.errno ?? EINVAL); guest.setX(0, EOF); }
    },
    async vfprintf(guest) {
      const stream = streams.get(guest.getX(0));
      const fd = stream ? stream.fd : 2;
      try {
        const reader = createAarch64VaListReader(guest, guest.getX(2));
        const text = formatGuestPrintf(guest, guest.getX(1), () => reader.nextGp());
        guest.setX(0, BigInt(await writeText(guest, fd, text)));
      } catch (error) { if (stream) stream.error = true; setErrno(guest, error?.errno ?? EINVAL); guest.setX(0, EOF); }
    },
    async vasprintf(guest) {
      const outPointer = guest.getX(0);
      try {
        const reader = createAarch64VaListReader(guest, guest.getX(2));
        const text = formatGuestPrintf(guest, guest.getX(1), () => reader.nextGp());
        const bytes = UTF8_ENCODER.encode(text);
        const buffer = allocateRuntime(Math.max(1, bytes.length + 1), 16, "bionic-asprintf");
        guest.writeGuest(buffer, bytes);
        guest.writeGuest(buffer + BigInt(bytes.length), new Uint8Array([0]));
        const slot = new Uint8Array(8);
        new DataView(slot.buffer).setBigUint64(0, buffer, true);
        guest.writeGuest(outPointer, slot);
        guest.setX(0, BigInt(bytes.length));
      } catch (error) { setErrno(guest, error?.errno ?? EINVAL); guest.setX(0, EOF); }
    }
  };

  const stdinPointer = newFileStruct({ writeGuest: () => {} }, 0, true, false);
  streams.get(stdinPointer).eof = true;

  // Bionic's real standard streams live inside __sF (stdin, stdout, stderr at
  // 152-byte strides) and stdout/stderr are pointers into it. Guests read those
  // data symbols directly, so the FILE structs must sit at those addresses.
  function initStandardStreams(guestMemory, stubs) {
    const addresses = new Map();
    for (const stub of stubs) {
      const name = stub?.symbol || stub?.name;
      if (name === "__sF" || name === "stdout" || name === "stderr") {
        try { addresses.set(name, BigInt(stub.address)); } catch { /* not a number */ }
      }
    }
    const fileArray = addresses.get("__sF");
    if (fileArray === undefined) return Object.freeze({ initialized: false });
    const descriptors = [0, 1, 2];
    descriptors.forEach((fd, index) => {
      const pointer = fileArray + BigInt(FILE_BYTES * index);
      const bytes = new Uint8Array(FILE_BYTES);
      const view = new DataView(bytes.buffer);
      const readable = fd === 0;
      let flags = readable ? FLAG_RDONLY : FLAG_WRONLY;
      if (fd === 2) flags |= FLAG_STDERR;
      view.setInt32(OFF_FLAGS, flags, true);
      view.setInt32(OFF_FD, fd, true);
      view.setBigUint64(OFF_SELF, pointer, true);
      guestMemory.writeGuest(pointer, bytes);
      streams.set(pointer, { fd, readable, writable: fd !== 0, eof: fd === 0, error: false, ungot: -1 });
    });
    const slot = new Uint8Array(8);
    new DataView(slot.buffer).setBigUint64(0, fileArray + BigInt(FILE_BYTES), true);
    const stderrSlot = new Uint8Array(8);
    new DataView(stderrSlot.buffer).setBigUint64(0, fileArray + BigInt(FILE_BYTES * 2), true);
    if (addresses.has("stdout")) guestMemory.writeGuest(addresses.get("stdout"), slot);
    if (addresses.has("stderr")) guestMemory.writeGuest(addresses.get("stderr"), stderrSlot);
    return Object.freeze({
      initialized: true,
      fileArray,
      stdin: fileArray,
      stdout: fileArray + BigInt(FILE_BYTES),
      stderr: fileArray + BigInt(FILE_BYTES * 2)
    });
  }
  const registered = [], seen = new Set();
  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || stub.address === undefined) continue;
    const handler = handlers[stub.name];
    if (!handler) continue;
    const address = BigInt(stub.address);
    const key = address.toString(16);
    if (seen.has(key)) continue;
    seen.add(key);
    runtime.registerImport(address, handler, stub.name);
    registered.push(stub.name);
  }
  log(4, "[stdio] registered " + registered.length + " stdio imports: " + registered.join(","));
  return Object.freeze({
    registered: Object.freeze(registered),
    stdinPointer,
    initStandardStreams,
    stdoutFd: 1,
    stderrFd: 2,
    streamCount: () => streams.size
  });
}
