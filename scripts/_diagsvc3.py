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
sites = [0x74a1378, 0x74a13e0]
# find all mov x8,#0x84 followed by svc
for v, o, f in segs:
    chunk = d[o:o+f]
    words = struct.unpack_from(f"<{len(chunk)//4}I", chunk, 0)
    for i, w in enumerate(words):
        if w == 0xd4000001 and i > 0:
            prev = next(md.disasm(struct.pack("<I", words[i-1]), v+(i-1)*4), None)
            if prev and prev.mnemonic == "mov" and prev.op_str.replace(" ", "") in ("x8,#0x84", "x8,#132"):
                sites.append(v + i*4)
sites = sorted(set(sites))
print("132 sites:", [hex(s) for s in sites])
for va in sites:
    start = va - 16*4
    chunk = d[va2off(start):va2off(start)+19*4]
    print(f"=== svc132 at {hex(va)} ===")
    for ins in md.disasm(chunk, start):
        mark = " <-- SVC132" if ins.address == va else ""
        print(f"  {ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}{mark}")
