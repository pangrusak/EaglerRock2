import struct
from pathlib import Path
import capstone

# Search libc++_shared.so for the abort caller at lr=0x7015661df0
d = Path("build/android/payload/lib/libc++_shared.so").read_bytes()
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

# Find what function contains the bl to abort at return address 0x7015661df0
# The bl abort is at 0x7015661dec, so the function containing it is the abort caller
target = 0x7015661dec
o = va2off(target)
if o is None:
    print(f"0x{target:x} not found in libc++_shared.so")
else:
    md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
    # Disassemble a range around the target
    start = target & ~0xfff
    end = start + 0x1000
    o2 = va2off(start)
    if o2 is None:
        print("start not found")
    else:
        for ins in md.disasm(d[o2:o2+0x200], start):
            if ins.address >= target - 16 and ins.address <= target + 16:
                print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}")
