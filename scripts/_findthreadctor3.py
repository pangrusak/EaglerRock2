import re, json
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
# Search for all entries with 'thread' in mangled name
for m in re.finditer(r'"name": "(.*?)"', data):
    name = m.group(1)
    if 'thread' in name.lower() and ('C1' in name or 'C2' in name) and '__ndk' in name:
        # Get link address
        start = m.start()
        entry = data[start:start+200]
        link_match = re.search(r'"linkAddress": "0x([0-9a-f]+)"', entry)
        rt_match = re.search(r'"runtimeAddress": "0x([0-9a-f]+)"', entry)
        if link_match and rt_match:
            print(name, 'link=', link_match.group(1), 'rt=', rt_match.group(1))
