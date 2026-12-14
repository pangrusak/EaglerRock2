import re
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
# Find std::thread constructor entries
pat = re.compile(r'"name": "(.*?threadC[12]Ev.*?)"')
for m in pat.finditer(data):
    print(m.group(1))
print("---")
# Also try broader search
pat2 = re.compile(r'"name": "(_ZNSt6__ndk16thread.*?)"')
for m in pat2.finditer(data):
    print(m.group(1))
