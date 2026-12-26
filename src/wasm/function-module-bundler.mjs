/**
 * Migrated from pangrusak/EaglerRock runtime/wasm-module-bundler.mjs.
 * Combines compatible single-function AArch64 translation modules into one
 * address-dispatched WASM module. Original function bodies remain intact.
 * See docs/migration.md for the migration policy.
 */
/**
 * Combines the single-function modules emitted by Aarch64WasmEmitter into one
 * address-dispatched module. This keeps the original function bodies intact
 * while removing hundreds of thousands of WebAssembly.Instance objects.
 */

import { TABLE_OFFSET, WINDOW_SIZE, WINDOW_START } from "../runtime/reservation-window.mjs";

const MEMORY64_MAX_PAGES = 262144;

function readUleb(bytes, cursor) {
  let value = 0;
  let shift = 0;
  while (cursor.offset < bytes.length) {
    const byte = bytes[cursor.offset++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return value >>> 0;
    shift += 7;
    if (shift > 35) throw new RangeError("WASM unsigned LEB128 is too large");
  }
  throw new RangeError("Truncated WASM unsigned LEB128");
}

function writeUleb(out, value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("WASM vector or section length is invalid");
  }
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value !== 0) byte |= 0x80;
    out.push(byte);
  } while (value !== 0);
}

function writeSleb(out, input) {
  let value = BigInt(input);
  for (;;) {
    let byte = Number(value & 0x7fn);
    value >>= 7n;
    const done = (value === 0n && (byte & 0x40) === 0)
      || (value === -1n && (byte & 0x40) !== 0);
    if (!done) byte |= 0x80;
    out.push(byte);
    if (done) return;
  }
}

function appendBytes(out, bytes) {
  for (let index = 0; index < bytes.length; index++) out.push(bytes[index]);
}

function writeName(out, value) {
  const bytes = new TextEncoder().encode(value);
  writeUleb(out, bytes.length);
  appendBytes(out, bytes);
}

function readName(bytes, cursor) {
  const length = readUleb(bytes, cursor);
  if (cursor.offset + length > bytes.length) throw new RangeError("Truncated WASM name");
  const value = new TextDecoder().decode(bytes.subarray(cursor.offset, cursor.offset + length));
  cursor.offset += length;
  return value;
}

function extendMemory64Maximum(imports, maximumPages) {
  const cursor = { offset: 0 };
  if (readUleb(imports, cursor) !== 1
      || readName(imports, cursor) !== "env"
      || readName(imports, cursor) !== "memory"
      || imports[cursor.offset++] !== 0x02) {
    throw new TypeError("Cannot extend an unexpected WASM memory import");
  }
  const flags = readUleb(imports, cursor);
  if ((flags & 4) === 0 || (flags & 1) === 0) {
    throw new TypeError("Expected a bounded memory64 import");
  }
  readUleb(imports, cursor); // Minimum pages remain unchanged.
  const maximumStart = cursor.offset;
  readUleb(imports, cursor);
  const suffixStart = cursor.offset;
  if (suffixStart !== imports.length) throw new TypeError("Unexpected bytes after WASM memory import");
  const output = [];
  appendBytes(output, imports.subarray(0, maximumStart));
  writeUleb(output, maximumPages);
  appendBytes(output, imports.subarray(suffixStart));
  return Uint8Array.from(output);
}

function appendEnsureGuestPageType(typeSection) {
  const cursor = { offset: 0 };
  const count = readUleb(typeSection, cursor);
  const output = [];
  writeUleb(output, count + 1);
  appendBytes(output, typeSection.subarray(cursor.offset));
  output.push(0x60, 1, 0x7e, 1, 0x7e); // (i64) -> i64
  return Uint8Array.from(output);
}

function appendEnsureGuestPageImport(imports, typeIndex) {
  const cursor = { offset: 0 };
  if (readUleb(imports, cursor) !== 1) throw new TypeError("Expected one WASM memory import");
  const output = [];
  writeUleb(output, 2);
  appendBytes(output, imports.subarray(cursor.offset));
  writeName(output, "env");
  writeName(output, "ensureGuestPage");
  output.push(0x00); // function import
  writeUleb(output, typeIndex);
  return Uint8Array.from(output);
}

