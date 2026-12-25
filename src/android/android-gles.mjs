const GL = Object.freeze({
  VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30,
  COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82, INFO_LOG_LENGTH: 0x8b84,
  ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893,
  STATIC_DRAW: 0x88e4, DYNAMIC_DRAW: 0x88e8, STREAM_DRAW: 0x88e0,
  FLOAT: 0x1406, UNSIGNED_BYTE: 0x1401, UNSIGNED_SHORT: 0x1403, UNSIGNED_INT: 0x1405,
  TRIANGLES: 0x0004, TRIANGLE_STRIP: 0x0005, TRIANGLE_FAN: 0x0006,
  LINES: 0x0001, LINE_STRIP: 0x0003, POINTS: 0x0000,
  COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100, STENCIL_BUFFER_BIT: 0x0400,
  NO_ERROR: 0, INVALID_ENUM: 0x0500, INVALID_VALUE: 0x0501, INVALID_OPERATION: 0x0502,
  OUT_OF_MEMORY: 0x0505, EXTENSIONS: 0x1f03,
  VENDOR: 0x1f00, RENDERER: 0x1f01, VERSION: 0x1f02,
  SHADING_LANGUAGE_VERSION: 0x8b8c,
  MAJOR_VERSION: 0x821b, MINOR_VERSION: 0x821c,   NUM_EXTENSIONS: 0x821d
});

// GLES tracing infrastructure for genuine-rendering verification.
// Enable by setting globalThis.__glesTrace = true in the browser console.
// Traces draw calls, clears, texture uploads, shader/program ops, and state changes.
const __glesTraceEnabled = () => typeof globalThis.__glesTrace !== "undefined" && globalThis.__glesTrace === true;
const __glesTraceCounts = new Map();
const __glesTraceCalls = [];
const __glesTraceMaxCalls = 200;
function __glesTrace(name, detail) {
  if (!__glesTraceEnabled()) return;
  const c = (__glesTraceCounts.get(name) ?? 0) + 1;
  __glesTraceCounts.set(name, c);
  const entry = { name, count: c, detail, time: performance.now() };
  __glesTraceCalls.push(entry);
  if (__glesTraceCalls.length > __glesTraceMaxCalls) __glesTraceCalls.shift();
  console.log("[GLES-TRACE] #" + c + " " + name + (detail ? " " + detail : ""));
}
function __glesTraceReport() {
  if (!__glesTraceEnabled()) return;
  console.log("[GLES-TRACE-REPORT] === GLES Command Counts ===");
  for (const [name, count] of [...__glesTraceCounts.entries()].sort((a, b) => b[1] - a[1])) {
    console.log("[GLES-TRACE-REPORT]   " + name + ": " + count);
  }
  console.log("[GLES-TRACE-REPORT] === Last " + Math.min(__glesTraceCalls.length, 20) + " calls ===");
  __glesTraceCalls.slice(-20).forEach(e => console.log("[GLES-TRACE-REPORT]   #" + e.count + " " + e.name + " " + (e.detail ?? "")));
}

function i32(value) { return Number(BigInt.asIntN(32, BigInt(value))); }
function safeGuestOffset(value) {
  const offset=BigInt.asIntN(64,BigInt(value));
  if(offset<0n||offset>BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("GLES buffer offset is outside the safe WebGL range");
  }
  return Number(offset);
}
function u32(value) { return Number(BigInt.asUintN(32, BigInt(value))); }
function f32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, Number(value) >>> 0, true);
  return new DataView(bytes.buffer).getFloat32(0, true);
}
function floatArg(guest, index) {
  const vector = guest.getV?.(index);
  return vector == null ? 0 : f32(BigInt.asUintN(32, BigInt(vector.low)));
}
function setReturn(host, value) { host.setX(0, BigInt.asUintN(64, BigInt(value))); }
function readCString(host, address, maximum = 1 << 20) {
  if (BigInt(address) === 0n) return "";
  const bytes = [];
  for (let i = 0; i < maximum; i++) {
    const byte = host.readGuest(BigInt(address) + BigInt(i), 1)[0];
    if (byte === 0) return new TextDecoder().decode(Uint8Array.from(bytes));
    bytes.push(byte);
  }
  throw new RangeError("GLES string is not NUL terminated");
}
function writeI32(host, address, value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  host.writeGuest(address, bytes);
}

function guestObjectName(objects, object) {
  if (object == null) return 0;
  for (const [id, candidate] of objects) if (candidate === object) return id;
  return 0;
}

const GLES_EXTENSION_NAMES = new Set([
  "EXT_blend_minmax", "EXT_color_buffer_float", "EXT_color_buffer_half_float",
  "EXT_float_blend", "EXT_sRGB", "EXT_texture_filter_anisotropic",
  "OES_texture_float_linear", "OES_texture_half_float_linear"
]);

function getGlesExtensions(gl) {
  return (gl.getSupportedExtensions?.() ?? [])
    .filter(name => GLES_EXTENSION_NAMES.has(name))
    .map(name => "GL_" + name)
    .sort();
}

function writeI32Array(host, address, values) {
  const items = Array.from(values);
  if (items.length > 4096) throw new RangeError("GLES integer result is too large");
  const bytes = new Uint8Array(items.length * 4);
  const view = new DataView(bytes.buffer);
  items.forEach((value,index)=>view.setInt32(index*4,Number(value)||0,true));
  host.writeGuest(address,bytes);
}

function writeI64Array(host, address, values) {
  const items = Array.from(values);
  if (items.length > 4096) throw new RangeError("GLES 64-bit integer result is too large");
  const bytes = new Uint8Array(items.length * 8);
  const view = new DataView(bytes.buffer);
  items.forEach((value,index) => {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new RangeError("GLES 64-bit query exceeds safe JavaScript integer precision");
    view.setBigInt64(index * 8, BigInt(number), true);
  });
  host.writeGuest(address, bytes);
}

function writeU32Array(host, address, values) {
  const items = Array.from(values);
  if (items.length > 4096) throw new RangeError("GLES unsigned integer result is too large");
  const bytes = new Uint8Array(items.length * 4);
  const view = new DataView(bytes.buffer);
  items.forEach((value,index)=>view.setUint32(index*4,Number(value)>>>0,true));
  host.writeGuest(address,bytes);
}

function writeF32(host, address, value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setFloat32(0, Number(value), true);
  host.writeGuest(address, bytes);
}
function readTypedArray(host, address, count, Type, label) {
  if (!Number.isSafeInteger(count) || count < 0 || count > (16 << 20)) {
    throw new RangeError(`invalid GLES ${label} count`);
  }
  const bytes = host.readGuest(address, count * Type.BYTES_PER_ELEMENT);
  return new Type(bytes.buffer, bytes.byteOffset, count);
}
function readFloatArray(host, address, count) {
  return readTypedArray(host, address, count, Float32Array, "float");
}
function readIntArray(host, address, count) {
  return readTypedArray(host, address, count, Int32Array, "integer");
}

function readTexturePixels(host, gl, width, height, format, type, pointer, depth = 1, is3D = false) {
  if (pointer === 0n) return null;
  const components = new Map([
    [0x1903,1],[0x8227,2],[0x1907,3],[0x1908,4],
    [0x8d94,1],[0x8228,2],[0x8d98,3],[0x8d99,4],
    [0x1902,1],[0x1901,1],[0x84f9,2]
  ]);
  const count = components.get(format);
  if (!count) throw new RangeError("unsupported GLES texture pixel format");

  const packed = new Map([
    [0x8363,{formats:[0x1907],bytes:2,ArrayType:Uint16Array}],
    [0x8033,{formats:[0x1908],bytes:2,ArrayType:Uint16Array}],
    [0x8034,{formats:[0x1908],bytes:2,ArrayType:Uint16Array}],
    [0x8368,{formats:[0x1908],bytes:4,ArrayType:Uint32Array}],
    [0x8c3b,{formats:[0x1907],bytes:4,ArrayType:Uint32Array}],
    [0x8c3e,{formats:[0x1907],bytes:4,ArrayType:Uint32Array}],
    [0x84fa,{formats:[0x84f9],bytes:4,ArrayType:Uint32Array}]
  ]);
  let bytesPerPixel;
  let ArrayType;
  const packedType = packed.get(type);
  if (packedType) {
    if (!packedType.formats.includes(format)) throw new RangeError("packed GLES pixel type does not match format");
    bytesPerPixel = packedType.bytes;
    ArrayType = packedType.ArrayType;
  } else {
    const scalarTypes = new Map([
      [0x1400,{bytes:1,ArrayType:Int8Array}],
      [0x1401,{bytes:1,ArrayType:Uint8Array}],
      [0x1402,{bytes:2,ArrayType:Int16Array}],
      [0x1403,{bytes:2,ArrayType:Uint16Array}],
      [0x1404,{bytes:4,ArrayType:Int32Array}],
      [0x1405,{bytes:4,ArrayType:Uint32Array}],
      [0x1406,{bytes:4,ArrayType:Float32Array}],
      [0x140b,{bytes:2,ArrayType:Uint16Array}]
    ]);
    const scalar = scalarTypes.get(type);
    if (!scalar) throw new RangeError("unsupported GLES texture pixel type");
    if ((format >= 0x8d94 && format <= 0x8d99) && ![0x1400,0x1402,0x1404,0x1405].includes(type)) {
      throw new RangeError("integer GLES texture formats require an integer pixel type");
    }
    bytesPerPixel = count * scalar.bytes;
    ArrayType = scalar.ArrayType;
  }

  const alignment = Number(gl.getParameter(0x0cf5)) || 4;
  if (![1,2,4,8].includes(alignment)) throw new RangeError("invalid GLES unpack alignment");
  const requestedRowLength = Number(gl.getParameter(0x0cf2)) || 0;
  const rowLength = requestedRowLength || width;
  const skipRows = Number(gl.getParameter(0x0cf3)) || 0;
  const skipPixels = Number(gl.getParameter(0x0cf4)) || 0;
  const requestedImageHeight = is3D ? Number(gl.getParameter(0x806e)) || 0 : 0;
  const imageHeight = requestedImageHeight || height;
  const skipImages = is3D ? Number(gl.getParameter(0x806d)) || 0 : 0;
  if (requestedRowLength < 0 || skipRows < 0 || skipPixels < 0 || rowLength < width
      || requestedImageHeight < 0 || skipImages < 0 || imageHeight < height) {
    throw new RangeError("invalid GLES unpack row, image, or skip state");
  }
  const rowBytes = width * bytesPerPixel;
  const sourceRowBytes = rowLength * bytesPerPixel;
  const rowStride = Math.ceil(sourceRowBytes / alignment) * alignment;
  const imageStride = rowStride * imageHeight;
  const firstByte = skipImages * imageStride + skipRows * rowStride + skipPixels * bytesPerPixel;
  const required = width === 0 || height === 0 || depth === 0 ? 0
    : firstByte + imageStride * (depth - 1) + rowStride * (height - 1) + rowBytes;
  if (!Number.isSafeInteger(required) || required > (256 << 20)) throw new RangeError("GLES texture upload is too large");
  const bytes = host.readGuest(pointer, required);
  // The guest pointer already advances past the unpack skip region. WebGL
  // applies its own UNPACK_SKIP_* state to typed-array uploads, so expose a
  // view beginning at the first actual pixel and temporarily clear those
  // skip values around the WebGL call.
  const dataOffset = required === 0 ? 0 : firstByte;
  return new ArrayType(bytes.buffer, bytes.byteOffset + dataOffset,
    (bytes.byteLength - dataOffset) / ArrayType.BYTES_PER_ELEMENT);
}

function withUnpackSkipsDisabled(gl, is3D, callback) {
  const parameters = is3D ? [0x0cf3, 0x0cf4, 0x806d] : [0x0cf3, 0x0cf4];
  const previous = parameters.map(parameter => Number(gl.getParameter(parameter)) || 0);
  if (previous.every(value => value === 0)) return callback();
  try {
    parameters.forEach(parameter => gl.pixelStorei(parameter, 0));
    return callback();
  } finally {
    parameters.forEach((parameter, index) => gl.pixelStorei(parameter, previous[index]));
  }
}

