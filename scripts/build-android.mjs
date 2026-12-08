import path from "node:path";
import { extractAndroidApk } from "./extract-apk.mjs";

const [, , apkPath, outputArg] = process.argv;
if (!apkPath) {
  process.stderr.write("Usage: npm run build:android -- <game.apk> [work-directory]\n");
  process.exitCode = 2;
} else {
  try {
    const work = path.resolve(outputArg ?? "build/android");
    const extracted = await extractAndroidApk(path.resolve(apkPath), path.join(work, "extracted"));
    process.stdout.write("APK extraction complete: " + extracted.extractedFiles + " files, "
      + extracted.extractedBytes + " bytes (" + extracted.abi + ").\n");
    process.stdout.write("Private source staging: " + path.join(work, "extracted") + "\n");
    process.stderr.write(
      "\nSTOPPED AT THE NATIVE-TRANSLATION BOUNDARY.\n"
      + "The repository does not yet contain a complete ELF/AArch64-to-WASM translator.\n"
      + "No game PAK was generated, and no native library was mislabeled as WASM.\n"
      + "Next required input: a real translation output tree plus its validated runtime manifest.\n"
      + "The extracted APK files are local build inputs and must not be committed.\n"
    );
    process.exitCode = 3;
  } catch (error) {
    process.stderr.write("Android build failed: " + (error?.stack ?? error) + "\n");
    process.exitCode = 1;
  }
}
