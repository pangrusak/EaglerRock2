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
def dis(va, size, label):
    print(f"--- {label} {hex(va)} size {size} ---")
    chunk = d[va2off(va):va2off(va)+size]
    for ins in md.disasm(chunk, va):
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")

dis(0x70b1a00, 0x2c, "prev func tail")
dis(0x70b1a2c, 44, "cpuinfo_get_cores")
dis(0x70b1cec, 44, "cpuinfo_get_uarchs_count")
# sub_7bac584 around +0x5e4 (0x7bacb68)
dis(0x7bacb40, 0x60, "sub_7bac584 call site")
