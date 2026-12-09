import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const script = await readFile(new URL("../scripts/repackage-android.mjs", import.meta.url), "utf8");

test("Android repackage path consumes existing translation and extraction output without invoking the translator", () => {
  assert.match(script, /assembleHarnessPayload\(translated, extracted, payload\)/);
  assert.match(script, /buildHarnessPackages\(payload, staging\)/);
  assert.match(script, /path\.join\(work, "translated"\)/);
  assert.match(script, /path\.join\(work, "extracted"\)/);
  assert.doesNotMatch(script, /spawn\(|emit-wasm-apk-all-shared|mvn/);
  assert.doesNotMatch(script, /rm\(translated|rm\(extracted/);
});

test("Android repackage promotes the completed package with rollback on rename failure", () => {
  assert.match(script, /const backup = destination \+ "\.backup-"/);
  assert.match(script, /if \(hadDestination\) await rename\(backup, destination\)/);
  assert.match(script, /Repackaging completed without rerunning APK translation/);
});
