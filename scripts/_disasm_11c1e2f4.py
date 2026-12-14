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
md.detail = True

# Disassemble sub_11c1e2f4 head
s, sz = 0x11c1e2f4, 0x200
o = va2off(s)
if o is None:
    print(f"Link address 0x{s:x} not found")
else:
    print(f"--- Disassembling sub_11c1e2f4 head ---")
    for ins in md.disasm(d[o:o+sz], s):
        marker = ""
        if ins.mnemonic in ('bl', 'blr', 'ret', 'br', 'cbz', 'cbnz', 'tbz', 'tbnz'):
            marker = "  <-- CONTROL FLOW"
        print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}{marker}")
