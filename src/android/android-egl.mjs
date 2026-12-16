const EGL_FALSE = 0;
const EGL_TRUE = 1;
const EGL_SUCCESS = 0x3000;
const EGL_NOT_INITIALIZED = 0x3001;
const EGL_BAD_ALLOC = 0x3003;
const EGL_BAD_ATTRIBUTE = 0x3004;
const EGL_BAD_CONFIG = 0x3005;
const EGL_BAD_CONTEXT = 0x3006;
const EGL_BAD_DISPLAY = 0x3008;
const EGL_BAD_MATCH = 0x3009;
const EGL_BAD_NATIVE_WINDOW = 0x300b;
const EGL_BAD_PARAMETER = 0x300c;
const EGL_BAD_SURFACE = 0x300d;
const EGL_CONTEXT_LOST = 0x300e;
const EGL_NONE = 0x3038;
const EGL_RED_SIZE = 0x3024;
const EGL_GREEN_SIZE = 0x3023;
const EGL_BLUE_SIZE = 0x3022;
const EGL_ALPHA_SIZE = 0x3021;
const EGL_DEPTH_SIZE = 0x3025;
const EGL_STENCIL_SIZE = 0x3026;
const EGL_CONFIG_ID = 0x3028;
const EGL_SURFACE_TYPE = 0x3033;
const EGL_RENDERABLE_TYPE = 0x3040;
const EGL_WIDTH = 0x3057;
const EGL_HEIGHT = 0x3056;
const EGL_DRAW = 0x3059;
const EGL_READ = 0x305a;
const EGL_CONTEXT_CLIENT_VERSION = 0x3098;
const EGL_CONTEXT_MINOR_VERSION = 0x30fb;
const EGL_CONTEXT_FLAGS = 0x30fc;
const EGL_RENDER_BUFFER = 0x3086;
const EGL_BACK_BUFFER = 0x3084;
const EGL_SWAP_BEHAVIOR = 0x3093;
const EGL_BUFFER_DESTROYED = 0x3095;
const EGL_BUFFER_PRESERVED = 0x3094;
const EGL_GL_COLORSPACE = 0x309d;
const EGL_GL_COLORSPACE_SRGB = 0x3089;
const EGL_GL_COLORSPACE_LINEAR = 0x308a;
const EGL_OPENGL_ES_API = 0x30a0;
const EGL_WINDOW_BIT = 0x0004;
const EGL_OPENGL_ES2_BIT = 0x0004;
const EGL_OPENGL_ES3_BIT = 0x0040;

function setReturn(host, value) {
  host.setX(0, BigInt.asUintN(64, BigInt(value)));
}

function writeInt32(host, address, value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  host.writeGuest(address, bytes);
}

function readInt32(host, address) {
  return new DataView(host.readGuest(address, 4).buffer).getInt32(0, true);
}

function readCString(host, pointer, maximum = 4096) {
  if (pointer === 0n) throw new TypeError("Null EGL string pointer");
  const bytes = [];
  for (let index = 0; index < maximum; index++) {
    const byte = host.readGuest(pointer + BigInt(index), 1)[0];
    if (byte === 0) return new TextDecoder().decode(Uint8Array.from(bytes));
    bytes.push(byte);
  }
  throw new RangeError("EGL string exceeds its maximum length");
}

function parseAttributes(host, pointer, limit = 128) {
  const attributes = new Map();
  if (pointer === 0n) return attributes;
  for (let index = 0; index < limit; index++) {
    const key = readInt32(host, pointer + BigInt(index * 8));
    if (key === EGL_NONE) return attributes;
    const value = readInt32(host, pointer + BigInt(index * 8 + 4));
    attributes.set(key, value);
  }
  throw new RangeError("EGL attribute list is not terminated");
}

