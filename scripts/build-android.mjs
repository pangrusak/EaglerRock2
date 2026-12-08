import path from "node:path";
import { spawn } from "node:child_process";
import { access, mkdir, readFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { extractAndroidApk } from "./extract-apk.mjs";
import { assembleHarnessPayload } from "./assemble-harness-payload.mjs";
import { buildHarnessPackages } from "../src/artifact/harness-pak-format.mjs";

const [, , apkArg, rootEntry, firstAddress, gapBytes, stubBase, stubStride, workArg] = process.argv;
const usage = "Usage: npm run build:android -- <game.apk> <root-arm64-entry> <first-address> <gap-bytes> <stub-base> <stub-stride> [work-directory]";
if (!apkArg || !rootEntry || !firstAddress || !gapBytes || !stubBase || !stubStride) {
  process.stderr.write(usage + "\n");
  process.exitCode = 2;
} else {
  const work = path.resolve(workArg ?? "build/android");
  const engine = path.resolve("engine");
  const apk = path.resolve(apkArg);
  const output = path.join(work, "translated");
  const payload = path.join(work, "payload");
  const packageDirectory = path.join(work, "package");
  const win = process.platform === "win32";

  function run(command, args, cwd) {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd, stdio: "inherit", shell: win });
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(command + " failed (exit=" + code + ", signal=" + signal + ")"));
      });
    });
  }

  try {
    const staged = await extractAndroidApk(apk, path.join(work, "extracted"));
    process.stdout.write("Validated and staged " + staged.extractedFiles + " APK files ("
      + staged.extractedBytes + " bytes).\n");

    await access(path.join(engine, "pom.xml"), constants.R_OK);
    // A rebuild must never inherit stale translated modules or package entries
    // from a previous APK or a failed translator run.
    await rm(output, { recursive: true, force: true });
    await rm(payload, { recursive: true, force: true });
    await rm(packageDirectory, { recursive: true, force: true });
    await mkdir(output, { recursive: true });

    process.stdout.write("\n[1/4] Building the EaglerRock AArch64 translator (Maven verify)\n");
    await run(win ? "mvn.cmd" : "mvn", ["--batch-mode", "--no-transfer-progress", "-f",
      path.join(engine, "pom.xml"), "verify"], process.cwd());

    const jar = path.join(engine, "target", "eaglerrock-1.jar");
    await access(jar, constants.R_OK);
    process.stdout.write("\n[2/4] Translating APK native functions to shared-memory WASM modules\n");
    await run("java", ["-jar", jar, "emit-wasm-apk-all-shared", apk, rootEntry,
      output, firstAddress, gapBytes, stubBase, stubStride], process.cwd());

    const manifest = JSON.parse(await readFile(path.join(output, "wasm-functions-manifest.json"), "utf8"));
    if (!Array.isArray(manifest.functions) || !manifest.functions.some(fn => typeof fn.file === "string")) {
      throw new Error("Translator emitted no usable WASM function modules; refusing to package an empty code group");
    }

    process.stdout.write("\n[3/4] Assembling EaglerRock-owned runtime inputs and APK assets\n");
    const assembled = await assembleHarnessPayload(output, path.join(work, "extracted"), payload);

    process.stdout.write("\n[4/4] Writing the browser harness-compatible PAK files\n");
    const packaged = await buildHarnessPackages(payload, packageDirectory);

    process.stdout.write(JSON.stringify({
      wasmBatches: assembled.copiedModules,
      translatedFunctions: assembled.translatedFunctions,
      relocatedLibraries: assembled.copiedLibraries,
      package: packaged,
      bootable: assembled.bootable,
      blockers: assembled.blockers
    }, null, 2) + "\n");
    process.stdout.write("\nPAK generation succeeded. The package is structurally compatible with the harness loader, but is not yet bootable until the listed runtime glue is implemented.\n");
  } catch (error) {
    process.stderr.write("Android build failed: " + (error?.stack ?? error) + "\n");
    process.exitCode = 1;
  }
}
