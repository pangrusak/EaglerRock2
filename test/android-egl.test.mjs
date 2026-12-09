import test from "node:test";
import assert from "node:assert/strict";
import { AndroidEglRuntime, registerAndroidEglImports } from "../src/android/android-egl.mjs";
import { AndroidNativeWindowRuntime } from "../src/android/android-native-window.mjs";

function createHost() {
  const memory = new Uint8Array(0x20000);
  const view = new DataView(memory.buffer);
  let cursor = 0x1000n;
  const registers = Array.from({ length: 32 }, () => 0n);
  const host = {
    memory, view, imports: new Map(), importNames: new Map(),
    allocateRuntime(size, alignment = 8) {
      const mask = BigInt(alignment - 1);
      cursor = (cursor + mask) & ~mask;
      const address = cursor;
      cursor += BigInt(size);
      return address;
    },
    readGuest(address, length) {
      const start = Number(address);
      if (start < 0 || start + length > memory.length) throw new RangeError("read OOB");
      return memory.slice(start, start + length);
    },
    writeGuest(address, bytes) {
      const start = Number(address);
      if (start < 0 || start + bytes.length > memory.length) throw new RangeError("write OOB");
      memory.set(bytes, start);
    },
    registerImport(address, handler, name) {
      this.imports.set(BigInt(address), handler);
      this.importNames.set(BigInt(address), name);
    },
    getX(index) { return registers[index]; },
    setX(index, value) { registers[index] = BigInt.asUintN(64, BigInt(value)); }
  };
  return host;
}

function writeI32(host, address, value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  host.writeGuest(address, bytes);
}

test("initializes EGL, chooses the WebGL2 config, and creates a current window context", () => {
  const host = createHost();
  const calls = [];
  const gl = { flush() { calls.push("flush"); } };
  const canvas = {
    width: 800, height: 600,
    getContext(name, attributes) {
      calls.push({ name, attributes });
      return name === "webgl2" ? gl : null;
    },
    transferToImageBitmap() { calls.push("bitmap"); return { frame: true }; }
  };
  host.androidNativeWindowRuntime = {
    pointer: 0x3000n, canvas, width: 800, height: 600, destroyed: false
  };
  const frames = [];
  const egl = new AndroidEglRuntime(host, { onPresent: frame => frames.push(frame) });
  const major = 0x4000n;
  const minor = 0x4004n;
  assert.equal(egl.initialize(egl.display, major, minor), true);
  assert.equal(host.view.getInt32(Number(major), true), 1);
  assert.equal(host.view.getInt32(Number(minor), true), 5);

  const configs = 0x4010n;
  const count = 0x4020n;
  assert.equal(egl.chooseConfig(egl.display, 0n, configs, 1, count), true);
  assert.equal(host.view.getBigUint64(Number(configs), true), egl.config);
  assert.equal(host.view.getInt32(Number(count), true), 1);

  const depth = 0x4030n;
  assert.equal(egl.getConfigAttrib(egl.display, egl.config, 0x3025, depth), true);
  assert.equal(host.view.getInt32(Number(depth), true), 24);
  const nativeVisualId = 0x4034n;
  assert.equal(egl.getConfigAttrib(egl.display, egl.config, 0x302e, nativeVisualId), true);
  assert.equal(host.view.getInt32(Number(nativeVisualId), true), 1, "EGL native visual must be RGBA_8888");
  assert.equal(egl.getConfigAttrib(egl.display,egl.config,0x3025,0n),false);
  assert.equal(egl.error,0x300c);
  const maxPbufferWidth = 0x4038n;
  assert.equal(egl.getConfigAttrib(egl.display,egl.config,0x302c,maxPbufferWidth),true);
  assert.equal(host.view.getInt32(Number(maxPbufferWidth),true),0);
  const pbufferRequest = 0x6100n;
  writeI32(host,pbufferRequest,0x302c); writeI32(host,pbufferRequest+4n,1);
  writeI32(host,pbufferRequest+8n,0x3038);
  assert.equal(egl.chooseConfig(egl.display,pbufferRequest,0n,0,0n),false);
  assert.equal(egl.error,0x3009);

  const surface = egl.createWindowSurface(egl.display, egl.config, 0x3000n);
  const context = egl.createContext(egl.display, egl.config, 0n, 0n);
  assert.notEqual(surface, 0n);
  assert.notEqual(context, 0n);
  assert.equal(egl.makeCurrent(egl.display, surface, surface, context), true);
  assert.equal(egl.currentContext, context);
  assert.equal(egl.swapBuffers(egl.display, surface), true);
  assert.equal(egl.makeCurrent(egl.display, surface, 0n, 0n), false);
  assert.equal(egl.error, 0x3009);
  assert.equal(egl.currentContext, context);
  assert.equal(egl.makeCurrent(egl.display, 0n, 0n, 0n), true);
  assert.equal(egl.currentContext, 0n);
  assert.deepEqual(calls.map(call => typeof call === "string" ? call : call.name),
    ["webgl2", "flush", "bitmap"]);
  assert.deepEqual(frames, [{ frame: true }]);

  const width = 0x4040n;
  assert.equal(egl.querySurface(egl.display, surface, 0x3057, width), true);
  assert.equal(host.view.getInt32(Number(width), true), 800);
  assert.equal(egl.querySurface(egl.display,surface,0x3057,0n),false);
  assert.equal(egl.error,0x300c);
  assert.equal(egl.destroySurface(egl.display, surface), true);
  assert.equal(egl.destroyContext(egl.display, context), true);
  assert.equal(egl.terminate(egl.display), true);
});

