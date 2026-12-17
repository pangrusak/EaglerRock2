import json
from pathlib import Path
manifest = json.loads(Path('build/android/payload/code/eaglerrock-runtime-manifest.json').read_text())
print('Keys:', list(manifest.keys()))
importStubs = manifest.get('importStubs', [])
print('importStubs count:', len(importStubs))
for stub in importStubs:
    name = stub.get('name', '?')
    addr = stub.get('address', '?')
    print(f'  {name} @ {addr}')