function section(out, id, payload) {
  out.push(id);
  writeUleb(out, payload.length);
  appendBytes(out, payload);
}

function readSignedLeb(bytes, cursor) {
  while (cursor.offset < bytes.length) {
    const byte = bytes[cursor.offset++];
    if ((byte & 0x80) === 0) return;
  }
  throw new RangeError("Truncated signed LEB128");
}

function remapWrapperCalls(body, functionOffset) {
  const output = [];
  const cursor = { offset: 0 };
  const localGroups = readUleb(body, cursor);
  writeUleb(output, localGroups);
  for (let index = 0; index < localGroups; index++) {
    const count = readUleb(body, cursor);
    const type = body[cursor.offset++];
    if (type === undefined) throw new RangeError("Truncated WASM local declaration");
    writeUleb(output, count);
    output.push(type);
  }

  while (cursor.offset < body.length) {
    const opcode = body[cursor.offset++];
    output.push(opcode);
    switch (opcode) {
      case 0x10: { // call
        const localIndex = readUleb(body, cursor);
        writeUleb(output, localIndex + functionOffset);
        break;
      }
      case 0x20: case 0x21: case 0x22: case 0x0c: case 0x0d:
        writeUleb(output, readUleb(body, cursor));
        break;
      case 0x41: case 0x42:
        {
          const start = cursor.offset;
          readSignedLeb(body, cursor);
          appendBytes(output, body.subarray(start, cursor.offset));
        }
        break;
      case 0x28: case 0x29: case 0x2a: case 0x2b: case 0x2c: case 0x2d:
      case 0x2e: case 0x2f: case 0x30: case 0x31: case 0x32: case 0x33:
      case 0x34: case 0x35: case 0x36: case 0x37: case 0x38: case 0x39:
      case 0x3a: case 0x3b: case 0x3c: case 0x3d: case 0x3e:
        writeUleb(output, readUleb(body, cursor));
        writeUleb(output, readUleb(body, cursor));
        break;
      case 0x02: case 0x03: case 0x04: { // block / loop / if
        const blockType = body[cursor.offset++];
        if (blockType === undefined) throw new RangeError("Truncated WASM block type");
        output.push(blockType);
        break;
      }
      case 0x05: case 0x0b: case 0x0f: case 0x1a:
      case 0x45: case 0x50: case 0x51: case 0x54: case 0x5a:
      case 0x6a: case 0x71: case 0x7c: case 0xad:
        break;
      default:
        throw new TypeError("Unexpected opcode in split-function run wrapper: 0x"
          + opcode.toString(16));
    }
  }
  return Uint8Array.from(output);
}

