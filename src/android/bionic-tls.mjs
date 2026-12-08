/**
 * Migrated from pangrusak/EaglerRock runtime/bionic-tls.mjs.
 * Kept as a separate compatibility subsystem; host integration is contract-based.
 */
const MAX_STATIC_TLS_SIZE = 256 * 1024 * 1024;

function setReturn(host, value) {
  host.setX(0, BigInt.asUintN(64, BigInt(value)));
}

function parseInteger(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new RangeError("Invalid " + label + " in PT_TLS metadata");
  }
  return number;
}

function parseAddress(value, label) {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) {
    throw new TypeError("Invalid " + label + " in PT_TLS metadata");
  }
  return BigInt(value);
}

/**
 * Allocate zero-filled static TLS blocks for the active guest thread and copy
 * each loaded ELF module's initialized PT_TLS template. The module layout is
 * shared by the process; each thread receives independent storage.
 */
export function initializeBionicTlsModules(host, libraries) {
  if (host == null || typeof host.allocateRuntime !== "function"
      || typeof host.readGuest !== "function" || typeof host.writeGuest !== "function") {
    throw new TypeError("An initialized EaglerRockHost runtime arena is required");
  }
  if (!Array.isArray(libraries)) throw new TypeError("libraries must be an array");
  const descriptions = [];
  let cursor = 4096; // Reserved Bionic TCB/errno area before static TLS modules.
  let maximumAlignment = 0x10000;
  for (const library of libraries) {
    const tls = library?.tls;
    if (tls == null) continue;
    const moduleId = parseInteger(tls.moduleId, "TLS module ID");
    const fileSize = parseInteger(tls.fileSize, "TLS file size");
    const memorySize = parseInteger(tls.memorySize, "TLS memory size");
    const alignment = parseInteger(tls.alignment || 1, "TLS alignment") || 1;
    const virtualAddress = tls.virtualAddress == null
      ? parseAddress(tls.templateAddress, "TLS template address")
      : parseAddress(tls.virtualAddress, "TLS virtual address");
    if (moduleId === 0 || descriptions.some(item => item.moduleId === moduleId)) {
      throw new RangeError("PT_TLS module IDs must be unique and nonzero");
    }
    if (memorySize === 0 || fileSize > memorySize || alignment > 1_048_576
        || (alignment & (alignment - 1)) !== 0) {
      throw new RangeError("Invalid PT_TLS size or alignment");
    }
    const staticOffset = tls.staticOffset == null
      ? cursor + Number((BigInt(virtualAddress) - BigInt(cursor)) & BigInt(alignment - 1))
      : parseInteger(tls.staticOffset, "TLS static offset");
    const nextCursor = staticOffset + memorySize;
    if (!Number.isSafeInteger(nextCursor) || staticOffset < cursor
        || (staticOffset & (alignment - 1)) !== (Number(virtualAddress) & (alignment - 1))) {
      throw new RangeError("PT_TLS static offset does not satisfy its alignment congruence");
    }
    if (nextCursor > MAX_STATIC_TLS_SIZE) {
      throw new RangeError("APK static TLS exceeds the 256-MiB host limit");
    }
    descriptions.push({
      library, tls, moduleId, fileSize, memorySize, alignment,
      virtualAddress, staticOffset
    });
    cursor = nextCursor;
    maximumAlignment = Math.max(maximumAlignment, alignment);
  }
  const size = cursor;
  let threadPointer;
  if (host.tlsRange != null) {
    threadPointer = host.tlsRange.start;
    const available = host.tlsRange.end - host.tlsRange.start;
    if (available < BigInt(size) || (threadPointer & BigInt(maximumAlignment - 1)) !== 0n) {
      throw new RangeError("Reserved Bionic TLS area is too small or misaligned for static TLS");
    }
  } else {
    threadPointer = host.allocateRuntime(size, maximumAlignment);
    host.tlsRange = { start: threadPointer, end: threadPointer + BigInt(size) };
  }
  host.writeGuest(threadPointer, new Uint8Array(size));
  const modules = new Map();
  for (const item of descriptions) {
    const base = threadPointer + BigInt(item.staticOffset);
    if (item.fileSize > 0) {
      const templateAddress = parseAddress(item.tls.templateAddress, "TLS template address");
      host.writeGuest(base, host.readGuest(templateAddress, item.fileSize));
    }
    modules.set(item.moduleId, {
      moduleId: item.moduleId, base, fileSize: item.fileSize,
      memorySize: item.memorySize, alignment: item.alignment,
      staticOffset: item.staticOffset, apkEntry: item.library.apkEntry ?? null
    });
  }
  host.tlsModules = modules;
  host.threadPointer = threadPointer;
  host.tlsSize = size;
  host.errnoAddress = threadPointer + 0x100n;
  if (typeof host.setTpidrEl0 === "function") host.setTpidrEl0(threadPointer);

  // Retain immutable PT_TLS descriptions so newly-created guest threads can
  // allocate their own blocks using exactly the same module offsets/layout.
  const threadLibraries = descriptions.map(item => ({
    apkEntry: item.library.apkEntry ?? null,
    tls: { ...item.tls }
  }));
  host.initializeThreadTls = context => host.withThreadContext(context, () =>
    initializeBionicTlsModules(host, threadLibraries));
  host._initializeThreadTls = host.initializeThreadTls;
  return { modules, threadPointer, size, alignment: maximumAlignment };
}

