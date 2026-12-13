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

dis(0x70b19bc, 112, "sub_70b19bc")
# resolve PLT stubs 0xd9ecf70 and 0xd9ce18c: adrp x16,page; ldr x17,[x16,#off]; br x17
for plt in (0xd9ecf70, 0xd9ce18c):
    dis(plt, 12, f"PLT {hex(plt)}")
# strings referenced
for va, off in [(0x1f87504, None)]:
    o = va2off(va)
    if o:
        raw = d[o:o+80].split(b"\0")[0]
        print(f"string at {hex(va)}: {raw!r}")