function parseFunctionModule(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61
      || bytes[2] !== 0x73 || bytes[3] !== 0x6d
      || bytes[4] !== 1 || bytes[5] !== 0 || bytes[6] !== 0 || bytes[7] !== 0) {
    throw new TypeError("Invalid EaglerRock WASM module header");
  }
  const sections = new Map();
  const cursor = { offset: 8 };
  while (cursor.offset < bytes.length) {
    const id = bytes[cursor.offset++];
    const size = readUleb(bytes, cursor);
    const end = cursor.offset + size;
    if (end > bytes.length) throw new RangeError("Truncated WASM section");
    if (id !== 0) {
      if (sections.has(id)) throw new TypeError("Duplicate WASM section " + id);
      sections.set(id, bytes.subarray(cursor.offset, end));
    }
    cursor.offset = end;
  }
  for (const id of [1, 2, 3, 7, 10]) {
    if (!sections.has(id)) throw new TypeError("Missing WASM section " + id);
  }
  const type = sections.get(1);
  const typeCursor = { offset: 0 };
  if (readUleb(type, typeCursor) !== 1 || type[typeCursor.offset++] !== 0x60
      || readUleb(type, typeCursor) !== 1 || type[typeCursor.offset++] !== 0x7f
      || readUleb(type, typeCursor) !== 0 || typeCursor.offset !== type.length) {
    throw new TypeError("WASM functions must use the EaglerRock (i32) -> () ABI");
  }

  const imports = sections.get(2);
  const importCursor = { offset: 0 };
  if (readUleb(imports, importCursor) !== 1
      || readName(imports, importCursor) !== "env"
      || readName(imports, importCursor) !== "memory"
      || imports[importCursor.offset++] !== 0x02) {
    throw new TypeError("WASM module must import only env.memory");
  }
  const memoryFlags = readUleb(imports, importCursor);
  if (memoryFlags !== 0 && memoryFlags !== 3 && memoryFlags !== 7) {
    throw new TypeError("Unsupported EaglerRock WASM memory limits");
  }
  readUleb(imports, importCursor);
  if ((memoryFlags & 1) !== 0) readUleb(imports, importCursor);
  if (importCursor.offset !== imports.length) {
    throw new TypeError("Unexpected WASM imports");
  }

  const functions = sections.get(3);
  const functionCursor = { offset: 0 };
  const functionCount = readUleb(functions, functionCursor);
  if (functionCount < 1) throw new TypeError("WASM module must declare at least one run function");
  for (let index = 0; index < functionCount; index++) {
    if (readUleb(functions, functionCursor) !== 0) {
      throw new TypeError("WASM helper functions must use function type zero");
    }
  }
  if (functionCursor.offset !== functions.length) {
    throw new TypeError("Malformed WASM function section");
  }

  const exports = sections.get(7);
  const exportCursor = { offset: 0 };
  if (readUleb(exports, exportCursor) !== 2
      || readName(exports, exportCursor) !== "memory"
      || exports[exportCursor.offset++] !== 0x02
      || readUleb(exports, exportCursor) !== 0
      || readName(exports, exportCursor) !== "run"
      || exports[exportCursor.offset++] !== 0x00) {
    throw new TypeError("WASM module must export memory and run");
  }
  const runIndex = readUleb(exports, exportCursor);
  if (runIndex >= functionCount || exportCursor.offset !== exports.length) {
    throw new TypeError("WASM run export references an invalid function");
  }

  const code = sections.get(10);
  const codeCursor = { offset: 0 };
  const bodyCount = readUleb(code, codeCursor);
  if (bodyCount !== functionCount) {
    throw new RangeError("WASM function and code section counts do not match");
  }
  const bodies = [];
  for (let index = 0; index < bodyCount; index++) {
    const bodySize = readUleb(code, codeCursor);
    const bodyEnd = codeCursor.offset + bodySize;
    if (bodyEnd > code.length) throw new RangeError("Truncated WASM function body");
    bodies.push(code.subarray(codeCursor.offset, bodyEnd));
    codeCursor.offset = bodyEnd;
  }
  if (codeCursor.offset !== code.length) throw new RangeError("Trailing bytes in WASM code section");
  return { type, imports, memoryFlags, bodies, runIndex };
}

function emitDispatchTree(out, ranges, start, end) {
  if (end - start === 1) {
    const range = ranges[start];
    out.push(0x20, 0x01); // local.get pc
    out.push(0x42); writeSleb(out, range.start);
    out.push(0x5a); // i64.ge_u
    out.push(0x20, 0x01);
    out.push(0x42); writeSleb(out, range.end);
    out.push(0x54); // i64.lt_u
    out.push(0x71); // i32.and
    out.push(0x04, 0x40); // if
    out.push(0x20, 0x00); // local.get state pointer
    out.push(0x10); writeUleb(out, range.functionIndex); // call exported run function
    out.push(0x0b); // end if
    return;
  }
  const middle = (start + end) >>> 1;
  out.push(0x20, 0x01); // local.get pc
  out.push(0x42); writeSleb(out, ranges[middle].start);
  out.push(0x54); // i64.lt_u
  out.push(0x04, 0x40); // if
  emitDispatchTree(out, ranges, start, middle);
  out.push(0x05); // else
  emitDispatchTree(out, ranges, middle, end);
  out.push(0x0b); // end if
}

