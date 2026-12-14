import struct
from pathlib import Path
import capstone
d = Path("build/android/payload/lib/libMallocRedirect.so").read_bytes()
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1:
        segs.append((va, off, fsz, msz, fl))
        print(f"LOAD va={hex(va)} off={hex(off)} filesz={hex(fsz)} flags={fl}")
def va2off(va):
    for v, o, f, m, fl in segs:
        if v <= va < v + m: return o + (va - v) if va < v + f else None
    return -1
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
for s, e in [(0x1b140, 0x1b2a0)]:
    o = va2off(s)
    print(f"--- {hex(s)}..{hex(e)} off={o} ---")
    for ins in md.disasm(d[o:o+(e-s)], s):
        print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}")
