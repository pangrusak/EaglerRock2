# Android APK input pipeline

EaglerRock accepts a user-supplied Android APK as a **local build input**. APK contents, extracted libraries, generated WASM modules, and game packages are not source-control artifacts.

## Current command

```sh
npm run build:android -- ./game-files/minecraft.apk
```

The first implemented stage safely extracts only the inputs needed by the native/runtime pipeline:

- `AndroidManifest.xml` and Android resources
- `assets/**`
- ARM64 native libraries in `lib/arm64-v8a/**`

The extractor reads ZIP central-directory metadata, rejects encrypted, split, ZIP64, symlink, duplicate, traversal, unsupported-compression, oversized, and suspicious-compression-ratio entries, then validates uncompressed sizes and CRC-32 values. Each extracted file receives a SHA-256 record in `eaglerrock-apk-manifest.json`.

The build command currently exits with status 3 after extraction. This is intentional: **a complete AArch64 ELF-to-WASM translator and Android runtime integration are not yet present in this repository**. Extracted `.so` files are native ARM64 ELF files, not browser-ready WASM. The existing ELF parser, Bionic TLS work, and WASM function bundler are building blocks, not a complete translator.

## Stages still required

1. Decode Android binary XML and resolve package/version/ABI metadata.
2. Translate every required ARM64 native function into validated WASM, including relocations, imports, TLS, exception/unwind behavior, and dynamic linking.
3. Resolve and package runtime dependencies and platform shims.
4. Generate the browser loader's actual package index and package layout. ERPAK001 is EaglerRock2's own development container and is **not** the imported browser harness's package format.
5. Run static package validation and a real browser boot test before declaring the artifact usable.

Do not commit `build/android/`, APKs, proprietary assets, translated game modules, or generated PAKs. Keep those local unless redistribution is independently authorized.
