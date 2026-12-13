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
            return f"{n} (+{addr-s:#x})"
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
    print(f"\n=== {label} {hex(start)} ===")
    chunk = d[va2off(start): va2off(start) + size]
    for ins in md.disasm(chunk, start):
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")

disasm_range(0x137a1bb8, 0x120, "caller sub_137a1bb8 head")

target_lo, target_hi = 0x14434ff0, 0x14435040
print("\n=== stores to table struct region ===")
for va, off, fsz in [(v, o, f) for (v, o, f) in segs if v < 0x14000000]:
    words = struct.unpack_from(f"<{fsz//4}I", d, off)
    for idx, w in enumerate(words):
        if (w & 0x9F000000) == 0x90000000:
            rd = w & 0x1F
            imm = (((w >> 5) & 0x7FFFF) << 2) | ((w >> 29) & 0x3)
            if imm & 0x100000:
                imm -= 0x200000
            pc = va + idx * 4
            page = (pc & ~0xFFF) + (imm << 12)
            if page not in (0x14435000, 0x14434000):
                continue
            regval = {rd: page}
            chunk = d[off + idx*4: off + idx*4 + 48]
            for ins in md.disasm(chunk, pc):
                m_add = re.match(rf"(x\d+), (x\d+), #0x([0-9a-f]+)$", ins.op_str)
                if ins.mnemonic == "add" and m_add and m_add.group(2) in regval:
                    regval[m_add.group(1)] = regval[m_add.group(2)] + int(m_add.group(3), 16)
                    continue
                if ins.mnemonic in ("str", "stp", "stur", "strb", "strh"):
                    for reg, val in regval.items():
                        m2 = re.search(rf"\[{reg}, #0x([0-9a-f]+)\]", ins.op_str)
                        m3 = re.search(rf"\[{reg}\]", ins.op_str)
                        addr = None
                        if m2:
                            addr = val + int(m2.group(1), 16)
                        elif m3:
                            addr = val
                        if addr is not None and target_lo <= addr <= target_hi:
                            print(f"{hex(ins.address)}: {ins.mnemonic} {ins.op_str} ; -> {hex(addr)} in {containing(pc)} [adrp {hex(pc)}]")
                if ins.address > pc + 44:
                    break
