import struct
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
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
for s, sz, label in [(0xf408e64, 0x3c, "wrapper"), (0xf4943ac, 0x5ac, "caller")]:
    print(f"--- {label} {hex(s)} ---")
    o = va2off(s)
    for ins in md.disasm(d[o:o+sz], s):
        print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}")
