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
- A pinned source integration with the EaglerRock AArch64 translator. The build orchestrator runs its Maven verification and shared-memory APK-to-WASM function translation.

Not implemented: complete dynamic linking, guest execution, Android APIs, graphics/audio integration, Bedrock game boot, complete AArch64 instruction/relocation coverage, or compatibility with the imported harness's original package format.

## First-time setup

Initialize the translator source dependency:

```sh
git submodule update --init engine
```

Requirements: Node.js 22+, JDK 21+, and Maven 3.9+.

## Build from an APK

Keep your APK in a local, ignored directory such as `game-files/`. First identify the root native library and choose non-overlapping guest-memory addresses for the image range and import stubs. Then run:

```sh
npm run build:android -- ./game-files/minecraft.apk lib/arm64-v8a/libminecraftpe.so 0x7000000000 0x10000 0x7010000000 0x10
```

The command:
1. Safely stages AndroidManifest.xml, resources, assets, and ARM64 native libraries into `build/android/extracted/`.
2. Runs `mvn verify` against the pinned EaglerRock translator source.
3. Runs `emit-wasm-apk-all-shared` against the original APK, writing translated function modules, the link plan, and `wasm-functions-manifest.json` into `build/android/translated/`.

The translator emits function-level modules only for code it can prove it supports. Unsupported functions and unresolved dependencies remain explicit in its manifests; a successful process exit does not prove the full game can boot.

**PAK generation is a separate next stage.** ERPAK001 is EaglerRock2's own development container and is not compatible by assumption with the imported browser harness package layout. We will only emit a harness-consumable PAK after the index, compression, and package-offset rules have been verified and implemented. This command does not pretend otherwise.

APK contents and generated game artifacts are excluded from Git. Keep proprietary game data local unless redistribution is independently authorized.

## Build the current development package

For synthetic or already-translated runtime inputs:

```sh
npm run build:pak -- ./dist/runtime ./web/artifacts/game.pak
```

## Run the browser shell

```sh
npm run serve:web
```

Open http://localhost:8080. The shell loads `web/artifacts/game.pak`, validates every entry, and stores a verified copy in IndexedDB for offline reloads.

## Tests

```sh
npm test
```

## Engineering rules

- Reject malformed or unsupported inputs explicitly.
- Never treat skipped initializers or unresolved symbols as success.
- Keep parsing, loading, linking, execution, and platform compatibility separate.
- Every milestone needs executable fixtures and negative tests.
- Preserve source provenance and licensing when adapting existing work.
- Generate all game binaries and packages from EaglerRock's own source inputs.
