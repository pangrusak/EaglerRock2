import struct, re, bisect
from pathlib import Path
import capstone

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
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

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
funcs = []
for m in pat.finditer(data):
    g = m.groups()
    if g[2] != "libminecraftpe.so": continue
    funcs.append((int(g[3], 16), int(g[5]), g[0]))
funcs.sort(); starts = [f[0] for f in funcs]
def containing(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0:
        s, sz, n = funcs[i]
        if s <= addr < s + sz: return f"{n} (+0x{addr-s:x})"
    return "?"

# find movz w?, #0x3f80, lsl #16  (1.0f high half) and fmov s?, #1.0
exec_segs = [(v, o, f) for (v, o, f, m, fl) in segs if fl & 1]
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
hits = []
for va, off, fsz in exec_segs:
    words = struct.unpack_from(f"<{fsz//4}I", d, off)
    for idx, w in enumerate(words):
        is_movz = (w & 0xFF800000) == 0x52800000 and ((w >> 21) & 3) == 1 and ((w >> 5) & 0xFFFF) == 0x3f80
        is_fmov1 = (w & 0xFFFF8000) == 0x1E201000 and ((w >> 13) & 0xFF) == 0x70  # fmov s, #1.0 imm8=0x70? check via disasm below
        if is_movz and va + idx*4 >= 0xf000000:
            hits.append((va + idx*4, "movz-1.0f"))
print("movz hits", len(hits))
for pc, kind in hits[:400]:
    o = va2off(pc)
    chunk = d[o:o+32]
    insns = list(md.disasm(chunk, pc))
    txt = " ; ".join(f"{i.mnemonic} {i.op_str}" for i in insns[:4])
    print(hex(pc), containing(pc), "|", txt)
