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
def exact(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0 and funcs[i][0] == addr:
        return funcs[i][2]
    return containing(addr)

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
def cstr(va):
    o = va2off(va)
    if o is None:
        return "<none>"
    e = d.find(b"\x00", o)
    return d[o:e].decode(errors="replace")

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
def disasm_range(start, size, label):
    print(f"\n=== {label} {hex(start)} : {containing(start)} ===")
    chunk = d[va2off(start): va2off(start) + size]
    for ins in md.disasm(chunk, start):
        extra = ""
        if ins.mnemonic in ("bl", "b"):
            m2 = re.search(r"#(0x[0-9a-f]+)", ins.op_str)
            if m2:
                extra = "  ; -> " + exact(int(m2.group(1), 16))
        if ins.mnemonic == "adrp":
            m2 = re.search(r"#(0x[0-9a-f]+)", ins.op_str)
            extra = f"  ; page {m2.group(1) if m2 else '?'}"
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}{extra}")

disasm_range(0x133ec490, 0x140, "after trapfn")
for va in (0x2256004a,):
    print(hex(va), "str =>", repr(cstr(va)))
