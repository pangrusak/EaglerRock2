import struct
from pathlib import Path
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
    return None
def cstr(va):
    o = va2off(va)
    if o is None:
        return "<no seg>"
    end = d.find(b"\x00", o)
    return d[o:end].decode(errors="replace")
for va, label in [
    (0x1fa87fa, "helper1 path (0x70b9ee4)"),
    (0x21d1097, "helper2 path (0x70ba250)"),
    (0x22e6a46, "helper3 path (0x70ba394)"),
    (0x1fee3f9, "helper2 error fmt"),
    (0x22e7275, "helper3 error fmt"),
    (0x1fa8793, "init err: w8==0 path"),
    (0x1fcb99e, "init err: malloc null"),
    (0x2033e3d, "init err: tbz path (nonfatal?)"),
    (0x1efad9b, "cpuinfo_get_%s called before..."),
    (0x1f87504, "get_cores what string"),
    (0x2238dd4, "packages_count what string"),
    (0x1efa000 + 0xd9b, "abort wrapper fmt"),
]:
    print(hex(va), label, "=>", repr(cstr(va)))
