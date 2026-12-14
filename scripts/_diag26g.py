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

targets = {0xf2db394, 0xfa4473c, 0xfa55300, 0xf7f32d0}
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
exec_segs = [(v, o, f) for (v, o, f, m, fl) in segs if fl & 1]
for va, off, fsz in exec_segs:
    words = struct.unpack_from(f"<{fsz//4}I", d, off)
    for idx, w in enumerate(words):
        if (w & 0xFC000000) == 0x94000000:  # BL
            imm = w & 0x03FFFFFF
            if imm & 0x02000000: imm -= 0x04000000
            pc = va + idx*4
            tgt = pc + imm*4
            if tgt in targets:
                o = va2off(pc - 24)
                pre = " ; ".join(f"{i.mnemonic} {i.op_str}" for i in md.disasm(d[o:o+28], pc-24))
                print(f"BL @{hex(pc)} in {containing(pc)} -> {hex(tgt)} | ...{pre}")
print("done")
