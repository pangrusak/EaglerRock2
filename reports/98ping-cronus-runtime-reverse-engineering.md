# Cronus Runtime Reverse-Engineering Notes

**Status:** Preliminary; based on the 9,549-line JavaScript loader analysis supplied in the project discussion. The original `.bin`/WASM artifact has not yet been made available for independent inspection. Statements below distinguish observed loader behavior from hypotheses about code inside WASM.

**Target project:** 98ping's Cronus runtime, reportedly built from an Emscripten-generated loader at `/Users/max/Desktop/ArchMC/Cronus-fps/recomp/rt/cold.js`.

**Purpose:** Document externally observable architecture that may inform EaglerRock2. This is an architectural study, not a plan to copy compiled game binaries or proprietary implementation code.

## 1. Executive summary

The loader describes a multi-module WebAssembly runtime with:
- ARM64-like guest CPU state exposed through WebAssembly globals.
- A table-based dispatch mechanism whose slots can be redirected to shard entrypoints.
- A cold-shard cache that retains compiled `WebAssembly.Module` objects while allowing per-thread `WebAssembly.Instance` objects to be recreated.
- Generation-based cache pruning.
- Shared linear memory with worker-specific module instances.
- Worker distribution of compiled modules to recently active workers.
- Browser integration for graphics, audio, input, clipboard, timing, and network operations.

The most important memory-management distinction is that **unloading a shard slot is not the same as evicting its compiled module**. The described unload operation restores a stub in the function table. The compiled module remains cached until pruning removes its cache reference. Re-instantiation can therefore avoid recompilation, but it does not by itself release compiled-code memory.

## 2. Cold-module loader

### 2.1 Shard identity and entrypoints

- Chunk files follow the naming pattern `cold/NNNNN.wasm`.
- Each chunk is keyed by a shard ID (`sid`).
- A shard exports an entrypoint named `cronus_shard_<sid>_enter`.
- The loader installs that entrypoint into a WebAssembly table slot using `setWasmTableEntry`.

### 2.2 Compiled-module cache

- `Module.cronusModules[sid]` reportedly stores `{ gen, module }`.
- A cache hit requires the requested generation to match the cached generation.
- A hit returns status `2` (reused) and skips fetching/compiling.
- A miss builds a `WebAssembly.Module` from bytes and returns status `1` (fresh).

### 2.3 Byte sources

The loader reportedly supports:
1. Bytes already present in WebAssembly memory, supplied by `src` and `len`.
2. Browser-side synchronous XHR.
3. Node-side filesystem reads.

The synchronous XHR path is an observed loader detail from the supplied analysis; its exact execution context and browser compatibility implications still need direct source verification.

### 2.4 Instantiation and imports

- A shard is instantiated with `new WebAssembly.Instance`.
- Its imports are supplied from the main module's exports plus shared memory.
- The loader checks requested imports against exports from the main module.
- If an expected export is absent, it logs a missing-import diagnostic and aborts that shard load.

This suggests a modular ABI boundary: each shard expects a known set of host/runtime exports. It does **not** prove that every unresolved native guest import has a working implementation. The actual import objects and export names must be inspected.

### 2.5 Unload versus prune

- `web_cold_unload(slot)` restores the original stub in the selected table slot.
- It does not delete the corresponding entry from `Module.cronusModules`.
- `web_cold_prune(gen)` removes cached modules whose generation differs from the supplied generation.
- Consequently, unloading appears to make a shard inactive in dispatch while preserving the compiled module for a cheaper later re-instantiation.
- Pruning is the described mechanism for dropping the JavaScript references that keep obsolete compiled modules reachable.

**Important qualification:** removing the final JavaScript reference makes a module eligible for garbage collection; it does not guarantee immediate reclamation of browser-engine compiled code. The loader's own counters and memory-pressure routines can provide evidence, but actual release timing is engine-dependent.

### 2.6 Generation tagging

The supplied analysis reports that a fresh module can have an eight-byte custom section appended when generation tagging is enabled.

