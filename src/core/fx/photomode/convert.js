// photomode/convert.js — flattens the live scene into ONE world-space triangle soup for the path tracer.
//
// Output (all typed arrays, sized exactly):
//   positions Float32Array(3V)          -> BVH (worker) + position texture
//   index     Uint32Array(3T)
//   attr      Uint32Array(W*H*4*2)       -> the tracer's attribute array, PACKED (r5): 2 RGBA32UI layers = 32 B / vertex
//             (was 4 RGBA32F layers = 64 B: one GL texture is capped at ~1.25 GB on ANGLE / D3D11, measured, so the
//             traced scene was limited to ~19.5 M vertices; packed: ~39 M). Decoded per vertex in ptshader.js into the
//             library's 4 logical layers: 0 normal.xyz + translucency | 1 tangent.xyzw | 2 (u, v, metalness mult,
//             emission mask) | 3 (tint rgb, roughness mult). See packVertex below.
//   matIndex  Uint16Array(V)             material per vertex (the tracer reads the face's first vertex)
//   materials MeshPhysicalMaterial[]     stand-ins (see materials.js)
//
// Handled: InstancedMesh (expanded, instanceColor), multi-material groups, drawRange, mirrored transforms,
// missing normals / uvs, interleaved attributes, normal-mapped geometry without tangents (fast per-geometry
// tangents), triplanar library rocks (object-space box projection, de-indexed per face axis), terrain splat /
// procedural mosaic (top-down capture tiles, see bake.js), wet exposure from the rain-occlusion map.
// Skipped: sky, points/lines/sprites, weather (rain, mist, splashes, drips, lamp glow), smoke/incense, koi,
// any other custom ShaderMaterial, invisible / colourless proxies.
import * as THREE from 'three';
import { meanCaptureJobs, MOSS_LO, MOSS_HI } from './materials.js';
import { HALL } from '../../../layout.js';
import { studyCamProtect } from './ptshader.js';

// r7 s3 WOOD LOOK (materials.js addWoodVariants): the study / desk room keeps the ORIGINAL wood variants (the approved desk frame):
// inside the hall footprint east of the study screen (x > HALL.center.x + studyScreen.xr - 0.03 = -5.78), except the screen's own
// hall face (normal toward the main hall within 8 cm of the gate); everywhere else the derived block (+ woodOff)
const STUDY_X0 = HALL.center[0] + HALL.openings.studyScreen.xr - 0.03, STUDY_X1 = HALL.center[0] + HALL.colX[3] + 0.6;
const STUDY_Z0 = HALL.center[1] - 4.8, STUDY_Z1 = HALL.center[1] + 4.8, STUDY_Y1 = HALL.floorY + 6.5;
function inStudy(x, y, z, nx) {
  if (x <= STUDY_X0 || x >= STUDY_X1 || z <= STUDY_Z0 || z >= STUDY_Z1 || y >= STUDY_Y1) return false;
  return !(nx < -0.5 && x < STUDY_X0 + 0.08);
}

const _m = new THREE.Matrix4(), _mi = new THREE.Matrix4(), _n3 = new THREE.Matrix3(), _c = new THREE.Color();
const _rs = new THREE.Matrix4();   // r7 s3 GROUND V1 (re-seating, ?gtarget pages only)
const yieldUI = () => new Promise((r) => setTimeout(r, 0));

// ------------------------------------------------------------------------------------------------ packing (r5)
const _hf = new Float32Array(1), _hu = new Uint32Array(_hf.buffer);
/** float -> IEEE half bits (round to nearest, clamped to +-65000, NaN kept) */
export function toHalf(v) {
  if (v > 65000) v = 65000; else if (v < -65000) v = -65000;
  _hf[0] = v; const x = _hu[0];
  const s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
  if (e <= 0) { if (e < -10) return s; const mm = m | 0x800000, sh = 14 - e; return s | ((mm >>> sh) + ((mm >>> (sh - 1)) & 1)); }
  if (e >= 31) return s | (v !== v ? 0x7e00 : 0x7c00);
  return (s | (e << 10) | (m >>> 13)) + ((m >>> 12) & 1);
}
const half2 = (a, b) => (toHalf(a) | (toHalf(b) << 16)) >>> 0;
/** unit vector -> octahedral snorm16 x 2 (x low, y high: GLSL unpackSnorm2x16) */
export function octSnorm(x, y, z) {
  const l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let u = x / l, v = y / l;
  if (z < 0) { const pu = u, pv = v; u = (1 - Math.abs(pv)) * (pu >= 0 ? 1 : -1); v = (1 - Math.abs(pu)) * (pv >= 0 ? 1 : -1); }
  const a = Math.round(Math.max(-1, Math.min(1, u)) * 32767) & 0xffff, b = Math.round(Math.max(-1, Math.min(1, v)) * 32767) & 0xffff;
  return (a | (b << 16)) >>> 0;
}
/** bytes per traced vertex in the CPU buffers (packed attributes 32 + position 12 + material id 2 + capture 16) */
export const BYTES_PER_VERTEX = 62;

// ------------------------------------------------------------------------------------------------ attributes
/** dense Float32Array (itemSize n) of a BufferAttribute (handles interleaved, normalized ints). */
function dense(attr, n) {
  if (!attr) return null;
  const cnt = attr.count;
  if (!attr.isInterleavedBufferAttribute && attr.array instanceof Float32Array && attr.itemSize === n) return attr.array;
  const out = new Float32Array(cnt * n);
  const k = Math.min(n, attr.itemSize);
  for (let i = 0; i < cnt; i++) {
    for (let j = 0; j < k; j++) out[i * n + j] = attr.getComponent ? attr.getComponent(i, j) : (j === 0 ? attr.getX(i) : j === 1 ? attr.getY(i) : j === 2 ? attr.getZ(i) : attr.getW(i));
    for (let j = k; j < n; j++) out[i * n + j] = j === 3 ? 1 : 0;
  }
  return out;
}

/** per-vertex tangents (xyz + handedness w) from positions / normals / uvs (MikkTSpace-like accumulation). */
function computeTangents(pos, nrm, uv, idx, vCount) {
  const t1 = new Float32Array(vCount * 3), t2 = new Float32Array(vCount * 3);
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f], b = idx[f + 1], c = idx[f + 2];
    const x1 = pos[b * 3] - pos[a * 3], y1 = pos[b * 3 + 1] - pos[a * 3 + 1], z1 = pos[b * 3 + 2] - pos[a * 3 + 2];
    const x2 = pos[c * 3] - pos[a * 3], y2 = pos[c * 3 + 1] - pos[a * 3 + 1], z2 = pos[c * 3 + 2] - pos[a * 3 + 2];
    const s1 = uv[b * 2] - uv[a * 2], v1 = uv[b * 2 + 1] - uv[a * 2 + 1];
    const s2 = uv[c * 2] - uv[a * 2], v2 = uv[c * 2 + 1] - uv[a * 2 + 1];
    const det = s1 * v2 - s2 * v1;
    if (Math.abs(det) < 1e-12) continue;
    const r = 1 / det;
    const sx = (v2 * x1 - v1 * x2) * r, sy = (v2 * y1 - v1 * y2) * r, sz = (v2 * z1 - v1 * z2) * r;
    const tx = (s1 * x2 - s2 * x1) * r, ty = (s1 * y2 - s2 * y1) * r, tz = (s1 * z2 - s2 * z1) * r;
    for (const v of [a, b, c]) {
      t1[v * 3] += sx; t1[v * 3 + 1] += sy; t1[v * 3 + 2] += sz;
      t2[v * 3] += tx; t2[v * 3 + 1] += ty; t2[v * 3 + 2] += tz;
    }
  }
  const out = new Float32Array(vCount * 4);
  for (let v = 0; v < vCount; v++) {
    const nx = nrm[v * 3], ny = nrm[v * 3 + 1], nz = nrm[v * 3 + 2];
    let tx = t1[v * 3], ty = t1[v * 3 + 1], tz = t1[v * 3 + 2];
    const d = nx * tx + ny * ty + nz * tz;
    tx -= nx * d; ty -= ny * d; tz -= nz * d;
    let l = Math.hypot(tx, ty, tz);
    if (l < 1e-10) { // arbitrary frame
      if (Math.abs(ny) < 0.99) { tx = nz; ty = 0; tz = -nx; } else { tx = 1; ty = 0; tz = 0; }
      l = Math.hypot(tx, ty, tz) || 1;
    }
    tx /= l; ty /= l; tz /= l;
    // handedness: sign( dot( cross( n, t ), t2 ) )
    const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx;
    const w = cx * t2[v * 3] + cy * t2[v * 3 + 1] + cz * t2[v * 3 + 2] < 0 ? -1 : 1;
    out[v * 4] = tx; out[v * 4 + 1] = ty; out[v * 4 + 2] = tz; out[v * 4 + 3] = w;
  }
  return out;
}