test("keeps EGL errors pending across successful calls until eglGetError",()=>{
  const host=createHost();
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.fail(0x3009),0n);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  assert.equal(egl.error,0x3009);
  const addresses=new Map([["eglGetError",0x9900n]]);
  registerAndroidEglImports(host,addresses,{runtime:egl});
  host.imports.get(addresses.get("eglGetError"))(host);
  assert.equal(host.getX(0),0x3009n);
  assert.equal(egl.error,0x3000);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  assert.equal(egl.error,0x3000);
});

test("honors EGL_DONT_CARE and reports only configs actually returned",()=>{
  const host=createHost();
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const attrs=0x6200n;
  writeI32(host,attrs,0x3033); writeI32(host,attrs+4n,-1);
  writeI32(host,attrs+8n,0x3040); writeI32(host,attrs+12n,-1);
  writeI32(host,attrs+16n,0x3038);
  const output=0x6300n,count=0x6310n;
  assert.equal(egl.chooseConfig(egl.display,attrs,output,0,count),true);
  assert.equal(host.view.getInt32(Number(count),true),0);
  assert.equal(egl.chooseConfig(egl.display,attrs,0n,0,count),true);
  assert.equal(host.view.getInt32(Number(count),true),1);
  assert.equal(egl.chooseConfig(egl.display,0n,output,-1,count),false);
  assert.equal(egl.error,0x300c);
});

test("matches EGL exact-value config attributes instead of treating them as minimums", () => {
  const host = createHost();
  const egl = new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display, 0n, 0n), true);
  const attributes = 0x6400n;
  const request = (key, value) => {
    writeI32(host, attributes, key);
    writeI32(host, attributes + 4n, value);
    writeI32(host, attributes + 8n, 0x3038);
    return egl.chooseConfig(egl.display, attributes, 0n, 0, 0n);
  };

  assert.equal(request(0x3028, 1), true); // EGL_CONFIG_ID
  assert.equal(request(0x3028, 0), false);
  assert.equal(request(0x302e, 1), true); // EGL_NATIVE_VISUAL_ID
  assert.equal(request(0x302e, 0), false);
  assert.equal(request(0x302f, 0), true); // EGL_NATIVE_VISUAL_TYPE
  assert.equal(request(0x303f, 0x308e), true); // EGL_RGB_BUFFER
  assert.equal(request(0x303f, 0x308d), false);
  assert.equal(request(0x3034, 0x3038), true); // EGL_NONE
  assert.equal(request(0x3034, 0), false);
});

