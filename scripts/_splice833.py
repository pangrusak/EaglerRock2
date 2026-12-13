#!/usr/bin/env python3
"""Splice undiscovered libc++_shared save/restore context functions
(VA 0x128958 restore, VA 0x1289e8 save) into payload batch-000833.

Batch 833 has helper bodies, so instead of inserting runs in sorted
position (which would shift helper indices and require remapping calls
in existing wrappers), the new run bodies are appended after the
existing helper bodies and before the regenerated dispatcher. The
dispatcher tree references functions by absolute index, so existing
indices stay valid and no body bytes change.
Dry-run proves dispatcher regen byte-matches for the old ranges first.
"""
import re
import sys
from pathlib import Path

sys.path.insert(0, "scripts")
import _patchmovi as P
import _splice91 as S

ROOT = Path(__file__).resolve().parent.parent
BATCH_PATH = ROOT / "build/android/payload/code/wasm/wasm-batches/batch-000833.wasm"
DISPATCH_PATH = ROOT / "build/android/payload/code/eaglerrock-dispatch-manifest.json"
RUNTIME_PATH = ROOT / "build/android/payload/code/eaglerrock-runtime-manifest.json"
BATCH_INDEX = 833
TARGETS = [
    ("sub_128958", 0x128958, 0x90, "sub_128958.wasm"),
    ("sub_1289e8", 0x1289e8, 0x9c, "sub_1289e8.wasm"),
]
LOAD_BIAS = 0x70155c4000


def load_slice():
    data = (ROOT / "build/android/translated/wasm-functions-manifest.json").read_bytes().decode(errors="replace")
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
    return succ[BATCH_INDEX * 1024:(BATCH_INDEX + 1) * 1024]


def main():
    apply = "--apply" in sys.argv
    data = BATCH_PATH.read_bytes()
    bodies = S.code_bodies(data)
    sl = load_slice()
    runs = len(sl)
    helpers = len(bodies) - runs - 1
    print("slice functions", runs, "batch bodies", len(bodies), "helpers", helpers)
    assert helpers >= 0
    old_ranges = [(e["runtime"], e["runtime"] + e["size"], i) for i, e in enumerate(sl)]
    regen_old = S.make_dispatcher_body(old_ranges)
    print("dispatcher regen matches:", regen_old == bodies[-1])
    assert regen_old == bodies[-1], "dispatcher port mismatch; aborting"

    type_sec = S.section_payload(data, 1)
    import_sec = S.section_payload(data, 2)

    existing = [(e["runtime"], e["runtime"] + e["size"]) for e in sl]
    new_entries = []
    for name, va, size, fname in TARGETS:
        staged = ROOT / "build/android/repair-stage" / fname
        sdata = staged.read_bytes()
        assert S.section_payload(sdata, 1) == type_sec, fname + " type mismatch"
        assert S.section_payload(sdata, 2) == import_sec, fname + " import mismatch"
        body = S.standalone_body(staged)
        runtime = LOAD_BIAS + va
        for s, e in existing:
            assert not (s <= runtime < e) and not (runtime <= s < runtime + size), \
                f"overlap with existing {hex(s)}"
        new_entries.append((runtime, runtime + size, body))
        print("append", name, hex(runtime), "size", size, "body bytes", len(body))

    # function indices: old runs [0,runs), old helpers [runs,runs+helpers),
    # new runs appended after helpers, dispatcher last.
    first_new_index = runs + helpers
    ranges = list(old_ranges)
    for i, (s, e, _b) in enumerate(new_entries):
        ranges.append((s, e, first_new_index + i))
    ranges_sorted = sorted(ranges, key=lambda r: r[0])
    # make_dispatcher_body expects ranges in sorted order with functionIndex fields
    dispatcher = S.make_dispatcher_body(ranges_sorted)

    new_bodies = bodies[:runs + helpers] + [b for _s, _e, b in new_entries] + [dispatcher]
    total_funcs = len(new_bodies)
    func_payload = P.enc_uleb(total_funcs) + b"\x00" * total_funcs
    export_payload = bytearray(P.enc_uleb(2))
    export_payload += P.enc_uleb(6) + b"memory" + b"\x02" + P.enc_uleb(0)
    export_payload += P.enc_uleb(3) + b"run" + b"\x00" + P.enc_uleb(total_funcs - 1)
    code_payload = bytearray(P.enc_uleb(total_funcs))
    for b in new_bodies:
        code_payload += P.enc_uleb(len(b)) + b

    def sec(sid, payload):
        return bytes([sid]) + P.enc_uleb(len(payload)) + payload

    out = bytearray(b"\x00asm\x01\x00\x00\x00")
    out += sec(1, type_sec)
    out += sec(2, import_sec)
    out += sec(3, bytes(func_payload))
    out += sec(7, bytes(export_payload))
    out += sec(10, bytes(code_payload))
    new_function_count = runs + len(new_entries)
    print("new size", len(out), "old size", len(data), "delta", len(out) - len(data),
          "functions", new_function_count, "apply", apply)
    if not apply:
        Path(ROOT / "build/android/batch-000833-spliced.wasm").write_bytes(bytes(out))
        print("dry-run wrote build/android/batch-000833-spliced.wasm")
        return

    bak = BATCH_PATH.with_suffix(".wasm.pre-splice.bak")
    if not bak.exists():
        bak.write_bytes(data)
    BATCH_PATH.write_bytes(bytes(out))

    txt = DISPATCH_PATH.read_text()
    m = re.search(r'(batch-000833\.wasm".*?"functions": )(\d+)(.*?"bytes": )\d+', txt, re.S)
    assert m, "dispatch batch entry not found"
    txt = txt[:m.start()] + m.group(1) + str(new_function_count) + m.group(3) + str(len(out)) + txt[m.end():]
    txt, n1 = re.subn(r'"translatedFunctions": 853958', '"translatedFunctions": 853960', txt, count=1)
    txt, n2 = re.subn(r'"skippedFunctions": 9292', '"skippedFunctions": 9290', txt, count=1)
    assert n1 and n2
    DISPATCH_PATH.write_text(txt)

    rtxt = RUNTIME_PATH.read_text()
    rtxt, n1 = re.subn(r'"translatedFunctions": 853958', '"translatedFunctions": 853960', rtxt, count=1)
    rtxt, n2 = re.subn(r'"skippedFunctions": 9292', '"skippedFunctions": 9290', rtxt, count=1)
    print("runtime manifest totals updated:", bool(n1), bool(n2))
    if n1 and n2:
        RUNTIME_PATH.write_text(rtxt)
    print("applied splice into", BATCH_PATH)


if __name__ == "__main__":
    main()
