$start = 0x7ba5d80
$end = 0x7ba5f80
& "C:\Program Files\LLVM\bin\llvm-objdump.exe" -d --start-address=$("0x{0:x}" -f $start) --stop-address=$("0x{0:x}" -f $end) build\android\payload\lib\libminecraftpe.so | Select-Object -First 140
