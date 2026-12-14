import re, bisect
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"linkAddress": "0x([0-9a-f]+)".*?"size": (\d+),.*?"name": "(.*?)"', re.S)
funcs=[]
for m in pat.finditer(data):
    s=int(m.group(1),16); sz=int(m.group(2)); n=m.group(3)
    funcs.append((s,sz,n))
funcs.sort()
starts=[f[0] for f in funcs]
def containing(addr):
    i=bisect.bisect_right(starts,addr)-1
    if i>=0:
        s,sz,n=funcs[i]
        if s<=addr<s+sz:
            return n,hex(s),hex(sz),hex(addr-s)
    return None
for a in (0x7013636a38, 0x70136eef6c):
    print(hex(a),'->',containing(a))