/** triangle list of a geometry honouring groups / drawRange: { idx Uint32Array, slot Uint16Array (per tri) } */
function triangles(g, multi) {
  const index = g.index;
  const vCount = g.attributes.position.count;
  const total = index ? index.count : vCount;
  const ranges = [];
  if (multi && g.groups.length) for (const gr of g.groups) ranges.push([gr.start, Math.min(gr.start + gr.count, total), gr.materialIndex || 0]);
  else {
    const s = g.drawRange.start, e = Math.min(total, g.drawRange.start + g.drawRange.count);
    ranges.push([s, e, 0]);
  }
  let n = 0; for (const r of ranges) n += Math.max(0, Math.floor((r[1] - r[0]) / 3) * 3);
  const idx = new Uint32Array(n), slot = new Uint16Array(n / 3);
  let o = 0;
  const ia = index ? index.array : null;
  for (const [s, e, mi] of ranges) {
    const end = s + Math.floor((e - s) / 3) * 3;
    for (let i = s; i < end; i++) idx[o++] = ia ? ia[i] : i;
    slot.fill(mi, (o - (end - s)) / 3, o / 3);
  }
  return { idx, slot };
}

/**
 * Prepared (object-space) geometry: compact vertex arrays + index with each triangle's FIRST vertex owned by
 * the triangle's material slot (the tracer reads the material from faceIndices.x).
 */
/**
 * r7 P5b: normals for SMOOTH sheet leaves. Each vertex normal is kept where it lies within acos(cosMax) of the vertex's
 * area-weighted surface normal (sum of the adjacent face normals, winding-consistent = the tracer's geometric front);
 * beyond that it is rotated onto that cone (leafStrip / trueLeaf 'bent' crown blends), so no shading normal can point
 * below the face it shades (the r6 black-crown problem flat shading was guarding against). Object space, once per prep.
 */
function clampNormals(prep, cosMax, stats, label) {
  const { pos, nrm, idx, vCount } = prep;
  const acc = new Float64Array(vCount * 3);
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f] * 3, b = idx[f + 1] * 3, c = idx[f + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    for (const q of [a, b, c]) { acc[q] += fx; acc[q + 1] += fy; acc[q + 2] += fz; }
  }
  const out = new Float32Array(vCount * 3);
  const sinMax = Math.sqrt(Math.max(0, 1 - cosMax * cosMax));
  let clamped = 0, flipped = 0, sumDot = 0;
  for (let v = 0; v < vCount; v++) {
    const i = v * 3;
    let nx = nrm[i], ny = nrm[i + 1], nz = nrm[i + 2];
    const nl = Math.hypot(nx, ny, nz);
    let gx = acc[i], gy = acc[i + 1], gz = acc[i + 2];
    const gl = Math.hypot(gx, gy, gz);
    if (gl < 1e-20) { out[i] = nx; out[i + 1] = ny; out[i + 2] = nz; sumDot += 1; continue; }   // unused / degenerate vertex
    gx /= gl; gy /= gl; gz /= gl;
    if (nl < 1e-12) { out[i] = gx; out[i + 1] = gy; out[i + 2] = gz; clamped++; continue; }
    nx /= nl; ny /= nl; nz /= nl;
    const d = nx * gx + ny * gy + nz * gz;
    sumDot += d;
    if (d >= cosMax) { out[i] = nx; out[i + 1] = ny; out[i + 2] = nz; continue; }
    clamped++; if (d < 0) flipped++;
    let px = nx - d * gx, py = ny - d * gy, pz = nz - d * gz;
    const pl = Math.hypot(px, py, pz);
    if (pl < 1e-6) { out[i] = gx; out[i + 1] = gy; out[i + 2] = gz; continue; }
    px /= pl; py /= pl; pz /= pl;
    out[i] = gx * cosMax + px * sinMax; out[i + 1] = gy * cosMax + py * sinMax; out[i + 2] = gz * cosMax + pz * sinMax;
  }
  prep.nrmS = out;
  if (stats) {
    const L = stats.smoothLeafMeshes || (stats.smoothLeafMeshes = []);
    if (L.length < 40) L.push({ mat: label, v: vCount, meanDot: +(sumDot / Math.max(1, vCount)).toFixed(3), clampedPct: +(100 * clamped / Math.max(1, vCount)).toFixed(1), flippedPct: +(100 * flipped / Math.max(1, vCount)).toFixed(1) });
  }
}

function prepareStd(g, multi, needTangent) {
  const vCount = g.attributes.position.count;
  const pos = dense(g.attributes.position, 3);
  let nrm = dense(g.attributes.normal, 3);
  if (!nrm) { const c = g.clone(); c.computeVertexNormals(); nrm = dense(c.attributes.normal, 3); c.dispose(); }
  const uv = dense(g.attributes.uv, 2) || new Float32Array(vCount * 2);
  const col = g.attributes.color ? dense(g.attributes.color, 4) : null;
  if (col && g.attributes.color.itemSize === 3) for (let i = 3; i < col.length; i += 4) col[i] = 1;
  const glow = g.attributes.glow ? dense(g.attributes.glow, 2) : null;
  // r6: true-leaf proxies (trees/pm_proxy.js): per-vertex leaf-param index (tlD.x) for the per-species translucency
  let tlx = null;
  if (g.attributes.tlD) { const a = g.attributes.tlD; tlx = new Uint8Array(vCount); for (let i = 0; i < vCount; i++) tlx[i] = a.getX(i); }
  // r7 (materials.js moss shell variants): live moss alpha threshold per vertex, T = shell level + ( 1 - coverage ) x 0.95
  let mossT = null, mossL = null;
  if (g.attributes.mossA) { const a = g.attributes.mossA; mossT = new Float32Array(vCount); mossL = new Float32Array(vCount); for (let i = 0; i < vCount; i++) { mossT[i] = a.getY(i) + (1 - a.getX(i)) * 0.95; mossL[i] = a.getY(i); } }
  // r7 s2 W6 (materials.js crownAO): tree-leaf crown occlusion per vertex (true-leaf proxies: tlC.w; leaf cards: leafAO)
  let cao = null;
  const caA = g.attributes.tlC && g.attributes.tlC.itemSize >= 4 ? g.attributes.tlC : g.attributes.leafAO || null;
  if (caA) { cao = new Float32Array(vCount); const w = caA.itemSize >= 4; for (let i = 0; i < vCount; i++) cao[i] = w ? caA.getW(i) : caA.getX(i); }
  const { idx, slot } = triangles(g, multi);
  const tan = needTangent ? (g.attributes.tangent ? dense(g.attributes.tangent, 4) : computeTangents(pos, nrm, uv, idx, vCount)) : null;
  // vertex -> slot ownership; rotate triangles whose first vertex belongs to another slot
  const vslot = new Int32Array(vCount).fill(-1);
  for (let t = 0; t < slot.length; t++) { const v = idx[t * 3]; if (vslot[v] < 0) vslot[v] = slot[t]; }
  for (let t = 0; t < slot.length; t++) {
    const s = slot[t];
    if (vslot[idx[t * 3]] === s) continue;
    for (let r = 1; r < 3; r++) {
      const v = idx[t * 3 + r];
      if (vslot[v] === s || vslot[v] < 0) { if (vslot[v] < 0) vslot[v] = s; const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]; if (r === 1) { idx[t * 3] = b; idx[t * 3 + 1] = c; idx[t * 3 + 2] = a; } else { idx[t * 3] = c; idx[t * 3 + 1] = a; idx[t * 3 + 2] = b; } break; }
    }
  }
  for (let v = 0; v < vCount; v++) if (vslot[v] < 0) vslot[v] = 0;
  // r7 s3 parity (deperf #8 hook, NOTES allocation 11-04): the library EDGE crease distances (materials/deperf.js mlEdge.xyz) for stand-ins
  // that materials.js marks si.edgePack; packed into the three halves such materials leave unused (see the vertex loop)
  const edge = g.attributes.mlEdge && g.attributes.mlEdge.itemSize >= 3 ? dense(g.attributes.mlEdge, g.attributes.mlEdge.itemSize) : null;
  return { vCount, iCount: idx.length, pos, nrm, uv, col, tan, glow, idx, vslot, world: false, tlx, mossT, mossL, cao, edge, edgeW: edge ? g.attributes.mlEdge.itemSize : 0 };
}

