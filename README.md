# EaglerRock 2

A test-first AArch64 Android runtime targeting WebAssembly, with an offline browser artifact delivery pipeline.

## Current status

Implemented:
- Bounded ELF64 little-endian parsing with AArch64 and PT_LOAD validation.
- Static Bionic TLS foundation and import resolvers.
- Tested WASM function-module combiner.
- Deterministic ERPAK001 artifact builder with per-entry SHA-256 integrity metadata.
- Browser package reader with full bounds/path/digest validation.
- IndexedDB package persistence and a service-worker-cached PWA shell.
- Cross-origin-isolated local web server for future shared-memory WASM.
- Safe local APK staging for AndroidManifest.xml, resources, assets, and ARM64 native libraries, with CRC-32 and SHA-256 verification.

Not implemented: complete dynamic linking, guest execution, Android APIs, graphics/audio integration, Bedrock game boot, the full AArch64-to-WASM translator, or compatibility with the imported harness's original package format.

## Build from an APK

Keep your APK in a local, ignored directory such as `game-files/`, then run:

```sh
npm run build:android -- ./game-files/minecraft.apk
```

This extracts the Android manifest/resources, assets, and `lib/arm64-v8a` libraries into `build/android/extracted/`. It rejects unsafe ZIP entries, encrypted/split/ZIP64 archives, symlinks, traversal paths, duplicate paths, unsupported compression, suspicious compression ratios, oversized entries, size mismatches, and CRC failures. A SHA-256 inventory is written alongside the extracted files.

**The command intentionally stops after extraction (exit code 3).** A complete AArch64 ELF-to-WASM translator is not yet integrated. The existing ELF parser, Bionic TLS work, and WASM function bundler are building blocks, not a complete translator. Native `.so` files are not browser-ready WASM, and no game PAK is generated at this stage. See [the APK pipeline notes](docs/android-apk-pipeline.md).

APK contents and generated game artifacts are excluded from Git. Keep proprietary game data local unless redistribution is independently authorized.

## Build the current development package

For synthetic or already-translated runtime inputs:

```sh
npm run build:pak -- ./dist/runtime ./web/artifacts/game.pak
```

ERPAK001 is EaglerRock2's own development container. It is not a claim of compatibility with the imported browser harness package layout. That format must be independently verified and implemented before the harness can consume generated packages.

## Run the browser shell

```sh
npm run serve:web
```

Open http://localhost:8080. The shell loads `web/artifacts/game.pak`, validates every entry, and stores a verified copy in IndexedDB for offline reloads.

## Tests

Requires Node.js 22 or newer:

```sh
npm test
```

## Engineering rules

- Reject malformed or unsupported inputs explicitly.
- Never treat skipped initializers or unresolved symbols as success.
- Keep parsing, loading, linking, execution, and platform compatibility separate.
- Every milestone needs executable fixtures and negative tests.
- Preserve source provenance and licensing when adapting existing work.
- Match the reference build-once/package-once workflow, but generate all game binaries and packages from EaglerRock's own source inputs.
