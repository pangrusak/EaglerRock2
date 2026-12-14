import re
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
# Search for _ZSt9terminatev
for m in re.finditer(r'"_ZSt9terminatev"', data):
    start = m.start()
    entry = data[start:start+200]
    lm = re.search(r'"linkAddress": "0x([0-9a-f]+)"', entry)
    rm = re.search(r'"runtimeAddress": "0x([0-9a-f]+)"', entry)
    if lm and rm:
        print('_ZSt9terminatev: link=', lm.group(1), 'rt=', rm.group(1))
