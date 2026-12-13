#!/usr/bin/env python3
"""Surgically patch MOVI cmode=1110 lanes in already-translated wasm batches.

Old translator bug: cmode=1110 MOVI lane was byte-replicated for the U=1
(Dd/Vd.2d imm64) form instead of the per-bit 0xff byte-pattern, and
byte-pattern for the U=0 (Vd.8b/16b imm8) form instead of replication.
This rewrites only the i64.const lanes of the matching SIMD-immediate
store sequences inside batch code sections; all other sections/bodies are
preserved byte-for-byte. Alignment is guest-order vs wasm-candidate-order
within each batch.
"""
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PAYLOAD = ROOT / "build/android/payload"
MANIFEST = PAYLOAD / "code/eaglerrock-dispatch-manifest.json"
LIBS = {}
RT_MANIFEST = PAYLOAD / "code/eaglerrock-runtime-manifest.json"


def load_libs():
    if LIBS:
        return
    rt = json.loads(RT_MANIFEST.read_text())
    for lib in rt["libraries"]:
        bias = int(lib["loadBias"], 16)
        path = PAYLOAD / lib["packagedPath"]
        data = Path(path).read_bytes()
        # ELF64 PT_LOAD segments: (vaddr, offset, filesz)
        phoff, = struct.unpack_from("<Q", data, 0x20)
        phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
        segs = []
        for i in range(phnum):
            p_type, _flags, off, va, _pa, filesz = struct.unpack_from("<IIQQQQ", data, phoff + i * phentsize)[:6]
            if p_type == 1 and filesz:
                segs.append((va, off, filesz))
        LIBS[bias] = (path, data, segs, int(lib["runtimeStart"], 16), int(lib["runtimeEnd"], 16))


def va_to_off(segs, va):
    for vaddr, off, filesz in segs:
        if vaddr <= va < vaddr + filesz:
            return off + (va - vaddr)
    return None
VEC_BASE = 36 * 8  # VECTOR_REGISTER_BASE_OFFSET
_GUEST_CACHE = {}


def read_uleb(buf, pos):
    result = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        shift += 7
        if not (b & 0x80):
            return result, pos


def read_sleb(buf, pos):
    result = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        shift += 7
        if not (b & 0x80):
            if b & 0x40:
                result |= -(1 << shift)
            return result, pos


def enc_uleb(value):
    out = bytearray()
    while True:
        b = value & 0x7F
        value >>= 7
        if value:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def enc_sleb(value):
    out = bytearray()
    remaining = value
    while True:
        nxt = remaining & 0x7F
        remaining >>= 7  # arithmetic shift, matches Java >>
        more = not ((remaining == 0 and (nxt & 0x40) == 0) or (remaining == -1 and (nxt & 0x40) != 0))
        out.append((nxt | 0x80) if more else nxt)
        if not more:
            return bytes(out)


def pattern_of(imm8):
    lane = 0
    for bit in range(8):
        if (imm8 >> bit) & 1:
            lane |= 0xFF << (bit * 8)
    return lane


def replicate_of(imm8):
    return (imm8 & 0xFF) * 0x0101010101010101


def to_signed64(v):
    v &= (1 << 64) - 1
    return v - (1 << 64) if v >= (1 << 63) else v


def guest_movis(data, segs, va_start, va_end):
    """(old_lane_u64, new_lane_u64, is128) for affected cmode=1110 MOVIs, in address order."""
    out = []
    for vaddr, off0, filesz in segs:
        lo = max(va_start, vaddr)
        hi = min(va_end, vaddr + filesz)
        if hi <= lo:
            continue
        for va in range(lo, hi - 3, 4):
            (w,) = struct.unpack_from("<I", data, off0 + (va - vaddr))
            if (w & 0x1FF8FC00) != 0x0F00E400:
                continue
            imm8 = (((w >> 16) & 7) << 5) | ((w >> 5) & 31)
            if imm8 in (0, 0xFF):
                continue
            is128 = bool((w >> 30) & 1)
            if (w >> 29) & 1:  # U=1 imm64: old=replicate, new=pattern
                old, new = replicate_of(imm8), pattern_of(imm8)
            else:  # U=0 imm8 byte: old=pattern, new=replicate
                old, new = pattern_of(imm8), replicate_of(imm8)
            out.append((old, new, is128, va, imm8))
    return out


