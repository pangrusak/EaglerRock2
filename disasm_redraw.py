import struct
from pathlib import Path
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

d = Path('build/android/payload/lib/libminecraftpe.so').read_bytes()

# Read ELF headers
e_shoff, = struct.unpack_from('<Q', d, 0x28)
e_shentsize, = struct.unpack_from('<H', d, 0x3A)
e_shnum, = struct.unpack_from('<H', d, 0x3C)

sections = []
for i in range(e_shnum):
    off = e_shoff + i * e_shentsize
    fields = struct.unpack_from('<IIQQQQIIQQ', d, off)
    sections.append(fields)

# Find program headers for VA->offset translation
e_phoff, = struct.unpack_from('<Q', d, 0x20)
e_phentsize, e_phnum = struct.unpack_from('<HH', d, 0x36)
segs = []
for i in range(e_phnum):
    off = e_phoff + i * e_phentsize
    fields = struct.unpack_from('<IIQQQQQQ', d, off)
    p_type, p_flags, p_offset, p_vaddr, p_paddr, p_filesz, p_memsz, p_align = fields
    if p_type == 1:  # PT_LOAD
        segs.append((p_vaddr, p_offset, p_filesz, p_memsz, p_flags))

def va2off(va):
    for v, o, f, m, fl in segs:
        if v <= va < v + m:
            if va < v + f:
                return o + (va - v)
    return None

# Find .text section to check if address is in code

# Disassemble onSurfaceRedrawNeededNative at ELF VA 0x74b2014 (runtime 0x70074b2014)
target_elf_va = 0x74b2014
target_runtime_va = 0x70074b2014
offset = va2off(target_elf_va)
if offset is not None:
    print(f'onSurfaceRedrawNeededNative: ELF VA=0x{target_elf_va:x} runtime VA=0x{target_runtime_va:x} offset=0x{offset:x}')
    md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
    md.detail = True
    count = 0
    for ins in md.disasm(d[offset:offset+0x200], target_runtime_va):
        marker = ''
        if ins.mnemonic in ('bl','blr','ret','br','cbz','cbnz','tbz','tbnz','adrp','add','ldr','str'):
            marker = '  <-- MEM/CF'
        print(f'0x{ins.address:x}: {ins.mnemonic}\t{ins.op_str}{marker}')
        count += 1
        if count > 40: break
else:
    print(f'Address 0x{target_elf_va:x} not in file-backed segments')
