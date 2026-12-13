import struct
from pathlib import Path
import capstone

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
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)

def disasm_range(start, size, label):
    print(f"\n=== {label} {hex(start)} size {hex(size)} ===")
    chunk = d[va2off(start): va2off(start) + size]
    for ins in md.disasm(chunk, start):
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")

disasm_range(0x13796f80, 0x34, "init1878")
disasm_range(0x137a118c, 0x58, "init1879")
disasm_range(0x137a4784, 0x94, "init1880")
disasm_range(0x137a8a70, 0x70, "init1881")
disasm_range(0x137b366c, 0x604, "init1882")
