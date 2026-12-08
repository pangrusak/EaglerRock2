import { parsePak, getPakEntry } from "../src/artifact/pak-format.mjs";

const DB_NAME = "eaglerrock-artifacts";
const STORE_NAME = "packages";
const DB_VERSION = 1;

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error("IndexedDB is unavailable"));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "url" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open artifact cache"));
  });
}

async function cacheRead(url) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(url);
      request.onsuccess = () => resolve(request.result?.bytes ?? null);
      request.onerror = () => reject(request.error ?? new Error("Artifact cache read failed"));
    });
  } finally {
    db.close();
  }
}

async function cacheWrite(url, bytes) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({ url, bytes: bytes.slice().buffer, cachedAt: Date.now() });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error ?? new Error("Artifact cache write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Artifact cache write aborted"));
    });
  } finally {
    db.close();
  }
}

async function cacheDelete(url) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(url);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error ?? new Error("Artifact cache delete failed"));
    });
  } finally {
    db.close();
  }
}

/** Load and fully verify a package, preferring a valid persistent offline copy. */
export async function loadPak(url, { fetchImpl = fetch } = {}) {
  let cacheError = null;
  try {
    const cached = await cacheRead(url);
    if (cached) {
      try {
        return { ...(await parsePak(cached)), source: "indexeddb" };
      } catch (error) {
        await cacheDelete(url);
        cacheError = error;
      }
    }
  } catch (error) {
    cacheError = error;
  }

  let response;
  try {
    response = await fetchImpl(url, { cache: "no-cache" });
  } catch (error) {
    if (cacheError) throw new AggregateError([cacheError, error], "No valid cached or network artifact is available");
    throw error;
  }
  if (!response.ok) throw new Error("Artifact request failed: HTTP " + response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const parsed = await parsePak(bytes);
  try {
    await cacheWrite(url, bytes);
  } catch (error) {
    // Storage denial must not prevent a valid network artifact from loading.
    parsed.cacheWarning = error.message;
  }
  return { ...parsed, source: "network" };
}

export { getPakEntry };
