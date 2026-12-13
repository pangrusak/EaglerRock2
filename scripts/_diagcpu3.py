import struct, re, bisect
from pathlib import Path
import capstone

# manifest map
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
funcs = []  # (start, size, name)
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
            return f"{n} (+{addr-s:#x}, size {sz:#x})"
    return "?"
def exact(addr):
    i = bisect.bisect_right(starts, addr) - 1
    if i >= 0 and funcs[i][0] == addr:
        return f"{funcs[i][2]} (size {funcs[i][1]:#x})"
    return containing(addr)

d = Path("build/android/payload/lib/libminecraftpe.so").read_bytes()
phoff, = struct.unpack_from("<Q", d, 0x20)
phentsize, phnum = struct.unpack_from("<HH", d, 0x36)
segs = []
exec_segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phentsize)
    if t == 1 and fsz:
        segs.append((va, off, fsz))
        if fl & 1:
            exec_segs.append((va, off, fsz))
def va2off(va):
    for v, o, f in segs:
        if v <= va < v + f:
            return o + (va - v)

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_LITTLE_ENDIAN)

def disasm_range(start, size, label, max_lines=None, only_bl=False):
    print(f"\n=== {label} {hex(start)} size {size:#x} : {exact(start)} ===")
    chunk = d[va2off(start): va2off(start) + size]
    n = 0
    for ins in md.disasm(chunk, start):
        if only_bl and ins.mnemonic not in ("bl", "b"):
            continue
        print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")
        n += 1
        if max_lines and n >= max_lines:
            print("  ...truncated")
            break

# 1. abort wrapper + all getters region
disasm_range(0x70b19bc, 0x70b1f00 - 0x70b19bc, "wrapper+getters", max_lines=220)

# 2. cpuinfo_initialize
disasm_range(0x70b2330, 44, "cpuinfo_initialize")

# 3. Scan exec segments for BL/B to getter addresses
targets = {
    0x70b1cc0: "cpuinfo_get_packages_count",
    0x70b1a2c: "cpuinfo_get_cores",
    0x70b1cec: "cpuinfo_get_uarchs_count(next fn start?)",
    0x70b2330: "cpuinfo_initialize",
    0x70b19bc: "cpuinfo_abort_wrapper",
}
print("\n=== BL/B call sites to getters/initialize ===")
for va, off, fsz in exec_segs:
    base_off = off
    words = struct.unpack_from(f"<{fsz//4}I", d, off)
    for idx, w in enumerate(words):
        if (w & 0x7C000000) in (0x94000000, 0x14000000):
            imm = w & 0x3FFFFFF
            if imm & 0x2000000:
                imm -= 0x4000000
            pc = va + idx * 4
            tgt = pc + imm * 4
            if tgt in targets:
                kind = "BL" if (w & 0x7C000000) == 0x94000000 else "B"
                print(f"{hex(pc)}: {kind} {hex(tgt)} [{targets[tgt]}] in {containing(pc)}")

# 4. init routine: calls + flag references
print("\n=== init routine 0x70b2420: BL targets ===")
chunk = d[va2off(0x70b2420): va2off(0x70b2420) + 3872]
adrp_vals = {}
for ins in md.disasm(chunk, 0x70b2420):
    if ins.mnemonic == "adrp":
        m2 = re.match(r"(\w+), #(-?0x[0-9a-f]+)", ins.op_str)
        if m2:
            adrp_vals[m2.group(1)] = int(m2.group(2), 16)
    if ins.mnemonic in ("bl", "b"):
        m2 = re.search(r"#(0x[0-9a-f]+)", ins.op_str)
        if m2:
            t = int(m2.group(1), 16)
            if ins.mnemonic == "bl":
                print(f"{ins.address:#x}: bl {hex(t)} -> {exact(t)}")
    # flag/once references via adrp reg + offset in op_str
    for reg, page in adrp_vals.items():
        m2 = re.search(re.escape(reg) + r", #(0x[0-9a-f]+)\]", ins.op_str)
        if m2:
            addr = page + int(m2.group(1), 16)
            if addr in (0x1413cb1c, 0x1413cbb8) or (0x1413c000 <= addr < 0x1413d000):
                print(f"{ins.address:#x}: {ins.mnemonic} {ins.op_str}  ; {reg}={hex(page)} -> {hex(addr)}")
            break

# 5. first helpers: headers + BL targets
for h in (0x70b9ee4, 0x70ba250, 0x70ba394, 0x70b3340):
    # find containing size
    i = bisect.bisect_right(starts, h) - 1
    sz = funcs[i][1] if i >= 0 else 200
    print(f"\n--- helper {hex(h)} : {exact(h)} first 45 insns + BLs ---")
    chunk = d[va2off(h): va2off(h) + min(sz, 4000)]
    cnt = 0
    for ins in md.disasm(chunk, h):
        if cnt < 45:
            print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")
            cnt += 1
        if ins.mnemonic == "bl":
            m2 = re.search(r"#(0x[0-9a-f]+)", ins.op_str)
            if m2:
                t = int(m2.group(1), 16)
                print(f"  CALL {ins.address:#x}: bl {hex(t)} -> {exact(t)}")
        if ins.address > h + sz:
            break
