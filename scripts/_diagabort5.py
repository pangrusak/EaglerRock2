import re
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
for m in pat.finditer(data):
    g = m.groups()
    link = int(g[3], 16)
    if link <= 0x70b1a24 < link + int(g[5]):
        print(hex(0x70b1a24), "->", g[0][:100], "start", hex(link), "size", g[5])
    if link <= 0x70b19bc < link + int(g[5]):
        print(hex(0x70b19bc), "->", g[0][:100], "start", hex(link), "size", g[5])
