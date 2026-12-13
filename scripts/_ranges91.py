import re, sys
sys.path.insert(0, "scripts")
import _patchmovi as P
from pathlib import Path

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
entries = []
for m in pat.finditer(data):
    name, apk, linker, link, runtime, size, filev, fileq, ic, ifunc, failv, failq = m.groups()
    entries.append({
        "name": name, "link": int(link, 16), "runtime": int(runtime, 16),
        "size": int(size), "file": fileq if filev != "null" else None,
        "failure": failq if failv != "null" else None,
    })
print("parsed entries", len(entries))
succ = [e for e in entries if e["file"] is not None and e["failure"] is None]
succ.sort(key=lambda e: e["runtime"])
print("successes", len(succ))
sl = succ[91*1024:92*1024]
print("slice len", len(sl), "start", hex(sl[0]["runtime"]), "end", hex(sl[-1]["runtime"] + sl[-1]["size"]))
# check gaps vs neighbors of targets
targets = {0x70079809dc, 0x7007980e60, 0x7007981a78}
for t in sorted(targets):
    prevs = [e for e in sl if e["runtime"] < t]
    nexts = [e for e in sl if e["runtime"] > t]
    print(hex(t), "prev", prevs[-1]["name"], hex(prevs[-1]["runtime"]), "+size", hex(prevs[-1]["runtime"]+prevs[-1]["size"]),
          "next", nexts[0]["name"], hex(nexts[0]["runtime"]))

# load batch bodies
bdata = Path("build/android/payload/code/wasm/wasm-batches/batch-000091.wasm").read_bytes()
secs = P.parse_sections(bdata)
code = [s for s in secs if s[0] == 10][0]
payload = bdata[code[2]:code[3]]
count, p = P.read_uleb(payload, 0)
bodies = []
for _ in range(count):
    sz, p = P.read_uleb(payload, p)
    bodies.append(payload[p:p+sz]); p += sz
print("batch bodies", count)

def standalone_body(rel):
    d = Path("build/android/translated", rel).read_bytes()
    ss = P.parse_sections(d)
    c = [s for s in ss if s[0] == 10][0]
    pl = d[c[2]:c[3]]
    _n, pp = P.read_uleb(pl, 0)
    sz, pp = P.read_uleb(pl, pp)
    return pl[pp:pp+sz], d, bdata

sec1_b = bdata[[s for s in secs if s[0]==1][0][2]:[s for s in secs if s[0]==1][0][3]]
sec2_b = bdata[[s for s in secs if s[0]==2][0][2]:[s for s in secs if s[0]==2][0][3]]

for va, fname in [(0x70079809b8, "0x79809b8-OSSL_PARAM_construct_uint.wasm"),
                  (0x70079809d8, "0x79809d8-OSSL_PARAM_get_long.wasm")]:
    idx = next(i for i, e in enumerate(sl) if e["runtime"] == va)
    body, sd, _ = standalone_body("000-libminecraftpe.so/wasm/" + fname)
    ssecs = P.parse_sections(sd)
    sec1_s = sd[[s for s in ssecs if s[0]==1][0][2]:[s for s in ssecs if s[0]==1][0][3]]
    sec2_s = sd[[s for s in ssecs if s[0]==2][0][2]:[s for s in ssecs if s[0]==2][0][3]]
    print(fname, "idx", idx, "body equal:", body == bodies[idx], "len", len(body), len(bodies[idx]),
          "type sec equal:", sec1_s == sec1_b, "import sec equal:", sec2_s == sec2_b)
    if body != bodies[idx]:
        # find first diff
        for i in range(min(len(body), len(bodies[idx]))):
            if body[i] != bodies[idx][i]:
                print("  first diff at", i, body[i:i+8].hex(), bodies[idx][i:i+8].hex())
                break

# also check staged type/import sections
for f in ["OSSL_PARAM_get_int64.wasm", "OSSL_PARAM_get_uint64.wasm", "OSSL_PARAM_get_double.wasm"]:
    sd = Path("build/android/repair-stage", f).read_bytes()
    ssecs = P.parse_sections(sd)
    sec1_s = sd[[s for s in ssecs if s[0]==1][0][2]:[s for s in ssecs if s[0]==1][0][3]]
    sec2_s = sd[[s for s in ssecs if s[0]==2][0][2]:[s for s in ssecs if s[0]==2][0][3]]
    print(f, "type/import equal to batch:", sec1_s == sec1_b, sec2_s == sec2_b)
