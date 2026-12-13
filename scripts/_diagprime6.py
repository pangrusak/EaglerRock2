import struct, re, bisect
from pathlib import Path

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
e_shoff, = struct.unpack_from("<Q", d, 0x28)
e_shentsize, e_shnum, e_shstrndx = struct.unpack_from("<HHH", d, 0x3A)
sections = []
for i in range(e_shnum):
    name, typ, flags, addr, off, size, link, info, align, entsize = struct.unpack_from("<IIQQQQIIQQ", d, e_shoff + i * e_shentsize)
    sections.append((name, typ, addr, off, size))
strtab_off = sections[e_shstrndx][3]
def secname(n):
    end = d.find(b"\x00", strtab_off + n)
    return d[strtab_off + n:end].decode()
init = None
for (name, typ, addr, off, size) in sections:
    if secname(name) == ".init_array":
        init = (addr, off, size)
        print(f".init_array addr={hex(addr)} off={hex(off)} size={hex(size)} entries={size//8}")
assert init
addr, off, size = init
entries = struct.unpack_from(f"<{size//8}Q", d, off)

# load segments for va2off
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
for i in range(phnum):
    t, fl, o, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1 and fsz:
        segs.append((va, o, fsz))
def va2off(va):
    for v, o, f in segs:
        if v <= va < v + f:
            return o + (va - v)

# manifest funcs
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
def func_at(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0 and funcs[i][0] == addr:
        return funcs[i]
    return None

def refs_pages(start, size):
    o = va2off(start)
    if o is None:
        return False
    words = struct.unpack_from(f"<{size//4}I", d, o)
    for idx, w in enumerate(words):
        if (w & 0x9F000000) == 0x90000000:
            imm = (((w >> 5) & 0x7FFFF) << 2) | ((w >> 29) & 0x3)
            if imm & 0x100000:
                imm -= 0x200000
            pc = start + idx * 4
            page = (pc & ~0xFFF) + (imm << 12)
            if page in (0x14434000, 0x14435000):
                return True
    return False

matches = 0
for ei, e_raw in enumerate(entries):
    e = e_raw - 0x7000000000 if e_raw >= 0x7000000000 else e_raw
    f = func_at(e)
    if f and refs_pages(f[0], f[1]):
        print(f"init_array[{ei}] {hex(e)} {f[2]} size {hex(f[1])} references table pages")
        matches += 1
print("matches:", matches)
print("first entries:", [hex(x) for x in entries[:5]])
