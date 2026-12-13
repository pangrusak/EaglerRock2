import sys
sys.path.insert(0, "scripts")
import _patchmovi as P
from pathlib import Path

f = Path("build/android/translated/000-libminecraftpe.so/wasm/0x136200ec-sub_136200ec.wasm")
data = f.read_bytes()
secs = P.parse_sections(data)
cs = [s for s in secs if s[0] == 10][0]
payload = data[cs[2]:cs[3]]
count, p = P.read_uleb(payload, 0)
sz, p = P.read_uleb(payload, p)
body = payload[p:p+sz]
print("bodylen", sz)
# scan every 0x42
i = 0
n = len(body)
while i < n:
    i = body.find(0x42, i)
    if i < 0:
        break
    try:
        lane, q = P.read_sleb(body, i + 1)
    except Exception:
        i += 1
        continue
    suffix = body[q:q+5]
    if suffix == P.STORE_SUFFIX:
        off, r = P.read_sleb(body, q + 5)
        print(f"@{i} const+store lane={lane & (2**64-1):#x} off={off} tail={body[r:r+6].hex()}")
    i += 1
print("--- search sleb bytes for pattern/replicate 5c/22 ---")
for name, val in [("pat5c", P.pattern_of(0x5c)), ("pat22", P.pattern_of(0x22)),
                  ("rep5c", P.replicate_of(0x5c)), ("rep22", P.replicate_of(0x22)),
                  ("imm5c", 0x5c), ("imm22", 0x22)]:
    b = P.enc_sleb(P.to_signed64(val))
    print(name, hex(val), b.hex(), "at", body.find(b))