/** triplanar rocks: de-index per face by dominant OBJECT-space axis, uv = box projection (object units). */
function prepareTri(g, multi) {
  const base = prepareStd(g, multi, false);
  const { pos, nrm, idx } = base;
  const map = new Map();
  const P = [], N = [], U = [], S = [], C = [], SRC = [];
  const out = new Uint32Array(idx.length);
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f], b = idx[f + 1], c = idx[f + 2];
    const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const fx = Math.abs(uy * vz - uz * vy), fy = Math.abs(uz * vx - ux * vz), fz = Math.abs(ux * vy - uy * vx);
    const ax = fx >= fy && fx >= fz ? 0 : fy >= fz ? 1 : 2;
    for (let k = 0; k < 3; k++) {
      const v = idx[f + k];
      const key = v * 3 + ax;
      let o = map.get(key);
      if (o === undefined) {
        o = P.length / 3; map.set(key, o);
        const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
        P.push(x, y, z); N.push(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]);
        if (ax === 0) U.push(z, y); else if (ax === 1) U.push(x, z); else U.push(x, y);
        S.push(base.vslot[v]); SRC.push(v);
        if (base.col) C.push(base.col[v * 4], base.col[v * 4 + 1], base.col[v * 4 + 2], base.col[v * 4 + 3]);
      }
      out[f + k] = o;
    }
  }
  const vCount = P.length / 3;
  const r = { vCount, iCount: out.length, pos: new Float32Array(P), nrm: new Float32Array(N), uv: new Float32Array(U), col: base.col ? new Float32Array(C) : null, glow: null, idx: out, vslot: new Int32Array(S), src: new Int32Array(SRC), world: false };
  r.tan = computeTangents(r.pos, r.nrm, r.uv, r.idx, vCount);
  r.triUV = true;
  return r;
}

/** terrain capture: world-space, de-indexed per tile, uv = tile capture UV. bake: { tileOf(x0..z2) -> tile, uvOf } */
function prepareBaked(mesh, bake) {
  const g = mesh.geometry;
  const base = prepareStd(g, false, false);
  const M = mesh.matrixWorld;
  _n3.getNormalMatrix(M);
  const e = M.elements, ne = _n3.elements;
  const wp = new Float32Array(base.vCount * 3), wn = new Float32Array(base.vCount * 3);
  for (let v = 0; v < base.vCount; v++) {
    const x = base.pos[v * 3], y = base.pos[v * 3 + 1], z = base.pos[v * 3 + 2];
    wp[v * 3] = e[0] * x + e[4] * y + e[8] * z + e[12]; wp[v * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; wp[v * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    const a = base.nrm[v * 3], b = base.nrm[v * 3 + 1], c = base.nrm[v * 3 + 2];
    let nx = ne[0] * a + ne[3] * b + ne[6] * c, ny = ne[1] * a + ne[4] * b + ne[7] * c, nz = ne[2] * a + ne[5] * b + ne[8] * c;
    const l = Math.hypot(nx, ny, nz) || 1; wn[v * 3] = nx / l; wn[v * 3 + 1] = ny / l; wn[v * 3 + 2] = nz / l;
  }
  const flip = M.determinant() < 0;
  // r7 s3 GROUND V1 (photomode/gtarget.js, ?gtarget pages only): a displaced patch replaces the terrain GROUND inside its rectangle
  const GP = bake.patch && !Array.isArray(mesh.material) && mesh.material?.name === 'terrain_ground' ? bake.patch : null;
  if (GP) return bakedWithPatch(base, wp, wn, flip, bake, GP);
  const map = new Map();
  const P = [], N = [], U = [], S = [];
  const idx = base.idx, out = new Uint32Array(idx.length);
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f], b = idx[flip ? f + 2 : f + 1], c = idx[flip ? f + 1 : f + 2];
    const tile = bake.tileOf(wp[a * 3], wp[a * 3 + 2], wp[b * 3], wp[b * 3 + 2], wp[c * 3], wp[c * 3 + 2], wp[a * 3 + 1], wp[b * 3 + 1], wp[c * 3 + 1]);   // r7 s2: + heights (ground W7 view tiles)
    const tri = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const v = tri[k];
      const key = v * 64 + tile;
      let o = map.get(key);
      if (o === undefined) {
        o = P.length / 3; map.set(key, o);
        const x = wp[v * 3], z = wp[v * 3 + 2];
        P.push(x, wp[v * 3 + 1], z); N.push(wn[v * 3], wn[v * 3 + 1], wn[v * 3 + 2]);
        const uv = bake.uvOf(tile, x, z, wp[v * 3 + 1]); U.push(uv[0], uv[1]);
        S.push(tile);
      }
      out[f + k] = o;
    }
  }
  const vCount = P.length / 3;
  const r = { vCount, iCount: out.length, pos: new Float32Array(P), nrm: new Float32Array(N), uv: new Float32Array(U), col: null, glow: null, idx: out, vslot: new Int32Array(S), world: true };
  // first vertex of each triangle owns its tile (vertices are unique per tile, so always true)
  r.tan = computeTangents(r.pos, r.nrm, r.uv, r.idx, vCount);
  return r;
}

/**
 * r7 s3 GROUND V1 (?gtarget pages only): prepareBaked for a terrain ground mesh when a displaced patch exists. GP = bake.patch =
 * { grid, positions, normals, coarseY, index, cls, spacing, clip(ax, az, bx, bz, cx, cz), emitted, stats } (gtarget.js / grounddisp.js).
 *   - a coarse triangle wholly outside the rectangle: as prepareBaked (unique vertex per tile)
 *   - wholly inside: dropped; crossing the border: the pieces outside are kept (new vertices, barycentric over the triangle)
 *   - the patch triangles are appended ONCE (to the first ground mesh), each on the CLONE of the tile the coarse ground would get there
 *     (tile choice by the coarse heights; bake.dispTile: the same layers / uv, no baked normal map, hit class GP.cls)
 */
