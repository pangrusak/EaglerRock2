export function normalizeOpfsPath(value) {
  if (typeof value !== "string" || value.includes("\0") || value.includes("\\")) {
    throw new TypeError("Invalid OPFS path");
  }
  const parts = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) throw new RangeError("OPFS path escapes its root");
      parts.pop();
    } else parts.push(part);
  }
  if (!parts.length) throw new TypeError("OPFS path must name a file or directory");
  return parts;
}

/** Create an asynchronous Origin Private File System adapter for app-private data. */
export async function createOpfsFileStore({ rootName = "eaglerrock-private" } = {}) {
  if (typeof globalThis.navigator?.storage?.getDirectory !== "function") {
    throw new Error("Origin Private File System is not available in this browser");
  }
  if (typeof rootName !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(rootName)) {
    throw new TypeError("Invalid OPFS root directory name");
  }
  const storageRoot = await globalThis.navigator.storage.getDirectory();
  const root = await storageRoot.getDirectoryHandle(rootName, { create: true });

  async function parent(path, create = false) {
    const parts = normalizeOpfsPath(path);
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(part, { create });
    }
    return { directory, name: parts.at(-1) };
  }

  async function readFile(path) {
    try {
      const { directory, name } = await parent(path, false);
      const handle = await directory.getFileHandle(name);
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      if (error?.name === "NotFoundError") return null;
      throw error;
    }
  }

  async function writeFile(path, bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("OPFS writes require Uint8Array bytes");
    const { directory, name } = await parent(path, true);
    const handle = await directory.getFileHandle(name, { create: true });
    const writable = await handle.createWritable({ keepExistingData: false });
    try {
      await writable.write(bytes);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
    return bytes.byteLength;
  }

  async function stat(path) {
    try {
      const { directory, name } = await parent(path, false);
      try {
        const handle = await directory.getFileHandle(name);
        const file = await handle.getFile();
        return Object.freeze({ kind: "file", size: file.size, modifiedAt: file.lastModified });
      } catch (error) {
        if (error?.name !== "NotFoundError") throw error;
      }
      try {
        await directory.getDirectoryHandle(name);
        return Object.freeze({ kind: "directory", size: 0, modifiedAt: 0 });
      } catch (error) {
        if (error?.name === "NotFoundError") return null;
        throw error;
      }
    } catch (error) {
      if (error?.name === "NotFoundError") return null;
      throw error;
    }
  }

  async function deleteFile(path) {
    try {
      const { directory, name } = await parent(path, false);
      await directory.removeEntry(name);
      return true;
    } catch (error) {
      if (error?.name === "NotFoundError") return false;
      throw error;
    }
  }

  async function mkdir(path) {
    const { directory, name } = await parent(path, true);
    await directory.getDirectoryHandle(name, { create: true });
    return true;
  }

  async function removeDirectory(path) {
    try {
      const { directory, name } = await parent(path, false);
      await directory.removeEntry(name, { recursive: false });
      return true;
    } catch (error) {
      if (error?.name === "NotFoundError") return false;
      throw error;
    }
  }

  async function listDirectory(path = "/") {
    let directory = root;
    if (path !== "/") {
      const parts = normalizeOpfsPath(path);
      for (const part of parts) directory = await directory.getDirectoryHandle(part);
    }
    const entries = [];
    for await (const [name, handle] of directory.entries()) {
      entries.push(Object.freeze({ name, kind: handle.kind }));
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return Object.freeze(entries);
  }

  return Object.freeze({ readFile, writeFile, deleteFile, mkdir, removeDirectory, listDirectory, stat });
}
