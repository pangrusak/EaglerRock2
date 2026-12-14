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

# The throw happens at lr=0x7007f499d0, so the function is sub_7f499d0
# The throw instruction (bl __cxa_throw) is at lr-4 = 0x7007f499cc
s, sz = 0x7f49900, 0x200
o = va2off(s)
if o is None:
    print(f"Link address 0x{s:x} not found")
else:
    print(f"--- Disassembling sub_7f499d0 area ---")
    for ins in md.disasm(d[o:o+sz], s):
        op_str = ins.op_str
        # Highlight __cxa_throw calls and regex-related code
        marker = ""
        if "cxa_throw" in op_str or "0xd9" in op_str:
            marker = "  <-- possible bl"
        print(f"{ins.address:x}: {ins.mnemonic}\t{op_str}{marker}")
