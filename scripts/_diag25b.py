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
        if s <= addr < s + sz: return f"{n} start={hex(s)} size={hex(sz)} file={f} failure={fail} (+0x{addr-s:x})"
    return "?"
for a in (0x129a0e0c, 0x129a1004, 0x1297a9b4):
    print(hex(a), "->", containing(a))
for s, sz, n, f, fail in funcs:
    if 0x129a0d00 <= s <= 0x129a1200 or 0x1297a900 <= s <= 0x1297ac00:
        print(hex(s), "size", hex(sz), n, "fail", fail)

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
def dis(start, end, label):
    print(f"--- {label} {hex(start)}..{hex(end)} ---")
    o = va2off(start)
    for ins in md.disasm(d[o:o + (end-start)], start):
        print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}")
dis(0x129a0e0c, 0x129a0e6c, "sub_129a0e0c-head")
dis(0x129a1004, 0x129a10a4, "final-129a1004-head")
s, sz, n, f, fail = [x for x in funcs if x[0] == 0x1297a9b4][0]
dis(s, s + sz, "sub_1297a9b4")
