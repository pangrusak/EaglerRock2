const EINVAL = -22;
const SUPPORTED_FORMATS = new Set([1, 2, 4]);

function setReturn(guest, value) {
  guest.setX(0, BigInt.asUintN(64, BigInt(value)));
}

function normalizeEntries(symbolAddresses) {
  return symbolAddresses instanceof Map ? [...symbolAddresses.entries()]
    : Array.isArray(symbolAddresses) ? symbolAddresses.map(stub => [stub.name, stub.address])
      : Object.entries(symbolAddresses ?? {});
}

/**
 * Browser-backed ANativeWindow handles. The canvas is the presentation target
 * for the EGL/WebGL layer; this module only implements the NDK window metadata
 * and reference-management surface, not EGL or GLES.
 */
export class AndroidNativeWindowRuntime {
  constructor(host, { canvas, width, height, format = 1, surfaceResolver = null } = {}) {
    if (host == null || typeof host.allocateRuntime !== "function"
        || typeof host.registerImport !== "function") {
      throw new TypeError("An initialized EaglerRockHost is required");
    }
    if (canvas == null) {
      if (typeof OffscreenCanvas !== "function") {
        throw new TypeError("A browser OffscreenCanvas must be supplied for ANativeWindow");
      }
      if (!Number.isSafeInteger(width) || width <= 0
          || !Number.isSafeInteger(height) || height <= 0) {
        throw new RangeError("ANativeWindow dimensions must be positive integers");
      }
      canvas = new OffscreenCanvas(width, height);
    }
    const resolvedWidth = width ?? canvas.width;
    const resolvedHeight = height ?? canvas.height;
    if (!Number.isSafeInteger(resolvedWidth) || resolvedWidth <= 0
        || !Number.isSafeInteger(resolvedHeight) || resolvedHeight <= 0
        || !SUPPORTED_FORMATS.has(format)) {
      throw new RangeError("Invalid ANativeWindow dimensions or pixel format");
    }
    this.host = host;
    this.surfaceResolver = surfaceResolver;
    this.pointer = host.allocateRuntime(8, 8);
    this.canvas = canvas;
    this.width = resolvedWidth;
    this.height = resolvedHeight;
    this.format = format;
    this.baseWidth = resolvedWidth;
    this.baseHeight = resolvedHeight;
    this.baseFormat = format;
    this.dataSpace = 0;
    this.transform = 0;
    this.references = 1;
    this.destroyed = false;
    this.frameRate = 0;
    this.canvas.width = resolvedWidth;
    this.canvas.height = resolvedHeight;
  }

  resize(width, height, format = 0) {
    if (this.destroyed || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
        || !((width === 0 && height === 0) || (width > 0 && height > 0))
        || (format !== 0 && !SUPPORTED_FORMATS.has(format))) return EINVAL;
    if (width === 0 && height === 0) {
      this.width = this.baseWidth;
      this.height = this.baseHeight;
    } else {
      this.width = width;
      this.height = height;
    }
    this.format = format === 0 ? this.baseFormat : format;
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    return 0;
  }

  fromSurface(env, surface) {
    if (this.destroyed || !surface || typeof this.surfaceResolver !== "function") return 0n;
    try {
      const resolved = this.surfaceResolver(BigInt(env), BigInt(surface), this);
      const pointer = BigInt(resolved ?? 0);
      if (pointer !== this.pointer || this.destroyed) return 0n;
      // ANativeWindow_fromSurface returns an acquired reference. The caller
      // releases it when GameActivity replaces or destroys the Java Surface.
      if (this.acquire() !== 0) return 0n;
      return pointer;
    } catch {
      return 0n;
    }
  }

  acquire() {
    if (this.destroyed || this.references >= 0x7fffffff) return EINVAL;
    this.references++;
    return 0;
  }

  release() {
    if (this.destroyed || this.references <= 0) return EINVAL;
    this.references--;
    if (this.references === 0) this.destroyed = true;
    return 0;
  }

