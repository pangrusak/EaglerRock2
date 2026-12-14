import struct
from pathlib import Path
import capstone

d = Path("build/android/payload/lib/libc++_shared.so").read_bytes()
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1: segs.append((va, off, fsz, msz, fl))
    print(f"Segment: va=0x{va:x} off=0x{off:x} filesz=0x{fsz:x} flags={fl}")

def va2off(va):
    for v, o, f, m, fl in segs:
        if v <= va < v + m:
            if va < v + f:
                return o + (va - v)
            else:
                return None  # in BSS, not in file
    return -1

# Check both link and runtime addresses
for addr_name, addr in [("link 0x3df40", 0x3df40), ("runtime 0x701567bf40", 0x701567bf40)]:
    o = va2off(addr)
    print(f"{addr_name} -> file offset 0x{o:x}" if o is not None and o >= 0 else f"{addr_name} -> NOT FOUND (offset={o})")

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)

# Disassemble around link 0x3df40
s, sz = 0x3de00, 0x200
o = va2off(s)
if o is not None and o >= 0:
    print(f"\n--- Disassembly around link 0x{s:x} ---")
    for ins in md.disasm(d[o:o+sz], s):
        print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}")