function makeDispatcherBody(ranges, memory64) {
  const out = [];
  writeUleb(out, 1); // one local declaration group
  writeUleb(out, 1);
  out.push(0x7e); // i64 pc local

  out.push(0x20, 0x00); // local.get state pointer
  if (memory64) {
    out.push(0xad); // i64.extend_i32_u
    out.push(0x42); writeSleb(out, 256);
    out.push(0x7c); // i64.add
  } else {
    out.push(0x41); writeSleb(out, 256);
    out.push(0x6a); // i32.add
  }
  out.push(0x29, 0x03, 0x00); // i64.load align=8 offset=0
  out.push(0x21, 0x01); // local.set pc

  // Preserve the original run() convention: when PC is zero, let the first
  // function body initialize PC to its first decoded instruction address.
  out.push(0x20, 0x01, 0x50); // local.get pc; i64.eqz
  out.push(0x04, 0x40); // if
  out.push(0x20, 0x00); // local.get state pointer
  out.push(0x10); writeUleb(out, ranges[0].functionIndex); // call first function
  out.push(0x0f); // return from dispatcher
  out.push(0x0b);

  emitDispatchTree(out, ranges, 0, ranges.length);
  out.push(0x0b); // end function
  return out;
}

/**
 * Combine compatible one-function EaglerRock modules.
 * @param {{bytes: Uint8Array, start: bigint|string|number, end: bigint|string|number}[]} modules
 */
export function combineWasmFunctionModules(modules, { reservationWindow = false } = {}) {
  if (!Array.isArray(modules) || modules.length === 0) {
    throw new TypeError("At least one WASM function module is required");
  }
  const parsed = [];
  const ranges = [];
  let previousEnd = null;
  let helperFunctionCount = 0;
  let sparseMemory64Window = false;
  let importedFunctionCount = 0;
  for (const item of modules) {
    const module = parseFunctionModule(item.bytes);
    if (parsed.length === 0) {
      sparseMemory64Window = reservationWindow && (module.memoryFlags & 4) !== 0;
      importedFunctionCount = sparseMemory64Window ? 1 : 0;
    }
    if (parsed.length > 0
        && (!module.type.every((byte, index) => byte === parsed[0].type[index])
          || !module.imports.every((byte, index) => byte === parsed[0].imports[index])
          || module.type.length !== parsed[0].type.length
          || module.imports.length !== parsed[0].imports.length)) {
      throw new TypeError("WASM function modules do not share the same type and memory ABI");
    }
    if (module.bodies.length > 1 && module.runIndex !== module.bodies.length - 1) {
      throw new TypeError("Split function module must export its final function as run");
    }
    const start = BigInt(item.start);
    const end = BigInt(item.end);
    if (start < 0n || end <= start || (start & 3n) !== 0n
        || (previousEnd !== null && start < previousEnd)) {
      throw new RangeError("Combined WASM function ranges must be ordered and non-overlapping");
    }
    previousEnd = end;
    ranges.push({ start, end, functionIndex: importedFunctionCount + parsed.length });
    parsed.push(module);
    helperFunctionCount += module.bodies.length - 1;
  }

  // Keep one run wrapper per native function at the front of the function
  // index space. Besides preserving the historical range->function mapping,
  // this lets repair tooling replace a native function without needing to
  // understand its private helper functions.
  const runBodies = [];
  let helperOffset = 0;
  for (const module of parsed) {
    const helperCount = module.bodies.length - 1;
    const wrapper = helperCount > 0
      ? remapWrapperCalls(module.bodies[module.runIndex], importedFunctionCount + modules.length + helperOffset)
      : module.bodies[module.runIndex];
    runBodies.push(wrapper);
    helperOffset += helperCount;
  }
  const helperBodies = [];
  for (const module of parsed) {
    for (let index = 0; index < module.bodies.length; index++) {
      if (index !== module.runIndex) helperBodies.push(module.bodies[index]);
    }
  }

  const totalFunctions = modules.length + helperFunctionCount;
  const memory64 = (parsed[0].memoryFlags & 4) !== 0;
  const output = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  let typeSection = parsed[0].type;
  let importSection = memory64
    ? extendMemory64Maximum(parsed[0].imports, MEMORY64_MAX_PAGES)
    : parsed[0].imports;
  if (sparseMemory64Window) {
    const typeCursor = { offset: 0 };
    const ensurePageTypeIndex = readUleb(typeSection, typeCursor);
    typeSection = appendEnsureGuestPageType(typeSection);
    importSection = appendEnsureGuestPageImport(importSection, ensurePageTypeIndex);
  }
  section(output, 1, typeSection);
  section(output, 2, importSection);

  const functionSection = [];
  writeUleb(functionSection, totalFunctions + 1);
  for (let index = 0; index <= totalFunctions; index++) writeUleb(functionSection, 0);
  section(output, 3, functionSection);

  const exportSection = [];
  writeUleb(exportSection, 2);
  writeName(exportSection, "memory");
  exportSection.push(0x02);
  writeUleb(exportSection, 0);
  writeName(exportSection, "run");
  exportSection.push(0x00);
  writeUleb(exportSection, importedFunctionCount + totalFunctions);
  section(output, 7, exportSection);

  // Keep large bodies in byte buffers. Building two intermediate JS arrays
  // of numbers can exhaust the heap on a single multi-megabyte translation.
  const count = [];
  writeUleb(count, totalFunctions + 1);
  const chunks = [count];
  let codeLength = count.length;
  for (const original of [...runBodies, ...helperBodies, makeDispatcherBody(ranges, memory64)]) {
    const body = original instanceof Uint8Array && reservationWindow
      ? memory64
        ? relocateMemory64Addresses(original, 0)
        : relocateAddressLoads(original)
      : original;
    const length = [];
    writeUleb(length, body.length);
    chunks.push(length, body);
    codeLength += length.length + body.length;
  }
  output.push(10);
  writeUleb(output, codeLength);
  const bytes = new Uint8Array(output.length + codeLength);
  bytes.set(output);
  let cursor = output.length;
  for (const chunk of chunks) {
    bytes.set(chunk, cursor);
    cursor += chunk.length;
  }
  return bytes;
}

