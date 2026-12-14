import re, bisect
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
pat = re.compile(r'"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)")')
funcs={}
for m in pat.finditer(data):
    g=m.groups()
    if g[2]!='libminecraftpe.so': continue
    s=int(g[3],16)
    funcs[s]=(g[0],int(g[5]),g[6],g[9])
starts=sorted(funcs.keys())
def containing(addr):
    i=bisect.bisect_right(starts,addr)-1
    if i>=0:
        s=starts[i]
        sz=funcs[s][1]
        if s<=addr<s+sz:
            return funcs[s]
    return None
for a in (0x136cff70,):
    r=containing(a)
    print(hex(a),'->',r)
