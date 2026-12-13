import sys
sys.path.insert(0, "scripts")
import _patchmovi as P
from pathlib import Path

def bodies_of(data):
    secs = P.parse_sections(data)
    out = {}
    for sid, start, ps, pe in secs:
        out.setdefault(sid, []).append(data[ps:pe])
    return secs, out

def code_bodies(payload):
    count, p = P.read_uleb(payload, 0)
    bodies = []
    for _ in range(count):
        size, p = P.read_uleb(payload, p)
        bodies.append(payload[p:p+size])
        p += size
    return count, bodies

def probe(path):
    data = Path(path).read_bytes()
    secs, byid = bodies_of(data)
    print(path, "size", len(data), "sections", [(s[0], s[3]-s[2]) for s in secs])
    if 3 in byid:
        fc, _ = P.read_uleb(byid[3][0], 0)
        print("  func count", fc)
    if 7 in byid:
        print("  export payload hex", byid[7][0].hex())
    if 10 in byid:
        cnt, bodies = code_bodies(byid[10][0])
        print("  code bodies", cnt, "first sizes", [len(b) for b in bodies[:3]], "last size", len(bodies[-1]))

for f in ["build/android/repair-stage/OSSL_PARAM_get_int64.wasm",
          "build/android/repair-stage/OSSL_PARAM_get_uint64.wasm",
          "build/android/repair-stage/OSSL_PARAM_get_double.wasm",
          "build/android/translated/000-libminecraftpe.so/wasm/0x79809b8-OSSL_PARAM_construct_uint.wasm",
          "build/android/translated/000-libminecraftpe.so/wasm/0x79809d8-OSSL_PARAM_get_long.wasm"]:
    probe(f)

probe("build/android/payload/code/wasm/wasm-batches/batch-000091.wasm")
