# Cronus browser harness source

Imported from [pangrusak/tempeaglerrock](https://github.com/pangrusak/tempeaglerrock).
The upstream launcher, platform integration, server, service worker, offline
proof-of-concept, and relay source are preserved with their relative paths.
Upstream attribution is retained.

## Deliberately excluded binaries

The compiled game packages `cronus.pak` and `cronus-extra.pak` are NOT copied.
EaglerRock2 will generate its own compatible packages from its own APK
translation output. No upstream compiled game/runtime binaries are used.

## Local server

From this directory:

```powershell
python .\server.py
```

Open http://localhost:8000/. The server provides COOP/COEP headers and HTTP
byte-range support required by the harness.

The launcher cannot reach game startup until EaglerRock2 generates compatible
package files in this directory. The package loader and embedded package
metadata still need to be connected to EaglerRock2's build manifest.

## Layout

- `index.html`: launcher, runtime bootstrap, package loader, UI, input/audio.
- `sw.js`: offline shell and package-range service worker.
- `server.py`: local cross-origin-isolated server with byte ranges.
- `offline-poc/`: independent offline/isolation verification harness.
- `relay/`: HTTP/UDP relay source and tests.
- `api/cronus/out.js`: startup-log ingestion endpoint.
