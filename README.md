# EaglerRock 2

A test-first AArch64 Android runtime targeting WebAssembly, with an offline browser artifact delivery pipeline.

## Current status

Implemented:
- Bounded ELF64 little-endian parsing with AArch64 and PT_LOAD validation.
- Sparse 64-bit guest-address mapping plus an optional contiguous guest virtual-memory window, backed by bounded, growable shared WebAssembly memory with ELF PT_LOAD staging and reserved runtime allocations.
- Integrated ELF library-set loader that maps every reachable PT_LOAD image before linking, validates the DT_NEEDED closure, resolves cross-library symbols, applies supported relocations, and produces dependency-first constructor/reverse finalizer plans.
- PT_DYNAMIC dependency/string metadata parsing, DT_HASH/DT_GNU_HASH symbol enumeration, ELF symbol visibility and weak/strong lookup, plus a tested AArch64 RELA relocation core (RELATIVE, ABS32/64, PREL64, GLOB_DAT, JUMP_SLOT, and initial TLS forms).
- ELF DT_INIT/DT_INIT_ARRAY and DT_FINI/DT_FINI_ARRAY parsing, with sequential guest constructor/finalizer execution through the runtime dispatcher; the real APK constructor chain has not yet been validated.
- Static Bionic TLS module layout and template copying, TPIDR_EL0 setup, and __tls_get_addr/TLSDESC resolver imports; per-thread lifecycle is still incomplete.
- Lazy shared-memory WASM function dispatcher with bounded module caching, PC range lookup, and runtime ABI checks.
- Browser guest-execution foundation with the translator's 824-byte AArch64 state block, a contiguous guest virtual-memory window, and explicit function-entry dispatch.
- Multi-module guest call/return dispatch with a bounded dispatch budget and awaited synchronous/asynchronous host-import trampolines.
- PAK-to-runtime orchestration that verifies runtime manifests, maps the complete packaged ELF set into the configured linear guest window, reserves import-stub addresses, and wires lazy WASM batch loading.
- Bounded Bionic memory/string imports and a first-fit guest heap with allocation/free/coalescing, calloc/realloc, aligned allocation, POSIX allocation, usable-size reporting, and strict invalid/double-free detection.
- An explicit Bionic pthread synchronization subset for shared-memory mutexes, condition variables, rwlocks, spinlocks, attributes, thread identity, `pthread_once`, key/value TLS slots, thread naming, thread attributes and yielding; contended blocking calls return `ENOTSUP` on the browser UI thread rather than freezing it. Key destructors and thread-exit cleanup remain pending.
- Bionic process, clock, nanosleep, uname, sysconf, hostname, secure-random and Android native logging imports, including bounded AArch64 variadic integer/string formatting.
- C++ ABI support for `__cxa_atexit`/`__cxa_finalize`, static initialization guard words, pure/deleted virtual traps, and thread-local destructor registration. Thread-local destructor execution is available through the runtime cleanup hook; automatic cleanup still depends on real thread-exit support.
- A bounded POSIX file-descriptor/VFS subset for APK asset reads, guest file creation and updates, stat/seek/truncate/rename, with automatic OPFS-backed persistence when the browser supports it.
- A partial JNI 1.6 JavaVM/JNIEnv table with class/object/string/array/reference support, native method registration, root JNI_OnLoad invocation, native AAssetManager asset open/read/seek/buffer/directory APIs, and Java-side SystemProperties, SystemClock, Process, Log and File bridges. The default Java compatibility profile is Android API 35 and can be overridden at runtime; it is a host profile, not proof of the APK target SDK.
- APK-registered GameActivity native initialization and lifecycle callbacks, a browser-backed ANativeWindow/Java Surface bridge, an EGL-to-WebGL2 bridge, a partial GLES3-to-WebGL2 API layer, and serialized browser page/visibility lifecycle callbacks.
- An NDK AInputQueue key/motion event ABI and an opt-in browser keyboard/multitouch adapter. GameActivity's Java MotionEvent/KeyEvent callback path is not yet wired.
- Sequential async ELF constructor/finalizer driving through translated guest entrypoints; constructor failures stop startup and cannot be retried blindly.
- Tested WASM function-module combiner, now used to bundle translated functions into address-dispatched shared-memory modules.
- Deterministic ERPAK001 development package builder and browser reader.
- Browser harness-compatible raw PAK writer with Brotli entries, group offsets, cache versions, extra-package stamping, and path-hash collision checks.
- Safe local APK staging with ZIP safety checks, CRC-32 validation, and SHA-256 inventory, preserving Android manifest/resources separately from Bedrock assets.
- Pinned source integration with the EaglerRock AArch64 translator.
- APK build orchestration that translates supported functions, bundles them into 1,024-function address-dispatched WASM modules, packages the dispatcher source and runtime manifest, assembles relocated ELF images and APK assets, then writes harness-compatible PAK files.

