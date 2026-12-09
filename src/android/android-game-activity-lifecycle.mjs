/**
 * Connect browser page/window lifecycle events to Android GameActivity callbacks.
 *
 * Browser events can arrive faster than async JNI guest calls complete. This
 * bridge serializes them and recreates the Java Surface after a BFCache restore.
 */
export function bindAndroidGameActivityLifecycle(runtime, {
  window = globalThis.window,
  document = globalThis.document,
  canvas = null,
  getSurfaceSize = null,
  format = 4,
  initialFocused = true,
  onError = null
} = {}) {
  const requiredMethods = [
    "onStartAsync", "onResumeAsync", "onPauseAsync", "onStopAsync",
    "onWindowFocusChangedAsync", "onSurfaceCreatedAsync", "onSurfaceDestroyedAsync"
  ];
  if (runtime == null || requiredMethods.some(name => typeof runtime[name] !== "function")) {
    throw new TypeError("A GameActivity runtime with asynchronous lifecycle methods is required");
  }
  if (window == null || typeof window.addEventListener !== "function"
      || typeof window.removeEventListener !== "function"
      || document == null || typeof document.addEventListener !== "function"
      || typeof document.removeEventListener !== "function") {
    throw new TypeError("Browser window and document event targets are required");
  }
  if (getSurfaceSize != null && typeof getSurfaceSize !== "function") {
    throw new TypeError("getSurfaceSize must be a function");
  }
  if (!Number.isSafeInteger(format) || format < 0) {
    throw new RangeError("Surface format must be a non-negative integer");
  }
  if (onError != null && typeof onError !== "function") {
    throw new TypeError("onError must be a function");
  }

  let hidden = Boolean(document.hidden);
  let pageHidden = false;
  let focused = Boolean(initialFocused);
  let paused = false;
  let stopped = false;
  let disposed = false;
  let queue = Promise.resolve();

  const report = (event, error) => {
    try { onError?.(event, error); } catch {}
  };
  const enqueue = (event, callback) => {
    const operation = queue.then(async () => {
      if (!disposed) await callback();
    });
    queue = operation.catch(error => report(event, error));
    return queue;
  };
  const setFocus = async value => {
    if (focused === value) return;
    await runtime.onWindowFocusChangedAsync(value);
    focused = value;
  };
  const pause = async () => {
    if (paused) return;
    await runtime.onPauseAsync();
    paused = true;
  };
  const resume = async () => {
    if (!paused || stopped || pageHidden || hidden) return;
    await runtime.onResumeAsync();
    paused = false;
  };
  const start = async () => {
    if (!stopped) return;
    await runtime.onStartAsync();
    stopped = false;
  };
  const stop = async () => {
    if (stopped) return;
    await runtime.onStopAsync();
    stopped = true;
  };
  const destroySurface = async () => {
    if (runtime.surface == null) return;
    await runtime.onSurfaceDestroyedAsync();
  };
  const createSurface = async () => {
    if (runtime.surface != null) return;
    const size = typeof getSurfaceSize === "function"
      ? getSurfaceSize() : { width: canvas?.width, height: canvas?.height };
    if (!Number.isSafeInteger(size?.width) || size.width <= 0
        || !Number.isSafeInteger(size?.height) || size.height <= 0) {
      throw new RangeError("Cannot recreate GameActivity Surface without positive canvas dimensions");
    }
    await runtime.onSurfaceCreatedAsync({ width: size.width, height: size.height, format });
  };

  const onFocus = () => enqueue("focus", async () => {
    if (!hidden && !pageHidden) await setFocus(true);
  });
  const onBlur = () => enqueue("blur", async () => setFocus(false));
  const onVisibilityChange = () => {
    const nextHidden = Boolean(document.hidden);
    hidden = nextHidden;
    enqueue("visibilitychange", async () => {
      if (pageHidden) return;
      if (nextHidden) {
        await setFocus(false);
        await pause();
      } else {
        await resume();
        await setFocus(Boolean(document.hasFocus?.() ?? true));
      }
    });
  };
  const onPageHide = () => {
    if (pageHidden) return;
    pageHidden = true;
    enqueue("pagehide", async () => {
      // Continue teardown even if one callback fails; pagehide is the last
      // reliable opportunity to tell the guest that its surface is going away.
      try { await setFocus(false); } catch (error) { report("pagehide:focus", error); }
      try { await pause(); } catch (error) { report("pagehide:pause", error); }
      try { await stop(); } catch (error) { report("pagehide:stop", error); }
      try { await destroySurface(); } catch (error) { report("pagehide:surface", error); }
    });
  };
  const onPageShow = () => {
    pageHidden = false;
    hidden = Boolean(document.hidden);
    const nextFocused = Boolean(document.hasFocus?.() ?? true);
    enqueue("pageshow", async () => {
      await start();
      await resume();
      await createSurface();
      if (!hidden) await setFocus(nextFocused);
    });
  };

  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  document.addEventListener("visibilitychange", onVisibilityChange);

  if (hidden) enqueue("initial-visibility", async () => {
    await setFocus(false);
    await pause();
  });
  else if (!focused) enqueue("initial-focus", async () => setFocus(false));

  return {
    flush() { return queue; },
    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    },
    get state() {
      return { hidden, pageHidden, focused, paused, stopped, surfaceAvailable: runtime.surface != null };
    }
  };
}
