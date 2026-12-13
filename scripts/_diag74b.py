import re, struct
from pathlib import Path
import capstone

# census of svc failures
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
svc = []
for m in pat.finditer(data):
    g = m.groups()
    fail = g[11] if g[10] != "null" else None
    if fail and "0xd4000001" in fail:
        svc.append((g[0], g[1], g[3]))
print("svc-failed functions:", len(svc))
for s in svc[:20]:
    print(s)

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
va = 0x74a1378 - 0x60
chunk = d[va2off(va):va2off(va)+0x120]
for ins in md.disasm(chunk, va):
    mark = " <-- SVC" if ins.address == 0x74a1378 else ""
    print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}{mark}")