STORE_SUFFIX = bytes([0x21, 0x01, 0x20, 0x00, 0x41])  # local.set1; local.get0; i32.const
STORE_TAIL = bytes([0x6A, 0x20, 0x01, 0x37, 0x03, 0x00])  # i32.add; local.get1; i64.store align=3 off=0


def find_candidates(body):
    """SIMD-immediate const+store sequences: dicts with lane spans to patch."""
    cands = []
    n = len(body)
    i = 0
    while i < n:
        i = body.find(0x42, i)  # i64.const, C-speed scan
        if i < 0:
            break
        try:
            lane, p = read_sleb(body, i + 1)
            first_span = (i + 1, p)
            if body[p:p + 5] != STORE_SUFFIX:
                i += 1
                continue
            off1, p = read_sleb(body, p + 5)
            if body[p:p + 6] != STORE_TAIL:
                i += 1
                continue
            p += 6
            if p >= n or body[p] != 0x42:
                i += 1
                continue
            lane2_start = p
            lane2, p = read_sleb(body, p + 1)
            if body[p:p + 5] != STORE_SUFFIX:
                i += 1
                continue
            off2, p = read_sleb(body, p + 5)
            if body[p:p + 6] != STORE_TAIL:
                i += 1
                continue
        except IndexError:
            break
        dest_ok = (off1 - VEC_BASE) % 16 == 0 and 0 <= (off1 - VEC_BASE) // 16 < 32
        if not dest_ok or off2 != off1 + 8:
            i += 1
            continue
        is128 = (lane2 & (1 << 64) - 1) == (lane & (1 << 64) - 1)
        is64 = lane2 == 0 and lane != 0
        cands.append({
            "lane": lane & (1 << 64) - 1,
            "span1": first_span,
            "span2": (lane2_start + 1, p - 6 - (len(STORE_SUFFIX) + len(STORE_TAIL)) + len(STORE_SUFFIX) + len(STORE_TAIL)) if False else None,
            "lane2_span": None,
            "is128": is128,
            "is64form": is64,
            "start": i,
            "end": p + 6,
            "lane2": lane2 & (1 << 64) - 1,
            "lane2_pos": lane2_start,
        })
        # recompute exact second-lane span robustly below in patch step via re-parse
        i = p + 6
    return cands


def parse_second_span(body, cand):
    # re-walk from lane2_pos to get exact sleb end
    lane2, p = read_sleb(body, cand["lane2_pos"] + 1)
    return (cand["lane2_pos"] + 1, p)


def parse_sections(data):
    assert data[:4] == b"\x00asm", "not wasm"
    pos = 8
    sections = []
    while pos < len(data):
        sid = data[pos]
        size, p = read_uleb(data, pos + 1)
        sections.append((sid, pos, p, p + size))
        pos = p + size
    return sections


