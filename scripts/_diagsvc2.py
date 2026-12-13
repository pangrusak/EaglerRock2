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
def dis(va, before=14, after=3):
    start = va - before*4
    chunk = d[va2off(start):va2off(start)+(before+after+1)*4]
    print(f"=== svc at {hex(va)} ===")
    for ins in md.disasm(chunk, start):
        mark = " <-- SVC" if ins.address == va else ""
        print(f"  {ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}{mark}")

dis(0x74a1abc)   # nr134
dis(0x74acca0)   # nr135
dis(0x74a1ea8)   # nr131
dis(0x74a1f5c)   # nr167