test("reports EGL_NOT_INITIALIZED before validating other display operations",()=>{
  const host=createHost();
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.chooseConfig(egl.display,0n,0n,0,0n),false);
  assert.equal(egl.error,0x3001);
  assert.equal(egl.createContext(egl.display,egl.config,0n,0n),0n);
  assert.equal(egl.error,0x3001);
  assert.equal(egl.chooseConfig(0xdeadn,0n,0n,0,0n),false);
  assert.equal(egl.error,0x3001);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  assert.equal(egl.chooseConfig(0xdeadn,0n,0n,0,0n),false);
  assert.equal(egl.error,0x3008);
});

test("rejects unsupported EGL attributes, displays, windows, and contexts", () => {
  const host = createHost();
  const egl = new AndroidEglRuntime(host);
  assert.equal(egl.getDisplay(1n), 0n);
  assert.equal(egl.error, 0x300c);
  assert.equal(egl.initialize(egl.display, 0n, 0n), true);
  assert.equal(egl.createWindowSurface(egl.display, egl.config, 0x9990n), 0n);
  assert.equal(egl.error, 0x300b);
  assert.equal(egl.makeCurrent(egl.display, 0n, 0n, 0x5000n), false);
  assert.equal(egl.error, 0x3006);

  const badAttributes = 0x6000n;
  writeI32(host, badAttributes, 0x7777);
  writeI32(host, badAttributes + 4n, 1);
  writeI32(host, badAttributes + 8n, 0x3038);
  assert.equal(egl.chooseConfig(egl.display, badAttributes, 0n, 0, 0n), false);
  assert.equal(egl.error, 0x3004);
});

test("validates EGL window colorspace and GLES context attribute lists",()=>{
  const host=createHost();
  const canvas={width:64,height:64,getContext:()=>({flush(){}})};
  host.androidNativeWindowRuntime={pointer:0x3500n,canvas,width:64,height:64,destroyed:false};
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const attrs=0x6400n;
  writeI32(host,attrs,0x309d); writeI32(host,attrs+4n,0x3089);
  writeI32(host,attrs+8n,0x3038);
  assert.notEqual(egl.createWindowSurface(egl.display,egl.config,0x3500n,attrs),0n);
  writeI32(host,attrs+4n,0x308a);
  assert.equal(egl.createWindowSurface(egl.display,egl.config,0x3500n,attrs),0n);
  assert.equal(egl.error,0x3009);
  writeI32(host,attrs,0x7777); writeI32(host,attrs+4n,1);
  writeI32(host,attrs+8n,0x3038);
  assert.equal(egl.createWindowSurface(egl.display,egl.config,0x3500n,attrs),0n);
  assert.equal(egl.error,0x3004);

  const contextAttrs=0x6500n;
  writeI32(host,contextAttrs,0x3098); writeI32(host,contextAttrs+4n,3);
  writeI32(host,contextAttrs+8n,0x30fb); writeI32(host,contextAttrs+12n,1);
  writeI32(host,contextAttrs+16n,0x3038);
  assert.equal(egl.createContext(egl.display,egl.config,0n,contextAttrs),0n);
  assert.equal(egl.error,0x3009);
  writeI32(host,contextAttrs,0x7777); writeI32(host,contextAttrs+4n,1);
  writeI32(host,contextAttrs+8n,0x3038);
  assert.equal(egl.createContext(egl.display,egl.config,0n,contextAttrs),0n);
  assert.equal(egl.error,0x3004);
  assert.equal(egl.chooseConfig(egl.display,0x1fff0n,0n,0,0n),false);
  assert.equal(egl.error,0x3004);
  assert.equal(egl.createContext(egl.display,egl.config,0n,0x1fff0n),0n);
  assert.equal(egl.error,0x3004);
});

