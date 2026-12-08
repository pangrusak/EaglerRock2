import { createHash } from "node:crypto";
import { brotliCompressSync, constants as zc } from "node:zlib";
import { readdir, lstat, readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const GROUPS = ["code", "lib", "assets", "extra"];
const LIMIT = 0x7fffffff;

function validPath(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") || value.includes("\\")
      || value.includes("\0") || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError("Invalid harness package path: " + value);
  }
  return value;
}

function hashPath(value) {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
    b ^= b >>> 13;
  }
  return [a >>> 0, b >>> 0];
}

function hex(bytes) {
  return Buffer.from(bytes).toString("hex");
}

async function walk(root, current = root, out = []) {
  const items = await readdir(current, { withFileTypes: true });
  items.sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const item of items) {
    const absolute = path.join(current, item.name);
    const stat = await lstat(absolute);
    if (stat.isSymbolicLink()) throw new TypeError("Refusing symlink in package input: " + absolute);
    if (stat.isDirectory()) await walk(root, absolute, out);
    else if (stat.isFile()) out.push({ absolute, relative: path.relative(root, absolute).split(path.sep).join("/") });
    else throw new TypeError("Unsupported package input entry: " + absolute);
  }
  return out;
}

/**
 * Writes the raw concatenated package format consumed by the EaglerRock browser harness:
 * main PAK = code || lib || assets
 * extra PAK = 16-byte ASCII version stamp || extra
 * Index rows are [group, offset, compressedLength, brotliKind, originalLength].
 */
export async function buildHarnessPackages(inputRoot, outputDirectory) {
  const root = path.resolve(inputRoot);
  const destination = path.resolve(outputDirectory);
  const groupData = new Map();
  const index = Object.create(null);
  const hashOwners = new Map();
  const mainGroups = {};
  const extraGroups = {};
  let mainCursor = 0;
  let extraCursor = 16;

  for (const group of GROUPS) {
    const directory = path.join(root, group);
    const stat = await lstat(directory).catch(error => {
      if (error.code === "ENOENT" && group === "extra") return null;
      throw error;
    });
    if (!stat && group === "extra") continue;
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
      throw new TypeError("Package input requires a real " + group + "/ directory");
    }
    const files = await walk(directory);
    if (files.length === 0 && group === "extra") continue;
    const chunks = [];
    let groupOffset = 0;
    for (const file of files) {
      const relative = validPath(file.relative);
      const guestPath = validPath(group === "code" ? relative
        : group === "lib" ? "lib/" + relative
        : group === "assets" ? "assets/" + relative
        : relative);
      if (Object.hasOwn(index, guestPath)) throw new TypeError("Duplicate guest package path: " + guestPath);
      const [ha, hb] = hashPath(guestPath);
      const hashKey = ha + ":" + hb;
      const collision = hashOwners.get(hashKey);
      if (collision) throw new TypeError("Guest path hash collision: " + collision + " and " + guestPath);
      hashOwners.set(hashKey, guestPath);

      const input = await readFile(file.absolute);
      const packed = brotliCompressSync(input, {
        params: {
          [zc.BROTLI_PARAM_QUALITY]: 5,
          [zc.BROTLI_PARAM_MODE]: zc.BROTLI_MODE_GENERIC
        }
      });
      if (groupOffset + packed.length > LIMIT) throw new RangeError(group + " group exceeds 2-GiB offset limit");
      index[guestPath] = [group, groupOffset, packed.length, 1, input.length];
      chunks.push(packed);
      groupOffset += packed.length;
    }
    const bytes = Buffer.concat(chunks, groupOffset);
    groupData.set(group, bytes);
    if (group === "extra") {
      extraGroups.extra = [extraCursor, bytes.length];
      extraCursor += bytes.length;
    } else {
      mainGroups[group] = [mainCursor, bytes.length];
      mainCursor += bytes.length;
    }
  }

  if (!groupData.get("code")?.length || !groupData.get("lib")?.length || !groupData.get("assets")?.length) {
    throw new TypeError("code/, lib/, and assets/ must each contain at least one file");
  }
  if (mainCursor > LIMIT || extraCursor > LIMIT) throw new RangeError("Harness package exceeds 2-GiB format limit");

  const main = Buffer.concat(["code", "lib", "assets"].map(group => groupData.get(group) ?? Buffer.alloc(0)), mainCursor);
  const mainVersion = hex(createHash("sha256").update(main).digest()).slice(0, 16);
  let boot = null;
  try {
    const status = JSON.parse(await readFile(path.join(root, "code", "eaglerrock-boot-status.json"), "utf8"));
    if (status?.format !== "eaglerrock-boot-readiness-v1" || typeof status.bootable !== "boolean"
        || !Array.isArray(status.blockers) || status.blockers.some(item => typeof item !== "string")) {
      throw new TypeError("Invalid EaglerRock boot-readiness manifest");
    }
    boot = { bootable: status.bootable, blockers: status.blockers };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const packageInfo = {
    size: main.length,
    version: mainVersion,
    groups: mainGroups,
    boot
  };
  const outputs = [
    ["eaglerrock.pak", main],
    ["eaglerrock-index.json", Buffer.from(JSON.stringify(index))],
    ["eaglerrock-package.json", Buffer.from(JSON.stringify(packageInfo, null, 2) + "\n")]
  ];

  const extra = groupData.get("extra");
  if (extra?.length) {
    const extraVersion = hex(createHash("sha256").update(extra).digest()).slice(0, 16);
    const stamped = Buffer.concat([Buffer.from(extraVersion, "ascii"), extra]);
    packageInfo.extra = {
      size: stamped.length,
      version: extraVersion,
      groups: extraGroups
    };
    outputs[2] = ["eaglerrock-package.json", Buffer.from(JSON.stringify(packageInfo, null, 2) + "\n")];
    outputs.push(["eaglerrock-extra.pak", stamped]);
  }

  await mkdir(destination, { recursive: true });
  for (const [name, bytes] of outputs) await writeFile(path.join(destination, name), bytes);
  return {
    output: destination,
    mainBytes: main.length,
    extraBytes: extra?.length ? extra.length + 16 : 0,
    entries: Object.keys(index).length,
    mainVersion,
    extraVersion: packageInfo.extra?.version ?? null,
    files: outputs.map(([name]) => name)
  };
}
