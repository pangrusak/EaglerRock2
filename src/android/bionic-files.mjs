const EACCES = 13, EBADF = 9, EEXIST = 17, EINVAL = 22, EISDIR = 21;
const ENOENT = 2, ENOTDIR = 20, ENOTEMPTY = 39, EMFILE = 24, EFAULT = 14;
const ESPIPE = 29;
const O_ACCMODE = 3, O_RDONLY = 0, O_WRONLY = 1, O_RDWR = 2;
const O_CREAT = 64, O_EXCL = 128, O_TRUNC = 512, O_APPEND = 1024;
const O_DIRECTORY = 65536;
const MAX_PATH_BYTES = 4096, MAX_IO_BYTES = 64 * 1024 * 1024, MAX_FILE_BYTES = 256 * 1024 * 1024;
const STAT_BYTES = 128;

export function normalizeGuestPath(value, cwd = "/") {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0") || value.length > MAX_PATH_BYTES) {
    throw new TypeError("Invalid guest path");
  }
  const absolute = value.startsWith("/") ? value : cwd.replace(/\/$/, "") + "/" + value;
  const parts = [];
  for (const part of absolute.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) throw new RangeError("Guest path escapes the virtual filesystem root");
      parts.pop();
    } else parts.push(part);
  }
  return "/" + parts.join("/");
}

function errno(guest, value) {
  const tp = guest.getTpidrEl0?.() ?? 0n;
  if (tp !== 0n) {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setInt32(0, value, true);
    guest.writeGuest(tp + 0x100n, bytes);
  }
  guest.setX(0, 0xffffffffffffffffn);
}

function cString(guest, address) {
  if (address === 0n) throw new TypeError("Null pathname pointer");
  const bytes = [];
  for (let i = 0; i < MAX_PATH_BYTES; i++) {
    const value = guest.readGuest(address + BigInt(i), 1)[0];
    if (value === 0) return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
    bytes.push(value);
  }
  throw new RangeError("Guest pathname exceeds the path limit");
}

function asCount(value) {
  const count = BigInt.asUintN(64, BigInt(value));
  if (count > BigInt(MAX_IO_BYTES)) throw new RangeError("File I/O request exceeds the configured limit");
  return Number(count);
}

