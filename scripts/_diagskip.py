import re
for path in ["build/android/translated/000-libminecraftpe.so/image-manifest.json",
             "build/android/translated/wasm-functions-manifest.json"]:
    print("===", path)
    try:
        with open(path, "rb") as f:
            data = f.read()
    except FileNotFoundError:
        print("missing")
        continue
    for m in re.finditer(rb"79809dc", data):
        s = max(0, m.start() - 300)
        print(data[s:m.start() + 300].decode(errors="replace"))
        print("---")
        break
    else:
        print("not found")