Not implemented: complete Android system-library/Bionic dependency providers, symbol version negotiation, full relocation coverage (including TLSDESC/IFUNC and Android packed relocations), per-segment memory protection, pthread thread creation/join and per-thread TLS lifecycle/destructors, broad Java framework coverage, full GLES coverage and visible frame presentation, GameActivity MotionEvent/KeyEvent delivery, Android audio/FM0D integration, Bedrock game boot, and a complete Android process/game lifecycle.

## First-time setup

```sh
git submodule update --init engine
```

Requirements: Node.js 22+, JDK 21+, and Maven 3.9+.

## Build from an APK

```sh
npm run build:android -- ./game-files/minecraft.apk lib/arm64-v8a/libminecraftpe.so 0x7000000000 0x10000 0x7020000000 0x10
```

The command:
1. Validates and stages Android manifest/resources/assets/ARM64 libraries.
2. Builds the pinned EaglerRock translator with Maven.
3. Emits supported shared-memory WASM function modules and the APK link plan.
4. Assembles only those generated modules, relocated ELF images, and APK assets into a payload.
5. Writes `eaglerrock.pak`, optional `eaglerrock-extra.pak`, `eaglerrock-index.json`, and `eaglerrock-package.json` under `build/android/package/`.

Unsupported functions and unresolved dependencies remain explicit in the translator manifests. The package includes an `eaglerrock-boot-status.json` file marking it non-bootable until the browser boot glue and required Android/JNI/platform adapters are implemented. **PAK generation is real; playable Bedrock boot is not claimed.**

All compiled modules and packages are generated from EaglerRock's own translator and your local APK. No 98ping game binaries are copied. APK contents and generated artifacts are ignored by Git; keep proprietary game data local unless redistribution is independently authorized.

## Manual harness PAK generation

For an already assembled payload:

```sh
npm run build:harness-pak -- ./payload ./build/package
```

The writer uses the imported harness loader's raw group offsets, Brotli kind-1 entries, extra-package version stamp, and two-word path-hash collision checks. This is container compatibility, not proof of game boot.

## Browser shell

```sh
npm run serve:web
```

The ERPAK001 development shell is separate from the imported harness PAK format. After a successful APK build, run `npm run serve:harness` from the repository root and open `http://localhost:8000/?proxy=`. The launcher defaults to EaglerRock artifact mode, loads the generated index, package metadata, and PAK files from `/artifacts/`, downloads and caches the PAK, then stops with the exact boot blockers recorded by the build instead of pretending the game started. The opt-in `?runtimeProbe=1&music=0&proxy=` diagnostic mode loads the PAK module graph, maps relocated ELF libraries, initializes the partial JNI/Java framework and Bionic imports, and attempts the ELF constructor chain followed by the root library JNI_OnLoad entrypoint when exported. It stops and reports the first real blocker; it does not launch Android or claim a playable game.

## Tests

```sh
npm test
```
