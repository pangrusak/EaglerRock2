import struct
from pathlib import Path

d = Path('build/android/payload/lib/libminecraftpe.so').read_bytes()

# Read ELF header
e_shoff, = struct.unpack_from('<Q', d, 0x28)
e_shentsize, = struct.unpack_from('<H', d, 0x3A)
e_shnum, = struct.unpack_from('<H', d, 0x3C)
e_shstrndx, = struct.unpack_from('<H', d, 0x3E)

# Read section headers
sections = []
for i in range(e_shnum):
    off = e_shoff + i * e_shentsize
    fields = struct.unpack_from('<IIQQQQIIQQ', d, off)
    sections.append(fields)

# Read section name string table
shstrtab_off = sections[e_shstrndx][4]
def get_section_name(off):
    end = d.index(b'\x00', shstrtab_off + off)
    return d[shstrtab_off + off:end].decode()

# Find .dynsym and .dynstr
dynsym_idx = None
dynstr_idx = None
for i in range(e_shnum):
    name = get_section_name(sections[i][0])
    if name == '.dynsym': dynsym_idx = i
    if name == '.dynstr': dynstr_idx = i

if dynsym_idx is None or dynstr_idx is None:
    print('No .dynsym or .dynstr found')
else:
    dynstr_off = sections[dynstr_idx][4]
    dynsym_off = sections[dynsym_idx][4]
    dynsym_entsize = sections[dynsym_idx][9]
    num_syms = sections[dynsym_idx][5] // dynsym_entsize

    targets = {
        'Java_com_google_androidgamesdk_ChoreographerCallback_nOnChoreographer': None,
        'Java_com_google_androidgamesdk_GameActivity_initializeNativeCode': None,
    }
    
    for i in range(num_syms):
        off = dynsym_off + i * dynsym_entsize
        st_name, st_info, st_other, st_shndx, st_value, st_size = struct.unpack_from('<IHBBQQ', d, off)
        if st_name == 0: continue
        name_end = d.index(b'\x00', dynstr_off + st_name)
        name = d[dynstr_off + st_name:name_end].decode('utf-8', errors='replace')
        if name in targets:
            runtime_addr = 0x7000000000 + st_value
            targets[name] = (st_value, runtime_addr, st_size)
    
    for name, val in targets.items():
        if val:
            st_value, runtime_addr, st_size = val
            print(name)
            print('  st_value=0x' + hex(st_value))
            print('  runtime_addr=0x' + hex(runtime_addr))
            print('  size=0x' + hex(st_size))
        else:
            print(name + ': NOT FOUND')