function bakedWithPatch(base, wp, wn, flip, bake, GP) {
  const map = new Map();
  const P = [], N = [], U = [], S = [], out = [];
  const idx = base.idx, st = GP.stats;
  let kept = 0, dropped = 0, cut = 0, cutTris = 0;
  const vert = (v, tile) => {
    const key = v * 4096 + tile;
    let o = map.get(key);
    if (o === undefined) {
      o = P.length / 3; map.set(key, o);
      const x = wp[v * 3], z = wp[v * 3 + 2];
      P.push(x, wp[v * 3 + 1], z); N.push(wn[v * 3], wn[v * 3 + 1], wn[v * 3 + 2]);
      const uv = bake.uvOf(tile, x, z, wp[v * 3 + 1]); U.push(uv[0], uv[1]);
      S.push(tile);
    }
    return o;
  };
  const q = [new Float64Array(6), new Float64Array(6), new Float64Array(6)];
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f], b = idx[flip ? f + 2 : f + 1], c = idx[flip ? f + 1 : f + 2];
    const cl = GP.clip(wp[a * 3], wp[a * 3 + 2], wp[b * 3], wp[b * 3 + 2], wp[c * 3], wp[c * 3 + 2]);
    if (cl === null) {
      const tile = bake.tileOf(wp[a * 3], wp[a * 3 + 2], wp[b * 3], wp[b * 3 + 2], wp[c * 3], wp[c * 3 + 2], wp[a * 3 + 1], wp[b * 3 + 1], wp[c * 3 + 1]);
      out.push(vert(a, tile), vert(b, tile), vert(c, tile)); kept++;
      continue;
    }
    if (!cl.length) { dropped++; continue; }
    cut++;
    for (const t of cl) {
      for (let k = 0; k < 3; k++) {
        const w = t[k], r = q[k];
        for (let d = 0; d < 3; d++) { r[d] = w[0] * wp[a * 3 + d] + w[1] * wp[b * 3 + d] + w[2] * wp[c * 3 + d]; r[3 + d] = w[0] * wn[a * 3 + d] + w[1] * wn[b * 3 + d] + w[2] * wn[c * 3 + d]; }
        const l = Math.hypot(r[3], r[4], r[5]) || 1; r[3] /= l; r[4] /= l; r[5] /= l;
      }
      const tile = bake.tileOf(q[0][0], q[0][2], q[1][0], q[1][2], q[2][0], q[2][2], q[0][1], q[1][1], q[2][1]);
      for (let k = 0; k < 3; k++) {
        const r = q[k], o = P.length / 3;
        P.push(r[0], r[1], r[2]); N.push(r[3], r[4], r[5]);
        const uv = bake.uvOf(tile, r[0], r[2], r[1]); U.push(uv[0], uv[1]);
        S.push(tile); out.push(o);
      }
      cutTris++;
    }
  }
  st.meshes = (st.meshes || 0) + 1; st.kept = (st.kept || 0) + kept; st.dropped = (st.dropped || 0) + dropped; st.cut = (st.cut || 0) + cut; st.cutTris = (st.cutTris || 0) + cutTris;
  if (!GP.emitted) {
    GP.emitted = true;
    const pp = GP.positions, pn = GP.normals, cy = GP.coarseY, pi = GP.index, vmap = new Map(), tilesUsed = new Set();
    for (let f = 0; f < pi.length; f += 3) {
      const a = pi[f], b = pi[f + 1], c = pi[f + 2];
      const k0 = bake.tileOf(pp[a * 3], pp[a * 3 + 2], pp[b * 3], pp[b * 3 + 2], pp[c * 3], pp[c * 3 + 2], cy[a], cy[b], cy[c]);
      const tile = bake.dispTile(k0, GP.cls, GP.spacing);
      tilesUsed.add(tile);
      for (let k = 0; k < 3; k++) {
        const v = k === 0 ? a : k === 1 ? b : c, key = v * 4096 + tile;
        let o = vmap.get(key);
        if (o === undefined) {
          o = P.length / 3; vmap.set(key, o);
          const x = pp[v * 3], z = pp[v * 3 + 2];
          P.push(x, pp[v * 3 + 1], z); N.push(pn[v * 3], pn[v * 3 + 1], pn[v * 3 + 2]);
          const uv = bake.uvOf(tile, x, z, cy[v]); U.push(uv[0], uv[1]);
          S.push(tile);
        }
        out.push(o);
      }
    }
    st.patchTris = pi.length / 3; st.patchVerts = vmap.size; st.cloneTiles = tilesUsed.size;
  }
  const vCount = P.length / 3;
  const r = { vCount, iCount: out.length, pos: new Float32Array(P), nrm: new Float32Array(N), uv: new Float32Array(U), col: null, glow: null, idx: new Uint32Array(out), vslot: new Int32Array(S), world: true };
  r.tan = computeTangents(r.pos, r.nrm, r.uv, r.idx, vCount);
  return r;
}

// ------------------------------------------------------------------------------------------------ collect
const SKIP_ROOTS = new Set(['weather', 'matboard']);
export function rootOf(o, scene) { let r = o; while (r.parent && r.parent !== scene) r = r.parent; return r; }

/**
 * Walk the scene. classify(material, mesh) from materials.js returns a handler:
 *   null (skip) | { kind: 'std'|'tri'|'bake'|'water', ... }
 */
export function collect(ctx, classify) {
  const { scene } = ctx;
  scene.updateMatrixWorld(true);
  const items = [];
  const skipped = {};
  const note = (k) => { skipped[k] = (skipped[k] || 0) + 1; };
  // r7 s3 parity (ARCH-03, ?pmskipglow=1, DEFAULT OFF until a night render confirms): ADDITIVE glow cards (MeshBasic + AdditiveBlending,
  // e.g. interior_hall ih_candle_glow round the altar candles) have no meaning in the tracer: the card turns into a stochastic black
  // occluder + emitter (a dim rectangle round each flame that also shadows the candle light). The flames / lamps carry the light.
  const skipGlow = ctx.params?.get?.('pmskipglow') === '1';
  for (const root of scene.children) {
    if (!root.visible) continue;
    if (SKIP_ROOTS.has(root.name)) { note('root:' + root.name); continue; }
    if (root === ctx.env.sky) continue;
    const visit = (o) => {
      // visibility-culled objects that must exist for light transport (the pond is hidden by the water module
      // whenever it is off screen, but it still reflects, refracts and bounces light into the photo)
      const forced = o.isMesh && o.material && o.material.name === 'pond-water-body';
      if (!o.visible && !forced) return;
      if (o.isPoints || o.isLine || o.isSprite) { note('points/lines'); return; }
      if (o.isMesh && o.geometry?.attributes?.position) {
        if (o.isSkinnedMesh || o.isBatchedMesh) note('skinned/batched');
        else if (o.userData.pmSkip) note('pmSkip');
        else if (skipGlow && o.material && !Array.isArray(o.material) && o.material.isMeshBasicMaterial && o.material.blending === THREE.AdditiveBlending) note('additiveCard');
        else if (!(o.isInstancedMesh && o.count === 0)) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          const handlers = mats.map((m) => (m && (m.visible !== false || forced) && m.colorWrite !== false ? classify(m, o) : null));
          if (!handlers.some(Boolean)) note('material:' + (mats[0]?.name || mats[0]?.type));
          else items.push({ mesh: o, mats, handlers, multi: Array.isArray(o.material), root: root.name });
        }
      }
      for (const c of o.children) visit(c);
    };
    visit(root);
  }
  return { items, skipped };
}

