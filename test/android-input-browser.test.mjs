import test from "node:test";
import assert from "node:assert/strict";
import { bindAndroidInputEvents } from "../src/android/android-input-browser.mjs";

function targetFixture() {
  const listeners = new Map();
  return {
    width: 400, height: 200,
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }),
    addEventListener(name, handler) { listeners.set(name, handler); },
    removeEventListener(name, handler) { if (listeners.get(name) === handler) listeners.delete(name); },
    dispatch(name, event) { listeners.get(name)?.({ preventDefault() {}, timeStamp: 12, ...event, type: name }); },
    listeners
  };
}

test("maps browser keyboard events into Android key actions and modifier state", () => {
  const target = targetFixture(), keys = [];
  const binding = bindAndroidInputEvents({
    enqueueKey: event => keys.push(event),
    enqueueMotion() {}
  }, { target, canvas: target });
  target.dispatch("keydown", { code: "KeyA", shiftKey: true, repeat: false });
  target.dispatch("keyup", { code: "KeyA", shiftKey: false });
  assert.equal(keys.length, 2);
  assert.equal(keys[0].keyCode, 29);
  assert.equal(keys[0].action, 0);
  assert.equal(keys[0].metaState & 1, 1);
  assert.equal(keys[1].action, 1);
  binding.dispose();
  assert.equal(target.listeners.size, 0);
});

test("maps pointer coordinates into canvas pixels and tracks pointer lifecycle", () => {
  const target = targetFixture(), motions = [];
  const binding = bindAndroidInputEvents({
    enqueueKey() {},
    enqueueMotion: event => motions.push(event)
  }, { target, canvas: target });
  target.dispatch("pointerdown", { pointerId: 4, clientX: 60, clientY: 70, pressure: 0.5, pointerType: "touch" });
  target.dispatch("pointermove", { pointerId: 4, clientX: 80, clientY: 90, pressure: 0.75, pointerType: "touch" });
  target.dispatch("pointerup", { pointerId: 4, clientX: 80, clientY: 90, pressure: 0, pointerType: "touch" });
  assert.equal(motions.length, 3);
  assert.equal(motions[0].action, 0);
  assert.equal(motions[0].pointers[0].x, 100);
  assert.equal(motions[0].pointers[0].y, 100);
  assert.equal(motions[1].action, 2);
  assert.equal(motions[2].action, 1);
  assert.equal(binding.activePointers, 0);
  binding.dispose();
});
