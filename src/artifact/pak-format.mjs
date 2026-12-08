const MAGIC = new TextEncoder().encode("ERPAK001");
const HEADER_BYTES = 12;
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;

function asBytes(value, label = "entry bytes") {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(label + " must be a byte array");
}

function validatePath(path) {
  if (typeof path !== "string" || path.length === 0 || path.length > 1024
      || path.startsWith("/") || path.includes("\\") || path.includes("\0")) {
    throw new TypeError("Invalid artifact path");
  }
  const parts = path.split("/");
  if (parts.some(part => part === "" || part === "." || part === "..")) {
    throw new TypeError("Artifact paths must be normalized relative paths");
  }
  return path;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error("WebCrypto SHA-256 is required");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * ERPAK001 layout:
 *   8 bytes magic | uint32 LE manifest length | UTF-8 JSON manifest | payload
 * Entry offsets are relative to the beginning of the payload.
 */
export async function encodePak(inputEntries) {
  if (!Array.isArray(inputEntries) || inputEntries.length === 0) {
    throw new TypeError("A .pak must contain at least one file");
  }
  const entries = inputEntries.map(entry => ({
    path: validatePath(entry?.path),
    contentType: entry?.contentType ?? "application/octet-stream",
    bytes: asBytes(entry?.bytes)
  })).sort((a, b) => compareText(a.path, b.path));

  const manifestEntries = [];
  let offset = 0;
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.path)) throw new TypeError("Duplicate artifact path: " + entry.path);
    if (typeof entry.contentType !== "string"
        || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(entry.contentType)) {
      throw new TypeError("Invalid artifact content type: " + entry.path);
    }
    seen.add(entry.path);
    if (!Number.isSafeInteger(offset + entry.bytes.byteLength)) {
      throw new RangeError("Artifact payload exceeds safe integer limits");
    }
    manifestEntries.push({
      path: entry.path,
      contentType: entry.contentType,
      offset,
      size: entry.bytes.byteLength,
      sha256: await sha256(entry.bytes)
    });
    offset += entry.bytes.byteLength;
  }
  const manifest = {
    format: "eaglerrock-pak",
    version: 1,
    payloadBytes: offset,
    entries: manifestEntries
  };
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  if (manifestBytes.byteLength > MAX_MANIFEST_BYTES) {
    throw new RangeError("Artifact manifest exceeds 64 MiB");
  }
  const output = new Uint8Array(HEADER_BYTES + manifestBytes.byteLength + offset);
  output.set(MAGIC, 0);
  new DataView(output.buffer).setUint32(8, manifestBytes.byteLength, true);
  output.set(manifestBytes, HEADER_BYTES);
  let cursor = HEADER_BYTES + manifestBytes.byteLength;
  for (const entry of entries) {
    output.set(entry.bytes, cursor);
    cursor += entry.bytes.byteLength;
  }
  return output;
}

export async function parsePak(input, { verifyEntries = true } = {}) {
  const bytes = asBytes(input, ".pak bytes");
  if (bytes.byteLength < HEADER_BYTES || MAGIC.some((value, index) => bytes[index] !== value)) {
    throw new TypeError("Invalid EaglerRock .pak magic or truncated header");
  }
  const manifestLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .getUint32(8, true);
  if (manifestLength === 0 || manifestLength > MAX_MANIFEST_BYTES
      || HEADER_BYTES + manifestLength > bytes.byteLength) {
    throw new RangeError("Invalid or truncated .pak manifest");
  }
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(HEADER_BYTES, HEADER_BYTES + manifestLength)));
  } catch (error) {
    throw new TypeError("Invalid .pak manifest JSON: " + error.message);
  }
  if (manifest?.format !== "eaglerrock-pak" || manifest.version !== 1
      || !Array.isArray(manifest.entries) || manifest.entries.length === 0
      || !Number.isSafeInteger(manifest.payloadBytes) || manifest.payloadBytes < 0) {
    throw new TypeError("Unsupported or malformed EaglerRock .pak manifest");
  }
  const payloadStart = HEADER_BYTES + manifestLength;
  const payloadLength = bytes.byteLength - payloadStart;
  if (manifest.payloadBytes !== payloadLength) {
    throw new RangeError("Declared .pak payload size does not match file length");
  }
  let expectedOffset = 0;
  let previousPath = null;
  const entries = new Map();
  for (const entry of manifest.entries) {
    validatePath(entry?.path);
    if (previousPath !== null && compareText(previousPath, entry.path) >= 0) {
      throw new TypeError("Artifact entries must be uniquely sorted by path");
    }
    previousPath = entry.path;
    if (!Number.isSafeInteger(entry.offset) || !Number.isSafeInteger(entry.size)
        || entry.offset !== expectedOffset || entry.size < 0
        || entry.offset + entry.size > payloadLength
        || typeof entry.contentType !== "string"
        || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(entry.contentType)
        || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw new RangeError("Invalid .pak entry bounds or digest: " + entry.path);
    }
    const data = bytes.subarray(payloadStart + entry.offset, payloadStart + entry.offset + entry.size);
    if (verifyEntries && await sha256(data) !== entry.sha256) {
      throw new Error("SHA-256 integrity check failed for .pak entry: " + entry.path);
    }
    entries.set(entry.path, { ...entry, bytes: data });
    expectedOffset += entry.size;
  }
  if (expectedOffset !== payloadLength) throw new RangeError("Unindexed bytes at end of .pak payload");
  return { manifest, entries };
}

export function getPakEntry(pak, path) {
  const entry = pak?.entries?.get(path);
  if (!entry) throw new RangeError("Artifact does not contain " + path);
  return entry.bytes;
}
