import fs from 'node:fs';
const p = 'C:/Users/sriha.ranimwk/Desktop/eaglerrock2/build/android/payload/code/eaglerock-runtime-manifest.json';
const d = JSON.parse(fs.readFileSync(p,'utf8'));
const libs = d.libraries || [];
for (let i=0;i<libs.length;i++){
  const l=libs[i];
  const name=l.name||l.soname||l.path||'?';
  if (String(name).includes('c++_shared') || String(name).includes('minecraftpe') || String(name).toLowerCase().includes('fmod')) {
    console.log(i, name, 'init=', l.init, 'initArray=', (l.initArray||[]).length, 'finiArray=', (l.finiArray||[]).length, 'loadBias=', l.loadBias, 'path=', l.path);
  }
}
console.log('TOTAL', libs.length);
console.log('ORDER:');
libs.forEach((l,i)=>console.log(' ',i, l.name||l.soname||l.path));