The proposed explanation—that this changes the module bytes to prevent stale browser compilation-cache reuse—is **unverified**. A custom section is generally ignored by WebAssembly execution semantics, but the reason for adding it cannot be established from the observed behavior alone. Inspect the exact byte construction and cache-key behavior before drawing a conclusion.

### 2.7 Garbage-collection pressure and counters

- A `FinalizationRegistry` tracks `Made`, `Freed`, and `Live` counts.
- `web_cold_collect(mb)` reportedly allocates and transfers large buffers to encourage garbage collection.
- These are diagnostic/pressure mechanisms, not deterministic APIs for freeing a particular WebAssembly module.

### 2.8 Worker distribution

- Compiled modules are sent to workers using `cronusModule` messages.
- The loader reportedly limits distribution to workers active within the previous five seconds, using an activity timestamp table.
- Workers instantiate their own shard instances from the received compiled module.

This is consistent with sharing compiled module objects across workers while maintaining separate instances. The exact worker lifecycle, race handling, and cache-coherence behavior still require source inspection.

## 3. Execution-engine interface visible from JavaScript

The supplied inspection reports that the following names appear only in declaration/export-binding contexts, not as ordinary calls made by the JavaScript loader:

- `cronus_jump`
- `cronus_unwind_jump`
- `cronus_call`
- `cronus_svc`
- `cronus_trap_packed`
- `cronus_slot_report`
- `cronus_thread_dump`

The safe conclusion is that these are exposed WASM exports available to host-side code or debugging tools. Their behavior cannot be established from names alone.

Possible interpretations, explicitly **hypotheses**:
- `cronus_call`: guest-call entrypoint.
- `cronus_svc`: supervisor-call or syscall-related entrypoint.
- `cronus_trap_packed`: packed trap/fault reporting.
- `cronus_slot_report`: dispatch-table diagnostics.
- `cronus_thread_dump`: per-thread execution-state diagnostics.
- `cronus_jump` / `cronus_unwind_jump`: execution transfer and unwind-related entrypoints.

The loader's stock Emscripten `abort()` behavior and `_emscripten_thread_crashed` export do not reveal how guest CPU exceptions are translated into Cronus-specific traps. That logic is inside the WASM engine or another native component.

## 4. Guest CPU state exposed as WASM globals

The supplied inspection reports these exported globals:

- Integer registers: `cpu_x0` through `cpu_x30`.
- Stack pointer: `cpu_sp`.
- Flags/state: `cpu_nf`, `cpu_zf`, `cpu_cf`, `cpu_lt`.
- Additional state: `cpu_membase`, `cpu_unwind`.

### Observations and hypotheses

- The register names strongly suggest an AArch64 guest register file.
- `cpu_membase` may be a guest-address-to-linear-memory base or related address-translation value.
- `cpu_unwind` may signal that translated execution should leave the current dispatch path.
- The absence of an exported `cpu_vf` does not prove overflow is unused. `cpu_lt` may encode a derived comparison condition, but the flag semantics require instruction-level inspection.
- The supplied export list contains no obvious FP/SIMD register globals. Those registers may be represented in linear memory, in function locals, in another state structure, or not be exposed through this interface. No conclusion is possible yet.

### Shared state across shards

The loader reportedly provides shard instances with imports from the main module's exports. If the CPU globals are among those imported exports, shards can operate on the same main-instance register globals. This would allow shard entrypoints to share CPU state without passing all registers as function arguments.

This must be confirmed by inspecting the actual import object and module import declarations.

## 5. Dispatch-table observations

- Guest code addresses reportedly map to slots in `__indirect_function_table`.
- Loading a shard replaces a slot with `cronus_shard_<sid>_enter`.
- Unloading restores the original stub.
- The stub is expected to remain callable rather than leaving a null table entry.

A plausible design is that the stub handles a cold/missing shard and initiates loading or another fallback path. **This is not proven by the JavaScript description alone.** The stub's WASM body and its callers must be disassembled to establish whether it loads, traps, queues, or otherwise handles a missing shard.

## 6. Thread and instance model

The reported design is consistent with:
- A compiled `WebAssembly.Module` being transferable to multiple workers.
- Each worker creating its own `WebAssembly.Instance`.
- Each instance owning its own non-imported mutable globals.
- Shared linear memory being imported by all relevant instances.