function writeTextOutput(host, text, capacity, lengthPointer, outputPointer) {
  if (!Number.isInteger(capacity) || capacity < 0) throw new RangeError("invalid GLES text output capacity");
  const bytes = new TextEncoder().encode(String(text ?? ""));
  const written = capacity > 0 ? Math.min(bytes.length, capacity - 1) : 0;
  if (lengthPointer) writeI32(host, lengthPointer, written);
  if (outputPointer && capacity > 0) {
    const output = new Uint8Array(written + 1);
    output.set(bytes.subarray(0, written));
    host.writeGuest(outputPointer, output);
  }
}

/**
 * GLES 2.0 core compatibility layer backed by the current EGL WebGL2 context.
 * Handles are guest-visible integer IDs; WebGL objects never cross the ABI.
 */
export class AndroidGlesRuntime {
  constructor(host, { eglRuntime = host?.androidEglRuntime } = {}) {
    if (!host || typeof host.readGuest !== "function" || typeof host.writeGuest !== "function"
        || typeof host.registerImport !== "function") throw new TypeError("An initialized EaglerRockHost is required");
    this.host = host;
    this.drawCalls = 0;
    this.eglRuntime = eglRuntime;
    this.contextStates = new WeakMap();
    this.activeContext = null;
    this.procStubs = new Map();
    this.unimplemented = new Map();
    this.procHandlers = null;
    this.resetState();
  }

  resetState() {
    this.nextId = 1;
    this.shaders = new Map();
    this.programs = new Map();
    this.buffers = new Map();
    this.textures = new Map();
    this.framebuffers = new Map();
    this.renderbuffers = new Map();
    this.vertexArrays = new Map();
    this.syncs = new Map();
    this.queries = new Map();
    this.activeQueries = new Map();
    this.samplers = new Map();
    this.pendingSamplers = new Set();
    this.samplerBindings = new Map();
    this.uniforms = new Map();
    this.locations = new Map();
    this.locationKeys = new Map();
    this.nextLocation = 1;
    this.error = GL.NO_ERROR;
    this.errorQueue = [];
  }

  activateContext() {
    const egl = this.eglRuntime ?? this.host.androidEglRuntime;
    const context = egl?.contexts?.get(egl.currentContext);
    if (!context) {
      if (this.activeContext !== null) this.resetState();
      this.activeContext = null;
      return null;
    }
    if (this.activeContext !== context) {
      const hadActiveContext = this.activeContext !== null;
      let state = this.contextStates.get(context);
      if (!state) {
        state = {};
        this.contextStates.set(context, state);
      }
      this.activeContext = context;
      if (state.initialized) Object.assign(this, state);
      else {
        // Keep handles/state seeded before the first GLES import activates EGL.
        // When switching away from an already active context, start the new
        // context with clean GLES state instead of inheriting the old context.
        if (hadActiveContext) this.resetState();
        Object.assign(state, {
          nextId:this.nextId, shaders:this.shaders, programs:this.programs,
          buffers:this.buffers, textures:this.textures, framebuffers:this.framebuffers,
          renderbuffers:this.renderbuffers, vertexArrays:this.vertexArrays, syncs:this.syncs,
          queries:this.queries, activeQueries:this.activeQueries, samplers:this.samplers,
          pendingSamplers:this.pendingSamplers, samplerBindings:this.samplerBindings,
          uniforms:this.uniforms, locations:this.locations, locationKeys:this.locationKeys,
          nextLocation:this.nextLocation, error:this.error, errorQueue:this.errorQueue, initialized:true
        });
      }
    }
    return context;
  }

  saveContextState() {
    const context = this.activeContext;
    if (!context) return;
    this.contextStates.set(context, {
      nextId:this.nextId, shaders:this.shaders, programs:this.programs,
      buffers:this.buffers, textures:this.textures, framebuffers:this.framebuffers,
      renderbuffers:this.renderbuffers, vertexArrays:this.vertexArrays, syncs:this.syncs,
      queries:this.queries, activeQueries:this.activeQueries, samplers:this.samplers,
      pendingSamplers:this.pendingSamplers, samplerBindings:this.samplerBindings,
      uniforms:this.uniforms, locations:this.locations, locationKeys:this.locationKeys,
      nextLocation:this.nextLocation, error:this.error, errorQueue:this.errorQueue, initialized:true
    });
  }

  get gl() {
    return this.activateContext()?.gl ?? null;
  }

  id() {
    if (this.nextId > 0x7fffffff) throw new RangeError("GLES object handle space exhausted");
    const id = this.nextId++;
    this.saveContextState();
    return id;
  }

  normalizeWebGlError(error) {
    return error === 0x9242 ? 0x0507 : Number(error) || GL.NO_ERROR;
  }
  fail(code = GL.INVALID_OPERATION) {
    if (this.error === GL.NO_ERROR) {
      const gl = this.gl;
      if (gl && typeof gl.getError === "function") {
        // Preserve WebGL errors that happened before this bridge-side error.
        for (let i = 0; i < 16; i++) {
          const pending = this.normalizeWebGlError(gl.getError());
          if (pending === GL.NO_ERROR) break;
          this.errorQueue.push(pending);
        }
      }
      this.error = code;
    }
    this.saveContextState();
  }
  getError() {
    if (this.errorQueue.length) {
      const pending = this.errorQueue.shift();
      this.saveContextState();
      return pending;
    }
    const pending = this.error;
    if (pending !== GL.NO_ERROR) {
      this.error = GL.NO_ERROR;
      this.saveContextState();
      return pending;
    }
    const gl = this.gl;
    if (!gl || typeof gl.getError !== "function") return GL.NO_ERROR;
    return this.normalizeWebGlError(gl.getError());
  }
  requireGl() { const gl = this.gl; if (!gl) this.fail(); return gl; }

