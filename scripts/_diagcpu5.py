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
def exact(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0 and funcs[i][0] == addr:
        return f"{funcs[i][2]} (size {funcs[i][1]:#x})"
    return containing(addr)

for a in (0x7baaf34, 0x7bacb64, 0x7bacb68, 0x7ba0724, 0x7ba0728):
    print(hex(a), "in", containing(a))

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
    print(f"\n=== {label} {hex(start)} size {size:#x} : {exact(start)} ===")
    chunk = d[va2off(start): va2off(start) + size]
    for ins in md.disasm(chunk, start):
        extra = ""
        if ins.mnemonic in ("bl", "b"):
            m2 = re.search(r"#(0x[0-9a-f]+)", ins.op_str)
            if m2:
                extra = "  ; -> " + exact(int(m2.group(1), 16))
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}{extra}")

disasm_range(0x70ba60c, 0x114, "file helper A (kernel_max)")
disasm_range(0x70ba7c0, 0x3e4, "file helper B (possible/present)")
# Bedrock caller region around initialize call site 0x7baaf34 (call at -4?) and getter call 0x7bacb64
for c in (0x7baaf34, 0x7bacb64):
    s = c - 0x60
    disasm_range(s, 0x100, f"Bedrock around {hex(c)}")