test("rejects EGL context sharing and multiple handles over one WebGL canvas",()=>{
  const host=createHost();
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const first=egl.createContext(egl.display,egl.config,0n,0n);
  assert.notEqual(first,0n);
  assert.equal(egl.createContext(egl.display,egl.config,first,0n),0n);
  assert.equal(egl.error,0x3009);
  const second=egl.createContext(egl.display,egl.config,0n,0n);
  assert.equal(second,0n);
  assert.equal(egl.error,0x3009);
  assert.equal(egl.destroyContext(egl.display,first),true);
  const replacement=egl.createContext(egl.display,egl.config,0n,0n);
  assert.notEqual(replacement,0n);
});

test("rejects making current or swapping a surface after its native window is destroyed",()=>{
  const host=createHost();
  const canvas={width:64,height:64,getContext:()=>({flush(){}})};
  const window={pointer:0x3300n,canvas,width:64,height:64,destroyed:false};
  host.androidNativeWindowRuntime=window;
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const surface=egl.createWindowSurface(egl.display,egl.config,window.pointer);
  const context=egl.createContext(egl.display,egl.config,0n,0n);
  window.destroyed=true;
  assert.equal(egl.makeCurrent(egl.display,surface,surface,context),false);
  assert.equal(egl.error,0x300b);
  assert.equal(egl.swapBuffers(egl.display,surface),false);
  assert.equal(egl.error,0x300d);
  assert.equal(egl.querySurface(egl.display,surface,0x3057,0x6600n),false);
  assert.equal(egl.error,0x300d);
});

test("returns EGL_NOT_INITIALIZED for lifecycle operations after termination",()=>{
  const host=createHost();
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const surface=egl.createWindowSurface(egl.display,egl.config,0n);
  assert.equal(egl.terminate(egl.display),true);
  assert.equal(egl.destroySurface(egl.display,surface),false);
  assert.equal(egl.error,0x3001);
  assert.equal(egl.destroyContext(egl.display,0x1234n),false);
  assert.equal(egl.error,0x3001);
  assert.equal(egl.terminate(egl.display),false);
  assert.equal(egl.error,0x3001);
});

test("defers EGL surface destruction until the current context is unbound",()=>{
  const host=createHost();
  const gl={flush(){}};
  const canvas={width:320,height:240,getContext(name){assert.equal(name,"webgl2");return gl;}};
  let references=1;
  const window={
    pointer:0x6900n,width:320,height:240,canvas,destroyed:false,
    acquire(){references++;return 0;},
    release(){references--;return 0;}
  };
  host.androidNativeWindowRuntime=window;
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const surface=egl.createWindowSurface(egl.display,egl.config,window.pointer);
  const context=egl.createContext(egl.display,egl.config,0n,0n);
  assert.notEqual(surface,0n);
  assert.notEqual(context,0n);
  assert.equal(references,2);
  assert.equal(egl.makeCurrent(egl.display,surface,surface,context),true);
  assert.equal(egl.destroySurface(egl.display,surface),true);
  assert.equal(egl.surfaces.has(surface),true);
  assert.equal(references,2);
  assert.equal(egl.destroyContext(egl.display,context),true);
  assert.equal(egl.contexts.has(context),true);
  assert.equal(egl.swapBuffers(egl.display,surface),true);
  assert.equal(egl.makeCurrent(egl.display,0n,0n,0n),true);
  assert.equal(egl.contexts.has(context),false);
  assert.equal(egl.surfaces.has(surface),false);
  assert.equal(references,1);
});

