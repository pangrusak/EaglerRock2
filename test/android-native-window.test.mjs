import test from "node:test";
import assert from "node:assert/strict";
import { AndroidNativeWindowRuntime, registerAndroidNativeWindowImports } from "../src/android/android-native-window.mjs";

function createHost() {
  let cursor = 0x1000n;
  const registers = Array.from({ length: 32 }, () => 0n);
  return {
    imports: new Map(), importNames: new Map(),
    allocateRuntime(size, alignment = 8) {
      const mask = BigInt(alignment - 1);
      cursor = (cursor + mask) & ~mask;
      const result = cursor;
      cursor += BigInt(size);
      return result;
    },
    registerImport(address, handler, name) {
      this.imports.set(BigInt(address), handler);
      this.importNames.set(BigInt(address), name);
    },
    getX(index) { return registers[index]; },
    setX(index, value) { registers[index] = BigInt.asUintN(64, BigInt(value)); }
  };
}

function createCanvas(width = 640, height = 480) {
  return { width, height, getContext() { return null; } };
}

function invoke(host, addresses, name, args = []) {
  args.forEach((value, index) => host.setX(index, value));
  host.imports.get(addresses.get(name))(host);
  return host.getX(0);
}

test("creates a stable opaque window backed by the supplied browser canvas", () => {
  const host = createHost();
  const canvas = createCanvas();
  const window = new AndroidNativeWindowRuntime(host, { canvas });
  assert.notEqual(window.pointer, 0n);
  assert.equal(window.canvas, canvas);
  assert.equal(window.width, 640);
  assert.equal(window.height, 480);
  assert.equal(window.format, 1);
});

test("registers ANativeWindow metadata, geometry, transform, and reference imports", () => {
  const host = createHost();
  const names = [
    "ANativeWindow_acquire", "ANativeWindow_release", "ANativeWindow_getWidth",
    "ANativeWindow_getHeight", "ANativeWindow_getFormat", "ANativeWindow_setBuffersGeometry",
    "ANativeWindow_setBuffersTransform", "ANativeWindow_getBuffersDataSpace",
    "ANativeWindow_setBuffersDataSpace"
  ];
  const addresses = new Map(names.map((name, index) => [name, 0x9000n + BigInt(index * 8)]));
  const window = new AndroidNativeWindowRuntime(host, { canvas: createCanvas() });
  host.androidNativeWindowRuntime = window;
  const registration = registerAndroidNativeWindowImports(host, addresses);
  assert.deepEqual(registration.registered, names);

  assert.equal(invoke(host, addresses, "ANativeWindow_getWidth", [window.pointer]), 640n);
  assert.equal(invoke(host, addresses, "ANativeWindow_getHeight", [window.pointer]), 480n);
  assert.equal(invoke(host, addresses, "ANativeWindow_getFormat", [window.pointer]), 1n);
  assert.equal(invoke(host, addresses, "ANativeWindow_setBuffersGeometry",
    [window.pointer, 1280n, 720n, 4n]), 0n);
  assert.equal(window.canvas.width, 1280);
  assert.equal(window.canvas.height, 720);
  assert.equal(invoke(host, addresses, "ANativeWindow_getFormat", [window.pointer]), 4n);
  assert.equal(invoke(host, addresses, "ANativeWindow_setBuffersGeometry",
    [window.pointer, 0n, 0n, 0n]), 0n);
  assert.equal(window.width, 640);
  assert.equal(window.height, 480);
  assert.equal(window.format, 1);

  assert.equal(invoke(host, addresses, "ANativeWindow_setBuffersTransform",
    [window.pointer, 7n]), 0n);
  assert.equal(window.transform, 7);
  assert.equal(invoke(host, addresses, "ANativeWindow_setBuffersTransform",
    [window.pointer, 8n]), BigInt.asUintN(64, -22n));
  assert.equal(invoke(host, addresses, "ANativeWindow_setBuffersDataSpace",
    [window.pointer, 0x100n]), 0n);
  assert.equal(invoke(host, addresses, "ANativeWindow_getBuffersDataSpace",
    [window.pointer]), 0x100n);

  invoke(host, addresses, "ANativeWindow_acquire", [window.pointer]);
  assert.equal(window.references, 2);
  invoke(host, addresses, "ANativeWindow_release", [window.pointer]);
  assert.equal(window.references, 1);
  assert.equal(invoke(host, addresses, "ANativeWindow_getWidth", [0n]),
    BigInt.asUintN(64, -22n));
});

test("rejects invalid dimensions, formats, and canvas-less Node construction", () => {
  const host = createHost();
  assert.throws(() => new AndroidNativeWindowRuntime(host, { canvas: createCanvas(), width: 0 }),
    /dimensions/);
  const window = new AndroidNativeWindowRuntime(host, { canvas: createCanvas() });
  assert.equal(window.resize(640, 0, 1), -22);
  assert.equal(window.resize(640, 480, 99), -22);
  assert.equal(window.resize(640.5, 480, 1), -22);
  assert.equal(window.width, 640);
  assert.equal(window.height, 480);
  assert.equal(window.format, 1);
});


test("resolves Java Surface handles through the supplied Android surface bridge", () => {
  const host = createHost();
  const surface = 0x5500n;
  let window;
  window = new AndroidNativeWindowRuntime(host, {
    canvas: createCanvas(),
    surfaceResolver(env, value) {
      assert.equal(env, 0x4400n);
      return value === surface ? window.pointer : 0n;
    }
  });
  host.androidNativeWindowRuntime = window;
  const addresses = new Map([["ANativeWindow_fromSurface", 0xa000n], ["ANativeWindow_release", 0xa008n]]);
  const result = registerAndroidNativeWindowImports(host, addresses);
  assert.deepEqual(result.registered, ["ANativeWindow_fromSurface", "ANativeWindow_release"]);
  assert.equal(invoke(host, addresses, "ANativeWindow_fromSurface", [0x4400n, surface]), window.pointer);
  assert.equal(window.references, 2);
  invoke(host, addresses, "ANativeWindow_release", [window.pointer]);
  assert.equal(window.references, 1);
  assert.equal(invoke(host, addresses, "ANativeWindow_fromSurface", [0x4400n, 0n]), 0n);
  assert.equal(window.references, 1);
});


test("destroys the native window when its final acquired reference is released",()=>{
  const host=createHost();
  const window=new AndroidNativeWindowRuntime(host,{canvas:createCanvas()});
  assert.equal(window.references,1);
  assert.equal(window.release(),0);
  assert.equal(window.references,0);
  assert.equal(window.destroyed,true);
  assert.equal(window.acquire(),-22);
  assert.equal(window.release(),-22);
});

test("returns a null native window when the Java Surface resolver throws",()=>{
  const host=createHost();
  const window=new AndroidNativeWindowRuntime(host,{
    canvas:createCanvas(),
    surfaceResolver(){throw new Error("surface unavailable");}
  });
  assert.equal(window.fromSurface(0x4400n,0x5500n),0n);
  assert.equal(window.references,1);
  assert.equal(window.destroyed,false);
});