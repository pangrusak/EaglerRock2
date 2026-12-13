import re
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
for va in ["136224ac", "7ba0594", "1361715c", "1361a9ac"]:
    m = re.search(r'\{[^{}]*"linkAddress": "0x' + va + r'"[^{}]*\}', data)
    print(va, "->", (m.group(0)[:350] if m else "NOT FOUND"))