function asOffset(value) {
  return BigInt.asIntN(64, BigInt(value));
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

function writeStat(guest, address, file, directory = false) {
  if (address === 0n) throw new TypeError("Null stat output pointer");
  const bytes = new Uint8Array(STAT_BYTES), view = new DataView(bytes.buffer);
  view.setBigUint64(0, 1n, true);
  view.setBigUint64(8, 1n, true);
  view.setUint32(16, directory ? 0x41ed : (0x8000 | (file.mode ?? 0o644)), true);
  view.setUint32(20, 1, true);
  view.setUint32(24, 10000, true);
  view.setUint32(28, 10000, true);
  view.setBigUint64(32, 0n, true);
  view.setBigUint64(40, 0n, true);
  view.setBigInt64(48, BigInt(directory ? 0 : file.bytes.byteLength), true);
  view.setUint32(56, 4096, true);
  view.setUint32(60, 0, true);
  view.setBigInt64(64, BigInt(Math.ceil((directory ? 0 : file.bytes.byteLength) / 512)), true);
  guest.writeGuest(address, bytes);
}

function parentPath(path) {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

const VIRTUAL_CPU_COUNT = 4;

function virtualCpuInfo() {
  const blocks = [];
  for (let i = 0; i < VIRTUAL_CPU_COUNT; i++) {
    blocks.push([
      `processor\t: ${i}`,
      "BogoMIPS\t: 38.40",
      "Features\t: fp asimd evtstrm aes pmull sha1 sha2 crc32 atomics fphp asimdhp cpuid asimdrdm lrcpc dcpop asimddp",
      "CPU implementer\t: 0x41",
      "CPU architecture\t: 8",
      "CPU variant\t: 0x0",
      "CPU part\t: 0xd05",
      "CPU revision\t: 0"
    ].join("\n"));
  }
  return blocks.join("\n\n") + "\n";
}

function virtualSelfStatus() {
  return [
    "Name:\tMinecraft",
    "State:\tR (running)",
    `Threads:\t${VIRTUAL_CPU_COUNT}`,
    "VmPeak:\t 4194304 kB",
    "VmSize:\t 2097152 kB",
    "VmRSS:\t 1048576 kB",
    "VmData:\t  524288 kB",
    "VmStk:\t     132 kB",
    "Cpus_allowed:\t" + Array.from({ length: VIRTUAL_CPU_COUNT }, (_, i) => i.toString(16)).join(""),
    `Cpus_allowed_list:\t0-${VIRTUAL_CPU_COUNT - 1}`,
    "Mems_allowed_list:\t0"
  ].join("\n") + "\n";
}

const VIRTUAL_FILES = new Map();
{
  const encoder = new TextEncoder();
  const cpuList = `0-${VIRTUAL_CPU_COUNT - 1}\n`;
  for (const [path, contents] of [
    ["/sys/devices/system/cpu/possible", cpuList],
    ["/sys/devices/system/cpu/present", cpuList],
    ["/sys/devices/system/cpu/online", cpuList],
    ["/sys/devices/system/cpu/kernel_max", `${VIRTUAL_CPU_COUNT - 1}\n`],
    ["/proc/cpuinfo", virtualCpuInfo()],
    ["/proc/self/status", virtualSelfStatus()]
  ]) VIRTUAL_FILES.set(path, encoder.encode(contents));
}

/**
 * A bounded POSIX file-descriptor layer. Package files are read-only by default;
 * guest writes become an overlay and are flushed through an optional persistent
 * storage adapter (OPFS in secure browsers).
 */
export function createBionicFileSystem({
  readPackageFile,
  storage = null,
  log = () => {},
  maximumOpenFiles = 256
} = {}) {
  if (typeof readPackageFile !== "function") throw new TypeError("readPackageFile(path) is required");
  if (!Number.isSafeInteger(maximumOpenFiles) || maximumOpenFiles < 8 || maximumOpenFiles > 4096) {
    throw new RangeError("maximumOpenFiles must be between 8 and 4096");
  }
  const descriptors = new Map();
  const overlay = new Map();
  const deleted = new Set();
  const knownFiles = new Set();
  const fileSizes = new Map();
  const modifiedTimes = new Map();
  const writableFiles = new Set();
  const writableDirectories = new Set(["/"]);
  const directories = new Set(["/"]);
  const standard = new Map([
    [0, { kind: "stdin", offset: 0n }],
    [1, { kind: "stdout", offset: 0n }],
    [2, { kind: "stderr", offset: 0n }]
  ]);
  let nextFd = 3;

  function allocFd(file) {
    let fd = nextFd;
    while (descriptors.has(fd) || standard.has(fd)) fd++;
    if (fd >= 3 + maximumOpenFiles) throw Object.assign(new Error("Open file descriptor limit reached"), { errno: EMFILE });
    nextFd = fd + 1;
    descriptors.set(fd, file);
    return fd;
  }

  function createPipe() {
    const buffer = { chunks: [], closedRead: false, closedWrite: false };
    const rfd = allocFd({ kind: "pipe-r", pipe: buffer, offset: 0n, readable: true, writable: false });
    const wfd = allocFd({ kind: "pipe-w", pipe: buffer, offset: 0n, readable: false, writable: true });
    return [rfd, wfd];
  }
  let cwd = "/";
  let mask = 0o022;

  async function load(path) {
    if (deleted.has(path)) return null;
    if (overlay.has(path)) {
      const bytes = overlay.get(path);
      knownFiles.add(path);
      fileSizes.set(path, bytes.byteLength);
      return bytes;
    }
    const virtual = VIRTUAL_FILES.get(path);
    if (virtual) {
      knownFiles.add(path);
      fileSizes.set(path, virtual.byteLength);
      return virtual;
    }
    if (storage?.readFile) {
      const stored = await storage.readFile(path);
      if (stored instanceof Uint8Array) {
        knownFiles.add(path);
        fileSizes.set(path, stored.byteLength);
        const info = await storage.stat?.(path);
        if (info?.modifiedAt) modifiedTimes.set(path, info.modifiedAt);
        return stored;
      }
    }
    try {
      const packaged = await readPackageFile(path.startsWith("/") ? path.slice(1) : path);
      if (packaged instanceof Uint8Array) {
        knownFiles.add(path);
        fileSizes.set(path, packaged.byteLength);
      }
      return packaged instanceof Uint8Array ? packaged : null;
    } catch {
      return null;
    }
  }

  async function flush(file) {
    if (!file.dirty) return;
    overlay.set(file.path, file.bytes);
    knownFiles.add(file.path);
    writableFiles.add(file.path);
    fileSizes.set(file.path, file.bytes.byteLength);
    modifiedTimes.set(file.path, Date.now());
    deleted.delete(file.path);
    if (storage?.writeFile) await storage.writeFile(file.path, file.bytes);
    file.dirty = false;
  }

  function getFile(fd) {
    const number = Number(BigInt.asIntN(32, BigInt(fd)));
    const file = descriptors.get(number);
    if (!file) throw Object.assign(new Error("Invalid file descriptor"), { errno: EBADF });
    return file;
  }

  async function open(pathValue, flags, mode = 0o644, base = cwd) {
    const path = normalizeGuestPath(pathValue, base);
    if (directories.has(path)) throw Object.assign(new Error("Path is a directory"), { errno: EISDIR });
    const flag = Number(BigInt.asIntN(32, BigInt(flags)));
    const access = flag & O_ACCMODE;
    if (![O_RDONLY, O_WRONLY, O_RDWR].includes(access)) throw Object.assign(new Error("Invalid open access mode"), { errno: EINVAL });
    if (directories.has(path)) throw Object.assign(new Error("Path is a directory"), { errno: EISDIR });
    const exists = await load(path);
    const create = (flag & O_CREAT) !== 0;
    if (exists !== null && create && (flag & O_EXCL)) throw Object.assign(new Error("File already exists"), { errno: EEXIST });
    if (exists === null && !create) throw Object.assign(new Error("File not found"), { errno: ENOENT });
    if (exists === null && path === "/") throw Object.assign(new Error("Path is a directory"), { errno: EISDIR });
    let bytes = exists ?? new Uint8Array();
    const writable = access === O_WRONLY || access === O_RDWR;
    const readable = access === O_RDONLY || access === O_RDWR;
    if ((flag & O_TRUNC) && !writable) throw Object.assign(new Error("Read-only descriptor cannot truncate"), { errno: EACCES });
    if (flag & O_TRUNC) bytes = new Uint8Array();
    const file = { kind: "file", path, bytes, offset: flag & O_APPEND ? BigInt(bytes.length) : 0n,
      readable, writable, append: (flag & O_APPEND) !== 0, dirty: exists === null || (flag & O_TRUNC) !== 0,
      mode: Number(mode) & 0o777 };
    let fd = nextFd;
    while (descriptors.has(fd) || standard.has(fd)) fd++;
    if (fd >= 3 + maximumOpenFiles) throw Object.assign(new Error("Open file descriptor limit reached"), { errno: EMFILE });
    nextFd = fd + 1;
    descriptors.set(fd, file);
    directories.add(parentPath(path));
    knownFiles.add(path);
    return fd;
  }

  async function read(fd, guest, buffer, count, offset = null) {
    const number = Number(BigInt.asIntN(32, BigInt(fd)));
    if (number === 0) return 0;
    if (number === 1 || number === 2) throw Object.assign(new Error("Cannot read from output descriptor"), { errno: EBADF });
    const file = getFile(number);
    if (file.kind === "null") return 0;
    if (file.kind === "zero") {
      const length = asCount(count);
      if (length) guest.writeGuest(buffer, new Uint8Array(length));
      return length;
    }
    if (file.kind === "pipe-r") {
      const length = asCount(count);
      if (file.pipe.chunks.length === 0) {
        if (file.pipe.closedWrite) return 0;
        throw Object.assign(new Error("Pipe empty"), { errno: 11 }); // EAGAIN
      }
      const head = file.pipe.chunks[0];
      const take = Math.min(length, head.length);
      const out = head.slice(0, take);
      file.pipe.chunks[0] = take === head.length ? null : head.slice(take);
      if (file.pipe.chunks[0] === null) file.pipe.chunks.shift();
      if (out.length) guest.writeGuest(buffer, out);
      return out.length;
    }
    if (!file.readable) throw Object.assign(new Error("Descriptor is not readable"), { errno: EBADF });
    const length = asCount(count);
    const sequential = offset === null || BigInt.asIntN(64, BigInt(offset)) === -1n;
    const at = sequential ? file.offset : asOffset(offset);
    if (at < 0n) throw Object.assign(new Error("Negative read offset"), { errno: EINVAL });
    const start = Number(at);
    const end = Math.min(file.bytes.length, start + length);
    const result = start >= file.bytes.length ? new Uint8Array() : file.bytes.slice(start, end);
    if (result.length) guest.writeGuest(buffer, result);
    if (sequential) file.offset += BigInt(result.length);
    return result.length;
  }

  async function write(fd, guest, buffer, count, offset = null) {
    const number = Number(BigInt.asIntN(32, BigInt(fd)));
    const length = asCount(count);
    if (number === 1 || number === 2) {
      const bytes = length ? guest.readGuest(buffer, length) : new Uint8Array();
      log(number, new TextDecoder().decode(bytes));
      return length;
    }
    if (number === 0) throw Object.assign(new Error("Cannot write to input descriptor"), { errno: EBADF });
    const file = getFile(number);
    if (file.kind === "pipe-w") {
      if (file.pipe.closedRead) throw Object.assign(new Error("Broken pipe"), { errno: EPIPE });
      const bytes = length ? guest.readGuest(buffer, length) : new Uint8Array();
      if (bytes.length) file.pipe.chunks.push(bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes));
      return length;
    }
    if (file.kind === "null" || file.kind === "zero") return length;
    if (!file.writable) throw Object.assign(new Error("Descriptor is not writable"), { errno: EBADF });
    const at = (offset === null || BigInt.asIntN(64, BigInt(offset)) === -1n) ? (file.append ? BigInt(file.bytes.length) : file.offset) : asOffset(offset);
    if (at < 0n || at > BigInt(MAX_FILE_BYTES) || at + BigInt(length) > BigInt(MAX_FILE_BYTES)) {
      throw Object.assign(new Error("Invalid or oversized file write"), { errno: EINVAL });
    }
    const start = Number(at), end = start + length;
    const next = new Uint8Array(Math.max(file.bytes.length, end));
    next.set(file.bytes);
    if (length) next.set(guest.readGuest(buffer, length), start);
    file.bytes = next;
    file.dirty = true;
    if (offset === null) file.offset = BigInt(end);
    return length;
  }

  function seek(fd, offset, whence) {
    const file = getFile(fd);
    if (file.kind !== "file") throw Object.assign(new Error("Descriptor does not support seeking"), { errno: ESPIPE });
    const value = asOffset(offset);
    const origin = Number(BigInt.asIntN(32, BigInt(whence)));
    const base = origin === 0 ? 0n : origin === 1 ? file.offset : origin === 2 ? BigInt(file.bytes.length) : null;
    if (base === null || base + value < 0n || base + value > BigInt(MAX_FILE_BYTES)) {
      throw Object.assign(new Error("Invalid seek"), { errno: EINVAL });
    }
    file.offset = base + value;
    return file.offset;
  }

  async function close(fd) {
    const number = Number(BigInt.asIntN(32, BigInt(fd)));
    if (standard.has(number)) return true;
    const file = getFile(number);
    await flush(file);
    descriptors.delete(number);
    return true;
  }

  async function openAt(dirfd, pathValue, flags, mode = 0o644) {
    if (Number(BigInt.asIntN(32, BigInt(dirfd))) !== -100) {
      throw Object.assign(new Error("Only AT_FDCWD is supported for openat"), { errno: ENOTDIR });
    }
    return open(pathValue, flags, mode, cwd);
  }

  async function statAt(dirfd, pathValue, guest, output) {
    if (Number(BigInt.asIntN(32, BigInt(dirfd))) !== -100) {
      throw Object.assign(new Error("Only AT_FDCWD is supported for fstatat"), { errno: ENOTDIR });
    }
    return stat(pathValue, guest, output);
  }

  async function accessAt(dirfd, pathValue, mode = 0) {
    if (Number(BigInt.asIntN(32, BigInt(dirfd))) !== -100) {
      throw Object.assign(new Error("Only AT_FDCWD is supported for faccessat"), { errno: ENOTDIR });
    }
    return access(pathValue, mode);
  }

  async function stat(pathValue, guest, output) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (directories.has(path)) {
      writeStat(guest, output, { bytes: new Uint8Array() }, true);
      return 0;
    }
    const bytes = await load(path);
    if (bytes === null) throw Object.assign(new Error("File not found"), { errno: ENOENT });
    writeStat(guest, output, { bytes });
    return 0;
  }

  async function statFd(fd, guest, output) {
    const number = Number(BigInt.asIntN(32, BigInt(fd)));
    if (standard.has(number)) {
      writeStat(guest, output, { bytes: new Uint8Array() });
      return 0;
    }
    const file = getFile(number);
    writeStat(guest, output, file);
    return 0;
  }

  async function access(pathValue) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (directories.has(path) || await load(path) !== null) return 0;
    throw Object.assign(new Error("Path not found"), { errno: ENOENT });
  }

  function getcwd(guest, output, size) {
    const capacity = asCount(size), bytes = new TextEncoder().encode(cwd + "\0");
    if (capacity < bytes.length) throw Object.assign(new Error("getcwd buffer too small"), { errno: EINVAL });
    guest.writeGuest(output, bytes);
    return output;
  }

  function chdir(pathValue) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (!directories.has(path)) throw Object.assign(new Error("Not a directory"), { errno: ENOTDIR });
    cwd = path;
    return 0;
  }

  async function mkdirAt(dirfd, pathValue) {
    if (Number(BigInt.asIntN(32, BigInt(dirfd))) !== -100) {
      throw Object.assign(new Error("Only AT_FDCWD is supported for mkdirat"), { errno: ENOTDIR });
    }
    return mkdir(pathValue);
  }

  async function unlinkAt(dirfd, pathValue, flags = 0) {
    if (Number(BigInt.asIntN(32, BigInt(dirfd))) !== -100) {
      throw Object.assign(new Error("Only AT_FDCWD is supported for unlinkat"), { errno: ENOTDIR });
    }
    const value = Number(BigInt.asIntN(32, BigInt(flags)));
    if (value === 0) return unlink(pathValue);
    if (value === 0x200) return rmdir(pathValue);
    throw Object.assign(new Error("Unsupported unlinkat flags"), { errno: EINVAL });
  }

  async function renameAt(oldDirfd, oldValue, newDirfd, newValue) {
    if (Number(BigInt.asIntN(32, BigInt(oldDirfd))) !== -100
        || Number(BigInt.asIntN(32, BigInt(newDirfd))) !== -100) {
      throw Object.assign(new Error("Only AT_FDCWD is supported for renameat"), { errno: ENOTDIR });
    }
    return rename(oldValue, newValue);
  }

  async function rmdir(pathValue) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (path === "/" || !directories.has(path)) throw Object.assign(new Error("Directory not found"), { errno: ENOENT });
    if ([...directories].some(item => item !== path && item.startsWith(path + "/"))
        || [...knownFiles].some(item => item.startsWith(path + "/"))) {
      throw Object.assign(new Error("Directory not empty"), { errno: ENOTEMPTY });
    }
    if (storage?.removeDirectory) await storage.removeDirectory(path);
    directories.delete(path);
    writableDirectories.delete(path);
    modifiedTimes.delete(path);
    return 0;
  }

  async function unlink(pathValue) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (directories.has(path)) throw Object.assign(new Error("Path is a directory"), { errno: EISDIR });
    if (await load(path) === null) throw Object.assign(new Error("File not found"), { errno: ENOENT });
    overlay.delete(path);
    knownFiles.delete(path);
    writableFiles.delete(path);
    fileSizes.delete(path);
    modifiedTimes.delete(path);
    deleted.add(path);
    if (storage?.deleteFile) await storage.deleteFile(path);
    return 0;
  }

  async function rename(oldValue, newValue) {
    const oldPath = normalizeGuestPath(oldValue, cwd), newPath = normalizeGuestPath(newValue, cwd);
    if (!directories.has(parentPath(newPath))) throw Object.assign(new Error("Destination parent does not exist"), { errno: ENOENT });
    const bytes = await load(oldPath);
    if (bytes === null) throw Object.assign(new Error("Source file not found"), { errno: ENOENT });
    overlay.set(newPath, bytes);
    knownFiles.add(newPath);
    writableFiles.add(newPath);
    fileSizes.set(newPath, bytes.byteLength);
    modifiedTimes.set(newPath, Date.now());
    deleted.delete(newPath);
    if (storage?.writeFile) await storage.writeFile(newPath, bytes);
    overlay.delete(oldPath);
    knownFiles.delete(oldPath);
    writableFiles.delete(oldPath);
    fileSizes.delete(oldPath);
    modifiedTimes.delete(oldPath);
    deleted.add(oldPath);
    if (storage?.deleteFile) await storage.deleteFile(oldPath);
    return 0;
  }

  async function mkdir(pathValue, { recursive = false } = {}) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (directories.has(path)) return recursive ? 0 : (() => { throw Object.assign(new Error("Directory exists"), { errno: EEXIST }); })();
    if (recursive) {
      const parts = path.split("/").filter(Boolean);
      let current = "";
      for (const part of parts) {
        current += "/" + part;
        if (!directories.has(current)) {
          if (storage?.mkdir) await storage.mkdir(current);
          directories.add(current);
          writableDirectories.add(current);
        }
      }
      return 0;
    }
    if (!directories.has(parentPath(path))) throw Object.assign(new Error("Parent directory does not exist"), { errno: ENOENT });
    if (storage?.mkdir) await storage.mkdir(path);
    directories.add(path);
    writableDirectories.add(path);
    return 0;
  }

  async function writeFile(pathValue, bytes) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_FILE_BYTES) {
      throw Object.assign(new Error("Invalid or oversized file content"), { errno: EINVAL });
    }
    if (directories.has(path)) throw Object.assign(new Error("Path is a directory"), { errno: EISDIR });
    await mkdir(parentPath(path), { recursive: true });
    const copy = bytes.slice();
    overlay.set(path, copy);
    knownFiles.add(path);
    writableFiles.add(path);
    fileSizes.set(path, copy.byteLength);
    modifiedTimes.set(path, Date.now());
    deleted.delete(path);
    if (storage?.writeFile) await storage.writeFile(path, copy);
    return true;
  }

  async function createFile(pathValue) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (statInfo(path) !== null || await load(path) !== null) return false;
    return writeFile(path, new Uint8Array());
  }

  function statInfo(pathValue) {
    const path = normalizeGuestPath(pathValue, cwd);
    if (deleted.has(path)) return null;
    if (directories.has(path)) return Object.freeze({ kind: "directory", size: 0, modifiedAt: modifiedTimes.get(path) ?? 0 });
    if (knownFiles.has(path) || overlay.has(path)) {
      return Object.freeze({ kind: "file", size: fileSizes.get(path) ?? overlay.get(path)?.byteLength ?? null,
        modifiedAt: modifiedTimes.get(path) ?? 0, writable: writableFiles.has(path) });
    }
    return null;
  }

  async function statInfoAsync(pathValue, { includeSize = false } = {}) {
    const path = normalizeGuestPath(pathValue, cwd);
    let info = statInfo(path);
    if (!info) {
      const bytes = await load(path);
      if (bytes === null) return null;
      info = statInfo(path);
    }
    if (includeSize && info?.kind === "file" && info.size == null) {
      const bytes = await load(path);
      if (bytes === null) return null;
      info = statInfo(path);
    }
    return info;
  }

  async function primePackageAssets(packagePaths = []) {
    if (!Array.isArray(packagePaths)) throw new TypeError("Package asset index must be an array");
    directories.add("/assets");
    let count = 0;
    for (const value of packagePaths) {
      if (typeof value !== "string" || !value.startsWith("assets/")) continue;
      const relative = value.slice("assets/".length);
      const parts = relative.split("/");
      if (!relative || parts.some(part => !part || part === "." || part === ".." || part.includes("\\0"))) continue;
      const filePath = "/assets/" + parts.join("/");
      let parent = "/assets";
      for (const part of parts.slice(0, -1)) {
        parent += "/" + part;
        directories.add(parent);
      }
      knownFiles.add(filePath);
      count++;
    }
    return count;
  }

  async function primeStorage() {
    if (!storage?.listDirectory) return 0;
    let count = 0;
    async function visit(directory) {
      const entries = await storage.listDirectory(directory);
      for (const entry of entries) {
        const path = (directory === "/" ? "" : directory) + "/" + entry.name;
        if (entry.kind === "directory") {
          directories.add(path);
          writableDirectories.add(path);
          await visit(path);
        } else {
          knownFiles.add(path);
          writableFiles.add(path);
          const info = await storage.stat?.(path);
          if (info) { fileSizes.set(path, info.size); modifiedTimes.set(path, info.modifiedAt ?? 0); }
          count++;
        }
      }
    }
    await visit("/");
    return count;
  }

  async function fsync(fd) {
    const file = getFile(fd);
    await flush(file);
    return 0;
  }

  async function truncate(fd, sizeValue) {
    const file = getFile(fd);
    if (!file.writable) throw Object.assign(new Error("Descriptor is not writable"), { errno: EBADF });
    const size = asCount(sizeValue);
    const next = new Uint8Array(size);
    next.set(file.bytes.subarray(0, size));
    file.bytes = next;
    file.dirty = true;
    if (file.offset > BigInt(size)) file.offset = BigInt(size);
    return 0;
  }

  /** Bytes a read on this descriptor would return now, or 0 (for ALooper_poll*). */
  function readableBytes(fd) {
    const number = Number(BigInt.asIntN(32, BigInt(fd)));
    const file = descriptors.get(number);
    if (!file) return 0;
    if (file.kind === "pipe-r") {
      return file.pipe.chunks.reduce((total, chunk) => total + (chunk ? chunk.length : 0), 0);
    }
    if (file.kind === "zero" || file.kind === "null") return 0;
    if (!file.readable) return 0;
    return Math.max(0, file.bytes.length - Number(file.offset));
  }

  function closeAll() {
    if (descriptors.size) throw new Error("Cannot close Bionic filesystem with open descriptors");
    return true;
  }

  function pipe() { return createPipe(); }

  return Object.freeze({
    open, openAt, read, write, seek, close, stat, statAt, statFd, access, accessAt, getcwd, chdir, unlink, unlinkAt, rename, renameAt, mkdir, mkdirAt, rmdir, fsync, truncate,
    writeFile, createFile, statInfo, statInfoAsync, primePackageAssets, primeStorage, pipe, readableBytes,
    stats: () => Object.freeze({ openFiles: descriptors.size, overlayFiles: overlay.size, deletedFiles: deleted.size }),
    closeAll
  });
}

