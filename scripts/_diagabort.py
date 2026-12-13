import re
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
entries = []
for m in pat.finditer(data):
    g = m.groups()
    entries.append({"name": g[0], "apk": g[1], "link": int(g[3], 16), "runtime": int(g[4], 16),
                    "size": int(g[5]), "failure": g[11] if g[10] != "null" else None})

def show(label, runtime):
    hits = [e for e in entries if e["runtime"] <= runtime < e["runtime"] + e["size"]]
    if hits:
        e = hits[0]
        print(f"{label} rt={hex(runtime)} -> {e['name']} [{e['apk'].split('/')[-1]}] start={hex(e['runtime'])} off=0x{runtime-e['runtime']:x} size={e['size']}")
    else:
        print(f"{label} rt={hex(runtime)} -> NO FUNCTION")

show("abort lr", 0x7015661df0)
show("abortmsg lr", 0x7015661dc0)
show("frame0", 0x7015660aa4)
show("frame1", 0x7015660f7c)
show("frame2", 0x701567c108)
show("frame3", 0x701567c0e4)
show("frame4", 0x7008ecdf24)
show("frame5", 0x7013702908)
show("frame6", 0x70133f2904)
show("frame7", 0x70133eeca4)
show("frame8", 0x7007ba063c)
show("224ac caller#1", 0x7013617338)
show("224ac caller#2+", 0x7013623144)
