/** Adds Z-Anatomy pieces the male BodyParts3D model lacks (owner request 2026-12-12): the nerves of the arms, legs and
 * trunk wall, the facial muscles and the muscles of chewing, and the thyroid gland.
 *
 * Source: Z-Anatomy, «The libre 3D atlas of anatomy», CC BY-SA 4.0 (github.com/Z-Anatomy/Models-of-human-anatomy),
 * itself built on BodyParts3D. Parts Z-Anatomy lists under other licences are not taken: no inner ear and no kidney
 * (both non-commercial). Cranial nerves (added later on 2026-12-12): the facial, trigeminal and vagus nerves and their
 * branches only, never the hearing and balance nerves. Z-LICENSE: CC BY-SA 4.0 for what was shared before 2027 (this copy,
 * commit bed2eb0, 2026-12-12), CC BY-NC-SA 4.0 from 2027, so never refresh from a later copy. Attribution:
 * public/ATTRIBUTION.md.
 *
 * Placing: Z-Anatomy reshaped some bones a little (its tibia is 2 cm shorter), so one transform is not enough.
 * 1. One similarity transform (uniform scale, rotation, translation, never a reflection) from the 103 bones both
 *    models share (scripts/fit-z-anatomy.mjs): Blender's Z up becomes our Y up, the size stays (scale 1.003).
 * 2. A smooth correction: 7 points per shared bone (its box centre and the centres of its six faces) say where that
 *    bone is in our model; every vertex moves by the Gaussian-weighted mean of the nearby points' differences
 *    (σ 4 cm), so a nerve follows the bones around it, without tearing, folding or a change of shape.
 * Then each piece is simplified with the same 0.2 % error bound as the rest of the model, and packed like
 * scripts/pack-models.mjs into new files of its own, so the first view's files are unchanged.
 *
 *   node scripts/import-z-anatomy.mjs EXPORT_FOLDER   (EXPORT_FOLDER: pieces.json, pieces.bin and fit.json)
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {MeshoptEncoder, MeshoptSimplifier} from 'meshoptimizer';

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const dir = process.argv[2];
const base = new URL('../public/models/', import.meta.url);
const atlas = JSON.parse(fs.readFileSync(new URL('atlas.json', base), 'utf8'));
if (atlas.parts.some(p => p.source === 'z-anatomy')) { console.log('Z-Anatomy pieces are already in atlas.json'); process.exit(0); }
const exported = JSON.parse(fs.readFileSync(`${dir}/pieces.json`, 'utf8'));
const blob = fs.readFileSync(`${dir}/pieces.bin`);
const fit = JSON.parse(fs.readFileSync(`${dir}/fit.json`, 'utf8'));

// --- names --------------------------------------------------------------------------------------------------------
const SPELLING = { Bucinator: 'Buccinator' };
const englishName = (zName) => {
  const m = /^(.*)\.(l|r)$/.exec(zName);
  let rest = (m ? m[1] : zName).replace(/ muscle$/, '').replace(/^\((.*)\)$/, '$1').replace(/ \((?:[IVX]+)\)$/, '');
  rest = SPELLING[rest] ?? rest;
  if (!m) return rest;
  return `${m[2] === 'l' ? 'Left' : 'Right'} ${rest.charAt(0).toLowerCase()}${rest.slice(1)}`;
};
const SYSTEM = { nerve: 'peripheral', cranial: 'peripheral', face: 'muscular', chewing: 'muscular', gland: 'endocrine' };

// --- placing ------------------------------------------------------------------------------------------------------
const global = (v) => fit.R.map((r, k) => fit.scale * (r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) + fit.t[k]);
const byName = new Map(atlas.parts.map(p => [p.name.toLowerCase(), p]));
const anchors = [];
for (const bone of exported.bones) {
  const part = byName.get(englishName(bone.name).toLowerCase());
  if (!part || part.system !== 'skeletal') continue;
  const zMin = global(bone.min), zMax = global(bone.max);
  const zLo = zMin.map((v, k) => Math.min(v, zMax[k])), zHi = zMin.map((v, k) => Math.max(v, zMax[k]));
  const [aLo, aHi] = part.bounds;
  const point = (lo, hi, axis, end) => lo.map((v, k) => (k === axis ? (end < 0 ? v : end > 0 ? hi[k] : (v + hi[k]) / 2) : (v + hi[k]) / 2));
  for (const [axis, end] of [[0, 0], [0, -1], [0, 1], [1, -1], [1, 1], [2, -1], [2, 1]]) {
    const z = point(zLo, zHi, axis, end), a = point(aLo, aHi, axis, end);
    anchors.push({ z, d: a.map((v, k) => v - z[k]) });
  }
}
const SIGMA = 0.04, NEAR = 3 * SIGMA;
const place = (v) => {
  const g = global(v);
  let w = 0; const d = [0, 0, 0];
  for (const anchor of anchors) {
    const dx = g[0] - anchor.z[0], dy = g[1] - anchor.z[1], dz = g[2] - anchor.z[2];
    const r2 = dx * dx + dy * dy + dz * dz;
    if (r2 > NEAR * NEAR) continue;
    const weight = Math.exp(-r2 / (2 * SIGMA * SIGMA));
    w += weight; d[0] += weight * anchor.d[0]; d[1] += weight * anchor.d[1]; d[2] += weight * anchor.d[2];
  }
  // Far from every bone the correction fades out instead of jumping.
  const share = w / (w + 0.05);
  return w ? g.map((value, k) => value + share * d[k] / w) : g;
};

// --- pieces -------------------------------------------------------------------------------------------------------
const normalsOf = (positions, indices) => {
  const n = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    const e1 = [0, 1, 2].map(k => positions[b + k] - positions[a + k]), e2 = [0, 1, 2].map(k => positions[c + k] - positions[a + k]);
    const cross = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k++) n[i + k] += cross[k];
  }
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  return n;
};
const pieces = [];
let sourceTriangles = 0, keptTriangles = 0;
exported.pieces.forEach((piece, number) => {
  if (piece.empty) return;
  const raw = new Float32Array(blob.buffer.slice(blob.byteOffset + piece.offset, blob.byteOffset + piece.offset + piece.vertices * 12));
  const tri = new Uint32Array(blob.buffer.slice(blob.byteOffset + piece.offset + piece.vertices * 12, blob.byteOffset + piece.offset + piece.vertices * 12 + piece.indices * 4));
  const positions = new Float32Array(raw.length);
  for (let v = 0; v < piece.vertices; v++) positions.set(place([raw[v * 3], raw[v * 3 + 1], raw[v * 3 + 2]]), v * 3);
  // Same bound as the rest of the model: 0.2 % of the piece's size.
  const [simplified] = MeshoptSimplifier.simplify(tri, positions, 3, 0, 0.002, ['LockBorder']);
  const indices = simplified.length >= 3 ? simplified : tri;
  sourceTriangles += tri.length / 3; keptTriangles += indices.length / 3;
  const normals = normalsOf(positions, indices);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], positions[i + k]); max[k] = Math.max(max[k], positions[i + k]); }
  const system = piece.name.startsWith('Epicranial aponeurosis') ? 'connective' : SYSTEM[piece.kind];
  pieces.push({ part: { id: `ZA${String(number + 1).padStart(4, '0')}`, name: englishName(piece.name), conceptId: `Z-Anatomy:${piece.name}`,
    system, source: 'z-anatomy', bounds: [min, max] }, positions, normals, indices, kind: piece.kind });
});

// --- packing (the format of scripts/pack-models.mjs) -------------------------------------------------------------
const encode = ({ part, positions, normals, indices }) => {
  const [remap, count] = MeshoptEncoder.reorderMesh(indices, true, true);
  const [min, max] = part.bounds;
  const pos = new Uint16Array(count * 4), nor = new Int8Array(count * 4);
  for (let v = 0; v < positions.length / 3; v++) {
    const to = remap[v];
    if (to === 0xffffffff) continue;
    for (let k = 0; k < 3; k++) {
      const span = max[k] - min[k] || 1;
      pos[to * 4 + k] = Math.round(Math.min(1, Math.max(0, (positions[v * 3 + k] - min[k]) / span)) * 65535);
      nor[to * 4 + k] = Math.round(normals[v * 3 + k] * 127);
    }
  }
  return { count, indexCount: indices.length,
    v: MeshoptEncoder.encodeGltfBuffer(new Uint8Array(pos.buffer), count, 8, 'ATTRIBUTES'),
    n: MeshoptEncoder.encodeGltfBuffer(new Uint8Array(nor.buffer), count, 4, 'ATTRIBUTES'),
    i: MeshoptEncoder.encodeGltfBuffer(new Uint8Array(indices.buffer), indices.length, 4, 'TRIANGLES') };
};
// Each kind in files of its own, in the view that shows it: muscles (group 0), the thyroid (1), the nerves (2).
const GROUP = { face: 0, chewing: 0, gland: 1, nerve: 2, cranial: 2 };
const TARGET = 1.6e6;
const newChunks = [];
let current = null;
const flush = () => {
  if (!current) return;
  const raw = Buffer.concat(current.pieces);
  const zipped = gzipSync(raw, { level: 9 });
  const hash = crypto.createHash('sha256').update(zipped).digest('hex').slice(0, 10);
  const name = `body-${current.group}-${atlas.chunks.length + newChunks.length}-${hash}.bin.gz`;
  fs.writeFileSync(new URL(name, base), zipped);
  newChunks.push({ url: `/models/${name}`, gzip: `/models/${name}`, bytes: raw.length, gzipBytes: zipped.length, group: current.group });
  current = null;
};
for (const piece of [...pieces].sort((a, b) => GROUP[a.kind] - GROUP[b.kind])) {
  const group = GROUP[piece.kind];
  if (current && (current.group !== group || current.size >= TARGET)) flush();
  if (!current) current = { group, pieces: [], size: 0 };
  const { count, indexCount, v, n, i } = encode(piece);
  const put = (bytes) => { const offset = current.size; current.pieces.push(Buffer.from(bytes)); current.size += bytes.length; const pad = (4 - (bytes.length % 4)) % 4; if (pad) { current.pieces.push(Buffer.alloc(pad)); current.size += pad; } return offset; };
  Object.assign(piece.part, { chunk: atlas.chunks.length + newChunks.length, vertexCount: count, indexCount,
    packed: { vertices: count, v: [put(v), v.length], n: [put(n), n.length], i: [put(i), i.length] } });
}
flush();

// --- manifest ------------------------------------------------------------------------------------------------------
const added = pieces.map(p => p.part);
atlas.parts.push(...added);
atlas.chunks.push(...newChunks);
const concepts = new Map();
for (const part of added) {
  const name = part.name.replace(/^(Left|Right) /, '').toLowerCase();
  if (!concepts.has(name)) concepts.set(name, []);
  concepts.get(name).push(part.id);
}
atlas.concepts.push(...[...concepts].map(([name, elements]) => ({ id: `Z-Anatomy:${name}`, name, elements })));
atlas.triangles += keptTriangles;
atlas.sourceTriangles += sourceTriangles;
atlas.scope = `Adult male reference anatomy · ${atlas.parts.length.toLocaleString('en')} meshes (BodyParts3D, with nerves, facial and chewing muscles and the thyroid from Z-Anatomy)`;
fs.writeFileSync(new URL('atlas.json', base), JSON.stringify(atlas));
const mb = (bytes) => (bytes / 1e6).toFixed(2);
const byKind = pieces.reduce((all, p) => { all[p.kind] = (all[p.kind] || 0) + 1; return all; }, {});
console.log(`added ${added.length} pieces ${JSON.stringify(byKind)}; ${keptTriangles} triangles (from ${sourceTriangles}); ${newChunks.length} new files, ${mb(newChunks.reduce((s, c) => s + c.gzipBytes, 0))} MB`,
  JSON.stringify(newChunks.map(c => [c.group, mb(c.gzipBytes)])), `anchors ${anchors.length}`);
