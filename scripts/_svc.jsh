import java.nio.file.*;
import org.eaglerrock.translate.*;
import java.util.*;
var svc = new Aarch64Ir.Instruction(0x1c200, Aarch64Ir.Opcode.SYSCALL,
    List.of(Aarch64Ir.Operand.immediate(0x7020001000L, 64, "syscall stub target")), false, "svc");
var wasm = Aarch64WasmEmitter.emit(List.of(svc));
Files.write(Path.of("build/android/svc-test.wasm"), wasm);
System.out.println("wasm bytes " + wasm.length);
/exit
