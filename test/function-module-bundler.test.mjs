import test from "node:test";
import assert from "node:assert/strict";
import { combineWasmFunctionModules } from "../src/wasm/function-module-bundler.mjs";

function uleb(value) {
  const bytes = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 0x80;
    bytes.push(byte);
  } while (value);
  return bytes;
}

function sleb(input) {
  let value = BigInt(input);
  const bytes = [];
  for (;;) {
    let byte = Number(value & 0x7fn);
    value >>= 7n;
    const done = (value === 0n && (byte & 0x40) === 0)
      || (value === -1n && (byte & 0x40) !== 0);
    if (!done) byte |= 0x80;
    bytes.push(byte);
    if (done) return bytes;
  }
}

function name(value) {
  const bytes = [...new TextEncoder().encode(value)];
  return [...uleb(bytes.length), ...bytes];
}

function section(id, payload) {
  return [id, ...uleb(payload.length), ...payload];
}

function singleFunctionModule(value, sharedMemory = false, entryAddress = 0x7000001000n) {
  const module = [0, 97, 115, 109, 1, 0, 0, 0];
  module.push(...section(1, [1, 0x60, 1, 0x7f, 0]));
  const imports = [
    1, ...name("env"), ...name("memory"), 2,
    ...(sharedMemory ? [3, 16, 0x80, 0x80, 4] : [0, 16])
  ];
  module.push(...section(2, imports));
  module.push(...section(3, [1, 0]));
  module.push(...section(7, [
    2, ...name("memory"), 2, 0, ...name("run"), 0, 0
  ]));
  const body = [
    0, // no locals
    0x20, 0, 0x41, ...sleb(256), 0x6a, 0x29, 3, 0, // load PC
    0x50, 0x04, 0x40, // if PC == 0
    0x20, 0, 0x41, ...sleb(256), 0x6a,
    0x42, ...sleb(entryAddress), 0x37, 3, 0, // initialize PC
    0x0b,
    0x20, 0, // local.get state pointer
    0x41, ...sleb(512), 0x6a, // i32.add
    0x42, ...sleb(value), // i64.const
    0x37, 3, 0, // i64.store align=8 offset=0
    0x0b
  ];
  module.push(...section(10, [1, ...uleb(body.length), ...body]));
  return Uint8Array.from(module);
}

test("combines function modules and dispatches by guest PC", async () => {
  const combined = combineWasmFunctionModules([
    { bytes: singleFunctionModule(11, true, 0x7000001000n), start: 0x7000001000n, end: 0x7000001004n },
    { bytes: singleFunctionModule(22, true, 0x7000002000n), start: 0x7000002000n, end: 0x7000002004n },
    { bytes: singleFunctionModule(33, true, 0x7000003000n), start: 0x7000003000n, end: 0x7000003004n }
  ]);
  const memory = new WebAssembly.Memory({ initial: 16, maximum: 16384, shared: true });
  const { instance } = await WebAssembly.instantiate(combined, { env: { memory } });
  const view = new DataView(memory.buffer);

  view.setBigUint64(256, 0x7000002000n, true);
  instance.exports.run(0);
  assert.equal(view.getBigUint64(512, true), 22n);

  view.setBigUint64(512, 0n, true);
  view.setBigUint64(256, 0x7000001000n, true);
  instance.exports.run(0);
  assert.equal(view.getBigUint64(512, true), 11n);

  view.setBigUint64(512, 0n, true);
  view.setBigUint64(256, 0x7000003000n, true);
  instance.exports.run(0);
  assert.equal(view.getBigUint64(512, true), 33n);

  view.setBigUint64(512, 0n, true);
  view.setBigUint64(256, 0n, true);
  instance.exports.run(0);
  assert.equal(view.getBigUint64(512, true), 11n);
  assert.equal(view.getBigUint64(256, true), 0x7000001000n);

  view.setBigUint64(512, 0n, true);
  view.setBigUint64(256, 0x7000001800n, true);
  instance.exports.run(0);
  assert.equal(view.getBigUint64(512, true), 0n);
  assert.equal(view.getBigUint64(256, true), 0x7000001800n);
});

function multiFunctionModule(value, entryAddress = 0x7000002000n, sharedMemory = false) {
  const module = [0, 97, 115, 109, 1, 0, 0, 0];
  module.push(...section(1, [1, 0x60, 1, 0x7f, 0]));
  const imports = [
    1, ...name("env"), ...name("memory"), 2,
    ...(sharedMemory ? [3, 16, 0x80, 0x80, 4] : [0, 16])
  ];
  module.push(...section(2, imports));
  module.push(...section(3, [2, 0, 0]));
  module.push(...section(7, [
    2, ...name("memory"), 2, 0, ...name("run"), 0, 1
  ]));
  const helper = [
    0,
    0x20, 0, 0x41, ...sleb(512), 0x6a,
    0x42, ...sleb(value), 0x37, 3, 0,
    0x0b
  ];
  const wrapper = [0, 0x20, 0, 0x10, 0, 0x0b]; // local.get state; call helper 0
  module.push(...section(10, [
    2, ...uleb(helper.length), ...helper, ...uleb(wrapper.length), ...wrapper
  ]));
  return Uint8Array.from(module);
}

test("combines split function modules and remaps helper calls", async () => {
  const combined = combineWasmFunctionModules([
    { bytes: singleFunctionModule(11, false, 0x7000001000n),
      start: 0x7000001000n, end: 0x7000001004n },
    { bytes: multiFunctionModule(22, 0x7000002000n),
      start: 0x7000002000n, end: 0x7000002004n },
    { bytes: multiFunctionModule(33, 0x7000003000n),
      start: 0x7000003000n, end: 0x7000003004n }
  ]);
  const memory = new WebAssembly.Memory({ initial: 16 });
  const { instance } = await WebAssembly.instantiate(combined, { env: { memory } });
  const view = new DataView(memory.buffer);

  view.setBigUint64(256, 0x7000002000n, true);
  instance.exports.run(0);
  assert.equal(view.getBigUint64(512, true), 22n);

  view.setBigUint64(512, 0n, true);
  view.setBigUint64(256, 0x7000003000n, true);
  instance.exports.run(0);
  assert.equal(view.getBigUint64(512, true), 33n);

  view.setBigUint64(512, 0n, true);
  view.setBigUint64(256, 0x7000001000n, true);
  instance.exports.run(0);
  assert.equal(view.getBigUint64(512, true), 11n);
});

test("rejects overlapping or ABI-incompatible function modules", () => {
  const first = singleFunctionModule(1);
  const second = singleFunctionModule(2);
  assert.throws(() => combineWasmFunctionModules([
    { bytes: first, start: 0x7000001000n, end: 0x1010n },
    { bytes: second, start: 0x1008n, end: 0x1018n }
  ]), /ordered and non-overlapping/);
  assert.throws(() => combineWasmFunctionModules([
    { bytes: first, start: 0x7000001000n, end: 0x7000001004n },
    { bytes: singleFunctionModule(2, true), start: 0x7000002000n, end: 0x7000002004n }
  ]), /same type and memory ABI/);
});
