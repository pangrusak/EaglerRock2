import json
m = json.load(open('build/android/payload/code/eaglerrock-runtime-manifest.json'))

import_stubs = m.get('importStubs', [])
print(f"importStubs type: {type(import_stubs)}, len: {len(import_stubs)}")
if isinstance(import_stubs, list):
    print("=== Import stubs related to terminate/abort/cxa ===")
    for stub in import_stubs:
        name = stub.get('name', str(stub)) if isinstance(stub, dict) else str(stub)
        if any(s in name.lower() for s in ['terminate', 'abort', 'cxa_throw', 'cxa_begin', 'cxa_end']):
            print(f"  {stub}")
elif isinstance(import_stubs, dict):
    for k, v in import_stubs.items():
        if any(s in k.lower() for s in ['terminate', 'abort', 'cxa_throw', 'cxa_begin']):
            print(f"  {k} -> {v}")

print("\n=== Unresolved imports ===")
unresolved = m.get('unresolvedImports', [])
if isinstance(unresolved, list):
    for u in unresolved:
        name = u.get('name', str(u)) if isinstance(u, dict) else str(u)
        if any(s in name.lower() for s in ['terminate', 'abort', 'cxa_throw']):
            print(f"  {u}")
elif isinstance(unresolved, dict):
    for k, v in unresolved.items():
        if any(s in k.lower() for s in ['terminate', 'abort', 'cxa_throw']):
            print(f"  {k} -> {v}")

print("\n=== Top-level keys ===")
for k in m.keys():
    print(f"  {k}: {type(m[k]).__name__}")
