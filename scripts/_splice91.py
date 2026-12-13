#!/usr/bin/env python3
"""Splice repaired standalone modules into payload batch-000091.

Batch layout (src/wasm/function-module-bundler.mjs): run bodies first
(one per native function, runtime-sorted), helper bodies after (none in
batch 91), dispatcher body last. Inserts the three repaired OpenSSL
functions at their sorted positions, regenerates the dispatcher binary
search tree, updates function/export/code counts. Dry-run first proves
the regenerated dispatcher for the OLD ranges byte-matches the existing
dispatcher body.
"""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, "scripts")
import _patchmovi as P

ROOT = Path(__file__).resolve().parent.parent
BATCH_PATH = ROOT / "build/android/payload/code/wasm/wasm-batches/batch-000091.wasm"
MANIFEST_PATH = ROOT / "build/android/translated/wasm-functions-manifest.json"
DISPATCH_PATH = ROOT / "build/android/payload/code/eaglerrock-dispatch-manifest.json"
RUNTIME_PATH = ROOT / "build/android/payload/code/eaglerrock-runtime-manifest.json"
STAGE = ROOT / "build/android/repair-stage"
BATCH_INDEX = 91
TARGETS = [
    ("OSSL_PARAM_get_int64", "OSSL_PARAM_get_int64.wasm"),
    ("OSSL_PARAM_get_uint64", "OSSL_PARAM_get_uint64.wasm"),
    ("OSSL_PARAM_get_double", "OSSL_PARAM_get_double.wasm"),
]


def section_payload(data, sid):
    secs = P.parse_sections(data)
    return data[[s for s in secs if s[0] == sid][0][2]:[s for s in secs if s[0] == sid][0][3]]


def code_bodies(data):
    payload = section_payload(data, 10)
    count, p = P.read_uleb(payload, 0)
    bodies = []
    for _ in range(count):
        sz, p = P.read_uleb(payload, p)
        bodies.append(payload[p:p+sz])
        p += sz
    assert p == len(payload)
    return bodies


def standalone_body(path):
    data = Path(path).read_bytes()
    bodies = code_bodies(data)
    assert len(bodies) == 1, path
    return bodies[0]


def sleb(value):
    return P.enc_sleb(P.to_signed64(value))


def emit_dispatch_tree(ranges, start, end):
    out = bytearray()
    if end - start == 1:
        r = ranges[start]
        out += b"\x20\x01"
        out += b"\x42" + sleb(r[0])
        out += b"\x5a"
        out += b"\x20\x01"
        out += b"\x42" + sleb(r[1])
        out += b"\x54"
        out += b"\x71"
        out += b"\x04\x40"
        out += b"\x20\x00"
        out += b"\x10" + P.enc_uleb(r[2])
        out += b"\x0b"
        return bytes(out)
    middle = (start + end) // 2
    out += b"\x20\x01"
    out += b"\x42" + sleb(ranges[middle][0])
    out += b"\x54"
    out += b"\x04\x40"
    out += emit_dispatch_tree(ranges, start, middle)
    out += b"\x05"
    out += emit_dispatch_tree(ranges, middle, end)
    out += b"\x0b"
    return bytes(out)


def make_dispatcher_body(ranges):
    out = bytearray()
    out += P.enc_uleb(1) + P.enc_uleb(1) + b"\x7e"  # 1 local group, 1 i64
    out += b"\x20\x00\x41" + sleb(256) + b"\x6a\x29\x03\x00\x21\x01"
    out += b"\x20\x01\x50\x04\x40"
    out += b"\x20\x00\x10" + P.enc_uleb(ranges[0][2]) + b"\x0f\x0b"
    out += emit_dispatch_tree(ranges, 0, len(ranges))
    out += b"\x0b"
    return bytes(out)


def load_slice():
    data = MANIFEST_PATH.read_bytes().decode(errors="replace")
    pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
    entries = []
    for m in pat.finditer(data):
        g = m.groups()
        entries.append({
            "name": g[0], "runtime": int(g[4], 16), "size": int(g[5]),
            "file": g[7] if g[6] != "null" else None,
            "failure": g[11] if g[10] != "null" else None,
        })
    succ = sorted((e for e in entries if e["file"] and e["failure"] is None),
                  key=lambda e: e["runtime"])
    sl = succ[BATCH_INDEX * 1024:(BATCH_INDEX + 1) * 1024]
    by_name = {e["name"]: e for e in entries}
    return sl, by_name