def patch_batch(batch_idx, manifest, apply):
    info = manifest["batches"][batch_idx]
    start = int(info["start"], 16)
    end = int(info["end"], 16)
    # choose library whose runtime range contains this batch
    load_libs()
    chosen = None
    for bias, (path, gdata, segs, rstart, rend) in LIBS.items():
        if rstart <= start < rend:
            chosen = (bias, path, gdata, segs)
            break
    if chosen is None:
        return {"batch": batch_idx, "skipped": "no lib mapping"}
    lib_bias, lib, guest, segs = chosen
    va_start, va_end = start - lib_bias, end - lib_bias
    expected = guest_movis(guest, segs, va_start, va_end)

    wasm_path = PAYLOAD / "code" / info["file"]
    data = wasm_path.read_bytes()
    sections = parse_sections(data)
    code_sec = [s for s in sections if s[0] == 10]
    assert len(code_sec) == 1, f"batch {batch_idx}: {len(code_sec)} code sections"
    _, _sec_start, pay_start, pay_end = code_sec[0]
    payload = data[pay_start:pay_end]
    count, p = read_uleb(payload, 0)
    bodies = []
    for _ in range(count):
        size, p = read_uleb(payload, p)
        bodies.append(bytearray(payload[p:p + size]))
        p += size

    exp_i = 0
    patched = 0
    cand_total = 0
    per_body = []
    for bi, body in enumerate(bodies):
        cands = find_candidates(bytes(body))
        cand_total += len(cands)
        edits = []  # (start,end,new_bytes) in body coords
        for cand in cands:
            # Look ahead a few expected MOVIs: some guest words matching the
            # cmode=1110 mask were emitted by the old translator through a
            # different path and have no candidate; strict in-order matching
            # would stall on them and miss every later real patch in the batch.
            hit = None
            for look in range(exp_i, min(len(expected), exp_i + 5)):
                old, new, is128, va, imm8 = expected[look]
                form_ok = cand["is128"] if is128 else cand["is64form"]
                if cand["lane"] == old and form_ok:
                    hit = look
                    break
            if hit is None:
                continue
            old, new, is128, va, imm8 = expected[hit]
            s, e = cand["span1"]
            edits.append((s, e, enc_sleb(to_signed64(new))))
            if is128:
                s2, e2 = parse_second_span(bytes(body), cand)
                edits.append((s2, e2, enc_sleb(to_signed64(new))))
            patched += 1
            exp_i = hit + 1
        per_body.append(edits)
        if edits and apply:
            new_body = bytes(body)
            for s, e, nb in sorted(edits, key=lambda x: -x[0]):
                new_body = new_body[:s] + nb + new_body[e:]
            bodies[bi] = bytearray(new_body)

    stats = {
        "batch": batch_idx,
        "file": info["file"],
        "guest_expected": len(expected),
        "guest_matched": exp_i,
        "candidates": cand_total,
        "patched": patched,
        "unmatched_guest": [hex(x[3]) for x in expected[exp_i:exp_i + 10]],
    }
    if apply and patched:
        bak = wasm_path.with_suffix(".wasm.bak")
        if not bak.exists():
            bak.write_bytes(data)
        new_payload = bytearray(enc_uleb(count))
        for body in bodies:
            new_payload += enc_uleb(len(body)) + body
        # reassemble: prefix up to code section id, new section, suffix after old section
        sid_pos = code_sec[0][1]
        out = bytearray(data[:sid_pos])
        out.append(10)
        out += enc_uleb(len(new_payload))
        out += new_payload
        out += data[pay_end:]
        wasm_path.write_bytes(bytes(out))
        stats["bytes_before"] = len(data)
        stats["bytes_after"] = len(out)
    return stats


def main():
    apply = "--apply" in sys.argv
    only = None
    range_arg = None
    for a in sys.argv:
        if a.startswith("--batch="):
            only = int(a.split("=")[1])
        elif a.startswith("--range="):
            lo, hi = a.split("=")[1].split(":")
            range_arg = (int(lo), int(hi))
    manifest = json.loads(MANIFEST.read_text())
    if only is not None:
        idxs = [only]
    elif range_arg is not None:
        idxs = range(range_arg[0], range_arg[1] + 1)
    else:
        idxs = range(len(manifest["batches"]))
    tot_patched = tot_expected = tot_matched = 0
    for idx in idxs:
        st = patch_batch(idx, manifest, apply)
        if "skipped" in st:
            continue
        tot_patched += st["patched"]
        tot_expected += st["guest_expected"]
        tot_matched += st["guest_matched"]
        if st["guest_expected"] or st["patched"]:
            print(st, flush=True)
    print(f"TOTAL patched={tot_patched} matched={tot_matched} expected={tot_expected} apply={apply}")


if __name__ == "__main__":
    main()
