import struct
from pathlib import Path
import capstone

libs = [
    "build/android/payload/lib/libc++_shared.so",
    "build/android/payload/lib/libminecraftpe.so",
]

target = 0x7015661dec  # bl abort instruction
target_link = target - 0x7000000000

for lib in libs:
    d = Path(lib).read_bytes()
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
    
    o = va2off(target_link)
    if o is not None:
        md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
        # Find function start by scanning backwards for a function boundary
        # Just disassemble around the target
        start = target_link & ~0xfff
        o2 = va2off(start)
        if o2 is not None:
            print(f"=== {lib} ===")
            for ins in md.disasm(d[o2:o2+0x400], start):
                if ins.address >= target_link - 32 and ins.address <= target_link + 32:
                    print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}")
