import re, bisect
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+)')
target_rt = 0x7007ba5e48
found = []
for m in pat.finditer(data):
    g = m.groups()
    rt = int(g[4], 16)
    sz = int(g[5])
    if rt <= target_rt < rt + sz:
        found.append((g[0], g[2], hex(rt), hex(sz), hex(target_rt - rt)))

for f in found:
    print(f)

if not found:
    print(f"0x{target_rt:x} not found in any function range")
    all_rts = []
    for m in pat.finditer(data):
        g = m.groups()
        rt = int(g[4], 16)
        all_rts.append((rt, g[0], g[2]))
    all_rts.sort()
    rts = [x[0] for x in all_rts]
    import bisect
    i = bisect.bisect_right(rts, target_rt) - 1
    if i >= 0:
        print(f"Closest before: {all_rts[i]}")
    if i + 1 < len(all_rts):
        print(f"Closest after: {all_rts[i+1]}")
