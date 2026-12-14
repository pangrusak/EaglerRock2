import json
m = json.load(open('build/android/payload/code/eaglerrock-runtime-manifest.json'))
for k, v in m.items():
    if 'base' in k.lower() or 'bias' in k.lower() or 'lib' in k.lower():
        print(f"{k} = {v}")
print("--- ALL KEYS ---")
for k in list(m.keys())[:50]:
    print(k)
