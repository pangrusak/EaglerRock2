import struct, re, bisect
from pathlib import Path
import capstone

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
funcs = []
for m in pat.finditer(data):
    g = m.groups()
    if g[2] != "libminecraftpe.so":
        continue
    funcs.append((int(g[3], 16), int(g[5]), g[0]))
funcs.sort()
starts = [f[0] for f in funcs]
def containing(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0:
        s, sz, n = funcs[i]
        if s <= addr < s + sz:
            return f"{n} (+{addr-s:#x}, start {hex(s)})"
    return "?"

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

def disasm_range(start, size, label):
    print(f"\n=== {label} {hex(start)} size {hex(size)} : {containing(start)} ===")
    chunk = d[va2off(start): va2off(start) + size]
    for ins in md.disasm(chunk, start):
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")

disasm_range(0x133c6224, 0x120, "getter sub_133c6224")

for target, label in [(0x133c5e98, "setter"), (0x133c5ea4, "trap fn")]:
    print(f"\n=== BL callers of {label} {hex(target)} ===")
    for va, off, fsz in [(v, o, f) for (v, o, f) in segs if v < 0x14000000]:
        words = struct.unpack_from(f"<{fsz//4}I", d, off)
        for idx, w in enumerate(words):
            if (w & 0x7C000000) == 0x94000000:
                imm = w & 0x3FFFFFF
                if imm & 0x2000000:
                    imm -= 0x4000000
                pc = va + idx * 4
                if pc + imm * 4 == target:
                    print(f"{hex(pc)}: bl in {containing(pc)}")
