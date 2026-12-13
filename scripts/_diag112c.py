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

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
start, end = 0x128958, 0x128a84
chunk = d[va2off(start):va2off(end)]
for ins in md.disasm(chunk, start):
    mark = " <-- STALL PC" if ins.address == 0x1289e8 else ""
    print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}{mark}")
print("bytes after last ins:", chunk[va2off(start):][:0])
# also sub_128928 (prev func) disasm tail
print("--- sub_128928 ---")
chunk2 = d[va2off(0x128928):va2off(0x128958)]
for ins in md.disasm(chunk2, 0x128928):
    print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")
print("--- sub_124ad0 (lr site) ---")
chunk3 = d[va2off(0x124ad0):va2off(0x124ad0)+248]
for ins in md.disasm(chunk3, 0x124ad0):
    print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")