If the CPU globals are defined in the main module and imported by shards, the main instance's globals are shared by those shards within that worker. Separate worker instances would normally have separate copies of their own non-imported globals, while all workers may access the same imported shared memory.

This is a more precise statement than saying all workers share one register file: **WebAssembly globals are instance-scoped, not automatically shared across workers.** The actual instance/import graph is needed to determine which globals are shared and which are per-worker.

## 7. Other runtime subsystems reported in the loader

The supplied analysis also identified these host/browser integrations:

### Graphics
- WebGL2.
- OffscreenCanvas used in a worker.
- ImageBitmap frame transfer.
- GL census and shader-health diagnostics.
- Context loss and restoration handling.
- Texture data transfer into WASM.

### Audio
- Audio ring-buffer integration.

### Input and browser APIs
- Clipboard integration.
- Pointer lock and keyboard/input handling.
- VSync coordination.
- A reported policy that pauses VSync after eight missed frames for five seconds.

### Async execution
- Emscripten Asyncify is reportedly used around asynchronous fetch, VSync, and yielding paths.

### Networking
Reported endpoints include:
- `/__cronus/http`
- `/__cronus/ws`
- `/__cronus/udp`
- `/__cronus/dns`
- `/__cronus/xbox`

The loader also reportedly exposes `web_signin` and `web_step`. Exact request formats, authentication behavior, and transport semantics have not yet been independently checked.

### Memory and module diagnostics
Reported exports/helpers include:
- `cronus_heap_dump`
- `cronus_thread_dump`
- `cronus_slot_report`
- `cronus_trap_packed`
- `cronus_profile_phase`
- `web_shader_report`

## 8. Comparison with EaglerRock2

The current EaglerRock2 README describes a different but related architecture:
- An 824-byte AArch64 state block.
- Shared-memory WASM function modules.
- Lazy function dispatch with bounded module caching and PC-range lookup.
- Runtime ABI checks.
- Multi-module guest call/return dispatch.
- Function modules bundled in groups of up to 1,024 translated functions.
- PAK packaging of generated modules and runtime metadata.

Potentially reusable architectural ideas:

1. **Separate residency from compilation.** Track whether a module is compiled, instantiated, and currently installed in dispatch as distinct states.
2. **Use stable dispatch stubs.** A stable stub can represent a missing or evicted code region without making table entries invalid.
3. **Generation-aware caches.** Associate compiled artifacts with a translator/runtime ABI generation so stale modules cannot silently mix with new ones.
4. **Per-worker instance management.** Share compiled modules where supported, but explicitly model worker-local mutable globals and state.
5. **Measure memory honestly.** Distinguish module bytes, compiled-code residency, instance/global state, linear memory, and browser-managed overhead.
6. **Dependency-aware eviction.** Before evicting a module, know which dispatch slots, callers, and active workers depend on it.

Do not assume EaglerRock2's 1,024-function batches are equivalent to Cronus cold shards. Batch boundaries, function dependencies, relocations, shared globals, and entrypoint semantics must be mapped first.

The Cronus loader's reported 1.25 GB shared heap should not be copied as a default. EaglerRock2 targets constrained 4 GB Chromebooks, so heap sizing and module residency need measurements against that hardware.

## 9. Open questions and evidence needed

### Highest priority: binary and module metadata
- Obtain the original `.bin` and identify its exact format and whether it contains embedded WASM.
- Locate the main WASM module and cold shard WASM files.
- Record SHA-256 hashes, file sizes, WASM version/features, imports, exports, memories, tables, and custom sections.
- Determine whether the loader's `.bin` is a renamed JavaScript source, an archive/container, or another artifact.

### Execution engine
- Disassemble `cronus_jump`, `cronus_unwind_jump`, `cronus_call`, and `cronus_svc`.
- Determine signatures and side effects of the exported globals.
- Trace the missing-shard stub and all table writes.
- Identify trap encoding, unwind protocol, and call/return state.
- Identify FP/SIMD state representation.

