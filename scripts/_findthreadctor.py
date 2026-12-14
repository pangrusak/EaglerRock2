import re
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"name": "(.*?threadC[12]Ev.*?)",')
for m in pat.finditer(data):
    print(m.group(1))
