import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { buildHarnessPackages } from "../src/artifact/harness-pak-format.mjs";

async function temp(callback) {
  const root = await mkdtemp(path.join(os.tmpdir(), "eaglerrock-pak-"));
  try { await callback(root); } finally { await rm(root, { recursive: true, force: true }); }
}

test("writes loader-compatible main and stamped extra package metadata", async () => {
  await temp(async root => {
    const payload = path.join(root, "payload"), output = path.join(root, "out");
    for (const group of ["code", "lib", "assets", "extra"]) await mkdir(path.join(payload, group), { recursive: true });
    await mkdir(path.join(payload, "extra", "assets"), { recursive: true });
    await writeFile(path.join(payload, "code", "boot.js"), "boot");
    await writeFile(path.join(payload, "code", "eaglerrock-boot-status.json"), JSON.stringify({
      format: "eaglerrock-boot-readiness-v1", bootable: false, blockers: ["missing runtime glue"]
    }));
    await writeFile(path.join(payload, "lib", "libgame.so"), "native");
    await writeFile(path.join(payload, "assets", "assets.index"), "index");
    await writeFile(path.join(payload, "extra", "assets", "optional.bin"), "extra");
    const result = await buildHarnessPackages(payload, output);
    const metadata = JSON.parse(await readFile(path.join(output, "eaglerrock-package.json"), "utf8"));
    const index = JSON.parse(await readFile(path.join(output, "eaglerrock-index.json"), "utf8"));
    const main = await readFile(path.join(output, "eaglerrock.pak"));
    const extra = await readFile(path.join(output, "eaglerrock-extra.pak"));
    assert.equal(metadata.size, main.length);
    assert.deepEqual(metadata.boot, { bootable: false, blockers: ["missing runtime glue"] });
    assert.equal(metadata.groups.code[0], 0);
    assert.equal(metadata.groups.lib[0], metadata.groups.code[1]);
    assert.equal(metadata.groups.assets[0], metadata.groups.code[1] + metadata.groups.lib[1]);
    assert.equal(extra.subarray(0, 16).toString("ascii"), metadata.extra.version);
    assert.equal(metadata.extra.groups.extra[0], 16);
    assert.deepEqual([...index["boot.js"].slice(0, 1)], ["code"]);
    const [group, offset, length, kind, original] = index["assets/assets.index"];
    assert.equal(group, "assets");
    assert.equal(kind, 1);
    assert.equal(original, 5);
    const assetStart = metadata.groups.assets[0] + offset;
    assert.equal(brotliDecompressSync(main.subarray(assetStart, assetStart + length)).toString(), "index");
    assert.equal(result.entries, 5);
  });
});

test("rejects empty required package groups", async () => {
  await temp(async root => {
    const payload = path.join(root, "payload");
    await mkdir(path.join(payload, "code"), { recursive: true });
    await mkdir(path.join(payload, "lib"));
    await mkdir(path.join(payload, "assets"));
    await assert.rejects(buildHarnessPackages(payload, path.join(root, "out")), /must each contain at least one file/);
  });
});