### Shard lifecycle
- Confirm whether `web_cold_unload` is safe while a shard is executing.
- Determine whether slot restoration is atomic or synchronized across workers.
- Establish whether multiple slots can reference one shard.
- Inspect generation-tag byte mutation and its actual purpose.
- Determine what references are removed during prune and whether worker-held references keep modules alive.
- Measure whether re-instantiation is materially faster than recompilation.

### Worker model
- Map main-thread and worker module instances.
- Identify which globals are defined versus imported.
- Confirm whether CPU state is per worker, per instance, or stored in shared memory.
- Inspect worker activity timestamps, module message ordering, and worker shutdown behavior.

### Browser subsystems
- Recover exact endpoint schemas and transport framing.
- Identify VSync timeout and missed-frame state transitions.
- Inspect graphics context recovery and resource ownership.
- Determine audio ring-buffer layout and synchronization.

## 10. Confidence ledger

| Claim | Current confidence | Basis |
|---|---|---|
| Shards are named `cold/NNNNN.wasm` and have shard-specific entrypoints | Reported observation | Supplied loader analysis |
| Compiled modules are cached by shard and generation | Reported observation | Supplied loader analysis |
| Unload restores a table stub without deleting the module cache entry | Reported observation | Supplied loader analysis |
| Prune removes entries from the compiled-module cache | Reported observation | Supplied loader analysis |
| Removing a cache reference immediately frees compiled code | False as a guarantee | JavaScript GC is nondeterministic |
| Main exports and shared memory are supplied to shard instances | Reported observation | Supplied loader analysis |
| Every worker has its own CPU globals | Plausible, unverified | Depends on instance/global import graph |
| Missing-shard stubs trigger loading | Hypothesis | Stub body not inspected |
| `cpu_lt` replaces an architectural overflow flag | Hypothesis | Flag semantics not disassembled |
| Custom-section generation tag defeats stale compile-cache reuse | Hypothesis | Motivation not established |
| Cronus engine uses a table-based shard dispatch path | Strongly supported | Loader's table slot replacement behavior |
| Cronus jump/unwind implementation is understood | No | Logic is inside WASM |

## 11. Next analysis sequence

1. Acquire the original `.bin` and inventory its format, hashes, and embedded assets.
2. Extract/identify the main WASM module and shard modules, if present.
3. Run WASM metadata inspection before full disassembly.
4. Disassemble only the jump/unwind exports and missing-shard stub first.
5. Map module imports/exports and global ownership across main and shard instances.
6. Trace load, instantiate, table-install, unload, and prune call paths.
7. Add verified findings and citations/offsets to this report; keep hypotheses visibly labeled.

---

## Source and provenance notes

This report consolidates the user's supplied analysis of the 9,549-line Emscripten-generated JavaScript loader and the EaglerRock2 repository README. The original `.bin`, main WASM binary, and cold shard binaries were not available for this report's preparation. Therefore, loader details are recorded as reported observations rather than independently verified source-level facts. No compiled game binaries have been copied into EaglerRock2.


---

# Addendum: Direct inspection of `reports/cronus.bin`

**Inspection date:** 2026-12-09  
**Repository artifact:** `reports/cronus.bin`  
**Git blob SHA:** `d65567fafffc1448a626a2e7948293380140db69`  
**File size reported by GitHub:** 347,561 bytes  
**Decoded source length:** 9,550 lines (including the final split line); this matches the previously reported approximately 9,549-line Emscripten loader.

## A. Artifact identification

The file is not a WASM binary. Its first bytes decode to ordinary JavaScript source beginning with:

```js
// include: shell.js
// include: minimum_runtime_check.js
// end include: minimum_runtime_check.js
// The Module object: Our interface to the outside world.
```

The loader includes a source-path comment naming:

```text
/Users/max/Desktop/ArchMC/Cronus-fps/recomp/rt/cold.js
```

This confirms that the uploaded `.bin` is a renamed or repackaged text JavaScript loader, not the `cronus_boot.wasm` engine binary. It can be analyzed directly as source, but it cannot provide the WASM function bodies for `cronus_jump` or `cronus_unwind_jump`.

## B. Exact cold-loader source findings

The following line numbers refer to the uploaded 9,550-line source as decoded from the repository artifact.

