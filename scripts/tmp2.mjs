import fs from 'node:fs';
const d=JSON.parse(fs.readFileSync('build/android/translated/006-libc___shared.so/image-manifest.json','utf8'));
const s=JSON.stringify(d);
const idx=s.indexOf('init');
console.log(idx);
console.log(s.slice(Math.max(0,idx-100), idx+400));