  createShader(type) {
    const gl = this.requireGl(); if (!gl) return 0;
    if (type !== GL.VERTEX_SHADER && type !== GL.FRAGMENT_SHADER) { this.fail(GL.INVALID_ENUM); return 0; }
    const object = gl.createShader(type);
    if (!object) { this.fail(GL.OUT_OF_MEMORY); return 0; }
    const id = this.id(); this.shaders.set(id, object); return id;
  }
  shaderSource(id, count, strings, lengths) {
    const gl = this.requireGl(), shader = this.shaders.get(id);
    if (!gl || !shader) { this.fail(); return; }
    if (count < 0 || count > 65536 || (count && !strings)) { this.fail(GL.INVALID_VALUE); return; }
    const chunks = [];
    for (let i = 0; i < count; i++) {
      const ptr = new DataView(this.host.readGuest(BigInt(strings) + BigInt(i * 8), 8).buffer).getBigUint64(0, true);
      if (!ptr) { this.fail(GL.INVALID_VALUE); return; }
      const length = lengths ? i32(new DataView(this.host.readGuest(BigInt(lengths) + BigInt(i * 4), 4).buffer).getInt32(0, true)) : -1;
      if (length < -1 || length > (16 << 20)) { this.fail(GL.INVALID_VALUE); return; }
      if (length >= 0) chunks.push(new TextDecoder().decode(this.host.readGuest(ptr, length)));
      else chunks.push(readCString(this.host, ptr));
    }
    gl.shaderSource(shader, chunks.join(""));
  }
  compileShader(id) { const gl=this.requireGl(), s=this.shaders.get(id); if (!gl || !s) { this.fail(); return; } gl.compileShader(s); }
  createProgram() {
    const gl=this.requireGl(); if (!gl) return 0;
    const p=gl.createProgram(); if (!p) { this.fail(GL.OUT_OF_MEMORY); return 0; }
    const id=this.id(); this.programs.set(id,p); return id;
  }
  attachShader(program, shader) {
    const gl=this.requireGl(), p=this.programs.get(program), s=this.shaders.get(shader);
    if (!gl || !p || !s) { this.fail(); return; } gl.attachShader(p,s);
  }
  linkProgram(id) {
    const gl=this.requireGl(), p=this.programs.get(id);
    if (!gl || !p) { this.fail(); return; }
    gl.linkProgram(p);
    for (const [locationId,entry] of this.locations) {
      if (entry.program===id) this.locations.delete(locationId);
    }
    for (const [key,locationId] of this.locationKeys) {
      if (this.locations.has(locationId)===false) this.locationKeys.delete(key);
    }
    this.saveContextState();
  }
  useProgram(id) {
    const gl=this.requireGl(), p=id===0 ? null : this.programs.get(id);
    if (!gl || (id!==0 && !p)) { this.fail(); return; } gl.useProgram(p);
  }
  getShaderParameter(id, pname) {
    const gl=this.requireGl(), s=this.shaders.get(id);
    if (!gl || !s) { this.fail(); return 0; }
    let value;
    if (pname === 0x8b84) { const text=String(gl.getShaderInfoLog(s) ?? ""); value=text.length?text.length+1:0; }
    else if (pname === 0x8b88) { const text=String(gl.getShaderSource(s) ?? ""); value=text.length?text.length+1:0; }
    else value=gl.getShaderParameter(s,pname);
    if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return 0;}
    return typeof value==="boolean" ? (value?1:0) : Number(value)||0;
  }
  getProgramParameter(id, pname) {
    const gl=this.requireGl(), p=this.programs.get(id);
    if (!gl || !p) { this.fail(); return 0; }
    let value;
    if (pname === 0x8b84) { const text=String(gl.getProgramInfoLog(p) ?? ""); value=text.length?text.length+1:0; }
    else if (pname === 0x8b85) value = (gl.getAttachedShaders(p) ?? []).length;
    else if (pname === 0x8b87 || pname === 0x8b8a) {
      const count = pname === 0x8b87 ? Number(gl.getProgramParameter(p,0x8b86)) : Number(gl.getProgramParameter(p,0x8b89));
      const getActive = pname === 0x8b87 ? gl.getActiveUniform.bind(gl) : gl.getActiveAttrib.bind(gl);
      let maximum = 0;
      for (let index=0;index<count;index++) {
        const info=getActive(p,index);
        if(info) maximum=Math.max(maximum,String(info.name).length+1);
      }
      value=maximum;
    } else value=gl.getProgramParameter(p,pname);
    if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return 0;}
    return typeof value==="boolean" ? (value?1:0) : Number(value)||0;
  }
  getLocation(program, name, attribute=false) {
    const gl=this.requireGl(), p=this.programs.get(program);
    if (!gl || !p) { this.fail(); return -1; }
    if (attribute) {
      // GLES attribute locations are integer vertex-array indices, not opaque
      // handles. Only WebGLUniformLocation objects need host-side indirection.
      return gl.getAttribLocation(p,name);
    }
    const key=program+":"+name;
    const existing=this.locationKeys.get(key);
    if(existing!==undefined)return existing;
    const location=gl.getUniformLocation(p,name);
    if (location===null) return -1;
    const id=this.nextLocation++;
    this.locations.set(id,{program,location,attribute:false});
    this.locationKeys.set(key,id);
    this.saveContextState();
    return id;
  }
  uniform(id, method, values) {
    const gl=this.requireGl();
    if (!gl || id === -1) return;
    const entry=this.locations.get(id);
    if (!entry || entry.attribute) { this.fail(); return; }
    const fn=gl[method]; if (typeof fn!=="function") { this.fail(GL.INVALID_ENUM); return; }
    fn.call(gl,entry.location,...values);
  }
  bufferData(target, size, pointer, usage) {
    const gl=this.requireGl(); if (!gl) return;
    if (size<0 || size>(256<<20)) { this.fail(GL.INVALID_VALUE); return; }
    try { gl.bufferData(target, pointer===0n ? size : this.host.readGuest(pointer,size), usage); }
    catch { this.fail(GL.INVALID_VALUE); }
  }
  resolveProcAddress(name) {
    if (typeof name !== "string" || !/^(gl|egl)[A-Za-z0-9_]*$/.test(name)) return 0n;
    const cached = this.procStubs.get(name);
    if (cached !== undefined) return cached;
    this.procHandlers ??= this.handlers();
    const handler = this.procHandlers[name] ?? (guest => {
      // Resolved by eglGetProcAddress but not bridged yet: behave as a no-op
      // and keep a count so real frame blockers can be identified.
      this.unimplemented.set(name, (this.unimplemented.get(name) ?? 0) + 1);
      setReturn(guest, 0n);
    });
    const address = this.host.allocateRuntime(16, 16, "gles-proc-" + name);
    this.host.registerImport(address, handler, name);
    this.procStubs.set(name, address);
    return address;
  }

  resolveProc(name) {
    const declared = [...this.host.importNames.entries()]
      .find(([, symbol]) => symbol === name)?.[0];
    if (declared !== undefined) return declared;
    if (typeof name !== "string" || !/^(gl|egl)[A-Za-z0-9_]*$/.test(name)) return 0n;
    const cached = this.procStubs.get(name);
    if (cached !== undefined) return cached;
    this.procHandlers ??= this.handlers();
    if (!this.procHandlers[name]) {
      // Resolved via eglGetProcAddress but not bridged yet. Log each missing
      // proc once so real frame blockers are visible in probes.
      const missing = (globalThis.__lcGlMissing ??= new Set());
      if (!missing.has(name)) { missing.add(name); console.warn("[GLES-MISSING] eglGetProcAddress", name); }
    }
    const handler = this.procHandlers[name] ?? (guest => {
      // Resolved by eglGetProcAddress but not bridged yet: no-op, but keep a
      // count so the remaining real frame blockers are visible.
      this.unimplemented.set(name, (this.unimplemented.get(name) ?? 0) + 1);
      setReturn(guest, 0n);
    });
    const address = this.host.allocateRuntime(16, 16, "gles-proc-" + name);
    this.host.registerImport(address, handler, name);
    this.procStubs.set(name, address);
    return address;
  }

  register(addresses) {
    const entries=addresses instanceof Map?[...addresses.entries()]
      : Array.isArray(addresses)?addresses.map(x=>[x.name,x.address]):Object.entries(addresses??{});
    const h=this.handlers(), registered=[], unhandled=[];
    for (const [name,address] of entries) {
      if (address==null) continue;
      const handler=h[name];
      if (!handler) { unhandled.push(name); continue; }
      const ptr=BigInt(address), existing=this.host.imports.get(ptr);
      if (existing) {
        if (this.host.importNames?.get(ptr)!==name) throw new RangeError("GLES import address conflicts with another host import");
      } else this.host.registerImport(ptr,handler,name);
      registered.push(name);
    }
    return {runtime:this,registered,unhandled};
  }
  handlers() {
    const h={};
    const add=(name,fn)=>{
      const traced = ["glDrawArrays","glDrawElements","glClear","glClearColor","glViewport",
        "glTexImage2D","glTexSubImage2D","glCompressedTexImage2D","glCompressedTexSubImage2D",
        "glUseProgram","glCompileShader","glLinkProgram","glCreateShader","glCreateProgram",
        "glAttachShader","glDeleteShader","glDeleteProgram","glDetachShader","glValidateProgram",
        "glActiveTexture","glBindTexture","glDeleteTextures","glGenTextures","glTexParameteri",
        "glTexParameterf","glGenerateMipmap",
        "glBindBuffer","glBufferData","glBufferSubData","glDeleteBuffers","glGenBuffers",
        "glVertexAttribPointer","glEnableVertexAttribArray","glDisableVertexAttribArray",
        "glUniform1f","glUniform2f","glUniform3f","glUniform4f","glUniform1i","glUniform2i",
        "glUniform3i","glUniform4i","glUniform1fv","glUniform1iv","glUniform4fv",
        "glUniformMatrix3fv","glUniformMatrix4fv","glGetUniformLocation","glGetAttribLocation"];
      h[name]=guest=>{
        try{
          this.activateContext();
          if (__glesTraceEnabled() && traced.includes(name)) {
            const g = guest;
            let detail = "";
            try {
              switch(name) {
                case "glDrawArrays": detail = "mode=0x"+u32(arg(g,0)).toString(16)+" first="+i32(arg(g,1))+" count="+i32(arg(g,2)); break;
                case "glDrawElements": detail = "mode=0x"+u32(arg(g,0)).toString(16)+" count="+i32(arg(g,1))+" type=0x"+u32(arg(g,2)).toString(16)+" offset=0x"+safeGuestOffset(arg(g,3)).toString(16); break;
                case "glClear": detail = "mask=0x"+u32(arg(g,0)).toString(16); break;
                case "glClearColor": detail = "r="+floatArg(g,0).toFixed(3)+" g="+floatArg(g,1).toFixed(3)+" b="+floatArg(g,2).toFixed(3)+" a="+floatArg(g,3).toFixed(3); break;
                case "glViewport": detail = "x="+i32(arg(g,0))+" y="+i32(arg(g,1))+" w="+i32(arg(g,2))+" h="+i32(arg(g,3)); break;
                case "glUseProgram": detail = "program="+u32(arg(g,0)); break;
                case "glCompileShader": detail = "shader="+u32(arg(g,0)); break;
                case "glLinkProgram": detail = "program="+u32(arg(g,0)); break;
                case "glCreateShader": detail = "type=0x"+u32(arg(g,0)).toString(16); break;
                case "glCreateProgram": detail = ""; break;
                case "glTexImage2D": detail = "target=0x"+u32(arg(g,0)).toString(16)+" w="+i32(arg(g,3))+" h="+i32(arg(g,4))+" fmt=0x"+u32(arg(g,6)).toString(16)+" type=0x"+u32(arg(g,7)).toString(16); break;
                case "glTexSubImage2D": detail = "target=0x"+u32(arg(g,0)).toString(16)+" x="+i32(arg(g,2))+" y="+i32(arg(g,3))+" w="+i32(arg(g,4))+" h="+i32(arg(g,5))+" fmt=0x"+u32(arg(g,6)).toString(16)+" type=0x"+u32(arg(g,7)).toString(16); break;
                case "glCompressedTexImage2D": detail = "target=0x"+u32(arg(g,0)).toString(16)+" w="+i32(arg(g,3))+" h="+i32(arg(g,4))+" fmt=0x"+u32(arg(g,6)).toString(16)+" size="+i32(arg(g,6)); break;
                case "glActiveTexture": detail = "texture=0x"+u32(arg(g,0)).toString(16); break;
                case "glBindTexture": detail = "target=0x"+u32(arg(g,0)).toString(16)+" id="+u32(arg(g,1)); break;
                case "glGenTextures": detail = "n="+i32(arg(g,0)); break;
                case "glBindBuffer": detail = "target=0x"+u32(arg(g,0)).toString(16)+" id="+u32(arg(g,1)); break;
                case "glBufferData": detail = "target=0x"+u32(arg(g,0)).toString(16)+" size="+i32(arg(g,1)); break;
                case "glVertexAttribPointer": detail = "index="+u32(arg(g,0))+" size="+i32(arg(g,1))+" type=0x"+u32(arg(g,2)).toString(16)+" stride="+i32(arg(g,4))+" offset=0x"+safeGuestOffset(arg(g,5)).toString(16); break;
                case "glEnableVertexAttribArray": detail = "index="+u32(arg(g,0)); break;
                case "glUniform1f": detail = "loc="+i32(arg(g,0))+" v="+floatArg(g,0).toFixed(3); break;
                case "glUniform1i": detail = "loc="+i32(arg(g,0))+" v="+i32(arg(g,1)); break;
                case "glUniform4fv": detail = "loc="+i32(arg(g,0))+" count="+i32(arg(g,1)); break;
                case "glUniformMatrix4fv": detail = "loc="+i32(arg(g,0))+" count="+i32(arg(g,1)); break;
              }
            } catch { detail = "(detail-error)"; }
            __glesTrace(name, detail);
          }
          fn(guest);
        }catch{this.fail(GL.INVALID_VALUE);setReturn(guest,0n);}finally{this.saveContextState();}};
    };
    const arg=(g,n)=>g.getX(n);
    const ret=(g,v)=>setReturn(g,v);
    add("glGetError",g=>ret(g,this.getError()));
    add("glGetString",g=>{
      const gl=this.requireGl();if(!gl){ret(g,0);return;}
      const name=u32(arg(g,0));
      const value=name===GL.VENDOR?"EaglerRock"
        :name===GL.RENDERER?"EaglerRock WebGL2"
          :name===GL.VERSION?"OpenGL ES 3.0 EaglerRock/WebGL2"
            :name===GL.SHADING_LANGUAGE_VERSION?"OpenGL ES GLSL ES 3.00"
              :name===GL.EXTENSIONS?getGlesExtensions(gl).join(" ")
                :gl.getParameter(name);
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);ret(g,0);return;}
      const bytes=new TextEncoder().encode(String(value)+"\0");
      const pointer=this.host.allocateRuntime(bytes.length,1);
      this.host.writeGuest(pointer,bytes);ret(g,pointer);
    });
    add("glClearColor",g=>this.requireGl()?.clearColor(floatArg(g,0),floatArg(g,1),floatArg(g,2),floatArg(g,3)));
    add("glClear",g=>this.requireGl()?.clear(u32(arg(g,0))));
    add("glViewport",g=>this.requireGl()?.viewport(i32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3))));
    add("glScissor",g=>this.requireGl()?.scissor(i32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3))));
    add("glEnable",g=>this.requireGl()?.enable(u32(arg(g,0))));
    add("glDisable",g=>this.requireGl()?.disable(u32(arg(g,0))));
    add("glBlendFunc",g=>this.requireGl()?.blendFunc(u32(arg(g,0)),u32(arg(g,1))));
    add("glBlendFuncSeparate",g=>this.requireGl()?.blendFuncSeparate(u32(arg(g,0)),u32(arg(g,1)),u32(arg(g,2)),u32(arg(g,3))));
    add("glBlendEquation",g=>this.requireGl()?.blendEquation(u32(arg(g,0))));
    add("glBlendEquationSeparate",g=>this.requireGl()?.blendEquationSeparate(u32(arg(g,0)),u32(arg(g,1))));
    add("glBlendColor",g=>this.requireGl()?.blendColor(floatArg(g,0),floatArg(g,1),floatArg(g,2),floatArg(g,3)));
    add("glClearStencil",g=>this.requireGl()?.clearStencil(i32(arg(g,0))));
    add("glStencilFuncSeparate",g=>this.requireGl()?.stencilFuncSeparate(u32(arg(g,0)),u32(arg(g,1)),i32(arg(g,2)),u32(arg(g,3))));
    add("glStencilOpSeparate",g=>this.requireGl()?.stencilOpSeparate(u32(arg(g,0)),u32(arg(g,1)),u32(arg(g,2)),u32(arg(g,3))));
    add("glDepthFunc",g=>this.requireGl()?.depthFunc(u32(arg(g,0))));
    add("glDepthMask",g=>this.requireGl()?.depthMask(!!arg(g,0)));
    add("glColorMask",g=>this.requireGl()?.colorMask(!!arg(g,0),!!arg(g,1),!!arg(g,2),!!arg(g,3)));
    add("glCullFace",g=>this.requireGl()?.cullFace(u32(arg(g,0))));
    add("glFrontFace",g=>this.requireGl()?.frontFace(u32(arg(g,0))));
    add("glPixelStorei",g=>this.requireGl()?.pixelStorei(u32(arg(g,0)),i32(arg(g,1))));
    add("glFlush",g=>this.requireGl()?.flush());
    add("glFinish",g=>this.requireGl()?.finish());
    add("glCreateShader",g=>ret(g,this.createShader(u32(arg(g,0)))));
    add("glShaderSource",g=>this.shaderSource(u32(arg(g,0)),i32(arg(g,1)),arg(g,2),arg(g,3)));
    add("glCompileShader",g=>this.compileShader(u32(arg(g,0))));
    add("glCreateProgram",g=>ret(g,this.createProgram()));
    add("glAttachShader",g=>this.attachShader(u32(arg(g,0)),u32(arg(g,1))));
    add("glLinkProgram",g=>this.linkProgram(u32(arg(g,0))));
    add("glUseProgram",g=>this.useProgram(u32(arg(g,0))));

    add("glGetShaderInfoLog",g=>{const gl=this.requireGl(),shader=this.shaders.get(u32(arg(g,0)));if(!gl||!shader){this.fail();return;}writeTextOutput(this.host,gl.getShaderInfoLog(shader),i32(arg(g,1)),arg(g,2),arg(g,3));});
    add("glGetProgramInfoLog",g=>{const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));if(!gl||!program){this.fail();return;}writeTextOutput(this.host,gl.getProgramInfoLog(program),i32(arg(g,1)),arg(g,2),arg(g,3));});
    add("glGetShaderSource",g=>{const gl=this.requireGl(),shader=this.shaders.get(u32(arg(g,0)));if(!gl||!shader){this.fail();return;}writeTextOutput(this.host,gl.getShaderSource(shader),i32(arg(g,1)),arg(g,2),arg(g,3));});
    add("glDeleteShader",g=>{
      const gl=this.requireGl();if(!gl)return;
      const id=u32(arg(g,0)),shader=this.shaders.get(id);
      if(shader){gl.deleteShader(shader);this.shaders.delete(id);}
    });
    add("glDeleteProgram",g=>{
      const gl=this.requireGl();if(!gl)return;
      const id=u32(arg(g,0)),program=this.programs.get(id);
      if(program){
        gl.deleteProgram(program);this.programs.delete(id);
        for(const [locationId,entry] of this.locations)if(entry.program===id)this.locations.delete(locationId);
        for(const [key,locationId] of this.locationKeys)if(!this.locations.has(locationId))this.locationKeys.delete(key);
        this.saveContextState();
      }
    });
    add("glDetachShader",g=>{const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0))),shader=this.shaders.get(u32(arg(g,1)));if(!gl||!program||!shader){this.fail();return;}gl.detachShader(program,shader);});
    add("glValidateProgram",g=>{const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));if(!gl||!program){this.fail();return;}gl.validateProgram(program);});
    add("glIsShader",g=>{const gl=this.requireGl();ret(g,gl&&this.shaders.has(u32(arg(g,0)))?1:0);});
    add("glIsProgram",g=>{const gl=this.requireGl();ret(g,gl&&this.programs.has(u32(arg(g,0)))?1:0);});
    add("glGetShaderiv",g=>writeI32(this.host,arg(g,2),this.getShaderParameter(u32(arg(g,0)),u32(arg(g,1)))));
    add("glGetProgramiv",g=>writeI32(this.host,arg(g,2),this.getProgramParameter(u32(arg(g,0)),u32(arg(g,1)))));
    add("glGetAttribLocation",g=>ret(g,this.getLocation(u32(arg(g,0)),readCString(this.host,arg(g,1)),true)));
    add("glGetUniformLocation",g=>ret(g,this.getLocation(u32(arg(g,0)),readCString(this.host,arg(g,1)))));
    add("glGetActiveUniform",g=>{
      const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));
      if(!gl||!program){this.fail();return;}
      const info=gl.getActiveUniform(program,u32(arg(g,1)));
      if(!info){this.fail(GL.INVALID_VALUE);return;}
      writeTextOutput(this.host,info.name,i32(arg(g,2)),arg(g,3),arg(g,6));
      if(arg(g,4))writeI32(this.host,arg(g,4),info.size);
      if(arg(g,5))writeI32(this.host,arg(g,5),info.type);
    });
    add("glGetActiveAttrib",g=>{
      const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));
      if(!gl||!program){this.fail();return;}
      const info=gl.getActiveAttrib(program,u32(arg(g,1)));
      if(!info){this.fail(GL.INVALID_VALUE);return;}
      writeTextOutput(this.host,info.name,i32(arg(g,2)),arg(g,3),arg(g,6));
      if(arg(g,4))writeI32(this.host,arg(g,4),info.size);
      if(arg(g,5))writeI32(this.host,arg(g,5),info.type);
    });
    add("glGetShaderPrecisionFormat",g=>{
      const gl=this.requireGl();if(!gl)return;
      const info=gl.getShaderPrecisionFormat(u32(arg(g,0)),u32(arg(g,1)));
      if(!info){this.fail(GL.INVALID_ENUM);return;}
      if(arg(g,2)){writeI32(this.host,arg(g,2),info.rangeMin);writeI32(this.host,BigInt(arg(g,2))+4n,info.rangeMax);}
      if(arg(g,3))writeI32(this.host,arg(g,3),info.precision);
    });
    add("glUniform1f",g=>this.uniform(i32(arg(g,0)),"uniform1f",[floatArg(g,0)]));
    add("glUniform2f",g=>this.uniform(i32(arg(g,0)),"uniform2f",[floatArg(g,0),floatArg(g,1)]));
    add("glUniform3f",g=>this.uniform(i32(arg(g,0)),"uniform3f",[floatArg(g,0),floatArg(g,1),floatArg(g,2)]));
    add("glUniform4f",g=>this.uniform(i32(arg(g,0)),"uniform4f",[floatArg(g,0),floatArg(g,1),floatArg(g,2),floatArg(g,3)]));
    add("glUniform1i",g=>this.uniform(i32(arg(g,0)),"uniform1i",[i32(arg(g,1))]));
    add("glUniform2i",g=>this.uniform(i32(arg(g,0)),"uniform2i",[i32(arg(g,1)),i32(arg(g,2))]));
    add("glUniform3i",g=>this.uniform(i32(arg(g,0)),"uniform3i",[i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3))]));
    add("glUniform4i",g=>this.uniform(i32(arg(g,0)),"uniform4i",[i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4))]));
    add("glUniform1fv",g=>this.uniform(i32(arg(g,0)),"uniform1fv",[readFloatArray(this.host,arg(g,2),i32(arg(g,1)))]));
    add("glUniform1iv",g=>this.uniform(i32(arg(g,0)),"uniform1iv",[readIntArray(this.host,arg(g,2),i32(arg(g,1)))]));
    add("glUniform4fv",g=>this.uniform(i32(arg(g,0)),"uniform4fv",[readFloatArray(this.host,arg(g,2),i32(arg(g,1))*4)]));
    add("glUniformMatrix3fv",g=>{
      const count=i32(arg(g,1));
      if(arg(g,2)!==0n){this.fail(GL.INVALID_VALUE);return;}
      this.uniform(i32(arg(g,0)),"uniformMatrix3fv",[false,readFloatArray(this.host,arg(g,3),count*9)]);
    });
    add("glUniformMatrix4fv",g=>{
      const count=i32(arg(g,1));
      if(arg(g,2)!==0n){this.fail(GL.INVALID_VALUE);return;}
      this.uniform(i32(arg(g,0)),"uniformMatrix4fv",[false,readFloatArray(this.host,arg(g,3),count*16)]);
    });
    add("glGenBuffers",g=>{
      const n=i32(arg(g,0));
      if(n<0||n>65536)throw new RangeError("invalid buffer count");
      const gl=this.requireGl();if(!gl)return;
      for(let i=0;i<n;i++){
        const object=gl.createBuffer();
        if(!object){this.fail(GL.OUT_OF_MEMORY);return;}
        const id=this.id();this.buffers.set(id,object);
        writeI32(this.host,arg(g,1)+BigInt(i*4),id);
      }
    });
    add("glBindBuffer",g=>{const gl=this.requireGl(),id=u32(arg(g,1));if(!gl)return;if(id!==0&&!this.buffers.has(id)){this.fail();return;}gl.bindBuffer(u32(arg(g,0)),id===0?null:this.buffers.get(id));});
    add("glBindBufferBase",g=>{
      const gl=this.requireGl(),target=u32(arg(g,0)),index=u32(arg(g,1)),id=u32(arg(g,2));
      if(!gl)return;
      if(id!==0&&!this.buffers.has(id)){this.fail();return;}
      gl.bindBufferBase(target,index,id===0?null:this.buffers.get(id));
    });
    add("glBindBufferRange",g=>{
      const gl=this.requireGl(),target=u32(arg(g,0)),index=u32(arg(g,1)),id=u32(arg(g,2));
      if(!gl)return;
      if(id!==0&&!this.buffers.has(id)){this.fail();return;}
      let offset,size;
      try { offset=safeGuestOffset(arg(g,3));size=safeGuestOffset(arg(g,4)); }
      catch { this.fail(GL.INVALID_VALUE);return; }
      gl.bindBufferRange(target,index,id===0?null:this.buffers.get(id),offset,size);
    });
    add("glBufferData",g=>this.bufferData(u32(arg(g,0)),i32(arg(g,1)),arg(g,2),u32(arg(g,3))));
    add("glBufferSubData",g=>{const gl=this.requireGl();if(gl)gl.bufferSubData(u32(arg(g,0)),safeGuestOffset(arg(g,1)),this.host.readGuest(arg(g,3),i32(arg(g,2))));});
    add("glDeleteBuffers",g=>{
      const n=i32(arg(g,0));
      if(n<0||n>65536)throw new RangeError("invalid buffer count");
      const gl=this.requireGl();if(!gl)return;
      for(let i=0;i<n;i++){
        const id=u32(new DataView(this.host.readGuest(arg(g,1)+BigInt(i*4),4).buffer).getUint32(0,true));
        const buffer=this.buffers.get(id);
        if(buffer){gl.deleteBuffer(buffer);this.buffers.delete(id);}
      }
    });
    add("glEnableVertexAttribArray",g=>this.requireGl()?.enableVertexAttribArray(u32(arg(g,0))));
    add("glDisableVertexAttribArray",g=>this.requireGl()?.disableVertexAttribArray(u32(arg(g,0))));
    add("glVertexAttribPointer",g=>this.requireGl()?.vertexAttribPointer(u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),!!arg(g,3),i32(arg(g,4)),safeGuestOffset(arg(g,5))));
    const draw = (method, ...args) => {
      const gl = this.requireGl();
      if (!gl) return;
      gl[method](...args);
      const count = method.startsWith("drawArrays") ? args[2] : args[1];
      if (count > 0 && (!method.endsWith("Instanced") || args.at(-1) > 0)) this.drawCalls++;
    };
    add("glDrawArrays",g=>draw("drawArrays",u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2))));
    add("glDrawElements",g=>draw("drawElements",u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),safeGuestOffset(arg(g,3))));
    add("glGenTextures",g=>{const n=i32(arg(g,0));if(n<0||n>65536)throw new RangeError("invalid texture count");const gl=this.requireGl();if(!gl)return;for(let i=0;i<n;i++){const object=gl.createTexture();if(!object){this.fail(GL.OUT_OF_MEMORY);return;}const id=this.id();this.textures.set(id,object);writeI32(this.host,arg(g,1)+BigInt(i*4),id);}});
    add("glBindTexture",g=>{const gl=this.requireGl(),id=u32(arg(g,1));if(!gl)return;if(id!==0&&!this.textures.has(id)){this.fail();return;}gl.bindTexture(u32(arg(g,0)),id===0?null:this.textures.get(id));});
    add("glDeleteTextures",g=>{const n=i32(arg(g,0));if(n<0||n>65536)throw new RangeError("invalid texture count");const gl=this.requireGl();if(!gl)return;for(let i=0;i<n;i++){const id=u32(new DataView(this.host.readGuest(arg(g,1)+BigInt(i*4),4).buffer).getUint32(0,true));const object=this.textures.get(id);if(object){gl.deleteTexture(object);this.textures.delete(id);}}});
    add("glTexParameteri",g=>this.requireGl()?.texParameteri(u32(arg(g,0)),u32(arg(g,1)),i32(arg(g,2))));
    add("glTexParameterf",g=>this.requireGl()?.texParameterf(u32(arg(g,0)),u32(arg(g,1)),floatArg(g,0)));
    add("glGetTexParameteriv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const value=gl.getTexParameter(u32(arg(g,0)),u32(arg(g,1)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      writeI32(this.host,arg(g,2),Number(value)||0);
    });
    add("glGetTexParameterfv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const value=gl.getTexParameter(u32(arg(g,0)),u32(arg(g,1)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      if(ArrayBuffer.isView(value)||Array.isArray(value)){
        const values=Array.from(value),bytes=new Uint8Array(values.length*4),view=new DataView(bytes.buffer);
        values.forEach((item,index)=>view.setFloat32(index*4,Number(item),true));
        this.host.writeGuest(arg(g,2),bytes);
      }else writeF32(this.host,arg(g,2),Number(value)||0);
    });
    add("glTexParameteriv",g=>{
      const values=readIntArray(this.host,arg(g,2),1);
      this.requireGl()?.texParameteri(u32(arg(g,0)),u32(arg(g,1)),values[0]);
    });
    add("glTexParameterfv",g=>{
      const values=readFloatArray(this.host,arg(g,2),1);
      this.requireGl()?.texParameterf(u32(arg(g,0)),u32(arg(g,1)),values[0]);
    });
    add("glGenerateMipmap",g=>this.requireGl()?.generateMipmap(u32(arg(g,0))));
    add("glCompressedTexImage2D",g=>{
      const gl=this.requireGl();if(!gl)return;
      const size=i32(arg(g,6)),pointer=arg(g,7);
      if(size<0||size>(256<<20)||(!pointer&&size)){this.fail(GL.INVALID_VALUE);return;}
      const bytes=pointer?this.host.readGuest(pointer,size):new Uint8Array(0);
      gl.compressedTexImage2D(u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4)),i32(arg(g,5)),bytes,0,bytes.byteLength);
    });
    add("glCompressedTexSubImage2D",g=>{
      const gl=this.requireGl();if(!gl)return;
      const size=i32(arg(g,7)),pointer=arg(g,8);
      if(size<0||size>(256<<20)||(!pointer&&size)){this.fail(GL.INVALID_VALUE);return;}
      const bytes=pointer?this.host.readGuest(pointer,size):new Uint8Array(0);
      gl.compressedTexSubImage2D(u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4)),i32(arg(g,5)),u32(arg(g,6)),bytes,0,bytes.byteLength);
    });
    add("glTexImage2D",g=>{const gl=this.requireGl();if(!gl)return;const width=i32(arg(g,3)),height=i32(arg(g,4)),format=u32(arg(g,6)),type=u32(arg(g,7)),pointer=arg(g,8);if(width<0||height<0||width*height>(64<<20)){this.fail(GL.INVALID_VALUE);return;}const unpackBuffer=gl.getParameter(0x88ef);if(unpackBuffer){let offset;try{offset=safeGuestOffset(pointer);}catch{this.fail(GL.INVALID_VALUE);return;}gl.texImage2D(u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),width,height,i32(arg(g,5)),format,type,offset);}else{const pixels=readTexturePixels(this.host,gl,width,height,format,type,pointer);withUnpackSkipsDisabled(gl,false,()=>gl.texImage2D(u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),width,height,i32(arg(g,5)),format,type,pixels));}});
    add("glTexSubImage2D",g=>{const gl=this.requireGl();if(!gl)return;const width=i32(arg(g,4)),height=i32(arg(g,5)),format=u32(arg(g,6)),type=u32(arg(g,7)),pointer=arg(g,8);if(width<0||height<0||width*height>(64<<20)){this.fail(GL.INVALID_VALUE);return;}const unpackBuffer=gl.getParameter(0x88ef);if(unpackBuffer){let offset;try{offset=safeGuestOffset(pointer);}catch{this.fail(GL.INVALID_VALUE);return;}gl.texSubImage2D(u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),width,height,format,type,offset);}else{const pixels=readTexturePixels(this.host,gl,width,height,format,type,pointer);withUnpackSkipsDisabled(gl,false,()=>gl.texSubImage2D(u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),width,height,format,type,pixels));}});

    add("glReadPixels",g=>{
      const gl=this.requireGl();if(!gl)return;
      const x=i32(arg(g,0)),y=i32(arg(g,1)),width=i32(arg(g,2)),height=i32(arg(g,3));
      const format=u32(arg(g,4)),type=u32(arg(g,5)),destination=arg(g,6);
      if(width<0||height<0||width*height>(64<<20)){this.fail(GL.INVALID_VALUE);return;}
      const getParameter=typeof gl.getParameter==="function"
        ?parameter=>gl.getParameter(parameter):()=>null;
      const packBuffer=getParameter(0x88ed);
      if(!destination&&!packBuffer){this.fail(GL.INVALID_VALUE);return;}
      if(type!==GL.UNSIGNED_BYTE||![0x1907,0x1908].includes(format)){this.fail(GL.INVALID_ENUM);return;}
      const components=format===0x1907?3:4;
      const alignment=Number(getParameter(0x0d05))||4;
      const rowLength=Number(getParameter(0x0d02))||0;
      const skipRows=Number(getParameter(0x0d03))||0;
      const skipPixels=Number(getParameter(0x0d04))||0;
      const effectiveRowLength=rowLength||width;
      if(![1,2,4,8].includes(alignment)||rowLength<0||skipRows<0||skipPixels<0||effectiveRowLength<width){
        this.fail(GL.INVALID_VALUE);return;
      }
      const rowBytes=width*components;
      const rowStride=Math.ceil(effectiveRowLength*components/alignment)*alignment;
      const firstByte=skipRows*rowStride+skipPixels*components;
      const required=width===0||height===0?0:firstByte+rowStride*(height-1)+rowBytes;
      if(!Number.isSafeInteger(required)||required>(256<<20)){this.fail(GL.INVALID_VALUE);return;}
      if(packBuffer){
        let offset;try{offset=safeGuestOffset(destination);}catch{this.fail(GL.INVALID_VALUE);return;}
        gl.readPixels(x,y,width,height,format,type,offset);
      }else{
        const pixels=new Uint8Array(required);
        gl.readPixels(x,y,width,height,format,type,pixels);
        this.host.writeGuest(destination,pixels);
      }
    });
    add("glActiveTexture",g=>this.requireGl()?.activeTexture(u32(arg(g,0))));
    add("glClearDepthf",g=>this.requireGl()?.clearDepth(floatArg(g,0)));
    add("glLineWidth",g=>this.requireGl()?.lineWidth(floatArg(g,0)));
    add("glPolygonOffset",g=>this.requireGl()?.polygonOffset(floatArg(g,0),floatArg(g,1)));
    add("glSampleCoverage",g=>this.requireGl()?.sampleCoverage(floatArg(g,0),!!arg(g,0)));
    add("glHint",g=>this.requireGl()?.hint(u32(arg(g,0)),u32(arg(g,1))));

    // GLES framebuffer/renderbuffer objects. WebGL2 exposes the GLES 2.0
    // framebuffer API directly, while guest handles remain independent IDs.
    add("glGenFramebuffers",g=>{const n=i32(arg(g,0));if(n<0||n>65536)throw new RangeError("invalid framebuffer count");const gl=this.requireGl();if(!gl)return;for(let i=0;i<n;i++){const object=gl.createFramebuffer();if(!object){this.fail(GL.OUT_OF_MEMORY);return;}const id=this.id();this.framebuffers.set(id,object);writeI32(this.host,arg(g,1)+BigInt(i*4),id);}});
    add("glBindFramebuffer",g=>{const gl=this.requireGl(),id=u32(arg(g,1));if(!gl)return;if(id!==0&&!this.framebuffers.has(id)){this.fail();return;}gl.bindFramebuffer(u32(arg(g,0)),id===0?null:this.framebuffers.get(id));});
    add("glCheckFramebufferStatus",g=>{const gl=this.requireGl();ret(g,gl?gl.checkFramebufferStatus(u32(arg(g,0))):0);});
    add("glFramebufferTextureLayer",g=>{
      const gl=this.requireGl(),texture=u32(arg(g,2));if(!gl)return;
      if(texture!==0&&!this.textures.has(texture)){this.fail();return;}
      gl.framebufferTextureLayer(u32(arg(g,0)),u32(arg(g,1)),
        texture===0?null:this.textures.get(texture),i32(arg(g,3)),i32(arg(g,4)));
    });
    add("glFramebufferTexture2D",g=>{const gl=this.requireGl(),texture=u32(arg(g,3));if(!gl)return;if(texture!==0&&!this.textures.has(texture)){this.fail();return;}gl.framebufferTexture2D(u32(arg(g,0)),u32(arg(g,1)),u32(arg(g,2)),texture===0?null:this.textures.get(texture),i32(arg(g,4)));});
    add("glDeleteFramebuffers",g=>{const n=i32(arg(g,0));if(n<0||n>65536)throw new RangeError("invalid framebuffer count");const gl=this.requireGl();if(!gl)return;for(let i=0;i<n;i++){const id=u32(new DataView(this.host.readGuest(arg(g,1)+BigInt(i*4),4).buffer).getUint32(0,true));const object=this.framebuffers.get(id);if(object){gl.deleteFramebuffer(object);this.framebuffers.delete(id);}}});
    add("glGenRenderbuffers",g=>{const n=i32(arg(g,0));if(n<0||n>65536)throw new RangeError("invalid renderbuffer count");const gl=this.requireGl();if(!gl)return;for(let i=0;i<n;i++){const object=gl.createRenderbuffer();if(!object){this.fail(GL.OUT_OF_MEMORY);return;}const id=this.id();this.renderbuffers.set(id,object);writeI32(this.host,arg(g,1)+BigInt(i*4),id);}});
    add("glBindRenderbuffer",g=>{const gl=this.requireGl(),id=u32(arg(g,1));if(!gl)return;if(id!==0&&!this.renderbuffers.has(id)){this.fail();return;}gl.bindRenderbuffer(u32(arg(g,0)),id===0?null:this.renderbuffers.get(id));});
    add("glRenderbufferStorage",g=>this.requireGl()?.renderbufferStorage(u32(arg(g,0)),u32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3))));
    add("glFramebufferRenderbuffer",g=>{const gl=this.requireGl(),id=u32(arg(g,4));if(!gl)return;if(id!==0&&!this.renderbuffers.has(id)){this.fail();return;}gl.framebufferRenderbuffer(u32(arg(g,0)),u32(arg(g,1)),u32(arg(g,2)),id===0?null:this.renderbuffers.get(id));});
    add("glDeleteRenderbuffers",g=>{const n=i32(arg(g,0));if(n<0||n>65536)throw new RangeError("invalid renderbuffer count");const gl=this.requireGl();if(!gl)return;for(let i=0;i<n;i++){const id=u32(new DataView(this.host.readGuest(arg(g,1)+BigInt(i*4),4).buffer).getUint32(0,true));const object=this.renderbuffers.get(id);if(object){gl.deleteRenderbuffer(object);this.renderbuffers.delete(id);}}});
    add("glGetRenderbufferParameteriv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const target=u32(arg(g,0)),pname=u32(arg(g,1));
      if(target!==0x8d41){this.fail(GL.INVALID_ENUM);return;}
      const value=gl.getRenderbufferParameter(target,pname);
      if(value===null||value===undefined){
        const known=new Set([0x8d42,0x8d43,0x8d44,0x8d50,0x8d51,0x8d52,0x8d53,0x8d54,0x8d55,0x8cab]);
        this.fail(known.has(pname)?GL.INVALID_OPERATION:GL.INVALID_ENUM);return;
      }
      writeI32(this.host,arg(g,2),Number(value)||0);
    });
    add("glGetFramebufferAttachmentParameteriv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const target=u32(arg(g,0)),attachment=u32(arg(g,1)),pname=u32(arg(g,2));
      const value=gl.getFramebufferAttachmentParameter(target,attachment,pname);
      let result=Number(value)||0;
      if(pname===0x8cd1&&value){
        const texture=[...this.textures].find(([,object])=>object===value)?.[0];
        const renderbuffer=[...this.renderbuffers].find(([,object])=>object===value)?.[0];
        result=texture??renderbuffer??0;
      }
      writeI32(this.host,arg(g,3),result);
    });
    add("glIsFramebuffer",g=>{const gl=this.requireGl(),id=u32(arg(g,0));ret(g,gl&&id!==0&&this.framebuffers.has(id)&&gl.isFramebuffer(this.framebuffers.get(id))?1:0);});
    add("glIsRenderbuffer",g=>{const gl=this.requireGl(),id=u32(arg(g,0));ret(g,gl&&id!==0&&this.renderbuffers.has(id)&&gl.isRenderbuffer(this.renderbuffers.get(id))?1:0);});
    add("glIsTexture",g=>{const gl=this.requireGl(),id=u32(arg(g,0));ret(g,gl&&id!==0&&this.textures.has(id)&&gl.isTexture(this.textures.get(id))?1:0);});
    add("glIsBuffer",g=>{const gl=this.requireGl(),id=u32(arg(g,0));ret(g,gl&&id!==0&&this.buffers.has(id)&&gl.isBuffer(this.buffers.get(id))?1:0);});
    add("glGetIntegerv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const name=u32(arg(g,0));
      const value=name===GL.MAJOR_VERSION?3:name===GL.MINOR_VERSION?0
        :name===GL.NUM_EXTENSIONS?getGlesExtensions(gl).length
          :gl.getParameter(name);
      const objectMap=new Map([
        [0x8ca6,this.framebuffers],[0x8caa,this.framebuffers],
        [0x8ca7,this.renderbuffers],[0x8894,this.buffers],
        [0x8895,this.buffers],[0x88ed,this.buffers],[0x88ef,this.buffers],
        [0x8f36,this.buffers],[0x8f37,this.buffers],[0x8c8f,this.buffers],
        [0x8a28,this.buffers],[0x8f43,this.buffers],
        [0x8069,this.textures],[0x8514,this.textures],
        [0x806a,this.textures],[0x8c1d,this.textures],
        [0x8b8d,this.programs],[0x85b5,this.vertexArrays]
      ]).get(name);
      if((value===null||value===undefined)&&objectMap===undefined){this.fail(GL.INVALID_ENUM);return;}
      const result=objectMap?guestObjectName(objectMap,value):value;
      if(ArrayBuffer.isView(result)||Array.isArray(result))writeI32Array(this.host,arg(g,1),result);
      else writeI32(this.host,arg(g,1),Number(result)||0);
    });
    add("glGetInteger64v",g=>{
      const gl=this.requireGl();if(!gl)return;
      const value=gl.getParameter(u32(arg(g,0)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      if(ArrayBuffer.isView(value)||Array.isArray(value))writeI64Array(this.host,arg(g,1),value);
      else writeI64Array(this.host,arg(g,1),[value]);
    });
    add("glGetIntegeri_v",g=>{
      const gl=this.requireGl();if(!gl)return;
      const pname=u32(arg(g,0)),index=u32(arg(g,1));
      if(pname===0x8919){
        writeI32(this.host,arg(g,2),this.samplerBindings.get(index)??0);
        return;
      }
      if(typeof gl.getIndexedParameter!=="function"){this.fail(GL.INVALID_OPERATION);return;}
      const bufferBindingNames=new Set([0x8a28,0x8c8f]);
      const result=bufferBindingNames.has(pname)
        ?guestObjectName(this.buffers,gl.getIndexedParameter(pname,index))
        :gl.getIndexedParameter(pname,index);
      writeI32(this.host,arg(g,2),Number(result)||0);
    });
    add("glGetFloatv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const value=gl.getParameter(u32(arg(g,0)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      if(ArrayBuffer.isView(value)||Array.isArray(value)){
        const values=Array.from(value);
        const bytes=new Uint8Array(values.length*4),view=new DataView(bytes.buffer);
        values.forEach((v,i)=>view.setFloat32(i*4,Number(v),true));
        this.host.writeGuest(arg(g,1),bytes);
      } else writeF32(this.host,arg(g,1),Number(value)||0);
    });

    // GLES 3.0 calls commonly used by modern Bedrock renderer paths.
    // WebGL2 implements these operations directly; guest object names remain
    // isolated from browser WebGL handles just like buffers and textures.
    add("glGenVertexArrays",g=>{
      const n=i32(arg(g,0));
      if(n<0||n>65536)throw new RangeError("invalid vertex-array count");
      const gl=this.requireGl();if(!gl)return;
      for(let i=0;i<n;i++){
        const object=gl.createVertexArray();
        if(!object){this.fail(GL.OUT_OF_MEMORY);return;}
        const id=this.id();this.vertexArrays.set(id,object);
        writeI32(this.host,arg(g,1)+BigInt(i*4),id);
      }
    });
    add("glBindVertexArray",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      if(id!==0&&!this.vertexArrays.has(id)){this.fail();return;}
      gl.bindVertexArray(id===0?null:this.vertexArrays.get(id));
    });
    add("glDeleteVertexArrays",g=>{
      const n=i32(arg(g,0));
      if(n<0||n>65536)throw new RangeError("invalid vertex-array count");
      const gl=this.requireGl();if(!gl)return;
      for(let i=0;i<n;i++){
        const id=u32(new DataView(this.host.readGuest(arg(g,1)+BigInt(i*4),4).buffer).getUint32(0,true));
        const object=this.vertexArrays.get(id);
        if(object){gl.deleteVertexArray(object);this.vertexArrays.delete(id);}
      }
    });
    add("glIsVertexArray",g=>{const gl=this.requireGl(),id=u32(arg(g,0));ret(g,gl&&id!==0&&this.vertexArrays.has(id)&&gl.isVertexArray(this.vertexArrays.get(id))?1:0);});
    add("glVertexAttribDivisor",g=>this.requireGl()?.vertexAttribDivisor(u32(arg(g,0)),u32(arg(g,1))));
    add("glDrawArraysInstanced",g=>draw("drawArraysInstanced",
      u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3))));
    add("glDrawElementsInstanced",g=>draw("drawElementsInstanced",
      u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),safeGuestOffset(arg(g,3)),i32(arg(g,4))));
    add("glDrawRangeElements",g=>{
      const start=u32(arg(g,1)),end=u32(arg(g,2));
      if(end<start){this.fail(GL.INVALID_VALUE);return;}
      draw("drawElements",
        u32(arg(g,0)),i32(arg(g,3)),u32(arg(g,4)),safeGuestOffset(arg(g,5)));
    });
    add("glUniform2fv",g=>this.uniform(i32(arg(g,0)),"uniform2fv",
      [readFloatArray(this.host,arg(g,2),i32(arg(g,1))*2)]));
    add("glUniform3fv",g=>this.uniform(i32(arg(g,0)),"uniform3fv",
      [readFloatArray(this.host,arg(g,2),i32(arg(g,1))*3)]));
    add("glUniform2iv",g=>this.uniform(i32(arg(g,0)),"uniform2iv",
      [readIntArray(this.host,arg(g,2),i32(arg(g,1))*2)]));
    add("glUniform3iv",g=>this.uniform(i32(arg(g,0)),"uniform3iv",
      [readIntArray(this.host,arg(g,2),i32(arg(g,1))*3)]));
    add("glUniform4iv",g=>this.uniform(i32(arg(g,0)),"uniform4iv",
      [readIntArray(this.host,arg(g,2),i32(arg(g,1))*4)]));
    add("glUniformMatrix2fv",g=>{
      const count=i32(arg(g,1));
      if(count<0||arg(g,2)!==0n){this.fail(GL.INVALID_VALUE);return;}
      this.uniform(i32(arg(g,0)),"uniformMatrix2fv",
        [count,false,readFloatArray(this.host,arg(g,3),count*4)]);
    });
    add("glGetUniformBlockIndex",g=>{
      const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));
      if(!gl||!program){this.fail();ret(g,0xffffffff);return;}
      ret(g,gl.getUniformBlockIndex(program,readCString(this.host,arg(g,1))));
    });
    add("glUniformBlockBinding",g=>{
      const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));
      if(!gl||!program){this.fail();return;}
      gl.uniformBlockBinding(program,u32(arg(g,1)),u32(arg(g,2)));
    });
    add("glGetActiveUniformBlockiv",g=>{
      const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));
      if(!gl||!program){this.fail();return;}
      const value=gl.getActiveUniformBlockParameter(program,u32(arg(g,1)),u32(arg(g,2)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      if(ArrayBuffer.isView(value)||Array.isArray(value))writeI32Array(this.host,arg(g,3),value);
      else writeI32(this.host,arg(g,3),Number(value)||0);
    });
    add("glGetActiveUniformBlockName",g=>{
      const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));
      if(!gl||!program){this.fail();return;}
      const name=gl.getActiveUniformBlockName(program,u32(arg(g,1)));
      if(name===null||name===undefined){this.fail(GL.INVALID_VALUE);return;}
      writeTextOutput(this.host,name,i32(arg(g,2)),arg(g,3),arg(g,4));
    });
    add("glGetUniformIndices",g=>{
      const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));
      if(!gl||!program){this.fail();return;}
      const count=i32(arg(g,1));
      if(count<0||count>65536){this.fail(GL.INVALID_VALUE);return;}
      const names=[];
      for(let index=0;index<count;index++){
        const pointer=new DataView(this.host.readGuest(arg(g,2)+BigInt(index*8),8).buffer).getBigUint64(0,true);
        names.push(readCString(this.host,pointer));
      }
      const indices=gl.getUniformIndices(program,names);
      writeU32Array(this.host,arg(g,3),indices);
    });
    add("glGetActiveUniformsiv",g=>{
      const gl=this.requireGl(),program=this.programs.get(u32(arg(g,0)));
      if(!gl||!program){this.fail();return;}
      const count=i32(arg(g,1));
      if(count<0||count>65536){this.fail(GL.INVALID_VALUE);return;}
      const indices=new Uint32Array(this.host.readGuest(arg(g,2),count*4).buffer);
      const values=gl.getActiveUniforms(program,indices,u32(arg(g,3)));
      if(values===null||values===undefined){this.fail(GL.INVALID_ENUM);return;}
      writeI32Array(this.host,arg(g,4),values);
    });
    add("glGetUniformfv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const programId=u32(arg(g,0)),entry=this.locations.get(i32(arg(g,1)));
      const program=this.programs.get(programId);
      if(!program||!entry||entry.attribute||entry.program!==programId){this.fail();return;}
      const value=gl.getUniform(program,entry.location);
      if(value===null||value===undefined){this.fail(GL.INVALID_OPERATION);return;}
      const values=ArrayBuffer.isView(value)||Array.isArray(value)?Array.from(value):[value];
      const bytes=new Uint8Array(values.length*4),view=new DataView(bytes.buffer);
      values.forEach((item,index)=>view.setFloat32(index*4,Number(item),true));
      this.host.writeGuest(arg(g,2),bytes);
    });
    add("glGetUniformiv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const programId=u32(arg(g,0)),entry=this.locations.get(i32(arg(g,1)));
      const program=this.programs.get(programId);
      if(!program||!entry||entry.attribute||entry.program!==programId){this.fail();return;}
      const value=gl.getUniform(program,entry.location);
      if(value===null||value===undefined){this.fail(GL.INVALID_OPERATION);return;}
      const values=ArrayBuffer.isView(value)||Array.isArray(value)?Array.from(value):[value];
      writeI32Array(this.host,arg(g,2),values);
    });
    add("glGetUniformuiv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const programId=u32(arg(g,0)),entry=this.locations.get(i32(arg(g,1)));
      const program=this.programs.get(programId);
      if(!program||!entry||entry.attribute||entry.program!==programId){this.fail();return;}
      const value=gl.getUniform(program,entry.location);
      if(value===null||value===undefined){this.fail(GL.INVALID_OPERATION);return;}
      const values=ArrayBuffer.isView(value)||Array.isArray(value)?Array.from(value):[value];
      writeU32Array(this.host,arg(g,2),values);
    });
    add("glGetVertexAttribiv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const index=u32(arg(g,0)),pname=u32(arg(g,1));
      const value=gl.getVertexAttrib(index,pname);
      if((value===null||value===undefined)&&pname!==0x889f){this.fail(GL.INVALID_ENUM);return;}
      const result=pname===0x889f?guestObjectName(this.buffers,value):value;
      if(ArrayBuffer.isView(result)||Array.isArray(result))writeI32Array(this.host,arg(g,2),result);
      else writeI32(this.host,arg(g,2),Number(result)||0);
    });
    add("glGetVertexAttribfv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const value=gl.getVertexAttrib(u32(arg(g,0)),u32(arg(g,1)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      const values=ArrayBuffer.isView(value)||Array.isArray(value)?Array.from(value):[value];
      const bytes=new Uint8Array(values.length*4),view=new DataView(bytes.buffer);
      values.forEach((item,index)=>view.setFloat32(index*4,Number(item),true));
      this.host.writeGuest(arg(g,2),bytes);
    });
    add("glGetVertexAttribPointerv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const value=gl.getVertexAttribOffset(u32(arg(g,0)),u32(arg(g,1)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      const offset=Number(value);
      if(!Number.isSafeInteger(offset)||offset<0){this.fail(GL.INVALID_VALUE);return;}
      const bytes=new Uint8Array(8);
      new DataView(bytes.buffer).setBigUint64(0,BigInt(offset),true);
      this.host.writeGuest(arg(g,2),bytes);
    });
    add("glGetBooleanv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const value=gl.getParameter(u32(arg(g,0)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      const values=ArrayBuffer.isView(value)||Array.isArray(value)?Array.from(value):[value];
      const bytes=Uint8Array.from(values.map(item=>item===true||Number(item)!==0?1:0));
      this.host.writeGuest(arg(g,1),bytes);
    });
    add("glGetStringi",g=>{
      const gl=this.requireGl();if(!gl){ret(g,0);return;}
      const name=u32(arg(g,0)),index=u32(arg(g,1));
      if(name!==GL.EXTENSIONS){this.fail(GL.INVALID_ENUM);ret(g,0);return;}
      const extensions=getGlesExtensions(gl);
      if(index>=extensions.length){this.fail(GL.INVALID_VALUE);ret(g,0);return;}
      const bytes=new TextEncoder().encode(extensions[index]+"\0");
      const pointer=this.host.allocateRuntime(bytes.length,1);
      this.host.writeGuest(pointer,bytes);ret(g,pointer);
    });
    add("glClearBufferfv",g=>{
      const buffer=u32(arg(g,0)),drawbuffer=i32(arg(g,1));
      const count=buffer===0x1800?4:1;
      this.requireGl()?.clearBufferfv(buffer,drawbuffer,readFloatArray(this.host,arg(g,2),count));
    });
    add("glClearBufferiv",g=>{
      const buffer=u32(arg(g,0)),drawbuffer=i32(arg(g,1));
      const count=buffer===0x1800?4:1;
      this.requireGl()?.clearBufferiv(buffer,drawbuffer,readIntArray(this.host,arg(g,2),count));
    });
    add("glClearBufferuiv",g=>{
      const buffer=u32(arg(g,0)),drawbuffer=i32(arg(g,1));
      const count=buffer===0x1800?4:1;
      const values=new Uint32Array(this.host.readGuest(arg(g,2),count*4).buffer);
      this.requireGl()?.clearBufferuiv(buffer,drawbuffer,values);
    });
    add("glClearBufferfi",g=>this.requireGl()?.clearBufferfi(
      u32(arg(g,0)),i32(arg(g,1)),floatArg(g,0),i32(arg(g,2))));
    add("glInvalidateFramebuffer",g=>{
      const count=i32(arg(g,1));
      if(count<0||count>256){this.fail(GL.INVALID_VALUE);return;}
      const attachments=[];
      for(let index=0;index<count;index++){
        attachments.push(new DataView(this.host.readGuest(arg(g,2)+BigInt(index*4),4).buffer).getUint32(0,true));
      }
      this.requireGl()?.invalidateFramebuffer(u32(arg(g,0)),attachments);
    });
    add("glInvalidateSubFramebuffer",g=>{
      const count=i32(arg(g,1));
      if(count<0||count>256){this.fail(GL.INVALID_VALUE);return;}
      const attachments=[];
      for(let index=0;index<count;index++){
        attachments.push(new DataView(this.host.readGuest(arg(g,2)+BigInt(index*4),4).buffer).getUint32(0,true));
      }
      this.requireGl()?.invalidateSubFramebuffer(u32(arg(g,0)),attachments,
        i32(arg(g,3)),i32(arg(g,4)),i32(arg(g,5)),i32(arg(g,6)));
    });
    add("glTexImage3D",g=>{
      const gl=this.requireGl();if(!gl)return;
      const width=i32(arg(g,3)),height=i32(arg(g,4)),depth=i32(arg(g,5));
      const format=u32(arg(g,7)),type=u32(arg(g,8)),pointer=arg(g,9);
      if(width<0||height<0||depth<0||width*height*depth>(64<<20)){this.fail(GL.INVALID_VALUE);return;}
      const unpackBuffer=gl.getParameter(0x88ef);
      if(unpackBuffer){
        let offset;try{offset=safeGuestOffset(pointer);}catch{this.fail(GL.INVALID_VALUE);return;}
        gl.texImage3D(u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),width,height,depth,i32(arg(g,6)),format,type,offset);
      }else{
        const pixels=readTexturePixels(this.host,gl,width,height,format,type,pointer,depth,true);
        withUnpackSkipsDisabled(gl,true,()=>gl.texImage3D(u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),width,height,depth,i32(arg(g,6)),format,type,pixels));
      }
    });
    add("glTexSubImage3D",g=>{
      const gl=this.requireGl();if(!gl)return;
      const width=i32(arg(g,5)),height=i32(arg(g,6)),depth=i32(arg(g,7));
      const format=u32(arg(g,8)),type=u32(arg(g,9)),pointer=arg(g,10);
      if(width<0||height<0||depth<0||width*height*depth>(64<<20)){this.fail(GL.INVALID_VALUE);return;}
      const unpackBuffer=gl.getParameter(0x88ef);
      if(unpackBuffer){
        let offset;try{offset=safeGuestOffset(pointer);}catch{this.fail(GL.INVALID_VALUE);return;}
        gl.texSubImage3D(u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4)),
          width,height,depth,format,type,offset);
      }else{
        const pixels=readTexturePixels(this.host,gl,width,height,format,type,pointer,depth,true);
        withUnpackSkipsDisabled(gl,true,()=>gl.texSubImage3D(u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4)),
          width,height,depth,format,type,pixels));
      }
    });
    add("glTexStorage3D",g=>this.requireGl()?.texStorage3D(
      u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4)),i32(arg(g,5))));
    add("glCopyTexSubImage3D",g=>this.requireGl()?.copyTexSubImage3D(
      u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4)),
      i32(arg(g,5)),i32(arg(g,6)),i32(arg(g,7)),i32(arg(g,8))));
    add("glTexStorage2D",g=>this.requireGl()?.texStorage2D(
      u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4))));
    add("glCopyTexSubImage2D",g=>this.requireGl()?.copyTexSubImage2D(
      u32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),
      i32(arg(g,4)),i32(arg(g,5)),i32(arg(g,6)),i32(arg(g,7))));
    add("glRenderbufferStorageMultisample",g=>this.requireGl()?.renderbufferStorageMultisample(
      u32(arg(g,0)),i32(arg(g,1)),u32(arg(g,2)),i32(arg(g,3)),i32(arg(g,4))));
    add("glDrawBuffers",g=>{
      const count=i32(arg(g,0));
      if(count<0||count>32){this.fail(GL.INVALID_VALUE);return;}
      const buffers=[];
      for(let i=0;i<count;i++){
        buffers.push(new DataView(this.host.readGuest(arg(g,1)+BigInt(i*4),4).buffer).getUint32(0,true));
      }
      this.requireGl()?.drawBuffers(buffers);
    });
    add("glReadBuffer",g=>this.requireGl()?.readBuffer(u32(arg(g,0))));
    add("glBlitFramebuffer",g=>this.requireGl()?.blitFramebuffer(
      i32(arg(g,0)),i32(arg(g,1)),i32(arg(g,2)),i32(arg(g,3)),
      i32(arg(g,4)),i32(arg(g,5)),i32(arg(g,6)),i32(arg(g,7)),
      u32(arg(g,8)),u32(arg(g,9))));
    add("glGenSamplers",g=>{
      const n=i32(arg(g,0));
      if(n<0||n>65536){this.fail(GL.INVALID_VALUE);return;}
      const gl=this.requireGl();if(!gl)return;
      for(let i=0;i<n;i++){
        const id=this.id();
        this.pendingSamplers.add(id);
        writeI32(this.host,arg(g,1)+BigInt(i*4),id);
      }
      this.saveContextState();
    });
    add("glBindSampler",g=>{
      const gl=this.requireGl(),unit=u32(arg(g,0)),id=u32(arg(g,1));if(!gl)return;
      if(id!==0&&!this.samplers.has(id)&&!this.pendingSamplers.has(id)){this.fail(GL.INVALID_OPERATION);return;}
      if(id!==0&&this.pendingSamplers.has(id)){
        const sampler=gl.createSampler();
        if(!sampler){this.fail(GL.OUT_OF_MEMORY);return;}
        this.pendingSamplers.delete(id);
        this.samplers.set(id,sampler);
      }
      gl.bindSampler(unit,id===0?null:this.samplers.get(id));
      if(id===0)this.samplerBindings.delete(unit);else this.samplerBindings.set(unit,id);
      this.saveContextState();
    });
    add("glSamplerParameteri",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sampler=this.samplers.get(id);if(!sampler){this.fail(GL.INVALID_OPERATION);return;}
      gl.samplerParameteri(sampler,u32(arg(g,1)),i32(arg(g,2)));
    });
    add("glSamplerParameterf",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sampler=this.samplers.get(id);if(!sampler){this.fail(GL.INVALID_OPERATION);return;}
      gl.samplerParameterf(sampler,u32(arg(g,1)),floatArg(g,0));
    });
    add("glSamplerParameteriv",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sampler=this.samplers.get(id);if(!sampler){this.fail(GL.INVALID_OPERATION);return;}
      const values=readIntArray(this.host,arg(g,2),1);
      gl.samplerParameteri(sampler,u32(arg(g,1)),values[0]);
    });
    add("glSamplerParameterfv",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sampler=this.samplers.get(id);if(!sampler){this.fail(GL.INVALID_OPERATION);return;}
      const values=readFloatArray(this.host,arg(g,2),1);
      gl.samplerParameterf(sampler,u32(arg(g,1)),values[0]);
    });
    add("glGetSamplerParameteriv",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sampler=this.samplers.get(id);if(!sampler){this.fail(GL.INVALID_OPERATION);return;}
      const value=gl.getSamplerParameter(sampler,u32(arg(g,1)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      writeI32(this.host,arg(g,2),Number(value)||0);
    });
    add("glGetSamplerParameterfv",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sampler=this.samplers.get(id);if(!sampler){this.fail(GL.INVALID_OPERATION);return;}
      const value=gl.getSamplerParameter(sampler,u32(arg(g,1)));
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      writeF32(this.host,arg(g,2),Number(value)||0);
    });
    add("glDeleteSamplers",g=>{
      const n=i32(arg(g,0));
      if(n<0||n>65536){this.fail(GL.INVALID_VALUE);return;}
      const gl=this.requireGl();if(!gl)return;
      for(let i=0;i<n;i++){
        const id=u32(new DataView(this.host.readGuest(arg(g,1)+BigInt(i*4),4).buffer).getUint32(0,true));
        const sampler=this.samplers.get(id);
        if(sampler){gl.deleteSampler(sampler);this.samplers.delete(id);}
        this.pendingSamplers.delete(id);
        for(const [unit,boundId] of this.samplerBindings){
          if(boundId===id)this.samplerBindings.delete(unit);
        }
      }
      this.saveContextState();
    });
    add("glIsSampler",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));
      ret(g,gl&&id!==0&&this.samplers.has(id)&&gl.isSampler(this.samplers.get(id))?1:0);
    });
    add("glFenceSync",g=>{
      const gl=this.requireGl();if(!gl){ret(g,0);return;}
      const condition=u32(arg(g,0)),flags=u32(arg(g,1));
      if(condition!==0x9117){this.fail(GL.INVALID_ENUM);ret(g,0);return;}
      if(flags!==0){this.fail(GL.INVALID_VALUE);ret(g,0);return;}
      const sync=gl.fenceSync(condition,flags);
      if(!sync){this.fail(GL.OUT_OF_MEMORY);ret(g,0);return;}
      const id=this.id();this.syncs.set(id,sync);this.saveContextState();ret(g,id);
    });
    add("glIsSync",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));
      ret(g,gl&&id!==0&&this.syncs.has(id)&&gl.isSync(this.syncs.get(id))?1:0);
    });
    add("glDeleteSync",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sync=this.syncs.get(id);
      if(!sync){this.fail(GL.INVALID_VALUE);return;}
      gl.deleteSync(sync);this.syncs.delete(id);this.saveContextState();
    });
    add("glClientWaitSync",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl){ret(g,0x911d);return;}
      const sync=this.syncs.get(id);
      if(!sync){this.fail(GL.INVALID_VALUE);ret(g,0x911d);return;}
      const flags=u32(arg(g,1)),timeout=arg(g,2);
      if((flags&~1)!==0){this.fail(GL.INVALID_VALUE);ret(g,0x911d);return;}
      const timeoutValue=timeout===0xffffffffffffffffn?Number.MAX_SAFE_INTEGER:Number(timeout);
      if(!Number.isSafeInteger(timeoutValue)||timeoutValue<0){this.fail(GL.INVALID_VALUE);ret(g,0x911d);return;}
      ret(g,gl.clientWaitSync(sync,flags,timeoutValue));
    });
    add("glWaitSync",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sync=this.syncs.get(id);
      if(!sync){this.fail(GL.INVALID_VALUE);return;}
      if(u32(arg(g,1))!==0||arg(g,2)!==0xffffffffffffffffn){this.fail(GL.INVALID_VALUE);return;}
      gl.waitSync(sync,0,-1);
    });
    add("glGetSynciv",g=>{
      const gl=this.requireGl(),id=u32(arg(g,0));if(!gl)return;
      const sync=this.syncs.get(id),pname=u32(arg(g,1)),capacity=i32(arg(g,2));
      if(!sync){this.fail(GL.INVALID_VALUE);return;}
      if(capacity<0){this.fail(GL.INVALID_VALUE);return;}
      const value=gl.getSyncParameter(sync,pname);
      if(value===null||value===undefined){this.fail(GL.INVALID_ENUM);return;}
      if(arg(g,3))writeI32(this.host,arg(g,3),capacity>0?1:0);
      if(capacity>0&&arg(g,4))writeI32(this.host,arg(g,4),Number(value)||0);
    });
    add("glGetBufferParameteri64v",g=>{
      const gl=this.requireGl();if(!gl)return;
      const target=u32(arg(g,0)),pname=u32(arg(g,1));
      if(!new Set([0x8892,0x8893,0x88eb,0x88ec,0x8f36,0x8f37,0x8c8e,0x8a11,0x8f3f,0x90ee]).has(target)){
        this.fail(GL.INVALID_ENUM);return;
      }
      const value=gl.getBufferParameter(target,pname);
      if(value===null||value===undefined){
        const known=new Set([0x8764,0x8765,0x88bb,0x88bc,0x88bd,0x911f,0x9120,0x9121]);
        this.fail(known.has(pname)?GL.INVALID_OPERATION:GL.INVALID_ENUM);return;
      }
      writeI64Array(this.host,arg(g,2),[value]);
    });
    add("glGetBufferParameteriv",g=>{
      const gl=this.requireGl();if(!gl)return;
      const target=u32(arg(g,0)),pname=u32(arg(g,1));
      if(!new Set([0x8892,0x8893,0x88eb,0x88ec,0x8f36,0x8f37,0x8c8e,0x8a11,0x8f3f,0x90ee]).has(target)){
        this.fail(GL.INVALID_ENUM);return;
      }
      const value=gl.getBufferParameter(target,pname);
      if(value===null||value===undefined){
        const known=new Set([0x8764,0x8765,0x88bb,0x88bc,0x88bd,0x911f,0x9120,0x9121]);
        this.fail(known.has(pname)?GL.INVALID_OPERATION:GL.INVALID_ENUM);return;
      }
      writeI32(this.host,arg(g,2),Number(value)||0);
    });

    // GLES 3.0 query objects, indexed blending, integer attributes, and
    // debug labels. Behaviour follows the GLES 3.0 entry points backed by
    // the equivalent WebGL2 calls; unsupported operations record a GL error
    // instead of returning fabricated data.
    const QUERY_TARGETS = new Set([0x8c2f, 0x8d6a, 0x8c88]);
    const queryObject = (id) => this.queries.get(id) ?? null;
    add("glGenQueries", g => {
      const n = i32(arg(g,0));
      if (n < 0 || n > 65536) throw new RangeError("invalid query count");
      const gl = this.requireGl(); if (!gl) return;
      for (let i = 0; i < n; i++) {
        const query = gl.createQuery();
        if (!query) { this.fail(GL.OUT_OF_MEMORY); return; }
        const id = this.id(); this.queries.set(id, query);
        writeI32(this.host, arg(g,1) + BigInt(i*4), id);
      }
    });
    add("glDeleteQueries", g => {
      const n = i32(arg(g,0));
      if (n < 0 || n > 65536) throw new RangeError("invalid query count");
      const gl = this.requireGl(); if (!gl) return;
      for (let i = 0; i < n; i++) {
        const id = u32(new DataView(this.host.readGuest(arg(g,1) + BigInt(i*4), 4).buffer).getUint32(0, true));
        const query = this.queries.get(id);
        if (!query) continue;
        for (const [target, active] of this.activeQueries) if (active === id) this.activeQueries.delete(target);
        gl.deleteQuery(query); this.queries.delete(id);
      }
    });
    add("glIsQuery", g => {
      const id = u32(arg(g,0)), gl = this.requireGl();
      ret(g, gl && id !== 0 && this.queries.has(id) ? 1 : 0);
    });
    add("glBeginQuery", g => {
      const target = u32(arg(g,0)), id = u32(arg(g,1)), gl = this.requireGl();
      if (!gl) return;
      const query = queryObject(id);
      if (!QUERY_TARGETS.has(target) || !query || id === 0 || this.activeQueries.has(target)) { this.fail(); return; }
      gl.beginQuery(target, query);
      this.activeQueries.set(target, id);
    });
    add("glEndQuery", g => {
      const target = u32(arg(g,0)), gl = this.requireGl(); if (!gl) return;
      if (!QUERY_TARGETS.has(target) || !this.activeQueries.has(target)) { this.fail(); return; }
      gl.endQuery(target);
      this.activeQueries.delete(target);
    });
    add("glGetQueryObjectivEXT", g => {
      const id = u32(arg(g,0)), pname = u32(arg(g,1)), gl = this.requireGl();
      if (!gl) return;
      const query = queryObject(id);
      if (!query || (pname !== 0x8866 && pname !== 0x8867)) { this.fail(); return; }
      const value = gl.getQueryParameter(query, pname);
      if (value === null || value === undefined) { this.fail(GL.INVALID_ENUM); return; }
      writeI32(this.host, arg(g,2), typeof value === "boolean" ? (value ? 1 : 0) : Number(value) || 0);
    });
    add("glGetQueryObjectui64vEXT", g => {
      const id = u32(arg(g,0)), pname = u32(arg(g,1)), gl = this.requireGl();
      if (!gl) return;
      const query = queryObject(id);
      if (!query || (pname !== 0x8866 && pname !== 0x8867)) { this.fail(); return; }
      const value = gl.getQueryParameter(query, pname);
      if (value === null || value === undefined) { this.fail(GL.INVALID_ENUM); return; }
      writeI64Array(this.host, arg(g,2), [BigInt(typeof value === "boolean" ? (value ? 1 : 0) : Number(value) || 0)]);
    });
    // WebGL2 has no timestamp queries, so no valid query-counter target exists.
    add("glQueryCounterEXT", g => { this.fail(GL.INVALID_ENUM); });
    add("glVertexAttribIPointer", g => {
      const index = u32(arg(g,0)), size = i32(arg(g,1)), type = u32(arg(g,2));
      const stride = i32(arg(g,3)), offset = arg(g,4);
      if (index > 15 || size < 1 || size > 4 || stride < 0 || offset < 0n || offset > 0x7fffffffn) { this.fail(GL.INVALID_VALUE); return; }
      this.requireGl()?.vertexAttribIPointer(index, size, type, stride, Number(offset));
    });
    add("glEnablei", g => this.requireGl()?.enablei(u32(arg(g,0)), u32(arg(g,1))));
    add("glDisablei", g => this.requireGl()?.disablei(u32(arg(g,0)), u32(arg(g,1))));
    add("glBlendFunci", g => this.requireGl()?.blendFunci(u32(arg(g,0)), u32(arg(g,1)), u32(arg(g,2))));
    add("glBlendEquationi", g => this.requireGl()?.blendEquationi(u32(arg(g,0)), u32(arg(g,1))));
    add("glBlendFuncSeparatei", g => this.requireGl()?.blendFuncSeparatei(
      u32(arg(g,0)), u32(arg(g,1)), u32(arg(g,2)), u32(arg(g,3)), u32(arg(g,4))));
    add("glBlendEquationSeparatei", g => this.requireGl()?.blendEquationSeparatei(u32(arg(g,0)), u32(arg(g,1)), u32(arg(g,2))));
    add("glBlitFramebufferANGLE", g => this.requireGl()?.blitFramebuffer(
      i32(arg(g,0)), i32(arg(g,1)), i32(arg(g,2)), i32(arg(g,3)),
      i32(arg(g,4)), i32(arg(g,5)), i32(arg(g,6)), i32(arg(g,7)),
      u32(arg(g,8)), u32(arg(g,9))));
    add("glRenderbufferStorageMultisampleANGLE", g => this.requireGl()?.renderbufferStorageMultisample(
      u32(arg(g,0)), i32(arg(g,1)), u32(arg(g,2)), i32(arg(g,3)), i32(arg(g,4))));
    add("glGetInternalformativ", g => {
      const gl = this.requireGl(); if (!gl) return;
      const target = u32(arg(g,0)), format = u32(arg(g,1)), pname = u32(arg(g,2));
      const capacity = i32(arg(g,3));
      if (capacity < 0) { this.fail(GL.INVALID_VALUE); return; }
      const value = gl.getInternalformatParameter(target, format, pname);
      if (value === null || value === undefined) { this.fail(GL.INVALID_ENUM); return; }
      const items = Array.from(value).slice(0, capacity);
      writeI32Array(this.host, arg(g,4), items);
    });
    add("glGetInternalformati64v", g => {
      const gl = this.requireGl(); if (!gl) return;
      const target = u32(arg(g,0)), format = u32(arg(g,1)), pname = u32(arg(g,2));
      const capacity = i32(arg(g,3));
      if (capacity < 0) { this.fail(GL.INVALID_VALUE); return; }
      const value = gl.getInternalformatParameter(target, format, pname);
      if (value === null || value === undefined) { this.fail(GL.INVALID_ENUM); return; }
      writeI64Array(this.host, arg(g,4), Array.from(value).slice(0, capacity));
    });
    // Only the default back-buffer selection (and GL_NONE on an FBO) can be
    // represented by WebGL2; other selections are not supported.
    add("glDrawBuffer", g => {
      const mode = u32(arg(g,0));
      // WebGL2 always renders to the default back buffer. GL_NONE is accepted
      // only when a framebuffer object is bound (draw buffers are separate).
      if (mode === 0x0405) return;
      if (mode === 0 && this.requireGl()?.getParameter(0x8ca6)) return;
      this.fail(GL.INVALID_ENUM);
    });
    // WebGL2 has no gl_PointSize state call; keep a value for glGetFloatv.
    add("glPointSize", g => { this.pointSize = floatArg(g,0); });
    // Debug labels and groups affect only driver introspection state; accept
    // them as no-ops (parity: glDebugMessageCallback remains uncallable).
    add("glPushDebugGroup", g => { if (i32(arg(g,0)) < 0) this.fail(GL.INVALID_VALUE); });
    add("glPopDebugGroup", g => {});
    add("glPushGroupMarker", g => {});
    add("glPopGroupMarker", g => {});
    add("glObjectLabel", g => {});
    add("glInsertEventMarker", g => {});
    add("glStringMarkerGREMEDY", g => {});
    add("glFrameTerminatorGREMEDY", g => {});
    add("glDebugMessageCallback", g => { this.debugCallback = { callback: arg(g,0), userParam: arg(g,1) }; });
    add("glDebugMessageControl", g => {});
    add("glDebugMessageInsert", g => {});
    add("glGetDebugMessageLog", g => { ret(g, 0); });
    add("glClipControl", g => {
      const origin = u32(arg(g,0)), depth = u32(arg(g,1));
      if (origin > 0x8ca2 || depth > 0x935e) { this.fail(GL.INVALID_ENUM); return; }
      // WebGL2 fixed clip origin/depth range; reject other modes honestly.
      if (origin !== 0x8ca1 || depth !== 0x935f) this.fail(GL.INVALID_ENUM);
    });
    add("glMemoryBarrier", g => {});
    // WebGL2 exposes no shader binary formats: report no binary available and
    // reject program uploads rather than pretending they were accepted.
    add("glGetProgramBinary", g => {
      const program = this.programs.get(u32(arg(g,0)));
      if (!program) { this.fail(); return; }
      if (arg(g,2)) writeI32(this.host, arg(g,2), 0);
      if (arg(g,3)) writeI32(this.host, arg(g,3), 0);
    });
    add("glProgramBinary", g => { this.fail(GL.INVALID_ENUM); });
    add("glGetTranslatedShaderSourceANGLE", g => {
      const shader = this.shaders.get(u32(arg(g,0)));
      if (!shader) { this.fail(); return; }
      writeTextOutput(this.host, String(this.requireGl()?.getShaderSource(shader) ?? ""), i32(arg(g,1)), arg(g,2), arg(g,3));
    });
    return h;
  }
}

export function registerAndroidGlesImports(host, symbolAddresses, options = {}) {
  const runtime = options.runtime ?? new AndroidGlesRuntime(host, options);
  host.androidGlesRuntime = runtime;
  return runtime.register(symbolAddresses);
}
