import sys
path = r"build/android/payload/lib/libminecraftpe.so"
data = open(path,'rb').read()
# find VA 0x2256000+0x4a in rodata? need section mapping
# parse elf program/section headers
import struct
# ELF64
e_ident=data[:16]
assert e_ident[:4]==b'\x7fELF'
ei_class=e_ident[4]; ei_data=e_ident[5]
le = ei_data==1
def u16(o): return struct.unpack_from('<H' if le else '>H',data,o)[0]
def u32(o): return struct.unpack_from('<I' if le else '>I',data,o)[0]
def u64(o): return struct.unpack_from('<Q' if le else '>Q',data,o)[0]
e_phoff=u64(0x20); e_shoff=u64(0x28); e_phentsize=u16(0x36); e_phnum=u16(0x38); e_shentsize=u16(0x3a); e_shnum=u16(0x3c); e_shstrndx=u16(0x3e)
secs=[]
for i in range(e_shnum):
    o=e_shoff+i*e_shentsize
    secs.append({
        'name':u32(o), 'type':u32(o+4), 'flags':u64(o+8), 'addr':u64(o+0x10), 'offset':u64(o+0x18), 'size':u64(o+0x20), 'link':u32(o+0x28), 'info':u32(o+0x2c), 'addralign':u64(o+0x30), 'entsize':u64(o+0x38)
    })
strtab=secs[e_shstrndx]
strs=data[strtab['offset']:strtab['offset']+strtab['size']]
def sname(i):
    end=strs.find(b'\0',i); return strs[i:end].decode('utf-8',errors='ignore')
for s in secs:
    s['sname']=sname(s['name'])
def va_to_off(va):
    for s in secs:
        if s['size'] and s['addr']<=va < s['addr']+s['size']:
            return s['offset'] + (va - s['addr']), s
    # try phdr
    for i in range(e_phnum):
        o=e_phoff+i*e_phentsize
        p_type=u32(o); p_flags=u32(o+4); p_offset=u64(o+8); p_vaddr=u64(o+0x10); p_filesz=u64(o+0x20); p_memsz=u64(o+0x28)
        if p_vaddr<=va < p_vaddr+p_filesz:
            return p_offset+(va-p_vaddr), {'sname':'<phdr>'}
    return None,None

for va in [0x2256000+0x4a, 0x1f25c75, 0x1f828ca, 0x1f25c6b, 0x1f25c75]:
    off,sec = va_to_off(va)
    if off is None:
        print(hex(va), 'NOT FOUND')
        continue
    b=data[off:off+200]
    s=b.split(b'\0',1)[0]
    print(hex(va), sec['sname'], repr(s[:160]))
