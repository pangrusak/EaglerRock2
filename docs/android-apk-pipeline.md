# Android APK-to-WASM and package pipeline

## Build command

Initialize the pinned translator source once:

```sh
git submodule update --init engine
```

Then run (replace the root library and memory layout with values appropriate to the APK):

```sh
npm run build:android -- ./game-files/minecraft.apk lib/arm64-v8a/libminecraftpe.so 0x7000000000 0x10000 0x7010000000 0x10
```

Requirements: Node.js 22+, JDK 21+, Maven 3.9+.

The orchestrator validates and stages the manifest/resources/assets/ARM64 libraries, runs Maven verification for the pinned EaglerRock translator source, then invokes its `emit-wasm-apk-all-shared` operation against the original APK. The translated function modules, link plan, and function manifest are written to `build/android/translated/`.

## Build the harness package format

Arrange the files needed by the browser runtime into four groups:

```text
payload/
  code/    # boot glue and translated WASM modules
  lib/     # relocated ELF images and required native-side data
  assets/  # APK assets, preserving their relative paths
  extra/   # optional rarely used files
```

Then run:

```sh
npm run build:harness-pak -- ./payload ./build/package
```

This emits:
- `eaglerrock.pak`: raw concatenation of the code, lib, and assets groups.
- `eaglerrock-extra.pak`: optional 16-byte ASCII version stamp followed by the extra group.
- `eaglerrock-index.json`: the path-to-group/offset/compression index consumed by the harness table builder.
- `eaglerrock-package.json`: group offsets, package sizes, and cache versions for the harness loader.

The writer uses Brotli compression kind 1 (no shared dictionary), which the browser loader supports. It reproduces the loader's two-word path hash for collision detection and refuses path collisions, symlinks, special files, empty required groups, and oversized packages. Main PAK offsets are relative to byte zero; extra group offsets begin at byte 16 after the required version stamp.

**This is package-format compatibility, not proof of game boot.** The payload must still contain EaglerRock's own boot glue and translated modules, plus the expected runtime paths. The APK translation command does not yet automatically assemble that complete payload. Do not copy the reference package's boot JS/WASM or any precompiled game files into it.

## Translation limitations

The translator is a partial AArch64 lifter. It only emits functions for which the current decoder/IR/WASM backend supports every required instruction. Unsupported functions, unresolved imports, and runtime dependencies remain blockers and are recorded as such. A successful Maven build or translator process is not proof that Bedrock starts.

Do not commit `build/android/`, APKs, proprietary assets, translated game modules, or generated PAKs. Keep those local unless redistribution is independently authorized.
