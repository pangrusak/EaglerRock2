import test from "node:test";
import assert from "node:assert/strict";
import { normalizeOpfsPath } from "../src/android/opfs-storage.mjs";

test("normalizes nested OPFS paths and rejects traversal and invalid separators",()=>{
  assert.deepEqual(normalizeOpfsPath("/worlds/./main/../save.dat"),["worlds","save.dat"]);
  assert.throws(()=>normalizeOpfsPath("../../escape"),/escapes its root/);
  assert.throws(()=>normalizeOpfsPath("world\\save.dat"),/Invalid OPFS path/);
  assert.throws(()=>normalizeOpfsPath("/"),/must name a file or directory/);
});