const EXACT_CONFIG_ATTRIBUTES = new Set([
  0x3027, // EGL_CONFIG_CAVEAT
  0x3028, // EGL_CONFIG_ID
  0x3029, // EGL_LEVEL
  0x302d, // EGL_NATIVE_RENDERABLE
  0x302e, // EGL_NATIVE_VISUAL_ID
  0x302f, // EGL_NATIVE_VISUAL_TYPE
  0x3034, // EGL_TRANSPARENT_TYPE
  0x3039, // EGL_BIND_TO_TEXTURE_RGB
  0x303a, // EGL_BIND_TO_TEXTURE_RGBA
  0x303f  // EGL_COLOR_BUFFER_TYPE
]);
const CONFIG_ATTRIBUTES = new Map([
  [0x3020, 32], // EGL_BUFFER_SIZE
  [EGL_RED_SIZE, 8], [EGL_GREEN_SIZE, 8], [EGL_BLUE_SIZE, 8],
  [EGL_ALPHA_SIZE, 8], [EGL_DEPTH_SIZE, 24], [EGL_STENCIL_SIZE, 8],
  [0x3027, EGL_NONE], // EGL_CONFIG_CAVEAT
  [EGL_CONFIG_ID, 1], [0x3029, 0], // EGL_LEVEL
  [0x302a, 0], [0x302b, 0], [0x302c, 0], // no pbuffer support
  [0x3035, 0], [0x3036, 0], // transparent green / blue
  [0x303d, 0], // EGL_LUMINANCE_SIZE
  [0x302d, 0], [0x302e, 1], [0x302f, 0], // native renderable/visual
  [EGL_SURFACE_TYPE, EGL_WINDOW_BIT],
  [0x3031, 0], [0x3032, 0], // samples
  [0x3034, EGL_NONE], [0x3037, 0], // transparency
  [0x3039, 0], [0x303a, 0], // bind to texture
  [0x303b, 0], [0x303c, 1], // swap interval
  [0x303e, 0], [0x303f, 0x308e], // alpha mask / RGB buffer
  [EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT],
  [0x3042, EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT] // EGL_CONFORMANT
]);

/**
 * EGL 1.5-style browser bridge for the default WebGL2 window configuration.
 * This is intentionally a single-config, single-display implementation.
 */
export class AndroidEglRuntime {
  constructor(host, { windowRuntime = host?.androidNativeWindowRuntime,
    onPresent = null, onPresentationCommit = null, webglAttributes = {} } = {}) {
    if (host == null || typeof host.allocateRuntime !== "function"
        || typeof host.readGuest !== "function" || typeof host.writeGuest !== "function"
        || typeof host.registerImport !== "function") {
      throw new TypeError("An initialized EaglerRockHost is required");
    }
    this.host = host;
    this.windowRuntime = windowRuntime;
    this.onPresent = onPresent;
    this.onPresentationCommit = onPresentationCommit;
    this.webglAttributes = {
      alpha: true, antialias: false, depth: true, stencil: true,
      premultipliedAlpha: false, preserveDrawingBuffer: false,
      ...webglAttributes
    };
    this.display = host.allocateRuntime(8, 8);
    this.config = host.allocateRuntime(8, 8);
    this.initialized = false;
    this.contexts = new Map();
    this.surfaces = new Map();
    this.currentContext = 0n;
    this.currentSurface = 0n;
    this.error = EGL_SUCCESS;
    this.boundApi = EGL_OPENGL_ES_API;
    this.strings = new Map();
  }

  fail(error, value = 0n) {
    this.error = error;
    return value;
  }

  getString(value) {
    if (this.strings.has(value)) return this.strings.get(value);
    const address = this.host.allocateRuntime(value.length + 1, 1);
    this.host.writeGuest(address, new TextEncoder().encode(value + "\0"));
    this.strings.set(value, address);
    return address;
  }

  getDisplay(nativeDisplay) {
    if (nativeDisplay !== 0n) return this.fail(EGL_BAD_PARAMETER);
    return this.display;
  }

  initialize(display, majorPointer, minorPointer) {
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    this.initialized = true;
    if (majorPointer !== 0n) writeInt32(this.host, majorPointer, 1);
    if (minorPointer !== 0n) writeInt32(this.host, minorPointer, 5);
    return true;
  }

