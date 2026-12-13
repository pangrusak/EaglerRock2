import struct, re
from pathlib import Path
import capstone

data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
pat = re.compile(r'\{"name": "(.*?)", "apkEntry": "(.*?)", "linkerName": "(.*?)", "linkAddress": "0x([0-9a-f]+)", "runtimeAddress": "0x([0-9a-f]+)", "size": (\d+), "file": (null|"(.*?)"), "instructionCount": (\d+), "ifunc": (true|false), "failure": (null|"(.*?)") \}')
info = {}
for m in pat.finditer(data):
    g = m.groups()
    link = int(g[3], 16)
    if link <= 0x70b2420 < link + int(g[5]):
        info = {"name": g[0], "start": link, "size": int(g[5])}
        break
print(info)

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
start, size = info["start"], info["size"]
chunk = d[va2off(start):va2off(start)+size]
print(f"--- init routine {hex(start)} size {size} ---")
for ins in md.disasm(chunk, start):
    print(f"{ins.address:#x}: {ins.mnemonic:10s} {ins.op_str}")
