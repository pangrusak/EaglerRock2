import json
from pathlib import Path

manifest = json.loads(Path('build/android/payload/code/eaglerrock-dispatch-manifest.json').read_text())
batches = manifest.get('batches', [])
addrs = [0x7020ec9730, 0x70205d8c70]
for a in addrs:
    found = False
    for b in batches:
        start = int(b.get('start', '0'), 16) if isinstance(b.get('start'), str) else b.get('start', 0)
        end = int(b.get('end', '0'), 16) if isinstance(b.get('end'), str) else b.get('end', 0)
        if start <= a < end:
            print(f'0x{a:x} in batch {b.get("index", "?")}: {b.get("file", "")} (start=0x{start:x} end=0x{end:x})')
            found = True
            break
    if not found:
        print(f'0x{a:x} NOT in any batch range')

# Also check what batches cover the 0x7020xxxxxx range
print("\nBatches covering 0x7020000000-0x7021000000:")
for b in batches:
    start = int(b.get('start', '0'), 16) if isinstance(b.get('start'), str) else b.get('start', 0)
    end = int(b.get('end', '0'), 16) if isinstance(b.get('end'), str) else b.get('end', 0)
    if start < 0x7021000000 and end > 0x7020000000:
        print(f'  {b.get("file", "")}: 0x{start:x} - 0x{end:x}')