  destroy() {
    this.destroyed = true;
    this.references = 0;
  }
}

export function registerAndroidNativeWindowImports(host, symbolAddresses) {
  if (host == null || typeof host.registerImport !== "function") {
    throw new TypeError("An initialized EaglerRockHost is required");
  }
  const entries = normalizeEntries(symbolAddresses);
  const handlers = {
    ANativeWindow_fromSurface(guest) {
      const window = host.androidNativeWindowRuntime;
      setReturn(guest, window ? window.fromSurface(guest.getX(0), guest.getX(1)) : 0n);
    },
    ANativeWindow_acquire(guest) {
      const window = host.androidNativeWindowRuntime;
      if (window && guest.getX(0) === window.pointer) window.acquire();
    },
    ANativeWindow_release(guest) {
      const window = host.androidNativeWindowRuntime;
      if (window && guest.getX(0) === window.pointer) window.release();
    },
    ANativeWindow_getWidth(guest) {
      const window = host.androidNativeWindowRuntime;
      setReturn(guest, window && guest.getX(0) === window.pointer && !window.destroyed
        ? window.width : EINVAL);
    },
    ANativeWindow_getHeight(guest) {
      const window = host.androidNativeWindowRuntime;
      setReturn(guest, window && guest.getX(0) === window.pointer && !window.destroyed
        ? window.height : EINVAL);
    },
    ANativeWindow_getFormat(guest) {
      const window = host.androidNativeWindowRuntime;
      setReturn(guest, window && guest.getX(0) === window.pointer && !window.destroyed
        ? window.format : EINVAL);
    },
    ANativeWindow_setBuffersGeometry(guest) {
      const window = host.androidNativeWindowRuntime;
      if (!window || guest.getX(0) !== window.pointer) {
        setReturn(guest, EINVAL);
        return;
      }
      const width = Number(BigInt.asIntN(32, guest.getX(1)));
      const height = Number(BigInt.asIntN(32, guest.getX(2)));
      const format = Number(BigInt.asIntN(32, guest.getX(3)));
      setReturn(guest, window.resize(width, height, format));
    },
    ANativeWindow_setBuffersTransform(guest) {
      const window = host.androidNativeWindowRuntime;
      const transform = Number(BigInt.asUintN(32, guest.getX(1)));
      if (!window || window.destroyed || guest.getX(0) !== window.pointer || (transform & ~7) !== 0) {
        setReturn(guest, EINVAL);
        return;
      }
      window.transform = transform;
      setReturn(guest, 0);
    },
    ANativeWindow_getBuffersDataSpace(guest) {
      const window = host.androidNativeWindowRuntime;
      setReturn(guest, window && !window.destroyed && guest.getX(0) === window.pointer ? window.dataSpace : EINVAL);
    },
    ANativeWindow_setBuffersDataSpace(guest) {
      const window = host.androidNativeWindowRuntime;
      if (!window || window.destroyed || guest.getX(0) !== window.pointer) {
        setReturn(guest, EINVAL);
        return;
      }
      window.dataSpace = Number(BigInt.asIntN(32, guest.getX(1)));
      setReturn(guest, 0);
    }
  };
  const registered = [];
  const unhandled = [];
  for (const [name, address] of entries) {
    if (address == null) continue;
    const handler = handlers[name];
    if (!handler) {
      unhandled.push(name);
      continue;
    }
    const guestAddress = BigInt(address);
    const existing = host.imports.get(guestAddress);
    if (existing) {
      if (host.importNames?.get(guestAddress) !== name) {
        throw new RangeError("ANativeWindow import address conflicts with another host import");
      }
    } else {
      host.registerImport(guestAddress, handler, name);
    }
    registered.push(name);
  }
  return { registered, unhandled };
}

export function createAndroidNativeWindow(host, options) {
  return new AndroidNativeWindowRuntime(host, options);
}
