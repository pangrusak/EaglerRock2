import json
m = json.load(open('build/android/payload/code/eaglerrock-runtime-manifest.json'))

# Print all keys that might be library bases
for k, v in m.items():
    if isinstance(v, (int, str)) and 'lib' in k.lower():
        print(f"{k} = {v}")

print("\n=== Looking for library base info ===")
# Check if there's a libraries or modules section
for key in ['libraries', 'modules', 'libraryBases', 'libBases']:
    if key in m:
        print(f"{key}: {m[key]}")

# Print top-level keys
print("\n=== Top-level keys ===")
for k in m.keys():
    print(f"  {k}: {type(m[k]).__name__}")
