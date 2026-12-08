import test from "node:test";
import assert from "node:assert/strict";
import { encodePak, parsePak, getPakEntry } from "../src/artifact/pak-format.mjs";

const encoder = new TextEncoder();

test("encodes deterministic sorted packages and verifies each file", async () => {
  const first = await encodePak([
    { path: "z/data.bin", bytes: Uint8Array.of(1, 2, 3) },
    { path: "a/config.json", bytes: encoder.encode("{\"ok\":true}") }
  ]);
  const second = await encodePak([
    { path: "a/config.json", bytes: encoder.encode("{\"ok\":true}") },
    { path: "z/data.bin", bytes: Uint8Array.of(1, 2, 3) }
  ]);
  assert.deepEqual(first, second);
  const pak = await parsePak(first);
  assert.deepEqual(pak.manifest.entries.map(entry => entry.path), ["a/config.json", "z/data.bin"]);
  assert.equal(new TextDecoder().decode(getPakEntry(pak, "a/config.json")), "{\"ok\":true}");
  assert.deepEqual([...getPakEntry(pak, "z/data.bin")], [1, 2, 3]);
});

test("rejects empty packages, duplicate paths, and traversal paths", async () => {
  await assert.rejects(encodePak([]), /at least one file/);
  await assert.rejects(encodePak([
    { path: "same", bytes: new Uint8Array() }, { path: "same", bytes: new Uint8Array() }
  ]), /Duplicate/);
  await assert.rejects(encodePak([{ path: "../escape", bytes: new Uint8Array() }]), /normalized/);
  await assert.rejects(encodePak([{ path: "/absolute", bytes: new Uint8Array() }]), /Invalid/);
});

test("rejects invalid magic, truncated manifest, and altered entry bytes", async () => {
  const valid = await encodePak([{ path: "asset.bin", bytes: Uint8Array.of(4, 5, 6) }]);
  const badMagic = valid.slice();
  badMagic[0] ^= 0xff;
  await assert.rejects(parsePak(badMagic), /magic/);
  await assert.rejects(parsePak(valid.slice(0, 10)), /magic|truncated/);
  const corrupted = valid.slice();
  corrupted[corrupted.length - 1] ^= 0xff;
  await assert.rejects(parsePak(corrupted), /SHA-256/);
});

test("rejects unindexed payload bytes and missing entries", async () => {
  const valid = await encodePak([{ path: "asset.bin", bytes: Uint8Array.of(1) }]);
  const extra = new Uint8Array(valid.length + 1);
  extra.set(valid);
  await assert.rejects(parsePak(extra), /payload size/);
  const pak = await parsePak(valid);
  assert.throws(() => getPakEntry(pak, "missing"), /does not contain/);
});
