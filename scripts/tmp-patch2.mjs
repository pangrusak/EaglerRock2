import fs from 'node:fs';
const p='src/runtime/guest-execution-runtime.mjs';
let s=fs.readFileSync(p,'utf8');
const old=`      if (!result.returned) {
        throw new RangeError("Nested guest call did not return cleanly (reason=" + result.reason
          + ", pc=0x" + BigInt(result.pc).toString(16)
          + ", dispatches=" + result.dispatches + ", callDepth=" + result.callDepth + ")");
      }`;
const neu=`      if (!result.returned) {
        const lastBatch = result.lastBatch ? (result.lastBatch.file || (result.lastBatch.start + "-" + result.lastBatch.end)) : null;
        const lastPc = result.lastPc != null ? "0x" + BigInt(result.lastPc).toString(16) : null;
        throw new RangeError("Nested guest call did not return cleanly (reason=" + result.reason
          + ", pc=0x" + BigInt(result.pc).toString(16)
          + ", dispatches=" + result.dispatches + ", callDepth=" + result.callDepth
          + ", lastPc=" + lastPc + ", lastBatch=" + lastBatch + ")");
      }`;
function rep(old,neu){ if(s.includes(old)){s=s.replace(old,neu);return;} const o2=old.replace(/\n/g,'\r\n'), n2=neu.replace(/\n/g,'\r\n'); if(s.includes(o2)){s=s.replace(o2,n2);return;} throw new Error('not found'); }
rep(old,neu);
fs.writeFileSync(p,s); console.log('ok');