/** Register the AArch64 ELF __tls_get_addr dynamic-TLS resolver import. */
export function registerBionicTlsImports(host, symbolAddresses, tlsModules = host?.tlsModules) {
  if (host == null || typeof host.registerImport !== "function"
      || typeof host.readGuest !== "function" || typeof host.writeGuest !== "function") {
    throw new TypeError("An EaglerRockHost instance is required");
  }
  if (!(tlsModules instanceof Map)) throw new TypeError("TLS module map is required");
  const entries = symbolAddresses instanceof Map
    ? [...symbolAddresses.entries()]
    : Array.isArray(symbolAddresses)
      ? symbolAddresses.map(stub => [stub.name, stub.address])
      : Object.entries(symbolAddresses ?? {});
  const registered = [];
  const unhandled = [];
  for (const [name, address] of entries) {
    if (!["__tls_get_addr", "__tlsdesc_resolver"].includes(name) || address == null) {
      if (["__tls_get_addr", "__tlsdesc_resolver"].includes(name)) unhandled.push(name);
      continue;
    }
    const guestAddress = BigInt(address);
    const handler = name === "__tls_get_addr"
      ? guest => {
          const indexAddress = guest.getX(0);
          if (indexAddress === 0n) throw new RangeError("__tls_get_addr received a null tls_index");
          const bytes = guest.readGuest(indexAddress, 16);
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          const moduleId = Number(view.getBigUint64(0, true));
          const offset = view.getBigUint64(8, true);
          const activeModules = guest.activeThreadContext?.tlsModules ?? tlsModules;
          const module = activeModules.get(moduleId);
          if (!module) throw new RangeError("__tls_get_addr references unknown TLS module " + moduleId);
          if (offset >= BigInt(module.memorySize)) {
            throw new RangeError("__tls_get_addr offset exceeds TLS module " + moduleId);
          }
          setReturn(guest, module.base + offset);
        }
      : guest => {
          const descriptor = guest.getX(0);
          if (descriptor === 0n) throw new RangeError("__tlsdesc_resolver received a null descriptor");
          const bytes = guest.readGuest(descriptor, 16);
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          if (view.getBigUint64(0, true) !== guestAddress) {
            throw new RangeError("TLSDESC function pointer does not match its resolver stub");
          }
          const offset = view.getBigUint64(8, true);
          const threadPointer = typeof guest.getTpidrEl0 === "function"
            ? guest.getTpidrEl0() : guest.threadPointer;
          const activeTlsSize = guest.activeThreadContext?.tlsSize ?? host.tlsSize ?? 0;
          if (threadPointer == null || BigInt(threadPointer) === 0n
              || offset >= BigInt(activeTlsSize)) {
            throw new RangeError("TLSDESC offset or thread pointer is outside static TLS");
          }
          // AArch64 TLSDESC resolvers return the offset from TP in x0;
          // the caller adds TP after the indirect resolver call.
          setReturn(guest, offset);
        };
    const existing = host.imports.get(guestAddress);
    if (existing) {
      if (host.importNames?.get(guestAddress) !== name) {
        throw new RangeError(name + " conflicts with another guest import");
      }
    } else {
      host.registerImport(guestAddress, handler, name);
    }
    registered.push(name);
  }
  return { registered, unhandled };
}
