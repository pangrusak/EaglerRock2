import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const needle = Buffer.from("android_main starting. internalDataPath is '%s', externalDataPath is '%s'\n");
const idx = b.indexOf(needle);
console.log("off=0x"+idx.toString(16));
// find VA by scanning program headers? easier: scan for the string in memory-mapped sections is hard without full ELF parse.
// but we can search for the bytes address reference by looking for adrp/add patterns? no.
// alternative: use llvm-objdump -s -j .rodata to find address.
