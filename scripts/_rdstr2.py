import struct
data=open(r"build/android/payload/lib/libminecraftpe.so",'rb').read()
e_shoff=struct.unpack_from('<Q',data,0x28)[0]; e_shentsize=struct.unpack_from('<H',data,0x3a)[0]; e_shnum=struct.unpack_from('<H',data,0x3c)[0]; e_shstrndx=struct.unpack_from('<H',data,0x3e)[0]
secs=[]
for i in range(e_shnum):
    o=e_shoff+i*e_shentsize
    secs.append({'name':struct.unpack_from('<I',data,o)[0],'addr':struct.unpack_from('<Q',data,o+0x10)[0],'offset':struct.unpack_from('<Q',data,o+0x18)[0],'size':struct.unpack_from('<Q',data,o+0x20)[0]})
strtab=secs[e_shstrndx]; strs=data[strtab['offset']:strtab['offset']+strtab['size']]
def sname(i):
    end=strs.find(b'\0',i); return strs[i:end].decode('utf-8',errors='ignore')
for s in secs: s['sname']=sname(s['name'])
def va_to_off(va):
    for s in secs:
        if s['size'] and s['addr']<=va < s['addr']+s['size']:
            return s['offset'] + (va - s['addr']), s
    return None,None
for va in [0x21cb0d36, 0x2326000+0x978, 0x2256000+0x4a]:
    off,sec=va_to_off(va)
    if off is None:
        print(hex(va), 'NOT FOUND')
        continue
    b=data[off:off+300]; s=b.split(b'\0',1)[0]
    print(hex(va), sec['sname'], repr(s[:220]))
