import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildHarnessPackages } from "../src/artifact/harness-pak-format.mjs";

const [, , input, output] = process.argv;
if (!input || !output) {
  process.stderr.write("Usage: node scripts/build-harness-pak.mjs <payload-root> <output-directory>\n");
  process.exitCode = 2;
} else {
  try {
    const result = await buildHarnessPackages(input, output);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write("Harness PAK build failed: " + (error?.stack ?? error) + "\n");
    process.exitCode = 1;
  }
}
