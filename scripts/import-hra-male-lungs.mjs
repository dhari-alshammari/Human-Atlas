/** Adds the outer surface of the lungs to the male BodyParts3D model (owner request 2026-12-12). BodyParts3D models the
 * lungs only by their airway, artery and vein trees, so the organs view showed branches, not lungs.
 *
 * Source: Human Reference Atlas (HuBMAP), «3D Reference Organ Set for Male», united male v1.10, CC BY 4.0
 * (cdn.humanatlas.io/digital-objects/ref-organ/united-male/v1.10/assets/3d-vh-m-united.glb), built on the Visible Human
 * Male of the U.S. National Library of Medicine. Only the bronchopulmonary segments are taken (not the hilum, whose
 * airways and vessels our model already has); they are joined into the five lobes. Attribution: public/ATTRIBUTION.md.
 *
 * Placing, like the female model's borrowed parts: each lung is placed onto this body's own tree of the same lung (its
 * bronchi, arteries and veins reach to about a centimetre under the lung surface), with one uniform scale and a
 * translation, so the lung keeps its shape. The tree's extent is taken from its airways only (the big arteries and veins
 * of the lung run on to the heart). Both sources are in metres with Y up and the front towards +Z.
 * The script reports how much of the tree ends inside the new lung, and how much of the heart does (it should not).
 *
 *   node scripts/import-hra-male-lungs.mjs SOURCE.glb
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {MeshoptEncoder} from 'meshoptimizer';

await MeshoptEncoder.ready;
const input = process.argv[2];
const base = new URL('../public/models/', import.meta.url);
const atlas = JSON.parse(fs.readFileSync(new URL('atlas.json', base), 'utf8'));
if (atlas.parts.some(p => p.source === 'hra-male')) { console.log('The HuBMAP lungs are already in atlas.json'); process.exit(0); }

// --- GLB ----------------------------------------------------------------------------------------------------------
const file = fs.readFileSync(input);
let cursor = 12, json = null, bin = null;
while (cursor + 8 <= file.length) {
  const length = file.readUInt32LE(cursor), type = file.readUInt32LE(cursor + 4), body = file.subarray(cursor + 8, cursor + 8 + length);
  if (type === 0x4e4f534a) json = JSON.parse(body.toString('utf8')); else if (type === 0x004e4942) bin = body;
  cursor += 8 + length;
}
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
const READ = { 5121: o => data.getUint8(o), 5123: o => data.getUint16(o, true), 5125: o => data.getUint32(o, true), 5126: o => data.getFloat32(o, true) };
const WIDTH = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
const accessor = (index) => {
  const a = json.accessors[index], size = COMPONENTS[a.type], width = WIDTH[a.componentType], read = READ[a.componentType];
  const out = new Float64Array(a.count * size), view = json.bufferViews[a.bufferView];
  const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = view.byteStride ?? size * width;
  for (let i = 0; i < a.count; i++) for (let c = 0; c < size; c++) out[i * size + c] = read(start + i * stride + c * width);
  return out;
};
const local = (node) => {
  if (node.matrix) return node.matrix.slice();
  const t = node.translation ?? [0, 0, 0], r = node.rotation ?? [0, 0, 0, 1], s = node.scale ?? [1, 1, 1];
  const [x, y, z, w] = r, x2 = x + x, y2 = y + y, z2 = z + z, xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  return [(1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0, (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0, t[0], t[1], t[2], 1];
};
const multiply = (a, b) => { const r = new Array(16); for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) r[c * 4 + row] = a[row] * b[c * 4] + a[4 + row] * b[c * 4 + 1] + a[8 + row] * b[c * 4 + 2] + a[12 + row] * b[c * 4 + 3]; return r; };
const apply = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];

// The lobes: every bronchopulmonary segment under the lobe node (not the hilum).
const LOBES = {
  VH_M_lungs_R_upper_lobe: ['Upper lobe of right lung', 'right lung'], VH_M_lungs_R_middle_lobe: ['Middle lobe of right lung', 'right lung'],
  VH_M_lungs_R_lower_lobe: ['Lower lobe of right lung', 'right lung'], VH_M_lungs_L_upper_lobe: ['Upper lobe of left lung', 'left lung'],
  VH_M_lungs_L_lower_lobe: ['Lower lobe of left lung', 'left lung'],
};
const lobes = Object.fromEntries(Object.keys(LOBES).map(k => [k, { positions: [], indices: [] }]));
const walk = (index, parent, lobe) => {
  const node = json.nodes[index], world = multiply(parent, local(node));
  const here = LOBES[node.name] ? node.name : lobe;
  if (here && node.mesh !== undefined && /bronchopulmonary_segment/.test(node.name)) {
    for (const primitive of json.meshes[node.mesh].primitives) {
      const pos = accessor(primitive.attributes.POSITION), idx = accessor(primitive.indices), target = lobes[here];
      const offset = target.positions.length / 3;
      for (let i = 0; i < pos.length; i += 3) target.positions.push(...apply(world, pos[i], pos[i + 1], pos[i + 2]));
      for (const i of idx) target.indices.push(i + offset);
    }
  }
  for (const child of node.children ?? []) walk(child, world, here);
};
for (const root of json.scenes[json.scene ?? 0].nodes) walk(root, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], null);

// --- placing ------------------------------------------------------------------------------------------------------
const box = (points) => { const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < points.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], points[i + k]); max[k] = Math.max(max[k], points[i + k]); } return [min, max]; };
// The lung's own airways give its extent; its arteries and veins are left out, because the big ones run on to the heart.
const conceptBox = (name) => {
  const ids = new Set(atlas.concepts.find(c => c.name.toLowerCase() === name).elements);
  const parts = atlas.parts.filter(p => ids.has(p.id) && p.system === 'respiratory');
  return { parts, box: box(parts.flatMap(p => [...p.bounds[0], ...p.bounds[1]])) };
};
const MARGIN = 0.008; // the trees end about a centimetre under the lung surface
const placed = {};
const report = [];
for (const side of ['right lung', 'left lung']) {
  const names = Object.keys(LOBES).filter(k => LOBES[k][1] === side);
  const all = names.flatMap(k => lobes[k].positions);
  const [hMin, hMax] = box(all);
  const { parts: tree, box: [tMin, tMax] } = conceptBox(side);
  const ratios = [0, 1, 2].map(k => (tMax[k] - tMin[k] + 2 * MARGIN) / (hMax[k] - hMin[k]));
  const scale = ratios.reduce((s, r) => s + r, 0) / 3;
  const hC = hMin.map((v, k) => (v + hMax[k]) / 2), tC = tMin.map((v, k) => (v + tMax[k]) / 2);
  const move = (x, y, z) => [x, y, z].map((v, k) => tC[k] + scale * (v - hC[k]));
  for (const name of names) {
    const p = lobes[name].positions, out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) out.set(move(p[i], p[i + 1], p[i + 2]), i);
    placed[name] = { positions: out, indices: Uint32Array.from(lobes[name].indices) };
  }
  report.push({ side, scale, ratios, tree });
}

// --- checks: how much of the tree is inside the lung, and how much of the heart -------------------------------------
const meshesOf = (side) => Object.keys(LOBES).filter(k => LOBES[k][1] === side).map(k => placed[k]);
const inside = (point, meshes) => {
  // Ray along +X: an odd number of crossings is inside.
  let crossings = 0;
  for (const { positions: p, indices: t } of meshes) for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
    const ay = p[a + 1], az = p[a + 2], by = p[b + 1], bz = p[b + 2], cy = p[c + 1], cz = p[c + 2];
    const d = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    if (Math.abs(d) < 1e-14) continue;
    const u = ((point[1] - ay) * (cz - az) - (point[2] - az) * (cy - ay)) / d, v = ((by - ay) * (point[2] - az) - (bz - az) * (point[1] - ay)) / d;
    if (u < 0 || v < 0 || u + v > 1) continue;
    const x = p[a] + u * (p[b] - p[a]) + v * (p[c] - p[a]);
    if (x > point[0]) crossings++;
  }
  return crossings % 2 === 1;
};
const centre = (part) => part.bounds[0].map((v, k) => (v + part.bounds[1][k]) / 2);
const heart = atlas.parts.filter(p => new Set(atlas.concepts.find(c => c.name === 'heart').elements).has(p.id) && p.system === 'cardiac');
for (const r of report) {
  const meshes = meshesOf(r.side);
  const treeIn = r.tree.filter(p => inside(centre(p), meshes)).length;
  const heartIn = heart.filter(p => inside(centre(p), meshes)).length;
  console.log(`${r.side}: scale ${r.scale.toFixed(3)} (axes ${r.ratios.map(v => v.toFixed(2)).join('/')}); tree parts inside ${treeIn}/${r.tree.length}; heart parts inside ${heartIn}/${heart.length}`);
}

// --- packing ------------------------------------------------------------------------------------------------------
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
const raw = [];
let size = 0;
const put = (bytes) => { const offset = size; raw.push(Buffer.from(bytes)); size += bytes.length; const pad = (4 - (bytes.length % 4)) % 4; if (pad) { raw.push(Buffer.alloc(pad)); size += pad; } return offset; };
Object.entries(placed).forEach(([key, { positions, indices }], number) => {
  const [min, max] = box(positions);
  const normals = normalsOf(positions, indices);
  const [remap, count] = MeshoptEncoder.reorderMesh(indices, true, true);
  const pos = new Uint16Array(count * 4), nor = new Int8Array(count * 4);
  for (let v = 0; v < positions.length / 3; v++) {
    const to = remap[v]; if (to === 0xffffffff) continue;
    for (let k = 0; k < 3; k++) { pos[to * 4 + k] = Math.round(Math.min(1, Math.max(0, (positions[v * 3 + k] - min[k]) / ((max[k] - min[k]) || 1))) * 65535); nor[to * 4 + k] = Math.round(normals[v * 3 + k] * 127); }
  }
  const v = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(pos.buffer), count, 8, 'ATTRIBUTES');
  const n = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(nor.buffer), count, 4, 'ATTRIBUTES');
  const i = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(indices.buffer), indices.length, 4, 'TRIANGLES');
  pieces.push({ id: `HRAM${String(number + 1).padStart(4, '0')}`, name: LOBES[key][0], conceptId: `HRA-male:${key}`, system: 'respiratory', source: 'hra-male',
    chunk: atlas.chunks.length, vertexCount: count, indexCount: indices.length, bounds: [min, max],
    packed: { vertices: count, v: [put(v), v.length], n: [put(n), n.length], i: [put(i), i.length] }, lung: LOBES[key][1] });
});
const zipped = gzipSync(Buffer.concat(raw), { level: 9 });
const name = `body-1-${atlas.chunks.length}-${crypto.createHash('sha256').update(zipped).digest('hex').slice(0, 10)}.bin.gz`;
fs.writeFileSync(new URL(name, base), zipped);
atlas.chunks.push({ url: `/models/${name}`, gzip: `/models/${name}`, bytes: size, gzipBytes: zipped.length, group: 1 });
for (const piece of pieces) {
  const lung = piece.lung; delete piece.lung;
  atlas.parts.push(piece);
  // The lobes belong to their lung, so the organs view, the natural colours and the doctor's highlight include them.
  atlas.concepts.find(c => c.name.toLowerCase() === lung).elements.push(piece.id);
  atlas.concepts.push({ id: `HRA-male:${piece.name.toLowerCase()}`, name: piece.name.toLowerCase(), elements: [piece.id] });
  atlas.triangles += piece.indexCount / 3;
}
fs.writeFileSync(new URL('atlas.json', base), JSON.stringify(atlas));
console.log(`added ${pieces.length} lobes, ${pieces.reduce((s, p) => s + p.indexCount / 3, 0)} triangles, one file of ${(zipped.length / 1e6).toFixed(2)} MB`);
