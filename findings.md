# EaglerRock2 browser rendering findings

## Status as of 2026-12-25

Minecraft 26.71 links successfully. The browser runs recorded through 2026-12-25 all stopped during native library constructors, before JNI_OnLoad, GameActivity, guest EGL swap or FIRST_FRAME_PRESENTED. No Mojang splash or menu was verified. Success requires three consecutive guest-drawn frames and visual inspection of their contents.

## Minecraft 26.71 browser runs

| Log | Configuration | Outcome | Sampled peak GB |
|---|---|---|---|
| browser26.log | 20,480 pages, 4 KiB alignment | 128 MiB requests alternated with 160 MiB retries. Even 32 MiB eventually failed. | 1.438 |
| browser26b.log | Preserve 32 MiB alignment for large aligned anonymous hints | 160 MiB retries disappeared. The fifth 128 MiB request exceeded the limit. | 1.405 |
| browser26c.log | Same alignment, 32,767 pages | Eight initial 128 MiB requests fit. A 256 MiB request failed at 1,880,162,304 bytes used. | 1.414 |

All three ended in a 64-byte write to guest address zero in memmove after mmap failures. The exact path from allocation failure to the null pointer remains unconfirmed. The browser used scripts/serve-web.mjs --translated with EAGLERROCK_ANDROID_WORK=build/android/minecraft26.71 and scripts/browser-verify.mjs. This exercised the translated export directly. Offline packaging was not verified.

The WASM ceiling controls addressable bytes. Resident working sets are sampled separately and can miss brief peaks or count shared pages twice. The runtime target is under 2 GB. Build memory is unrestricted by that target. Raising the address ceiling from 2 GiB to 4 GiB allowed more allocations, but the guest still exhausted the linear address range. Resident samples stayed around 1.3 to 1.5 GiB.

The initial munmap investigation found no munmap calls before the constructor failure. Exact memory growth and null-copy caller details are in the follow-up run table below.

## Memory64 follow-up (2026-12-26)

The previous `verify-mainmenu-vsync.log` run used the earlier 32-bit WASM. It confirms `GameActivity launched`, then logs `[Minecraft] android_main starting`; the probe ended with no guest draws and no `FIRST_FRAME_PRESENTED`. These milestones have **not** yet been rechecked with memory64.

The full memory64 export is still running to `build/android/minecraft26.71/memory64-translated`, from `build/android/translate-minecraft26.71-memory64.log`. At 2026-12-26 03:38 UTC it had translated 470,405 of 821,484 functions (57.3%), with a 20m42s ETA. Keep the process running and use this export for the next browser probe.

Reason for the repeat export: the old modules encoded linear-memory addresses as memory32. The guest reached the 4 GiB address ceiling while sampled resident memory remained around 1.3–1.5 GiB. memory64 changes the WASM memory type and address instructions, so all function modules have to be emitted again from the same `minecraft26.71.apk`; old memory32 modules cannot be mixed into the memory64 dispatcher.

While translation continued, the memory64 reservation path was wired through `createGuestMemoryMapper`; runtime allocations now avoid the reserved 4 GiB window, and `munmap` recognizes logical releases inside that window. `node --check` passed for `guest-memory.mjs`, `reservation-window.mjs`, `bionic-libc.mjs`, and `function-module-bundler.mjs`. A smoke check combined three modules from `build/android/memory64-smoke`, compiled the result as WASM, and verified that the mapper reserves the expected window at `0x70ffff00000`. It passed. An initial artifact lookup used the wrong subdirectory and found no manifest; the corrected path was `build/android/memory64-smoke/wasm-functions-manifest.json` and no artifacts were changed by the failed lookup.

The active Java command reads `build/android/minecraft26.71/translated` as `--cache-from` and writes to `build/android/minecraft26.71/memory64-translated`. It does not reference the top-level `build/android/extracted`, `build/android/translated`, `build/android/translated-backup`, or `build/android/wasm-cache`. C: free space was 23.3 GB before this export and 21.9 GB at the 57.3% sample. Do not remove the nested cache source or active output before the run and browser probe finish.

The memory64 export completed successfully: 856,216 of 863,388 functions emitted, 7,172 skipped, all seven APK-local libraries linked. `libMallocRedirect.so` `sub_11e0c` has 70 instructions and `failure: null`.

The first headless memory64 run (`browser-memory64.out.log`) reached 8,557,428,736 guest bytes, then rejected the next 32 MiB and 512 MiB mappings because runtime maximum was 8 GiB. It stopped in constructors with a WASM out-of-bounds trap followed by `memmove(dst=0, src=0x70150ad3f1, len=64)`. No JNI, GameActivity, android_main, EGL swap, or guest frame milestone occurred. Sampled peak resident total was 1,445,601,280 bytes, under 2 GB. This was an address-capacity failure, not a resident-memory failure.

Raised the browser/runtime memory64 maximum to 16 GiB and updated the WASM dispatcher to increase the maximum in each combined memory import. This avoids re-emitting the APK modules. A Node smoke test combined three existing memory64 modules, instantiated them against shared 16 GiB memory, and grew the mapper to 9,160,359,936 bytes; it passed. The first version of that smoke-test script then hit a harness-only `WebAssembly.instantiate` result-shape TypeError while printing; correcting it to read `{ instance }` passed. JavaScript syntax checks passed for the changed runtime, app, and bundler files. The second browser probe against the same translated export is pending.

### Follow-up browser runs

| Log | Change | Outcome | Sampled peak |
|---|---|---|---|
| browser26d.log | Added exact mmap freeing and aligned free-list reuse. | No munmap occurred before failure. Same 256 MiB request and null-destination memmove. | 1.35 GiB |
| browser26e.log | Raised the limit to 3 GiB. | Guest address use reached 3,188,719,616 bytes, then 256 MiB allocations failed. | 1.37 GiB |
| browser26f.log | Raised the limit to 4 GiB. | Guest address use reached 4,262,526,976 bytes. Further 256 MiB allocations failed. | 1.35 GiB |
| browser26g.log | Packed large aligned mmap regions from the high end of the 4 GiB window. | Reached the 512 MiB allocation after many 128 MiB and 256 MiB allocations. Remaining gap was too small. | 1.36 GiB |
| browser26h.log | Added low/high arena values to mmap failure messages. | Low cursor 565,391,360, high cursor 1,041,235,968, 536,870,912-byte request. The available gap was about 58 MiB short. | 1.33 GiB |
| browser26i.log | Added memmove arguments and caller PC to failure diagnostics. | Same mmap exhaustion. Null destination memmove was called from LR 0x70156ad670, inside libc++ basic_string initialization. | 1.34 GiB |

The high-end packing experiment was then removed. The current runtime work switches translated shared modules to memory64 with an 8 GiB maximum. The installed headless Chromium page reports cross-origin isolation, accepts shared memory64 up to 8 GiB, and compiled and instantiated a translated module. The first emitter smoke compile passed 19/282 functions and exposed i32 state/vector address arithmetic. That was corrected. A second smoke export produced 282 memory64 modules and all 282 compiled. Chromium compiled and instantiated a memory-accessing translated module. A mapper smoke test grew shared memory to 4,295,032,832 bytes and read back a byte at offset 4,294,975,488. Maven package succeeded with tests skipped. These checks do not yet validate the complete export or game startup. Full translation is in progress in build/android/minecraft26.71/memory64-translated. Latest recorded progress is 12.6 percent with about 37 minutes ETA.

## Translation and earlier attempts

- The earlier USRA lowering generated three operands where five were required. Removing that path restored 70 instructions for libMallocRedirect sub_11e0c. An earlier full export failed during call-site writing. Increasing Java heap to 8 GiB allowed a full run.
- The initial single-library CLI attempt exited 2. The corrected export emitted 282/282 and produced a standalone PAK marked non-bootable. The older seven-library export emitted 855,988/863,250 and skipped 7,262.
- Earlier browser probes reached android_main and worker creation without confirmed guest draws. Changes included secondary stacks of 2 MiB, a 6 MiB source cache and vsync signaling on fd 7. These older results do not establish startup progress on 26.71.
- New input game-files/minecraft26.71.apk, 466,038,197 bytes. SHA256 5BC8BBFAAAD11BBEBEFEB3B96012B2AB10C469161DC379803CEA48F37C9B8587.
- An initial build was interrupted during cleanup. Isolated output preserved the older export. Serial translation was stopped after partial progress. Maven packaging succeeded with tests skipped. The first parallel Java invocation failed because PowerShell split the dotted JVM property. Passing an argument array fixed it.
- The successful resumed run used 8 workers, a 16 GiB heap ceiling and Parallel GC. The first 20,688 WASM hits inflated early throughput. Uncached sections often ran near 300 functions/s. The ordered consumer writes manifests and call sites. Cache hits currently record zero instructions and omit call graph bodies, so those metadata fields are incomplete. Parallel range checks also reserve ranges before translation succeeds. Serial equivalence has not been verified.

### Seven linked libraries

