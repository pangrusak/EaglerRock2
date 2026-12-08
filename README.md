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

Not implemented: complete dynamic linking, guest execution, Android APIs, graphics/audio integration, Bedrock game boot, or compatibility with 98ping's proprietary/external .pak format.

## Build a package

Put the browser runtime payload in a directory, then run:

```sh
npm run build:pak -- ./dist/runtime ./web/artifacts/game.pak
```

The builder rejects symlinks and special files, sorts paths, records each file's size and SHA-256, and writes the output atomically. The package is deterministic for identical input bytes.

## Run the browser shell

```sh
npm run serve:web
```

Open http://localhost:8080. The shell loads `web/artifacts/game.pak`, validates every entry, and stores a verified copy in IndexedDB for offline reloads. Place a generated package at that path before launching.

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
- The ERPAK001 container is EaglerRock2's initial package format, not a claim of 98ping format compatibility. Match the reference workflow, and only claim wire-format compatibility after independently verifying it.
