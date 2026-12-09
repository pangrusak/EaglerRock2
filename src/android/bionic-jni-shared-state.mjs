const SLOT_BYTES = 256;
const SLOT_COUNT = 65_536;
const HEADER_BYTES = 16;
const KEY_BYTES = 124;
const VALUE_BYTES = SLOT_BYTES - 4 - KEY_BYTES;
const TABLE_BYTES = SLOT_BYTES * SLOT_COUNT;
const DEFAULT_BYTES = TABLE_BYTES + 16 * 1024 * 1024;
const TOMBSTONE = 0xffff;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function hashBytes(bytes) {
  let hash = 2166136261;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function typedArrayConstructor(name) {
  const constructors = {
    Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
    Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array
  };
  return constructors[name];
}

/**
 * A small synchronous registry shared by all EaglerRock Workers.
 * Values are stored in SharedArrayBuffer memory, not copied between workers.
 */
export function createBionicJniSharedState({ buffer = null } = {}) {
  const sharedBuffer = buffer ?? new SharedArrayBuffer(DEFAULT_BYTES);
  if (!(sharedBuffer instanceof SharedArrayBuffer) || sharedBuffer.byteLength < DEFAULT_BYTES) {
    throw new TypeError("JNI shared state must be a sufficiently large SharedArrayBuffer");
  }
  const control = new Int32Array(sharedBuffer, 0, 4);
  const bytes = new Uint8Array(sharedBuffer);
  const view = new DataView(sharedBuffer);
  const dataStart = HEADER_BYTES + TABLE_BYTES;
  const dataLimit = sharedBuffer.byteLength;
  const encoderForValues = new TextEncoder();

  const withLock = callback => {
    while (Atomics.compareExchange(control, 0, 0, 1) !== 0) {
      // Synchronous JNI calls also run on the browser UI thread, where Atomics.wait is forbidden.
    }
    try {
      return callback();
    } finally {
      Atomics.store(control, 0, 0);
      Atomics.notify(control, 0, 1);
    }
  };

  const encodeValue = value => {
    if (typeof value === "bigint") return { $bigint: value.toString() };
    if (typeof value === "undefined") return { $undefined: true };
    if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) {
      return { $number: Number.isNaN(value) ? "NaN" : value === Infinity ? "Infinity"
        : value === -Infinity ? "-Infinity" : "-0" };
    }
    if (value instanceof SharedMap) return { $sharedMap: value.name };
    if (value instanceof Map) throw new TypeError("JNI shared values must use a shared map for nested map state");
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      let offset;
      const byteLength = value.byteLength;
      const current = Atomics.load(control, 1) >>> 0;
      const aligned = (current + 7) & ~7;
      if (dataStart + aligned + byteLength > dataLimit) {
        throw new RangeError("JNI shared array storage is full");
      }
      offset = dataStart + aligned;
      Atomics.store(control, 1, aligned + byteLength);
      new Uint8Array(sharedBuffer, offset, byteLength).set(
        new Uint8Array(value.buffer, value.byteOffset, byteLength));
      return { $sharedTypedArray: value.constructor.name, offset, length: value.length };
    }
    if (Array.isArray(value)) return value.map(encodeValue);
    if (value && typeof value === "object") {
      const result = {};
      for (const [key, entry] of Object.entries(value)) result[key] = encodeValue(entry);
      return result;
    }
    return value;
  };

  const decodeValue = value => {
    if (Array.isArray(value)) return value.map(decodeValue);
    if (value && typeof value === "object") {
      if (typeof value.$bigint === "string") return BigInt(value.$bigint);
      if (value.$undefined === true) return undefined;
      if (typeof value.$number === "string") return value.$number === "NaN" ? NaN
        : value.$number === "Infinity" ? Infinity : value.$number === "-Infinity" ? -Infinity : -0;
      if (typeof value.$sharedMap === "string") return new SharedMap(value.$sharedMap);
      if (typeof value.$sharedTypedArray === "string") {
        const Constructor = typedArrayConstructor(value.$sharedTypedArray);
        if (!Constructor) throw new TypeError("Unknown shared JNI array type");
        return new Constructor(sharedBuffer, value.offset, value.length);
      }
      const result = {};
      for (const [key, entry] of Object.entries(value)) result[key] = decodeValue(entry);
      return result;
    }
    return value;
  };

  const keyBytesFor = key => encoder.encode(String(key));
  const locate = (keyBytes, create) => {
    if (keyBytes.length === 0 || keyBytes.length > KEY_BYTES) {
      throw new RangeError("JNI shared registry key is outside its supported size");
    }
    const start = hashBytes(keyBytes) % SLOT_COUNT;
    let firstTombstone = -1;
    for (let probe = 0; probe < SLOT_COUNT; probe++) {
      const slot = (start + probe) % SLOT_COUNT;
      const offset = HEADER_BYTES + slot * SLOT_BYTES;
      const keyLength = view.getUint16(offset, true);
      if (keyLength === 0) return create ? (firstTombstone >= 0 ? firstTombstone : slot) : -1;
      if (keyLength === TOMBSTONE) {
        if (firstTombstone < 0) firstTombstone = slot;
        continue;
      }
      if (keyLength === keyBytes.length) {
        let equal = true;
        for (let i = 0; i < keyLength; i++) {
          if (bytes[offset + 4 + i] !== keyBytes[i]) { equal = false; break; }
        }
        if (equal) return slot;
      }
    }
    if (create && firstTombstone >= 0) return firstTombstone;
    if (!create) return -1;
    throw new RangeError("JNI shared registry has no free entries");
  };

  const readAt = slot => {
    if (slot < 0) return undefined;
    const offset = HEADER_BYTES + slot * SLOT_BYTES;
    const keyLength = view.getUint16(offset, true);
    if (keyLength === 0 || keyLength === TOMBSTONE) return undefined;
    const valueLength = view.getUint16(offset + 2, true);
    const encoded = decoder.decode(bytes.subarray(offset + 4 + KEY_BYTES,
      offset + 4 + KEY_BYTES + valueLength));
    let parsed = JSON.parse(encoded);
    if (parsed && Number.isSafeInteger(parsed.$sharedJsonOffset)
        && Number.isSafeInteger(parsed.$sharedJsonLength)) {
      const start = parsed.$sharedJsonOffset;
      const end = start + parsed.$sharedJsonLength;
      if (start < dataStart || end > dataLimit || end < start) {
        throw new RangeError("Invalid large JNI shared value descriptor");
      }
      parsed = JSON.parse(decoder.decode(bytes.subarray(start, end)));
    }
    return decodeValue(parsed);
  };

  const writeAt = (slot, keyBytes, value) => {
    let encoded = encoderForValues.encode(JSON.stringify(encodeValue(value)));
    if (encoded.length > VALUE_BYTES) {
      const current = Atomics.load(control, 1) >>> 0;
      const aligned = (current + 7) & ~7;
      if (dataStart + aligned + encoded.length > dataLimit) {
        throw new RangeError("JNI shared value storage is full");
      }
      const largeOffset = dataStart + aligned;
      Atomics.store(control, 1, aligned + encoded.length);
      bytes.set(encoded, largeOffset);
      encoded = encoderForValues.encode(JSON.stringify({
        $sharedJsonOffset: largeOffset, $sharedJsonLength: encoded.length
      }));
    }
    const offset = HEADER_BYTES + slot * SLOT_BYTES;
    view.setUint16(offset, keyBytes.length, true);
    view.setUint16(offset + 2, encoded.length, true);
    bytes.fill(0, offset + 4, offset + SLOT_BYTES);
    bytes.set(keyBytes, offset + 4);
    bytes.set(encoded, offset + 4 + KEY_BYTES);
  };

  class SharedMap {
    constructor(name) {
      this.name = String(name);
    }
    #key(key) { return keyBytesFor(this.name + "|" + typeof key + ":" + String(key)); }
    get(key) {
      return withLock(() => readAt(locate(this.#key(key), false)));
    }
    has(key) {
      return withLock(() => locate(this.#key(key), false) >= 0);
    }
    set(key, value) {
      const encodedKey = this.#key(key);
      return withLock(() => {
        const slot = locate(encodedKey, true);
        writeAt(slot, encodedKey, value);
        return this;
      });
    }
    delete(key) {
      const encodedKey = this.#key(key);
      return withLock(() => {
        const slot = locate(encodedKey, false);
        if (slot < 0) return false;
        const offset = HEADER_BYTES + slot * SLOT_BYTES;
        view.setUint16(offset, TOMBSTONE, true);
        view.setUint16(offset + 2, 0, true);
        return true;
      });
    }
    update(key, updater, initialValue = 0) {
      const encodedKey = this.#key(key);
      return withLock(() => {
        let slot = locate(encodedKey, false);
        const current = slot < 0 ? initialValue : readAt(slot);
        const next = updater(current);
        if (slot < 0) slot = locate(encodedKey, true);
        writeAt(slot, encodedKey, next);
        return next;
      });
    }
    *entries() {
      const prefix = encoder.encode(this.name + "|");
      const found = withLock(() => {
        const result = [];
        for (let slot = 0; slot < SLOT_COUNT; slot++) {
          const offset = HEADER_BYTES + slot * SLOT_BYTES;
          const length = view.getUint16(offset, true);
          if (length === 0 || length === TOMBSTONE || length < prefix.length) continue;
          let match = true;
          for (let i = 0; i < prefix.length; i++) {
            if (bytes[offset + 4 + i] !== prefix[i]) { match = false; break; }
          }
          if (!match) continue;
          const fullKey = decoder.decode(bytes.subarray(offset + 4, offset + 4 + length));
          const split = fullKey.indexOf("|");
          const typedKey = fullKey.slice(split + 1);
          const colon = typedKey.indexOf(":");
          const type = typedKey.slice(0, colon);
          const raw = typedKey.slice(colon + 1);
          const key = type === "bigint" ? BigInt(raw)
            : type === "number" ? Number(raw) : raw;
          result.push([key, readAt(slot)]);
        }
        return result;
      });
      yield* found;
    }
    *values() { for (const [, value] of this.entries()) yield value; }
    [Symbol.iterator]() { return this.entries(); }
  }

  return {
    buffer: sharedBuffer,
    map(name) { return new SharedMap(name); },
    createView(name) { return new SharedMap(name); }
  };
}

export function attachBionicJniSharedState(buffer) {
  return createBionicJniSharedState({ buffer });
}