// ------------------------------------------------------------------------------------------------ build
/**
 * pass 1: prepared geometry per item (object space, cached by geometry + handler kind) + capture jobs
 * (one per item slot whose material is a MeshStandard/Physical: see capture.js).
 */
export async function prepareItems(ctx, items, bake, progress) {
  const geoCache = new Map();
  const preps = [], jobs = [];
  let V = 0, I = 0, capTotal = 0;
  let t0 = performance.now();
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    const kinds = it.handlers.map((h) => h?.kind || null);
    const kind = kinds.includes('bake') ? 'bake' : kinds.includes('tri') ? 'tri' : 'std';
    const needTan = it.handlers.some((h) => h && h.needsTangent);
    let prep;
    const S = it.mesh.isInstancedMesh ? it.mesh.userData.pmShaped : null;
    try {
      // r5 foliage proxies (foliage.js): instances pre-shaped in world space (true leaves: shape lives in the vertex shader)
      if (S && S.count === it.mesh.count && kind !== 'bake') prep = { vCount: S.vPer, iCount: S.idx.length, pos: null, nrm: null, uv: null, col: null, tan: S.tan, glow: null, idx: S.idx, vslot: new Int32Array(S.vPer), world: true, shaped: S };
      else if (kind === 'bake') prep = prepareBaked(it.mesh, bake);
      else {
        const key = it.mesh.geometry.uuid + ':' + kind + ':' + (it.multi ? 'm' : 's') + (needTan ? 't' : '');
        prep = geoCache.get(key);
        if (!prep) {
          prep = kind === 'tri' ? prepareTri(it.mesh.geometry, it.multi) : prepareStd(it.mesh.geometry, it.multi, needTan);
          // planar (object xz) UVs, e.g. the pond's ripple normal map: re-derive uv + tangents
          const pl = it.handlers.find((h) => h && h.planarUV);
          if (pl) {
            const uv = new Float32Array(prep.vCount * 2);
            for (let v = 0; v < prep.vCount; v++) { uv[v * 2] = prep.pos[v * 3] * pl.planarUV; uv[v * 2 + 1] = prep.pos[v * 3 + 2] * pl.planarUV; }
            prep = { ...prep, uv, tan: computeTangents(prep.pos, prep.nrm, uv, prep.idx, prep.vCount) };
          }
          geoCache.set(key, prep);
        }
      }
    } catch (e) { console.warn('[photomode] geometry skipped', it.mesh.name, e); continue; }
    const inst = it.mesh.isInstancedMesh ? it.mesh.count : 1;
    const entry = { it, prep, kind, inst, capBase: null, capCount: 0 };
    if (kind !== 'bake') {
      const count = it.mesh.geometry.attributes.position.count;
      entry.capCount = count;
      entry.capBase = it.handlers.map((h, s) => {
        const m = it.mats[s];
        if (!h || (h.kind !== 'std' && h.kind !== 'tri') || !m || !m.isMeshStandardMaterial) return -1;
        const base = capTotal;
        jobs.push({ mesh: it.mesh, material: m, base, count });
        capTotal += count * inst;
        return base;
      });
    }
    preps.push(entry);
    V += prep.vCount * inst; I += prep.iCount * inst;
    if (performance.now() - t0 > 40) { progress?.('整理几何 ' + Math.round(100 * k / items.length) + '%'); await yieldUI(); t0 = performance.now(); }
  }
  if (V >= 2 ** 32 || I >= 2 ** 32) throw new Error('scene too large');
  // r6: mean-map capture proxies (materials.js MEAN-MAP CAPTURE: tree bark); meanScale = live material -> 1 / E[map]
  let meanScale = null;
  try { meanScale = await meanCaptureJobs(ctx, jobs); } catch (e) { console.warn('[photomode] mean-map capture', e); meanScale = null; }
  return { preps, V, I, jobs, capTotal, meanScale };
}

/**
 * pass 2: transform + write the flat buffers. cap = captureVertices() result (null -> fallback: vertex colours
 * as tints, rain-occlusion wetness variants, glow masks). Attribute layers:
 *   0 normal | 1 tangent | 2 (u, v, metalness multiplier, emission mask) | 3 (tint rgb, roughness multiplier)
 */
