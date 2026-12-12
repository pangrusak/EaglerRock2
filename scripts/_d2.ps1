$off = 0x15661d70
$end = 0x15661e60
& "C:\Program Files\LLVM\bin\llvm-objdump.exe" -d --start-address=$("0x{0:x}" -f $off) --stop-address=$("0x{0:x}" -f $end) build\android\payload\lib\libminecraftpe.so | Select-Object -First 120