def main():
    apply = "--apply" in sys.argv
    data = BATCH_PATH.read_bytes()
    bodies = code_bodies(data)
    sl, by_name = load_slice()
    assert len(sl) == 1024 and len(bodies) == 1025, (len(sl), len(bodies))
    old_ranges = [(e["runtime"], e["runtime"] + e["size"], i) for i, e in enumerate(sl)]
    regen_old = make_dispatcher_body(old_ranges)
    print("dispatcher regen matches existing:", regen_old == bodies[1024],
          "len", len(regen_old), len(bodies[1024]))
    assert regen_old == bodies[1024], "dispatcher port mismatch; aborting"

    type_sec = section_payload(data, 1)
    import_sec = section_payload(data, 2)

    merged = [(e["runtime"], e["runtime"] + e["size"], bodies[i]) for i, e in enumerate(sl)]
    for name, fname in TARGETS:
        e = by_name[name]
        assert e["failure"] is not None and e["file"], name
        body = standalone_body(STAGE / fname)
        merged.append((e["runtime"], e["runtime"] + e["size"], body))
        print("insert", name, hex(e["runtime"]), "size", e["size"], "body bytes", len(body))
    merged.sort(key=lambda r: r[0])
    for a, b in zip(merged, merged[1:]):
        assert a[1] <= b[0], f"overlap {hex(a[0])} {hex(b[0])}"
    ranges = [(s, e, i) for i, (s, e, _b) in enumerate(merged)]
    new_bodies = [b for _s, _e, b in merged]
    dispatcher = make_dispatcher_body(ranges)

    total = len(new_bodies)  # runs, no helpers
    func_payload = P.enc_uleb(total + 1) + b"\x00" * (total + 1)
    export_payload = bytearray(P.enc_uleb(2))
    export_payload += P.enc_uleb(6) + b"memory" + b"\x02" + P.enc_uleb(0)
    export_payload += P.enc_uleb(3) + b"run" + b"\x00" + P.enc_uleb(total)

    code_payload = bytearray(P.enc_uleb(total + 1))
    for b in new_bodies + [dispatcher]:
        code_payload += P.enc_uleb(len(b)) + b

    def sec(sid, payload):
        return bytes([sid]) + P.enc_uleb(len(payload)) + payload

    out = bytearray(b"\x00asm\x01\x00\x00\x00")
    out += sec(1, type_sec)
    out += sec(2, import_sec)
    out += sec(3, bytes(func_payload))
    out += sec(7, bytes(export_payload))
    out += sec(10, bytes(code_payload))
    print("new size", len(out), "old size", len(data), "delta", len(out) - len(data),
          "functions", total, "apply", apply)
    if not apply:
        Path(ROOT / "build/android/batch-000091-spliced.wasm").write_bytes(bytes(out))
        print("dry-run wrote build/android/batch-000091-spliced.wasm")
        return

    bak = BATCH_PATH.with_suffix(".wasm.pre-splice.bak")
    if not bak.exists():
        bak.write_bytes(data)
    BATCH_PATH.write_bytes(bytes(out))

    # dispatch manifest: batch entry + totals (targeted text edits)
    txt = DISPATCH_PATH.read_text()
    m = re.search(r'(batch-000091\.wasm".*?"functions": )1024(.*?"bytes": )\d+', txt, re.S)
    assert m, "dispatch batch entry not found"
    txt = txt[:m.start()] + m.group(1) + str(total) + m.group(2) + str(len(out)) + txt[m.end():]
    txt, n1 = re.subn(r'"translatedFunctions": 853955', '"translatedFunctions": 853958', txt, count=1)
    txt, n2 = re.subn(r'"skippedFunctions": 9295', '"skippedFunctions": 9292', txt, count=1)
    assert n1 and n2
    DISPATCH_PATH.write_text(txt)

    rtxt = RUNTIME_PATH.read_text()
    rtxt, n1 = re.subn(r'"translatedFunctions": 853955', '"translatedFunctions": 853958', rtxt, count=1)
    rtxt, n2 = re.subn(r'"skippedFunctions": 9295', '"skippedFunctions": 9292', rtxt, count=1)
    print("runtime manifest totals updated:", bool(n1), bool(n2))
    if n1 and n2:
        RUNTIME_PATH.write_text(rtxt)
    print("applied splice into", BATCH_PATH)


if __name__ == "__main__":
    main()
