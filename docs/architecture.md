# Architecture and milestones

## Runtime pipeline

1. **Offline build:** inspect APK/ZIP inputs, translate native code, combine WASM modules, stage assets, and produce a deterministic package.
2. **Artifact delivery:** publish a versioned package with a manifest and integrity hashes.
3. **Browser shell:** load the package, validate it, persist it in IndexedDB, and cache the app shell with a service worker.
4. **ELF loader and linker:** the integrated `src/elf/loader.mjs` maps the reachable supplied ELF set, validates DT_NEEDED closure, builds symbol scope, applies the supported AArch64 RELA subset, and returns dependency-first initializer and reverse finalizer plans. It does not yet provide Android system libraries, complete TLS, symbol versions, every relocation type, or guest-call execution.
5. **Execution and Android compatibility:** AArch64 execution, Bionic/POSIX, pthreads, JNI, Android native APIs.
6. **Game integration:** graphics, input, audio, networking, and native library initialization.

## Browser delivery contract

The delivery workflow is offline-build-first. Expensive translation and package generation must not happen during browser startup.

- Input: a staged directory of runtime files, WASM modules, manifests, and assets.
- Build: deterministic package generation; sorted normalized paths; SHA-256 for every entry; atomic output publication.
- Runtime: fetch the package once, validate its complete index and every file digest, persist a verified copy in IndexedDB, and read entries by path.
- Offline: service worker caches the application shell; IndexedDB stores the large package separately so browser Cache API quotas and shell updates do not accidentally evict the game payload.
- Isolation: the local server sets COOP/COEP/CORP headers in preparation for shared-memory WebAssembly.
- Versioning: package magic and manifest version are explicit. Future incompatible changes require a new version.

ERPAK001 is a new internal format for this implementation. It is not represented as byte-compatible with 98ping's .pak. The reference workflow is the build-once, distribute-one-artifact, cache-and-load-in-browser model; exact format compatibility requires source/specimen verification.

### Guest memory foundation

`src/runtime/guest-memory.mjs` maps uint64 guest addresses independently of host linear-memory offsets. It enforces mapped-range and read/write checks, grows shared memory only within a configured maximum, supports runtime allocations, and can stage PT_LOAD images with zero-filled BSS. Current ELF image mapping uses the union of segment permissions for the whole image; per-segment protection and `mprotect` are not implemented.

## Runtime boundaries

The ELF parser must not allocate guest memory or execute code. `loadElfLibrarySet` maps raw ET_DYN PT_LOAD images, constructs the dependency/symbol scope, and applies the supported relocations. `loadPackagedElfLibrarySet` instead consumes the translator's already-relocated ELF package entries, adds only explicitly declared external dependency placeholders, rejects unresolved imports, and never reapplies relocations. Constructor/finalizer invocation is callback-based; only the eventual guest execution engine may supply a real guest-call callback. Neither path invents Android system-library implementations.

No subsystem may silently convert an unsupported feature into success. Errors must identify the object, operation, and relevant address or symbol.

## Milestones

### M0: ELF inspection
- Parse ELF64 little-endian headers and program headers.
- Require EM_AARCH64 for Android native objects.
- Validate file ranges, entry sizes, alignment, and integer overflow.
- Cover malformed and truncated inputs with negative tests.

### M1: Load planning
- Compute page-aligned PT_LOAD ranges and permissions.
- Validate p_filesz <= p_memsz and alignment congruence.
- Do not map memory until the complete plan validates.

### M2: Dynamic metadata
- Parse PT_DYNAMIC with bounded iteration.
- Decode dynamic strings, DT_NEEDED/DT_SONAME, complete DT_HASH/DT_GNU_HASH symbol tables, RELA tables, and PLT RELA tables.
- Reject missing terminators and out-of-range references.
- Remaining: symbol version negotiation, REL/Android-packed relocation decoding, and broader dynamic-tag coverage.

### M3: Linker
- Implemented: reachable DT_NEEDED closure validation, breadth-first lookup scope, dependency-first initialization order, symbol visibility/weak-vs-strong lookup, and integrated library mapping plus relocation application.
- Apply the implemented AArch64 RELA subset (RELATIVE, ABS32/64, PREL64, GLOB_DAT, JUMP_SLOT, DTPMOD64, DTPREL64, and TPREL64 with a caller-supplied TLS resolver).
- Implemented: parse DT_INIT/DT_INIT_ARRAY and DT_FINI/DT_FINI_ARRAY; return ordered callback plans.
- Remaining: Android system-library providers, symbol version negotiation, TLSDESC, IFUNC/IRELATIVE, Android packed relocations, static TLS layout, per-segment protection, and connecting constructor callbacks to guest execution.

### M4: Execution and platform
- Establish CPU state, memory access, syscalls, and worker scheduling.
- Add Bionic and JNI against documented ABI behavior and tests.

### M5: Game integration
- Supply the complete Android native dependency closure, including explicit Bionic/platform providers.
- Connect loader callbacks to the guest dispatcher and run every required initializer; failures remain fatal unless a documented platform contract says otherwise.

## Legacy implementation policy

The original EaglerRock repository is a reference for observed behavior, test assets, and proven algorithms. Components are ported individually only after their contracts are documented and isolated tests pass. The old runtime is not copied wholesale.
