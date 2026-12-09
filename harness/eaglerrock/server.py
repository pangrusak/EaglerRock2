#!/usr/bin/env python3
"""Local EaglerRock server: COOP/COEP headers, byte ranges, and private build artifacts."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import unquote, urlsplit
from pathlib import Path
import re, mimetypes

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parents[1]
ARTIFACT_ROOT = REPO_ROOT / "build" / "android" / "package"

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def resolve_path(self):
        request_path = unquote(urlsplit(self.path).path)
        if request_path.startswith("/artifacts/"):
            relative = Path(request_path.removeprefix("/artifacts/"))
            candidate = (ARTIFACT_ROOT / relative).resolve()
            try:
                candidate.relative_to(ARTIFACT_ROOT.resolve())
            except ValueError:
                return None
            return candidate
        candidate = Path(self.translate_path(request_path)).resolve()
        try:
            candidate.relative_to(ROOT.resolve())
        except ValueError:
            return None
        return candidate

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_file(self, path):
        if path is None:
            self.send_error(403)
            return
        if path.is_dir():
            path = path / "index.html"
        if not path.is_file():
            self.send_error(404, "File not found")
            return
        size = path.stat().st_size
        range_header = self.headers.get("Range")
        start, end = 0, size - 1
        if range_header:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip())
            if not match:
                self.send_error(416, "Invalid range")
                return
            first, last = match.groups()
            if first == "":
                suffix = int(last or 0)
                if suffix <= 0:
                    self.send_error(416, "Invalid suffix range")
                    return
                start = max(0, size - suffix)
            else:
                start = int(first)
                end = min(size - 1, int(last)) if last else size - 1
            if start >= size or start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
        length = end - start + 1
        self.send_response(206 if range_header else 200)
        content_type = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if path.suffix == ".wasm":
            content_type = "application/wasm"
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if range_header:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        with path.open("rb") as stream:
            stream.seek(start)
            remaining = length
            while remaining:
                chunk = stream.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def do_GET(self):
        self.send_file(self.resolve_path())

    def do_HEAD(self):
        path = self.resolve_path()
        if path is None:
            self.send_error(403)
            return
        if path.is_dir():
            path = path / "index.html"
        if not path.is_file():
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(str(path))[0] or "application/octet-stream")
        self.send_header("Content-Length", str(path.stat().st_size))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()

    def do_POST(self):
        request_path = unquote(urlsplit(self.path).path)
        if request_path == "/__cronus/out":
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length > 0:
                self.rfile.read(length)
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_error(404, "Not found")

    def do_POST(self):
        request_path = unquote(urlsplit(self.path).path)
        if request_path == "/__cronus/out":
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length > 0:
                self.rfile.read(length)
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_error(404, "Not found")

if __name__ == "__main__":
    print("EaglerRock: http://localhost:8000/")
    print("Generated APK artifacts are served from /artifacts/ when present.")
    print("Keep this window open. Press Ctrl+C to stop.")
    ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
