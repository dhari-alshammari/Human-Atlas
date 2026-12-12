// Writes the Arabic names of the added pieces (scripts/terms-ar-added.json) into app/terms-ar.json, keyed by the full
// English name: «العصب الوركي (عرق النسا) – الجهة اليمنى» for "Right sciatic nerve". Stops if a piece has no Arabic name.
//   node scripts/add-arabic-terms.mjs
import fs from 'node:fs';
const atlas = JSON.parse(fs.readFileSync(new URL('../public/models/atlas.json', import.meta.url), 'utf8'));
const added = JSON.parse(fs.readFileSync(new URL('./terms-ar-added.json', import.meta.url), 'utf8'));
const termsUrl = new URL('../app/terms-ar.json', import.meta.url);
const terms = JSON.parse(fs.readFileSync(termsUrl, 'utf8'));
const missing = [];
let count = 0;
for (const part of atlas.parts.filter(p => p.source)) {
  const side = /^(Left|Right) /.exec(part.name)?.[1];
  const key = part.name.replace(/^(Left|Right) /, '').toLowerCase();
  const arabic = added[key];
  if (!arabic) { missing.push(part.name); continue; }
  terms[part.name.toLowerCase()] = side ? `${arabic} – الجهة ${side === 'Right' ? 'اليمنى' : 'اليسرى'}` : arabic;
  count++;
}
if (missing.length) { console.error('No Arabic name for:', [...new Set(missing)].join('; ')); process.exit(1); }
fs.writeFileSync(termsUrl, JSON.stringify(terms, null, 1) + '\n');
console.log(`${count} Arabic names written`);
