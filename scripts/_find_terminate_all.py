import re, bisect
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+)')
# Find all functions that contain calls to std::terminate (0x9dcec in libc++)
# Look for functions with "terminate" in or near them
for m in pat.finditer(data):
    g = m.groups()
    name = g[0]
    if 'terminate' in name.lower() or 'abort' in name.lower():
        print(name, 'link=', g[3], 'rt=', g[4])