// Relocate the exact wrapAddress sequence emitted by Aarch64WasmEmitter.
// This lets existing translated modules use a second virtual address range
// without changing the ABI or regenerating their AArch64 instruction bodies.
const wrap = Uint8Array.of(0x21,3, 0x20,3, 0x20,0, 0x41,0x90,2, 0x6a, 0x29,3,0, 0x7d,0xa7);
const WINDOW_START_LOW32 = BigInt.asIntN(32, WINDOW_START & 0xffffffffn);
const relocated = [0x21,3, 0x20,3, 0x42];
writeSleb(relocated, WINDOW_START);
relocated.push(0x5a, 0x20,3, 0x42); // address >= window start
writeSleb(relocated, WINDOW_START + BigInt(WINDOW_SIZE));
relocated.push(0x54, 0x71, 0x04,0x7f, // address < window end; if result i32
  0x20,3, 0xa7, 0x41);
writeSleb(relocated, WINDOW_START_LOW32);
relocated.push(0x6b, 0x41,16, 0x76, 0x41,2, 0x74, // relative page index * 4
  0x28,2);
writeUleb(relocated, TABLE_OFFSET);
relocated.push(0x20,3, 0xa7, 0x41);
writeSleb(relocated, WINDOW_START_LOW32);
relocated.push(0x6b, 0x41);
writeSleb(relocated, 65535);
relocated.push(0x71, 0x6a, 0x05, ...wrap.slice(2), 0x0b); // add in-page offset, else normal translation

function relocateAddressLoads(body) {
  const sites = [];
  for (let i = body.indexOf(wrap[0]); i !== -1; i = body.indexOf(wrap[0], i + 1)) {
    if (body[i + 1] !== 3 || !wrap.every((b, j) => body[i + j] === b)) continue;
    sites.push(i);
    i += wrap.length - 1;
  }
  if (!sites.length) return body;
  const out = new Uint8Array(body.length + sites.length * (relocated.length - wrap.length));
  let start = 0, pos = 0;
  for (const i of sites) {
    out.set(body.subarray(start, i), pos);
    pos += i - start;
    out.set(relocated, pos);
    pos += relocated.length;
    start = i + wrap.length;
  }
  out.set(body.subarray(start), pos);
  return out;
}

const MEMORY64_WRAP = Uint8Array.of(
  0x21, 3, 0x20, 3, 0x20, 0, 0xad, 0x42, 0x90, 0x02, 0x7c, 0x29, 3, 0, 0x7d);
const SPARSE_WINDOW_START = 0x10000000000n;
const SPARSE_WINDOW_SIZE = 0x40000000000n;
const SPARSE_TABLE_OFFSET = 0x1000;

