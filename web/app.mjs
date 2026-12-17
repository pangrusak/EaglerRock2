import { createPackagedGuestRuntime } from "/src/runtime/package-runtime.mjs";
globalThis.__LC_ALLOC_SITES = true;

const state = document.querySelector("#state");
const canvas = document.querySelector("#game");
const base = 0x7000000000n;

let firstFramePresented = false;

function log(msg) {
  console.log("[web]", msg);
  state.textContent = msg;
}

async function readPkg(p) {
  let url = "/payload/" + p;
  let response = await fetch(url);
  if (!response.ok && !p.startsWith("code/")) {
    const fallback = "/payload/code/" + p;
    const r2 = await fetch(fallback);
    if (r2.ok) { response = r2; url = fallback; }
  }
  if (!response.ok) {
    const err = new Error("Fetch failed: " + url + " HTTP " + response.status);
    if (response.status === 404) err.code = "ENOENT";
    throw err;
  }
  return new Uint8Array(await response.arrayBuffer());
}

const listFiles = async () => [];

async function main() {
  log("Creating guest runtime…");
  const runtime = await createPackagedGuestRuntime({
    readFile: readPkg,
    listFiles,
    canvas,
    surfaceWidth: 960,
    surfaceHeight: 540,
    logFileOutput: (level, message) => console.log("[guest]", message),
    maxGuestDispatches: 10000000,
    maximumCachedBatches: 80,
  });

  // Hook EGL onPresent to detect FIRST_FRAME_PRESENTED from the game's render loop.
  const egl = runtime.androidEglRuntime;
  let presentCount = 0;
  egl.onPresent = (frame, surface) => {
    presentCount++;
    if (!firstFramePresented) {
      firstFramePresented = true;
      log("FIRST_FRAME_PRESENTED (present #" + presentCount + ")");
    }
  };

  globalThis.__runtime = runtime;
  log("Runtime created. stats: " + JSON.stringify(runtime.stats()));
  if (new URLSearchParams(globalThis.location?.search ?? "").has("trace")) {
    const G3 = 0x70141798e8n;
    const Q = (ctx, a) => { try { const b = ctx.readGuest(a, 8); return "0x" + new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true).toString(16); } catch (e) { return "?"; } };
    let helperHits = 0;
    const watch = (addr, label, cond) => runtime.runtime.registerFunctionOverride(BigInt(addr), (ctx) => {
      if (!cond || cond(ctx)) log("[watch " + label + "] x0=0x" + ctx.getX(0).toString(16) + " x1=0x" + ctx.getX(1).toString(16) + " x2=0x" + ctx.getX(2).toString(16) + " lr=0x" + ctx.getX(30).toString(16) + " sp=0x" + ctx.getSp().toString(16) + " g1=" + Q(ctx, 0x70141798d8n) + " d8=" + Q(ctx, 0x70141798d8n) + " e8=" + Q(ctx, G3));
      return { continue: true };
    });
    watch(0x700b520bb8n, "ctor", () => true);
    watch(0x700b520cf0n, "setter", () => true);
    watch(0x700c72fbe0n, "helper", (ctx) => ctx.getX(0) === 0n || (helperHits++ < 5));
    watch(0x7008cba530n, "frag530", () => true);
    watch(0x7008cba558n, "frag558", () => true);
  }
  log("Running library constructors…");
  await runtime.initialize();
  log("Library constructors done.");

  let throwLogs = 0, termLogs = 0;
  // libc++_shared.so is loaded at 0x70155c4000; __cxa_throw is at +0xb8088.
  // It lives inside a translated batch, so intercept it as a function override.
  runtime.runtime.registerFunctionOverride(0x701567c088n, async (ctx) => {
    const ti = ctx.getX(1);
    let name = "?";
    try {
      const b = ctx.readGuest(ti + 8n, 8);
      const p = new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
      name = ctx.readCString(p, 128);
    } catch (e) { name = "?(" + e.message + ")"; }
    if (throwLogs++ < 3) {
      let fp = ctx.getX(29);
      let fchain = " fp=0x" + fp.toString(16);
      const dv = (a) => { const b = ctx.readGuest(a, 8); return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true); };
      try {
        for (let i = 0; i < 20 && fp >= 0x7000000000n && fp < 0x7040000000n; i++) {
          const prev = dv(fp), lr = dv(fp + 8n);
          fchain += " <" + lr.toString(16);
          if (prev <= fp) break;
          fp = prev;
        }
      } catch (e) { fchain += " fpErr=" + e.message; }
      log("[cxa_throw] typeinfo=0x" + ti.toString(16) + " name=" + JSON.stringify(name) + " lr=0x" + ctx.getX(30).toString(16) + fchain);
    }
    ctx.setX(0, 0n);
    return { unwind: true, frames: 3 };
  });
  runtime.runtime.registerFunctionOverride(0x7015660ee0n, async (ctx) => {
    if (termLogs++ > 2) return { unwind: true, frames: 4 };
    const H = (v) => "0x" + BigInt(v).toString(16);
    let extra = " x0=" + H(ctx.getX(0)) + " x1=" + H(ctx.getX(1)) + " x2=" + H(ctx.getX(2)) + " x3=" + H(ctx.getX(3)) + " sp=" + H(ctx.getSp());
    try { extra += " x1str=" + JSON.stringify(ctx.readCString(ctx.getX(1), 120)); } catch {}
    try { extra += " x3str=" + JSON.stringify(ctx.readCString(ctx.getX(3), 200)); } catch {}
    try {
      const U64 = (a) => { const b = ctx.readGuest(a, 8); return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true); };
      const T = (a) => {
        try {
          const vt = U64(a), ti = U64(vt - 8n), np = U64(ti + 8n);
          return H(vt) + ":" + JSON.stringify(ctx.readCString(np, 120));
        } catch (e) { return "?(" + e.message + ")"; }
      };
      for (const r of [0, 19, 20, 21, 22]) {
        const v = ctx.getX(r);
        extra += " x" + r + "=" + H(v);
        if (v >= 0x7000000000n && v < 0x7040000000n) {
          try { extra += "{vt=" + T(v) + ",w70=" + H(U64(v + 0x70n)) + ",w78=" + H(U64(v + 0x78n)) + ",w80=" + H(U64(v + 0x80n)) + "}"; } catch (e) { extra += "{rdErr}"; }
        }
      }
      let fp = ctx.getX(29);
      for (let i = 0; i < 10 && fp; i++) {
        const prev = U64(fp), lr = U64(fp + 8n);
        extra += " fp" + i + "[" + H(fp) + "]=" + H(prev) + "/" + H(lr);
        if (prev <= fp || prev > 0x7040000000n) break;
        fp = prev;
      }
    } catch (e) { extra += " fpErr=" + e.message; }
    log("[std::terminate] lr=0x" + ctx.getX(30).toString(16) + extra);
    return { unwind: true, frames: 4 };
  });
  runtime.runtime.registerFunctionOverride(0x7015660998n, async (ctx) => {
    if (termLogs++ < 6) log("[terminate-handler] lr=0x" + ctx.getX(30).toString(16) + " x19=0x" + ctx.getX(19).toString(16));
    return { unwind: true, frames: 2 };
  });

  log("Running JNI_OnLoad…");
  await runtime.invokeJniOnLoad();
  log("JNI_OnLoad done. state=" + runtime.jniOnLoadState);

  log("Initializing GameActivity…");
  await runtime.initializeGameActivity();
  log("GameActivity initialized.");

  log("Launching GameActivity…");
  await runtime.launchGameActivity({ width: 960, height: 540, format: 1, focused: true, options: { emulateAppCommands: false } });
  log("GameActivity launched.");

  // GameActivity's worker thread (spawned by the native glue) runs android_main
  // itself; drive it through the scheduler instead of invoking a second copy.
  log("Running android_main in GameActivity worker via scheduler…");
  let pump = 0;
  while (!firstFramePresented) {
    const sched = await runtime.runScheduler({ timeSlice: 5000, maxTotalDispatches: 250000, onDispatch: (ev) => {
      if (ev.type === "bad-pc-resync" || ev.type === "unmapped-pc") {
        let where = "?";
        try {
          const pc = BigInt(ev.pc);
          const m = runtime.guestMemory.mappings.find(x => pc >= x.guestStart && pc < x.guestEnd);
          where = m ? m.name + " [" + "0x" + m.guestStart.toString(16) + "+0x" + m.size.toString(16) + "]" : "none";
        } catch (e) { where = "err " + e.message; }
        if (!globalThis.__badPcLogged) globalThis.__badPcLogged = new Set();
        const key = ev.type + ":" + String(ev.pc);
        if (!globalThis.__badPcLogged.has(key)) {
          globalThis.__badPcLogged.add(key);
          log("[dispdiag] " + ev.type + " pc=0x" + BigInt(ev.pc).toString(16) + " map=" + where
            + " x0=0x" + BigInt(ev.x0 ?? 0n).toString(16) + " x1=0x" + BigInt(ev.x1 ?? 0n).toString(16)
            + " x2=0x" + BigInt(ev.x2 ?? 0n).toString(16) + " x19=0x" + BigInt(ev.x19 ?? 0n).toString(16)
            + " lr=0x" + BigInt(ev.lr ?? 0n).toString(16) + " sp=0x" + BigInt(ev.sp ?? 0n).toString(16));
          try {
            const m = runtime.guestMemory.mappings.find(x => BigInt(ev.pc) >= x.guestStart && BigInt(ev.pc) < x.guestEnd);
            if (m?.allocSite) log("[dispdiag] allocSite " + String(m.allocSite).split("\n").slice(0, 7).join(" | "));
          } catch (e) { log("[dispdiag] site err " + e.message); }
          try {
            const x1 = BigInt(ev.x1 ?? 0n);
            if (x1 > 0x1000n) {
              const b = runtime.guestMemory.readGuest(x1, 0x20);
              const w = new DataView(b.buffer, b.byteOffset, 0x20);
              log("[dispdiag] x1 mem " + Array.from({length:4}, (_, i) => "0x" + w.getBigUint64(i*8, true).toString(16)).join(" "));
            }
          } catch (e) { log("[dispdiag] x1mem err " + e.message); }
        }
      }
    } });
    pump++;
    if (pump <= 20 || pump % 5 === 0) log("Scheduler #" + pump + ": totalDispatches=" + sched.totalDispatches + " threadsRemaining=" + sched.threadsRemaining + " frames=" + presentCount);
    if (sched.totalDispatches === 0 && sched.threadsRemaining === 0) break;
    if (typeof globalThis.gc === "function" && pump % 2 === 0) {
      try { globalThis.gc(); } catch {}
    }
    await new Promise(r => setTimeout(r, 0));
  }

  if (firstFramePresented) {
    log("SUCCESS: Native FIRST_FRAME_PRESENTED achieved from game render loop");
  } else {
    log("FIRST_FRAME_PRESENTED not reached (threads exhausted after " + pump + " scheduler slices)");
  }
}

main().catch((error) => {
  console.error("Fatal:", error);
  state.textContent = "Fatal error: " + (error?.message ?? error);
});
