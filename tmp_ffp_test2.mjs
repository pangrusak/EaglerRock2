import { createPackagedGuestRuntime } from "file:///C:/Users/sriha.ranimwk/Desktop/eaglerrock2/src/runtime/package-runtime.mjs";

const base = 0x7000000000n;

async function readPkg(p) {
  let url = "http://localhost:8080/payload/" + p;
  let response = await fetch(url);
  if (!response.ok && !p.startsWith("code/")) {
    url = "http://localhost:8080/payload/code/" + p;
    response = await fetch(url);
  }
  if (!response.ok) throw new Error("Fetch failed: " + url + " HTTP " + response.status);
  return new Uint8Array(await response.arrayBuffer());
}

const listFiles = async () => [];

class MockGL {
  constructor() { this.canvas = null; }
  getContextAttributes() { return { alpha: true, depth: true, stencil: true, antialias: true }; }
  getExtension() { return null; }
  getParameter(p) {
    if (p === 0x8B9C) return "Mock WebGL2";
    if (p === 0x1F00) return 0;
    if (p === 0x8B98) return 1024;
    return 0;
  }
  getError() { return 0; }
  viewport() {}
  clearColor() {}
  clear() {}
  swapBuffers() { return true; }
}

class OffscreenCanvas {
  constructor(w, h) {
    this.width = w;
    this.height = h;
    this._gl = new MockGL();
    this._gl.canvas = this;
  }
  getContext(t) {
    if (t === "webgl2") return this._gl;
    return null;
  }
  commit() {}
}

globalThis.OffscreenCanvas = OffscreenCanvas;

console.log("Creating guest runtime...");
const runtime = await createPackagedGuestRuntime({
  readFile: readPkg,
  listFiles,
  canvas: null,
  surfaceWidth: 960,
  surfaceHeight: 540,
  logFileOutput: (level, message) => { if (level <= 2) console.log("[guest]", message); },
  maxGuestDispatches: 10000000,
});

const egl = runtime.androidEglRuntime;
let presentCount = 0;
let firstFramePresented = false;
egl.onPresent = (frame, surface) => {
  presentCount++;
  if (!firstFramePresented) {
    firstFramePresented = true;
    console.log("*** FIRST_FRAME_PRESENTED (present #" + presentCount + ") ***");
  }
};

console.log("Running library constructors...");
await runtime.initialize();
console.log("Library constructors done.");

console.log("Running JNI_OnLoad...");
await runtime.invokeJniOnLoad();
console.log("JNI_OnLoad done.");

console.log("Initializing GameActivity...");
await runtime.initializeGameActivity();
console.log("GameActivity initialized.");

console.log("Launching GameActivity...");
await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true });
console.log("GameActivity launched.");

const gm = runtime.guestMemory;
const enc = new TextEncoder();
const allocStr = (s) => { const bytes = enc.encode(s + "\0"); const p = gm.allocateRuntime(bytes.length, 16, "str"); gm.writeGuest(p, bytes); return p; };
const put64 = (addr, val) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(val)), true); gm.writeGuest(addr, b); };

const internalPath = allocStr("/data/user/0/com.mojang.minecraftpe/files");
const externalPath = allocStr("/storage/emulated/0/Android/data/com.mojang.minecraftpe/files");
const activity = gm.allocateRuntime(0x80, 16, "activity");
put64(activity + 0x20n, internalPath);
put64(activity + 0x28n, externalPath);

const app = gm.allocateRuntime(0x100, 16, "android-app");
put64(app + 0x00n, activity);
put64(app + 0x10n, activity);
put64(app + 0x20n, internalPath);
put64(app + 0x28n, externalPath);

console.log("Running android_main...");
let result = await runtime.runtime.invokeGuest(base + 0x7ba0594n, {
  args: [app],
  threadId: 1n,
  maxDispatches: 10000000,
  yieldOnBudget: true,
});

console.log("android_main result:", JSON.stringify({
  yielded: result.yielded,
  returned: result.returned,
  reason: result.reason,
  x0: result.x0 != null ? result.x0.toString() : null,
  pc: result.pc != null ? "0x" + result.pc.toString(16) : null,
  dispatches: result.dispatches,
  callDepth: result.callDepth,
}));

if (firstFramePresented) {
  console.log("SUCCESS: Native FIRST_FRAME_PRESENTED achieved!");
} else if (result.returned) {
  console.log("android_main returned x0=" + result.x0);
  console.log("FIRST_FRAME_PRESENTED not reached (android_main exited without presenting)");
} else if (result.yielded) {
  console.log("android_main yielded: reason=" + result.reason);
  console.log("FIRST_FRAME_PRESENTED not reached (thread blocked/yielded)");
} else {
  console.log("android_main stopped: reason=" + result.reason);
}
