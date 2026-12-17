import struct
from pathlib import Path
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

d = Path('build/android/payload/lib/libminecraftpe.so').read_bytes()
phoff, = struct.unpack_from('<Q', d, 0x20)
phentsize, phnum = struct.unpack_from('<HH', d, 0x36)
segs = []
for i in range(phnum):
    t, fl, off, va, pa, fsz, msz, alg = struct.unpack_from('<IIQQQQQQ', d, phoff + i * phentsize)
    if t == 1: segs.append((va, off, fsz, msz, fl))
def va2off(va):
    for v, o, f, m, fl in segs:
        if v <= va < v + m: return o + (va - v) if va < v + f else None
    return -1

target_elf = 0x74d87f4
o = va2off(target_elf)
if o is not None:
    print('File offset: 0x' + hex(o))
    md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
    md.detail = True
    count = 0
    for ins in md.disasm(d[o:o+0x80], 0x70074d87f4):
        marker = ''
        if ins.mnemonic in ('bl','blr','ret','br','cbz','cbnz','tbz','tbnz','adrp','add','ldr','str'):
            marker = '  <-- MEM/CF'
        print('0x' + hex(ins.address) + ': ' + ins.mnemonic + '\t' + ins.op_str + marker)
        count += 1
        if count > 20: break
else:
    print('Address not in file-backed segments')
