# Android APK-to-WASM pipeline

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

The extractor reads ZIP central-directory metadata, rejects encrypted, split, ZIP64, symlink, duplicate, traversal, unsupported-compression, oversized, and suspicious-compression-ratio entries, then validates uncompressed sizes and CRC-32 values. Each extracted file receives a SHA-256 record.

## Translation limitations

The translator is a partial AArch64 lifter. It only emits functions for which the current decoder/IR/WASM backend supports every required instruction. Unsupported functions, unresolved imports, and runtime dependencies remain blockers and are recorded as such. A successful Maven build or translator process is not proof that Bedrock starts.

## Package generation is not yet connected

The imported browser harness expects a specific index and package layout with group offsets and compression metadata. ERPAK001 is EaglerRock2's development container and is not a substitute. The PAK writer must be implemented against the verified loader contract before generated WASM can be packaged for that harness.

Do not commit `build/android/`, APKs, proprietary assets, translated game modules, or generated PAKs. Keep those local unless redistribution is independently authorized.
