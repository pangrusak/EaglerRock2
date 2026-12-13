import struct, re
from pathlib import Path

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1 and fsz:
        segs.append((va, off, fsz))
def va2off(va):
    for v, o, f in segs:
        if v <= va < v + f:
            return o + (va - v)

for va in [0x1efad9b, 0x1f87504]:
    o = va2off(va)
    print(hex(va), repr(d[o:o+120].split(b"\0")[0]) if o else None)

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
for m in pat.finditer(data):
    g = m.groups()
    link = int(g[3], 16)
    for va in [0x13831d80, 0x137c0440, 0x70b19bc]:
        if link <= va < link + int(g[5]):
            print(hex(va), "->", g[0][:140], "start", hex(link))
