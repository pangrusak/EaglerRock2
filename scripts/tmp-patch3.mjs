import fs from 'node:fs';
const p='src/runtime/guest-execution-runtime.mjs';
let s=fs.readFileSync(p,'utf8');
const old=`  if (!result.returned) {\r\n    throw new RangeError("Guest execution did not return cleanly (reason=" + result.reason\r\n      + ", pc=0x" + BigInt(result.pc).toString(16)\r\n      + ", dispatches=" + result.dispatches + ", callDepth=" + result.callDepth + ")");\r\n  }`;
const neu=`  if (!result.returned) {\r\n    const lastBatch = result.lastBatch ? (result.lastBatch.file || (result.lastBatch.start + "-" + result.lastBatch.end)) : null;\r\n    const lastPc = result.lastPc != null ? "0x" + BigInt(result.lastPc).toString(16) : null;\r\n    throw new RangeError("Guest execution did not return cleanly (reason=" + result.reason\r\n      + ", pc=0x" + BigInt(result.pc).toString(16)\r\n      + ", dispatches=" + result.dispatches + ", callDepth=" + result.callDepth\r\n      + ", lastPc=" + lastPc + ", lastBatch=" + lastBatch + ")");\r\n  }`;
if(!s.includes(old)) {
  // try lf
  const o=old.replace(/\r\n/g,'\n'); const n=neu.replace(/\r\n/g,'\n');
  if(!s.includes(o)) throw new Error('not found');
  s=s.replace(o,n);
} else s=s.replace(old,neu);
fs.writeFileSync(p,s); console.log('ok');
