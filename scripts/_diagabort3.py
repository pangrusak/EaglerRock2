import re
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
entries = []
for m in pat.finditer(data):
    g = m.groups()
    entries.append({"name": g[0], "apk": g[1], "link": int(g[3], 16), "runtime": int(g[4], 16),
                    "size": int(g[5]), "file": g[7] if g[6] != "null" else None,
                    "failure": g[11] if g[10] != "null" else None})
for va in [0x70b1a2c, 0x70b1cec, 0x7bacb68, 0x7ba0728]:
    hits = [e for e in entries if e["link"] <= va < e["link"] + e["size"] and "minecraftpe" in e["apk"]]
    if hits:
        e = hits[0]
        print(f"{hex(va)} -> {e['name'][:120]} start={hex(e['link'])} off=0x{va-e['link']:x} size={e['size']} file={bool(e['file'])} fail={e['failure'][:140] if e['failure'] else None}")
    else:
        print(f"{hex(va)} -> NO FUNCTION (gap)")