  chooseConfig(display, attributes, configPointer, configSize, countPointer) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    if (!Number.isInteger(configSize) || configSize < 0) return this.fail(EGL_BAD_PARAMETER, false);
    let requested;
    try { requested = parseAttributes(this.host, attributes); }
    catch { return this.fail(EGL_BAD_ATTRIBUTE, false); }
    for (const [key, value] of requested) {
      if (!CONFIG_ATTRIBUTES.has(key)) return this.fail(EGL_BAD_ATTRIBUTE, false);
      // EGL_DONT_CARE is valid for every config attribute, including bitmasks.
      if (value === -1) continue;
      if (key === EGL_SURFACE_TYPE || key === EGL_RENDERABLE_TYPE) {
        if ((CONFIG_ATTRIBUTES.get(key) & value) !== value) return this.fail(EGL_BAD_MATCH, false);
      } else if (EXACT_CONFIG_ATTRIBUTES.has(key)) {
        if (value !== CONFIG_ATTRIBUTES.get(key)) return this.fail(EGL_BAD_MATCH, false);
      } else if (value > CONFIG_ATTRIBUTES.get(key)) {
        return this.fail(EGL_BAD_MATCH, false);
      }
    }
    const returnedCount = configPointer === 0n ? 1 : Math.min(configSize, 1);
    if (countPointer !== 0n) writeInt32(this.host, countPointer, returnedCount);
    if (configPointer !== 0n && returnedCount > 0) {
      const bytes = new Uint8Array(8);
      new DataView(bytes.buffer).setBigUint64(0, this.config, true);
      this.host.writeGuest(configPointer, bytes);
    }
    return true;
  }

  getConfigAttrib(display, config, attribute, valuePointer) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    if (config !== this.config) return this.fail(EGL_BAD_CONFIG, false);
    if (!CONFIG_ATTRIBUTES.has(attribute)) return this.fail(EGL_BAD_ATTRIBUTE, false);
    if (valuePointer === 0n) return this.fail(EGL_BAD_PARAMETER, false);
    writeInt32(this.host, valuePointer, CONFIG_ATTRIBUTES.get(attribute));
    return true;
  }

  queryContext(display, handle, attribute, valuePointer) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    const context = this.contexts.get(handle);
    if (!context) return this.fail(EGL_BAD_CONTEXT, false);
    if (valuePointer === 0n) return this.fail(EGL_BAD_PARAMETER, false);
    const value = attribute === 0x3097 ? EGL_OPENGL_ES_API
      : attribute === EGL_CONTEXT_CLIENT_VERSION ? context.version
        : attribute === EGL_CONTEXT_FLAGS ? 0 : null;
    if (value === null) return this.fail(EGL_BAD_ATTRIBUTE, false);
    writeInt32(this.host, valuePointer, value);
    return true;
  }

  createWindowSurface(display, config, nativeWindow, attributesPointer = 0n) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY);
    if (config !== this.config) return this.fail(EGL_BAD_CONFIG);
    const window = this.windowRuntime ?? this.host.androidNativeWindowRuntime;
    if (!window || window.destroyed || nativeWindow !== window.pointer) {
      return this.fail(EGL_BAD_NATIVE_WINDOW);
    }
    let attributes;
    try { attributes = parseAttributes(this.host, attributesPointer); }
    catch { return this.fail(EGL_BAD_ATTRIBUTE); }
    for (const [key, value] of attributes) {
      if (key !== EGL_GL_COLORSPACE) return this.fail(EGL_BAD_ATTRIBUTE);
      if (value !== EGL_GL_COLORSPACE_SRGB && value !== EGL_GL_COLORSPACE_LINEAR) {
        return this.fail(EGL_BAD_MATCH);
      }
      // The browser canvas is sRGB; linear EGL surfaces cannot be represented.
      if (value === EGL_GL_COLORSPACE_LINEAR) return this.fail(EGL_BAD_MATCH);
    }
    const acquired = typeof window.acquire === "function";
    if (acquired && window.acquire() !== 0) {
      return this.fail(EGL_BAD_NATIVE_WINDOW);
    }
    let handle;
    try {
      handle = this.host.allocateRuntime(8, 8);
    } catch {
      if (acquired && typeof window.release === "function") window.release();
      return this.fail(EGL_BAD_ALLOC);
    }
    const canPreserve = this.webglAttributes.preserveDrawingBuffer
      && typeof window.canvas.transferToImageBitmap !== "function";
    this.surfaces.set(handle, { window, width: window.width, height: window.height,
      swapBehavior: canPreserve ? EGL_BUFFER_PRESERVED : EGL_BUFFER_DESTROYED });
    return handle;
  }

  createContext(display, config, shareContext, attributesPointer) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY);
    if (config !== this.config) return this.fail(EGL_BAD_CONFIG);
    if (shareContext !== 0n && !this.contexts.has(shareContext)) return this.fail(EGL_BAD_CONTEXT);
    // WebGL exposes one context per canvas and cannot reproduce EGL share groups
    // with independent context state. Do not silently claim unsupported sharing.
    if (shareContext !== 0n) return this.fail(EGL_BAD_MATCH);
    // A canvas can own only one WebGL2 context. Creating a second EGL handle
    // over that same WebGL object would falsely imply independent GL state.
    if (this.contexts.size !== 0) return this.fail(EGL_BAD_MATCH);
    let attributes;
    try { attributes = parseAttributes(this.host, attributesPointer); }
    catch { return this.fail(EGL_BAD_ATTRIBUTE); }
    for (const key of attributes.keys()) {
      if (key !== EGL_CONTEXT_CLIENT_VERSION && key !== EGL_CONTEXT_MINOR_VERSION
          && key !== EGL_CONTEXT_FLAGS) return this.fail(EGL_BAD_ATTRIBUTE);
    }
    const version = attributes.get(EGL_CONTEXT_CLIENT_VERSION) ?? 2;
    const minorVersion = attributes.get(EGL_CONTEXT_MINOR_VERSION) ?? 0;
    const flags = attributes.get(EGL_CONTEXT_FLAGS) ?? 0;
    if ((version !== 2 && version !== 3) || minorVersion !== 0 || flags !== 0) {
      return this.fail(EGL_BAD_MATCH);
    }
    const handle = this.host.allocateRuntime(8, 8);
    this.contexts.set(handle, { version, gl: null, canvas: null, destroyRequested: false });
    return handle;
  }

  releaseContext(handle) {
    if (!this.contexts.has(handle)) return;
    this.contexts.delete(handle);
  }

  releaseSurface(handle) {
    const surface = this.surfaces.get(handle);
    if (!surface) return;
    this.surfaces.delete(handle);
    if (typeof surface.window.release === "function") surface.window.release();
  }

  makeCurrent(display, drawSurface, readSurface, contextHandle) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    if (contextHandle === 0n) {
      if (drawSurface !== 0n || readSurface !== 0n) return this.fail(EGL_BAD_MATCH, false);
      const previousContext = this.currentContext;
      const previousSurface = this.currentSurface;
      this.currentContext = 0n;
      this.currentSurface = 0n;
      if (previousContext !== 0n && this.contexts.get(previousContext)?.destroyRequested) {
        this.releaseContext(previousContext);
      }
      if (previousSurface !== 0n && this.surfaces.get(previousSurface)?.destroyRequested) {
        this.releaseSurface(previousSurface);
      }
      return true;
    }
    const context = this.contexts.get(contextHandle);
    const surface = this.surfaces.get(drawSurface);
    if (!context || context.destroyRequested) return this.fail(EGL_BAD_CONTEXT, false);
    if (!surface || surface.destroyRequested || readSurface !== drawSurface) return this.fail(EGL_BAD_SURFACE, false);
    if (surface.window.destroyed) return this.fail(EGL_BAD_NATIVE_WINDOW, false);
    let gl = null;
    try {
      gl = surface.window.canvas.getContext("webgl2", this.webglAttributes);
    } catch {
      gl = null;
    }
    if (!gl) return this.fail(EGL_BAD_MATCH, false);
    if (typeof gl.isContextLost === "function" && gl.isContextLost()) return this.fail(EGL_CONTEXT_LOST, false);
    const previousContext = this.currentContext;
    const previousSurface = this.currentSurface;
    context.gl = gl;
    context.canvas = surface.window.canvas;
    this.currentContext = contextHandle;
    this.currentSurface = drawSurface;
    if (previousContext !== 0n && previousContext !== contextHandle
        && this.contexts.get(previousContext)?.destroyRequested) {
      this.releaseContext(previousContext);
    }
    if (previousSurface !== 0n && previousSurface !== drawSurface
        && this.surfaces.get(previousSurface)?.destroyRequested) {
      this.releaseSurface(previousSurface);
    }
    return true;
  }

  swapBuffers(display, surfaceHandle) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    const surface = this.surfaces.get(surfaceHandle);
    if (!surface || surface.window.destroyed) return this.fail(EGL_BAD_SURFACE, false);
    const context = this.contexts.get(this.currentContext);
    if (!context || this.currentSurface !== surfaceHandle || !context.gl) {
      return this.fail(EGL_BAD_CONTEXT, false);
    }
    if (typeof context.gl.isContextLost === "function" && context.gl.isContextLost()) {
      return this.fail(EGL_CONTEXT_LOST, false);
    }
    let frame;
    try {
      context.gl.flush();
      frame = context.canvas;
      if (typeof context.canvas.transferToImageBitmap === "function") {
        frame = context.canvas.transferToImageBitmap();
      }
    } catch {
      return this.fail(EGL_BAD_SURFACE, false);
    }
    // Presentation observers are host diagnostics/UI hooks, not part of the
    // guest EGL operation. A broken observer must not make eglSwapBuffers fail.
    try {
      if (typeof this.onPresent === "function") this.onPresent(frame, surface);
    } catch {}
    try {
      if (typeof this.onPresentationCommit === "function") this.onPresentationCommit(frame, surface);
    } catch {}
    return true;
  }

  querySurface(display, surfaceHandle, attribute, valuePointer) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    const surface = this.surfaces.get(surfaceHandle);
    if (!surface || surface.window.destroyed) return this.fail(EGL_BAD_SURFACE, false);
    if (valuePointer === 0n) return this.fail(EGL_BAD_PARAMETER, false);
    const value = attribute === EGL_WIDTH ? surface.window.width
      : attribute === EGL_HEIGHT ? surface.window.height
        : attribute === EGL_CONFIG_ID ? 1
          : attribute === EGL_RENDER_BUFFER ? EGL_BACK_BUFFER
            : attribute === EGL_SWAP_BEHAVIOR ? surface.swapBehavior : null;
    if (value === null) return this.fail(EGL_BAD_ATTRIBUTE, false);
    writeInt32(this.host, valuePointer, value);
    return true;
  }

  surfaceAttrib(display, handle, attribute, value) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    const surface = this.surfaces.get(handle);
    if (!surface || surface.destroyRequested || surface.window.destroyed) return this.fail(EGL_BAD_SURFACE, false);
    if (attribute !== EGL_SWAP_BEHAVIOR) return this.fail(EGL_BAD_ATTRIBUTE, false);
    if (value !== EGL_BUFFER_DESTROYED && value !== EGL_BUFFER_PRESERVED) return this.fail(EGL_BAD_ATTRIBUTE, false);
    if (value === EGL_BUFFER_PRESERVED && (!this.webglAttributes.preserveDrawingBuffer
        || typeof surface.window.canvas.transferToImageBitmap === "function")) {
      return this.fail(EGL_BAD_MATCH, false);
    }
    surface.swapBehavior = value;
    return true;
  }

  destroySurface(display, handle) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    const surface = this.surfaces.get(handle);
    if (!surface || surface.destroyRequested) return this.fail(EGL_BAD_SURFACE, false);
    if (this.currentSurface === handle) {
      surface.destroyRequested = true;
      return true;
    }
    this.releaseSurface(handle);
    return true;
  }

  destroyContext(display, handle) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    const context = this.contexts.get(handle);
    if (!context || context.destroyRequested) return this.fail(EGL_BAD_CONTEXT, false);
    if (this.currentContext === handle) {
      context.destroyRequested = true;
      return true;
    }
    this.releaseContext(handle);
    return true;
  }

  releaseThread() {
    const previousContext = this.currentContext;
    const previousSurface = this.currentSurface;
    this.currentContext = 0n;
    this.currentSurface = 0n;
    this.boundApi = EGL_OPENGL_ES_API;
    if (previousContext !== 0n && this.contexts.get(previousContext)?.destroyRequested) {
      this.releaseContext(previousContext);
    }
    if (previousSurface !== 0n && this.surfaces.get(previousSurface)?.destroyRequested) {
      this.releaseSurface(previousSurface);
    }
    return true;
  }

  terminate(display) {
    if (!this.initialized) return this.fail(EGL_NOT_INITIALIZED, false);
    if (display !== this.display) return this.fail(EGL_BAD_DISPLAY, false);
    this.initialized = false;
    this.contexts.clear();
    for (const surface of this.surfaces.values()) {
      if (typeof surface.window.release === "function") surface.window.release();
    }
    this.surfaces.clear();
    this.currentContext = 0n;
    this.currentSurface = 0n;
    return true;
  }
}