### B.1 Worker-side compiled-module receipt

Lines 52–61 show that a pthread worker listens for messages with `cmd === "cronusModule"`. It stores `{ gen, module }` under `Module.cronusModules[sid]`, or deletes that entry when the message has no module.

This is direct evidence that the worker-side cache stores compiled `WebAssembly.Module` objects and that the cache can be updated or cleared by messages.

### B.2 Cache lookup and generation match

Lines 7989–7995:
- Construct the filename as `cold/` + five-digit zero-padded shard ID + `.wasm`.
- Look up `Module.cronusModules[sid]`.
- Reuse `entry.module` only when `entry.gen === gen`.
- Set `how` to 2 for a reused module, 1 for a newly compiled module.

This directly verifies the generation-matched module-cache behavior.

### B.3 Compilation from guest memory and custom section

Lines 7997–8006 show the memory-source path:
- Normalize `src` and `len` to unsigned values.
- Copy bytes from the WASM heap into a new `Uint8Array`.
- When `gen && fresh`, append the eight bytes `[0, 6, 1, 103, gen byte 0, gen byte 1, gen byte 2, gen byte 3]`.
- Construct `new WebAssembly.Module(code)`.
- Attempt to detach the temporary buffer with `code.buffer.transfer(0)`.

The source confirms the exact appended bytes. It does **not** explain why the custom section is appended. Any explanation involving browser compilation-cache invalidation remains speculative.

### B.4 Compilation from file/network source

Lines 8007–8037 show the alternate source path:
- Build the URL from `scriptDirectory`, the shard filename, and the query string.
- In Node, read the file using `fs.readFileSync`.
- In the browser, try `self.cronusReadSync`; otherwise use synchronous XHR.
- Require HTTP status 200 for the XHR path.
- Optionally append the same eight-byte generation custom section.
- Compile using `new WebAssembly.Module(code)`.
- Attempt to transfer/detach byte buffers in browsers.

This verifies the reported two-source design (bytes already in memory versus a file/read path) and clarifies that the custom generation bytes are appended in both fresh-compilation paths.

### B.5 Import construction and missing-export failure

Lines 8038–8055 show the actual shard instantiation ABI:
- Obtain the main module's raw exports via `Object.getPrototypeOf(wasmExports) || wasmExports`.
- Enumerate imports with `WebAssembly.Module.imports(mod)`.
- For memory imports, supply `wasmMemory`.
- For other imports, look up the import name in the main module exports.
- If an import is absent, log an error and return 0.
- Instantiate with `new WebAssembly.Instance(mod, { env })`.

This is stronger than a name-based inference: the code explicitly enumerates module imports and resolves them by name from the main module's exports, with a special case for memory. It also means the earlier broad wording “main exports plus shared memory” should be read as “the shard's `env` import object is populated from the main exports and the main memory for imports actually declared by that shard.”

### B.6 Table-slot installation

Lines 8069–8072 show:
- A per-slot original stub is saved in `Module.cronusColdStubs` the first time that slot is installed.
- The shard export `cronus_shard_<sid>_enter` is written into the selected table slot.
- The load function returns the earlier `how` status.

This directly verifies the saved-stub/table-replacement behavior.

### B.7 Unload and prune are distinct

Lines 8181–8195:
- `web_cold_unload(slot)` restores the saved stub in the table slot.
- It does not delete the compiled module from `Module.cronusModules`.
- `web_cold_prune(gen)` iterates the cache and deletes entries whose generation differs from a per-shard generation value read from WASM memory.

The exact prune comparison is not simply “does not match the one scalar gen argument.” The argument is used as a pointer/base into a guest-memory array: the expected generation for shard `sid` is read from `HEAPU32[(gen >>> 2) + +sid]`. The cached module is removed if that per-shard value differs from `shared[sid].gen`.

This is an important correction to the earlier shorthand description of `web_cold_prune(gen)`: its parameter is used as a pointer to a generation table, not merely a generation number.

### B.8 Collection helper

Lines 8200–8206 show `web_cold_collect(mb)`:
- Allocates temporary ArrayBuffers in chunks up to 256 MiB, attempting to allocate the requested number of MiB.
- Catches allocation failures.
- Calls `transfer(0)` on each allocated buffer.

