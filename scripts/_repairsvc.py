import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
rows = json.load(open(ROOT / "build/android/repair-svc-rows.json"))
final_stage = ROOT / "build/android/repair-stage"
final_stage.mkdir(parents=True, exist_ok=True)
failed = []
remaining = list(rows)
attempt = 0
while remaining:
    attempt += 1
    stage = ROOT / f"build/android/repair-stage-{attempt}"
    stage.mkdir(parents=True, exist_ok=True)
    tsv = ROOT / f"build/android/repair-svc-list-{attempt}.tsv"
    tsv.write_text("\n".join(
        f"{r['apkEntry']}\t{r['name']}\t{hex(r['link'])}\t{r['size']}\t{r['stage']}"
        for r in remaining) + "\n")
    cmd = ["java", "-jar", "engine/target/eaglerrock-1.jar", "repair-wasm-apk-batch",
           "game-files/minecraft.apk", "lib/arm64-v8a/libminecraftpe.so",
           "build/android/translated", "0x7000000000", "0x10000", "0x7020000000", "0x10",
           str(tsv.relative_to(ROOT)), str(stage.relative_to(ROOT)), "true"]
    proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    out = proc.stdout + proc.stderr
    # collect produced files
    produced = []
    for r in remaining:
        src = stage / r["stage"]
        if src.exists():
            shutil.copy2(src, final_stage / r["stage"])
            produced.append(r)
    print(f"attempt {attempt}: remaining={len(remaining)} produced={len(produced)} rc={proc.returncode}", flush=True)
    if proc.returncode == 0:
        remaining = []
        break
    m = re.search(r"Failed to translate function '([^']+)' at 0x([0-9a-f]+): (.*)", out)
    if not m:
        print(out[-3000:])
        break
    bad_name, bad_addr, msg = m.group(1), int(m.group(2), 16), m.group(3).strip()
    bad = next((r for r in remaining if r["link"] == bad_addr), None)
    if bad is None:
        print("could not match failing function", bad_name, hex(bad_addr))
        print(out[-3000:])
        break
    failed.append({**bad, "failure": msg})
    print(f"  FAIL {bad_name} @ {hex(bad_addr)}: {msg[:200]}", flush=True)
    remaining = [r for r in remaining if r is not bad and r not in produced]
    shutil.rmtree(stage, ignore_errors=True)

json.dump(failed, open(ROOT / "build/android/repair-svc-failed.json", "w"), indent=1)
ok = [r["stage"] for r in rows if (final_stage / r["stage"]).exists()]
print(f"DONE succeeded={len(ok)} failed={len(failed)}")
for f in failed:
    print("FAILED", f["name"], hex(f["link"]), f["failure"][:160])
