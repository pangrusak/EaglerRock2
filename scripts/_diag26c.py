import struct, re, bisect
from pathlib import Path
import capstone

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1: segs.append((va, off, fsz, msz, fl))
def va2off(va):
    for v, o, f, m, fl in segs:
        if v <= va < v + m: return o + (va - v) if va < v + f else None
    return -1

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
funcs = []
for m in pat.finditer(data):
    g = m.groups()
    if g[2] != "libminecraftpe.so": continue
    funcs.append((int(g[3], 16), int(g[5]), g[0], g[6], g[11]))
funcs.sort(); starts = [f[0] for f in funcs]
def containing(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0:
        s, sz, n, f, fail = funcs[i]
        if s <= addr < s + sz: return (s, sz, n, f, fail)
    return None
for a in (0x147ef1a0, 0x147ef26c, 0x136f7cf0, 0x142d81a8):
    c = containing(a)
    print(hex(a), "->", (c[2], hex(c[0]), hex(c[1]), c[4]) if c else "?")

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
def dis(start, end, label):
    print(f"--- {label} {hex(start)}..{hex(end)} ---")
    o = va2off(start)
    if o is None or o < 0: print("unmapped"); return
    for ins in md.disasm(d[o:o + (end-start)], start):
        print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}")

c = containing(0x147ef1a0)
if c: dis(c[0], c[0] + c[1], "func-at-147ef1a0")
dis(0x147ef240, 0x147ef2a0, "around-return-site-26c")
c2 = containing(0x136f7cf0)
if c2: dis(c2[0], c2[0] + c2[1], "func-at-136f7cf0-head")
