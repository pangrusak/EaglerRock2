import re
import json
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
out = []
rows = []
for m in pat.finditer(data):
    g = m.groups()
    fail = g[11] if g[10] != "null" else None
    if fail and "0xd4000001" in fail:
        idx = len(rows)
        stage = f"svc{idx:03d}.wasm"
        out.append(f"{g[1]}\t{g[0]}\t0x{g[3]}\t{g[5]}\t{stage}")
        rows.append({"name": g[0], "apkEntry": g[1], "link": int(g[3], 16), "size": int(g[5]), "stage": stage})
open("build/android/repair-svc-list.tsv", "w").write("\n".join(out) + "\n")
json.dump(rows, open("build/android/repair-svc-rows.json", "w"), indent=1)
print("functions:", len(rows))
