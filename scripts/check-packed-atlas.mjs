// Checks the packed male model (format meshopt-1) the way the browser reads it: every part decodes, its triangles point
// at its own vertices, ids are unique, every concept's elements exist, and the triangle count adds up.
//   node scripts/check-packed-atlas.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {MeshoptDecoder} from 'meshoptimizer';
await MeshoptDecoder.ready;
const base = new URL('../public/models/', import.meta.url);
const atlas = JSON.parse(fs.readFileSync(new URL('atlas.json', base), 'utf8'));
assert.equal(atlas.format, 'meshopt-1');
const files = atlas.chunks.map(c => { const raw = gunzipSync(fs.readFileSync(new URL(c.gzip.split('/').pop(), base))); assert.equal(raw.length, c.bytes); return raw; });
const ids = new Set(atlas.parts.map(p => p.id));
assert.equal(ids.size, atlas.parts.length, 'part ids are unique');
let triangles = 0;
for (const p of atlas.parts) {
  assert.ok(p.name.trim() && p.system, `${p.id}: name and system`);
  const raw = files[p.chunk], { vertices, v, n, i } = p.packed;
  const slice = ([offset, length]) => raw.subarray(offset, offset + length);
  const pos = new Uint8Array(vertices * 8), nor = new Uint8Array(vertices * 4), idx = new Uint8Array(p.indexCount * 4);
  MeshoptDecoder.decodeGltfBuffer(pos, vertices, 8, slice(v), 'ATTRIBUTES');
  MeshoptDecoder.decodeGltfBuffer(nor, vertices, 4, slice(n), 'ATTRIBUTES');
  MeshoptDecoder.decodeGltfBuffer(idx, p.indexCount, 4, slice(i), 'TRIANGLES');
  const indices = new Uint32Array(idx.buffer);
  assert.ok(indices.length >= 3 && indices.length % 3 === 0, `${p.id}: triangles`);
  for (const index of indices) assert.ok(index < vertices, `${p.id}: a triangle points outside its vertices`);
  for (let k = 0; k < 3; k++) assert.ok(Number.isFinite(p.bounds[0][k]) && p.bounds[1][k] >= p.bounds[0][k], `${p.id}: bounds`);
  triangles += p.indexCount / 3;
}
for (const c of atlas.concepts) { assert.ok(c.elements.length, `${c.id}: empty`); for (const id of c.elements) assert.ok(ids.has(id), `${c.id}: missing ${id}`); }
assert.equal(triangles, atlas.triangles, 'triangle count');
const added = atlas.parts.filter(p => p.source);
console.log(`OK: ${atlas.parts.length} parts (${added.length} added: ${[...new Set(added.map(p => p.source))].join(', ')}), ${atlas.concepts.length} concepts, ${atlas.chunks.length} files, ${triangles} triangles`);
