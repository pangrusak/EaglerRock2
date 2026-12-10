import fs from 'node:fs';
const d=JSON.parse(fs.readFileSync(String.raw`C:\Users\sriha.ranimwk\Desktop\eaglerrock2\build\android\payload\code\eaglerock-runtime-manifest.json`,'utf8'));
const libs=d.libraries||[];
for(let i=0;i<libs.length;i++){
  const l=libs[i];
  const name=l.name||l.soname||l.path||'?';
  if(name.includes('libc++_shared') || name.includes('minecraft') || name.includes('fmod') || i<5){
    console.log(i, name, 'path=', l.path, 'loadBias=', l.loadBias, 'init=', l.init, 'initArray=', (l.initArray||l.init_array||[]).length);
  }
}
console.log('--- total', libs.length);
