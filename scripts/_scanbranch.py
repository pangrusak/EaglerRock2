import struct
data = open("build/android/payload/lib/libminecraftpe.so", "rb").read()
target = 0x13620110
hits = []
for va in range(0x59FE560, 0x137B3DA8 - 4, 4):
    (w,) = struct.unpack_from("<I", data, va)
    if (w & 0xFC000000) == 0x94000000:  # BL
        imm = w & 0x3FFFFFF
        if imm & (1 << 25):
            imm -= 1 << 26
        if va + (imm << 2) == target:
            hits.append(("BL", va))
    elif (w & 0xFC000000) == 0x14000000:  # B
        imm = w & 0x3FFFFFF
        if imm & (1 << 25):
            imm -= 1 << 26
        if va + (imm << 2) == target:
            hits.append(("B", va))
    elif (w & 0xFF000010) == 0x54000000:  # B.cond
        imm = (w >> 5) & 0x7FFFF
        if imm & (1 << 18):
            imm -= 1 << 19
        if va + (imm << 2) == target:
            hits.append(("B.cond", va))
print(hits[:20], "total", len(hits))