- Finished libminecraftpe.so: 814489/821484 emitted; 6995 skipped.
- Finished libMallocRedirect.so: 282/282 emitted; 0 skipped.
- Finished libPlayFabMultiplayer.so: 6187/6197 emitted; 10 skipped.
- Finished libfmod.so: 5282/5405 emitted; 123 skipped.
- Finished libHttpClient.Android.so: 936/936 emitted; 0 skipped.
- Finished libmaesdk.so: 26648/26687 emitted; 39 skipped.
- Finished libc++_shared.so: 2392/2397 emitted; 5 skipped.
- WASM functions: 856216/863388 translated; 7172 skipped.

## Run evidence by last modification time

Each surviving top-level log or memory trace in build/android has a row. Server, monitor and stderr files may accompany the same run. Entries are extracted from recorded results or last available output. Empty, truncated and overwritten logs cannot establish a final outcome. Times are UTC.

| UTC | Evidence | Recorded outcome or last observation |
|---|---|---|
| 2026-12-25T16:21:50 | [build-cached.log](build/android/build-cached.log) | npm notice run node scripts/build-android.mjs ./game-files/minecraft.apk lib/arm64-v8a/libminecraftpe.so 0x7000000000 0x10000 0x7020000000 0x10 --cache-from ./build/android/translated-backup |
| 2026-12-25T16:33:25 | [build-cached-rerun.log](build/android/build-cached-rerun.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T16:41:48 | [build-mallocredirect.log](build/android/build-mallocredirect.log) | PAK generation succeeded. The package is structurally compatible with the harness loader, but is not yet bootable until the listed runtime glue is implemented. |
| 2026-12-25T16:52:43 | [debug-mallocredirect.log](build/android/debug-mallocredirect.log) | Node.js v24.19.0 |
| 2026-12-25T20:22:57 | [build-full-fixed.log](build/android/build-full-fixed.log) | WASM functions: 855988/863250 translated; 7262 skipped. |
| 2026-12-25T20:33:27 | [ctor.log](build/android/ctor.log) | at async Object.initialize (file:///C:/Users/sriha.ranimwk/Desktop/eaglerrock2/src/runtime/guest-execution-runtime.mjs:853:11) |
| 2026-12-25T20:34:37 | [live-browser.log](build/android/live-browser.log) | Fatal: RangeError: length exceeds the Bionic memory-operation limit |
| 2026-12-25T20:36:37 | [trace-ctor.log](build/android/trace-ctor.log) | step 70147e5df8 ? 70147fa820 70218220c8 280 0 0 0 0 0 0 0 0 0 0 fffffffffffffff0 |
| 2026-12-25T20:38:03 | [live-browser2.log](build/android/live-browser2.log) | Fatal: RangeError: memset length exceeds the Bionic memory-operation limit length=0x7021821ff0 dst=0x7021845270 lr=0x70074b30fc |
| 2026-12-25T20:40:30 | [emitter-build.log](build/android/emitter-build.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T20:43:46 | [repair-svc.log](build/android/repair-svc.log) | build\android\translated\006-libc___shared.so updated=0 failed=0 |
| 2026-12-25T20:44:50 | [live-browser3.log](build/android/live-browser3.log) | [THREAD-DUMP] tid=2 status=terminated blockReason=- blockOn=- started=false initialized=true pc=0x70201da2c0 sp=0x7022140ac0 x0=0x0 lr=0x70080993b4 callStackDepth=23 |
| 2026-12-25T20:44:59 | [repair-hot.log](build/android/repair-hot.log) | build\android\translated\006-libc___shared.so updated=0 failed=0 |
| 2026-12-25T20:47:26 | [live-browser4.log](build/android/live-browser4.log) | [guest] [imports] fallback stub invoked: strerror @0x70203d1d30 |
| 2026-12-25T20:53:38 | [repair-zr.log](build/android/repair-zr.log) | build\android\translated\006-libc___shared.so updated=53 failed=0 |
| 2026-12-25T20:53:53 | [watch.log](build/android/watch.log) | [watch] tid=2 pc=700809a9a0 lr=70080a5884 sp=7022140af0 x0=7022141510 x1=12c8ffd5 x2=7022140d08 x19=f4b0e47 x20=7022141510 |
| 2026-12-25T20:57:55 | [watch2.log](build/android/watch2.log) | page.waitForFunction: Timeout 220000ms exceeded. |
| 2026-12-25T20:59:53 | [zr-test.log](build/android/zr-test.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T21:00:44 | [watch3.log](build/android/watch3.log) | page.waitForFunction: Timeout 220000ms exceeded. |
| 2026-12-25T21:03:00 | [watch4.log](build/android/watch4.log) | [watch] tid=2 pc=7013629364 lr=701363092c sp=70221431a0 x0=0 x1=2 x2=fffffffe x19=70221b3fb0 x20=70221afc00 |
| 2026-12-25T21:03:19 | [slice-build.log](build/android/slice-build.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T21:03:41 | [live-server.log](build/android/live-server.log) | EaglerRock 2 web launcher: http://localhost:8186 |
| 2026-12-25T21:04:20 | [repair-spin.log](build/android/repair-spin.log) | build\android\translated\006-libc___shared.so updated=8 failed=0 |
| 2026-12-25T21:05:20 | [startup-tests.log](build/android/startup-tests.log) | ℹ duration_ms 3324.9778 |
| 2026-12-25T21:05:57 | [slice-test.log](build/android/slice-test.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T21:06:42 | [full-node-tests.log](build/android/full-node-tests.log) | } |
| 2026-12-25T21:07:52 | [full-node-tests-2.log](build/android/full-node-tests-2.log) | ℹ duration_ms 10412.4118 |
| 2026-12-25T21:12:59 | [narrow-build.log](build/android/narrow-build.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T21:13:29 | [repair-narrow.log](build/android/repair-narrow.log) | build\android\translated\000-libminecraftpe.so updated=2 failed=0 |
| 2026-12-25T21:14:18 | [install-narrow.log](build/android/install-narrow.log) | wasm-functions-manifest.json 0x70136401b0 171 |
| 2026-12-25T21:15:05 | [watch5.log](build/android/watch5.log) | [guest] [GameActivity] Failed reading work fd: Resource temporarily unavailable |
| 2026-12-25T21:15:20 | [live-server-2.log](build/android/live-server-2.log) | EaglerRock 2 web launcher: http://localhost:8186 |
| 2026-12-25T21:18:42 | [verified-node.log](build/android/verified-node.log) | ℹ duration_ms 13153.035 |
| 2026-12-25T21:19:12 | [engine-all.log](build/android/engine-all.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T21:20:30 | [repair-shifts.log](build/android/repair-shifts.log) | build\android\translated\006-libc___shared.so updated=5 failed=0 |
| 2026-12-25T21:23:14 | [verify-native.log](build/android/verify-native.log) | [PAGE][log] [guest] [COND-WAIT] tid=5 cond=0x70221b4010 mutex=0x70221b4040 pc=0x70204f76d0 lr=0x701569e5a4 |
| 2026-12-25T21:23:53 | [widen-build.log](build/android/widen-build.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T21:24:05 | [repair-widen.log](build/android/repair-widen.log) | build\android\translated\000-libminecraftpe.so updated=3 failed=60 |
| 2026-12-25T21:24:43 | [install-widen.log](build/android/install-widen.log) | wasm-functions-manifest.json 0x70136576e0 113 |
| 2026-12-25T21:25:02 | [live-server-3.log](build/android/live-server-3.log) | EaglerRock 2 web launcher: http://localhost:8186 |
| 2026-12-25T21:26:50 | [repair-alias.log](build/android/repair-alias.log) | build\android\translated\000-libminecraftpe.so updated=5 failed=0 |
| 2026-12-25T21:28:03 | [engine-widen-tests.log](build/android/engine-widen-tests.log) | [INFO] BUILD SUCCESS |
| 2026-12-25T21:34:49 | [repair-words.log](build/android/repair-words.log) | build\android\translated\000-libminecraftpe.so updated=87 failed=998 |
| 2026-12-25T21:35:34 | [install-words.log](build/android/install-words.log) | wasm-functions-manifest.json 0x70136de7dc 234 |
| 2026-12-25T21:38:35 | [live-server-4.log](build/android/live-server-4.log) | EaglerRock 2 web launcher: http://localhost:8187 |
| 2026-12-25T21:39:41 | [node-words.log](build/android/node-words.log) | ℹ duration_ms 15055.1272 |
| 2026-12-25T21:42:33 | [node-draws.log](build/android/node-draws.log) | ℹ duration_ms 14370.566 |
| 2026-12-25T21:44:09 | [verify-widen.log](build/android/verify-widen.log) | [PAGE][log] [guest] [COND-WAIT] tid=5 cond=0x70221b4010 mutex=0x70221b4040 pc=0x70204f76d0 lr=0x701569e5a4 |
| 2026-12-25T21:46:25 | [node-reserve.log](build/android/node-reserve.log) | ℹ duration_ms 10528.1797 |
| 2026-12-25T21:47:20 | [probe-reserve.log](build/android/probe-reserve.log) | Node.js v24.19.0 |
| 2026-12-25T21:50:28 | [live-server-5.log](build/android/live-server-5.log) | EaglerRock 2 web launcher: http://localhost:8188 |
| 2026-12-25T21:51:55 | [verify-words.log](build/android/verify-words.log) | [PAGE][log] [web] sample age=2ms draws=0 threads=21 1:idle pc=fffffffffffffff0 lr=fffffffffffffff0 x0=1 stack= / 2:cond-wait pc=70073a9654 lr=70073e80d4 x0=0 stack=700c33c690/7011a148ac/7011a09dd4/70073e80d4 / 3:running pc=70204a9cc0 lr=70136ddc88 x0=7021011f38 stack=7011ac4f38/7 |
| 2026-12-25T21:52:04 | [verify-reserve.log](build/android/verify-reserve.log) | [PAGE][log] [guest] [emutls] #12 control=0x701410e6f8 size=2536 align=8 value=0x0 -> 0x702660a700 lr=0x7013635408 |
| 2026-12-25T21:52:28 | [node-window.log](build/android/node-window.log) | at async Test.processPendingSubtests (node:internal/test_runner/test:960:7) |
| 2026-12-25T21:56:13 | [measure-low.log](build/android/measure-low.log) | Parameter 'NoTypeInformation' is obsolete. This parameter is obsolete and has no effect. The default behavior is to not include type information. Use -IncludeTypeInformation to include type information. |
| 2026-12-25T21:56:13 | [runtime-memory.csv](build/android/runtime-memory.csv) | 4 samples. TotalBytes max 1621786624, PeakSampleBytes max 1621786624 |
| 2026-12-25T21:56:13 | [live-low.log](build/android/live-low.log) | 18: 0000022653064655 |
| 2026-12-25T21:56:15 | [verify-low.log](build/android/verify-low.log) | No verified startup milestones. [PAGE][error] Fatal: TypeError: Failed to fetch |
| 2026-12-25T21:57:05 | [live-bytes.log](build/android/live-bytes.log) | EaglerRock 2 web launcher: http://localhost:8189 |
| 2026-12-25T21:57:16 | [node-low.log](build/android/node-low.log) | ℹ duration_ms 14182.3025 |
| 2026-12-25T21:57:30 | [measure-bytes.log](build/android/measure-bytes.log) | Empty file, outcome unknown |
| 2026-12-25T21:57:45 | [verify-window.log](build/android/verify-window.log) | [PAGE][log] [web] sample age=114ms draws=0 threads=10 2:running pc=701310b4a0 lr=701303fe98 x0=7022140bd8 stack=7011e7e7f4/701219575c/701218dec8/701303fe54 |
| 2026-12-25T22:07:21 | [verify-bytes.log](build/android/verify-bytes.log) | [PAGE][log] [web] sample age=212ms draws=0 threads=10 2:running pc=700fd9514c lr=700fed7694 x0=7022142360 stack=700f4f777c/700fed7118/700fe61d60/700b3c0be4 / 4:ready pc=701569e638 lr=70136327d0 x0=0 stack=701363289c |
| 2026-12-25T22:07:26 | [memory-bytes.csv](build/android/memory-bytes.csv) | 175 samples. TotalBytes max 1921568768, PeakSampleBytes max 1921568768 |
| 2026-12-25T22:55:09 | [live-next.log](build/android/live-next.log) | EaglerRock 2 web launcher: http://localhost:8080 |
| 2026-12-25T22:57:16 | [live-cap192.log](build/android/live-cap192.log) | EaglerRock 2 web launcher: http://localhost:8191 |
| 2026-12-25T22:57:51 | [measure-cap192.log](build/android/measure-cap192.log) | Empty file, outcome unknown |
| 2026-12-25T22:58:53 | [measure-retry.log](build/android/measure-retry.log) | Empty file, outcome unknown |
| 2026-12-25T23:03:09 | [verify-cap192.log](build/android/verify-cap192.log) | [PAGE][log] [web] sample age=78ms draws=0 threads=10 2:running pc=7020eb0370 lr=7015660cac x0=b2 stack=700f4f777c/700fec3b2c/700fe61be8/700fea1818 / 3:ready pc=701569e638 lr=70136327d0 x0=6e stack=70136327d0 / 4:ready pc=701569f578 lr=70136327bc x0=0 stack=70136327bc |
| 2026-12-25T23:03:16 | [memory-cap192.csv](build/android/memory-cap192.csv) | 92 samples. TotalBytes max 2104692736, PeakSampleBytes max 2104692736 |
| 2026-12-25T23:03:18 | [verify-next.log](build/android/verify-next.log) | [PAGE][log] [web] sample age=71ms draws=0 threads=10 2:running pc=7009f439e8 lr=701241b9ac x0=7022141610 stack=7011d98790/70124cccf0/70124c34a8/701241b32c |
| 2026-12-25T23:03:18 | [memory-retry.csv](build/android/memory-retry.csv) | 75 samples. TotalBytes max 1829904384, PeakSampleBytes max 1829904384 |
| 2026-12-25T23:03:31 | [live-final.log](build/android/live-final.log) | EaglerRock 2 web launcher: http://localhost:8192 |
| 2026-12-25T23:03:54 | [node-final.log](build/android/node-final.log) | ℹ duration_ms 6986.453 |
| 2026-12-25T23:03:56 | [measure-final.log](build/android/measure-final.log) | Empty file, outcome unknown |
| 2026-12-25T23:10:50 | [live-cap-final.log](build/android/live-cap-final.log) | EaglerRock 2 web launcher: http://localhost:8193 |
| 2026-12-25T23:11:06 | [measure-capped.log](build/android/measure-capped.log) | Empty file, outcome unknown |
| 2026-12-25T23:14:19 | [memory-capped.csv](build/android/memory-capped.csv) | 52 samples. TotalBytes max 1733263360, PeakSampleBytes max 1733263360 |
| 2026-12-25T23:14:22 | [verify-final-capped.log](build/android/verify-final-capped.log) | [browser-verify] Done |
| 2026-12-25T23:17:04 | [verify-final.log](build/android/verify-final.log) | [PAGE][log] [web] sample age=80ms draws=0 threads=17 1:idle pc=fffffffffffffff0 lr=fffffffffffffff0 x0=1 stack= / 2:running pc=7008fe0104 lr=7008fd9f28 x0=70221fab40 stack=7008fd8218/7008fd92ac/7008fded30/700a843484 / 3:ready pc=70200aadf0 lr=701569f5a4 x0=70221b2870 stack=701362 |
| 2026-12-25T23:17:06 | [memory-final.csv](build/android/memory-final.csv) | 228 samples. TotalBytes max 2147348480, PeakSampleBytes max 2147348480 |
| 2026-12-25T23:35:06 | [live-mainmenu.err.log](build/android/live-mainmenu.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:35:15 | [live-mainmenu.log](build/android/live-mainmenu.log) | EaglerRock 2 web launcher: http://localhost:8194 |
| 2026-12-25T23:35:29 | [verify-mainmenu.err.log](build/android/verify-mainmenu.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:35:29 | [measure-mainmenu.log](build/android/measure-mainmenu.log) | Empty file, outcome unknown |
| 2026-12-25T23:35:29 | [measure-mainmenu.err.log](build/android/measure-mainmenu.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:43:05 | [verify-mainmenu.log](build/android/verify-mainmenu.log) | [PAGE][log] [guest] [COND-WAIT] tid=4 cond=0x70221b38d0 mutex=0x70221b3900 pc=0x70204f76d0 lr=0x701569e5a4 |
| 2026-12-25T23:43:10 | [memory-mainmenu.csv](build/android/memory-mainmenu.csv) | 136 samples. TotalBytes max 2636677120, PeakSampleBytes max 2636677120 |
| 2026-12-25T23:43:26 | [live-mainmenu-8mb.err.log](build/android/live-mainmenu-8mb.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:43:28 | [measure-mainmenu-8mb.log](build/android/measure-mainmenu-8mb.log) | Empty file, outcome unknown |
| 2026-12-25T23:43:28 | [measure-mainmenu-8mb.err.log](build/android/measure-mainmenu-8mb.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:43:42 | [live-mainmenu-8mb.log](build/android/live-mainmenu-8mb.log) | EaglerRock 2 web launcher: http://localhost:8195 |
| 2026-12-25T23:44:03 | [memory-mainmenu-8mb.csv](build/android/memory-mainmenu-8mb.csv) | 10 samples. TotalBytes max 850620416, PeakSampleBytes max 850620416 |
| 2026-12-25T23:44:04 | [verify-mainmenu-8mb.log](build/android/verify-mainmenu-8mb.log) | [browser-verify] Done |
| 2026-12-25T23:44:04 | [verify-mainmenu-8mb.err.log](build/android/verify-mainmenu-8mb.err.log) | Node.js v24.19.0 |
| 2026-12-25T23:44:55 | [verify-mainmenu-8mb-retry.err.log](build/android/verify-mainmenu-8mb-retry.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:44:55 | [measure-mainmenu-8mb-retry.log](build/android/measure-mainmenu-8mb-retry.log) | Empty file, outcome unknown |
| 2026-12-25T23:44:55 | [measure-mainmenu-8mb-retry.err.log](build/android/measure-mainmenu-8mb-retry.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:50:48 | [memory-mainmenu-8mb-retry.csv](build/android/memory-mainmenu-8mb-retry.csv) | 104 samples. TotalBytes max 2462916608, PeakSampleBytes max 2462916608 |
| 2026-12-25T23:50:48 | [verify-mainmenu-8mb-retry.log](build/android/verify-mainmenu-8mb-retry.log) | [PAGE][log] [guest] [COND-WAIT] tid=4 cond=0x70221b38d0 mutex=0x70221b3900 pc=0x70204f76d0 lr=0x701569e5a4 |
| 2026-12-25T23:51:06 | [live-mainmenu-4mb.err.log](build/android/live-mainmenu-4mb.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:51:19 | [live-mainmenu-4mb.log](build/android/live-mainmenu-4mb.log) | EaglerRock 2 web launcher: http://localhost:8196 |
| 2026-12-25T23:51:20 | [verify-mainmenu-4mb.err.log](build/android/verify-mainmenu-4mb.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:51:20 | [measure-mainmenu-4mb.log](build/android/measure-mainmenu-4mb.log) | Empty file, outcome unknown |
| 2026-12-25T23:51:20 | [measure-mainmenu-4mb.err.log](build/android/measure-mainmenu-4mb.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:55:03 | [verify-mainmenu-4mb.log](build/android/verify-mainmenu-4mb.log) | [PAGE][log] [web] sample age=61ms draws=0 threads=1 1:running pc=7012abd458 lr=7012aa0acc x0=70218bdd48 stack=7010b7fd7c/7012aa0acc |
| 2026-12-25T23:55:07 | [memory-mainmenu-4mb.csv](build/android/memory-mainmenu-4mb.csv) | 67 samples. RuntimeGroupBytes max 2024734720, TotalBytes max 2375487488, PeakSampleBytes max 2375487488 |
| 2026-12-25T23:55:23 | [live-mainmenu-gc.err.log](build/android/live-mainmenu-gc.err.log) | Empty file, outcome unknown |
| 2026-12-25T23:55:33 | [live-mainmenu-gc.log](build/android/live-mainmenu-gc.log) | EaglerRock 2 web launcher: http://localhost:8197 |
| 2026-12-25T23:55:34 | [measure-mainmenu-gc.log](build/android/measure-mainmenu-gc.log) | Empty file, outcome unknown |
| 2026-12-25T23:55:34 | [measure-mainmenu-gc.err.log](build/android/measure-mainmenu-gc.err.log) | Empty file, outcome unknown |
| 2026-12-26T00:10:37 | [verify-mainmenu-gc.err.log](build/android/verify-mainmenu-gc.err.log) | [browser-verify] page.waitForFunction: Timeout 900000ms exceeded. |
| 2026-12-26T00:10:38 | [verify-mainmenu-gc.log](build/android/verify-mainmenu-gc.log) | Library constructors done: true, JNI_OnLoad done: true, GameActivity initialized: true, Worker thread activity: true / Three consecutive drawn frames: false |
| 2026-12-26T00:10:38 | [memory-mainmenu-gc.csv](build/android/memory-mainmenu-gc.csv) | 260 samples. RuntimeGroupBytes max 1996316672, TotalBytes max 6686806016, PeakSampleBytes max 6686806016 |
| 2026-12-26T00:11:16 | [live-mainmenu-final.err.log](build/android/live-mainmenu-final.err.log) | Empty file, outcome unknown |
| 2026-12-26T00:11:21 | [live-mainmenu-final.log](build/android/live-mainmenu-final.log) | EaglerRock 2 web launcher: http://localhost:8198 |
| 2026-12-26T00:11:22 | [verify-mainmenu-final.err.log](build/android/verify-mainmenu-final.err.log) | Empty file, outcome unknown |
| 2026-12-26T00:11:22 | [measure-mainmenu-final.log](build/android/measure-mainmenu-final.log) | Empty file, outcome unknown |
| 2026-12-26T00:18:02 | [memory-mainmenu-final.csv](build/android/memory-mainmenu-final.csv) | 117 samples. RuntimeGroupBytes max 1915232256, TotalBytes max 1915232256, PeakSampleBytes max 1915232256 |
| 2026-12-26T00:18:03 | [verify-mainmenu-final.log](build/android/verify-mainmenu-final.log) | [PAGE][log] [web] sample age=35ms draws=0 threads=10 1:idle pc=fffffffffffffff0 lr=fffffffffffffff0 x0=0 stack= / 2:running pc=701345df00 lr=7011c1f9e8 x0=70221da760 stack=7008fa3318/700a2977cc/7011c1f9c8/700982ae08 / 3:ready pc=701569e638 lr=70136327d0 x0=6e stack=70136327d0 / 4 |
| 2026-12-26T00:18:06 | [measure-mainmenu-final.err.log](build/android/measure-mainmenu-final.err.log) | + FullyQualifiedErrorId : NoProcessFoundForGivenId,Microsoft.PowerShell.Commands.GetProcessCommand |
| 2026-12-26T00:18:21 | [live-mainmenu-scheduler.err.log](build/android/live-mainmenu-scheduler.err.log) | Empty file, outcome unknown |
| 2026-12-26T00:18:26 | [live-mainmenu-scheduler.log](build/android/live-mainmenu-scheduler.log) | EaglerRock 2 web launcher: http://localhost:8199 |
| 2026-12-26T00:18:26 | [measure-mainmenu-scheduler.log](build/android/measure-mainmenu-scheduler.log) | Empty file, outcome unknown |
| 2026-12-26T00:33:28 | [verify-mainmenu-scheduler.err.log](build/android/verify-mainmenu-scheduler.err.log) | [browser-verify] page.waitForFunction: Timeout 900000ms exceeded. |
| 2026-12-26T00:33:30 | [measure-mainmenu-scheduler.err.log](build/android/measure-mainmenu-scheduler.err.log) | ocessCommand |
| 2026-12-26T00:33:30 | [memory-mainmenu-scheduler.csv](build/android/memory-mainmenu-scheduler.csv) | 259 samples. RuntimeGroupBytes max 1974284288, TotalBytes max 1974284288, PeakSampleBytes max 1974284288 |
| 2026-12-26T00:33:31 | [verify-mainmenu-scheduler.log](build/android/verify-mainmenu-scheduler.log) | Library constructors done: true, JNI_OnLoad done: true, GameActivity initialized: true, GameActivity launched: true, Worker thread activity: true / Three consecutive drawn frames: false |
| 2026-12-26T00:35:18 | [live-mainmenu-vsync.err.log](build/android/live-mainmenu-vsync.err.log) | Empty file, outcome unknown |
| 2026-12-26T00:35:25 | [live-mainmenu-vsync.log](build/android/live-mainmenu-vsync.log) | EaglerRock 2 web launcher: http://localhost:8200 |
| 2026-12-26T00:59:56 | [verify-mainmenu-vsync-server.err.log](build/android/verify-mainmenu-vsync-server.err.log) | Empty file, outcome unknown |
| 2026-12-26T01:00:03 | [verify-mainmenu-vsync-server.log](build/android/verify-mainmenu-vsync-server.log) | EaglerRock 2 web launcher: http://localhost:8080 |
| 2026-12-26T01:00:04 | [verify-mainmenu-vsync.err.log](build/android/verify-mainmenu-vsync.err.log) | Empty file, outcome unknown |
| 2026-12-26T01:00:04 | [measure-mainmenu-vsync.log](build/android/measure-mainmenu-vsync.log) | Empty file, outcome unknown |
| 2026-12-26T01:17:47 | [verify-mainmenu-vsync.log](build/android/verify-mainmenu-vsync.log) | [PAGE][log] [web] Runtime heartbeat: {"runtime":{"invocations":1942,"nestedInvocationDepth":0,"initialized":true,"finalized":false,"closed":false,"registeredImports":910,"declaredImportStubs":680,"dispatcher":{"cachedBatches":49,"cachedSourceBytes":6285226,"maxSourceBytes":629145 |
| 2026-12-26T01:18:15 | [measure-mainmenu-vsync.err.log](build/android/measure-mainmenu-vsync.err.log) | ocessCommand |
| 2026-12-26T01:18:15 | [memory-mainmenu-vsync.csv](build/android/memory-mainmenu-vsync.csv) | 297 samples. RuntimeGroupBytes max 1935613952, TotalBytes max 1935613952, PeakSampleBytes max 1935613952 |
| 2026-12-26T01:18:49 | [build-minecraft26.71.err.log](build/android/build-minecraft26.71.err.log) | Empty file, outcome unknown |
| 2026-12-26T01:19:54 | [build-minecraft26.71.log](build/android/build-minecraft26.71.log) | Validated and staged 13219 APK files (936795795 bytes). |
| 2026-12-26T01:22:08 | [build-minecraft26.71-gc.err.log](build/android/build-minecraft26.71-gc.err.log) | Empty file, outcome unknown |
| 2026-12-26T01:23:11 | [build-minecraft26.71-gc.log](build/android/build-minecraft26.71-gc.log) | Validated and staged 13219 APK files (936795795 bytes). |
| 2026-12-26T01:27:20 | [build-minecraft26.71-isolated.err.log](build/android/build-minecraft26.71-isolated.err.log) | (Use `node --trace-deprecation ...` to show where the warning was created) |
| 2026-12-26T01:33:33 | [build-minecraft26.71-isolated.log](build/android/build-minecraft26.71-isolated.log) | [INFO] BUILD SUCCESS |
| 2026-12-26T01:40:32 | [maven-fast.log](build/android/maven-fast.log) | [INFO] BUILD SUCCESS |
| 2026-12-26T01:42:34 | [translate-minecraft26.71-parallel.err.log](build/android/translate-minecraft26.71-parallel.err.log) | Caused by: java.lang.ClassNotFoundException: /translate/threads=8 |
| 2026-12-26T02:32:13 | [translate-minecraft26.71-parallel.log](build/android/translate-minecraft26.71-parallel.log) | WASM functions: 856216/863388 translated; 7172 skipped. |
| 2026-12-26T02:38:35 | [serve26.log](build/android/serve26.log) | EaglerRock 2 web launcher: http://localhost:8080 |
| 2026-12-26T02:38:53 | [browser26.err](build/android/browser26.err) | Empty file, outcome unknown |
| 2026-12-26T02:39:03 | [monitor26.log](build/android/monitor26.log) | / Cannot bind argument to parameter 'Id' because it is an empty array. |
| 2026-12-26T02:39:03 | [memory26.csv](build/android/memory26.csv) | 4 samples. RuntimeGroupBytes max 1437507584, TotalBytes max 1437507584, PeakSampleBytes max 1437507584 |
| 2026-12-26T02:39:04 | [browser26.log](build/android/browser26.log) | No verified startup milestones. [PAGE][error] Fatal: RangeError: Guest address range is not mapped: 0x0 + 64 |
| 2026-12-26T02:39:46 | [browser26b.err](build/android/browser26b.err) | Empty file, outcome unknown |
| 2026-12-26T02:39:53 | [monitor26b.log](build/android/monitor26b.log) | / Cannot bind argument to parameter 'Id' because it is an empty array. |
| 2026-12-26T02:39:53 | [memory26b.csv](build/android/memory26b.csv) | 3 samples. RuntimeGroupBytes max 1405468672, TotalBytes max 1405468672, PeakSampleBytes max 1405468672 |
| 2026-12-26T02:39:55 | [browser26b.log](build/android/browser26b.log) | No verified startup milestones. [PAGE][error] Fatal: RangeError: Guest address range is not mapped: 0x0 + 64 |
| 2026-12-26T02:40:20 | [browser26c.err](build/android/browser26c.err) | Empty file, outcome unknown |
| 2026-12-26T02:40:26 | [monitor26c.log](build/android/monitor26c.log) | / Cannot bind argument to parameter 'Id' because it is an empty array. |
| 2026-12-26T02:40:26 | [memory26c.csv](build/android/memory26c.csv) | 3 samples. RuntimeGroupBytes max 1413935104, TotalBytes max 1413935104, PeakSampleBytes max 1413935104 |
| 2026-12-26T02:40:28 | [browser26c.log](build/android/browser26c.log) | No verified startup milestones. [PAGE][error] Fatal: RangeError: Guest address range is not mapped: 0x0 + 64 |


### Memory64 arena probe (2026-12-25, run 26d)

- Log: `build/android/browser-memory64-arena.out.log`; memory samples: `build/android/memory64-arena-memory.csv`.
- Result: failed during library constructors. It reserved and committed a 128 MiB arena mapping at `0x7040000000`, then later 64 KiB and 32 MiB anonymous maps failed with `Guest mapping exceeds the configured linear-memory limit`; the resulting bad/null pointer led to an out-of-bounds trap and `memmove(dst=0)`. No JNI_OnLoad, GameActivity, android_main, EGL swap, or guest frame.
- Peak tracked runtime resident memory: 1,405,431,808 bytes (~1.41 GB), below 2 GB. This is resident set size, separate from the 16 GiB WASM virtual-memory ceiling.
- The arena allocation itself succeeded, so the failure is in subsequent linear-memory allocation/accounting. The generic error did not include the rejected end offset. Added exact `end`, `maximum`, and `current` values to that diagnostic for the next run.
- The monitor emitted PowerShell binding errors when `OtherIds` was empty. Updated the monitor to treat an empty list as no extra processes.
- User deletion of large build folders overlapped this run. The runtime used `build/android/minecraft26.71/memory64-translated`; it did not depend on the old top-level translated/cache folders.

### Memory64 arena cursor correction (2026-12-25, run 26e)

- Log: `build/android/browser-memory64-arena-fix.out.log`; memory: `build/android/memory64-arena-fix-memory.csv`.
- Result: the cursor bug was fixed. Constructors reached about 88,091 guest dispatches and successfully created 30 large MAP_NORESERVE mappings (log lines appear twice because the verifier prints the live log and final collected log). One 1 GiB mapping was unmapped. It then exhausted the 16 GiB WASM memory ceiling while asking for additional 1 GiB mappings; later 32 MiB maps failed and constructor startup ended with `memmove(dst=0)`.
- Boot milestones: constructors false at completion, JNI_OnLoad false, GameActivity false, android_main false, EGL swap false, FIRST_FRAME_PRESENTED false, three consecutive frames false.
- Peak tracked resident memory: 2,193,137,664 bytes (~2.04 GiB), above the 2 GB target. At that sample Chromium processes used 1,975,320,576 bytes, the serving Node process 114,704,384 bytes, and the verifier Node process 103,112,704 bytes.
- The fix keeps reservation-window pages out of the general allocator cursor and reserves a 14 GiB arena (1 GiB through 15 GiB), leaving a 1 GiB tail for ordinary runtime allocations. The probe shows MAP_NORESERVE requests are cumulative and live, so the remaining blocker is virtual mappings beyond V8's 16 GiB shared memory64 cap, with resident use also slightly above target.
- Checked Node/V8 directly: `WebAssembly.Memory({maximum: 524288n, address:"i64"})` fails with an upper bound of 262144 pages; `--wasm-max-mem-pages=1048576` does not raise that runtime bound.

### Sparse memory64 rewrite probe (2026-12-26, run 26f)

- Logs: `build/android/browser-memory64-sparse.out.log`; memory samples: `build/android/memory64-sparse-memory.csv`.
- Result: runtime construction completed and library constructor execution began. The very first constructor in dependency order was the first `libc++_shared.so` init-array entry at `0x70157005c4`; WASM validation failed while preparing its call, in `sub_124590` (`__emutls_get_address`), before that constructor executed. No `libminecraftpe.so` constructor was reached. JNI_OnLoad, GameActivity, android_main, EGL swap, FIRST_FRAME_PRESENTED, and three consecutive frames remain false.
- Peak tracked runtime resident memory was 1,412,399,104 bytes (~1.41 GB), below the 2 GB target for this short run.
- `DT_INIT_ARRAY` count from all seven relocated ELF files: 1,940 entries (1,883 in `libminecraftpe.so`, 57 in the other six). `libc++_shared.so` has three entries; failure is at the first.
- Focused WASM page-table tests pass; the remaining issue is validator stack balance in the real `sub_124590` atomic/branch body. A reproducer module for the failing 16-function batch is saved at `build/android/debug-libcxx-emutls.wasm`; its unmodified combined form compiles.

### Sparse memory64 rewrite fix and first full constructor attempt (2026-12-26, run 26g)

- Logs: `build/android/browser-memory64-sparse-fix.out.log`; memory samples: `build/android/memory64-sparse-fix-memory.csv`.
- Root cause of run 26f's compile failure: the sparse address rewrite omitted the original `local.set 3`, leaving the guest address on the WASM operand stack. Restoring that stack effect makes the real 16-function `libc++_shared.so` batch compile with both WABT and the focused Node test suite. Focused tests: 13/13 passed.
- Headless probe advanced through 35 completed static initializers, including all 3 `libc++_shared.so`, all 4 `libMallocRedirect.so`, all 13 `libPlayFabMultiplayer.so`, all 9 `libfmod.so`, and all 4 `libHttpClient.Android.so` entries. It stopped during `libmaesdk.so`'s third entry at `0x701522c6c0` after the 500,000-dispatch per-initializer budget, at guest PC `0x70147f8bdc` (`sub_cbdc` in `libMallocRedirect.so`, call depth 1,894). The remaining init arrays were not reached.
- Peak tracked resident memory was 1,481,129,984 bytes (~1.48 GB), below 2 GB. The guest requested multiple 1–4 GiB `MAP_NORESERVE` mappings; the sparse window accepted these without committing their full sizes.
- JNI_OnLoad, GameActivity, android_main, EGL swap, FIRST_FRAME_PRESENTED, and three consecutive guest-drawn frames remain false. Several asset requests returned 404 during startup and need review after static initialization progresses.

### Constructor continuation and MAE stubs (2026-12-26, run 26h)

- Log: `build/android/browser-memory64-sparse-stub.out.log`.
- The one-entry MAE workaround succeeded: startup advanced from `libmaesdk.so` init-array entry 2 to entry 3. Entry 3 hit the same 500,000-dispatch allocator recursion with call depth 1,894.
- Based on the repeated failure, the runtime now stubs MAE entries 2 through 23 (22 entries); entries 0 and 1 still execute natively. The following run moved into `libminecraftpe.so`.

### Full constructor-list probe with failure continuation (2026-12-26, run 26i)

- Log: `build/android/browser-memory64-tolerate-init-errors.out.log`; memory samples: `build/android/memory64-tolerate-init-errors.csv`.
- All 1,940 `DT_INIT_ARRAY` entries were visited. 22 `libmaesdk.so` entries were stubbed; 346 `libminecraftpe.so` entries failed and were tolerated so later entries could run. Of the 346 failures, 6 hit dispatch budget, 96 trapped out of bounds, 235 failed `memmove` to address zero, and 9 were other failures. The remaining 1,572 entries completed natively.
- JNI_OnLoad completed. GameActivity initialization then trapped at guest PC `0x70074b706c` on an out-of-bounds WASM memory access. No android_main, EGL swap, or guest frame.
- Peak tracked resident memory was 2,066,923,520 bytes, exceeding the 2,000,000,000-byte target by about 67 MB. The guest linear memory reached its 16 GiB ceiling. At that point the 256 GiB sparse `MAP_NORESERVE` window had filled with huge reservations; subsequent 32 MiB mappings fell through to ordinary linear allocation, which exhausted the memory64 limit and caused the constructor failures and GameActivity trap.
- Next fix: expand the virtual sparse reservation window so huge `MAP_NORESERVE` requests cannot fall through to linear allocation. Keep the actual backing pages sparse, then rerun the full constructor list and memory monitor.

### 4 TiB sparse-window constructor run (2026-12-26, run 26j)

- Log: `build/android/browser-memory64-4tb.out.log`; memory samples: `build/android/memory64-4tb.csv`.
- The 4 TiB virtual arena accepted large reservations and avoided the previous 16 GiB linear-memory exhaustion path. The browser probe did not complete constructors: it reached the verifier's 300-second deadline after 17 distinct failing initializer addresses (16 dispatch-budget failures and one sparse-page-table failure). Repeated browser and collected-log output duplicates those warnings, so the unique-address count is 17, not 34.
- The sparse-page-table failure occurred at guest address `0x2042c000000`, after guest linear backing grew to about 4.12 GB. The page tables stored physical offsets in 32-bit entries, which could not safely represent backing offsets after 4 GiB. JNI_OnLoad, GameActivity, android_main, EGL swap, and guest frame milestones remained false.
- Peak tracked RSS was 1,863,065,600 bytes (1.863 GB), below the 2 GB target. The latest sample showed 1,618,120,704 bytes for Chromium, 135,299,072 bytes for the server, and 109,199,360 bytes for the verifier.
- This run did not visit all 1,940 `DT_INIT_ARRAY` entries. The page table now uses 64-bit entries, and the next probe reduces the per-initializer dispatch budget from 500,000 to 50,000 and retries any failed initializer through an explicit no-op override. The live harness has no 500-entry cap; the 500-entry option was in an unused `web/app.head.mjs` path.

### Stubbing and page-table-width checks (2026-12-26, runs 26k–26m)

- **Run 26k** — `build/android/browser-memory64-4tb-stub.out.log`, `build/android/memory64-4tb-stub.csv`. The still-running server had the old page-table bundler loaded after the source ABI changed. It logged 161 unique initializer stubs after `Cannot convert a BigInt value to a number` traps. Peak RSS was 1,867,784,192 bytes. Stopped once the stale server-side bundle was identified; no constructor pass or JNI milestone.
- **Run 26l** — `build/android/browser-memory64-4tb-i64.out.log`, `build/android/memory64-4tb-i64.csv`. Restarting the server exposed a second setup mistake: it selected `translated/`, whose WASM modules are memory32, while the runtime requires the memory64 export. All 1,940 `DT_INIT_ARRAY` entries were visited, but 1,918 were stubbed after `cannot import i64 memory as i32`; the constructor loop completed, then JNI_OnLoad failed for the same memory-type mismatch. Peak RSS was 1,745,563,648 bytes. This was not native initializer success.
- **Run 26m** — `build/android/browser-memory64-i64-stub.out.log`, `build/android/memory64-i64-stub.csv`. With the correct `memory64-translated/` export and the new 64-bit page table, the bundler/runtime ABI matched. The remaining repeated failure was the allocator recursion: 76 unique initializers had hit the 50,000-dispatch budget and were stubbed when the run was stopped. Guest linear backing reached about 1.98 GB; peak RSS was 1,895,219,200 bytes. The full array and JNI were not reached.
- The live E2E setup now explicitly points to `build/android/minecraft26.71/memory64-translated/`. The per-initializer cutoff is reduced to 5,000 to make the repeating allocator path inexpensive while retaining native execution for shorter initializers. A focused runtime test confirms a failed initializer can be retried through a no-op override; memory64 bundler tests pass 14/14.

### Full constructor pass and GameActivity stall (2026-12-26, run 26n)

- Log: `build/android/browser-memory64-i64-5k.out.log`; memory samples: `build/android/memory64-i64-5k.csv`.
- The correctly selected memory64 export visited the full 1,940-entry `DT_INIT_ARRAY` list. The pass returned with 390 handled failures, all retried through explicit no-op stubs. JNI_OnLoad completed. GameActivity native initialization then remained in the repeated libMallocRedirect allocator path; it did not finish before the run was stopped.
- Peak tracked RSS was 1,916,477,440 bytes (1.916 GB), below 2 GB but rising during the stalled GameActivity call. No GameActivity launch, android_main return, EGL swap, or guest frame.
- The allocator override base was still hardcoded for an older layout. The current `memory64-translated/apk-link-plan.json` gives `libMallocRedirect.so` load bias `0x70147ec000`, while the code used `0x70147d4000`. The patch now derives the bias from the active library set and registers each bionic allocator route relative to that value. The next run returns the per-init limit to 50,000 to give native constructors more room while measuring whether the corrected redirects remove the recursion.

### Dynamic allocator-bias fix and constructor completion (2026-12-26, run 26o)

- Logs: `build/android/browser-memory64-i64-biasfix.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-biasfix.csv`.
- The allocator routes used the active `libMallocRedirect.so` load bias. All 1,940 `DT_INIT_ARRAY` entries were visited. Four `libminecraftpe.so` initializers hit the 50,000-dispatch budget and were retried through no-op overrides; 22 `libmaesdk.so` initializers were pre-stubbed by the existing workaround. The other constructor calls returned. JNI_OnLoad completed successfully.
- GameActivity initialization began, but the verifier process terminated before it completed. Node reported `FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory` after about 13 minutes. No GameActivity launch, android_main, EGL swap, or guest frame was observed.
- Guest WASM linear memory was 564,396,032 bytes when JNI completed. The memory monitor's peak runtime group RSS was 2,175,664,128 bytes at `2026-12-26T01:48:24.257`, already above the 2,000,000,000-byte target. `VerifierBytes` is a breakdown of that total, not an extra amount; it was 331,214,848 bytes at the peak.
- Four budget-stubbed initializer addresses: `0x701024ee38`, `0x70108eea60`, `0x7010ba5f5c`, and `0x70136ac73c`. The allocator-bias correction removed the earlier widespread allocator recursion: this run had four per-init stubs, completed the full list, and reached JNI_OnLoad.
- Next: reduce startup memory and make the verifier's heap use explicit, then repeat the same memory64 probe. The 2 GB measurement must include the verifier process, not only the browser-plus-server group. Continue from GameActivity initialization toward android_main and guest swaps.

### Reduced WASM cache probe (2026-12-26, run 26p; stopped for memory tuning)

- Logs: `build/android/browser-memory64-i64-cache2.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-cache2.csv`.
- Changed the browser dispatcher cache from 192 batches/6 MiB to 8 batches/2 MiB, reduced the translated-payload server cache from 24 MiB to 4 MiB, suppressed routine verifier sample output, enabled explicit verifier GC, and used a 384 MiB verifier heap.
- The run was intentionally stopped during constructor entry progress after successful invocation count 1,826, before the full 1,940-entry list or JNI. The probe was still running and had not emitted a fatal error. Guest linear memory remained 564,396,032 bytes.
- Peak and last monitored RSS were both 2,097,819,648 bytes at `2026-12-26T02:08:57.302`, above the 2,000,000,000-byte target. This configuration reduced the first cache-tuned peak but did not keep the full run under the target.
- Next: use a 5,000-dispatch per-initializer budget to stub long constructors earlier (the earlier 5,000-dispatch run visited all 1,940 entries), launch the verifier without its sampling worker, and start the server with exposed GC. Check that JNI_OnLoad and GameActivity still progress and measure the peak across server, browser, and verifier.

### 5,000-dispatch constructor probe (2026-12-26, run 26q)

- Logs: `build/android/browser-memory64-i64-5k-cache2.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-5k-cache2.csv`.
- The constructor pass completed, then JNI_OnLoad completed. GameActivity initialization began. Twenty `libminecraftpe.so` initializers were no-op stubbed at the 5,000-dispatch limit; the 22 `libmaesdk.so` entries were pre-stubbed as before. This run therefore visited the full 1,940-entry array but did not preserve native execution for every initializer.
- The headless verifier then exhausted its 256 MiB Node heap during GameActivity initialization. No GameActivity completion, launch, android_main, EGL swap, or frame was observed.
- Peak monitored RSS was 2,367,090,688 bytes at `2026-12-26T02:23:08.982`; guest WASM linear memory remained 564,396,032 bytes. The cache reduction alone did not solve the overall peak. The server's intended GC interval had been set as 60 timer ticks, with a 30-second tick, so it had not run during the probe. The source interval is now corrected to two ticks (60 seconds).
- Next: lower the runtime cache further, verify that the 60-second server GC runs after restart, and use a 384 MiB verifier heap with the reduced logging path. Then rerun the full constructor and JNI path and continue into GameActivity.

### Single-batch cache and server-GC probe (2026-12-26, run 26r; stopped for memory tuning)

- Logs: `build/android/browser-memory64-i64-5k-gc.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-5k-gc.csv`; server memory log: `build/android/serve26-5k-gc.log`.
- Used a one-batch/512 KiB browser WASM cache, 5,000-dispatch initializer limit, 384 MiB verifier heap, no register-sampling worker, and server GC every 60 seconds. The run reached 919 successful guest calls and had stubbed one long `libminecraftpe.so` initializer. It had not finished constructors or reached JNI when stopped.
- The server GC ran, but RSS still climbed from roughly 139 MB after its first collection to 338 MB after a later collection. The payload cache remained around 4.1 MB. Peak combined server/browser/verifier RSS was 2,153,476,096 bytes at `2026-12-26T02:29:21.203`; the probe was stopped before continuing above the 2 GB target.
- This points to transient/on-demand batch assembly memory or native Buffer allocation in the translated payload server, rather than its retained 4 MiB cache. Next: cap the server heap at 128 MiB, expose external and ArrayBuffer memory in its GC log, and reduce its retained payload cache to 1 MiB. Re-run while checking that GC and RSS both respond.

### 128 MiB server and single-batch probe (2026-12-26, run 26t; stopped before limit)

- Logs: `build/android/browser-memory64-i64-5k-gc128.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-5k-gc128.csv`; server memory log: `build/android/serve26-5k-gc128.log`.
- The translated server ran with a 128 MiB V8 heap cap, a 1 MiB combined-module cache, and a 60-second explicit GC interval. The browser kept one WASM batch and forced page GC every 10 seconds. The 5,000-dispatch constructor cutoff had stubbed one `libminecraftpe.so` entry when this attempt was stopped.
- The last heartbeat showed 999 successful guest calls, before constructor completion or JNI. Peak tracked runtime RSS was 1,978,888,192 bytes at `2026-12-26T02:50:50.072`; the run was stopped before crossing 2,000,000,000 bytes.
- Server GC logs showed RSS around 135–197 MB and external memory around 5–14 MB after collections. This is substantially better than the previous uncapped server's 300+ MB RSS growth. Browser-side code/memory growth is now the remaining pressure near the target.
- Next: lower the initializer dispatch cutoff to 1,000 while keeping the capped server and single-batch cache. This should stub more expensive startup entries before they load as many translated modules; then verify all 1,940 entries, JNI_OnLoad, and GameActivity under the 2 GB ceiling.


### 1,000-dispatch constructor sweep with capped caches (2026-12-26, run 26u; verifier timeout)

- Logs: `build/android/browser-memory64-i64-1k-gc128.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-1k-gc128.csv`; server logs: `build/android/serve26-1k.log` and `.err.log`.
- Used the memory64 export, one retained WASM batch (512 KiB source setting), 1,000 dispatches per initializer, a 128 MiB server heap with explicit GC every 60 seconds, browser page GC every 10 seconds, and no register-sampling worker.
- The verifier timed out after 1,200 seconds. It visited 1,863 of 1,940 `DT_INIT_ARRAY` entries; 66 initializers were stubbed at the dispatch limit, none were tolerated as failed, and none were explicitly skipped. The remaining 77 entries were not visited. Library constructors did not finish; JNI_OnLoad, GameActivity, android_main, EGL swap, and guest frames were not reached.
- Peak combined tracked RSS was 2,027,921,408 bytes at `2026-12-26T03:12:11.4769415-05:00`, 27.9 MB above the 2,000,000,000-byte target. At that sample Chromium used 1,663,258,624 bytes, the server 189,825,024, and the verifier 174,837,760. The server remained around 170–197 MB after GC; browser-side memory was the dominant pressure.
- Next: lower Chromium's V8 heap cap and extend the verifier deadline so the remaining initializer entries can complete; keep recording the per-process RSS and exact constructor milestone.

### Longer 1,000-dispatch sweep and GameActivity probe (2026-12-26, run 26v; verifier timeout)

- Logs: `build/android/browser-memory64-i64-384gc-v.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-384gc-v.csv`.
- Used the memory64 export, one retained WASM batch, 1,000 dispatches per initializer, a 128 MiB server heap, browser page GC every 10 seconds, and no register-sampling worker. The verifier deadline was extended to 2,400 seconds; Chromium's V8 old-space cap was reduced from 512 to 384 MiB.
- The verifier hit its 2,400-second deadline during GameActivity initialization. It visited all 1,940 `DT_INIT_ARRAY` entries; 76 initializers were stubbed at the dispatch limit, none were tolerated as failures, and none were explicitly skipped. The constructor pass finished and JNI_OnLoad completed. GameActivity initialization did not complete; launch, android_main, EGL swap, and guest frames were not reached.
- The heartbeat showed two guest threads, one ready, with `currentThread: null`; the dispatcher kept loading batches while this state persisted. Peak combined tracked RSS was 2,383,904,768 bytes at `2026-12-26T03:55:46.2017035-05:00`, 383.9 MB above target. Chromium used 1,782,743,040 bytes, server 185,008,128, and verifier 416,153,600. Reducing Chromium's old-space cap to 384 MiB did not keep this phase below 2 GB.
- Added per-thread guest PC/LR/status fields to the next page heartbeat to diagnose the GameActivity stall. This source change was syntax-checked, but it did not affect run 26v.

### 1,000-dispatch constructor sweep with PC tracing (2026-12-26, run 26w; in progress)

- Logs: `build/android/browser-memory64-i64-384gc-trace-v2.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-384gc-trace-v2.csv`.
- Uses one retained WASM batch, a 1,000-dispatch cap per initializer with failed entries stubbed, 128 MiB server heap, 384 MiB Chromium and verifier old-space caps, forced GC in the page every 10 seconds, and no verifier sampling worker. Added PC/LR to the 30-second page heartbeat.
- At 2026-12-26 04:03 EST the probe was still running through `DT_INIT_ARRAY`; 841 guest calls were recorded. Latest guest state: PC `0x7008d5a010`, LR `0x7008d63d9c`, one running guest thread. No JNI or GameActivity milestone yet.
- Peak combined tracked RSS at that checkpoint was 1,844,682,752 bytes; latest sample was 1,726,164,992 bytes. Both were below 2,000,000,000 bytes. Guest linear memory remained 564,396,032 bytes.
- This is an interim result; append the final constructor/JNI/GameActivity outcome and final peak when the verifier exits.
- Checkpoint at 2026-12-26 04:07 EST: still active; 978 successful guest calls and 25 initializer stubs recorded. Latest guest PC/LR were `0x701365cd48` / `0x70091e6040`. Latest combined RSS was 1,776,312,320 bytes; peak remained 1,844,682,752 bytes. No constructor completion, JNI, or GameActivity milestone yet.
- Checkpoint at 2026-12-26 04:08 EST: still active; 982 guest calls and 27 dispatch-budget stubs. Latest PC/LR `0x7009ec81b8` / `0xfffffffffffffff0`; latest RSS 1,779,146,752 bytes. Peak remains 1,844,682,752 bytes. No constructor completion or later startup milestone yet.

### 1,000-dispatch constructor sweep with PC tracing (2026-12-26, run 26w; completed timeout)

- Logs: `build/android/browser-memory64-i64-384gc-trace-v2.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-384gc-trace-v2.csv`.
- Visited all 1,940 `DT_INIT_ARRAY` entries. Seventy-six initializers hit the 1,000-dispatch budget and were stubbed; zero failures were tolerated and zero entries explicitly skipped. The constructor pass completed and JNI_OnLoad completed.
- The verifier timed out after 2,400 seconds in GameActivity initialization. GameActivity did not initialize or launch; `android_main`, worker activity, Choreographer, EGL swaps, and presented frames were not reached.
- Final heartbeat had two guest threads, one idle and one ready, with `currentThread: null`. This places the stall after constructors/JNI, in the GameActivity initializer path.
- Peak combined tracked RSS was 2,383,392,768 bytes at `2026-12-26T04:39:44.3567815-05:00`, above the 2,000,000,000-byte target. Guest WASM memory was 566,689,792 bytes. Memory reduction did not hold through GameActivity.
- Added verifier output that reports constructor progress every 100 entries for subsequent runs.
- Init breakdown for run 26w: 1,940 entries total; 1,842 returned cleanly, 22 `libmaesdk.so` entries were proactively stubbed by the harness, and 76 more hit the per-entry dispatch budget and were stubbed. That is 98 stubbed (5.05%), with zero tolerated failures and zero explicitly skipped entries. The complete constructor pass finished; the later 40-minute timeout was in GameActivity initialization, not the static-init sweep.

### GameActivity init diagnosis and bootstrap milestone work

- Run 26w disassembly places the stalled guest PC at `0x70074ba6c0` inside `GameActivity_onCreate` (`0x70074ba498`). The loop at `0x70074ba6b4` repeatedly calls `0x700d9e2690`, then checks the flag at `[x20+0x148]` and jumps back while it remains zero.
- The timeout heartbeat showed thread 2 ready at `0x70074bb5a8`, while thread 1 was idle in that `GameActivity_onCreate` loop. The browser did not start `runScheduler()` until after `initializeGameActivity()` returned. This strongly indicates the worker that sets the flag was queued but never scheduled.
- Added a scheduler pump during GameActivity initialization, pinned direct host-call contexts to their guest register state, and added explicit `android_main` and `bootstrap.json` open/read milestones. These source changes are not yet E2E-verified.

### Cleanup attempt (2026-12-26)

- Inventory found 274 stale log/CSV files in `build/android` totaling 14,163,801 bytes. Kept the current 26w log/CSV trio and `serve26-1k.log` plus `.err.log` for the active translated-payload server.
- The active server's runtime manifest reports 856,216 translated functions and 7,172 skipped functions, matching `memory64-translated`. `build/android/minecraft26.71/translated` is an older translation/cache source; it is not serving the current probe.
- Automatic approval review rejected both file-deletion commands. No logs or directories were removed. The legacy translated tree remains in place; see the tool rejection reported in chat.

### GameActivity scheduler-pump and bootstrap probe (2026-12-26, run 26x; in progress)

- Logs: `build/android/browser-bootstrap-pump1.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-ga-pump1.csv`.
- Added a scheduler pump while the APK's GameActivity initializer is pending, so the ready guest worker can run; added `android_main` native-log detection and hooks that mark `bootstrap.json` opened/read through AAssetManager.
- Confirmed JavaScript syntax for the changed app, runtime, and verifier. The focused runtime test suite has unrelated memory64 fixture failures (`cannot import i64 memory as i32`, plus 1 MiB fixture limits); this does not execute the changed direct host-call path. The headless browser probe is running against the current 856,216-function memory64 export.
- Final outcome and RSS peak pending.
- Checkpoint at 2026-12-26 11:52 EST: run 26x remains active at 900/1,940 constructor entries; the latest heartbeat recorded 944 guest invocations and one running guest thread (PC `0x7014807bf4`, LR `0x701371e010`). No `android_main` or `bootstrap.json` marker yet. Latest combined tracked RSS was 1,715,253,248 bytes; peak remains 1,867,722,752 bytes. The probe is still in the constructor pass.
- Checkpoint at 2026-12-26 11:56 EST: the verifier is still in the constructor pass at the 900-entry progress mark; heartbeat invocation count reached 963 and the active guest PC changed to `0x7009342590`, showing execution is advancing. No `android_main`/bootstrap markers yet. Latest combined RSS was 1,737,801,728 bytes; peak remains 1,867,722,752 bytes.
- Timing note at 2026-12-26 11:57 EST: the prior 1,000-dispatch run (26w) covered the full 1,940-entry init array and completed JNI_OnLoad before the 2,400-second verifier deadline. Its log did not record the exact time of constructor completion; the whole run lasted about 39m53s. Run 26x has been active about 10 minutes and remains at the 900-entry progress mark, so a precise ETA is not supported yet. A lower per-entry dispatch budget can reduce pathological initializer time but will stub more guest code; the currently active run retains its 1,000-dispatch budget.
- Checkpoint at 2026-12-26 12:02 EST: still no 1,000-entry constructor checkpoint; latest heartbeat was invocation 982 at guest PC `0x70156ad650`. Latest combined RSS was 1,748,959,232 bytes; peak remains 1,867,722,752 bytes. No android_main/bootstrap markers.
- Checkpoint at 2026-12-26 12:04 EST: the probe crossed 1,000/1,940 constructor entries after about 17 minutes. The 900-to-1,000 segment took roughly 13 minutes. Latest combined RSS was 1,756,430,336 bytes; peak remains 1,867,722,752 bytes. No `android_main` or bootstrap marker yet; constructor processing continues.
- Run 26x was intentionally stopped at 2026-12-26 12:08 EST after the user set a hard two-minute ceiling for the init-array pass. It had reached 1,000/1,940 entries after about 21m38s; latest heartbeat was invocation 1,054. It had not reached `android_main` or read `bootstrap.json`. Latest combined tracked RSS was 1,827,520,512 bytes; peak was 1,868,828,672 bytes. The 1,000-dispatch budget is too slow for the new requirement. Next probe will use a configurable much lower per-initializer budget and record how many entries are stubbed plus whether JNI/GameActivity/android_main/bootstrap still work.
- Run 26y (budget 25) was intentionally stopped at the 400/1,940-entry checkpoint after roughly 80 seconds because its measured pace cannot meet the user's two-minute requirement. It had not reached JNI or any later startup milestone. Latest combined tracked RSS was 1,702,580,224 bytes; peak was 1,760,628,736 bytes. Next run lowers the budget to 5 and keeps full milestone/RSS tracking.

### Fast constructor and bootstrap probe (2026-12-26, run 26z; startup milestone reached)

- Logs: `build/android/browser-bootstrap-pump3.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-ga-pump3.csv`.
- Used `VERIFY_INIT_DISPATCH_BUDGET=5`. The verifier visited all 1,940 init-array entries; 1,181 entries were stubbed after the five-dispatch limit, zero failures were tolerated, and zero entries were explicitly skipped. JNI_OnLoad completed.
- Reached `android_main` (`android_main starting`) and successfully opened/read `assets/bootstrap.json` (339 bytes). This is the requested android_main/bootstrap milestone. GameActivity had not completed or launched; no EGL swap or guest-drawn frame occurred.
- Overall verifier wall time was about 2m20s from log creation to completion. The constructor phase itself was not separately timed in this run; add direct timing before deciding whether the two-minute init-only limit is met.
- Peak combined tracked RSS was 1,737,478,144 bytes, below 2,000,000,000 bytes. The latest sample was 1,676,468,224 bytes. The server and probe exited normally after the bootstrap condition was observed.

### Timed low-budget constructor pass (2026-12-26, run 26aa; bootstrap reached)

- Logs: `build/android/browser-bootstrap-pump4.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-ga-pump4.csv`.
- The measured constructor pass took 93,345 ms, below the 120,000 ms ceiling. The previous log mislabeled the combined constructor count as DT_INIT_ARRAY count; its `1,941` total was 1,940 array entries plus one `DT_INIT` entry. Code now reports these separately.
- At budget 5, all 1,940 init-array entries were visited; 1,181 hit the budget and were replaced with no-op stubs. Twenty-two libmaesdk entries were also pre-stubbed. JNI_OnLoad completed. `android_main` started and `assets/bootstrap.json` was opened/read (339 bytes).
- GameActivity was not initialized or launched, and no guest frame was presented. The verifier stopped when the bootstrap milestone fired. This is the next startup blocker to pursue.
- Peak combined tracked RSS was 1,819,369,472 bytes, below 2 GB.
- Added a `logInitDiagnostics: false` option to avoid a browser-console event for every constructor and changed the headless verifier to continue past bootstrap when `VERIFY_CONTINUE_AFTER_BOOTSTRAP=1`; syntax checks passed. The next probe will wait for actual guest-drawn frames and preserve screenshots.

### Post-bootstrap guest-frame probe (2026-12-26, run 26ab; timed out without a frame)

- Logs: `build/android/browser-bootstrap-pump5.out.log` and `.err.log`; RSS samples: `build/android/memory64-i64-ga-pump5.csv`.
- Repeated the budget-5 pass (91,415 ms); all 1,940 init-array entries were visited, 1,181 were no-op stubbed, 22 libmaesdk entries were pre-stubbed, and JNI_OnLoad completed. `android_main` started and read `bootstrap.json`.
- Continued for 240 seconds after navigation instead of exiting at bootstrap. No GameActivity initialization/launch, EGL swap, or guest frame occurred. Final heartbeat: runtime initialized, thread 1 idle, thread 2 running; thread 2 PC moved from `0x70136d1cac` to `0x701366c044`. Ready queue was empty.
- Peak combined tracked RSS was 1,772,453,888 bytes, below 2 GB. The next debug step is to map/disassemble the active guest call path and find what blocks GameActivity/surface startup.

### GameActivity wait-loop hypothesis

- The earlier run26w disassembly shows `GameActivity_onCreate` at `0x70074ba498` looping at `0x70074ba6b4`: it calls the `pthread_cond_wait` veneer at `0x700d9e2690`, then checks a 32-bit flag at `[x20 + 0x148]`; when zero, it jumps back to the wait. The call's link register is `0x70074ba6c0`.
- The current fast run starts `android_main` on guest thread 2, reads bootstrap, and leaves that thread running, but GameActivity initialization does not finish. The existing host hook marks its worker-ready state but does not update the guest flag in the `GameActivity_onCreate` loop.
- Next test: intercept only `pthread_cond_wait` calls from return address `0x70074ba6c0`, set the guest flag at `[x20 + 0x148]`, return success, and delegate all other condition waits to the normal pthread handler. This is a targeted startup stub; verify that GameActivity returns, lifecycle/surface callbacks run, and the first guest frame is rendered.
