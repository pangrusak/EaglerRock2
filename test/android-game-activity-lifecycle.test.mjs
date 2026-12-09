import test from "node:test";
import assert from "node:assert/strict";
import { bindAndroidGameActivityLifecycle } from "../src/android/android-game-activity-lifecycle.mjs";

class FakeEventTarget {
  listeners = new Map();
  addEventListener(type, listener) {
    const entries = this.listeners.get(type) ?? new Set();
    entries.add(listener);
    this.listeners.set(type, entries);
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  dispatch(type) { for (const listener of this.listeners.get(type) ?? []) listener({ type }); }
  listenerCount(type) { return this.listeners.get(type)?.size ?? 0; }
}

function makeRuntime(calls = []) {
  return {
    surface: 1n,
    async onStartAsync() { calls.push("start"); },
    async onResumeAsync() { calls.push("resume"); },
    async onPauseAsync() { calls.push("pause"); },
    async onStopAsync() { calls.push("stop"); },
    async onWindowFocusChangedAsync(value) { calls.push(value ? "focus" : "blur"); },
    async onSurfaceCreatedAsync(options) {
      calls.push(["surface-created", options.width, options.height, options.format]);
      this.surface = 2n;
    },
    async onSurfaceDestroyedAsync() { calls.push("surface-destroyed"); this.surface = null; }
  };
}

function makeBrowser({ hidden = false, focused = true } = {}) {
  const window = new FakeEventTarget();
  const document = new FakeEventTarget();
  document.hidden = hidden;
  document.hasFocus = () => focused;
  return { window, document };
}

test("serializes visibility and focus changes without duplicate pause/resume callbacks", async () => {
  const calls = [];
  const runtime = makeRuntime(calls);
  const browser = makeBrowser();
  const binding = bindAndroidGameActivityLifecycle(runtime, browser);

  browser.document.hidden = true;
  browser.document.dispatch("visibilitychange");
  browser.window.dispatch("blur");
  browser.document.hidden = false;
  browser.document.dispatch("visibilitychange");
  browser.window.dispatch("focus");
  await binding.flush();

  assert.deepEqual(calls, ["blur", "pause", "resume", "focus"]);
  assert.deepEqual(binding.state, {
    hidden: false, pageHidden: false, focused: true,
    paused: false, stopped: false, surfaceAvailable: true
  });
  binding.dispose();
});

test("waits for an in-flight JNI lifecycle callback before pagehide teardown", async () => {
  const calls = [];
  const runtime = makeRuntime(calls);
  let finishPause;
  runtime.onPauseAsync = async () => {
    calls.push("pause-start");
    await new Promise(resolve => { finishPause = resolve; });
    calls.push("pause-finish");
  };
  const browser = makeBrowser();
  const binding = bindAndroidGameActivityLifecycle(runtime, browser);

  browser.document.hidden = true;
  browser.document.dispatch("visibilitychange");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(calls[0], "blur");
  assert.equal(calls[1], "pause-start");
  browser.window.dispatch("pagehide");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);

  finishPause();
  await binding.flush();
  assert.deepEqual(calls, ["blur", "pause-start", "pause-finish", "stop", "surface-destroyed"]);
  binding.dispose();
});

test("pagehide stops GameActivity and releases the Surface; pageshow restarts it", async () => {
  const calls = [];
  const runtime = makeRuntime(calls);
  const browser = makeBrowser();
  const binding = bindAndroidGameActivityLifecycle(runtime, {
    ...browser,
    canvas: { width: 1280, height: 720 }
  });

  browser.window.dispatch("pagehide");
  await binding.flush();
  assert.deepEqual(calls, ["blur", "pause", "stop", "surface-destroyed"]);
  assert.equal(runtime.surface, null);
  assert.deepEqual(binding.state, {
    hidden: false, pageHidden: true, focused: false,
    paused: true, stopped: true, surfaceAvailable: false
  });

  browser.window.dispatch("pageshow");
  await binding.flush();
  assert.deepEqual(calls.slice(4), [
    "start", "resume", ["surface-created", 1280, 720, 4], "focus"
  ]);
  assert.deepEqual(binding.state, {
    hidden: false, pageHidden: false, focused: true,
    paused: false, stopped: false, surfaceAvailable: true
  });
  binding.dispose();
});

test("continues pagehide teardown after a failed native pause callback", async () => {
  const calls = [];
  const runtime = makeRuntime(calls);
  runtime.onPauseAsync = async () => { calls.push("pause"); throw new Error("pause failed"); };
  const browser = makeBrowser();
  const errors = [];
  const binding = bindAndroidGameActivityLifecycle(runtime, {
    ...browser,
    onError: (event, error) => errors.push([event, error.message])
  });

  browser.window.dispatch("pagehide");
  await binding.flush();
  assert.deepEqual(calls, ["blur", "pause", "stop", "surface-destroyed"]);
  assert.deepEqual(errors, [["pagehide:pause", "pause failed"]]);
  assert.equal(runtime.surface, null);
  binding.dispose();
});

test("dispose detaches browser events and prevents queued callbacks", async () => {
  const calls = [];
  const runtime = makeRuntime(calls);
  const browser = makeBrowser();
  const binding = bindAndroidGameActivityLifecycle(runtime, browser);
  binding.dispose();
  browser.window.dispatch("pagehide");
  browser.document.hidden = true;
  browser.document.dispatch("visibilitychange");
  await binding.flush();

  assert.deepEqual(calls, []);
  assert.equal(browser.window.listenerCount("pagehide"), 0);
  assert.equal(browser.window.listenerCount("pageshow"), 0);
  assert.equal(browser.document.listenerCount("visibilitychange"), 0);
});

test("validates browser targets and reports invalid dimensions on Surface restore", async () => {
  assert.throws(() => bindAndroidGameActivityLifecycle({}), /GameActivity runtime/);
  const runtime = makeRuntime();
  const browser = makeBrowser();
  assert.throws(() => bindAndroidGameActivityLifecycle(runtime, {
    ...browser, getSurfaceSize: true
  }), /getSurfaceSize/);

  const errors = [];
  const binding = bindAndroidGameActivityLifecycle(runtime, {
    ...browser,
    canvas: { width: 0, height: 720 },
    onError: (event, error) => errors.push([event, error.message])
  });
  browser.window.dispatch("pagehide");
  await binding.flush();
  browser.window.dispatch("pageshow");
  await binding.flush();
  assert.deepEqual(errors, [["pageshow", "Cannot recreate GameActivity Surface without positive canvas dimensions"]]);
  assert.equal(runtime.surface, null);
  binding.dispose();
});