test("holds native-window references for EGL surfaces until surface teardown",()=>{
  const host=createHost();
  let references=1;
  const window={
    pointer:0x6800n,width:320,height:240,destroyed:false,
    acquire(){references++;return 0;},
    release(){references--;return 0;}
  };
  host.androidNativeWindowRuntime=window;
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const first=egl.createWindowSurface(egl.display,egl.config,window.pointer);
  assert.notEqual(first,0n);
  assert.equal(references,2);
  assert.equal(egl.destroySurface(egl.display,first),true);
  assert.equal(references,1);
  const second=egl.createWindowSurface(egl.display,egl.config,window.pointer);
  assert.notEqual(second,0n);
  assert.equal(references,2);
  assert.equal(egl.terminate(egl.display),true);
  assert.equal(references,1);
});

test("registers EGL imports and routes guest calls to the EGL runtime", () => {
  const host = createHost();
  const names = ["eglGetDisplay", "eglInitialize", "eglGetError", "eglBindAPI",
    "eglGetProcAddress", "eglSwapInterval", "eglGetCurrentSurface"];
  const addresses = new Map(names.map((name, index) => [name, 0x9000n + BigInt(index * 8)]));
  const registration = registerAndroidEglImports(host, addresses);
  assert.deepEqual(registration.registered, names);
  host.setX(0, 0n);
  host.imports.get(addresses.get("eglGetDisplay"))(host);
  assert.equal(host.getX(0), registration.runtime.display);
  host.setX(0, 0x30a0n);
  host.imports.get(addresses.get("eglBindAPI"))(host);
  assert.equal(host.getX(0), 1n);
  host.setX(0, 0x9999n);
  host.imports.get(addresses.get("eglBindAPI"))(host);
  assert.equal(host.getX(0), 0n);
  host.setX(0, 0n);
  host.imports.get(addresses.get("eglGetError"))(host);
  assert.equal(host.getX(0), 0x300cn);
  host.setX(0, registration.runtime.display);
  host.setX(1, 0n);
  host.setX(2, 0n);
  host.imports.get(addresses.get("eglInitialize"))(host);
  assert.equal(host.getX(0), 1n);
  writeI32(host, 0x5000n, 0);
  host.writeGuest(0x5004n, new TextEncoder().encode("glClear\0"));
  host.importNames.set(0x7770n, "glClear");
  host.setX(0, 0x5004n);
  host.imports.get(addresses.get("eglGetProcAddress"))(host);
  assert.equal(host.getX(0), 0x7770n);
  host.setX(0, registration.runtime.display);
  host.setX(1, 1n);
  host.imports.get(addresses.get("eglSwapInterval"))(host);
  assert.equal(host.getX(0), 0n);
  host.imports.get(addresses.get("eglGetError"))(host);
  assert.equal(host.getX(0), 0x3006n);
  host.setX(0, registration.runtime.display);
  host.setX(1, 2n);
  host.imports.get(addresses.get("eglSwapInterval"))(host);
  assert.equal(host.getX(0), 0n);
  host.imports.get(addresses.get("eglGetError"))(host);
  assert.equal(host.getX(0), 0x300cn);
  host.setX(0, 0n);
  host.imports.get(addresses.get("eglGetCurrentSurface"))(host);
  assert.equal(host.getX(0), 0n);
  host.setX(0, 0x3059n);
  host.imports.get(addresses.get("eglGetCurrentSurface"))(host);
  assert.equal(host.getX(0), 0n);
  host.setX(0, registration.runtime.display);
  host.imports.get(addresses.get("eglGetError"))(host);
  assert.equal(host.getX(0), 0x300cn);
});


