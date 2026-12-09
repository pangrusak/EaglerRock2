const KEY_CODES = Object.freeze({
  Escape: 111, Backspace: 67, Tab: 61, Enter: 66, Space: 62,
  ArrowLeft: 21, ArrowUp: 19, ArrowRight: 22, ArrowDown: 20,
  ShiftLeft: 59, ShiftRight: 60, ControlLeft: 113, ControlRight: 114,
  AltLeft: 57, AltRight: 58, MetaLeft: 117, MetaRight: 118,
  Home: 3, End: 123, PageUp: 92, PageDown: 93, Insert: 124, Delete: 112
});
function androidKeyCode(event) {
  if (KEY_CODES[event.code] !== undefined) return KEY_CODES[event.code];
  if (/^Key[A-Z]$/.test(event.code)) return event.code.charCodeAt(3) - 65 + 29;
  if (/^Digit[0-9]$/.test(event.code)) {
    const digit = Number(event.code.slice(5));
    return digit === 0 ? 7 : digit + 7;
  }
  if (/^Numpad[0-9]$/.test(event.code)) {
    const digit = Number(event.code.slice(6));
    return digit === 0 ? 144 : digit + 144;
  }
  const functionKey = /^F([1-9]|1[0-2])$/.exec(event.code);
  if (functionKey) return 131 + Number(functionKey[1]) - 1;
  return 0;
}
function metaState(event) {
  let value = 0;
  if (event.shiftKey) value |= 0x1;
  if (event.altKey) value |= 0x2;
  if (event.ctrlKey) value |= 0x1000;
  if (event.metaKey) value |= 0x10000;
  if (event.code === "ShiftLeft") value |= 0x40;
  if (event.code === "ShiftRight") value |= 0x80;
  if (event.code === "ControlLeft") value |= 0x2000;
  if (event.code === "ControlRight") value |= 0x4000;
  if (event.code === "AltLeft") value |= 0x10;
  if (event.code === "AltRight") value |= 0x20;
  return value;
}
function timestampNs(value) {
  const ms = Number.isFinite(value) && value >= 0 ? value : 0;
  return BigInt(Math.round(ms * 1_000_000));
}

/** Bind browser keyboard and pointer events to the NDK AInputQueue adapter. */
export function bindAndroidInputEvents(runtime, {
  target = globalThis.window ?? null,
  canvas = target,
  preventDefault = true,
  onError = null
} = {}) {
  if (!runtime || typeof runtime.enqueueKey !== "function"
      || typeof runtime.enqueueMotion !== "function") {
    throw new TypeError("An initialized AndroidInputRuntime is required");
  }
  if (!target || typeof target.addEventListener !== "function"
      || typeof target.removeEventListener !== "function") {
    throw new TypeError("A browser event target is required");
  }
  if (onError != null && typeof onError !== "function") {
    throw new TypeError("onError must be a function");
  }
  const activePointers = new Map();
  const downTimes = new Map();
  let disposed = false;
  const report = error => { try { onError?.(error); } catch {} };
  const enqueue = callback => {
    if (disposed) return;
    try { callback(); } catch (error) { report(error); }
  };
  const key = action => event => {
    if (disposed) return;
    const keyCode = androidKeyCode(event);
    if (!keyCode) return;
    if (preventDefault) event.preventDefault?.();
    enqueue(() => runtime.enqueueKey({
      action, keyCode, scanCode: 0, repeatCount: event.repeat ? 1 : 0,
      metaState: metaState(event), eventTimeNs: timestampNs(event.timeStamp),
      downTimeNs: downTimes.get(keyCode) ?? timestampNs(event.timeStamp),
      flags: event.repeat ? 0x80 : 0
    }));
    if (action === 0) downTimes.set(keyCode, timestampNs(event.timeStamp));
    else downTimes.delete(keyCode);
  };
  const point = event => {
    const rect = canvas?.getBoundingClientRect?.();
    const scaleX = rect && rect.width > 0 ? (canvas.width || rect.width) / rect.width : 1;
    const scaleY = rect && rect.height > 0 ? (canvas.height || rect.height) / rect.height : 1;
    return {
      id: Number(event.pointerId ?? 0),
      x: Number(event.clientX ?? 0) - (rect?.left ?? 0),
      y: Number(event.clientY ?? 0) - (rect?.top ?? 0),
      rawX: Number(event.clientX ?? 0),
      rawY: Number(event.clientY ?? 0),
      pressure: Number.isFinite(event.pressure) ? event.pressure : 1,
      size: 1,
      toolType: event.pointerType === "pen" ? 2 : event.pointerType === "mouse" ? 3 : 1,
      axes: {}
    , scaleX, scaleY };
  };
  const motion = actionFor => event => {
    if (disposed) return;
    if (preventDefault) event.preventDefault?.();
    const id = Number(event.pointerId ?? 0);
    const action = actionFor(activePointers.size, id);
    const current = point(event);
    const snapshot = new Map(activePointers);
    if (event.type === "pointerdown") snapshot.set(id, current);
    else if (event.type === "pointerup" || event.type === "pointercancel") snapshot.set(id, current);
    else snapshot.set(id, current);
    const pointers = [...snapshot.values()].map(p => ({
      ...p, x: p.x * p.scaleX, y: p.y * p.scaleY
    }));
    const downTimeNs = downTimes.get("p:" + id) ?? timestampNs(event.timeStamp);
    enqueue(() => runtime.enqueueMotion({
      action, pointers, pointerId: id, eventTimeNs: timestampNs(event.timeStamp),
      downTimeNs, source: event.pointerType === "mouse" ? 0x2002 : 0x1002
    }));
    if (event.type === "pointerdown") {
      activePointers.set(id, current);
      downTimes.set("p:" + id, timestampNs(event.timeStamp));
      try { target.setPointerCapture?.(id); } catch {}
    } else if (event.type === "pointerup" || event.type === "pointercancel") {
      activePointers.delete(id);
      downTimes.delete("p:" + id);
    } else {
      activePointers.set(id, current);
    }
  };
  const pointerDown = motion((count) => count === 0 ? 0 : (5 | (count << 8)));
  const pointerMove = motion(() => 2);
  const pointerUp = motion((count) => count <= 1 ? 1 : (6 | ((count - 1) << 8)));
  const pointerCancel = motion(() => 3);
  const listeners = [
    ["keydown", key(0)], ["keyup", key(1)],
    ["pointerdown", pointerDown], ["pointermove", pointerMove],
    ["pointerup", pointerUp], ["pointercancel", pointerCancel]
  ];
  for (const [name, handler] of listeners) target.addEventListener(name, handler, { passive: false });
  return Object.freeze({
    dispose() {
      if (disposed) return false;
      disposed = true;
      for (const [name, handler] of listeners) target.removeEventListener(name, handler);
      activePointers.clear();
      downTimes.clear();
      return true;
    },
    get activePointers() { return activePointers.size; }
  });
}
