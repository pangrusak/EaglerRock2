import json, sys
sys.path.insert(0, "scripts")
import _patchmovi as P
man = json.loads(P.MANIFEST.read_text())
for i in (736, 737, 750, 788, 800, 833):
    b = man["batches"][i]
    print(i, b["start"], b["end"], b["file"])
P.load_libs()
for bias, (path, data, segs, rs, re_) in P.LIBS.items():
    print(hex(bias), path.name, hex(rs), hex(re_))
# direct patch_batch dry for 800
print(P.patch_batch(800, man, False))
print(P.patch_batch(737, man, False))
