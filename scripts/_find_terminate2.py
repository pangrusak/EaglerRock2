import re, bisect
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+)')
targets = [0x7015660aa4, 0x7015660abc]
for target_rt in targets:
    found = []
    for m in pat.finditer(data):
        g = m.groups()
        rt = int(g[4], 16)
        sz = int(g[5])
        if rt <= target_rt < rt + sz:
            found.append((g[0], g[2], hex(rt), hex(sz), hex(target_rt - rt)))
    if found:
        for f in found:
            print(f"0x{target_rt:x}: {f}")
    else:
        print(f"0x{target_rt:x}: NOT FOUND")
