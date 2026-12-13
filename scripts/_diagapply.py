import ast, re
t = open("build/android/movi-apply.txt", encoding="utf-16", errors="ignore").read()
print("chars", len(t))
print("has Traceback", "Traceback" in t)
idx = t.find("Traceback")
if idx >= 0:
    print(t[idx-200:idx+800])
batches = []
for line in t.splitlines():
    line = line.strip()
    if line.startswith("{"):
        d = ast.literal_eval(line)
        batches.append(d["batch"])
print("max batch in log", max(batches) if batches else None)
print("batches >730:", [b for b in batches if b > 730][:30])
print("tail:", t[-500:])
