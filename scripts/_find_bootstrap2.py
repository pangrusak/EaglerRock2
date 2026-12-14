import re
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)"')
for m in pat.finditer(data):
    g = m.groups()
    if 'bootstrap' in g[0].lower() or 'Bootstrap' in g[0]:
        print(g[0], 'link=', g[3], 'rt=', g[4])
