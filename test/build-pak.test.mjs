import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildPakFromDirectory } from "../scripts/build-pak.mjs";
import { parsePak } from "../src/artifact/pak-format.mjs";

test("builds a deterministic directory artifact with nested files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "er2-pak-"));
  try {
    const input = path.join(root, "input");
    await mkdir(path.join(input, "assets"), { recursive: true });
    await writeFile(path.join(input, "z.wasm"), Uint8Array.of(0, 97, 115, 109));
    await writeFile(path.join(input, "assets", "manifest.json"), "{\"version\":1}");
    const output = path.join(root, "out", "game.pak");
    const result = await buildPakFromDirectory(input, output);
    assert.equal(result.files, 2);
    const bytes = await readFile(output);
    const pak = await parsePak(bytes);
    assert.deepEqual(pak.manifest.entries.map(entry => entry.path), ["assets/manifest.json", "z.wasm"]);
    assert.equal(result.sha256.length, 64);
    const secondOutput = path.join(root, "out", "second.pak");
    await buildPakFromDirectory(input, secondOutput);
    assert.deepEqual(await readFile(secondOutput), bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses symlinks in package input", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "er2-pak-link-"));
  try {
    const input = path.join(root, "input");
    await mkdir(input);
    await writeFile(path.join(root, "outside"), "not packaged");
    await symlink(path.join(root, "outside"), path.join(input, "escape"));
    await assert.rejects(buildPakFromDirectory(input, path.join(root, "out.pak")), /symlink/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
