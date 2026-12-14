import re, bisect
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)")')
funcs=[]
for m in pat.finditer(data):
    g=m.groups()
    rt=int(g[4],16); sz=int(g[5]); n=g[0]; f=g[6]; fail=g[9]
    funcs.append((rt,sz,n,f,fail))
funcs.sort()
starts=[f[0] for f in funcs]
def containing(addr):
    i=bisect.bisect_right(starts,addr)-1
    if i>=0:
        s,sz,n,f,fail=funcs[i]
        if s<=addr<s+sz:
            return n,hex(s),hex(sz),hex(addr-s),'fail='+str(fail)
    return None
for a in (0x700985330c, 0x700982fd8c, 0x7007bbbae0):
    print(hex(a),'->',containing(a))
