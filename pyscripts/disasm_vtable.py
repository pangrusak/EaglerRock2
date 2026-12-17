import struct
from pathlib import Path
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

d = Path('build/android/payload/lib/libminecraftpe.so').read_bytes()

e_phoff, = struct.unpack_from('<Q', d, 0x20)
e_phentsize, e_phnum = struct.unpack_from('<HH', d, 0x36)
segs = []
for i in range(e_phnum):
    off = e_phoff + i * e_phentsize
    fields = struct.unpack_from('<IIQQQQQQ', d, off)
    p_type, p_flags, p_offset, p_vaddr, p_paddr, p_filesz, p_memsz, p_align = fields
    if p_type == 1:
        segs.append((p_vaddr, p_offset, p_filesz, p_memsz, p_flags))

def va2off(va):
    for v, o, f, m, fl in segs:
        if v <= va < v + m:
            if va < v + f:
                return o + (va - v)
    return None

# Disassemble vtable[0x88] = 0x70074b52fc
for name, elf_va in [("vtable[0x88]", 0x74b52fc), ("vtable[0x80]", 0x74b5268), ("vtable[0x0a0]", 0x74b5438)]:
    runtime_va = 0x7000000000 + elf_va
    offset = va2off(elf_va)
    if offset is not None:
        print(f'\n=== {name}: ELF VA=0x{elf_va:x} runtime VA=0x{runtime_va:x} offset=0x{offset:x} ===')
        md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
        md.detail = True
        count = 0
        for ins in md.disasm(d[offset:offset+0x200], runtime_va):
            marker = ''
            if ins.mnemonic in ('bl','blr','ret','br','cbz','cbnz','tbz','tbnz','adrp','add','ldr','str','cmp','mov','stp','ldp'):
                marker = '  <-- MEM/CF'
            print(f'0x{ins.address:x}: {ins.mnemonic}\t{ins.op_str}{marker}')
            count += 1
            if count > 40: break
