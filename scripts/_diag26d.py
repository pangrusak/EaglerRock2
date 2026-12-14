import struct, re, bisect
from pathlib import Path
import capstone

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
# section headers
shoff, = struct.unpack_from("<Q", d, 0x28)
shentsize, shnum, shstrndx = struct.unpack_from("<HHH", d, 0x3A)
secs = []
for i in range(shnum):
    name, typ, flags, addr, off, size = struct.unpack_from("<IIQQQQ", d, shoff + i * shentsize)
    secs.append((name, typ, flags, addr, off, size))
strtab_off = secs[shstrndx][4]
def secname(n):
    end = d.find(b"\x00", strtab_off + n)
    return d[strtab_off+n:end].decode(errors="replace")
init_entries = []
for name, typ, flags, addr, off, size in secs:
    nm = secname(name)
    if nm in (".init_array", ".preinit_array"):
        print(nm, hex(addr), hex(off), hex(size))
        for j in range(size // 8):
            v, = struct.unpack_from("<Q", d, off + j * 8)
            init_entries.append(v)
print("init entries", len(init_entries))

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
funcs = {}
starts = []
for m in pat.finditer(data):
    g = m.groups()
    if g[2] != "libminecraftpe.so": continue
    s = int(g[3], 16); sz = int(g[5])
    funcs[s] = (sz, g[0]); starts.append(s)
starts.sort()
def func_range(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0 and starts[i] == addr: return funcs[addr]
    return None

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

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
for idx, entry in enumerate(init_entries):
    fr = func_range(entry)
    if not fr: continue
    sz, nm = fr
    o = va2off(entry)
    if o is None or o < 0: continue
    chunk = d[o:o+sz]
    for ins in md.disasm(chunk, entry):
        if ins.mnemonic == "adrp" and "0x142d8000" in ins.op_str:
            print(f"init[{idx}] {hex(entry)} {nm} size={hex(sz)}: {ins.address:x}: {ins.mnemonic} {ins.op_str}")
            break
print("done")