function emitMemory64BaseOffset(out) {
  out.push(0x20, 3, 0x20, 0, 0xad, 0x42);
  writeSleb(out, 272);
  out.push(0x7c, 0x29, 3, 0, 0x7d);
}

function emitMemory64WindowRelative(out) {
  out.push(0x20, 3, 0x20, 0, 0xad, 0x42);
  writeSleb(out, 272);
  out.push(0x7c, 0x29, 3, 0, 0x42);
  writeSleb(out, SPARSE_WINDOW_START);
  out.push(0x7c, 0x7d);
}

function emitMemory64TopTableAddress(out) {
  emitMemory64WindowRelative(out);
  out.push(0x42);
  writeSleb(out, 26);
  out.push(0x88, 0xa7, 0x41, 3, 0x74, 0x41);
  writeSleb(out, SPARSE_TABLE_OFFSET);
  out.push(0x6a);
}

function emitMemory64BottomTableIndex(out) {
  emitMemory64WindowRelative(out);
  out.push(0x42);
  writeSleb(out, 16);
  out.push(0x88, 0xa7, 0x41);
  writeSleb(out, 1023);
  out.push(0x71, 0x41, 3, 0x74);
}

function emitMemory64EnsurePageCall(out, functionIndex) {
  out.push(0x20, 3, 0x10);
  writeUleb(out, functionIndex);
}

function emitMemory64PageEntry(out) {
  emitMemory64TopTableAddress(out);
  out.push(0xad, 0x29, 3, 0x00); // extend and load second-level table offset
  emitMemory64BottomTableIndex(out);
  out.push(0xad, 0x7c, 0x29, 3, 0x00); // add i64 table offset and load physical page offset
}

function emitMemory64MappedPage(out) {
  emitMemory64PageEntry(out);
}

function relocateMemory64Addresses(body, ensurePageFunctionIndex) {
  const window = [];
  // MEMORY64_WRAP begins by consuming the original address into local 3.
  // The replacement must keep that stack effect or every rewritten site
  // leaves its original address underneath the computed linear-memory offset.
  window.push(0x21, 3);
  emitMemory64WindowRelative(window);
  window.push(0x42);
  writeSleb(window, SPARSE_WINDOW_SIZE);
  window.push(0x54, 0x04, 0x7e); // relative < size; if (result i64)

  emitMemory64TopTableAddress(window);
  window.push(0xad, 0x29, 3, 0x00, 0x42);
  writeSleb(window, -1);
  window.push(0x51, 0x04, 0x7e); // missing second-level table
  emitMemory64EnsurePageCall(window, ensurePageFunctionIndex);
  window.push(0x05);

  emitMemory64PageEntry(window);
  window.push(0x42);
  writeSleb(window, -1);
  window.push(0x51, 0x04, 0x7e); // missing physical page
  emitMemory64EnsurePageCall(window, ensurePageFunctionIndex);
  window.push(0x05);
  emitMemory64MappedPage(window);
  window.push(0x0b, 0x0b);

  emitMemory64WindowRelative(window);
  window.push(0x42);
  writeSleb(window, 0xffffn);
  window.push(0x83, 0x7c); // add the within-page offset
  window.push(0x05);
  emitMemory64BaseOffset(window);
  window.push(0x0b);
  const replacement = Uint8Array.from(window);

  const sites = [];
  for (let index = body.indexOf(MEMORY64_WRAP[0]); index !== -1;
    index = body.indexOf(MEMORY64_WRAP[0], index + 1)) {
    if (!MEMORY64_WRAP.every((byte, offset) => body[index + offset] === byte)) continue;
    sites.push(index);
    index += MEMORY64_WRAP.length - 1;
  }
  if (!sites.length) return body;
  const output = new Uint8Array(body.length + sites.length * (replacement.length - MEMORY64_WRAP.length));
  let source = 0, target = 0;
  for (const index of sites) {
    output.set(body.subarray(source, index), target);
    target += index - source;
    output.set(replacement, target);
    target += replacement.length;
    source = index + MEMORY64_WRAP.length;
  }
  output.set(body.subarray(source), target);
  return output;
}
