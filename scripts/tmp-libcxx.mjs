import fs from 'node:fs';
const d=JSON.parse(fs.readFileSync('build/android/payload/code/eaglerock-runtime-manifest.json','utf8'));
console.log(d.libraries.map(l=>l.name||l.path||l.soname).filter(Boolean).slice(0,20));
const lib=d.libraries.find(l=>(l.name||l.path||l.soname||'').includes('c++_shared'));
console.log('found', !!lib);
