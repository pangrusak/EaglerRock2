import struct, re
from pathlib import Path
from collections import Counter
import capstone

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1 and fsz:
        segs.append((va, off, fsz))

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
counts = Counter()
examples = {}
for v, o, f in segs:
    chunk = d[o:o+f]
    words = struct.unpack_from(f"<{len(chunk)//4}I", chunk, 0)
    for i, w in enumerate(words):
        if w == 0xd4000001:
            va = v + i*4
            nr = None
            for j in range(i-1, max(i-14, -1), -1):
                ins = next(md.disasm(struct.pack("<I", words[j]), v + j*4), None)
                if ins and ins.mnemonic == "mov" and ins.op_str.startswith("x8,"):
                    try:
                        nr = int(ins.op_str.split(",")[1].strip().lstrip("#"), 0)
                    except ValueError:
                        nr = ins.op_str
                    break
            counts[nr] += 1
            examples.setdefault(nr, va)
print("svc number census:")
for nr, c in counts.most_common():
    print(f"  nr={nr} count={c} example VA={hex(examples[nr])}")

def va2off(va):
    for v, o, f in segs:
        if v <= va < v + f:
            return o + (va - v)
    return None

def dis(va, before=10):
    start = va - before*4
    chunk = d[va2off(start):va2off(start)+(before+2)*4]
    for ins in md.disasm(chunk, start):
        mark = " <-- SVC" if ins.address == va else ""
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}{mark}")

for nr in [132]:
    print(f"=== example for nr={nr} ===")
    dis(examples[nr])
