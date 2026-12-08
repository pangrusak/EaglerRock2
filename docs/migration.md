# Migration ledger

## WASM function-module bundler

- Source: `pangrusak/EaglerRock/runtime/wasm-module-bundler.mjs` and its test.
- Destination: `src/wasm/function-module-bundler.mjs` and `test/function-module-bundler.test.mjs`.
- Reuse rationale: self-contained build-stage algorithm for combining compatible split-function WASM modules.
- Preserved checks: module header/section validation, ABI compatibility, ordered non-overlapping address ranges, helper-call remapping, and WebAssembly instantiation tests.
- Scope: not a .pak container and does not establish 98ping package-format compatibility.

## ERPAK001 browser artifact pipeline

- New implementation in EaglerRock2; no legacy code copied.
- Format: 8-byte magic, little-endian manifest length, UTF-8 JSON manifest, contiguous payload.
- Integrity: each entry carries SHA-256; browser reader verifies all entries before exposing them.
- Builder: deterministic sorted paths, symlink/special-file rejection, output written through a temporary file and rename.
- Browser: IndexedDB stores the large package; service worker caches only the shell.
- Compatibility: internal format only. The reference workflow is being reproduced, but byte-level 98ping compatibility is not claimed.
