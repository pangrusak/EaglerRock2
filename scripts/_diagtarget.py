import re
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
for va in ["79809dc", "7980e60", "7981a78"]:
    m = re.search(r'\{[^{}]*"linkAddress": "0x' + va + r'"[^{}]*\}', data)
    print(va, "->", (m.group(0)[:400]) if m else "NOT FOUND")
