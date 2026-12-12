// Fits Z-Anatomy pieces onto the male BodyParts3D model (owner request 2026-12-12). Z-Anatomy is built on BodyParts3D,
// but it was moved into Blender (metres, Z up); our model is in metres, Y up, resting on the stage. One similarity
// transform (uniform scale, rotation, translation, never a reflection) is found from the bones both models share
// (Umeyama on their box centres), and its error on every shared bone is reported.
//   node scripts/fit-z-anatomy.mjs EXPORT_FOLDER   → prints the fit and writes EXPORT_FOLDER/fit.json
import fs from 'node:fs';

const dir = process.argv[2];
const atlas = JSON.parse(fs.readFileSync(new URL('../public/models/atlas.json', import.meta.url), 'utf8'));
const { bones } = JSON.parse(fs.readFileSync(`${dir}/pieces.json`, 'utf8'));
export const englishName = (zName) => {
  const m = /^(.*)\.(l|r)$/.exec(zName);
  if (!m) return zName;
  const rest = m[1].charAt(0).toLowerCase() + m[1].slice(1);
  return `${m[2] === 'l' ? 'Left' : 'Right'} ${rest}`;
};
const byName = new Map(atlas.parts.map((p) => [p.name.toLowerCase(), p]));
const centre = (min, max) => min.map((v, i) => (v + max[i]) / 2);
const pairs = [];
for (const bone of bones) {
  const part = byName.get(englishName(bone.name).toLowerCase());
  if (!part || part.system !== 'skeletal') continue;
  pairs.push({ name: part.name, z: centre(bone.min, bone.max), a: centre(part.bounds[0], part.bounds[1]),
    zSize: bone.max.map((v, i) => v - bone.min[i]), aSize: part.bounds[1].map((v, i) => v - part.bounds[0][i]) });
}

// Umeyama similarity: a ≈ s·R·z + t.
const mean = (pts) => [0, 1, 2].map((k) => pts.reduce((s, p) => s + p[k], 0) / pts.length);
function umeyama(P) {
  const mz = mean(P.map((p) => p.z)), ma = mean(P.map((p) => p.a));
  const Z = P.map((p) => p.z.map((v, k) => v - mz[k])), A = P.map((p) => p.a.map((v, k) => v - ma[k]));
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < Z.length; i++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r][c] += A[i][r] * Z[i][c] / Z.length;
  const { U, V, s } = svd3(S);
  const d = Math.sign(det(U) * det(V)) || 1;
  const D = [1, 1, d];
  const R = mul(mul(U, [[D[0], 0, 0], [0, D[1], 0], [0, 0, D[2]]]), transpose(V));
  const varZ = Z.reduce((sum, p) => sum + p[0] ** 2 + p[1] ** 2 + p[2] ** 2, 0) / Z.length;
  const scale = (s[0] * D[0] + s[1] * D[1] + s[2] * D[2]) / varZ;
  const Rmz = apply(R, mz);
  const t = ma.map((v, k) => v - scale * Rmz[k]);
  return { R, scale, t };
}
const transpose = (M) => M[0].map((_, c) => M.map((row) => row[c]));
const mul = (A, B) => A.map((row) => B[0].map((_, c) => row.reduce((s, v, k) => s + v * B[k][c], 0)));
const apply = (M, v) => M.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
// SVD of a 3×3 matrix through the eigenvectors of SᵀS (Jacobi), enough for a well-conditioned fit.
function svd3(S) {
  const StS = mul(transpose(S), S);
  const { vectors, values } = jacobi(StS);
  const order = [0, 1, 2].sort((a, b) => values[b] - values[a]);
  const V = transpose(order.map((i) => vectors.map((row) => row[i])));
  const s = order.map((i) => Math.sqrt(Math.max(values[i], 0)));
  const U = transpose([0, 1, 2].map((k) => { const col = apply(S, V.map((row) => row[k])); const n = Math.hypot(...col) || 1; return col.map((v) => v / n); }));
  return { U, V, s };
}
function jacobi(M) {
  const a = M.map((r) => [...r]), v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    for (let p = 0; p < 2; p++) for (let q = p + 1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
    }
  }
  return { vectors: v, values: [a[0][0], a[1][1], a[2][2]] };
}

const fit = umeyama(pairs);
const errors = pairs.map((p) => { const q = apply(fit.R, p.z).map((v, k) => fit.scale * v + fit.t[k]); return { name: p.name, mm: 1000 * Math.hypot(...q.map((v, k) => v - p.a[k])) }; })
  .sort((x, y) => y.mm - x.mm);
const sorted = errors.map((e) => e.mm).sort((x, y) => x - y);
console.log(`shared bones: ${pairs.length}; scale ${fit.scale.toFixed(4)}; error median ${sorted[sorted.length >> 1].toFixed(1)} mm, 90% ${sorted[Math.floor(sorted.length * 0.9)].toFixed(1)} mm, max ${sorted.at(-1).toFixed(1)} mm`);
console.log('rotation', fit.R.map((r) => r.map((v) => v.toFixed(3)).join(' ')).join(' | '));
console.log('worst:', errors.slice(0, 8).map((e) => `${e.name} ${e.mm.toFixed(1)}`).join('; '));
fs.writeFileSync(`${dir}/fit.json`, JSON.stringify({ ...fit, pairs: pairs.length, errors }));
