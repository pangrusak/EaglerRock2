import struct, re, bisect
from pathlib import Path
import capstone

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1:
        segs.append((va, off, fsz, msz, fl))
def va2off(va):
    for v, o, f, m, fl in segs:
        if v <= va < v + m:
            return o + (va - v) if va < v + f else None
    return -1

def read_cstr(va):
    o = va2off(va)
    if o is None or o < 0: return None
    end = d.find(b"\x00", o)
    if end < 0 or end - o > 300: return None
    try: return d[o:end].decode()
    except Exception: return None

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
funcs = []
for m in pat.finditer(data):
    g = m.groups()
    if g[2] != "libminecraftpe.so": continue
    funcs.append((int(g[3], 16), int(g[5]), g[0], g[6], g[11], g[7]))
funcs.sort()
starts = [f[0] for f in funcs]
def containing(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0:
        s, sz, n, f, fail, _ = funcs[i]
        if s <= addr < s + sz:
            return f"{n} start={hex(s)} size={hex(sz)} file={f} failure={fail} (+0x{addr-s:x})"
    return "?"
for a in (0x1297a63c, 0x1297a5b0, 0x137b3d78, 0x1218dde8, 0x137b4600):
    print(hex(a), "->", containing(a))
print("--- funcs near 0x137b3d78 ---")
for s, sz, n, f, fail, _ in funcs:
    if 0x137b3400 <= s <= 0x137b3f00:
        print(hex(s), "size", hex(sz), n, "file", f, "fail", fail)
print("--- funcs near 0x1297a63c ---")
for s, sz, n, f, fail, _ in funcs:
    if 0x1297a400 <= s <= 0x1297a800:
        print(hex(s), "size", hex(sz), n, "file", f, "fail", fail)

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
md.detail = False
def dis(start, end, label):
    print(f"--- disasm {label} {hex(start)}..{hex(end)} ---")
    o = va2off(start)
    chunk = d[o:o + (end - start)]
    for ins in md.disasm(chunk, start):
        print(f"{ins.address:x}: {ins.mnemonic}\t{ins.op_str}")
dis(0x1297a4d4, 0x1297a664, "sub_1297a4d4")
dis(0x137b3d00, 0x137b3da8, "gap-before-LowLevelAlloc")
