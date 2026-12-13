import re, struct
from pathlib import Path
import capstone

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
LIB = "lib/arm64-v8a/libc++_shared.so"
es = []
for m in pat.finditer(data):
    g = m.groups()
    if g[1] == LIB:
        es.append((int(g[3], 16), int(g[5]), g[0], g[7] if g[6] != "null" else None))
es.sort()
VA = 0x70156ec9e8 - 0x70155c4000
print("VA", hex(VA))
prev = [e for e in es if e[0] + e[1] <= VA][-3:]
nxt = [e for e in es if e[0] >= VA][:3]
for e in prev: print("prev", hex(e[0]), e[1], e[2], "end", hex(e[0]+e[1]), bool(e[3]))
print("gap start", hex(prev[-1][0] + prev[-1][1]) if prev else None)
for e in nxt: print("next", hex(e[0]), e[1], e[2], bool(e[3]))

p = Path("build/android/payload/lib/libc++_shared.so")
d = p.read_bytes()
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1:
        segs.append((va, off, fsz))
def va2off(va):
    for v, o, f in segs:
        if v <= va < v + f:
            return o + (va - v)
    return None

gap_start = prev[-1][0] + prev[-1][1]
off = va2off(gap_start)
print("gap_start off", hex(off) if off else None, "gap size to next", hex(nxt[0][0] - gap_start))
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
md.detail = False
chunk = d[off:off + (nxt[0][0] - gap_start)]
for ins in md.disasm(chunk, gap_start):
    print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")
    if ins.address > gap_start + 0x80:
        break
