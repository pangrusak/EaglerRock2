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
        print(f"LOAD va={hex(va)} off={hex(off)} filesz={hex(fsz)} memsz={hex(msz)} flags={fl}")
def va2off(va):
    for v, o, f, m, fl in segs:
        if v <= va < v + m:
            if va < v + f:
                return o + (va - v)
            return None  # bss
    return -1

for va in (0x14434ff8, 0x14435000, 0x14435008, 0x14435010, 0x14435018, 0x14435020):
    o = va2off(va)
    if o is None:
        print(hex(va), "in BSS (zero-filled)")
    elif o >= 0:
        print(hex(va), "file bytes:", d[o:o+16].hex())
    else:
        print(hex(va), "not in any LOAD")

# manifest containing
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

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)
exec_segs = [(v, o, f) for (v, o, f, m, fl) in segs if fl & 1]
hits = 0
for va, off, fsz in exec_segs:
    words = struct.unpack_from(f"<{fsz//4}I", d, off)
    for idx, w in enumerate(words):
        if (w & 0x9F000000) == 0x90000000:  # ADRP
            rd = w & 0x1F
            imm = (((w >> 5) & 0x7FFFF) << 2) | ((w >> 29) & 0x3)
            if imm & 0x100000:
                imm -= 0x200000
            pc = va + idx * 4
            page = (pc & ~0xFFF) + (imm << 12)
            if page in (0x14435000, 0x14434000):
                # disasm next 8 insns, look for [xRd, #off] with off in interesting set
                chunk = d[off + idx*4: off + idx*4 + 32]
                for ins in md.disasm(chunk, pc):
                    m2 = re.search(rf"\bx{rd}, #0x([0-9a-f]+)\]", ins.op_str)
                    if m2:
                        o2 = int(m2.group(1), 16)
                        addr = page + o2
                        if addr in (0x14435018, 0x14435010, 0x14435000, 0x14434ff8):
                            print(f"{hex(ins.address)}: {ins.mnemonic} {ins.op_str}  ; -> {hex(addr)} in {containing(pc)}")
                            hits += 1
                    if ins.address > pc + 28:
                        break
print("hits:", hits)
