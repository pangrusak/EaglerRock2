import test from "node:test";
import assert from "node:assert/strict";
import { combineWasmFunctionModules } from "../src/wasm/function-module-bundler.mjs";
import { createGuestMemoryMapper } from "../src/runtime/guest-memory.mjs";
import { registerBionicLibcImports } from "../src/android/bionic-libc.mjs";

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

function singleFunctionModule(value, sharedMemory = false, entryAddress = 0x7000001000n, customBody = null) {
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
  const body = customBody ?? [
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

test("AArch64 loads and host accesses agree on sparse and linear guest pages", async () => {
  const memory = new WebAssembly.Memory({ initial: 16, maximum: 64, shared: true });
  const base = 0x6ffff00000n;
  const guestMemory = createGuestMemoryMapper({memory, maximumBytes: 64*65536,
    linearBaseGuestAddress: base, reservationWindow: true});
  const handlers = {};
  const runtime = { guestMemory, registerImport(addr, fn, name) { handlers[name] = fn; } };
  registerBionicLibcImports(runtime, [{name:"mmap",address:4},{name:"mprotect",address:8}]);
  const regs = [0n,0x1fffff000n,0n,0x22n,-1n,0n];
  const guest = {getX: i => regs[i], setX(i,v) { regs[i] = v; }};
  handlers.mmap(guest);
  assert.equal(regs[0],0x7100000000n);
  assert.equal(memory.buffer.byteLength,16*65536);
  const high = regs[0]+0xfffe0000n;
  const low = guestMemory.allocateRuntime(4096);
  regs.splice(0,3,high,4096n,3n);
  handlers.mprotect(guest);
  assert.equal(regs[0],0n);
  const body = [1,3,0x7e, 0x20,0, 0x20,0,0x29,3,0,
    0x21,3,0x20,3,0x20,0,0x41,...sleb(272),0x6a,0x29,3,0,0x7d,0xa7,
    0x2d,0,0,0x36,2,8,0x0b];
  const bytes = singleFunctionModule(0,true,0n,body);
  const combined = combineWasmFunctionModules([{bytes,start:4n,end:8n}],{reservationWindow:true});
  const {instance} = await WebAssembly.instantiate(combined,{env:{memory}});
  const view = new DataView(memory.buffer);
  view.setBigUint64(272,base,true);
  for (const [address,value] of [[low+8n,7],[high+8n,92]]) {
    guestMemory.writeGuest(address,Uint8Array.of(value));
    view.setBigUint64(0,address,true);
    instance.exports.run(0);
    assert.equal(view.getUint32(8,true),value);
  }
  view.setBigUint64(0,high-65536n,true);
  assert.throws(()=>instance.exports.run(0),WebAssembly.RuntimeError);
});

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
