import { createBionicJniSharedState, attachBionicJniSharedState } from "./bionic-jni-shared-state.mjs";
import { createBionicJniMonitorManager } from "./bionic-jni-monitors.mjs";

const JNI_OK = 0;
const JNI_ERR = -1;
const JNI_EDETACHED = -2;
const JNI_EVERSION = -3;
const JNI_VERSION_1_6 = 0x00010006;
const SUPPORTED_VERSIONS = new Set([0x00010001, 0x00010002, 0x00010004, JNI_VERSION_1_6]);
const JNI_ENV_TABLE_SIZE = 233;

function setReturn(host, value) {
  host.setX(0, BigInt.asUintN(64, BigInt(value)));
}

function readPointer(host, address) {
  const bytes = host.readGuest(address, 8);
  return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
}

function writePointer(host, address, value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true);
  host.writeGuest(address, bytes);
}

function readCString(host, address, maximum = 4096) {
  const start = BigInt(address);
  if (start === 0n) throw new RangeError("JNI string pointer is null");
  const bytes = [];
  for (let offset = 0; offset < maximum; offset += 128) {
    const chunk = host.readGuest(start + BigInt(offset), Math.min(128, maximum - offset));
    const terminator = chunk.indexOf(0);
    const end = terminator < 0 ? chunk.length : terminator;
    for (let index = 0; index < end; index++) bytes.push(chunk[index]);
    if (terminator >= 0) return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
  }
  throw new RangeError("JNI string exceeds the bounded UTF-8 limit");
}

/**
 * Builds the ARM64 JNI invocation and native-interface tables used by JNI_OnLoad.
 * This is deliberately a partial JNI implementation: unsupported table entries
 * point at a deterministic trap instead of silently calling address zero.
 */