/** Register POSIX-style Android libc file operations against the guest VFS. */
export function registerBionicFileImports(runtime, fileSystem, importStubs) {
  if (runtime == null || typeof runtime.registerImport !== "function" || fileSystem == null) {
    throw new TypeError("A guest runtime and Bionic filesystem are required");
  }
  if (!Array.isArray(importStubs)) throw new TypeError("importStubs must be an array");
  const handlers = {
    pipe(guest) {
      try {
        const out = guest.getX(0);
        const [rfd, wfd] = fileSystem.pipe();
        const bytes = new Uint8Array(8);
        const dv = new DataView(bytes.buffer);
        dv.setInt32(0, rfd, true); dv.setInt32(4, wfd, true);
        guest.writeGuest(out, bytes);
        guest.setX(0, 0n);
      } catch (e) { errno(guest, e.errno ?? EINVAL); }
    },
    pipe2(guest) { return handlers.pipe(guest); },
    fcntl(guest) { guest.setX(0, 0n); },
    __fcntl_real(guest) { guest.setX(0, 0n); },
    async open(guest) { try { guest.setX(0, BigInt(await fileSystem.open(cString(guest, guest.getX(0)), guest.getX(1), guest.getX(2)))); } catch (e) { errno(guest, e.errno ?? (e instanceof TypeError ? EFAULT : EINVAL)); } },
    async open64(guest) { return handlers.open(guest); },
    async __open_2(guest) { return handlers.open(guest); },
    async openat(guest) { try { guest.setX(0, BigInt(await fileSystem.openAt(guest.getX(0), cString(guest, guest.getX(1)), guest.getX(2), guest.getX(3)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async openat64(guest) { return handlers.openat(guest); },
    async __openat_2(guest) { return handlers.openat(guest); },
    async creat(guest) { try { guest.setX(0, BigInt(await fileSystem.open(cString(guest, guest.getX(0)), O_CREAT | O_WRONLY | O_TRUNC, guest.getX(1)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async close(guest) { try { guest.setX(0, await fileSystem.close(guest.getX(0)) ? 0n : 0n); } catch (e) { errno(guest, e.errno ?? EBADF); } },
    async read(guest) { try { guest.setX(0, BigInt(await fileSystem.read(guest.getX(0), guest, guest.getX(1), guest.getX(2)))); } catch (e) { errno(guest, e.errno ?? (e instanceof RangeError ? EFAULT : EINVAL)); } },
    async __read_chk(guest) { try { if (BigInt.asUintN(64, guest.getX(3)) < BigInt.asUintN(64, guest.getX(2))) throw Object.assign(new Error("Buffer size too small"), { errno: EINVAL }); guest.setX(0, BigInt(await fileSystem.read(guest.getX(0), guest, guest.getX(1), guest.getX(2)))); } catch (e) { errno(guest, e.errno ?? (e instanceof RangeError ? EFAULT : EINVAL)); } },
    async __pread64_chk(guest) { try { if (BigInt.asUintN(64, guest.getX(4)) < BigInt.asUintN(64, guest.getX(2))) throw Object.assign(new Error("Buffer size too small"), { errno: EINVAL }); guest.setX(0, BigInt(await fileSystem.read(guest.getX(0), guest, guest.getX(1), guest.getX(2), guest.getX(3)))); } catch (e) { errno(guest, e.errno ?? (e instanceof RangeError ? EFAULT : EINVAL)); } },
    async write(guest) { try { guest.setX(0, BigInt(await fileSystem.write(guest.getX(0), guest, guest.getX(1), guest.getX(2)))); } catch (e) { errno(guest, e.errno ?? (e instanceof RangeError ? EFAULT : EINVAL)); } },
    async pread64(guest) { try { guest.setX(0, BigInt(await fileSystem.read(guest.getX(0), guest, guest.getX(1), guest.getX(2), guest.getX(3)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async pwrite64(guest) { try { guest.setX(0, BigInt(await fileSystem.write(guest.getX(0), guest, guest.getX(1), guest.getX(2), guest.getX(3)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    lseek(guest) { try { guest.setX(0, BigInt.asUintN(64, fileSystem.seek(guest.getX(0), guest.getX(1), guest.getX(2)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    lseek64(guest) { return handlers.lseek(guest); },
    async fstat(guest) { try { guest.setX(0, BigInt(await fileSystem.statFd(guest.getX(0), guest, guest.getX(1)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async fstat64(guest) { return handlers.fstat(guest); },
    async stat64(guest) { return handlers.stat(guest); },
    async fstatat(guest) { try { guest.setX(0, BigInt(await fileSystem.statAt(guest.getX(0), cString(guest, guest.getX(1)), guest, guest.getX(2)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async fstatat64(guest) { return handlers.fstatat(guest); },
    async faccessat(guest) { try { guest.setX(0, BigInt(await fileSystem.accessAt(guest.getX(0), cString(guest, guest.getX(1)), guest.getX(2)))); } catch (e) { errno(guest, e.errno ?? ENOENT); } },
    async faccessat2(guest) { return handlers.faccessat(guest); },
    async access(guest) { try { guest.setX(0, BigInt(await fileSystem.access(cString(guest, guest.getX(0)), guest.getX(1)))); } catch (e) { errno(guest, e.errno ?? ENOENT); } },
    async getcwd(guest) { try { if (guest.getX(0) === 0n) throw Object.assign(new Error("Null getcwd output pointer"), { errno: EFAULT }); guest.setX(0, BigInt(fileSystem.getcwd(guest, guest.getX(0), guest.getX(1)))); } catch (e) { errno(guest, e.errno ?? EFAULT); } },
    async chdir(guest) { try { guest.setX(0, BigInt(fileSystem.chdir(cString(guest, guest.getX(0))))); } catch (e) { errno(guest, e.errno ?? ENOTDIR); } },
    async stat(guest) { try { guest.setX(0, BigInt(await fileSystem.stat(cString(guest, guest.getX(0)), guest, guest.getX(1)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async unlink(guest) { try { guest.setX(0, BigInt(await fileSystem.unlink(cString(guest, guest.getX(0))))); } catch (e) { errno(guest, e.errno ?? ENOENT); } },
    async unlinkat(guest) { try { guest.setX(0, BigInt(await fileSystem.unlinkAt(guest.getX(0), cString(guest, guest.getX(1)), guest.getX(2)))); } catch (e) { errno(guest, e.errno ?? ENOENT); } },
    async mkdirat(guest) { try { guest.setX(0, BigInt(await fileSystem.mkdirAt(guest.getX(0), cString(guest, guest.getX(1))))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async renameat(guest) { try { guest.setX(0, BigInt(await fileSystem.renameAt(guest.getX(0), cString(guest, guest.getX(1)), guest.getX(2), cString(guest, guest.getX(3))))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async renameat2(guest) { if (guest.getX(4) !== 0n) return errno(guest, EINVAL); return handlers.renameat(guest); },
    async rename(guest) { try { guest.setX(0, BigInt(await fileSystem.rename(cString(guest, guest.getX(0)), cString(guest, guest.getX(1))))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async mkdir(guest) { try { guest.setX(0, BigInt(await fileSystem.mkdir(cString(guest, guest.getX(0))))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async rmdir(guest) { try { guest.setX(0, BigInt(await fileSystem.rmdir(cString(guest, guest.getX(0))))); } catch (e) { errno(guest, e.errno ?? ENOENT); } },
    async fsync(guest) { try { guest.setX(0, BigInt(await fileSystem.fsync(guest.getX(0)))); } catch (e) { errno(guest, e.errno ?? EBADF); } },
    async fdatasync(guest) { return handlers.fsync(guest); },
    async ftruncate(guest) { try { guest.setX(0, BigInt(await fileSystem.truncate(guest.getX(0), guest.getX(1)))); } catch (e) { errno(guest, e.errno ?? EINVAL); } },
    async ftruncate64(guest) { return handlers.ftruncate(guest); }
  };
  const registered = [], unhandled = [], seen = new Set();
  for (const stub of importStubs) {
    if (!stub || typeof stub.name !== "string" || stub.address === undefined) throw new TypeError("Malformed Bionic file import stub");
    const address = BigInt(stub.address), key = address.toString(16) + ":" + stub.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const handler = handlers[stub.name];
    if (!handler) { unhandled.push({ name: stub.name, address: "0x" + address.toString(16) }); continue; }
    runtime.registerImport(address, handler, stub.name);
    registered.push({ name: stub.name, address: "0x" + address.toString(16) });
  }
  return Object.freeze({ registered: Object.freeze(registered), unhandled: Object.freeze(unhandled) });
}
