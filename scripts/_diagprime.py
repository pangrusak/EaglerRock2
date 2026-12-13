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
            return f"{n} (+{addr-s:#x}, size {sz:#x}, start {hex(s)})"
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

for site in (0x137a1d08, 0x137a3a24, 0x133d7a48, 0x7ba08f8):
    print(hex(site), "in", containing(site))

def disasm_range(start, size, label):
    print(f"\n=== {label} {hex(start)} ===")
    chunk = d[va2off(start): va2off(start) + size]
    for ins in md.disasm(chunk, start):
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")

disasm_range(0x137a1cc0, 0x90, "call site lr=0x137a1d08")
disasm_range(0x137a39e0, 0x90, "call site lr=0x137a3a24")
disasm_range(0x133d7a00, 0x90, "call site lr=0x133d7a48")
