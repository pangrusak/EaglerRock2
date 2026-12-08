import path from "node:path";
import { spawn } from "node:child_process";
import { access, mkdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { extractAndroidApk } from "./extract-apk.mjs";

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
    await mkdir(output, { recursive: true });

    process.stdout.write("\n[1/2] Building the EaglerRock AArch64 translator (Maven verify)\n");
    await run(win ? "mvn.cmd" : "mvn", ["--batch-mode", "--no-transfer-progress", "-f",
      path.join(engine, "pom.xml"), "verify"], process.cwd());

    const jar = path.join(engine, "target", "eaglerrock-1.jar");
    await access(jar, constants.R_OK);
    process.stdout.write("\n[2/2] Translating APK native functions to shared-memory WASM modules\n");
    await run("java", ["-jar", jar, "emit-wasm-apk-all-shared", apk, rootEntry,
      output, firstAddress, gapBytes, stubBase, stubStride], process.cwd());

    const manifestPath = path.join(output, "wasm-functions-manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const modules = Array.isArray(manifest.modules) ? manifest.modules
      : Array.isArray(manifest.functions) ? manifest.functions : null;
    if (!modules || modules.length === 0) {
      throw new Error("Translator did not emit a non-empty recognized WASM function manifest");
    }
    process.stdout.write("\nTranslated function manifest: " + manifestPath + "\n");
    process.stdout.write("Translated records: " + modules.length + "\n");
    process.stdout.write("Output: " + output + "\n");
    process.stdout.write("\nTranslation completed. PAK generation is not yet wired to the imported browser harness format; no incompatible package was emitted.\n");
  } catch (error) {
    process.stderr.write("Android build failed: " + (error?.stack ?? error) + "\n");
    process.exitCode = 1;
  }
}
