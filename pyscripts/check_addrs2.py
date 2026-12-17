import json
from pathlib import Path

manifest = json.loads(Path('build/android/payload/code/eaglerrock-dispatch-manifest.json').read_text())
batches = manifest.get('batches', [])
addrs = [0x700d9dc6c4, 0x700d9ed4b0, 0x700d9dc598, 0x700d9ce154, 0x700d9d6760, 0x700d9d3544, 0x700d9ecf80]
for a in addrs:
    found = False
    for b in batches:
        start = int(b.get('start', '0'), 16) if isinstance(b.get('start'), str) else b.get('start', 0)
        end = int(b.get('end', '0'), 16) if isinstance(b.get('end'), str) else b.get('end', 0)
        if start <= a < end:
            print(f'0x{a:x} in batch: start=0x{start:x} end=0x{end:x} file={b.get("file", "")}')
            found = True
            break
    if not found:
        print(f'0x{a:x} NOT in any batch')
