import path from "node:path";
import { pathToFileURL } from "node:url";
import { lstat, mkdir, rename, rm } from "node:fs/promises";
import { assembleHarnessPayload } from "./assemble-harness-payload.mjs";
import { buildHarnessPackages } from "../src/artifact/harness-pak-format.mjs";

async function requireDirectory(directory, label) {
  const stat = await lstat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new TypeError(label + " must be a real directory: " + directory);
  }
}

async function promoteDirectory(staging, destination) {
  const backup = destination + ".backup-" + process.pid;
  await rm(backup, { recursive: true, force: true });
  let hadDestination = false;
  try {
    const stat = await lstat(destination);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new TypeError("Refusing to replace a non-directory package output: " + destination);
    }
    hadDestination = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (hadDestination) await rename(destination, backup);
  try {
    await rename(staging, destination);
  } catch (error) {
    if (hadDestination) await rename(backup, destination);
    throw error;
  }
  if (hadDestination) await rm(backup, { recursive: true, force: true });
}

export async function repackageAndroidBuild(workDirectory = "build/android") {
  const work = path.resolve(workDirectory);
  const translated = path.join(work, "translated");
  const extracted = path.join(work, "extracted");
  const payload = path.join(work, "payload");
  const packageDirectory = path.join(work, "package");
  const staging = packageDirectory + ".staging-" + process.pid;

  await requireDirectory(translated, "Translated APK output");
  await requireDirectory(extracted, "Extracted APK assets");
  await rm(payload, { recursive: true, force: true });
  await rm(staging, { recursive: true, force: true });

  try {
    const assembled = await assembleHarnessPayload(translated, extracted, payload);
    const packaged = await buildHarnessPackages(payload, staging);
    await promoteDirectory(staging, packageDirectory);
    return Object.freeze({
      wasmBatches: assembled.copiedModules,
      translatedFunctions: assembled.translatedFunctions,
      relocatedLibraries: assembled.copiedLibraries,
      package: { ...packaged, output: packageDirectory },
      bootable: assembled.bootable,
      blockers: assembled.blockers
    });
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = await repackageAndroidBuild(process.argv[2] ?? "build/android");
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    process.stdout.write("\nRepackaging completed without rerunning APK translation.\n");
  } catch (error) {
    process.stderr.write("Android repackage failed: " + (error?.stack ?? error) + "\n");
    process.exitCode = 1;
  }
}
