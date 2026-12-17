const MAX_PATH_BYTES = 4096;
const MAX_ASSET_BYTES = 256 * 1024 * 1024;
const AASSET_MODE_UNKNOWN = 0, AASSET_MODE_RANDOM = 1, AASSET_MODE_STREAMING = 2, AASSET_MODE_BUFFER = 3;

function cString(guest, address) {
  if (address === 0n) throw new TypeError("Null asset pathname pointer");
  const bytes = [];
  for (let i = 0; i < MAX_PATH_BYTES; i++) {
    const value = guest.readGuest(address + BigInt(i), 1)[0];
    if (value === 0) return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
    bytes.push(value);
  }
  throw new RangeError("Asset pathname exceeds the path limit");
}

function normalizeAssetPath(value) {
  if (typeof value !== "string" || value.includes("\0") || value.includes("\\")) {
    throw new TypeError("Invalid APK asset path");
  }
  const parts = [];
  for (const part of value.replace(/^\/+/, "").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") throw new RangeError("APK asset path traversal is forbidden");
    parts.push(part);
  }
  if (parts[0] === "assets") parts.shift();
  return parts.join("/");
}

function asCount(value) {
  const count = BigInt.asUintN(64, BigInt(value));
  if (count > BigInt(MAX_ASSET_BYTES)) throw new RangeError("Asset read exceeds the configured limit");
  return Number(count);
}

function setReturn(guest, value) {
  guest.setX(0, BigInt.asUintN(64, BigInt(value)));
}

