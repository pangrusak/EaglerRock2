import json
m = json.load(open('build/android/payload/code/eaglerrock-runtime-manifest.json'))
import_stubs = m.get('importStubs', [])
print(f"importStubs type: {type(import_stubs)}, count: {len(import_stubs) if isinstance(import_stubs, list) else 'N/A'}")

if isinstance(import_stubs, list):
    egl_stubs = []
    gles_stubs = []
    for stub in import_stubs:
        name = stub.get('name', '') if isinstance(stub, dict) else str(stub)
        if 'egl' in name.lower():
            egl_stubs.append(stub)
        elif name.startswith('gl') or name.startswith('Gl'):
            gles_stubs.append(stub)
    
    print(f"\n=== EGL stubs ({len(egl_stubs)}) ===")
    for s in egl_stubs[:30]:
        print(f"  {s}")
    
    print(f"\n=== GLES stubs ({len(gles_stubs)}) ===")
    for s in gles_stubs[:30]:
        print(f"  {s}")
    
    # Also check for android native window
    anw_stubs = [s for s in import_stubs if isinstance(s, dict) and 'native_window' in s.get('name','').lower() or 'ANativeWindow' in s.get('name','')]
    print(f"\n=== ANativeWindow stubs ({len(anw_stubs)}) ===")
    for s in anw_stubs[:20]:
        print(f"  {s}")
elif isinstance(import_stubs, dict):
    print(json.dumps(import_stubs, indent=2)[:5000])
