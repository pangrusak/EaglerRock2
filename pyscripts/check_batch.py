import json
from pathlib import Path

manifest = json.loads(Path('build/android/payload/code/eaglerrock-dispatch-manifest.json').read_text())
batches = manifest.get('batches', [])
for b in batches:
    start = int(b.get('start', '0'), 16) if isinstance(b.get('start'), str) else b.get('start', 0)
    end = int(b.get('end', '0'), 16) if isinstance(b.get('end'), str) else b.get('end', 0)
    file = b.get('file', '')
    if '000833' in file or '000831' in file:
        crash = 0x70156cd8c4
        crash2 = 0x7015660a10
        in_range = start <= crash < end
        in_range2 = start <= crash2 < end
        if '000833' in file or in_range or in_range2:
            print(f'Batch: start=0x{start:x} end=0x{end:x} file={file}')
            if in_range:
                print(f'  CRASH1 0x{crash:x} IS IN THIS BATCH')
            if in_range2:
                print(f'  CRASH2 0x{crash2:x} IS IN THIS BATCH')
