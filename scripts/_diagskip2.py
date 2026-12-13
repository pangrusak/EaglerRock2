import re, glob
for path in glob.glob("build/android/translated/*/image-manifest.json"):
    with open(path, "rb") as f:
        data = f.read()
    for pat in [rb'"address": "0x70156ec9e8"', rb"112c9e8"]:
        m = re.search(pat, data)
        if m:
            print(path, pat, data[max(0, m.start()-200):m.start()+300].decode(errors="replace"))
            break
# wasm-functions-manifest failures sample
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read()
for pat in [rb"112c9e8", rb"156ec9e8"]:
    m = re.search(pat, data)
    print(pat, bool(m))
    if m:
        print(data[max(0, m.start()-200):m.start()+500].decode(errors="replace"))
# count failures by unsupported encoding word
from collections import Counter
c = Counter(re.findall(rb"encoding=0x([0-9a-f]+)\)", data))
print("distinct .word failures", len(c), "total", sum(c.values()))
print(c.most_common(15))
