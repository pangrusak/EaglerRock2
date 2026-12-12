import struct
data=open(r"build/android/payload/lib/libminecraftpe.so",'rb').read()
e_phoff=struct.unpack_from('<Q',data,0x20)[0]; e_phentsize=struct.unpack_from('<H',data,0x36)[0]; e_phnum=struct.unpack_from('<H',data,0x38)[0]
va=0x21cb0d36
for i in range(e_phnum):
    o=e_phoff+i*e_phentsize
    p_type=struct.unpack_from('<I',data,o)[0]; p_flags=struct.unpack_from('<I',data,o+4)[0]; p_offset=struct.unpack_from('<Q',data,o+8)[0]; p_vaddr=struct.unpack_from('<Q',data,o+0x10)[0]; p_filesz=struct.unpack_from('<Q',data,o+0x20)[0]
    if p_vaddr<=va < p_vaddr+p_filesz:
        off=p_offset+(va-p_vaddr)
        b=data[off:off+200]; s=b.split(b'\0',1)[0]
        print('found phdr type',p_type,'flags',p_flags,'va',hex(va),'->',repr(s[:200]))
        break
else:
    print('not found')
