import struct
from pathlib import Path

d = Path("build/android/translated/006-libc___shared.so/relocated.so").read_bytes()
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
    raise ValueError(hex(va))

for va, size, out in [(0x128958, 0x90, "build/android/repair-stage/restore.bin"),
                      (0x1289e8, 0x9c, "build/android/repair-stage/save.bin")]:
    o = va2off(va)
    Path(out).write_bytes(d[o:o+size])
    print(out, size, "bytes at file off", hex(o))
