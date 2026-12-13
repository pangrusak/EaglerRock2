import re, json
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
entries = []
for m in pat.finditer(data):
    g = m.groups()
    entries.append({"name": g[0], "apk": g[1], "link": int(g[3], 16), "runtime": int(g[4], 16),
                    "size": int(g[5]), "file": g[7] if g[6] != "null" else None,
                    "failure": g[11] if g[10] != "null" else None})
LIB = "lib/arm64-v8a/libminecraftpe.so"
es = sorted([e for e in entries if e["apk"] == LIB], key=lambda e: e["link"])

def show(va):
    print(f"--- VA {hex(va)} ---")
    for e in es:
        if e["link"] <= va < e["link"] + e["size"]:
            print(f"CONTAINING {e['name']} start={hex(e['link'])} off=0x{va-e['link']:x} size={e['size']} file={bool(e['file'])} fail={e['failure'][:150] if e['failure'] else None}")
            return
    prevs = [e for e in es if e["link"] + e["size"] <= va][-2:]
    nexts = [e for e in es if e["link"] >= va][:2]
    for e in prevs: print(f"prev {e['name']} start={hex(e['link'])} end={hex(e['link']+e['size'])} size={e['size']} file={bool(e['file'])}")
    for e in nexts: print(f"next {e['name']} start={hex(e['link'])} size={e['size']} file={bool(e['file'])} fail={e['failure'][:150] if e['failure'] else None}")
    if prevs and nexts:
        print(f"GAP {hex(prevs[-1]['link']+prevs[-1]['size'])} .. {hex(va)} .. {hex(nexts[0]['link'])} gapSize={nexts[0]['link']-(prevs[-1]['link']+prevs[-1]['size'])}")

for va in [0x74a1228, 0x74a2ce4, 0x74a2d10, 0x133c4ee8]:
    show(va)

m = json.load(open("build/android/payload/code/eaglerrock-dispatch-manifest.json"))
print("batch74", m["batches"][74])
print("batch793", m["batches"][793])
