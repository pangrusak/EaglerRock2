

### WASM function-module bundler

- Source: pangrusak/EaglerRock/runtime/wasm-module-bundler.mjs and its test.
- Destination: src/wasm/function-module-bundler.mjs and test/function-module-bundler.test.mjs.
- Reuse rationale: this is a self-contained build-stage algorithm that combines compatible split-function WASM modules into one dispatcher module. It does not import the legacy host or depend on its runtime state.
- Preserved checks: module header/section validation, ABI compatibility, ordered non-overlapping address ranges, helper-call remapping, and WebAssembly instantiation tests.
- Scope: this is not a .pak container and does not establish compatibility with 98ping's package format. It is one component of the offline artifact pipeline.