export function createBionicAssetManager({
  readAsset,
  listAssets = async () => [],
  allocateRuntime,
  freeRuntime = null,
  maximumOpenAssets = 512,
  maximumOpenDirectories = 128
} = {}) {
  if (typeof readAsset !== "function" || typeof listAssets !== "function"
      || typeof allocateRuntime !== "function"
      || (freeRuntime !== null && typeof freeRuntime !== "function")) {
    throw new TypeError("Asset manager requires readAsset, listAssets and allocateRuntime callbacks");
  }
  const managerPointer = BigInt(allocateRuntime(16, 8));
  const managerKey = managerPointer.toString();
  const assets = new Map(), directories = new Map();
  let nextAssetId = 1, nextDirectoryId = 1;
  let heldBytes = 0, bufferedBytes = 0, peakHeldBytes = 0;

  const assetOpenCounts = new Map();
  async function open(pathValue, mode = AASSET_MODE_UNKNOWN) {
    if (![AASSET_MODE_UNKNOWN, AASSET_MODE_RANDOM, AASSET_MODE_STREAMING, AASSET_MODE_BUFFER].includes(Number(mode))) {
      return 0n;
    }
    const path = normalizeAssetPath(pathValue);
    if (!path) return 0n;
    const n = (assetOpenCounts.get(path) || 0) + 1;
    assetOpenCounts.set(path, n);
    if (n === 40 || n === 1000 || n === 100000) console.log("[web] [asset-open] x" + n + " " + path);
    let bytes;
    const started = Date.now();
    try { bytes = await readAsset(path); } catch { return 0n; }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_ASSET_BYTES) return 0n;
    if (assets.size >= maximumOpenAssets) throw new RangeError("Too many open APK assets");
    const pointer = BigInt(allocateRuntime(32, 8));
    const id = nextAssetId++;
    assets.set(pointer.toString(), { pointer, id, path, bytes, offset: 0, bufferPointer: 0n });
    heldBytes += bytes.byteLength;
    peakHeldBytes = Math.max(peakHeldBytes, heldBytes);
    if (globalThis.LC_ASSET_LOG) console.log("[web] [asset-open] #" + id + " " + path + " bytes=" + bytes.byteLength + " ms=" + (Date.now() - started) + " open=" + assets.size + " held=" + heldBytes);
    return pointer;
  }

  async function openDirectory(pathValue) {
    const path = normalizeAssetPath(pathValue);
    const prefix = path ? "assets/" + path.replace(/\/$/, "") + "/" : "assets/";
    const all = await listAssets(prefix);
    if (!Array.isArray(all)) throw new TypeError("listAssets must return an array of package paths");
    const names = [...new Set(all.filter(item => typeof item === "string" && item.startsWith(prefix))
      .map(item => item.slice(prefix.length)).filter(item => item && !item.includes("/")))].sort();
    if (directories.size >= maximumOpenDirectories) throw new RangeError("Too many open APK asset directories");
    const pointer = BigInt(allocateRuntime(16, 8));
    directories.set(pointer.toString(), { pointer, names, index: 0 });
    nextDirectoryId++;
    return pointer;
  }

  function getAsset(pointer) {
    const asset = assets.get(BigInt(pointer).toString());
    if (!asset) throw new RangeError("Invalid AAsset handle");
    return asset;
  }

  function getDirectory(pointer) {
    const directory = directories.get(BigInt(pointer).toString());
    if (!directory) throw new RangeError("Invalid AAssetDir handle");
    return directory;
  }

  const handlers = {
    AAssetManager_fromJava(guest) {
      setReturn(guest, guest.getX(1) === 0n ? 0n : managerPointer);
    },
    async AAssetManager_open(guest) {
      const k = (handlers._openCalls = (handlers._openCalls || 0) + 1);
      const wantLog = k <= 5 || k % 200000 === 0;
      try {
        if (guest.getX(0) !== managerPointer) { if (wantLog) console.log("[web] [asset-call] #" + k + " badmgr x0=0x" + guest.getX(0).toString(16) + " mgr=0x" + managerPointer.toString(16)); return setReturn(guest, 0n); }
        let p = "?", err = "";
        try { p = cString(guest, guest.getX(1)); } catch (e) { err = e.message; }
        if (wantLog) console.log("[web] [asset-call] #" + k + " path=" + p + " mode=" + guest.getX(2) + (err ? " err=" + err : ""));
        setReturn(guest, await open(cString(guest, guest.getX(1)), guest.getX(2)));
      } catch { setReturn(guest, 0n); }
    },
    async AAssetManager_openNonAsset(guest) { return handlers.AAssetManager_open(guest); },
    async AAssetManager_openDir(guest) {
      try {
        if (guest.getX(0) !== managerPointer) return setReturn(guest, 0n);
        setReturn(guest, await openDirectory(cString(guest, guest.getX(1))));
      } catch { setReturn(guest, 0n); }
    },
    async AAssetManager_openNonAssetDir(guest) { return handlers.AAssetManager_openDir(guest); },
    AAsset_read(guest) {
      try {
        const asset = getAsset(guest.getX(0)), count = asCount(guest.getX(2));
        if (count && guest.getX(1) === 0n) return setReturn(guest, -1n);
        const end = Math.min(asset.bytes.byteLength, asset.offset + count);
        const bytes = asset.bytes.subarray(asset.offset, end);
        if (bytes.length) guest.writeGuest(guest.getX(1), bytes);
        asset.offset = end;
        setReturn(guest, bytes.length);
      } catch { setReturn(guest, -1n); }
    },
    AAsset_seek(guest) { return seek(guest); },
    AAsset_seek64(guest) { return seek(guest); },
    AAsset_getLength(guest) { try { setReturn(guest, getAsset(guest.getX(0)).bytes.byteLength); } catch { setReturn(guest, -1n); } },
    AAsset_getLength64(guest) { return handlers.AAsset_getLength(guest); },
    AAsset_getRemainingLength(guest) {
      try { const asset = getAsset(guest.getX(0)); setReturn(guest, asset.bytes.byteLength - asset.offset); }
      catch { setReturn(guest, -1n); }
    },
    AAsset_getRemainingLength64(guest) { return handlers.AAsset_getRemainingLength(guest); },
    AAsset_getBuffer(guest) {
      try {
        const asset = getAsset(guest.getX(0));
        if (asset.bufferPointer === 0n) {
          asset.bufferPointer = BigInt(allocateRuntime(Math.max(1, asset.bytes.byteLength), 16));
          if (asset.bytes.byteLength) guest.writeGuest(asset.bufferPointer, asset.bytes);
          bufferedBytes += asset.bytes.byteLength;
          if (globalThis.LC_ASSET_LOG) console.log("[web] [asset-buffer] #" + asset.id + " " + asset.path + " bytes=" + asset.bytes.byteLength + " buffered=" + bufferedBytes);
        }
        setReturn(guest, asset.bufferPointer);
      } catch { setReturn(guest, 0n); }
    },
    AAsset_isAllocated(guest) { try { setReturn(guest, getAsset(guest.getX(0)).bufferPointer !== 0n ? 1n : 0n); } catch { setReturn(guest, 0n); } },
    AAsset_close(guest) {
      const key = BigInt(guest.getX(0)).toString();
      const asset = assets.get(key);
      if (asset) {
        assets.delete(key);
        heldBytes -= asset.bytes.byteLength;
        if (asset.bufferPointer !== 0n) {
          bufferedBytes -= asset.bytes.byteLength;
          if (freeRuntime) freeRuntime(asset.bufferPointer);
          asset.bufferPointer = 0n;
        }
        if (globalThis.LC_ASSET_LOG) console.log("[web] [asset-close] #" + asset.id + " " + asset.path + " open=" + assets.size + " held=" + heldBytes + " buffered=" + bufferedBytes);
      }
      setReturn(guest, 0n);
    },
    AAssetDir_getNextFileName(guest) {
      try {
        const directory = getDirectory(guest.getX(0));
        if (directory.index >= directory.names.length) return setReturn(guest, 0n);
        const bytes = new TextEncoder().encode(directory.names[directory.index++] + "\0");
        const pointer = BigInt(allocateRuntime(bytes.byteLength, 1));
        guest.writeGuest(pointer, bytes);
        setReturn(guest, pointer);
      } catch { setReturn(guest, 0n); }
    },
    AAssetDir_rewind(guest) { try { getDirectory(guest.getX(0)).index = 0; setReturn(guest, 0n); } catch { setReturn(guest, 0n); } },
    AAssetDir_close(guest) { setReturn(guest, directories.delete(BigInt(guest.getX(0)).toString()) ? 0n : 0n); },
    AAsset_openFileDescriptor(guest) { setReturn(guest, -1n); },
    AAsset_openFileDescriptor64(guest) { setReturn(guest, -1n); },
    AAssetManager_openFd(guest) { setReturn(guest, -1n); },
    AAssetManager_openNonAssetFd(guest) { setReturn(guest, -1n); }
  };

  function seek(guest) {
    try {
      const asset = getAsset(guest.getX(0));
      const offset = BigInt.asIntN(64, guest.getX(1));
      const whence = Number(BigInt.asIntN(32, guest.getX(2)));
      const base = whence === 0 ? 0 : whence === 1 ? asset.offset
        : whence === 2 ? asset.bytes.byteLength : null;
      if (base === null || base + Number(offset) < 0 || base + Number(offset) > asset.bytes.byteLength) {
        return setReturn(guest, -1n);
      }
      asset.offset = base + Number(offset);
      setReturn(guest, asset.offset);
    } catch { setReturn(guest, -1n); }
  }

  return Object.freeze({
    pointer: managerPointer,
    register(runtime, importStubs) {
      if (!runtime || typeof runtime.registerImport !== "function" || !Array.isArray(importStubs)) {
        throw new TypeError("A guest runtime and import stub list are required");
      }
      const registered = [], unhandled = [], seen = new Set();
      for (const stub of importStubs) {
        if (!stub || typeof stub.name !== "string" || stub.address === undefined) throw new TypeError("Malformed AAsset import stub");
        const address = BigInt(stub.address), key = address.toString(16) + ":" + stub.name;
        if (seen.has(key)) continue;
        seen.add(key);
        const handler = handlers[stub.name];
        if (!handler) { unhandled.push({ name: stub.name, address: "0x" + address.toString(16) }); continue; }
        runtime.registerImport(address, handler, stub.name);
        registered.push({ name: stub.name, address: "0x" + address.toString(16) });
      }
      return Object.freeze({ registered: Object.freeze(registered), unhandled: Object.freeze(unhandled) });
    },
    stats: () => Object.freeze({ openAssets: assets.size, openDirectories: directories.size, heldBytes, bufferedBytes, peakHeldBytes, openedAssets: nextAssetId - 1 }),
    closeAll() {
      if (freeRuntime) for (const asset of assets.values()) if (asset.bufferPointer !== 0n) freeRuntime(asset.bufferPointer);
      assets.clear(); directories.clear(); heldBytes = 0; bufferedBytes = 0;
    }
  });
}
