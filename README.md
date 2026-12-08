# EaglerRock 2

A test-first AArch64 Android runtime targeting WebAssembly, with an offline browser artifact delivery pipeline.

## Current status

Implemented:
- Bounded ELF64 little-endian parsing with AArch64 and PT_LOAD validation.
- Static Bionic TLS foundation and import resolvers.
- Tested WASM function-module combiner.
- Deterministic ERPAK001 development package builder and browser reader.
- Browser harness-compatible raw PAK writer with Brotli entries, group offsets, cache versions, extra-package stamping, and path-hash collision checks.
- Safe local APK staging with ZIP safety checks, CRC-32 validation, and SHA-256 inventory.
- Pinned source integration with the EaglerRock AArch64 translator and shared-memory APK-to-WASM build orchestration.

Not implemented: complete dynamic linking, guest execution, Android APIs, graphics/audio integration, Bedrock game boot, complete AArch64 instruction/relocation coverage, or automatic assembly of a complete harness boot payload.

## First-time setup

```sh
git submodule update --init engine
```

Requirements: Node.js 22+, JDK 21+, and Maven 3.9+.

## Build from an APK

```sh
npm run build:android -- ./game-files/minecraft.apk lib/arm64-v8a/libminecraftpe.so 0x7000000000 0x10000 0x7010000000 0x10
```

This validates/stages APK inputs, builds the pinned EaglerRock translator, and emits supported shared-memory WASM function modules and manifests under `build/android/translated/`. Unsupported functions and unresolved dependencies remain explicit. It does not claim the full game can boot.

## Generate harness-compatible PAK files

Assemble EaglerRock's own runtime payload into `code/`, `lib/`, `assets/`, and optional `extra/` groups, then run:

```sh
npm run build:harness-pak -- ./payload ./build/package
```

Outputs: `eaglerrock.pak`, optional `eaglerrock-extra.pak`, `eaglerrock-index.json`, and `eaglerrock-package.json`. The PAK layout follows the imported harness loader's verified raw-group offsets, Brotli kind-1 entries, extra-package version stamp, and hash-table path index. This proves container-format compatibility, not game boot. The translation output is not yet automatically assembled into a complete bootable payload. Do not use the reference package's precompiled boot JS/WASM or game binaries.

APK contents and generated artifacts are ignored by Git. Keep proprietary game data local unless redistribution is independently authorized.

## Browser shell

```sh
npm run serve:web
```

The ERPAK001 development shell is separate from the imported harness PAK format. Use the harness PAK outputs with a launcher build configured to consume their generated index and package metadata.

## Tests

```sh
npm test
```