export function registerAndroidEglImports(host, symbolAddresses, options = {}) {
  const entries = symbolAddresses instanceof Map ? [...symbolAddresses.entries()]
    : Array.isArray(symbolAddresses) ? symbolAddresses.map(stub => [stub.name, stub.address])
      : Object.entries(symbolAddresses ?? {});
  const runtime = options.runtime ?? new AndroidEglRuntime(host, options);
  host.androidEglRuntime = runtime;
  const handlers = {
    eglGetDisplay(guest) { setReturn(guest, runtime.getDisplay(guest.getX(0))); },
    eglInitialize(guest) {
      setReturn(guest, runtime.initialize(guest.getX(0), guest.getX(1), guest.getX(2)) ? EGL_TRUE : EGL_FALSE);
    },
    eglChooseConfig(guest) {
      setReturn(guest, runtime.chooseConfig(guest.getX(0), guest.getX(1), guest.getX(2),
        Number(BigInt.asIntN(32, guest.getX(3))), guest.getX(4)) ? EGL_TRUE : EGL_FALSE);
    },
    eglGetConfigs(guest) {
      setReturn(guest, runtime.chooseConfig(guest.getX(0), 0n, guest.getX(1),
        Number(BigInt.asIntN(32, guest.getX(2))), guest.getX(3)) ? EGL_TRUE : EGL_FALSE);
    },
    eglGetConfigAttrib(guest) {
      setReturn(guest, runtime.getConfigAttrib(guest.getX(0), guest.getX(1),
        Number(BigInt.asIntN(32, guest.getX(2))), guest.getX(3)) ? EGL_TRUE : EGL_FALSE);
    },
    eglQueryContext(guest) {
      setReturn(guest, runtime.queryContext(guest.getX(0), guest.getX(1),
        Number(BigInt.asIntN(32, guest.getX(2))), guest.getX(3)) ? EGL_TRUE : EGL_FALSE);
    },
    eglCreateWindowSurface(guest) {
      setReturn(guest, runtime.createWindowSurface(guest.getX(0), guest.getX(1), guest.getX(2), guest.getX(3)));
    },
    eglCreateContext(guest) {
      setReturn(guest, runtime.createContext(guest.getX(0), guest.getX(1), guest.getX(2), guest.getX(3)));
    },
    eglMakeCurrent(guest) {
      setReturn(guest, runtime.makeCurrent(guest.getX(0), guest.getX(1), guest.getX(2), guest.getX(3))
        ? EGL_TRUE : EGL_FALSE);
    },
    eglSwapBuffers(guest) {
      setReturn(guest, runtime.swapBuffers(guest.getX(0), guest.getX(1)) ? EGL_TRUE : EGL_FALSE);
    },
    eglSurfaceAttrib(guest) {
      setReturn(guest, runtime.surfaceAttrib(guest.getX(0), guest.getX(1),
        Number(BigInt.asIntN(32, guest.getX(2))), Number(BigInt.asIntN(32, guest.getX(3))))
        ? EGL_TRUE : EGL_FALSE);
    },
    eglQuerySurface(guest) {
      setReturn(guest, runtime.querySurface(guest.getX(0), guest.getX(1),
        Number(BigInt.asIntN(32, guest.getX(2))), guest.getX(3)) ? EGL_TRUE : EGL_FALSE);
    },
    eglDestroySurface(guest) {
      setReturn(guest, runtime.destroySurface(guest.getX(0), guest.getX(1)) ? EGL_TRUE : EGL_FALSE);
    },
    eglDestroyContext(guest) {
      setReturn(guest, runtime.destroyContext(guest.getX(0), guest.getX(1)) ? EGL_TRUE : EGL_FALSE);
    },
    eglTerminate(guest) {
      setReturn(guest, runtime.terminate(guest.getX(0)) ? EGL_TRUE : EGL_FALSE);
    },
    eglGetError(guest) {
      setReturn(guest, runtime.error);
      runtime.error = EGL_SUCCESS;
    },
    eglBindAPI(guest) {
      const api = Number(BigInt.asUintN(32, guest.getX(0)));
      setReturn(guest, api === EGL_OPENGL_ES_API ? EGL_TRUE : runtime.fail(EGL_BAD_PARAMETER, EGL_FALSE));
      if (api === EGL_OPENGL_ES_API) runtime.boundApi = api;
    },
    eglQueryString(guest) {
      if (!runtime.initialized) {
        setReturn(guest, runtime.fail(EGL_NOT_INITIALIZED));
        return;
      }
      if (guest.getX(0) !== runtime.display) {
        setReturn(guest, runtime.fail(EGL_BAD_DISPLAY));
        return;
      }
      const name = Number(BigInt.asIntN(32, guest.getX(1)));
      const strings = new Map([[0x3053, "EaglerRock"], [0x308d, "OpenGL_ES"],
        [0x3054, "1.5 WebGL2"], [0x3055, ""]]);
      const value = strings.get(name);
      setReturn(guest, value === undefined ? runtime.fail(EGL_BAD_ATTRIBUTE) : runtime.getString(value));
    },
    eglGetProcAddress(guest) {
      try {
        const name = readCString(host, guest.getX(0));
        // GLES entry points the APK link plan never imported (glBindVertexArray,
        // glDrawBuffers, ...) are resolved lazily into runtime import stubs.
        const address = typeof runtime.resolveProc === "function"
          ? runtime.resolveProc(name)
          : [...host.importNames.entries()].find(([, symbol]) => symbol === name)?.[0] ?? 0n;
        setReturn(guest, address ?? 0n);
      } catch {
        setReturn(guest, 0n);
      }
    },
    eglSwapInterval(guest) {
      const display = guest.getX(0);
      const interval = Number(BigInt.asIntN(32, guest.getX(1)));
      if (!runtime.initialized) {
        setReturn(guest, runtime.fail(EGL_NOT_INITIALIZED, EGL_FALSE));
      } else if (display !== runtime.display) {
        setReturn(guest, runtime.fail(EGL_BAD_DISPLAY, EGL_FALSE));
      } else if (interval < 0 || interval > 1) {
        setReturn(guest, runtime.fail(EGL_BAD_PARAMETER, EGL_FALSE));
      } else if (!runtime.currentContext || !runtime.currentSurface) {
        setReturn(guest, runtime.fail(EGL_BAD_CONTEXT, EGL_FALSE));
      } else {
        setReturn(guest, EGL_TRUE);
      }
    },
    eglWaitGL(guest) {
      setReturn(guest, runtime.initialized ? EGL_TRUE : runtime.fail(EGL_NOT_INITIALIZED, EGL_FALSE));
    },
    eglWaitClient(guest) {
      setReturn(guest, runtime.initialized ? EGL_TRUE : runtime.fail(EGL_NOT_INITIALIZED, EGL_FALSE));
    },
    eglWaitNative(guest) {
      setReturn(guest, runtime.initialized ? EGL_TRUE : runtime.fail(EGL_NOT_INITIALIZED, EGL_FALSE));
    },
    eglReleaseThread(guest) { setReturn(guest, runtime.releaseThread() ? EGL_TRUE : EGL_FALSE); },
    eglQueryAPI(guest) { setReturn(guest, runtime.boundApi); },
    eglGetCurrentContext(guest) { setReturn(guest, runtime.currentContext); },
    eglGetCurrentSurface(guest) {
      const selector = Number(BigInt.asUintN(32, guest.getX(0)));
      if (selector !== EGL_DRAW && selector !== EGL_READ) {
        setReturn(guest, runtime.fail(EGL_BAD_PARAMETER));
      } else {
        setReturn(guest, runtime.currentSurface);
      }
    },
    eglGetCurrentDisplay(guest) { setReturn(guest, runtime.currentContext ? runtime.display : 0n); }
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
        throw new RangeError("EGL import address conflicts with another host import");
      }
    } else {
      host.registerImport(guestAddress, handler, name);
    }
    registered.push(name);
  }
  return { runtime, registered, unhandled };
}
