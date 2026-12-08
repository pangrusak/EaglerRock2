import test from "node:test";
import assert from "node:assert/strict";
import { createElfLinkScope } from "../src/elf/linker-scope.mjs";
import { ElfFormatError } from "../src/elf/constants.mjs";

const symbol = (name, { binding = 1, visibility = 0, sectionIndex = 1, value = 0x20n } = {}) =>
  ({ name, binding, visibility, sectionIndex, value });

test("builds breadth-first dependency search order and resolves first strong definition", () => {
  const scope = createElfLinkScope([
    { name: "libroot.so", needed: ["liba.so", "libb.so"], loadBias: 0x1000n, symbols: [] },
    { name: "liba.so", needed: ["libc.so"], loadBias: 0x2000n, symbols: [symbol("target", { value: 0x10n })] },
    { name: "libb.so", needed: [], loadBias: 0x3000n, symbols: [symbol("other", { value: 0x30n })] },
    { name: "libc.so", needed: [], loadBias: 0x4000n, symbols: [symbol("target", { value: 0x40n })] }
  ], "libroot.so");
  assert.deepEqual(scope.order, ["libroot.so", "liba.so", "libb.so", "libc.so"]);
  assert.deepEqual(scope.initializationOrder, ["libc.so", "liba.so", "libb.so", "libroot.so"]);
  assert.equal(scope.resolve("target").address, 0x2010n);
  assert.equal(scope.resolve("other").library, "libb.so");
  assert.equal(scope.resolve("absent"), null);
});

test("prefers a later strong definition over an earlier weak definition", () => {
  const scope = createElfLinkScope([
    { name: "root.so", needed: ["weak.so", "strong.so"], symbols: [] },
    { name: "weak.so", needed: [], loadBias: 0x100n, symbols: [symbol("shared", { binding: 2, value: 1n })] },
    { name: "strong.so", needed: [], loadBias: 0x200n, symbols: [symbol("shared", { binding: 1, value: 2n })] }
  ], "root.so");
  const resolved = scope.resolve("shared");
  assert.equal(resolved.address, 0x202n);
  assert.equal(resolved.weak, false);
});

test("keeps local and hidden definitions scoped while exporting protected definitions", () => {
  const scope = createElfLinkScope([
    { name: "root.so", needed: ["dep.so"], loadBias: 0x1000n, symbols: [
      symbol("local", { binding: 0, value: 1n }),
      symbol("hidden", { visibility: 2, value: 2n }),
      symbol("protected", { visibility: 3, value: 3n })
    ] },
    { name: "dep.so", needed: [], loadBias: 0x2000n, symbols: [
      symbol("local", { value: 4n }), symbol("hidden", { value: 5n }), symbol("protected", { value: 6n })
    ] }
  ], "root.so");
  assert.equal(scope.resolve("local").library, "dep.so");
  assert.equal(scope.resolve("hidden").library, "dep.so");
  assert.equal(scope.resolve("protected", "root.so").address, 0x1003n);
  assert.equal(scope.resolve("protected").library, "root.so");
});

test("accepts dependency cycles without duplicate initialization order entries", () => {
  const scope = createElfLinkScope([
    { name: "a.so", needed: ["b.so"], symbols: [] },
    { name: "b.so", needed: ["a.so"], symbols: [] }
  ], "a.so");
  assert.deepEqual(scope.order, ["a.so", "b.so"]);
  assert.deepEqual(scope.initializationOrder, ["b.so", "a.so"]);
});

test("refuses incomplete dynamic symbol tables", () => {
  assert.throws(() => createElfLinkScope([
    { name: "root.so", needed: [], symbols: [], symbolTableComplete: false }
  ], "root.so"), /symbol table is incomplete/);
});

test("fails for missing dependencies and duplicate SONAMEs", () => {
  assert.throws(() => createElfLinkScope([
    { name: "root.so", needed: ["missing.so"], symbols: [] }
  ], "root.so"), /Unresolved DT_NEEDED dependency/);
  assert.throws(() => createElfLinkScope([
    { name: "same.so", needed: [], symbols: [] },
    { soname: "same.so", needed: [], symbols: [] }
  ], "same.so"), ElfFormatError);
});