This is a memory-pressure/collection nudge, not a deterministic way to collect a specific WebAssembly module.

## C. Worker sharing and prefetch details

Lines 8080–8104 show additional details:
- A local `compiled` map is used by the prefetch system.
- A `share(worker, sid)` helper posts `{ cmd: "cronusModule", sid, gen, module }` to a worker.
- The worker activity test checks a worker pointer against an activity table and compares the current time with a timestamp; the threshold is 5,000 ms.
- `Module.cronusColdShare(sid)` distributes a cached module to workers, with a special drop path when the module is absent.
- The Emscripten `PThread.loadWasmModuleToWorker` hook is wrapped so that held-module state can also be sent when a worker is initialized.

The complete prefetch scheduler occupies the surrounding lines 8077–8177 and should be inspected next for queue limits, concurrency, ordering, failure handling, and how the compiled map is populated.

## D. Export binding: the JS does not call the jump exports

Lines 8810–8900 declare and bind imports from the WASM binary. The source explicitly assigns:
- `wasmExports["cronus_call"]` to `_cronus_call` (line 8852).
- `wasmExports["cronus_unwind_jump"]` to `_cronus_unwind_jump` (line 8856).
- `wasmExports["cronus_svc"]` to `_cronus_svc` (line 8858).
- `wasmExports["cronus_slot_report"]` to `_cronus_slot_report` (line 8859).
- `wasmExports["cronus_trap_packed"]` to `_cronus_trap_packed` (line 8860).
- `wasmExports["cronus_thread_dump"]` to `_cronus_thread_dump` (line 8894).
- `wasmExports["cronus_jump"]` to `_cronus_jump` (line 8900).

A full-text occurrence count in this file found each of these names four times. The occurrences are declaration/binding/export plumbing; no ordinary JavaScript call site for these functions was found. This confirms that the loader exposes the functions but does not reveal their internal dispatch logic.

The exported CPU globals are likewise bound from the WASM exports. The source's declaration list includes `cpu_x0` through `cpu_x30`, `cpu_sp`, `cpu_unwind`, `cpu_membase`, `cpu_nf`, `cpu_zf`, `cpu_cf`, and `cpu_lt`. This confirms the names are expected WASM exports, but their exact types, mutability, ownership, and semantics still require module metadata or binary inspection.

## E. Important correction: per-thread state is not yet proven

The source confirms that workers receive compiled module objects and instantiate their own modules through the Emscripten pthread machinery. However, WebAssembly globals are instance-scoped unless imported from another instance. The JS source alone does not establish whether each CPU global is defined in each worker's main module instance, imported from another instance, or otherwise represented.

Therefore, the correct current conclusion is:
- Worker instances are independently instantiated.
- Shared memory is explicitly supplied to cold shard instances for memory imports.
- The CPU global ownership and sharing model remains unverified until the main and shard WASM import/export declarations are inspected.

## F. Next artifact needed

