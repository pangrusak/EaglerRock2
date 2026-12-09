import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../harness/eaglerrock/index.html", import.meta.url), "utf8");

test("runtime probe is opt-in and preserves the normal non-bootable safety gate",()=>{
  assert.match(html,/const runtimeProbe = artifactMode && q\.get\("runtimeProbe"\) === "1"/);
  assert.match(html,/layout\.boot\?\.bootable === false && !runtimeProbe/);
  assert.match(html,/if \(runtimeProbe\) \{/);
  assert.match(html,/The error above is the actual loader or guest-constructor failure/);
});

test("runtime probe reads PAK code entries, imports the packaged module graph, and runs ELF constructors",()=>{
  const reader=html.indexOf("cronusFiles({ ...shared, table: table.buffer, decoderBytes: decoder });");
  const probe=html.indexOf("loadPackageModuleGraph",reader);
  const init=html.indexOf("await loaded.initialize()",probe);
  const jniOnLoad=html.indexOf("await loaded.invokeJniOnLoad()",init);
  const compiler=html.indexOf("const compiler =",reader);
  assert.ok(reader>=0 && probe>reader && init>probe && jniOnLoad>init && compiler>jniOnLoad);
  assert.match(html,/const bytes = await self\.cronusRead\(path\)/);
  assert.match(html,/rootPath: "runtime\/package-runtime\.mjs"/);
  assert.match(html,/script src="\.\/package-module-loader\.js"/);
});

test("runtime probe avoids optional extra package and music downloads",()=>{
  assert.match(html,/if \(layout\.extra && !runtimeProbe\)/);
  assert.match(html,/if \(!runtimeProbe && q\.get\("music"\) !== "0"\)/);
});

test("runtime probe attempts the APK-registered GameActivity initializer after JNI_OnLoad",()=>{
  const jni=html.indexOf("await loaded.invokeJniOnLoad()");
  const available=html.indexOf("loaded.gameActivityBootstrapAvailable",jni);
  const initialize=html.indexOf("await loaded.initializeGameActivity()",available);
  assert.ok(jni>=0 && available>jni && initialize>available);
  assert.ok(html.includes("did not register GameActivity.initializeNativeCode"));
});
