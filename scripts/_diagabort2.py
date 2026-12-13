import struct
from pathlib import Path
import capstone

d = Path("build/android/payload/lib/libc++_shared.so").read_bytes()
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
    return None

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
def dis(va, size, label):
    print(f"--- {label} {hex(va)} size {size} ---")
    chunk = d[va2off(va):va2off(va)+size]
    for ins in md.disasm(chunk, va):
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")

dis(0x9dcec, 260, "sub_9dcec")
dis(0x9ddf0, 76, "sub_9ddf0")
dis(0x9cf6c, 48, "sub_9cf6c")
dis(0xb80e4, 36, "sub_b80e4")
dis(0xb80c8, 0x60, "around __cxa_get_exception_ptr")
