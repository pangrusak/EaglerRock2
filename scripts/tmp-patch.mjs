import fs from 'node:fs';
const p='src/runtime/wasm-function-dispatcher.mjs';
let s=fs.readFileSync(p,'utf8');
function rep(old, neu, label){
  if(s.includes(old)){ s=s.replace(old,neu); return; }
  const old2=old.replace(/\n/g,'\r\n'); const neu2=neu.replace(/\n/g,'\r\n');
  if(s.includes(old2)){ s=s.replace(old2,neu2); return; }
  throw new Error('not found '+label);
}
rep("    let dispatches = 0;\n    let executed = false;\n    const view = () => new DataView(memory.buffer);",
    "    let dispatches = 0;\n    let executed = false;\n    let lastBatch = null;\n    let lastPc = null;\n    const view = () => new DataView(memory.buffer);", '1');
rep("          return { executed, returned: false, reason: \"unmapped-pc\", pc, dispatches, callDepth: callStack.length };",
    "          return { executed, returned: false, reason: \"unmapped-pc\", pc, dispatches, callDepth: callStack.length, lastBatch, lastPc };", '2');
rep("      instance.exports.run(statePointer);\n      executed = true;\n      dispatches++;\n      const handoff = view().getBigUint64(statePointer + CALL_STATUS_OFFSET, true);\n      const nextPc = getPc();",
    "      instance.exports.run(statePointer);\n      executed = true;\n      dispatches++;\n      lastBatch = batch;\n      lastPc = pc;\n      const handoff = view().getBigUint64(statePointer + CALL_STATUS_OFFSET, true);\n      const nextPc = getPc();", '3');
fs.writeFileSync(p,s);
console.log('ok');
