import struct
from pathlib import Path

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
for target, label in [(0x133c5e98, "setter"), (0x133c5ea4, "trapfn"), (0x133c6224, "getter")]:
    for form, val in [("runtimeVA", target + 0x7000000000), ("linkVA", target)]:
        pat = struct.pack("<Q", val)
        idx = 0
        hits = []
        while True:
            j = d.find(pat, idx)
            if j < 0:
                break
            hits.append(j)
            idx = j + 1
            if len(hits) >= 8:
                break
        print(label, form, hex(val), "hits(fileoff):", [hex(h) for h in hits[:8]])

# vtable at link 0x13ff11e0: dump qwords around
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
o = va2off(0x13ff11e0)
print("\nvtable 0x13ff11e0 qwords:")
for k in range(10):
    val, = struct.unpack_from("<Q", d, o + k * 8)
    print(f"  +{k*8:#x}: {hex(val)}")
