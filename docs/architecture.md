# Architecture and milestones

## Runtime pipeline

1. Artifact inspection: APK/ZIP inventory and ELF metadata.
2. ELF loader: validate headers, program headers, load ranges, and permissions.
3. Dynamic linker: dependencies, symbol scopes, versions, relocations, TLS, constructors, destructors.
4. AArch64 execution: decoding/translation, memory, dispatch, traps, atomics.
5. Android compatibility: Bionic/POSIX, pthreads, JNI, Android native APIs.
6. Browser host: WebAssembly workers, rendering, input, audio, networking.
7. Game integration: initialize native libraries in dependency order without skipping required work.

## Boundaries

The ELF parser must not allocate guest memory or execute code. The loader consumes validated program headers and creates a load plan. The linker consumes the load plan and resolves dependencies and relocations. The execution engine sees mapped guest memory and explicit runtime services.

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
- Decode string/symbol tables, dependencies, relocations, and version metadata.
- Reject missing terminators and out-of-range references.

### M3: Linker

- Implement dependency graph and deterministic symbol scopes.
- Implement AArch64 relocation types with exact semantics.
- Support TLS and constructor ordering.

### M4: Execution and platform

- Establish CPU state, memory access, syscalls, and worker scheduling.
- Add Bionic and JNI against documented ABI behavior and tests.

### M5: Game integration

- Validate native libraries in dependency order.
- Run every required initializer; failures remain fatal unless a documented platform contract says otherwise.

## Legacy implementation policy

The original EaglerRock repository is a reference for observed behavior, test assets, and proven algorithms. Components are ported individually only after their contracts are documented and isolated tests pass. The old runtime is not copied wholesale.


## Browser delivery pipeline

The target is a reproducible offline build that emits a versioned browser-consumable .pak artifact, followed by a thin browser loader. The WASM function-module combiner is a reusable build-stage component, not the final package format. The package format, manifest, integrity checks, and browser loader must be designed and tested together before claiming .pak compatibility. Keep the build pipeline deterministic and keep expensive translation/packing out of browser startup.
