#!/usr/bin/env python3
"""Splice repaired standalone modules (svc/Breakpad set) into their payload
batches. New run bodies are appended after each batch's existing helper
bodies (no existing indices change); the dispatcher tree is regenerated.
Dry-run verifies dispatcher regeneration byte-matches for every touched
batch before anything is written.
"""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, "scripts")
import _patchmovi as P
import _splice91 as S

ROOT = Path(__file__).resolve().parent.parent
PAYLOAD = ROOT / "build/android/payload/code"
DISPATCH_PATH = PAYLOAD / "eaglerrock-dispatch-manifest.json"
RUNTIME_PATH = PAYLOAD / "eaglerrock-runtime-manifest.json"
ROWS_PATH = ROOT / "build/android/repair-svc-rows.json"
STAGE = ROOT / "build/android/repair-stage"
LOAD_BIAS = 0x7000000000


def load_successes():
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
    return sorted((e for e in entries if e["file"] and e["failure"] is None),
                  key=lambda e: e["runtime"])


def sec(sid, payload):
    return bytes([sid]) + P.enc_uleb(len(payload)) + payload


def main():
    apply = "--apply" in sys.argv
    rows = json.load(open(ROWS_PATH))
    targets = []
    for r in rows:
        staged = STAGE / r["stage"]
        if not staged.exists():
            print("skip missing staged", r["stage"], r["name"])
            continue
        targets.append({**r, "runtime": LOAD_BIAS + r["link"], "staged": staged})
    print("targets", len(targets))

    dispatch = json.load(open(DISPATCH_PATH))
    batches = dispatch["batches"]
    succ = load_successes()
    # adjust success list conceptually: batches slices by functions counts in
    # the CURRENT dispatch manifest (after 91/833 splices, batch 91 has 1027
    # and batch 833 has 965). Rebuild slices from manifest counts, but ranges
    # must come from the original success order. Batch 91's extra 3 and batch
    # 833's extra 2 are inside those batches, so slice offsets after them
    # shift by cumulative extras. Compute slices directly from batch ranges:
    # assign each success to the batch whose [start,end) in the ORIGINAL
    # pre-splice manifest covered it. We approximate by walking succ in order
    # and consuming batch function counts, inserting the already-spliced
    # functions (known addresses) as placeholders with correct ranges.
    already = {
        0x70079809dc: 568, 0x7007980e60: 576, 0x7007981a78: 500,   # batch 91
        0x70156ec958: 0x90, 0x70156ec9e8: 0x9c,                    # batch 833
    }
    enriched = list(succ)
    for rt, sz in already.items():
        enriched.append({"name": f"spliced@{hex(rt)}", "runtime": rt, "size": sz,
                         "file": "spliced", "failure": None})
    enriched.sort(key=lambda e: e["runtime"])

    def batch_of(runtime):
        for i, b in enumerate(batches):
            if int(b["start"], 16) <= runtime < int(b["end"], 16):
                return i
        return None

    # slice ranges per batch from enriched successes using current counts
    slices = {}
    cursor = 0
    for i, b in enumerate(batches):
        n = b["functions"]
        slices[i] = enriched[cursor:cursor + n]
        cursor += n
    assert cursor == len(enriched), (cursor, len(enriched))

    by_batch = {}
    for t in targets:
        bi = batch_of(t["runtime"])
        assert bi is not None, f"no batch for {t['name']} {hex(t['runtime'])}"
        by_batch.setdefault(bi, []).append(t)

    planned = {}
    for bi, ts in sorted(by_batch.items()):
        b = batches[bi]
        path = PAYLOAD / "wasm" / "wasm-batches" / f"batch-{bi:06d}.wasm"
        data = path.read_bytes()
        bodies = S.code_bodies(data)
        sl = slices[bi]
        runs = len(sl)
        helpers = len(bodies) - runs - 1
        assert helpers >= 0, (bi, len(bodies), runs)
        assert sl[0]["runtime"] == int(b["start"], 16), (bi, hex(sl[0]["runtime"]), b["start"])
        assert sl[-1]["runtime"] + sl[-1]["size"] == int(b["end"], 16), bi
        old_ranges = [(e["runtime"], e["runtime"] + e["size"], i) if e["name"] != f"spliced@{hex(e['runtime'])}"
                      else (e["runtime"], e["runtime"] + e["size"], i)
                      for i, e in enumerate(sl)]
        # For batches 91/833 the inserted functions sit after helpers, so
        # their functionIndex in the current dispatcher is NOT their sorted
        # position. Those batches are untouched by this splice; assert that.
        assert bi not in (91, 833), f"batch {bi} already spliced; needs special ranges"
        regen_old = S.make_dispatcher_body(old_ranges)
        assert regen_old == bodies[-1], f"dispatcher regen mismatch batch {bi}"
        type_sec = S.section_payload(data, 1)
        import_sec = S.section_payload(data, 2)
        new_entries = []
        for t in ts:
            sdata = t["staged"].read_bytes()
            assert S.section_payload(sdata, 1) == type_sec, t["stage"] + " type mismatch"
            assert S.section_payload(sdata, 2) == import_sec, t["stage"] + " import mismatch"
            for e in sl:
                assert not (e["runtime"] <= t["runtime"] < e["runtime"] + e["size"]), \
                    f"overlap {t['name']} with {e['name']}"
            new_entries.append((t["runtime"], t["runtime"] + t["size"], S.standalone_body(t["staged"])))
        first_new = runs + helpers
        ranges = list(old_ranges) + [(s, e, first_new + k) for k, (s, e, _b) in enumerate(new_entries)]
        ranges_sorted = sorted(ranges, key=lambda r: r[0])
        dispatcher = S.make_dispatcher_body(ranges_sorted)
        new_bodies = bodies[:runs + helpers] + [b for _s, _e, b in new_entries] + [dispatcher]
        total_funcs = len(new_bodies)
        func_payload = P.enc_uleb(total_funcs) + b"\x00" * total_funcs
        export_payload = bytearray(P.enc_uleb(2))
        export_payload += P.enc_uleb(6) + b"memory" + b"\x02" + P.enc_uleb(0)
        export_payload += P.enc_uleb(3) + b"run" + b"\x00" + P.enc_uleb(total_funcs - 1)
        code_payload = bytearray(P.enc_uleb(total_funcs))
        for bb in new_bodies:
            code_payload += P.enc_uleb(len(bb)) + bb
        out = bytearray(b"\x00asm\x01\x00\x00\x00")
        out += sec(1, type_sec)
        out += sec(2, import_sec)
        out += sec(3, bytes(func_payload))
        out += sec(7, bytes(export_payload))
        out += sec(10, bytes(code_payload))
        planned[bi] = (path, data, bytes(out), runs + len(new_entries))
        print(f"batch {bi}: +{len(new_entries)} functions ({runs} -> {runs + len(new_entries)}), "
              f"helpers={helpers}, size {len(data)} -> {len(out)}")

    if not apply:
        print("dry-run OK; nothing written")
        return

    for bi, (path, data, out, _n) in planned.items():
        bak = path.with_suffix(".wasm.pre-splice.bak")
        if not bak.exists():
            bak.write_bytes(data)
        path.write_bytes(out)

    txt = DISPATCH_PATH.read_text()
    for bi, (_p, _d, out, newcount) in planned.items():
        fname = f"batch-{bi:06d}.wasm"
        m = re.search(r'(' + re.escape(fname) + r'".*?"functions": )(\d+)(.*?"bytes": )\d+', txt, re.S)
        assert m, fname
        txt = txt[:m.start()] + m.group(1) + str(newcount) + m.group(3) + str(len(out)) + txt[m.end():]
    n = len(targets)
    txt, n1 = re.subn(r'"translatedFunctions": 853960', f'"translatedFunctions": {853960 + n}', txt, count=1)
    txt, n2 = re.subn(r'"skippedFunctions": 9290', f'"skippedFunctions": {9290 - n}', txt, count=1)
    assert n1 and n2
    DISPATCH_PATH.write_text(txt)

    rtxt = RUNTIME_PATH.read_text()
    rtxt, n1 = re.subn(r'"translatedFunctions": 853960', f'"translatedFunctions": {853960 + n}', rtxt, count=1)
    rtxt, n2 = re.subn(r'"skippedFunctions": 9290', f'"skippedFunctions": {9290 - n}', rtxt, count=1)
    print("runtime totals:", bool(n1), bool(n2))
    if n1 and n2:
        RUNTIME_PATH.write_text(rtxt)
    print("applied", n, "functions across", len(planned), "batches")


if __name__ == "__main__":
    main()
