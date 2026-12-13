import re
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
entries = []
for m in pat.finditer(data):
    g = m.groups()
    entries.append({
        "name": g[0], "apkEntry": g[1], "link": int(g[3], 16), "runtime": int(g[4], 16),
        "size": int(g[5]), "file": g[7] if g[6] != "null" else None,
        "ic": int(g[8]), "failure": g[11] if g[10] != "null" else None,
    })

LIB = "lib/arm64-v8a/libc++_shared.so"
bias = 0x70155c4000
for va, label in [(0x112c9e8, "stalled pc"), (0xe8af0 - 0x4000 + 0x70155c4000 - 0x70155c4000, "dummy")]:
    pass

def find(rva):
    print(f"--- VA {hex(rva)} ---")
    for e in entries:
        if e["apkEntry"] == LIB and e["link"] <= rva < e["link"] + e["size"]:
            off = rva - e["link"]
            print(f"CONTAINING {e['name']} link={hex(e['link'])} size={e['size']} off=0x{off:x}"
                  f" file={e['file']} ic={e['ic']} failure={e['failure'][:220] if e['failure'] else None}")
    # also exact start
    for e in entries:
        if e["apkEntry"] == LIB and e["link"] == rva:
            print(f"EXACT {e['name']} size={e['size']} file={e['file']} failure={e['failure'][:220] if e['failure'] else None}")

find(0x112c9e8)
# lr=0x70156e8af0 -> VA
lr_va = 0x70156e8af0 - bias
print("lr VA", hex(lr_va))
find(lr_va)
# neighbors around pc in link order
lib_es = sorted([e for e in entries if e["apkEntry"] == LIB], key=lambda e: e["link"])
for i, e in enumerate(lib_es):
    if e["link"] <= 0x112c9e8 < e["link"] + e["size"]:
        for j in range(max(0, i-3), min(len(lib_es), i+4)):
            x = lib_es[j]
            print(j, x["name"], hex(x["link"]), x["size"], "file" if x["file"] else "NOFILE",
                  (x["failure"][:160] if x["failure"] else ""))
        break
