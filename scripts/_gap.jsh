import java.nio.file.*;
import org.eaglerrock.translate.*;
long bias = 0x70155c4000L;
String[][] jobs = {
  {"build/android/repair-stage/restore.bin", "0x128958", "build/android/repair-stage/sub_128958.wasm"},
  {"build/android/repair-stage/save.bin", "0x1289e8", "build/android/repair-stage/sub_1289e8.wasm"},
};
for (String[] job : jobs) {
  byte[] code = Files.readAllBytes(Path.of(job[0]));
  long va = Long.decode(job[1]);
  long runtime = bias + va;
  var decoded = Aarch64Decoder.decode(code, runtime);
  byte[] wasm = Aarch64WasmEmitter.emit(Aarch64Ir.lift(decoded), true);
  Files.write(Path.of(job[2]), wasm);
  System.out.println(job[2] + " ins=" + decoded.size() + " wasm=" + wasm.length);
}
/exit