test("presents the live HTML canvas when ImageBitmap transfer is unavailable", () => {
  const host = createHost();
  const calls = [];
  const canvas = {
    width: 320,
    height: 240,
    getContext(name) {
      assert.equal(name, "webgl2");
      return { flush() { calls.push("flush"); } };
    }
  };
  host.androidNativeWindowRuntime = {
    pointer: 0x7000n, canvas, width: 320, height: 240, destroyed: false
  };
  const egl = new AndroidEglRuntime(host, {
    onPresent(frame, surface) { calls.push({ frame, surface }); }
  });
  egl.initialize(egl.display, 0n, 0n);
  const surface = egl.createWindowSurface(egl.display, egl.config, 0x7000n);
  const context = egl.createContext(egl.display, egl.config, 0n, 0n);
  assert.equal(egl.makeCurrent(egl.display, surface, surface, context), true);
  assert.equal(egl.swapBuffers(egl.display, surface), true);
  assert.equal(calls[0], "flush");
  assert.equal(calls[1].frame, canvas);
  assert.equal(calls[1].surface.window.canvas, canvas);
});

test("eglReleaseThread releases current pending EGL objects and resets thread API state",()=>{
  const host=createHost();
  let references=1;
  const gl={flush(){}};
  const canvas={width:64,height:64,getContext:()=>gl};
  const window={
    pointer:0x3100n,canvas,width:64,height:64,destroyed:false,
    acquire(){references++;return 0;},
    release(){references--;}
  };
  host.androidNativeWindowRuntime=window;
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const surface=egl.createWindowSurface(egl.display,egl.config,window.pointer,0n);
  const context=egl.createContext(egl.display,egl.config,0n,0n);
  assert.notEqual(surface,0n);
  assert.notEqual(context,0n);
  assert.equal(egl.makeCurrent(egl.display,surface,surface,context),true);
  assert.equal(egl.destroySurface(egl.display,surface),true);
  assert.equal(egl.destroyContext(egl.display,context),true);
  assert.equal(references,2);
  egl.boundApi=0x30a1;
  assert.equal(egl.releaseThread(),true);
  assert.equal(egl.currentContext,0n);
  assert.equal(egl.currentSurface,0n);
  assert.equal(egl.boundApi,0x30a0);
  assert.equal(egl.contexts.has(context),false);
  assert.equal(egl.surfaces.has(surface),false);
  assert.equal(references,1);
});

test("reports EGL_CONTEXT_LOST when the browser WebGL context is lost",()=>{
  const host=createHost();
  const gl={flush(){},isContextLost:()=>true};
  const canvas={width:32,height:32,getContext:()=>gl};
  host.androidNativeWindowRuntime={pointer:0x3200n,canvas,width:32,height:32,destroyed:false};
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const surface=egl.createWindowSurface(egl.display,egl.config,0x3200n,0n);
  const context=egl.createContext(egl.display,egl.config,0n,0n);
  assert.equal(egl.makeCurrent(egl.display,surface,surface,context),false);
  assert.equal(egl.error,0x300e);
  egl.error=0x3000;
  const healthyGl={flush(){},isContextLost:()=>false};
  const healthyCanvas={width:32,height:32,getContext:()=>healthyGl};
  host.androidNativeWindowRuntime.canvas=healthyCanvas;
  assert.equal(egl.makeCurrent(egl.display,surface,surface,context),true);
  healthyGl.isContextLost=()=>true;
  assert.equal(egl.swapBuffers(egl.display,surface),false);
  assert.equal(egl.error,0x300e);
});

test("queries EGL context client type, version, and flags",()=>{
  const host=createHost();
  const gl={};
  const canvas={width:32,height:32,getContext:()=>gl};
  host.androidNativeWindowRuntime={pointer:0x3300n,canvas,width:32,height:32,destroyed:false};
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const context=egl.createContext(egl.display,egl.config,0n,0n);
  const output=0x7000n;
  assert.equal(egl.queryContext(egl.display,context,0x3097,output),true);
  assert.equal(host.view.getInt32(Number(output),true),0x30a0);
  assert.equal(egl.queryContext(egl.display,context,0x3098,output),true);
  assert.equal(host.view.getInt32(Number(output),true),2);
  assert.equal(egl.queryContext(egl.display,context,0x30fc,output),true);
  assert.equal(host.view.getInt32(Number(output),true),0);
  assert.equal(egl.queryContext(egl.display,context,0xdead,output),false);
  assert.equal(egl.error,0x3004);
});

