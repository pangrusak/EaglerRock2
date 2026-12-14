import re
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"name": "__cxa_throw",')
for m in pat.finditer(data):
    # Find the full entry
    start = m.start()
    # Find linkAddress and runtimeAddress
    entry = data[start:start+300]
    link_match = re.search(r'"linkAddress": "0x([0-9a-f]+)"', entry)
    rt_match = re.search(r'"runtimeAddress": "0x([0-9a-f]+)"', entry)
    if link_match and rt_match:
        print('__cxa_throw link=', link_match.group(1), 'rt=', rt_match.group(1))
