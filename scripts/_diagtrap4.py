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

TARGET_PAGE = 0x143bb000
TARGET_OFF = 0xa78
print("=== adrp to global page with [reg, #0xa78] access ===")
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
            if page != TARGET_PAGE:
                continue
            chunk = d[off + idx*4: off + idx*4 + 40]
            for ins in md.disasm(chunk, pc):
                if re.search(rf"\[x{rd}, #0xa78\]", ins.op_str):
                    print(f"{hex(ins.address)}: {ins.mnemonic} {ins.op_str} in {containing(pc)}")
                if ins.address > pc + 36:
                    break

print("\n=== ADR to setter 0x133c5e98 ===")
for va, off, fsz in [(v, o, f) for (v, o, f) in segs if v < 0x14000000]:
    words = struct.unpack_from(f"<{fsz//4}I", d, off)
    for idx, w in enumerate(words):
        if (w & 0x9F000000) == 0x10000000:
            imm = (((w >> 5) & 0x7FFFF) << 2) | ((w >> 29) & 0x3)
            if imm & 0x100000:
                imm -= 0x200000
            pc = va + idx * 4
            if pc + imm == 0x133c5e98:
                print(f"{hex(pc)}: adr in {containing(pc)}")