test("reports and resets the EGL client API on thread release",()=>{
  const host=createHost();
  const egl=new AndroidEglRuntime(host);
  const address=0x7400n;
  registerAndroidEglImports(host,new Map([["eglQueryAPI",address]]),{runtime:egl});
  host.imports.get(address)(host);
  assert.equal(host.getX(0),0x30a0n);
  egl.boundApi=0x30a1;
  host.imports.get(address)(host);
  assert.equal(host.getX(0),0x30a1n);
  egl.releaseThread();
  host.imports.get(address)(host);
  assert.equal(host.getX(0),0x30a0n);
});

test("queries common EGL window-surface configuration and swap attributes",()=>{
  const host=createHost();
  const canvas={width:80,height:60,getContext:()=>({})};
  host.androidNativeWindowRuntime={pointer:0x3400n,canvas,width:80,height:60,destroyed:false};
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const surface=egl.createWindowSurface(egl.display,egl.config,0x3400n,0n);
  const output=0x7100n;
  for(const [attribute,expected] of [[0x3028,1],[0x3086,0x3084],[0x3093,0x3095]]){
    assert.equal(egl.querySurface(egl.display,surface,attribute,output),true);
    assert.equal(host.view.getInt32(Number(output),true),expected);
  }
});

test("validates EGL window swap-behavior changes against browser canvas attributes",()=>{
  const host=createHost();
  const canvas={width:80,height:60,getContext:()=>({})};
  host.androidNativeWindowRuntime={pointer:0x3500n,canvas,width:80,height:60,destroyed:false};
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const surface=egl.createWindowSurface(egl.display,egl.config,0x3500n,0n);
  assert.equal(egl.surfaceAttrib(egl.display,surface,0x3093,0x3095),true);
  assert.equal(egl.surfaceAttrib(egl.display,surface,0x3093,0x3094),false);
  assert.equal(egl.error,0x3009);
  assert.equal(egl.querySurface(egl.display,surface,0x3093,0x7100n),true);
  assert.equal(host.view.getInt32(0x7100,true),0x3095);

  const preservedHost=createHost();
  preservedHost.androidNativeWindowRuntime={pointer:0x3500n,canvas,width:80,height:60,destroyed:false};
  const preserved=new AndroidEglRuntime(preservedHost,{webglAttributes:{preserveDrawingBuffer:true}});
  assert.equal(preserved.initialize(preserved.display,0n,0n),true);
  const preservedSurface=preserved.createWindowSurface(preserved.display,preserved.config,0x3500n,0n);
  assert.equal(preserved.surfaceAttrib(preserved.display,preservedSurface,0x3093,0x3094),true);
});

test("allows querying a current EGL context after deferred destruction",()=>{
  const host=createHost();
  const gl={};
  const canvas={width:32,height:32,getContext:()=>gl};
  host.androidNativeWindowRuntime={pointer:0x3600n,canvas,width:32,height:32,destroyed:false};
  const egl=new AndroidEglRuntime(host);
  assert.equal(egl.initialize(egl.display,0n,0n),true);
  const surface=egl.createWindowSurface(egl.display,egl.config,0x3600n,0n);
  const context=egl.createContext(egl.display,egl.config,0n,0n);
  assert.equal(egl.makeCurrent(egl.display,surface,surface,context),true);
  assert.equal(egl.destroyContext(egl.display,context),true);
  assert.equal(egl.queryContext(egl.display,context,0x3098,0x7100n),true);
  assert.equal(host.view.getInt32(0x7100,true),2);
});