The uploaded `cronus.bin` is now fully identified as JavaScript loader source. To disassemble execution logic, the next required artifact is the actual main WASM binary loaded by this JS (the file supplied to Emscripten's `instantiateWasm`/streaming instantiation path), plus any relevant `cold/NNNNN.wasm` shards.

The most productive next analysis is to inspect the remaining cold prefetch scheduler and the loader's main-WASM instantiation path, then obtain the WASM module itself for function signatures, imports, exports, globals, tables, and code-body disassembly.


## G. Boot preload and demand-prefetch scheduler

Direct inspection of the loader's remaining cold-loader code adds two distinct prefetch paths.

### G.1 Explicit boot preload

Lines 63–104 support a preload range configured by `CRONUS_COLD_PRELOAD=first,count` (or `Module.cronusPreload`). The optional `CRONUS_CODE_VERSION` value is appended to shard URLs as a query parameter.

During `preRun`, the loader:
- Adds an Emscripten run dependency named `cronus-preload`.
- Compiles shard modules using either a custom `self.cronusCompileModules` helper or `WebAssembly.compileStreaming(fetch(url))`.
- Runs three `pump()` loops concurrently.
- Collects successful compiled modules as `{cmd:"cronusModule", sid, gen:0, module}`.
- Wraps `PThread.loadWasmModuleToWorker` so each newly initialized worker receives all preloaded module messages.
- Logs the number of modules preloaded and failures.
- Removes the run dependency after preload compilation finishes.

This is a startup barrier: the Emscripten run dependency prevents normal startup from passing this preRun phase until the configured boot preload work has completed. It does not instantiate the shard modules at this point; it compiles them and arranges to distribute the compiled modules to workers.

### G.2 Demand-prefetch path

Lines 8077–8177 implement a second scheduler:
- It receives a shard range, query suffix, generation-table pointer, limit pointer, worker activity arrays, and a slot count.
- It maintains a queue, a maximum of three simultaneous `WebAssembly.compileStreaming` fetch/compile operations, and counters for requested/completed/failed modules.
- The effective upper bound is `Math.min(end, HEAPU32[limit >>> 2])`.
- It skips shards whose requested generation entry is already nonzero.
- If `self.cronusCompileModules` exists, it batches URL requests through that helper; otherwise it queues work for the three-wide streaming compiler.
- A successful module is cached in the scheduler's `compiled[sid]` map with generation 0, then shared to workers.
- The share routine uses the worker activity timestamp and pointer table to target workers active within the last 5 seconds.
- Failures are counted and logged; completion is logged when all requested work has arrived.

The exact semantics of the generation array are still only partially known: this code checks whether its entry is zero before requesting compilation, and the arrival callback checks that the entry still equals the callback generation before caching. The later load path compares the cache entry's generation to its requested generation.

### G.3 Held boot-module range

Lines 8106–8128 provide an optional integration with `self.cronusHold`:
- It requests a held packed range spanning the first through last shard URLs.
- If successful, the returned held object is sent to unused workers, active pthread workers, and optional sharing hooks.
- `Module.cronusColdDropHeld()` later broadcasts a `cronusSpan` message with a null URL, clears the held object, calls optional release hooks, and logs that the packed boot modules were released after the first world.

This suggests a separate compressed/packed boot-module delivery or retention optimization layered alongside the compiled-module cache. The actual implementation of `cronusHold`, `cronusShareHeld`, and `cronusDropHold` is outside the visible behavior established here and should be traced before assuming the exact storage format or memory ownership.

## H. Updated architecture conclusions

The loader source supports a more precise lifecycle model:

1. **Preload/fetch:** acquire shard bytes, either through the configured preload helper, streaming fetch, a synchronous read helper/XHR, or an in-memory source.
2. **Compile:** produce a `WebAssembly.Module`, optionally with a generation-specific custom section.
3. **Cache/share:** retain the compiled module in a shard cache and send it to eligible worker instances.
4. **Instantiate:** create a fresh `WebAssembly.Instance` for the shard using the main module exports and memory imports.
5. **Install:** save the original table stub once and replace the slot with the shard entrypoint.
6. **Unload dispatch:** restore the original table stub without directly deleting the module cache entry.
7. **Prune cache:** delete stale per-shard cache references based on a generation table in guest memory.
8. **Collect:** optionally create memory pressure and rely on garbage collection; no deterministic compiled-code release is guaranteed.

The loader therefore separates code compilation/cache residency from dispatch-table residency. It also separates compiled module sharing from per-worker instance creation.

## I. Evidence still unavailable from this artifact

Despite the deeper source inspection, this file still does not contain:
- The WASM code bodies for `cronus_jump`, `cronus_unwind_jump`, or the missing-shard stub.
- The main module's actual binary import/export type metadata.
- The concrete shared-memory limits and memory type flags from the binary.
- The actual table element type, limits, and function-index layout.
- The code or data segments that implement CPU state, trap handling, or dispatch.
- The implementations behind optional custom hooks such as `cronusCompileModules` and `cronusHold`.

The next useful repository artifact is the actual main `.wasm` file referenced by the loader's Emscripten instantiation path. The `cold/NNNNN.wasm` files are also valuable, but the main binary should be acquired first because it defines the engine exports and shared ABI used by the shards.
