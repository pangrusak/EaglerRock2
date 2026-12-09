import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const problems = [];
const notes = [];
const ok = (msg) => notes.push("ok: " + msg);
const bad = (msg) => problems.push(msg);

async function readJson(rel) { return JSON.parse(await readFile(path.join(root, rel), "utf8")); }
async function readText(rel) { return readFile(path.join(root, rel), "utf8"); }

async function main() {
  const manifestPath = "build/android/payload/code/eaglerrock-runtime-manifest.json";
  const indexPath = "build/android/package/eaglerrock-index.json";
  const pkgPath = "build/android/package/eaglerrock-package.json";
  const manifest = await readJson(manifestPath).catch(e => { bad("missing " + manifestPath + ": " + e.message); return null; });
  const index = await readJson(indexPath).catch(e => { bad("missing " + indexPath + ": " + e.message); return null; });
  const pkg = await readJson(pkgPath).catch(e => { bad("missing " + pkgPath + ": " + e.message); return null; });

  if (manifest) {
    const stubs = Array.isArray(manifest.importStubs) ? manifest.importStubs : [];
    const unresolved = Array.isArray(manifest.unresolvedImports) ? manifest.unresolvedImports : [];
    const stubNames = new Set();
    const seenAddr = new Set();
    for (const s of stubs) {
      const a = s?.address;
      const name = s?.name || s?.symbol;
      if (typeof a !== "string" || !/^0x[0-9a-f]+$/i.test(a)) bad("bad stub address: " + JSON.stringify(s));
      else {
        const v = BigInt(a);
        if ((v & 3n) !== 0n) bad("unaligned stub address: " + a + " " + name);
        const key = a.toLowerCase();
        if (seenAddr.has(key)) bad("duplicate stub address: " + a);
        seenAddr.add(key);
      }
      if (s?.symbol) stubNames.add(s.symbol);
      if (s?.name) stubNames.add(s.name);
    }
    const strongMissing = [];
    for (const u of unresolved) {
      const sym = typeof u === "string" ? u : u?.symbol;
      const weak = typeof u === "object" && u?.weak === true;
      if (!weak && !stubNames.has(sym)) strongMissing.push(sym);
    }
    if (strongMissing.length) bad("strong unresolved imports without stub (" + strongMissing.length + "): " + strongMissing.slice(0, 15).join(", "));
    else ok("unresolved imports are stubbed/weak (unresolved=" + unresolved.length + ", stubs=" + stubs.length + ", strongMissing=0)");
    const libs = Array.isArray(manifest.libraries) ? manifest.libraries : [];
    const names = new Set(libs.map(l => l.linkerName));
    if (!names.has("libminecraftpe.so")) bad("runtime manifest missing libminecraftpe.so");
    else ok("runtime manifest libraries=" + libs.length);
  }

  if (index) {
    for (const req of ["runtime/guest-execution-runtime.mjs", "runtime/package-runtime.mjs", "elf/package-loader.mjs", "elf/loader.mjs"]) {
      if (!index[req]) bad("pak index missing " + req);
    }
    ok("pak index entries=" + Object.keys(index).length + " version=" + (pkg?.version ?? "?"));
  }

  const harnessDir = "harness/eaglerrock";
  const server = await readText(harnessDir + "/server.py").catch(() => null);
  const sw = await readText(harnessDir + "/sw.js").catch(() => null);
  const htmlBuf = await readFile(path.join(root, harnessDir + "/index.html")).catch(() => null);
  if (!server || !sw || !htmlBuf) bad("missing harness files in " + harnessDir);
  else {
    if (!server.includes("def do_POST") || !server.includes("/__cronus/out")) bad(harnessDir + "/server.py missing POST /__cronus/out");
    else ok("server handles POST /__cronus/out");
    const html = htmlBuf.toString("utf8");
    if (!html.includes("runtimeProbe")) bad(harnessDir + "/index.html missing runtimeProbe handling");
    if (!html.includes("artifact mode: skipping")) bad(harnessDir + "/index.html missing artifact glue-fetch guard");
    if (html.match(/^\s*setTimeout\(launch\);\s*$/m)) bad(harnessDir + "/index.html still launches unguarded");
    if (!html.includes("Object.keys(index || {})")) bad(harnessDir + "/index.html missing listFiles null guard");
    if (!html.includes("get(\"runtimeProbe\") !== \"1\") setTimeout(launch)")) bad(harnessDir + "/index.html missing self-contained runtimeProbe launch guard");
    const hash = createHash("sha256").update(htmlBuf).digest("hex");
    const m = sw.match(/const INDEX_SHA256 = \"([a-f0-9]+)\";/);
    const mb = sw.match(/const INDEX_BYTES = (\d+);/);
    if (!m || m[1] !== hash) bad(harnessDir + "/sw.js INDEX_SHA256 mismatch (sw=" + m?.[1] + " actual=" + hash + ")");
    if (!mb || Number(mb[1]) !== htmlBuf.length) bad(harnessDir + "/sw.js INDEX_BYTES mismatch (sw=" + mb?.[1] + " actual=" + htmlBuf.length + ")");
    if ((!m || m[1] === hash) && (!mb || Number(mb[1]) === htmlBuf.length)) ok("sw index hash/bytes match");
  }

  for (const [name, rel] of [["src runtime", "src/runtime/guest-execution-runtime.mjs"], ["payload runtime", "build/android/payload/code/runtime/guest-execution-runtime.mjs"]]) {
    const txt = await readText(rel).catch(() => "");
    if (!txt) { bad(name + " missing"); continue; }
    if (!txt.includes("registerFallbackImports")) bad(name + " missing registerFallbackImports");
    if (!txt.includes("const declared = declaredStubs.get(guestAddress);")) bad(name + " missing declared-stub lookup in registerRuntimeImport");
    if (!txt.includes("Runtime import handler name does not match the declared stub")) bad(name + " missing declared-stub name check");
    ok(name + " has import registration fixes");
  }
  for (const [name, rel] of [["src loader", "src/elf/package-loader.mjs"], ["payload loader", "build/android/payload/code/elf/package-loader.mjs"]]) {
    const txt = await readText(rel).catch(() => "");
    if (!txt.includes("unresolved native imports missing stubs")) bad(name + " missing weak/stubbed unresolved import policy");
    else ok(name + " has unresolved-import policy fix");
  }
  const elfLoaderSrc = await readText("src/elf/loader.mjs").catch(() => "");
  if (!elfLoaderSrc.includes("autoExternalized")) bad("src/elf/loader.mjs missing autoExternalized DT_NEEDED stub handling");
  else ok("src elf loader has missing-DT_NEEDED stub handling");

  const tests = ["test/elf-loader.test.mjs", "test/package-runtime.test.mjs", "test/assemble-harness-payload.test.mjs"];
  console.log("\n[running tests] " + tests.join(" "));
  const r = spawnSync(process.execPath, ["--test", ...tests], { cwd: root, stdio: "inherit", shell: false });
  if (r.status !== 0) bad("node tests failed (exit " + r.status + ")");
  else ok("selected node tests passed");

  if (manifest && index) {
    console.log("\n[runtime smoke] constructing packaged runtime from build/android/payload");
    try {
      const mod = await import(pathToFileURL(path.join(root, "src/runtime/package-runtime.mjs")).href);
      const { createPackagedGuestRuntime } = mod;
      const payloadRoot = path.join(root, "build/android/payload");
      const readPkg = async (p) => {
        const direct = path.join(payloadRoot, p);
        try { return new Uint8Array(await readFile(direct)); } catch (e) {
          if (e?.code === 'ENOENT' && !p.startsWith('code/')) return new Uint8Array(await readFile(path.join(payloadRoot, 'code', p)));
          throw e;
        }
      };
      const listFiles = async (prefix) => {
        const out = [];
        async function walk(dir, rel) {
          let ents;
          try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
          for (const e of ents) {
            const child = path.join(dir, e.name);
            const r = rel ? rel + "/" + e.name : e.name;
            if (e.isDirectory()) await walk(child, r);
            else out.push(r.replace(/\\\\/g, "/"));
          }
        }
        await walk(payloadRoot, "");
        return out.filter(p => p.startsWith(prefix));
      };
      const runtime = await createPackagedGuestRuntime({ readFile: readPkg, listFiles, logFileOutput: () => {}, runtimeManifestPath: "code/eaglerrock-runtime-manifest.json" });
      const stats = runtime.stats();
      ok("runtime constructed (registeredImports=" + stats.registeredImports + " declaredStubs=" + stats.declaredImportStubs + " fallbacks=" + stats.fallbackImports + " unresolved=" + stats.unresolvedImports + " stubbed=" + stats.unresolvedStubbedImports + " weak=" + stats.unresolvedWeakImports + ")");
      if (typeof runtime.close === "function") runtime.close();
    } catch (e) {
      bad("runtime construction smoke failed: " + (e?.stack || e?.message || e));
    }
  }

  console.log("\n=== harness check ===");
  for (const n of notes) console.log(n);
  if (problems.length) {
    console.log("\nFAILED (" + problems.length + ")");
    for (const p of problems) console.log("- " + p);
    process.exit(1);
  }
  console.log("\nPASSED");
}

main().catch(e => { console.error(e?.stack || e); process.exit(1); });

