# Android APK-to-WASM-to-PAK pipeline

## Build command

Initialize the pinned translator source once:

```sh
git submodule update --init engine
```

Then run (replace the root library and memory layout with values appropriate to the APK):

```sh
npm run build:android -- ./game-files/minecraft.apk lib/arm64-v8a/libminecraftpe.so 0x7000000000 0x10000 0x7010000000 0x10
```

Requirements: Node.js 22+, JDK 21+, Maven 3.9+.

The orchestrator validates and stages the manifest/resources/assets/ARM64 libraries, runs Maven verification for the pinned EaglerRock translator source, invokes its shared-memory APK-to-WASM translation, assembles translated function modules plus relocated ELF images and APK assets, and emits browser harness-compatible packages.

Outputs under `build/android/`:
- `extracted/`: validated APK inputs and SHA-256 inventory.
- `translated/`: translator modules, link plan, and function manifest.
- `payload/`: generated `code/`, `lib/`, and `assets/` groups.
- `package/eaglerrock.pak`: concatenated code/lib/assets package.
- `package/eaglerrock-index.json`: guest path to group/offset/compression metadata.
- `package/eaglerrock-package.json`: sizes, group offsets, and cache version.
- Optional `package/eaglerrock-extra.pak`: extra group with 16-byte ASCII version prefix.

The PAK writer uses Brotli compression kind 1 (no shared dictionary), matching the browser loader. It reproduces the loader's path hash for collision checks. Main package group offsets are relative to byte zero; extra group offsets begin at byte 16 after the version stamp.

## Boot status

The generated PAK contains only EaglerRock-translated functions bundled into address-dispatched shared-memory WASM batches, relocated ELF images, and Bedrock assets extracted from the supplied APK, plus the original Android manifest/resource table and `res/` tree under `assets/android-resources/` for the future Android resource adapter. The payload includes the tested lazy shared-memory dispatcher at `code/runtime/wasm-function-dispatcher.mjs`, a dispatch manifest, and `eaglerrock-boot-status.json` with `bootable: false`. The dispatcher can load a batch on demand, select it by guest PC, and execute its `run(statePointer)` export against shared memory. Browser boot glue does not yet invoke the included guest-memory mapper, initialize thread state, drive the dispatcher loop, or connect complete dynamic-linker/syscall/Android/JNI/platform adapters, so the PAK is structurally compatible but not a playable game build.

The translator is a partial AArch64 lifter. Unsupported functions, unresolved imports, and runtime dependencies remain blockers and are recorded in the manifests. A successful Maven build or translator process is not proof that Bedrock starts.

Run the harness against these outputs with `npm run serve:harness`, then open `http://localhost:8000/?proxy=`. The launcher now defaults to EaglerRock artifact mode and fetches the generated index and package metadata from `/artifacts/`. The local server exposes only `build/android/package/` at that path, preserving byte-range requests and refusing paths outside that directory. Use `?artifact=0` only to opt into the old embedded reference metadata. This loads the generated package through the real harness pipeline, but it does not supply the still-missing game boot glue.

Run the harness against these outputs with `npm run serve:harness`, then open `http://localhost:8000/?proxy=`. The launcher defaults to EaglerRock artifact mode, fetches the generated index and package metadata from `/artifacts/`, downloads and caches the PAK, and reports the explicit boot blockers from the build metadata. This exercises the actual package-loading/cache path but does not claim playable startup.

Do not commit `build/android/`, APKs, proprietary assets, translated game modules, or generated PAKs. Keep those local unless redistribution is independently authorized.
