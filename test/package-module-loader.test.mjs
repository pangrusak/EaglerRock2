import test from "node:test";
import assert from "node:assert/strict";
import { readFile as readSourceFile } from "node:fs/promises";
import "../harness/eaglerrock/package-module-loader.js";
const {
  collectPackageModuleGraph,
  packageModuleSpecifiers,
  resolvePackageModulePath,
  rewritePackageModuleImports
} = globalThis.EaglerRockPackageModuleLoader;

const encoder=new TextEncoder();

test("resolves package-relative module paths without escaping the code group",()=>{
  assert.equal(resolvePackageModulePath("runtime/package-runtime.mjs","../elf/package-loader.mjs"),"elf/package-loader.mjs");
  assert.equal(resolvePackageModulePath("runtime/package-runtime.mjs","./guest-memory.mjs"),"runtime/guest-memory.mjs");
  assert.throws(()=>resolvePackageModulePath("runtime/package-runtime.mjs","../../private.mjs"),/escapes the code group/);
  assert.throws(()=>resolvePackageModulePath("runtime/package-runtime.mjs","https://example.com/a.mjs"),/Only relative/);
});

test("discovers static imports and rewrites them to stable import-map specifiers",()=>{
  const source='import { x } from "./x.mjs";\nexport { y } from "../elf/y.mjs";';
  assert.deepEqual(packageModuleSpecifiers(source),["./x.mjs","../elf/y.mjs"]);
  assert.equal(rewritePackageModuleImports(source,"runtime/main.mjs"),
    'import { x } from "@eaglerrock/runtime/x.mjs";\nexport { y } from "@eaglerrock/elf/y.mjs";');
});

test("collects a transitive module graph exactly once and rejects missing entries",async()=>{
  const files=new Map([
    ["runtime/main.mjs",encoder.encode('import "./a.mjs"; import "../elf/b.mjs"; export const ok=1;')],
    ["runtime/a.mjs",encoder.encode('import "./main.mjs"; export const a=1;')],
    ["elf/b.mjs",encoder.encode('export const b=2;')]
  ]);
  const seen=[];
  const graph=await collectPackageModuleGraph(async path=>{
    seen.push(path);
    return files.get(path);
  },"runtime/main.mjs");
  assert.deepEqual(new Set(graph.paths),new Set(files.keys()));
  assert.equal(seen.length,3);
  await assert.rejects(collectPackageModuleGraph(async()=>undefined,"runtime/missing.mjs"),/invalid module bytes/);
});

test("the complete ER2 package runtime and JNI module graph resolves from source files",async()=>{
  const graph=await collectPackageModuleGraph(async path=>{
    const [group,...rest]=path.split("/");
    const sourcePath=group==="runtime"?"src/runtime/"+rest.join("/")
      :group==="elf"?"src/elf/"+rest.join("/")
      :group==="android"?"src/android/"+rest.join("/")
      :null;
    if(!sourcePath) throw new Error("Unexpected code-group path: "+path);
    return new Uint8Array(await readSourceFile(new URL("../"+sourcePath,import.meta.url)));
  },"runtime/package-runtime.mjs");
  assert.ok(graph.paths.includes("android/bionic-jni.mjs"));
  assert.ok(graph.paths.includes("android/bionic-jni-shared-state.mjs"));
  assert.ok(graph.paths.includes("android/bionic-jni-monitors.mjs"));
  assert.ok(graph.paths.includes("android/android-java-framework.mjs"));
  assert.ok(graph.paths.includes("android/bionic-files.mjs"));
  assert.ok(graph.paths.includes("android/bionic-assets.mjs"));
  assert.ok(graph.paths.includes("android/opfs-storage.mjs"));
});
