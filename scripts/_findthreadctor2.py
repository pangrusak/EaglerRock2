import re
data = open('build/android/translated/wasm-functions-manifest.json','rb').read().decode(errors='replace')
# Find any entry with "thread" in the name near the thread destructor address range
for m in re.finditer(r'"name": "(.*?)"', data):
    name = m.group(1)
    if 'thread' in name.lower() and '__ndk' in name:
        print(name)