export function registerBionicJniRuntime(host, { sharedJavaVm = null, sharedJniState = null, enableSharedState = false } = {}) {
  if (host == null || typeof host.allocateRuntime !== "function"
      || typeof host.registerImport !== "function" || typeof host.readGuest !== "function"
      || typeof host.writeGuest !== "function") {
    throw new TypeError("An initialized EaglerRockHost runtime arena is required");
  }

  const javaVmPointer = sharedJavaVm == null
    ? host.allocateRuntime(8, 8) : BigInt(sharedJavaVm.javaVmPointer);
  const javaVmTable = sharedJavaVm == null
    ? host.allocateRuntime(8 * 8, 8) : BigInt(sharedJavaVm.javaVmTable);
  if (javaVmPointer <= 0n || javaVmTable <= 0n
      || (javaVmPointer & 7n) !== 0n || (javaVmTable & 7n) !== 0n) {
    throw new RangeError("Shared JavaVM pointers must be nonzero and 8-byte aligned");
  }
  const sharedVmFunctionAddresses = sharedJavaVm?.functionAddresses ?? null;
  if (sharedJavaVm != null && (!Array.isArray(sharedVmFunctionAddresses)
      || sharedVmFunctionAddresses.length !== 8)) {
    throw new TypeError("Shared JavaVM requires its eight function-table addresses");
  }
  const jniEnvPointer = host.allocateRuntime(8, 8);
  const jniTable = host.allocateRuntime(JNI_ENV_TABLE_SIZE * 8, 8);
  const sharedState = sharedJniState != null
    ? attachBionicJniSharedState(sharedJniState.buffer ?? sharedJniState)
    : enableSharedState ? createBionicJniSharedState() : { buffer: null, map: () => new Map() };
  const classes = sharedState.map("classes");
  const classNamesByHandle = sharedState.map("class-names-by-handle");
  const objects = sharedState.map("objects");
  const methodIds = sharedState.map("method-ids");
  const fieldIds = sharedState.map("field-ids");
  const staticFields = sharedState.map("static-fields");
  const referenceTargets = new Map();
  const referenceTypes = new Map();
  const localReferenceOwners = sharedState.map("local-reference-owners");
  const globalReferenceTargets = sharedState.map("global-reference-targets");
  const globalReferenceTypes = sharedState.map("global-reference-types");
  const exceptions = sharedState.map("exceptions");
  const arrays = sharedState.map("arrays");
  const arrayBuffers = new Map();
  const directBuffers = sharedState.map("direct-buffers");
  const monitors = sharedState.map("monitors");
  const monitorManager = typeof monitors.update === "function"
    ? createBionicJniMonitorManager(host, monitors, sharedState) : null;
  const mainThreadId = Number(host._mainThreadContext?.threadId ?? host._activeThreadContext?.threadId ?? 1);
  const localFramesByThread = new Map([[mainThreadId, [[]]]]);
  const pendingExceptionsByThread = new Map();
  const attachedThreads = new Set([mainThreadId]);
  const envPointersByThread = new Map([[mainThreadId, jniEnvPointer]]);
  const threadId = () => Number(host._activeThreadContext?.threadId
    ?? host._mainThreadContext?.threadId ?? mainThreadId);
  const localFramesForThread = () => {
    const id = threadId();
    let frames = localFramesByThread.get(id);
    if (!frames) { frames = [[]]; localFramesByThread.set(id, frames); }
    return frames;
  };
  const getPendingException = () => pendingExceptionsByThread.get(threadId()) ?? 0n;
  const registeredNatives = sharedState.map("registered-natives");
  const registered = [];
  const unsupported = [];

  const register = (name, handler, address = null) => {
    const guestAddress = address == null ? host.allocateRuntime(4, 4) : BigInt(address);
    if (guestAddress <= 0n || (guestAddress & 3n) !== 0n) {
      throw new RangeError("JNI import addresses must be nonzero and 4-byte aligned");
    }
    const existing = host.imports?.get(guestAddress);
    if (existing && host.importNames?.get(guestAddress) !== "JNI." + name) {
      throw new RangeError("Conflicting JNI import already occupies 0x" + guestAddress.toString(16));
    }
    if (!existing) host.registerImport(guestAddress, handler, "JNI." + name);
    registered.push(name);
    return guestAddress;
  };

  const unsupportedAddress = register("Unsupported", guest => {
    const pc = guest.getPc();
    throw new Error("Unsupported JNI function-table call at guest address 0x" + pc.toString(16));
  });

  const createException = (className, message) => {
    const handle = host.allocateRuntime(8, 8);
    exceptions.set(handle, { className, message });
    return handle;
  };
  const setPendingException = (className, message) => {
    if (getPendingException() === 0n) pendingExceptionsByThread.set(threadId(), createException(className, message));
  };
  const envPointerForThread = id => {
    let pointer = envPointersByThread.get(id);
    if (pointer === undefined) {
      pointer = host.allocateRuntime(8, 8);
      writePointer(host, pointer, jniTable);
      envPointersByThread.set(id, pointer);
    }
    return pointer;
  };
  const releaseThreadLocalState = id => {
    const frames = localFramesByThread.get(id) ?? [[]];
    for (const frame of frames) for (const reference of frame) {
      referenceTargets.delete(reference);
      referenceTypes.delete(reference);
      localReferenceOwners.delete(reference);
    }
    localFramesByThread.delete(id);
    pendingExceptionsByThread.delete(id);
    monitorManager?.releaseAllForThread(id);
  };

  const getEnv = guest => {
    const vm = guest.getX(0);
    const output = guest.getX(1);
    const version = Number(BigInt.asIntN(32, guest.getX(2)));
    const id = threadId();
    if (vm !== javaVmPointer || output === 0n) setReturn(guest, JNI_ERR);
    else if (!SUPPORTED_VERSIONS.has(version)) setReturn(guest, JNI_EVERSION);
    else if (!attachedThreads.has(id)) setReturn(guest, JNI_EDETACHED);
    else {
      writePointer(guest, output, envPointerForThread(id));
      setReturn(guest, JNI_OK);
    }
  };
  const attach = guest => {
    if (guest.getX(0) !== javaVmPointer || guest.getX(1) === 0n) {
      setReturn(guest, JNI_ERR);
      return;
    }
    const id = threadId();
    attachedThreads.add(id);
    writePointer(guest, guest.getX(1), envPointerForThread(id));
    setReturn(guest, JNI_OK);
  };
  const detach = guest => {
    const id = threadId();
    if (guest.getX(0) !== javaVmPointer || !attachedThreads.has(id)) {
      setReturn(guest, JNI_ERR);
      return;
    }
    attachedThreads.delete(id);
    releaseThreadLocalState(id);
    setReturn(guest, JNI_OK);
  };

  const vmHandlers = new Map([
    [3, ["DestroyJavaVM", guest => setReturn(guest, JNI_ERR)]],
    [4, ["AttachCurrentThread", attach]],
    [5, ["DetachCurrentThread", detach]],
    [6, ["GetEnv", getEnv]],
    [7, ["AttachCurrentThreadAsDaemon", attach]]
  ]);
  const javaVmFunctions = new Map();
  for (const [index, [name, handler]] of vmHandlers) {
    const address = register(name, handler,
      sharedJavaVm == null ? null : sharedVmFunctionAddresses[index]);
    javaVmFunctions.set(index, address);
  }
  if (sharedJavaVm == null) {
    for (let index = 0; index < 8; index++) {
      writePointer(host, javaVmTable + BigInt(index * 8), javaVmFunctions.get(index) ?? 0n);
    }
    writePointer(host, javaVmPointer, javaVmTable);
  } else if (readPointer(host, javaVmPointer) !== javaVmTable) {
    throw new RangeError("Shared JavaVM pointer no longer references its declared function table");
  }

  const jniFunctions = new Map();
  const traceJni = typeof process !== "undefined" && process?.env?.EAGLEROCK_TRACE_JNI === "1";
  const addJni = (index, name, handler) => {
    const wrapped = traceJni ? (guest) => {
      const x1=guest.getX(1),x2=guest.getX(2),x3=guest.getX(3);
      const r = handler(guest);
      try {
        const s = (v) => { try { return JSON.stringify(readCString(guest, v)); } catch { return null; } };
        let extra = "";
        if (name === "FindClass") extra = " name=" + s(x1);
        if (name === "GetMethodID" || name === "GetStaticMethodID") extra = " name=" + s(x2) + " sig=" + s(x3);
        if (name === "GetFieldID" || name === "GetStaticFieldID") extra = " name=" + s(x2) + " sig=" + s(x3);
        if (name === "RegisterNatives") extra = " n=" + Number(BigInt.asIntN(32,x3));
        if (name === "ThrowNew") extra = " msg=" + s(x2);
        if (name === "ExceptionOccurred") extra = " pending=" + (getPendingException()!==0n);
        console.error("[JNI]", name, "x1=0x"+x1.toString(16), "x2=0x"+x2.toString(16), "x3=0x"+x3.toString(16), "->x0=0x"+guest.getX(0).toString(16), extra);
      } catch {}
      return r;
    } : handler;
    jniFunctions.set(index, register(name, wrapped));
  };

  const strings = sharedState.map("strings");
  const utfBuffers = new Map();
  const readBytesCString = (guest, address, maximum = 65536) => {
    const bytes = [];
    for (let offset = 0; offset < maximum; offset += 256) {
      const chunk = guest.readGuest(BigInt(address) + BigInt(offset), Math.min(256, maximum - offset));
      const terminator = chunk.indexOf(0);
      const end = terminator < 0 ? chunk.length : terminator;
      for (let index = 0; index < end; index++) bytes.push(chunk[index]);
      if (terminator >= 0) return Uint8Array.from(bytes);
    }
    throw new RangeError("JNI modified UTF-8 string exceeds the bounded limit");
  };
  const decodeModifiedUtf8 = bytes => {
    let result = "";
    for (let index = 0; index < bytes.length;) {
      const first = bytes[index++];
      let unit;
      if (first > 0 && first < 0x80) {
        unit = first;
      } else if ((first & 0xe0) === 0xc0 && index < bytes.length) {
        const second = bytes[index++];
        if ((second & 0xc0) !== 0x80) throw new TypeError("Malformed JNI modified UTF-8");
        unit = ((first & 0x1f) << 6) | (second & 0x3f);
        if (unit !== 0 && unit < 0x80) throw new TypeError("Overlong JNI modified UTF-8 sequence");
        if (unit === 0 && first !== 0xc0) throw new TypeError("Invalid JNI modified UTF-8 NUL");
      } else if ((first & 0xf0) === 0xe0 && index + 1 < bytes.length) {
        const second = bytes[index++];
        const third = bytes[index++];
        if ((second & 0xc0) !== 0x80 || (third & 0xc0) !== 0x80) {
          throw new TypeError("Malformed JNI modified UTF-8");
        }
        unit = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f);
        if (unit < 0x800) throw new TypeError("Overlong JNI modified UTF-8 sequence");
      } else {
        throw new TypeError("Malformed JNI modified UTF-8");
      }
      result += String.fromCharCode(unit);
    }
    return result;
  };
  const encodeModifiedUtf8 = value => {
    const bytes = [];
    for (let index = 0; index < value.length; index++) {
      const unit = value.charCodeAt(index);
      if (unit !== 0 && unit < 0x80) bytes.push(unit);
      else if (unit < 0x800) bytes.push(0xc0 | (unit >> 6), 0x80 | (unit & 0x3f));
      else bytes.push(0xe0 | (unit >> 12), 0x80 | ((unit >> 6) & 0x3f), 0x80 | (unit & 0x3f));
    }
    return Uint8Array.from(bytes);
  };
  const createObject = className => {
    const handle = host.allocateRuntime(8, 8);
    objects.set(handle, { className, fields: sharedState.map("object-fields:" + handle.toString()) });
    return handle;
  };
  const fieldKind = signature => {
    if (typeof signature !== "string" || signature.length === 0) return null;
    let index = 0;
    while (signature[index] === "[") index++;
    const isArray = index > 0;
    const type = signature[index++];
    if ("ZBCSIJFD".includes(type)) {
      return index === signature.length ? (isArray ? "object" : type) : null;
    }
    if (type !== "L" || signature[index] !== undefined) {
      if (type !== "L") return null;
    }
    const end = signature.indexOf(";", index);
    if (end !== signature.length - 1) return null;
    const className = signature.slice(index, end);
    if (!className || className.startsWith("/") || className.endsWith("/")
        || className.includes("//") || className.includes(".") || className.includes("[")) {
      return null;
    }
    return "object";
  };
  const parseMethodSignature = signature => {
    if (typeof signature !== "string" || signature[0] !== "(") {
      throw new TypeError("Invalid JNI method signature");
    }
    const args = [];
    let index = 1;
    const parseType = () => {
      const start = index;
      while (signature[index] === "[") index++;
      const isArray = index > start;
      const type = signature[index++];
      if (type === "L") {
        const end = signature.indexOf(";", index);
        if (end < 0) throw new TypeError("Malformed JNI object descriptor");
        index = end + 1;
        return { kind: "object", descriptor: signature.slice(start, index) };
      }
      if (!type || !"ZBCSIJFDV".includes(type) || (type === "V" && (isArray || start !== index - 1))) {
        throw new TypeError("Malformed JNI type descriptor");
      }
      return { kind: isArray ? "object" : type === "V" ? "void" : type,
        descriptor: signature.slice(start, index) };
    };
    while (index < signature.length && signature[index] !== ")") {
      const argument = parseType();
      if (argument.kind === "void") throw new TypeError("Void JNI argument type");
      args.push(argument);
      if (args.length > 64) throw new RangeError("JNI method has too many arguments");
    }
    if (signature[index++] !== ")") throw new TypeError("Unterminated JNI method signature");
    const result = parseType();
    if (index !== signature.length) throw new TypeError("Trailing JNI method signature data");
    return { args, result };
  };
  const readAarch64VariadicArguments = (guest, signature, firstGpRegister) => {
    const parsed = parseMethodSignature(signature);
    let gpRegister = firstGpRegister;
    let fpRegister = 0;
    let stack = guest.getSp();
    const readStackSlot = () => {
      if (stack === 0n) throw new RangeError("AArch64 variadic call has no stack argument area");
      stack = (stack + 7n) & ~7n;
      const bytes = guest.readGuest(stack, 8);
      stack += 8n;
      return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true);
    };
    const readFloating = () => {
      if (fpRegister < 8) {
        const bits = guest.getV(fpRegister++).low;
        const bytes = new ArrayBuffer(8);
        new DataView(bytes).setBigUint64(0, bits, true);
        return new DataView(bytes).getFloat64(0, true);
      }
      const bits = readStackSlot();
      const bytes = new ArrayBuffer(8);
      new DataView(bytes).setBigUint64(0, bits, true);
      return new DataView(bytes).getFloat64(0, true);
    };
    const readInteger = () => gpRegister <= 7 ? guest.getX(gpRegister++) : readStackSlot();
    return parsed.args.map(argument => {
      switch (argument.kind) {
        case "F": return Math.fround(readFloating());
        case "D": return readFloating();
        case "object": return resolveReference(readInteger());
        case "Z": return BigInt.asIntN(32, readInteger()) !== 0n;
        case "B": return Number(BigInt.asIntN(8, readInteger()));
        case "C": return Number(BigInt.asUintN(16, readInteger()));
        case "S": return Number(BigInt.asIntN(16, readInteger()));
        case "I": return Number(BigInt.asIntN(32, readInteger()));
        case "J": return BigInt.asIntN(64, readInteger());
        default: throw new TypeError("Unsupported AArch64 variadic argument descriptor");
      }
    });
  };
  const readAarch64VaList = (guest, signature, pointer) => {
    const parsed = parseMethodSignature(signature);
    if (parsed.args.length === 0) return [];
    if (pointer === 0n) throw new TypeError("Null AArch64 va_list pointer");
    const header = guest.readGuest(pointer, 32);
    const headerView = new DataView(header.buffer, header.byteOffset, header.byteLength);
    let stack = headerView.getBigUint64(0, true);
    const grTop = headerView.getBigUint64(8, true);
    const vrTop = headerView.getBigUint64(16, true);
    let grOffset = headerView.getInt32(24, true);
    let vrOffset = headerView.getInt32(28, true);
    if (grOffset < -64 || grOffset > 0 || grOffset % 8 !== 0
        || vrOffset < -128 || vrOffset > 0 || vrOffset % 16 !== 0
        || (grOffset < 0 && grTop === 0n) || (vrOffset < 0 && vrTop === 0n)) {
      throw new RangeError("Invalid AArch64 va_list register-save offsets");
    }
    const readIntegerSlot = () => {
      let address;
      if (grOffset < 0) {
        address = grTop + BigInt(grOffset);
        grOffset += 8;
      } else {
        if (stack === 0n) throw new RangeError("AArch64 va_list has no stack argument area");
        stack = (stack + 7n) & ~7n;
        address = stack;
        stack += 8n;
      }
      const bytes = guest.readGuest(address, 8);
      return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true);
    };
    const readFloatingSlot = () => {
      let address;
      if (vrOffset < 0) {
        address = vrTop + BigInt(vrOffset);
        vrOffset += 16;
      } else {
        if (stack === 0n) throw new RangeError("AArch64 va_list has no stack argument area");
        stack = (stack + 7n) & ~7n;
        address = stack;
        stack += 8n;
      }
      const bytes = guest.readGuest(address, 8);
      return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, true);
    };
    return parsed.args.map(argument => {
      switch (argument.kind) {
        case "F": return Math.fround(readFloatingSlot());
        case "D": return readFloatingSlot();
        case "object": return resolveReference(readIntegerSlot());
        case "Z": return BigInt.asIntN(32, readIntegerSlot()) !== 0n;
        case "B": return Number(BigInt.asIntN(8, readIntegerSlot()));
        case "C": return Number(BigInt.asUintN(16, readIntegerSlot()));
        case "S": return Number(BigInt.asIntN(16, readIntegerSlot()));
        case "I": return Number(BigInt.asIntN(32, readIntegerSlot()));
        case "J": return BigInt.asIntN(64, readIntegerSlot());
        default: throw new TypeError("Unsupported AArch64 va_list argument descriptor");
      }
    });
  };
  const readJniArguments = (guest, signature, pointer) => {
    const parsed = parseMethodSignature(signature);
    if (parsed.args.length === 0) return [];
    if (pointer === 0n) throw new TypeError("Null jvalue argument array");
    const bytes = guest.readGuest(pointer, parsed.args.length * 8);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return parsed.args.map((argument, index) => {
      const offset = index * 8;
      switch (argument.kind) {
        case "Z": return view.getUint8(offset) !== 0;
        case "B": return view.getInt8(offset);
        case "C": return view.getUint16(offset, true);
        case "S": return view.getInt16(offset, true);
        case "I": return view.getInt32(offset, true);
        case "J": return view.getBigInt64(offset, true);
        case "F": return view.getFloat32(offset, true);
        case "D": return view.getFloat64(offset, true);
        case "object": return resolveReference(view.getBigUint64(offset, true));
        default: throw new TypeError("Unsupported JNI argument descriptor");
      }
    });
  };
  const javaMethodKey = (className, name, signature, isStatic) =>
    className + "\u0000" + (isStatic ? "static" : "instance") + "\u0000" + name + signature;
  if (!(host.javaMethods instanceof Map)) host.javaMethods = new Map();
  const javaMethodModules = sharedState.map("java-method-modules");
  const javaMethodModuleIndexes = sharedState.map("java-method-module-indexes");
  const javaMethodModuleCount = sharedState.map("java-method-module-count");
  const installedJavaMethodModules = new Map();
  host.registerJavaMethod = (className, name, signature, handler, options = {}) => {
    if (typeof className !== "string" || typeof name !== "string"
        || typeof signature !== "string" || typeof handler !== "function") {
      throw new TypeError("Java bridge registration requires class, name, signature, and handler");
    }
    parseMethodSignature(signature);
    const isStatic = options?.isStatic === true;
    host.javaMethods.set(javaMethodKey(className, name, signature, isStatic), handler);
  };
  host.registerJavaMethodModule = (className, name, signature, moduleUrl,
                                    exportName = "default", options = {}) => {
    if (typeof className !== "string" || !className || typeof name !== "string" || !name
        || typeof signature !== "string" || typeof moduleUrl !== "string" || !moduleUrl
        || typeof exportName !== "string" || !exportName) {
      throw new TypeError("Java bridge module registration requires class, method, signature, module URL, and export name");
    }
    parseMethodSignature(signature);
    const isStatic = options?.isStatic === true;
    const key = javaMethodKey(className, name, signature, isStatic);
    const resolvedUrl = new URL(moduleUrl, import.meta.url).href;
    let index = javaMethodModuleIndexes.get(key);
    if (index === undefined) {
      index = javaMethodModuleCount.update("count", current => Number(current) + 1, 0) - 1;
      javaMethodModuleIndexes.set(key, index);
    }
    javaMethodModules.set(index, {
      key, className, name, signature, moduleUrl: resolvedUrl, exportName, isStatic
    });
    return key;
  };
  const installJavaMethodModules = async () => {
    const count = Number(javaMethodModuleCount.get("count") ?? 0);
    for (let index = 0; index < count; index++) {
      const descriptor = javaMethodModules.get(index);
      if (!descriptor) continue;
      const { key } = descriptor;
      if (installedJavaMethodModules.has(key)) continue;
      const module = await import(descriptor.moduleUrl);
      const handler = module[descriptor.exportName];
      if (typeof handler !== "function") {
        throw new TypeError("Java bridge module export is not a function: "
          + descriptor.moduleUrl + "#" + descriptor.exportName);
      }
      host.javaMethods.set(key, handler);
      installedJavaMethodModules.set(key, descriptor.moduleUrl + "#" + descriptor.exportName);
    }
    return installedJavaMethodModules.size;
  };
  const invokeJavaMethod = (guest, methodHandle, receiver, argsPointer, isStatic, returnKind, decodedArguments = undefined) => {
    const method = methodIds.get(methodHandle);
    if (!method || method.isStatic !== isStatic) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI method ID");
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
      return;
    }
    let receiverClass;
    if (isStatic) {
      try { receiverClass = getClassName(receiver); }
      catch { receiverClass = undefined; }
    } else {
      receiverClass = objectClassName(receiver);
    }
    if (receiverClass === undefined || !isClassAssignable(receiverClass, method.className)) {
      setPendingException("java/lang/IllegalArgumentException", "JNI method receiver class mismatch");
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
      return;
    }
    let parsedSignature;
    try { parsedSignature = parseMethodSignature(method.signature); }
    catch (error) {
      setPendingException("java/lang/NoSuchMethodError", String(error?.message ?? error));
      setReturn(guest, 0n);
      return;
    }
    const actualReturnKind = parsedSignature.result.kind === "object"
      ? "L" : parsedSignature.result.kind === "void" ? "V" : parsedSignature.result.kind;
    if (actualReturnKind !== returnKind) {
      setPendingException("java/lang/NoSuchMethodError", "JNI method return type mismatch");
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
      return;
    }
    const key = javaMethodKey(method.className, method.name, method.signature, isStatic);
    let handler = host.javaMethods.get(key);
    if (typeof handler !== "function") {
      if (method.className === "java/lang/Class" && method.name === "getClassLoader" && method.signature === "()Ljava/lang/ClassLoader;") {
        handler = () => { const h = createObject("java/lang/ClassLoader"); return createReference(h, 2); };
      } else if ((method.className === "java/lang/ClassLoader") && (method.name === "loadClass" || method.name === "findClass") && method.signature === "(Ljava/lang/String;)Ljava/lang/Class;") {
        handler = ({ args }) => {
          let s = args[0];
          if (typeof s === "string") return ensureClass(s.replaceAll(".", "/"));
          if (typeof s === "bigint" || typeof s === "number") { try { s = getString(s); } catch { s = null; } }
          if (typeof s === "string") return ensureClass(s.replaceAll(".", "/"));
          return 0n;
        };
      }
    }
    if (typeof handler !== "function") {
      setPendingException("java/lang/UnsupportedOperationException",
        "No browser Java bridge for " + method.className + "." + method.name + method.signature);
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
      return;
    }
    const setJavaReturn = value => {
      switch (returnKind) {
        case "V": setReturn(guest, 0n); break;
        case "L":
          setReturn(guest, value == null || BigInt(value) === 0n
            ? 0n : createReference(resolveReference(BigInt(value)), 1));
          break;
        case "Z": setReturn(guest, value ? 1n : 0n); break;
        case "B": setReturn(guest, BigInt.asIntN(8, BigInt(value))); break;
        case "C": setReturn(guest, BigInt.asUintN(16, BigInt(value))); break;
        case "S": setReturn(guest, BigInt.asIntN(16, BigInt(value))); break;
        case "I": setReturn(guest, BigInt.asIntN(32, BigInt(value))); break;
        case "J": setReturn(guest, BigInt.asIntN(64, BigInt(value))); break;
        case "F": setFloatReturn(guest, value); break;
        case "D": setDoubleReturn(guest, value); break;
        default: setReturn(guest, 0n);
      }
    };
    const setJavaFailure = error => {
      setPendingException("java/lang/RuntimeException", String(error?.message ?? error));
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
    };
    try {
      const args = decodedArguments ?? readJniArguments(guest, method.signature, argsPointer);
      const value = handler({
        host, receiver: isStatic ? 0n : resolveReference(receiver),
        className: method.className, name: method.name, signature: method.signature,
        isStatic, args
      });
      if (value != null && typeof value.then === "function") {
        return Promise.resolve(value).then(setJavaReturn, setJavaFailure);
      }
      setJavaReturn(value);
    } catch (error) {
      setJavaFailure(error);
    }
  };
  const invokeNonvirtualJavaMethod = (guest, returnKind) => {
    const methodHandle = guest.getX(3);
    const method = methodIds.get(methodHandle);
    let className;
    try { className = getClassName(guest.getX(2)); }
    catch { className = undefined; }
    if (!method || method.isStatic || className === undefined
        || !isClassAssignable(className, method.className)) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI nonvirtual method or class");
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
      return;
    }
    return invokeJavaMethod(guest, methodHandle, guest.getX(1), guest.getX(4), false, returnKind);
  };

  addJni(66, "CallNonvirtualObjectMethodA", guest => invokeNonvirtualJavaMethod(guest, "L"));
  addJni(69, "CallNonvirtualBooleanMethodA", guest => invokeNonvirtualJavaMethod(guest, "Z"));
  addJni(72, "CallNonvirtualByteMethodA", guest => invokeNonvirtualJavaMethod(guest, "B"));
  addJni(75, "CallNonvirtualCharMethodA", guest => invokeNonvirtualJavaMethod(guest, "C"));
  addJni(78, "CallNonvirtualShortMethodA", guest => invokeNonvirtualJavaMethod(guest, "S"));
  addJni(81, "CallNonvirtualIntMethodA", guest => invokeNonvirtualJavaMethod(guest, "I"));
  addJni(84, "CallNonvirtualLongMethodA", guest => invokeNonvirtualJavaMethod(guest, "J"));
  addJni(87, "CallNonvirtualFloatMethodA", guest => invokeNonvirtualJavaMethod(guest, "F"));
  addJni(90, "CallNonvirtualDoubleMethodA", guest => invokeNonvirtualJavaMethod(guest, "D"));
  addJni(93, "CallNonvirtualVoidMethodA", guest => invokeNonvirtualJavaMethod(guest, "V"));
  const invokeNonvirtualV = (guest, returnKind) => {
    const method = methodIds.get(guest.getX(3));
    let className;
    try { className = getClassName(guest.getX(2)); } catch { className = undefined; }
    if (!method || method.isStatic || className === undefined
        || !isClassAssignable(className, method.className)) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI nonvirtual method or class");
      setReturn(guest, 0n);
      return;
    }
    try {
      const args = readAarch64VaList(guest, method.signature, guest.getX(4));
      return invokeJavaMethod(guest, guest.getX(3), guest.getX(1), 0n, false, returnKind, args);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
    }
  };
  addJni(65, "CallNonvirtualObjectMethodV", guest => invokeNonvirtualV(guest, "L"));
  addJni(68, "CallNonvirtualBooleanMethodV", guest => invokeNonvirtualV(guest, "Z"));
  addJni(71, "CallNonvirtualByteMethodV", guest => invokeNonvirtualV(guest, "B"));
  addJni(74, "CallNonvirtualCharMethodV", guest => invokeNonvirtualV(guest, "C"));
  addJni(77, "CallNonvirtualShortMethodV", guest => invokeNonvirtualV(guest, "S"));
  addJni(80, "CallNonvirtualIntMethodV", guest => invokeNonvirtualV(guest, "I"));
  addJni(83, "CallNonvirtualLongMethodV", guest => invokeNonvirtualV(guest, "J"));
  addJni(86, "CallNonvirtualFloatMethodV", guest => invokeNonvirtualV(guest, "F"));
  addJni(89, "CallNonvirtualDoubleMethodV", guest => invokeNonvirtualV(guest, "D"));
  addJni(92, "CallNonvirtualVoidMethodV", guest => invokeNonvirtualV(guest, "V"));
  const invokeNonvirtualVariadic = (guest, returnKind) => {
    const method = methodIds.get(guest.getX(3));
    let className;
    try { className = getClassName(guest.getX(2)); } catch { className = undefined; }
    if (!method || method.isStatic || className === undefined
        || !isClassAssignable(className, method.className)) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI nonvirtual method or class");
      setReturn(guest, 0n);
      return;
    }
    try {
      const args = readAarch64VariadicArguments(guest, method.signature, 4);
      return invokeJavaMethod(guest, guest.getX(3), guest.getX(1), 0n, false, returnKind, args);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
    }
  };
  addJni(64, "CallNonvirtualObjectMethod", guest => invokeNonvirtualVariadic(guest, "L"));
  addJni(67, "CallNonvirtualBooleanMethod", guest => invokeNonvirtualVariadic(guest, "Z"));
  addJni(70, "CallNonvirtualByteMethod", guest => invokeNonvirtualVariadic(guest, "B"));
  addJni(73, "CallNonvirtualCharMethod", guest => invokeNonvirtualVariadic(guest, "C"));
  addJni(76, "CallNonvirtualShortMethod", guest => invokeNonvirtualVariadic(guest, "S"));
  addJni(79, "CallNonvirtualIntMethod", guest => invokeNonvirtualVariadic(guest, "I"));
  addJni(82, "CallNonvirtualLongMethod", guest => invokeNonvirtualVariadic(guest, "J"));
  addJni(85, "CallNonvirtualFloatMethod", guest => invokeNonvirtualVariadic(guest, "F"));
  addJni(88, "CallNonvirtualDoubleMethod", guest => invokeNonvirtualVariadic(guest, "D"));
  addJni(91, "CallNonvirtualVoidMethod", guest => invokeNonvirtualVariadic(guest, "V"));

  const createFieldId = (className, name, signature, isStatic) => {
    const kind = fieldKind(signature);
    if (!name || kind === null) return 0n;
    for (const [handle, field] of fieldIds) {
      if (field.className === className && field.name === name
          && field.signature === signature && field.isStatic === isStatic) return handle;
    }
    const handle = host.allocateRuntime(8, 8);
    fieldIds.set(handle, { className, name, signature, kind, isStatic });
    return handle;
  };
  const fieldForAccess = (guest, isStatic, expectedKind) => {
    const field = fieldIds.get(guest.getX(2));
    if (!field || field.isStatic !== isStatic || field.kind !== expectedKind) {
      setPendingException("java/lang/NoSuchFieldError", "Invalid JNI field ID or field type");
      return null;
    }
    if (isStatic) {
      const className = getClassName(guest.getX(1));
      if (!isClassAssignable(className, field.className)) {
        setPendingException("java/lang/IllegalArgumentException", "Static field class mismatch");
        return null;
      }
      let values = staticFields.get(field.className);
      if (!values) {
        values = sharedState.map("static-fields:" + field.className);
        staticFields.set(field.className, values);
      }
      return { field, values };
    }
    const object = objects.get(resolveReference(guest.getX(1)));
    if (!object || !isClassAssignable(object.className, field.className)) {
      setPendingException("java/lang/IllegalArgumentException", "Invalid JNI object field receiver");
      return null;
    }
    return { field, values: object.fields };
  };
  const normalizeFieldValue = (kind, value) => {
    if (kind === "object" || kind === "F" || kind === "D") return value;
    const raw = BigInt(value);
    switch (kind) {
      case "Z": return raw === 0n ? 0n : 1n;
      case "B": return BigInt.asIntN(8, raw);
      case "C": return BigInt.asUintN(16, raw);
      case "S": return BigInt.asIntN(16, raw);
      case "I": return BigInt.asIntN(32, raw);
      case "J": return BigInt.asIntN(64, raw);
      default: return raw;
    }
  };
  const getFieldValue = (guest, isStatic, kind) => {
    const resolved = fieldForAccess(guest, isStatic, kind);
    if (!resolved) return kind === "object" ? 0n : 0;
    const value = resolved.values.get(guest.getX(2)) ?? (kind === "object" ? 0n : 0);
    return normalizeFieldValue(kind, value);
  };
  const setFieldValue = (guest, isStatic, kind, value) => {
    const resolved = fieldForAccess(guest, isStatic, kind);
    if (!resolved) return;
    if (kind === "object" && value !== 0n) {
      const target = resolveReference(value);
      if (!isKnownObject(target)) {
        setPendingException("java/lang/IllegalArgumentException", "Invalid JNI object field value");
        return;
      }
      const signature = resolved.field.signature;
      const expected = signature[0] === "L" ? signature.slice(1, -1)
        : signature[0] === "[" ? signature : "java/lang/Object";
      if (!isClassAssignable(objectClassName(target), expected)) {
        setPendingException("java/lang/IllegalArgumentException", "JNI object field value has incompatible class");
        return;
      }
      value = target;
    }
    resolved.values.set(guest.getX(2), normalizeFieldValue(kind, value));
    if (isStatic) staticFields.set(resolved.field.className, resolved.values);
  };
  const setFloatReturn = (guest, value) => {
    const bytes = new ArrayBuffer(4);
    const view = new DataView(bytes);
    view.setFloat32(0, Number(value), true);
    guest.setV(0, BigInt(view.getUint32(0, true)));
  };
  const setDoubleReturn = (guest, value) => {
    const bytes = new ArrayBuffer(8);
    const view = new DataView(bytes);
    view.setFloat64(0, Number(value), true);
    guest.setV(0, view.getBigUint64(0, true));
  };
  const getFloatArgument = guest => {
    const bits = guest.getV(0).low & 0xffffffffn;
    const bytes = new ArrayBuffer(4);
    new DataView(bytes).setUint32(0, Number(bits), true);
    return new DataView(bytes).getFloat32(0, true);
  };
  const getDoubleArgument = guest => {
    const bytes = new ArrayBuffer(8);
    new DataView(bytes).setBigUint64(0, guest.getV(0).low, true);
    return new DataView(bytes).getFloat64(0, true);
  };

  const ensureClass = name => {
    let handle;
    if (typeof classes.update === "function") {
      handle = classes.update(name,
        current => current === 0n || current === undefined
          ? host.allocateRuntime(8, 8) : current, 0n);
    } else {
      handle = classes.get(name);
      if (handle === undefined) {
        handle = host.allocateRuntime(8, 8);
        classes.set(name, handle);
      }
    }
    classNamesByHandle.set(handle, name);
    return handle;
  };
  const newString = value => {
    const handle = host.allocateRuntime(8, 8);
    strings.set(handle, value);
    return handle;
  };
  const getString = handle => strings.get(resolveReference(handle));
  const resolveReference = handle => {
    const reference = BigInt(handle);
    if (localReferenceOwners.has(reference) && localReferenceOwners.get(reference) !== threadId()) {
      throw new TypeError("JNI local reference used from a different guest thread");
    }
    return referenceTargets.get(reference) ?? globalReferenceTargets.get(reference) ?? reference;
  };
  const isKnownObject = handle => {
    const reference = resolveReference(handle);
    return strings.has(reference) || exceptions.has(reference) || arrays.has(reference)
      || objects.has(reference) || directBuffers.has(reference)
      || classNamesByHandle.has(reference);
  };
  const classNameForReference = handle => {
    const reference = resolveReference(handle);
    return classNamesByHandle.get(reference);
  };
  const objectClassName = handle => {
    const reference = resolveReference(handle);
    if (reference === 0n) return null;
    if (strings.has(reference)) return "java/lang/String";
    const array = arrays.get(reference);
    if (array) return array.className;
    const object = objects.get(reference);
    if (object) return object.className;
    if (directBuffers.has(reference)) return "java/nio/DirectByteBuffer";
    const exception = exceptions.get(reference);
    if (exception) return exception.className;
    if (classNamesByHandle.has(reference)) return "java/lang/Class";
    return null;
  };
  const classParents = new Map([
    ["java/lang/IllegalStateException", "java/lang/RuntimeException"],
    ["java/lang/IllegalArgumentException", "java/lang/RuntimeException"],
    ["java/lang/StringIndexOutOfBoundsException", "java/lang/IndexOutOfBoundsException"],
    ["java/lang/IndexOutOfBoundsException", "java/lang/RuntimeException"],
    ["java/lang/RuntimeException", "java/lang/Exception"],
    ["java/lang/Exception", "java/lang/Throwable"],
    ["java/lang/Error", "java/lang/Throwable"],
    ["java/lang/Throwable", "java/lang/Object"]
  ]);
  const isTypeDescriptorAssignable = (actual, expected) => {
    if (actual === expected) return true;
    if (actual.startsWith("[") && expected.startsWith("[")) {
      return isTypeDescriptorAssignable(actual.slice(1), expected.slice(1));
    }
    if (actual.startsWith("[") && expected.startsWith("L") && expected.endsWith(";")) {
      return isClassAssignable(actual, expected.slice(1, -1));
    }
    if (actual.startsWith("L") && actual.endsWith(";")
        && expected.startsWith("L") && expected.endsWith(";")) {
      return isClassAssignable(actual.slice(1, -1), expected.slice(1, -1));
    }
    return false;
  };
  const isClassAssignable = (actual, expected) => {
    if (actual == null || typeof expected !== "string") return false;
    if (actual.startsWith("[")) {
      if (expected === "java/lang/Object" || expected === "java/lang/Cloneable"
          || expected === "java/io/Serializable") return true;
      return expected.startsWith("[")
        && isTypeDescriptorAssignable(actual.slice(1), expected.slice(1));
    }
    if (expected.startsWith("[")) return false;
    let current = actual;
    while (current !== undefined) {
      if (current === expected) return true;
      if (current === "java/lang/String" && (expected === "java/lang/CharSequence"
          || expected === "java/io/Serializable")) return true;
      current = classParents.get(current);
    }
    return expected === "java/lang/Object";
  };
  const classParentName = name => name === "java/lang/Object"
    ? null : classParents.get(name) ?? "java/lang/Object";
  const getClassName = handle => {
    const name = classNameForReference(handle);
    if (name === undefined) throw new TypeError("Invalid JNI class reference");
    return name;
  };

  const writeIsCopy = (guest, pointer) => {
    if (pointer !== 0n) guest.writeGuest(pointer, Uint8Array.of(1));
  };
  const readLength = value => Number(BigInt.asIntN(32, value));

  const primitiveArrayKinds = {
    boolean: { className: "[Z", width: 1, create: length => new Uint8Array(length),
      read: (view, offset) => view.getUint8(offset),
      write: (view, offset, value) => view.setUint8(offset, Number(value) ? 1 : 0) },
    byte: { className: "[B", width: 1, create: length => new Int8Array(length),
      read: (view, offset) => view.getInt8(offset),
      write: (view, offset, value) => view.setInt8(offset, Number(value)) },
    char: { className: "[C", width: 2, create: length => new Uint16Array(length),
      read: (view, offset) => view.getUint16(offset, true),
      write: (view, offset, value) => view.setUint16(offset, Number(value), true) },
    short: { className: "[S", width: 2, create: length => new Int16Array(length),
      read: (view, offset) => view.getInt16(offset, true),
      write: (view, offset, value) => view.setInt16(offset, Number(value), true) },
    int: { className: "[I", width: 4, create: length => new Int32Array(length),
      read: (view, offset) => view.getInt32(offset, true),
      write: (view, offset, value) => view.setInt32(offset, Number(value), true) },
    long: { className: "[J", width: 8, create: length => new BigInt64Array(length),
      read: (view, offset) => view.getBigInt64(offset, true),
      write: (view, offset, value) => view.setBigInt64(offset, BigInt.asIntN(64, BigInt(value)), true) },
    float: { className: "[F", width: 4, create: length => new Float32Array(length),
      read: (view, offset) => view.getFloat32(offset, true),
      write: (view, offset, value) => view.setFloat32(offset, Number(value), true) },
    double: { className: "[D", width: 8, create: length => new Float64Array(length),
      read: (view, offset) => view.getFloat64(offset, true),
      write: (view, offset, value) => view.setFloat64(offset, Number(value), true) }
  };
  const createPrimitiveArray = (kind, length) => {
    const type = primitiveArrayKinds[kind];
    if (!type || !Number.isSafeInteger(length) || length < 0 || length > 1_000_000) {
      throw new RangeError("Invalid JNI " + kind + " array length");
    }
    const handle = host.allocateRuntime(8, 8);
    arrays.set(handle, { kind, className: type.className, values: type.create(length) });
    return handle;
  };
  const getPrimitiveArray = (handle, kind) => {
    const array = arrays.get(resolveReference(handle));
    if (!array || (kind !== undefined && array.kind !== kind)) {
      throw new TypeError("Invalid JNI primitive array reference");
    }
    return array;
  };
  const encodeArrayElements = (array, pointer) => {
    const type = primitiveArrayKinds[array.kind];
    const bytes = new Uint8Array(array.values.length * type.width);
    const view = new DataView(bytes.buffer);
    for (let index = 0; index < array.values.length; index++) {
      type.write(view, index * type.width, array.values[index]);
    }
    host.writeGuest(pointer, bytes);
  };
  const decodeArrayElements = (array, pointer) => {
    const type = primitiveArrayKinds[array.kind];
    const bytes = host.readGuest(pointer, array.values.length * type.width);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let index = 0; index < array.values.length; index++) {
      array.values[index] = type.read(view, index * type.width);
    }
  };
  const getArrayElements = (guest, kind) => {
    try {
      const handle = guest.getX(1);
      const array = getPrimitiveArray(handle, kind);
      const type = primitiveArrayKinds[kind];
      const pointer = host.allocateRuntime(array.values.length * type.width || 1, type.width);
      encodeArrayElements(array, pointer);
      arrayBuffers.set(pointer, { handle: resolveReference(handle), kind, pointer });
      writeIsCopy(guest, guest.getX(2));
      setReturn(guest, pointer);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  };
  const releaseArrayElements = (guest, kind, critical = false) => {
    const handle = guest.getX(1);
    const pointer = guest.getX(2);
    const mode = Number(BigInt.asIntN(32, guest.getX(3)));
    const buffer = arrayBuffers.get(pointer);
    if (!buffer || buffer.handle !== resolveReference(handle) || buffer.kind !== kind
        || Boolean(buffer.critical) !== critical || ![0, 1, 2].includes(mode)) {
      setPendingException("java/lang/IllegalArgumentException", "Invalid JNI primitive array release");
      return;
    }
    if (mode !== 2) decodeArrayElements(getPrimitiveArray(handle, kind), pointer);
    if (mode !== 1) arrayBuffers.delete(pointer);
  };
  const arrayRegion = (guest, kind, write) => {
    try {
      const array = getPrimitiveArray(guest.getX(1), kind);
      const start = readLength(guest.getX(2));
      const length = readLength(guest.getX(3));
      const type = primitiveArrayKinds[kind];
      const pointer = guest.getX(4);
      if (start < 0 || length < 0 || start + length > array.values.length
          || (length > 0 && pointer === 0n)) {
        throw new RangeError("JNI " + kind + " array region is out of bounds");
      }
      const bytes = new Uint8Array(length * type.width);
      const view = new DataView(bytes.buffer);
      if (write) {
        for (let index = 0; index < length; index++) {
          type.write(view, index * type.width, array.values[start + index]);
        }
        guest.writeGuest(pointer, bytes);
      } else {
        const source = guest.readGuest(pointer, bytes.length);
        bytes.set(source);
        for (let index = 0; index < length; index++) {
          array.values[start + index] = type.read(view, index * type.width);
        }
      }
    } catch (error) {
      setPendingException("java/lang/ArrayIndexOutOfBoundsException", String(error?.message ?? error));
    }
  };

  addJni(10, "GetSuperclass", guest => {
    try {
      const name = getClassName(guest.getX(1));
      const parent = classParentName(name);
      setReturn(guest, parent === null ? 0n : ensureClass(parent));
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(11, "IsAssignableFrom", guest => {
    try {
      const source = getClassName(guest.getX(1));
      const target = getClassName(guest.getX(2));
      setReturn(guest, isClassAssignable(source, target) ? 1n : 0n);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(27, "AllocObject", guest => {
    try { setReturn(guest, createObject(getClassName(guest.getX(1)))); }
    catch (error) {
      setPendingException("java/lang/InstantiationException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(28, "NewObject", guest => {
    const className = (() => {
      try { return getClassName(guest.getX(1)); } catch { return undefined; }
    })();
    const methodHandle = guest.getX(2);
    const method = methodIds.get(methodHandle);
    if (getPendingException() !== 0n || className === undefined || !method
        || method.isStatic || method.name !== "<init>" || method.className !== className) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI constructor method ID");
      setReturn(guest, 0n);
      return;
    }
    try {
      const args = readAarch64VariadicArguments(guest, method.signature, 3);
      const object = createObject(className);
      const before = getPendingException();
      invokeJavaMethod(guest, methodHandle, object, 0n, false, "V", args);
      setReturn(guest, getPendingException() === before ? object : 0n);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(29, "NewObjectV", guest => {
    const className = (() => {
      try { return getClassName(guest.getX(1)); } catch { return undefined; }
    })();
    const methodHandle = guest.getX(2);
    const method = methodIds.get(methodHandle);
    if (getPendingException() !== 0n || className === undefined || !method
        || method.isStatic || method.name !== "<init>" || method.className !== className) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI constructor method ID");
      setReturn(guest, 0n);
      return;
    }
    try {
      const args = readAarch64VaList(guest, method.signature, guest.getX(3));
      const object = createObject(className);
      const before = getPendingException();
      invokeJavaMethod(guest, methodHandle, object, 0n, false, "V", args);
      setReturn(guest, getPendingException() === before ? object : 0n);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(30, "NewObjectA", guest => {
    const className = (() => {
      try { return getClassName(guest.getX(1)); } catch { return undefined; }
    })();
    const methodHandle = guest.getX(2);
    const method = methodIds.get(methodHandle);
    if (getPendingException() !== 0n || className === undefined || !method
        || method.isStatic || method.name !== "<init>" || method.className !== className) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI constructor method ID");
      setReturn(guest, 0n);
      return;
    }
    const object = createObject(className);
    const before = getPendingException();
    invokeJavaMethod(guest, methodHandle, object, guest.getX(3), false, "V");
    setReturn(guest, getPendingException() === before ? object : 0n);
  });
  addJni(33, "GetMethodID", guest => {
    try {
      const className = getClassName(guest.getX(1));
      const name = readCString(guest, guest.getX(2));
      const signature = readCString(guest, guest.getX(3));
      if (!name || !signature.startsWith("(") || !signature.includes(")")) {
        throw new TypeError("Invalid JNI method name or signature");
      }
      parseMethodSignature(signature);
      const handle = host.allocateRuntime(8, 8);
      methodIds.set(handle, { className, name, signature, isStatic: false });
      setReturn(guest, handle);
    } catch (error) {
      setPendingException("java/lang/NoSuchMethodError", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(36, "CallObjectMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "L"));
  addJni(39, "CallBooleanMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "Z"));
  addJni(42, "CallByteMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "B"));
  addJni(45, "CallCharMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "C"));
  addJni(48, "CallShortMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "S"));
  addJni(51, "CallIntMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "I"));
  addJni(54, "CallLongMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "J"));
  addJni(57, "CallFloatMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "F"));
  addJni(60, "CallDoubleMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "D"));
  addJni(63, "CallVoidMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), false, "V"));
  const invokeInstanceV = (guest, returnKind) => {
    const method = methodIds.get(guest.getX(2));
    if (!method) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI method ID");
      setReturn(guest, 0n);
      return;
    }
    try {
      const args = readAarch64VaList(guest, method.signature, guest.getX(3));
      return invokeJavaMethod(guest, guest.getX(2), guest.getX(1), 0n, false, returnKind, args);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
    }
  };
  addJni(35, "CallObjectMethodV", guest => invokeInstanceV(guest, "L"));
  addJni(38, "CallBooleanMethodV", guest => invokeInstanceV(guest, "Z"));
  addJni(41, "CallByteMethodV", guest => invokeInstanceV(guest, "B"));
  addJni(44, "CallCharMethodV", guest => invokeInstanceV(guest, "C"));
  addJni(47, "CallShortMethodV", guest => invokeInstanceV(guest, "S"));
  addJni(50, "CallIntMethodV", guest => invokeInstanceV(guest, "I"));
  addJni(53, "CallLongMethodV", guest => invokeInstanceV(guest, "J"));
  addJni(56, "CallFloatMethodV", guest => invokeInstanceV(guest, "F"));
  addJni(59, "CallDoubleMethodV", guest => invokeInstanceV(guest, "D"));
  addJni(62, "CallVoidMethodV", guest => invokeInstanceV(guest, "V"));
  const invokeInstanceVariadic = (guest, returnKind) => {
    const method = methodIds.get(guest.getX(2));
    if (!method || method.isStatic) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI method ID");
      setReturn(guest, 0n);
      return;
    }
    try {
      const args = readAarch64VariadicArguments(guest, method.signature, 3);
      return invokeJavaMethod(guest, guest.getX(2), guest.getX(1), 0n, false, returnKind, args);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
    }
  };
  addJni(34, "CallObjectMethod", guest => invokeInstanceVariadic(guest, "L"));
  addJni(37, "CallBooleanMethod", guest => invokeInstanceVariadic(guest, "Z"));
  addJni(40, "CallByteMethod", guest => invokeInstanceVariadic(guest, "B"));
  addJni(43, "CallCharMethod", guest => invokeInstanceVariadic(guest, "C"));
  addJni(46, "CallShortMethod", guest => invokeInstanceVariadic(guest, "S"));
  addJni(49, "CallIntMethod", guest => invokeInstanceVariadic(guest, "I"));
  addJni(52, "CallLongMethod", guest => invokeInstanceVariadic(guest, "J"));
  addJni(55, "CallFloatMethod", guest => invokeInstanceVariadic(guest, "F"));
  addJni(58, "CallDoubleMethod", guest => invokeInstanceVariadic(guest, "D"));
  addJni(61, "CallVoidMethod", guest => invokeInstanceVariadic(guest, "V"));
  addJni(94, "GetFieldID", guest => {
    try {
      const handle = createFieldId(getClassName(guest.getX(1)),
        readCString(guest, guest.getX(2)), readCString(guest, guest.getX(3)), false);
      if (handle === 0n) throw new TypeError("Invalid JNI field signature");
      setReturn(guest, handle);
    } catch (error) {
      setPendingException("java/lang/NoSuchFieldError", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(95, "GetObjectField", guest => {
    const value = getFieldValue(guest, false, "object");
    setReturn(guest, value === 0n ? 0n : createReference(value, 1));
  });
  addJni(96, "GetBooleanField", guest => setReturn(guest, getFieldValue(guest, false, "Z")));
  addJni(97, "GetByteField", guest => setReturn(guest, getFieldValue(guest, false, "B")));
  addJni(98, "GetCharField", guest => setReturn(guest, getFieldValue(guest, false, "C")));
  addJni(99, "GetShortField", guest => setReturn(guest, getFieldValue(guest, false, "S")));
  addJni(100, "GetIntField", guest => setReturn(guest, getFieldValue(guest, false, "I")));
  addJni(101, "GetLongField", guest => setReturn(guest, getFieldValue(guest, false, "J")));
  addJni(102, "GetFloatField", guest => setFloatReturn(guest, getFieldValue(guest, false, "F")));
  addJni(103, "GetDoubleField", guest => setDoubleReturn(guest, getFieldValue(guest, false, "D")));
  addJni(104, "SetObjectField", guest => setFieldValue(guest, false, "object", guest.getX(3)));
  addJni(105, "SetBooleanField", guest => setFieldValue(guest, false, "Z", guest.getX(3)));
  addJni(106, "SetByteField", guest => setFieldValue(guest, false, "B", guest.getX(3)));
  addJni(107, "SetCharField", guest => setFieldValue(guest, false, "C", guest.getX(3)));
  addJni(108, "SetShortField", guest => setFieldValue(guest, false, "S", guest.getX(3)));
  addJni(109, "SetIntField", guest => setFieldValue(guest, false, "I", guest.getX(3)));
  addJni(110, "SetLongField", guest => setFieldValue(guest, false, "J", guest.getX(3)));
  addJni(111, "SetFloatField", guest => setFieldValue(guest, false, "F", getFloatArgument(guest)));
  addJni(112, "SetDoubleField", guest => setFieldValue(guest, false, "D", getDoubleArgument(guest)));
  addJni(113, "GetStaticMethodID", guest => {
    try {
      const className = getClassName(guest.getX(1));
      const name = readCString(guest, guest.getX(2));
      const signature = readCString(guest, guest.getX(3));
      if (!name || !signature.startsWith("(") || !signature.includes(")")) {
        throw new TypeError("Invalid JNI static method name or signature");
      }
      parseMethodSignature(signature);
      const handle = host.allocateRuntime(8, 8);
      methodIds.set(handle, { className, name, signature, isStatic: true });
      setReturn(guest, handle);
    } catch (error) {
      setPendingException("java/lang/NoSuchMethodError", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(116, "CallStaticObjectMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "L"));
  addJni(119, "CallStaticBooleanMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "Z"));
  addJni(122, "CallStaticByteMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "B"));
  addJni(125, "CallStaticCharMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "C"));
  addJni(128, "CallStaticShortMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "S"));
  addJni(131, "CallStaticIntMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "I"));
  addJni(134, "CallStaticLongMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "J"));
  addJni(137, "CallStaticFloatMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "F"));
  addJni(140, "CallStaticDoubleMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "D"));
  addJni(143, "CallStaticVoidMethodA", guest => invokeJavaMethod(
    guest, guest.getX(2), guest.getX(1), guest.getX(3), true, "V"));
  const invokeStaticV = (guest, returnKind) => {
    const method = methodIds.get(guest.getX(2));
    if (!method || !method.isStatic) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI static method ID");
      setReturn(guest, 0n);
      return;
    }
    try {
      const args = readAarch64VaList(guest, method.signature, guest.getX(3));
      return invokeJavaMethod(guest, guest.getX(2), guest.getX(1), 0n, true, returnKind, args);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
    }
  };
  addJni(115, "CallStaticObjectMethodV", guest => invokeStaticV(guest, "L"));
  addJni(118, "CallStaticBooleanMethodV", guest => invokeStaticV(guest, "Z"));
  addJni(121, "CallStaticByteMethodV", guest => invokeStaticV(guest, "B"));
  addJni(124, "CallStaticCharMethodV", guest => invokeStaticV(guest, "C"));
  addJni(127, "CallStaticShortMethodV", guest => invokeStaticV(guest, "S"));
  addJni(130, "CallStaticIntMethodV", guest => invokeStaticV(guest, "I"));
  addJni(133, "CallStaticLongMethodV", guest => invokeStaticV(guest, "J"));
  addJni(136, "CallStaticFloatMethodV", guest => invokeStaticV(guest, "F"));
  addJni(139, "CallStaticDoubleMethodV", guest => invokeStaticV(guest, "D"));
  addJni(142, "CallStaticVoidMethodV", guest => invokeStaticV(guest, "V"));
  const invokeStaticVariadic = (guest, returnKind) => {
    const method = methodIds.get(guest.getX(2));
    if (!method || !method.isStatic) {
      setPendingException("java/lang/NoSuchMethodError", "Invalid JNI static method ID");
      setReturn(guest, 0n);
      return;
    }
    try {
      const args = readAarch64VariadicArguments(guest, method.signature, 3);
      return invokeJavaMethod(guest, guest.getX(2), guest.getX(1), 0n, true, returnKind, args);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      if (returnKind === "F") setFloatReturn(guest, 0);
      else if (returnKind === "D") setDoubleReturn(guest, 0);
      else setReturn(guest, 0n);
    }
  };
  addJni(114, "CallStaticObjectMethod", guest => invokeStaticVariadic(guest, "L"));
  addJni(117, "CallStaticBooleanMethod", guest => invokeStaticVariadic(guest, "Z"));
  addJni(120, "CallStaticByteMethod", guest => invokeStaticVariadic(guest, "B"));
  addJni(123, "CallStaticCharMethod", guest => invokeStaticVariadic(guest, "C"));
  addJni(126, "CallStaticShortMethod", guest => invokeStaticVariadic(guest, "S"));
  addJni(129, "CallStaticIntMethod", guest => invokeStaticVariadic(guest, "I"));
  addJni(132, "CallStaticLongMethod", guest => invokeStaticVariadic(guest, "J"));
  addJni(135, "CallStaticFloatMethod", guest => invokeStaticVariadic(guest, "F"));
  addJni(138, "CallStaticDoubleMethod", guest => invokeStaticVariadic(guest, "D"));
  addJni(141, "CallStaticVoidMethod", guest => invokeStaticVariadic(guest, "V"));
  addJni(144, "GetStaticFieldID", guest => {
    try {
      const handle = createFieldId(getClassName(guest.getX(1)),
        readCString(guest, guest.getX(2)), readCString(guest, guest.getX(3)), true);
      if (handle === 0n) throw new TypeError("Invalid JNI static field signature");
      setReturn(guest, handle);
    } catch (error) {
      setPendingException("java/lang/NoSuchFieldError", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(145, "GetStaticObjectField", guest => {
    const value = getFieldValue(guest, true, "object");
    setReturn(guest, value === 0n ? 0n : createReference(value, 1));
  });
  addJni(146, "GetStaticBooleanField", guest => setReturn(guest, getFieldValue(guest, true, "Z")));
  addJni(147, "GetStaticByteField", guest => setReturn(guest, getFieldValue(guest, true, "B")));
  addJni(148, "GetStaticCharField", guest => setReturn(guest, getFieldValue(guest, true, "C")));
  addJni(149, "GetStaticShortField", guest => setReturn(guest, getFieldValue(guest, true, "S")));
  addJni(150, "GetStaticIntField", guest => setReturn(guest, getFieldValue(guest, true, "I")));
  addJni(151, "GetStaticLongField", guest => setReturn(guest, getFieldValue(guest, true, "J")));
  addJni(152, "GetStaticFloatField", guest => setFloatReturn(guest, getFieldValue(guest, true, "F")));
  addJni(153, "GetStaticDoubleField", guest => setDoubleReturn(guest, getFieldValue(guest, true, "D")));
  addJni(154, "SetStaticObjectField", guest => setFieldValue(guest, true, "object", guest.getX(3)));
  addJni(155, "SetStaticBooleanField", guest => setFieldValue(guest, true, "Z", guest.getX(3)));
  addJni(156, "SetStaticByteField", guest => setFieldValue(guest, true, "B", guest.getX(3)));
  addJni(157, "SetStaticCharField", guest => setFieldValue(guest, true, "C", guest.getX(3)));
  addJni(158, "SetStaticShortField", guest => setFieldValue(guest, true, "S", guest.getX(3)));
  addJni(159, "SetStaticIntField", guest => setFieldValue(guest, true, "I", guest.getX(3)));
  addJni(160, "SetStaticLongField", guest => setFieldValue(guest, true, "J", guest.getX(3)));
  addJni(161, "SetStaticFloatField", guest => setFieldValue(guest, true, "F", getFloatArgument(guest)));
  addJni(162, "SetStaticDoubleField", guest => setFieldValue(guest, true, "D", getDoubleArgument(guest)));

  addJni(4, "GetVersion", guest => setReturn(guest, JNI_VERSION_1_6));

  addJni(163, "NewString", guest => {
    try {
      const length = readLength(guest.getX(2));
      if (length < 0 || length > 1_000_000) throw new RangeError("Invalid JNI string length");
      const bytes = guest.readGuest(guest.getX(1), length * 2);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let value = "";
      for (let index = 0; index < length; index++) value += String.fromCharCode(view.getUint16(index * 2, true));
      setReturn(guest, newString(value));
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(164, "GetStringLength", guest => {
    const value = getString(guest.getX(1));
    setReturn(guest, value === undefined ? 0n : BigInt(value.length));
  });
  const getStringChars = (guest, kind = "utf16") => {
    try {
      const value = getString(guest.getX(1));
      if (value === undefined) throw new TypeError("Invalid JNI string reference");
      const bytes = new Uint8Array(value.length * 2);
      const view = new DataView(bytes.buffer);
      for (let index = 0; index < value.length; index++) view.setUint16(index * 2, value.charCodeAt(index), true);
      const pointer = host.allocateRuntime(bytes.length + 2, 2);
      guest.writeGuest(pointer, bytes);
      guest.writeGuest(pointer + BigInt(bytes.length), Uint8Array.of(0, 0));
      writeIsCopy(guest, guest.getX(2));
      utfBuffers.set(pointer, { string: guest.getX(1), kind });
      setReturn(guest, pointer);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  };
  addJni(165, "GetStringChars", guest => getStringChars(guest, "utf16"));
  addJni(224, "GetStringCritical", guest => getStringChars(guest, "utf16-critical"));
  const releaseStringBuffer = (guest, kind) => {
    const stringHandle = guest.getX(1);
    const pointer = guest.getX(2);
    const buffer = utfBuffers.get(pointer);
    if (!buffer || buffer.kind !== kind
        || resolveReference(buffer.string) !== resolveReference(stringHandle)) {
      setPendingException("java/lang/IllegalArgumentException", "Invalid JNI string buffer release");
      return;
    }
    utfBuffers.delete(pointer);
  };
  addJni(166, "ReleaseStringChars", guest => releaseStringBuffer(guest, "utf16"));
  addJni(225, "ReleaseStringCritical", guest => releaseStringBuffer(guest, "utf16-critical"));
  addJni(167, "NewStringUTF", guest => {
    try {
      const value = decodeModifiedUtf8(readBytesCString(guest, guest.getX(1)));
      setReturn(guest, newString(value));
    } catch (error) { setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(168, "GetStringUTFLength", guest => {
    const value = getString(guest.getX(1));
    setReturn(guest, value === undefined ? 0n : BigInt(encodeModifiedUtf8(value).length));
  });
  addJni(169, "GetStringUTFChars", guest => {
    try {
      const value = getString(guest.getX(1));
      if (value === undefined) throw new TypeError("Invalid JNI string reference");
      const bytes = encodeModifiedUtf8(value);
      const pointer = host.allocateRuntime(bytes.length + 1, 1);
      const terminated = new Uint8Array(bytes.length + 1);
      terminated.set(bytes);
      guest.writeGuest(pointer, terminated);
      writeIsCopy(guest, guest.getX(2));
      utfBuffers.set(pointer, { string: guest.getX(1), kind: "modified-utf8" });
      setReturn(guest, pointer);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(170, "ReleaseStringUTFChars", guest => releaseStringBuffer(guest, "modified-utf8"));
  addJni(6, "FindClass", guest => {
    try {
      const name = readCString(guest, guest.getX(1));
      setReturn(guest, ensureClass(name));
    } catch (error) {
      setPendingException("java/lang/NoClassDefFoundError", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(31, "GetObjectClass", guest => {
    const name = objectClassName(guest.getX(1));
    setReturn(guest, name === null ? 0n : ensureClass(name));
  });
  addJni(32, "IsInstanceOf", guest => {
    const actual = objectClassName(guest.getX(1));
    const expected = classNamesByHandle.get(guest.getX(2));
    setReturn(guest, actual === null && guest.getX(1) === 0n ? 1n
      : actual !== null && expected !== undefined && isClassAssignable(actual, expected) ? 1n : 0n);
  });
  addJni(13, "Throw", guest => {
    const throwable = resolveReference(guest.getX(1));
    if (!exceptions.has(throwable)) setReturn(guest, JNI_ERR);
    else {
      if (getPendingException() === 0n) pendingExceptionsByThread.set(threadId(), throwable);
      setReturn(guest, JNI_OK);
    }
  });
  addJni(14, "ThrowNew", guest => {
    try {
      const className = classNameForReference(guest.getX(1));
      if (className === undefined) {
        setReturn(guest, JNI_ERR);
        return;
      }
      const message = guest.getX(2) === 0n ? "" : decodeModifiedUtf8(readBytesCString(guest, guest.getX(2)));
      const throwable = createException(className, message);
      if (getPendingException() === 0n) pendingExceptionsByThread.set(threadId(), throwable);
      setReturn(guest, JNI_OK);
    } catch {
      setReturn(guest, JNI_ERR);
    }
  });
  addJni(15, "ExceptionOccurred", guest => setReturn(guest, getPendingException()));
  addJni(16, "ExceptionDescribe", guest => {
    // Keep the exception available; the browser host may inspect jni.exceptions.
  });
  addJni(17, "ExceptionClear", () => { pendingExceptionsByThread.delete(threadId()); });
  addJni(18, "FatalError", guest => {
    const message = guest.getX(1) === 0n ? "JNI FatalError" : readCString(guest, guest.getX(1));
    throw new Error("JNI FatalError: " + message);
  });
  addJni(19, "PushLocalFrame", guest => {
    const capacity = Number(BigInt.asIntN(32, guest.getX(1)));
    if (capacity < 0 || capacity > 1_000_000) {
      setReturn(guest, JNI_ERR);
      return;
    }
    localFramesForThread().push([]);
    setReturn(guest, JNI_OK);
  });
  addJni(20, "PopLocalFrame", guest => {
    if (localFramesForThread().length <= 1) {
      setPendingException("java/lang/IllegalStateException", "No JNI local frame to pop");
      setReturn(guest, 0n);
      return;
    }
    const result = resolveReference(guest.getX(1));
    const frame = localFramesForThread().pop();
    for (const reference of frame) {
      referenceTargets.delete(reference);
      referenceTypes.delete(reference);
      localReferenceOwners.delete(reference);
    }
    setReturn(guest, result === 0n ? 0n : createReference(result, 1));
  });
  const createReference = (handle, type) => {
    const target = resolveReference(handle);
    if (target === 0n) return 0n;
    if (!isKnownObject(target)) return 0n;
    const reference = host.allocateRuntime(8, 8);
    if (type === 1) {
      referenceTargets.set(reference, target);
      referenceTypes.set(reference, type);
      localReferenceOwners.set(reference, threadId());
      localFramesForThread()[localFramesForThread().length - 1].push(reference);
    } else {
      globalReferenceTargets.set(reference, target);
      globalReferenceTypes.set(reference, type);
    }
    return reference;
  };
  const deleteGlobalReference = handle => {
    const reference = BigInt(handle);
    globalReferenceTargets.delete(reference);
    globalReferenceTypes.delete(reference);
  };
  const deleteLocalReference = handle => {
    const reference = BigInt(handle);
    if (!localReferenceOwners.has(reference)) return;
    if (localReferenceOwners.get(reference) !== threadId()) {
      throw new TypeError("JNI local reference deleted from a different guest thread");
    }
    referenceTargets.delete(reference);
    referenceTypes.delete(reference);
    localReferenceOwners.delete(reference);
    for (const frame of localFramesForThread()) {
      const index = frame.indexOf(reference);
      if (index >= 0) frame.splice(index, 1);
    }
  };
  addJni(21, "NewGlobalRef", guest => setReturn(guest, createReference(guest.getX(1), 2)));
  addJni(22, "DeleteGlobalRef", guest => deleteGlobalReference(guest.getX(1)));
  addJni(23, "DeleteLocalRef", guest => deleteLocalReference(guest.getX(1)));
  addJni(24, "IsSameObject", guest => setReturn(guest,
    resolveReference(guest.getX(1)) === resolveReference(guest.getX(2)) ? 1n : 0n));
  addJni(25, "NewLocalRef", guest => setReturn(guest, createReference(guest.getX(1), 1)));
  addJni(26, "EnsureLocalCapacity", guest => setReturn(guest,
    Number(BigInt.asIntN(32, guest.getX(1))) < 0 ? JNI_ERR : JNI_OK));
  addJni(172, "NewObjectArray", guest => {
    const length = readLength(guest.getX(1));
    if (length < 0) {
      setPendingException("java/lang/NegativeArraySizeException", "Negative JNI object array length");
      setReturn(guest, 0n);
      return;
    }
    if (length > 1_000_000) {
      setPendingException("java/lang/OutOfMemoryError", "JNI object array exceeds the host allocation limit");
      setReturn(guest, 0n);
      return;
    }
    const classHandle = guest.getX(2);
    const componentClassName = classNameForReference(classHandle);
    if (classHandle === 0n) {
      setPendingException("java/lang/NullPointerException", "JNI object array component class is null");
      setReturn(guest, 0n);
      return;
    }
    if (componentClassName === undefined) {
      setPendingException("java/lang/IllegalArgumentException", "Invalid JNI object array component class");
      setReturn(guest, 0n);
      return;
    }
    const initial = resolveReference(guest.getX(3));
    if (initial !== 0n) {
      const initialClass = objectClassName(initial);
      if (initialClass === null) {
        setPendingException("java/lang/IllegalArgumentException", "Invalid JNI object array initial element");
        setReturn(guest, 0n);
        return;
      }
      if (!isClassAssignable(initialClass, componentClassName)) {
        setPendingException("java/lang/ArrayStoreException",
          "Initial element is not assignable to the object array component");
        setReturn(guest, 0n);
        return;
      }
    }
    try {
      const handle = host.allocateRuntime(8, 8);
      const componentDescriptor = componentClassName.startsWith("[")
        ? componentClassName : "L" + componentClassName + ";";
      arrays.set(handle, {
        kind: "object", className: "[" + componentDescriptor,
        componentClassName, values: BigInt64Array.from({ length }, () => initial)
      });
      setReturn(guest, handle);
    } catch (error) {
      setPendingException("java/lang/OutOfMemoryError", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(173, "GetObjectArrayElement", guest => {
    try {
      const array = arrays.get(resolveReference(guest.getX(1)));
      const index = readLength(guest.getX(2));
      if (!array || array.kind !== "object" || index < 0 || index >= array.values.length) {
        throw new RangeError("Invalid JNI object array index");
      }
      const value = array.values[index];
      setReturn(guest, value === 0n ? 0n : createReference(value, 1));
    } catch (error) {
      setPendingException("java/lang/ArrayIndexOutOfBoundsException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(174, "SetObjectArrayElement", guest => {
    try {
      const array = arrays.get(resolveReference(guest.getX(1)));
      const index = readLength(guest.getX(2));
      const value = resolveReference(guest.getX(3));
      if (!array || array.kind !== "object" || index < 0 || index >= array.values.length) {
        throw new RangeError("Invalid JNI object array index");
      }
      if (value !== 0n && !isClassAssignable(objectClassName(value), array.componentClassName)) {
        setPendingException("java/lang/ArrayStoreException", "Object is not assignable to object array component");
        return;
      }
      array.values[index] = value;
    } catch (error) {
      setPendingException("java/lang/ArrayIndexOutOfBoundsException", String(error?.message ?? error));
    }
  });
  addJni(171, "GetArrayLength", guest => {
    const array = arrays.get(resolveReference(guest.getX(1)));
    if (!array) {
      setPendingException("java/lang/IllegalArgumentException", "Invalid JNI array reference");
      setReturn(guest, 0n);
    } else setReturn(guest, array.values.length);
  });
  addJni(175, "NewBooleanArray", guest => {
    try { setReturn(guest, createPrimitiveArray("boolean", readLength(guest.getX(1)))); }
    catch (error) { setPendingException("java/lang/NegativeArraySizeException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(176, "NewByteArray", guest => {
    try { setReturn(guest, createPrimitiveArray("byte", readLength(guest.getX(1)))); }
    catch (error) { setPendingException("java/lang/NegativeArraySizeException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(177, "NewCharArray", guest => {
    try { setReturn(guest, createPrimitiveArray("char", readLength(guest.getX(1)))); }
    catch (error) { setPendingException("java/lang/NegativeArraySizeException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(178, "NewShortArray", guest => {
    try { setReturn(guest, createPrimitiveArray("short", readLength(guest.getX(1)))); }
    catch (error) { setPendingException("java/lang/NegativeArraySizeException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(179, "NewIntArray", guest => {
    try { setReturn(guest, createPrimitiveArray("int", readLength(guest.getX(1)))); }
    catch (error) { setPendingException("java/lang/NegativeArraySizeException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(181, "NewFloatArray", guest => {
    try { setReturn(guest, createPrimitiveArray("float", readLength(guest.getX(1)))); }
    catch (error) { setPendingException("java/lang/NegativeArraySizeException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(182, "NewDoubleArray", guest => {
    try { setReturn(guest, createPrimitiveArray("double", readLength(guest.getX(1)))); }
    catch (error) { setPendingException("java/lang/NegativeArraySizeException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(180, "NewLongArray", guest => {
    try { setReturn(guest, createPrimitiveArray("long", readLength(guest.getX(1)))); }
    catch (error) { setPendingException("java/lang/NegativeArraySizeException", String(error?.message ?? error)); setReturn(guest, 0n); }
  });
  addJni(183, "GetBooleanArrayElements", guest => getArrayElements(guest, "boolean"));
  addJni(184, "GetByteArrayElements", guest => getArrayElements(guest, "byte"));
  addJni(185, "GetCharArrayElements", guest => getArrayElements(guest, "char"));
  addJni(186, "GetShortArrayElements", guest => getArrayElements(guest, "short"));
  addJni(187, "GetIntArrayElements", guest => getArrayElements(guest, "int"));
  addJni(188, "GetLongArrayElements", guest => getArrayElements(guest, "long"));
  addJni(189, "GetFloatArrayElements", guest => getArrayElements(guest, "float"));
  addJni(190, "GetDoubleArrayElements", guest => getArrayElements(guest, "double"));
  addJni(191, "ReleaseBooleanArrayElements", guest => releaseArrayElements(guest, "boolean"));
  addJni(192, "ReleaseByteArrayElements", guest => releaseArrayElements(guest, "byte"));
  addJni(193, "ReleaseCharArrayElements", guest => releaseArrayElements(guest, "char"));
  addJni(194, "ReleaseShortArrayElements", guest => releaseArrayElements(guest, "short"));
  addJni(195, "ReleaseIntArrayElements", guest => releaseArrayElements(guest, "int"));
  addJni(196, "ReleaseLongArrayElements", guest => releaseArrayElements(guest, "long"));
  addJni(197, "ReleaseFloatArrayElements", guest => releaseArrayElements(guest, "float"));
  addJni(198, "ReleaseDoubleArrayElements", guest => releaseArrayElements(guest, "double"));
  addJni(199, "GetBooleanArrayRegion", guest => arrayRegion(guest, "boolean", true));
  addJni(200, "GetByteArrayRegion", guest => arrayRegion(guest, "byte", true));
  addJni(201, "GetCharArrayRegion", guest => arrayRegion(guest, "char", true));
  addJni(202, "GetShortArrayRegion", guest => arrayRegion(guest, "short", true));
  addJni(203, "GetIntArrayRegion", guest => arrayRegion(guest, "int", true));
  addJni(204, "GetLongArrayRegion", guest => arrayRegion(guest, "long", true));
  addJni(205, "GetFloatArrayRegion", guest => arrayRegion(guest, "float", true));
  addJni(206, "GetDoubleArrayRegion", guest => arrayRegion(guest, "double", true));
  addJni(207, "SetBooleanArrayRegion", guest => arrayRegion(guest, "boolean", false));
  addJni(208, "SetByteArrayRegion", guest => arrayRegion(guest, "byte", false));
  addJni(209, "SetCharArrayRegion", guest => arrayRegion(guest, "char", false));
  addJni(210, "SetShortArrayRegion", guest => arrayRegion(guest, "short", false));
  addJni(211, "SetIntArrayRegion", guest => arrayRegion(guest, "int", false));
  addJni(212, "SetLongArrayRegion", guest => arrayRegion(guest, "long", false));
  addJni(213, "SetFloatArrayRegion", guest => arrayRegion(guest, "float", false));
  addJni(214, "SetDoubleArrayRegion", guest => arrayRegion(guest, "double", false));
  addJni(220, "GetStringRegion", guest => {
    try {
      const value = getString(guest.getX(1));
      const start = readLength(guest.getX(2));
      const length = readLength(guest.getX(3));
      if (value === undefined || start < 0 || length < 0 || start + length > value.length) {
        throw new RangeError("JNI string region is out of bounds");
      }
      const bytes = new Uint8Array(length * 2);
      const view = new DataView(bytes.buffer);
      for (let index = 0; index < length; index++) {
        view.setUint16(index * 2, value.charCodeAt(start + index), true);
      }
      guest.writeGuest(guest.getX(4), bytes);
    } catch (error) { setPendingException("java/lang/StringIndexOutOfBoundsException", String(error?.message ?? error)); }
  });
  addJni(221, "GetStringUTFRegion", guest => {
    try {
      const value = getString(guest.getX(1));
      const start = readLength(guest.getX(2));
      const length = readLength(guest.getX(3));
      if (value === undefined || start < 0 || length < 0 || start + length > value.length) {
        throw new RangeError("JNI UTF string region is out of bounds");
      }
      guest.writeGuest(guest.getX(4), encodeModifiedUtf8(value.slice(start, start + length)));
    } catch (error) { setPendingException("java/lang/StringIndexOutOfBoundsException", String(error?.message ?? error)); }
  });
  addJni(222, "GetPrimitiveArrayCritical", guest => {
    try {
      const handle = guest.getX(1);
      const array = getPrimitiveArray(handle);
      const type = primitiveArrayKinds[array.kind];
      const pointer = host.allocateRuntime(array.values.length * type.width || 1, type.width);
      encodeArrayElements(array, pointer);
      arrayBuffers.set(pointer, { handle: resolveReference(handle), kind: array.kind, pointer, critical: true });
      writeIsCopy(guest, guest.getX(2));
      setReturn(guest, pointer);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(223, "ReleasePrimitiveArrayCritical", guest => {
    const pointer = guest.getX(2);
    const buffer = arrayBuffers.get(pointer);
    if (!buffer || !buffer.critical) {
      setPendingException("java/lang/IllegalArgumentException", "Invalid JNI critical array release");
      return;
    }
    releaseArrayElements(guest, buffer.kind, true);
  });
  // GetStringCritical and ReleaseStringCritical are registered with their own
  // handlers above so their buffers can only be released by the matching API.
  addJni(226, "NewWeakGlobalRef", guest =>
    setReturn(guest, createReference(guest.getX(1), 3)));
  addJni(227, "DeleteWeakGlobalRef", guest => deleteReference(guest.getX(1)));
  addJni(217, "MonitorEnter", guest => {
    const reference = resolveReference(guest.getX(1));
    if (reference === 0n || !isKnownObject(reference)) {
      setPendingException("java/lang/IllegalArgumentException", "Invalid JNI monitor object");
      setReturn(guest, JNI_ERR);
      return;
    }
    try {
      if (monitorManager) monitorManager.enter(reference);
      else monitors.set(reference, (monitors.get(reference) ?? 0) + 1);
      setReturn(guest, JNI_OK);
    } catch (error) {
      setPendingException("java/lang/IllegalStateException", String(error?.message ?? error));
      setReturn(guest, JNI_ERR);
    }
  });
  addJni(218, "MonitorExit", guest => {
    const reference = resolveReference(guest.getX(1));
    if (reference === 0n) {
      setPendingException("java/lang/IllegalMonitorStateException", "JNI monitor is not held");
      setReturn(guest, JNI_ERR);
      return;
    }
    if (monitorManager) {
      if (!monitorManager.exit(reference)) {
        setPendingException("java/lang/IllegalMonitorStateException", "JNI monitor is not held by this thread");
        setReturn(guest, JNI_ERR);
        return;
      }
      setReturn(guest, JNI_OK);
      return;
    }
    const depth = monitors.get(reference) ?? 0;
    if (depth <= 0) {
      setPendingException("java/lang/IllegalMonitorStateException", "JNI monitor is not held");
      setReturn(guest, JNI_ERR);
      return;
    }
    if (depth === 1) monitors.delete(reference);
    else monitors.set(reference, depth - 1);
    setReturn(guest, JNI_OK);
  });
  addJni(215, "RegisterNatives", guest => {
    try {
      const className = classNameForReference(guest.getX(1));
      const methodsAddress = guest.getX(2);
      const count = Number(BigInt.asIntN(32, guest.getX(3)));
      if (className === undefined || methodsAddress === 0n || count < 0 || count > 65536) {
        setReturn(guest, JNI_ERR);
        return;
      }
      const methods = [];
      for (let index = 0; index < count; index++) {
        const record = guest.readGuest(methodsAddress + BigInt(index * 24), 24);
        const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
        const name = readCString(guest, view.getBigUint64(0, true));
        const signature = readCString(guest, view.getBigUint64(8, true));
        const functionAddress = view.getBigUint64(16, true);
        if (!guest.moduleFor(functionAddress) && !guest.imports.has(functionAddress)) {
          setReturn(guest, JNI_ERR);
          return;
        }
        methods.push({ name, signature, address: functionAddress });
        if (className === "com/google/androidgamesdk/GameActivity" && name === "onSurfaceRedrawNeededNative") {
          console.log("[JNI-REG] GameActivity.onSurfaceRedrawNeededNative @0x" + functionAddress.toString(16) + " sig=" + signature);
        }
      }
      registeredNatives.set(className, methods);
      setReturn(guest, JNI_OK);
    } catch {
      setReturn(guest, JNI_ERR);
    }
  });
  addJni(216, "UnregisterNatives", guest => {
    const className = classNameForReference(guest.getX(1));
    if (className === undefined) setReturn(guest, JNI_ERR);
    else {
      registeredNatives.delete(className);
      setReturn(guest, JNI_OK);
    }
  });
  addJni(219, "GetJavaVM", guest => {
    if (guest.getX(1) === 0n) setReturn(guest, JNI_ERR);
    else {
      writePointer(guest, guest.getX(1), javaVmPointer);
      setReturn(guest, JNI_OK);
    }
  });
  addJni(228, "ExceptionCheck", guest => setReturn(guest, getPendingException() === 0n ? 0n : 1n));
  addJni(229, "NewDirectByteBuffer", guest => {
    try {
      const address = guest.getX(1);
      const capacity = guest.getX(2);
      if (capacity < 0n || capacity > 0x7fffffffn
          || (capacity > 0n && address === 0n)) {
        throw new RangeError("Invalid JNI direct buffer address or capacity");
      }
      if (capacity > 0n) guest.readGuest(address, Number(capacity));
      const handle = host.allocateRuntime(8, 8);
      directBuffers.set(handle, { address, capacity });
      setReturn(guest, handle);
    } catch (error) {
      setPendingException("java/lang/IllegalArgumentException", String(error?.message ?? error));
      setReturn(guest, 0n);
    }
  });
  addJni(230, "GetDirectBufferAddress", guest => {
    const buffer = directBuffers.get(resolveReference(guest.getX(1)));
    setReturn(guest, buffer?.address ?? 0n);
  });
  addJni(231, "GetDirectBufferCapacity", guest => {
    const buffer = directBuffers.get(resolveReference(guest.getX(1)));
    setReturn(guest, buffer ? buffer.capacity : -1n);
  });

  addJni(232, "GetObjectRefType", guest => {
    const reference = BigInt(guest.getX(1));
    if (reference === 0n) {
      setReturn(guest, 0n);
      return;
    }
    // Raw implementation handles are not JNI references. Only handles created
    // by NewLocalRef/NewGlobalRef (or JNI APIs returning a local ref) qualify.
    setReturn(guest, referenceTypes.get(reference) ?? globalReferenceTypes.get(reference) ?? 0);
  });

  for (let index = 4; index < JNI_ENV_TABLE_SIZE; index++) {
    writePointer(host, jniTable + BigInt(index * 8),
      jniFunctions.get(index) ?? unsupportedAddress);
  }
  writePointer(host, jniEnvPointer, jniTable);

  for (let index = 0; index < JNI_ENV_TABLE_SIZE; index++) {
    if (index >= 4 && !jniFunctions.has(index)) unsupported.push(index);
  }
  return {
    sharedJniState: sharedState.buffer ?? null,
    cleanupCurrentThread: () => {
      const id = threadId();
      attachedThreads.delete(id);
      releaseThreadLocalState(id);
    },
    javaVmPointer, javaVmTable, javaVmFunctionAddresses: Array.from(
      { length: 8 }, (_, index) => javaVmFunctions.get(index) ?? 0n),
    jniEnvPointer, jniTable,
    jniVersion: JNI_VERSION_1_6, registered, unsupported,
    classes, classNamesByHandle, objects, methodIds, fieldIds, staticFields, exceptions, arrays, arrayBuffers,
    directBuffers, monitors, monitorManager, get localFrames() { return localFramesForThread(); },
    referenceTargets, referenceTypes, localReferenceOwners,
    globalReferenceTargets, globalReferenceTypes,
    createJavaObject: className => {
      if (typeof className !== "string" || className.length === 0) {
        throw new TypeError("Java object class name must be a non-empty string");
      }
      return createObject(className.replaceAll(".", "/"));
    },
    setJavaField: (objectHandle, className, name, signature, value) => {
      const receiver = resolveReference(BigInt(objectHandle));
      const object = objects.get(receiver);
      const owner = String(className).replaceAll(".", "/");
      const kind = fieldKind(signature);
      // This host-side seeding API has no class-file field metadata to prove
      // inherited declarations. Only allow fields explicitly owned by the
      // concrete object class; JNI's normal field-ID path handles inheritance.
      if (!object || object.className !== owner
          || typeof name !== "string" || name.length === 0 || kind === null) {
        throw new TypeError("Invalid Java object, field owner, name, or descriptor");
      }
      let normalized = value;
      if (kind === "object") {
        const target = value == null ? 0n : resolveReference(BigInt(value));
        if (target !== 0n) {
          if (!isKnownObject(target)) throw new TypeError("Java object field value is not a known JNI reference");
          const expected = signature[0] === "L" ? signature.slice(1, -1)
            : signature[0] === "[" ? signature : "java/lang/Object";
          if (!isClassAssignable(objectClassName(target), expected)) {
            throw new TypeError("Java object field value has an incompatible class");
          }
        }
        normalized = target;
      } else if (kind === "F" || kind === "D") {
        normalized = Number(value);
        if (!Number.isFinite(normalized)) throw new RangeError("Java floating-point field value must be finite");
        if (kind === "F") normalized = Math.fround(normalized);
      } else normalized = normalizeFieldValue(kind, value);
      const fieldId = createFieldId(owner, name, signature, false);
      if (fieldId === 0n) throw new TypeError("Invalid Java field descriptor");
      object.fields.set(fieldId, normalized);
      return fieldId;
    },
    setJavaStaticField: (className, name, signature, value) => {
      const owner = String(className).replaceAll(".", "/");
      const kind = fieldKind(signature);
      if (!owner || typeof name !== "string" || name.length === 0 || kind === null) {
        throw new TypeError("Invalid Java static field owner, name, or descriptor");
      }
      ensureClass(owner);
      let normalized = value;
      if (kind === "object") {
        const target = value == null ? 0n : resolveReference(BigInt(value));
        if (target !== 0n) {
          if (!isKnownObject(target)) throw new TypeError("Java static object field value is not a known JNI reference");
          const expected = signature[0] === "L" ? signature.slice(1, -1)
            : signature[0] === "[" ? signature : "java/lang/Object";
          if (!isClassAssignable(objectClassName(target), expected)) {
            throw new TypeError("Java static object field value has an incompatible class");
          }
        }
        normalized = target;
      } else if (kind === "F" || kind === "D") {
        normalized = Number(value);
        if (!Number.isFinite(normalized)) throw new RangeError("Java static floating-point field value must be finite");
        if (kind === "F") normalized = Math.fround(normalized);
      } else normalized = normalizeFieldValue(kind, value);
      const fieldId = createFieldId(owner, name, signature, true);
      if (fieldId === 0n) throw new TypeError("Invalid Java static field descriptor");
      let values = staticFields.get(owner);
      if (!values) {
        values = sharedState.map("static-fields:" + owner);
        staticFields.set(owner, values);
      }
      values.set(fieldId, normalized);
      return fieldId;
    },
    createJavaString: value => newString(String(value)),
    getJavaString: handle => {
      if (handle == null || BigInt(handle) === 0n) return null;
      const value = getString(handle);
      if (value === undefined) throw new TypeError("JNI reference is not a Java String");
      return value;
    },
    readJavaByteArray: handle => {
      if (typeof handle !== "bigint" && typeof handle !== "number") {
        throw new TypeError("Invalid JNI byte array reference");
      }
      const array = arrays.get(resolveReference(handle));
      if (!array || array.kind !== "byte") throw new TypeError("JNI reference is not a Java byte array");
      return Uint8Array.from(array.values);
    },
    createJavaByteArray: values => {
      if (values == null || typeof values[Symbol.iterator] !== "function") {
        throw new TypeError("Java byte array values must be iterable");
      }
      const bytes = Array.from(values);
      if (bytes.length > 1_000_000 || bytes.some(value =>
        !Number.isInteger(value) || value < -128 || value > 255)) {
        throw new RangeError("Java byte array values must be signed or unsigned bytes");
      }
      const handle = createPrimitiveArray("byte", bytes.length);
      const array = arrays.get(handle);
      for (let index = 0; index < bytes.length; index++) {
        array.values[index] = bytes[index] > 127 ? bytes[index] - 256 : bytes[index];
      }
      return handle;
    },
    get pendingException() { return getPendingException(); },
    registeredNatives, strings, utfBuffers, javaMethodModules,
    installJavaMethodModules
  };
}
