# EaglerRock browser harness

EaglerRock's browser harness, adapted from the source in
[pangrusak/tempeaglerrock](https://github.com/pangrusak/tempeaglerrock).
Original source attribution and copyright notices are retained.

The launcher, platform integration, service worker, isolated-origin server,
offline verification harness, and network relay are maintained here as
EaglerRock components.

## Game binaries

No upstream compiled game packages or runtime binaries are included.
EaglerRock generates its own compatible packages from its own APK translation
pipeline. The package format and loader are compatibility targets, not a
dependency on prebuilt upstream game data.

## Local server

From this directory:

```powershell
python .\server.py
```

Open http://localhost:8000/. The server supplies COOP/COEP headers and HTTP
byte-range support required by the browser runtime.

The game will not boot until EaglerRock's own build pipeline generates the
required package files and the build manifest is connected to the launcher.

## Layout

- `index.html`: EaglerRock launcher, runtime bootstrap, package loader and UI.
- `sw.js`: offline shell and package-range service worker.
- `server.py`: local cross-origin-isolated server with byte ranges.
- `offline-poc/`: offline and isolation verification.
- `relay/`: EaglerRock network relay source and tests.
- `api/eaglerrock/out.js`: startup-log ingestion endpoint.