test("keeps EGL surface queries and presentation dimensions current after native-window resize", () => {
  const host = createHost();
  const calls = [];
  const canvas = {
    width: 640,
    height: 360,
    getContext(name) {
      assert.equal(name, "webgl2");
      return { flush() { calls.push(["flush", canvas.width, canvas.height]); } };
    }
  };
  const window = new AndroidNativeWindowRuntime(host, { canvas });
  host.androidNativeWindowRuntime = window;
  const egl = new AndroidEglRuntime(host, {
    onPresent(_frame, surface) {
      calls.push(["present", surface.window.width, surface.window.height]);
    }
  });
  assert.equal(egl.initialize(egl.display, 0n, 0n), true);
  const surface = egl.createWindowSurface(egl.display, egl.config, window.pointer);
  const context = egl.createContext(egl.display, egl.config, 0n, 0n);
  assert.notEqual(surface, 0n);
  assert.notEqual(context, 0n);
  assert.equal(egl.makeCurrent(egl.display, surface, surface, context), true);

  const width = 0x7800n;
  const height = 0x7804n;
  assert.equal(egl.querySurface(egl.display, surface, 0x3057, width), true);
  assert.equal(egl.querySurface(egl.display, surface, 0x3056, height), true);
  assert.equal(host.view.getInt32(Number(width), true), 640);
  assert.equal(host.view.getInt32(Number(height), true), 360);

  assert.equal(window.resize(1280, 720), 0);
  assert.equal(canvas.width, 1280);
  assert.equal(canvas.height, 720);
  assert.equal(egl.querySurface(egl.display, surface, 0x3057, width), true);
  assert.equal(egl.querySurface(egl.display, surface, 0x3056, height), true);
  assert.equal(host.view.getInt32(Number(width), true), 1280);
  assert.equal(host.view.getInt32(Number(height), true), 720);
  assert.equal(egl.swapBuffers(egl.display, surface), true);
  assert.deepEqual(calls, [
    ["flush", 1280, 720],
    ["present", 1280, 720]
  ]);

  assert.equal(egl.makeCurrent(egl.display, 0n, 0n, 0n), true);
  assert.equal(egl.destroySurface(egl.display, surface), true);
  assert.equal(egl.destroyContext(egl.display, context), true);
});


test("does not turn a successful EGL swap into failure when a host presentation observer throws", () => {
  const host = createHost();
  const gl = { flush() {} };
  const canvas = { width: 64, height: 64, getContext: () => gl };
  host.androidNativeWindowRuntime = {
    pointer: 0x7a00n, canvas, width: 64, height: 64, destroyed: false
  };
  const egl = new AndroidEglRuntime(host, {
    onPresent() { throw new Error("UI observer failed"); }
  });
  assert.equal(egl.initialize(egl.display, 0n, 0n), true);
  const surface = egl.createWindowSurface(egl.display, egl.config, 0x7a00n, 0n);
  const context = egl.createContext(egl.display, egl.config, 0n, 0n);
  assert.equal(egl.makeCurrent(egl.display, surface, surface, context), true);

  assert.equal(egl.swapBuffers(egl.display, surface), true);
  assert.equal(egl.error, 0x3000);
});


test("releases an acquired native window when EGL surface allocation fails", () => {
  const host = createHost();
  const canvas = { width: 32, height: 32, getContext: () => ({}) };
  const window = new AndroidNativeWindowRuntime(host, { canvas });
  host.androidNativeWindowRuntime = window;
  const egl = new AndroidEglRuntime(host, { windowRuntime: window });
  assert.equal(egl.initialize(egl.display, 0n, 0n), true);

  host.allocateRuntime = () => { throw new RangeError("runtime arena exhausted"); };
  assert.equal(egl.createWindowSurface(egl.display, egl.config, window.pointer), 0n);
  assert.equal(egl.error, 0x3003);
  assert.equal(window.references, 1);
  assert.equal(window.destroyed, false);
});