export async function fillBuffers(ctx, plan, reg, cap, progress, HALF) {
  const { preps, V, I } = plan;
  const RS = plan.reseat || null;   // r7 s3 GROUND V1 (gtarget.js, ?gtarget pages only): re-seating on the displaced patch
  // r6 (a5-reqs#1): GPU texture statistics of the albedo-normalising materials (materials.js) before any slot()
  reg.setMeanScale?.(cap ? plan.meanScale : null);     // r6: tints of the mean-map captured materials / E[map]
  if (reg.prepare) { try { await reg.prepare(preps.flatMap((p) => p.it.mats)); } catch (e) { console.warn('[photomode] material prepare', e); } }
  const W = Math.ceil(Math.sqrt(V)), H = Math.ceil(V / W);
  const layer = W * H * 4;                         // uint32 per packed layer
  const attr = new Uint32Array(layer * 2), attrF = new Float32Array(attr.buffer);   // attrF: uv bits
  const positions = new Float32Array(V * 3);
  const index = new Uint32Array(I);
  const matIndex = new Uint16Array(V);
  const L1 = layer;
  const occ = ctx.rainOcc;
  const wetness = ctx.env.wetness ?? 1;
  const c0 = cap ? cap.out0 : null, c1 = cap ? cap.out1 : null;
  let vo = 0, io = 0, nTris = 0, capHit = 0, capMiss = 0;
  let t0 = performance.now();
  const instColor = new THREE.Color();
  // r7 s2 fix2 W2 (materials.js MOSS_MIP): the shot camera for the per-vertex moss mip level (pixel footprint at 1440 rows)
  const pmCam = ctx.camera?.isPerspectiveCamera ? ctx.camera : null;
  const camP = pmCam ? new THREE.Vector3().setFromMatrixPosition(pmCam.matrixWorld) : null;
  const pixAng = pmCam ? 2 * Math.tan(pmCam.fov * Math.PI / 360) / (pmCam.zoom || 1) / 1440 : 0;
  const woodStudyCam = studyCamProtect(ctx.params, camP);   // r7 s3: shot camera in the study -> original wood everywhere (approved desk)
  // r7 s3 parity #5 (?pmhftile, DEFAULT ON since 2026-11-05 17:33Z = client decision 11-05; ?pmhftile=0 = old): hall_frame instances (hall roof pan / cover / drip / ridge tiles, hfmat.js VERT_UV) shift
  // their map / normal / ORM uvs per tile by fract(aTile.w x (0.6180339, 0.4142136)) x (7, 5) in the VERTEX shader; the tracer took the
  // plain uv, so every hall tile showed the SAME patch of the clay texture. Same offset here, per instance (diet.js compacts aTile with the
  // other per-instance buffers, so instance n keeps its own aTile)
  const hfTile = (ctx.params?.get?.('pmhftile') ?? '1') !== '0';
  // r7 s3 parity #2 DIAGNOSTIC (?pmwetnonrm=1, DEFAULT OFF, not a fix): tangent 'none' = no normal map on the sky-facing faces (n.y > .7)
  // of the wet terrain stone / paving / step materials. The live wet top throws its normal-map variance away (patch.js: Toksvig runs
  // BEFORE the WET block, whose min( r, wetR ) clamps the widened roughness back to the top roughness; the film pulls the normal to the
  // geometric one), while the tracer samples the 4 mm chisel strokes of the granite per hit. A/B: how much of the g_hillSW white
  // streaking is micro-normal glints (vs the canopy-gap sky and the missing reflected-ray sky visibility)
  const wetNoNrm = ctx.params?.get?.('pmwetnonrm') === '1';
  // r7 s3 parity #2 DIAGNOSTIC (?pmwetrough=<floor>, DEFAULT OFF, not a fix; 11-05): roughness floor on the same sky-facing wet tops. t2
  // ruled out the albedo (bright patches = same captured albedo) and RT's SKYVIS (RT ?noskyvis=1 moves the treads 3.8 levels); A/B:
  // how much of the +26 % PT tread brightness is the film's sharp sky specular (floor 1 = no sharp specular at all)
  const wetRF = Math.max(0, Math.min(1, parseFloat(ctx.params?.get?.('pmwetrough') ?? '') || 0));
  // r7 s3 parity 11-06 (deperf d13: the patch-38 hooks miss the pondClient shore pebbles): ?pmwetny=<y> = the vertex n.y gate of both
  // diagnostics above (DEFAULT .7 = unchanged); a lower gate tells whether the pebble sheen sits on faces tilted toward the camera
  const wetNy = (() => { const v = parseFloat(ctx.params?.get?.('pmwetny') ?? ''); return Number.isFinite(v) ? Math.max(-1, Math.min(0.99, v)) : 0.7; })();
  const paveWetOf = (m) => !!m && /^terrain_/.test(m.name || '') && !/^terrain_(ground|leaves|lantern|tile|fine|near|far)/.test(m.name) && !!m.userData?.wetTop;
  const sst = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const missBy = [];                                // r6 diagnostics: meshes whose capture missed (fallback colours)
  for (let k = 0; k < preps.length; k++) {
    const { it, prep, kind, inst, capBase, capCount } = preps[k];
    const mesh = it.mesh;
    const miss0 = capMiss, hit0 = capHit;
    const slotInfo = it.handlers.map((h, s) => (h ? reg.slot(it.mats[s], h, mesh, !!(cap && capBase && capBase[s] >= 0)) : null));
    const fallback = slotInfo.find(Boolean);
    const paveWet = (wetNoNrm || wetRF > 0) ? it.mats.map(paveWetOf) : null;   // r7 s3 parity #2 diagnostic (?pmwetnonrm)
    const emis = slotInfo.map((si) => (si ? si.emissionMask : null));
    const src = prep.src || null;
    // r7 P5b: smooth sheet leaves (materials.js smooth twins): vertex normals clamped toward the mesh's own surface normal
    const sCos = slotInfo.find((si) => si && si.smoothAt !== undefined)?.smoothCos;
    const smooth = sCos !== undefined && !prep.shaped && !!prep.nrm && !!prep.pos && !!prep.idx;
    const rsMode = RS && kind !== 'bake' ? RS.mode(mesh, it.root) : 0;   // GROUND V1: 0 none | 1 / 3 the origin's displacement | 2 per vertex (draped)
    if (smooth && !prep.nrmS) clampNormals(prep, sCos, reg.stats, it.mats.map((m) => m?.name).join('|').slice(0, 40));
    for (let n = 0; n < inst; n++) {
      if (kind === 'bake' || prep.world) _m.identity();
      else if (mesh.isInstancedMesh) { mesh.getMatrixAt(n, _mi); _m.multiplyMatrices(mesh.matrixWorld, _mi); }
      else _m.copy(mesh.matrixWorld);
      const e = _m.elements;
      _n3.getNormalMatrix(_m);
      const ne = _n3.elements;
      const flip = !prep.world && _m.determinant() < 0;
      const triScale = prep.triUV ? Math.cbrt(Math.abs(_m.determinant())) : 1;
      let rsY = 0;
      if (rsMode === 1 || rsMode === 3) {   // GROUND V1: this instance's (object's) origin on the displaced ground
        if (mesh.isInstancedMesh) { mesh.getMatrixAt(n, _rs); _rs.premultiply(mesh.matrixWorld); } else _rs.copy(mesh.matrixWorld);
        rsY = RS.rest(_rs.elements[12], _rs.elements[13], _rs.elements[14], rsMode === 3);
      }
      let cr = 1, cg = 1, cb = 1;
      if (mesh.isInstancedMesh && mesh.instanceColor) { mesh.getColorAt(n, instColor); cr = instColor.r; cg = instColor.g; cb = instColor.b; }
      let { pos, nrm, uv, col, tan, glow, vslot } = prep;
      let hfU = 0, hfV = 0;
      if (hfTile && mesh.isInstancedMesh && !prep.shaped) {
        const aT = mesh.geometry.attributes.aTile;
        if (aT && aT.isInstancedBufferAttribute && aT.itemSize >= 4) { const w = aT.getW(n); hfU = (((w * 0.6180339) % 1) + 1) % 1 * 7; hfV = (((w * 0.4142136) % 1) + 1) % 1 * 5; }
      }
      if (prep.shaped) {   // pre-shaped instance n (world space, identity transform)
        const S = prep.shaped, k = S.vPer;
        pos = S.pos.subarray(n * k * 3, (n + 1) * k * 3); nrm = S.nrm.subarray(n * k * 3, (n + 1) * k * 3);
        uv = S.uv.subarray(n * k * 2, (n + 1) * k * 2); tan = S.tan.subarray(n * k * 4, (n + 1) * k * 4);
      }
      for (let v = 0; v < prep.vCount; v++) {
        const o = vo + v;
        const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
        const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wy = e[1] * x + e[5] * y + e[9] * z + e[13], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
        positions[o * 3] = wx; positions[o * 3 + 1] = wy; positions[o * 3 + 2] = wz;
        if (rsMode) positions[o * 3 + 1] = wy + (rsMode === 2 ? RS.baseAt(wx, wz) : rsY);   // GROUND V1 re-seat (?gtarget pages only)
        const s = kind === 'bake' ? 0 : vslot[v];
        const si = slotInfo[s] || fallback;
        const sm = smooth && si.smoothAt !== undefined;   // r7 P5b: smooth sheet leaf -> clamped vertex normals
        const NN = sm ? prep.nrmS : nrm;
        const a = NN[v * 3], b = NN[v * 3 + 1], c = NN[v * 3 + 2];
        let nx = ne[0] * a + ne[3] * b + ne[6] * c, ny = ne[1] * a + ne[4] * b + ne[7] * c, nz = ne[2] * a + ne[5] * b + ne[8] * c;
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        const P0 = o * 4, P1 = L1 + o * 4;
        attr[P0] = octSnorm(nx, ny, nz);
        let tw = 0;
        if (tan) {
          const ta = tan[v * 4], tb = tan[v * 4 + 1], tc = tan[v * 4 + 2];
          const tx = e[0] * ta + e[4] * tb + e[8] * tc, ty = e[1] * ta + e[5] * tb + e[9] * tc, tz = e[2] * ta + e[6] * tb + e[10] * tc;
          attr[P0 + 1] = octSnorm(tx, ty, tz) || 1;      // 0 means 'no tangent' (ptshader.js): nudge an exact +z
          tw = tan[v * 4 + 3] * (flip ? -1 : 1);
        } else attr[P0 + 1] = 0;
        if (wetNoNrm && paveWet && paveWet[s] && ny > wetNy) { attr[P0 + 1] = 0; reg.stats.wetNoNrm = (reg.stats.wetNoNrm || 0) + 1; }   // r7 s3 parity #2 diagnostic
        attrF[P1] = uv[v * 2] * triScale + hfU; attrF[P1 + 1] = uv[v * 2 + 1] * triScale + hfV;
        let r = 1, gg = 1, bb = 1, rough = 1, metal = 1, em = 1, variant = 0;
        const cbase = capBase ? capBase[s] : -1;
        let captured = false;
        if (c0 && cbase >= 0 && si.captured) {
          const ci = (cbase + n * capCount + (src ? src[v] : v)) * 4;
          const ra = HALF[c0[ci + 3]];
          if (ra > -0.5) {
            captured = true; capHit++;
            r = HALF[c0[ci]]; gg = HALF[c0[ci + 1]]; bb = HALF[c0[ci + 2]]; rough = ra;
            if (si.tintScale) { r *= si.tintScale[0]; gg *= si.tintScale[1]; bb *= si.tintScale[2]; }   // r6: normalising patches
            // r7 s2 fix1 W10 (materials.js barkMossK): bark moss / lichen = constant colours, not map-modulated: / mix(1, rHi, w)
            if (si.barkHi > 1 && c1) { const w = HALF[c1[ci]]; if (w > 0.001) { const f = 1 / (1 + (si.barkHi - 1) * Math.min(1, w)); r *= f; gg *= f; bb *= f; } }
            // r7 s2 fix2 W10 (materials.js barkChromaK): chroma of the captured bark tint x k (olive / teal cast)
            if (si.barkChroma < 1) { const L = 0.2126 * r + 0.7152 * gg + 0.0722 * bb, k = si.barkChroma; r = L + (r - L) * k; gg = L + (gg - L) * k; bb = L + (bb - L) * k; }
            if (ra > 0.985 && si.roughK > 1) rough = ra * si.roughK;     // r6: factor > 1 clamped by the white-map capture
            if (si.roughMean && si.roughMean !== 1) rough *= si.roughMean;   // r6: mean-map capture (materials.js): / E[ORM.g]
            metal = si.metalOK ? HALF[c1[ci + 3]] : 0;
            if (si.emOK) { const er = HALF[c1[ci]], eg = HALF[c1[ci + 1]], eb = HALF[c1[ci + 2]]; em = (0.2126 * er + 0.7152 * eg + 0.0722 * eb) * si.emInvLum; }
            else em = 0;
          } else capMiss++;
        }
        if (!captured) {
          // fallback: colour attribute as tint, instance colour, wetness variants, glow masks
          r = cr; gg = cg; bb = cb;
          if (col && si.vertexColors) { r *= col[v * 4]; gg *= col[v * 4 + 1]; bb *= col[v * 4 + 2]; }
          if (si.wet && occ) {
            const ex = exposure(occ, wx, wy, wz, nx, ny, nz) * wetness;
            const d = 1 - si.wet.darken * ex;
            r *= d; gg *= d; bb *= d;
            variant = ex > 0.66 ? 2 : ex > 0.25 ? 1 : 0;
          }
          const emk = emis[s];
          if (emk) em = glow ? glow[v * 2] * emk.night + glow[v * 2 + 1] * emk.day : emk.constant;
          if (si.captured) { r *= si.fallbackTint[0]; gg *= si.fallbackTint[1]; bb *= si.fallbackTint[2]; rough = si.fallbackRough; metal = si.fallbackMetal; em *= si.fallbackEm; }
        }
        // r7 (r7_s1_pt_surf P6 / P7): per-vertex roughness floor of culms and wet leaf cards (materials.js roughMinOf). The
        // multiplier rides on material roughness 1 (captured) or the material's own roughness (fallback): floor / base.
        // r7 s2 cleanup S2 (materials.js rockFade): the procedural-rock matte floor fades out with the shot-camera distance; far copy beyond the midpoint
        let rMinK = 1;
        if (si.rockFade && camP) { const d = Math.hypot(wx - camP.x, wy - camP.y, wz - camP.z); rMinK = 1 - sst(si.rockFade[0], si.rockFade[1], d); if (d > 0.5 * (si.rockFade[0] + si.rockFade[1])) variant = 1; else if (si.rockNearD > 0 && d < si.rockNearD && si.variants > 2) variant = 2; }
        if (si.roughMin > 0 && !(si.roughMinV > 0)) rough = Math.max(rough, si.roughMin * rMinK / Math.max(1e-3, si.captured ? 1 : reg.materials[si.base]?.roughness || 1));
        // r7 s2 fix2 W5b (materials.js paveTopRMin): sky-facing paving / step tops get the higher floor (n.y .6 -> .9)
        if (si.roughMinUp > 0 && ny > 0.6) { const f = (si.roughMin || 0) + (si.roughMinUp - (si.roughMin || 0)) * sst(0.6, 0.9, ny); rough = Math.max(rough, f / Math.max(1e-3, si.captured ? 1 : reg.materials[si.base]?.roughness || 1)); }
        // r7 s2 fix2 W8 (materials.js rockTopK): procedural-rock albedo trimmed on sky-facing faces only
        if (si.rockTop > 0 && ny > (si.rockTopN ? si.rockTopN[0] : 0.6)) { const f = 1 - si.rockTop * (si.rockTopN ? sst(si.rockTopN[0], si.rockTopN[1], ny) : sst(0.6, 0.9, ny)); r *= f; gg *= f; bb *= f; }
        // r7 s2 cleanup S3 (materials.js poolK): stone.js settled hollow uPoolA (court landing) = dark wet pool in the per-vertex tint
        if (si.pool && ny > 0.7) { const A = si.pool.A, pk = 1 - sst(0.5, 1.05, Math.hypot((wx - A.x) / A.z, (wz - A.y) / A.w)); if (pk > 0) { const f = 1 - si.pool.k * pk * sst(0.7, 0.9, ny); r *= f; gg *= f; bb *= f; } }
        // r7 s2 fix1 W8 (materials.js rockMatte.rminV): steep procedural-rock faces get their own roughness floor (|n.y| .7 -> .3;
        // fix2: also LOWER than rmin, e.g. .5 to keep the specular relief on the g_hillSW rock faces)
        if (si.roughMinV > 0) { const t = Math.max(0, Math.min(1, (0.7 - Math.abs(ny)) / 0.4)), f = (si.roughMin + (si.roughMinV - si.roughMin) * t * t * (3 - 2 * t)) * rMinK; if (f > 0) rough = Math.max(rough, f / Math.max(1e-3, si.captured ? 1 : reg.materials[si.base]?.roughness || 1)); }
        if (wetRF > 0 && paveWet && paveWet[s] && ny > wetNy) { rough = Math.max(rough, wetRF / Math.max(1e-3, si.captured ? 1 : reg.materials[si.base]?.roughness || 1)); reg.stats.wetRough = (reg.stats.wetRough || 0) + 1; }   // r7 s3 parity #2 diagnostic (?pmwetrough)
        // r7 s2 W3a (materials.js plAO): plant vertex-colour AO out of the traced tint (the tracer occludes physically)
        if (si.plAO > 0 && col && !prep.shaped) {
          const lu = (col[v * 4] + col[v * 4 + 1] + col[v * 4 + 2]) / 3;
          const d = Math.pow(Math.min(1, Math.max(0.25, lu / (si.plAOKnee || 1))), si.plAO);   // fix1: bamboo leaves only below a knee
          r /= d; gg /= d; bb /= d;
        }
        // r7 s2 W6 (materials.js crownAO): tree-leaf albedo x mix(1, max(crown AO, .34), k)
        if (si.crownAO > 0 && prep.cao && !prep.shaped) { const f = 1 + (Math.min(1, Math.max(0.34, prep.cao[v])) - 1) * si.crownAO; r *= f; gg *= f; bb *= f; }
        // r7 s2 W2 (materials.js MOSS): captured with a WHITE map (H = 1): live height tint at E[H | H >= T]; olive gains;
        // per-hit coverage: T into the emission-mask channel (the sentinel material's alpha test reads it, ptshader)
        if (si.moss && prep.mossT) {
          let T = prep.mossT[v], far = false, farLift = 0, close = false;
          const lev = prep.mossL ? prep.mossL[v] : 0, eh = si.moss.eh, G = si.moss.gain, MM = si.mossHit ? si.moss.mip : null;
          // r7 s2 fix2 W2 (materials.js MOSS_MIP): threshold matched to the live MIP-filtered coverage at this vertex's footprint
          if (camP && (MM || si.moss.shd > 0 || si.moss.far > 0 || si.moss.close > 0)) {
            const dx = wx - camP.x, dy = wy - camP.y, dz = wz - camP.z, d = Math.hypot(dx, dy, dz) || 1e-3;
            const cv = Math.max(0.02, Math.abs(dx * nx + dy * ny + dz * nz) / d);
            if (si.moss.shd > 0 && d > si.moss.shd) far = true;
            if (si.moss.close > 0 && d < si.moss.close) close = true;   // cleanup S1 (materials.js ?pmmossclose)
            // fix2 ?pmmossfar: grazing-view sheen of the live moss (far, low view angle only)
            if (si.moss.far > 0) farLift = si.moss.far * sst(10, 25, d) * (1 - cv) ** 3;
            if (MM) {
              const fp = d * pixAng;
              const lv = Math.max(0, Math.min(MM.L - 1, Math.log2(Math.max(1e-6, Math.max(fp, fp / cv / 8) / MM.texel)) * MM.k + MM.bias));
              if (lv > 0) {
                const kf = Math.max(0, Math.min(MM.N - 1, T * 64)), k0 = Math.floor(kf), k1 = Math.min(MM.N - 1, k0 + 1), ft = kf - k0;
                const m0 = Math.floor(lv), m1 = Math.min(MM.L - 1, m0 + 1), fm = lv - m0, Q = MM.Q, N = MM.N;
                const q0 = Q[m0 * N + k0] + (Q[m0 * N + k1] - Q[m0 * N + k0]) * ft, q1 = Q[m1 * N + k0] + (Q[m1 * N + k1] - Q[m1 * N + k0]) * ft;
                T = q0 + (q1 - q0) * fm;
              }
            }
          }
          let k0 = 1, k1 = 1, k2 = 1;
          if (eh && captured) {
            const h = eh[Math.max(0, Math.min(eh.length - 1, Math.round(T * 64)))];
            const tl = Math.max(0, Math.min(1, lev * 1.4 + h * 0.35)), tc = Math.max(0, Math.min(1, lev * 1.4 + 0.35));
            k0 = (MOSS_LO[0] + (MOSS_HI[0] - MOSS_LO[0]) * tl) / (MOSS_LO[0] + (MOSS_HI[0] - MOSS_LO[0]) * tc);
            k1 = (MOSS_LO[1] + (MOSS_HI[1] - MOSS_LO[1]) * tl) / (MOSS_LO[1] + (MOSS_HI[1] - MOSS_LO[1]) * tc);
            k2 = (MOSS_LO[2] + (MOSS_HI[2] - MOSS_LO[2]) * tl) / (MOSS_LO[2] + (MOSS_HI[2] - MOSS_LO[2]) * tc);
          }
          r *= k0 * G[0]; gg *= k1 * G[1]; bb *= k2 * G[2];
          if (farLift > 0) { r *= 1 + farLift; gg *= 1 + farLift; bb *= 1 + farLift; }
          if (si.mossHit) { em = T; variant = far && si.moss.shd > 0 && si.variants > 1 ? 1 : close && si.moss.closeIdx && si.variants > si.moss.closeIdx ? si.moss.closeIdx : 0; }
        }
        let tr = si.leafPrm && prep.tlx ? -(si.leafPrm[prep.tlx[v]] ?? -si.trans) : si.trans || 0;
        // r7 s3 parity: EDGE crease distances in the spare halves (L0.z low = translucency, L2.z = metal x / emission mask) of stand-ins
        // materials.js marks si.edgePack (opaque, translucency 0, non-emissive, metalness 0, not leaf / moss). Encoding for the ptshader
        // decode (r7_s3_deperf): convex d -> +d (m), concave (live d + 1000) -> -(d + .001), none (>= 5000 or no attribute) -> 60000
        if (si.edgePack && !si.trans && !si.leafPrm && !si.moss) {
          const E = prep.edge, ew = prep.edgeW, enc = (x) => (x >= 5000 || !Number.isFinite(x) ? 60000 : x >= 500 ? -((x - 1000) + 0.001) : x);
          const ei = v * ew;   // same geometry as pos / uv (src[] maps to the capture rows, not here)
          tr = E ? enc(E[ei]) : 60000; metal = E ? enc(E[ei + 1]) : 60000; em = E ? enc(E[ei + 2]) : 60000;
        }
        attr[P0 + 2] = half2(tr, tw);                   // diffuse translucency (ptshader.js), tangent handedness
        attr[P0 + 3] = half2(r, gg);
        attr[P1 + 2] = half2(metal, em);
        attr[P1 + 3] = half2(bb, rough);
        if (si.shellK && prep.mossT) variant = Math.max(0, Math.min(si.shellK - 1, Math.round(prep.mossT[v] * (si.shellK - 1))));   // r7: moss shells
        if (si.woodOff && !woodStudyCam && !inStudy(wx, wy, wz, nx)) variant += si.woodOff;   // r7 s3 wood look (derived block outside the study)
        matIndex[o] = (sm ? si.smoothAt : si.base) + (kind === 'bake' ? vslot[v] : Math.min(variant, si.variants - 1));
      }
      const idx = prep.idx;
      if (flip) for (let f = 0; f < idx.length; f += 3) { index[io + f] = idx[f] + vo; index[io + f + 1] = idx[f + 2] + vo; index[io + f + 2] = idx[f + 1] + vo; }
      else for (let f = 0; f < idx.length; f++) index[io + f] = idx[f] + vo;
      vo += prep.vCount; io += idx.length; nTris += idx.length / 3;
      if (performance.now() - t0 > 40) { progress?.('写入顶点 ' + Math.round(100 * vo / V) + '%'); await yieldUI(); t0 = performance.now(); }
    }
    if (capMiss > miss0) missBy.push({ mesh: mesh.name || mesh.type, root: it.root, mat: it.mats.map((m) => m?.name).join('|').slice(0, 60), miss: capMiss - miss0, hit: capHit - hit0 });
  }
  if (reg.stats) reg.stats.capMissTop = missBy.sort((a, b) => b.miss - a.miss).slice(0, 16);
  return { positions, index, attr, attrW: W, attrH: H, matIndex, vertices: V, triangles: nTris, meshes: preps.length, capHit, capMiss };
}

const TAPS = [0.08, 0.03, -0.03, 0.08, -0.08, -0.03, 0.03, -0.08];
/** rain exposure 0..1 at a world point (4 taps offset along the normal, like the materials library). */
function exposure(occ, x, y, z, nx, ny, nz) {
  const off = 0.05 + 0.35 * (1 - Math.abs(ny));
  const px = x + nx * off, py = y + ny * off, pz = z + nz * off;
  let e = 0;
  for (let i = 0; i < 8; i += 2) {
    const h = occ.heightAt(px + TAPS[i], pz + TAPS[i + 1]);
    const d = h - py;
    e += 1 - (d <= 0.05 ? 0 : d >= 0.35 ? 1 : ((d - 0.05) / 0.3) ** 2 * (3 - 2 * (d - 0.05) / 0.3));
  }
  return e * 0.25;
}
