/**
 * Reentrant Java monitor locks shared by all guest Workers.
 *
 * Each monitor owns two 32-bit words in shared guest memory:
 *   owner = guest thread ID (zero means unlocked)
 *   depth = reentrant acquisition count
 *
 * Atomics.wait is used only as a blocking wait primitive. It is legal in a
 * dedicated Worker and rejected on the browser UI thread; contended monitor
 * entry therefore requires guest execution in a dedicated Worker.
 */
export function createBionicJniMonitorManager(host, monitorRegistry, sharedState = null) {
  if (host == null || !(host.memory instanceof WebAssembly.Memory)
      || typeof monitorRegistry?.update !== "function"
      || typeof sharedState?.map !== "function") {
    throw new TypeError("JNI monitor manager requires shared guest memory and a shared registry");
  }

  const lockViews = new Map();
  const heldRegistryFor = id => sharedState.map("monitor-held:" + id);

  const threadId = () => {
    const id = Number(host._activeThreadContext?.threadId
      ?? host._mainThreadContext?.threadId ?? 1);
    if (!Number.isSafeInteger(id) || id < 1 || id > 0x7fffffff) {
      throw new RangeError("Guest thread ID is outside the JNI monitor owner range");
    }
    return id;
  };

  const wordsFor = reference => {
    const key = BigInt(reference);
    let views = lockViews.get(key);
    if (views) return views;
    const address = monitorRegistry.update(key, current => {
      if (current != null && current !== 0n) return current;
      return host.allocateRuntime(8, 8);
    }, 0n);
    const offset = host.guestOffset(BigInt(address));
    views = new Int32Array(host.memory.buffer, offset, 2);
    lockViews.set(key, views);
    return views;
  };

  const track = (id, reference, depth) => {
    const held = heldRegistryFor(id);
    const referenceKey = BigInt(reference).toString();
    const key = "held:" + referenceKey;
    if (depth > 0) {
      if (!held.has(key)) {
        const index = Number(held.get("count") ?? 0);
        held.set("ref:" + index, BigInt(reference));
        held.set("index:" + referenceKey, index);
        held.set("count", index + 1);
      }
      held.set(key, depth);
      return;
    }

    held.delete(key);
    const index = held.get("index:" + referenceKey);
    if (index === undefined) return;
    const count = Number(held.get("count") ?? 0);
    const lastIndex = count - 1;
    if (lastIndex < 0) throw new Error("JNI held-monitor registry count underflow");
    if (index !== lastIndex) {
      const lastReference = held.get("ref:" + lastIndex);
      if (lastReference == null) throw new Error("JNI held-monitor registry is inconsistent");
      const lastKey = BigInt(lastReference).toString();
      held.set("ref:" + index, lastReference);
      held.set("index:" + lastKey, index);
    }
    held.delete("ref:" + lastIndex);
    held.delete("index:" + referenceKey);
    held.set("count", lastIndex);
  };

  const tryEnter = reference => {
    const id = threadId();
    const words = wordsFor(reference);
    const owner = Atomics.load(words, 0);
    if (owner === id) {
      const depth = Atomics.add(words, 1, 1) + 1;
      track(id, reference, depth);
      return true;
    }
    if (owner !== 0) return false;
    if (Atomics.compareExchange(words, 0, 0, id) !== 0) return false;
    Atomics.store(words, 1, 1);
    track(id, reference, 1);
    return true;
  };

  const enter = reference => {
    const id = threadId();
    const words = wordsFor(reference);
    for (;;) {
      const owner = Atomics.load(words, 0);
      if (owner === id) {
        const depth = Atomics.add(words, 1, 1) + 1;
        track(id, reference, depth);
        return;
      }
      if (owner === 0 && Atomics.compareExchange(words, 0, 0, id) === 0) {
        Atomics.store(words, 1, 1);
        track(id, reference, 1);
        return;
      }
      const observed = Atomics.load(words, 0);
      if (observed === 0) continue;
      try {
        Atomics.wait(words, 0, observed, 1000);
      } catch {
        // A synchronous JNI call cannot yield the browser UI thread. Spinning
        // here would freeze the page and prevent the lock owner from making
        // progress, so surface the unsupported execution mode instead.
        throw new Error("Contended JNI monitors require guest execution in a dedicated Worker");
      }
    }
  };

  const exit = reference => {
    const id = threadId();
    const words = wordsFor(reference);
    if (Atomics.load(words, 0) !== id || Atomics.load(words, 1) <= 0) return false;
    const depth = Atomics.sub(words, 1, 1) - 1;
    track(id, reference, depth);
    if (depth === 0) {
      Atomics.store(words, 0, 0);
      Atomics.notify(words, 0, 1);
    }
    return true;
  };

  const releaseAllForThread = (id = threadId()) => {
    if (!Number.isSafeInteger(id) || id < 1 || id > 0x7fffffff) {
      throw new RangeError("Guest thread ID is outside the JNI monitor owner range");
    }
    const held = heldRegistryFor(id);
    let count = Number(held.get("count") ?? 0);
    let released = 0;
    while (count > 0) {
      const index = count - 1;
      const reference = held.get("ref:" + index);
      if (reference == null) throw new Error("JNI held-monitor registry is inconsistent");
      const referenceKey = BigInt(reference).toString();
      const words = wordsFor(reference);
      if (Atomics.load(words, 0) === id) {
        Atomics.store(words, 1, 0);
        Atomics.store(words, 0, 0);
        Atomics.notify(words, 0);
        released++;
      }
      held.delete("held:" + referenceKey);
      held.delete("index:" + referenceKey);
      held.delete("ref:" + index);
      count--;
    }
    held.set("count", 0);
    return released;
  };
  const releaseAllForCurrentThread = () => releaseAllForThread(threadId());

  return { enter, tryEnter, exit, releaseAllForCurrentThread, releaseAllForThread, wordsFor };
}
