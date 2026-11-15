// 接地 G9/G10 CONTACT GEOMETRY (r7 s3 contact, ?ctgeo, DEFAULT OFF; planner 11-10 ~21:10Z: "under this overcast light a shader blend
// hardly shows; what shows is GEOMETRY and albedo contrast"). Real meshes at the stone / ground and stone / stone contacts:
//   (1) SEAM FILL   soil wedges, moss cushions, wedged spalls - on the up-facing seam points of the joins bake (contact/joins.js
//                   bakeAll .seam, 8 cm cells)
//   (2) FOOT SKIRT  G10 (planner 11-11): a welded STRIP along each stone / ground crossing (no grid outline): climbs 2-5 cm up the
//                   face, falls to 1.5 cm UNDER THE RENDERED GROUND (the terrain_fine mesh, not the analytic height) within <= 8 cm,
//                   skipped where the pocket map grows moss / plants; damp-dark next to the stone (aRock.x), the ground's own colour
//   (3) SHORE COBBLES 2-5 cm rounded, half in the water, hugging the stone at the water line; spalls share the draw
//                   (the G9 grid SILT COLLAR is dropped: it drew a 3.5 cm staircase on the water)
//   (4) LIFE        tuft spots (seams + uphill feet) for the pocket-tuft system (pocketplants.js registry.ctTuftAdd)
//   G10 priority: every piece is projected into the client's frames 01 (pond bank) and 03 (hill view); pieces >= 6 px there go
//   first, then those within 2 m of a path; the rest are not built (registry.ctGeo.stats.view = the per-kind projection report).
// Draws: skirt 1, wedges 1, moss 1, stones (spalls + cobbles) 1, tufts 2 (in pocketplants) = 6. All on mats.taihu except tufts.
// The pure builders take plain data: tools/g9_test.mjs runs them in node.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
export const GEO_ON = PARAMS.has('ctgeo') && PARAMS.get('ctgeo') !== '0';
// ?ctgeo=<skirt>,<seam>,<shore>,<life>  (1 = on, 0 = off; each a scale for heights / densities)
export const GQ = (() => { const a = (PARAMS.get('ctgeo') || '').split(',').map(Number); return [1, 1, 1, 1].map((d, i) => (Number.isFinite(a[i]) && a[i] >= 0 ? a[i] : d)); })();
// instance caps: G10 fewer, larger pieces where the client's frames / the paths see them
export const GEO_BUDGET = { skirt: 110000, wedge: 700, moss: 300, spall: 300, cobble: 500, tufts: 80 };
// the client's frames (planner 11-11): 01 = the pond bank (c_f01), 03 = the hill view (SHOT_VIEWS.hill, default fov 42); 1080 rows
export const CLIENT_CAMS = [
  { id: 'f01', cam: [1.75, 1.0, 0.0], look: [1.75, -0.7, -3.0], fov: 60 },
  { id: 'f03', cam: [4.0, 7.0, 4.0], look: [17.0, 3.0, 6.0], fov: 42 },
];
const ROWS = 1080, ASPECT = 16 / 9, MIN_PX = 6;
const camBasis = (C) => {
  const f = C.look.map((v, i) => v - C.cam[i]), fl = Math.hypot(...f); f[0] /= fl; f[1] /= fl; f[2] /= fl;
  let r = [f[2], 0, -f[0]]; const rl = Math.hypot(...r); r = r.map((v) => v / rl);        // right = f x up (y), horizontal
  r = [-r[0], -r[1], -r[2]];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  return { ...C, f, r, u, t: Math.tan(C.fov * Math.PI / 360) };
};
const CAMS = CLIENT_CAMS.map(camBasis);
/** projected size (px, 1080 rows) of a ball of radius rad at (x, y, z) in the client frame k (0 when outside the frame) */
export function clientPx(x, y, z, rad, k) {
  const C = CAMS[k], d = [x - C.cam[0], y - C.cam[1], z - C.cam[2]];
  const zc = d[0] * C.f[0] + d[1] * C.f[1] + d[2] * C.f[2]; if (zc < 0.1) return 0;
  const sx = (d[0] * C.r[0] + d[1] * C.r[1] + d[2] * C.r[2]) / (zc * C.t * ASPECT), sy = (d[0] * C.u[0] + d[1] * C.u[1] + d[2] * C.u[2]) / (zc * C.t);
  if (Math.abs(sx) > 1.02 || Math.abs(sy) > 1.02) return 0;
  return (2 * rad) / (2 * zc * C.t) * ROWS;
}
const clientMax = (x, y, z, rad) => Math.max(clientPx(x, y, z, rad, 0), clientPx(x, y, z, rad, 1));
/** keep the n best: client-frame pieces >= MIN_PX first (largest first), then those within 2 m of a path (nearest first) */
export function capView(list, n) {
  const pri = list.map((o) => [o.px >= MIN_PX ? -o.px : o.dp < 2 ? 1000 + o.dp : Infinity, o]).filter((a) => a[0] < Infinity);
  pri.sort((a, b) => a[0] - b[0]);
  return pri.slice(0, n).map((a) => a[1]);
}
export function capNear(list, n) {
  if (list.length <= n) return list;
  return list.map((o) => [(o.dp ?? 0) + 1.5 * hashU(Math.round(o.x * 1000), Math.round(o.z * 1000), 77), o]).sort((a, b) => a[0] - b[0]).slice(0, n).map((a) => a[1]);
}
const pct = (a, q) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1); };
function viewReport(list) {
  const r = {}; for (const k of [0, 1]) { const px = list.map((o) => o['px' + k] || 0).filter((v) => v > 0); r[CLIENT_CAMS[k].id] = { inView: px.length, ge6: px.filter((v) => v >= MIN_PX).length, p50: pct(px, 0.5), p90: pct(px, 0.9) }; }
  return r;
}

const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const hashU = (a, b, c) => { let h = (Math.imul(a | 0, 0x8da6b343) ^ Math.imul(b | 0, 0xd8163841) ^ Math.imul(c | 0, 0xcb1ab31f)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0; h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0; h ^= h >>> 16; return (h >>> 8) / 16777216; };
// smooth value noise (2D, ~1 unit cells), [0, 1]
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hashU(ix, iz, 7), b = hashU(ix + 1, iz, 7), c = hashU(ix, iz + 1, 7), d = hashU(ix + 1, iz + 1, 7);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x, z) => 0.6 * vnoise(x, z) + 0.3 * vnoise(x * 2.3 + 5.1, z * 2.3 - 3.7) + 0.1 * vnoise(x * 5.3 - 1.1, z * 5.3 + 8.3);

/** spatial hash of ring points (cell c) */
function ringHash(ring, c) {
  const M = new Map();
  for (let i = 0; i < ring.length; i++) { const P = ring[i], k = Math.floor(P.x / c) * 73856093 ^ Math.floor(P.z / c) * 19349663; let a = M.get(k); if (!a) M.set(k, (a = [])); a.push(i); }
  return (x, z, r) => {
    let best = -1, bd = r * r; const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c), z0 = Math.floor((z - r) / c), z1 = Math.floor((z + r) / c);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const a = M.get(ix * 73856093 ^ iz * 19349663); if (!a) continue;
      for (const i of a) { const P = ring[i], d = (P.x - x) ** 2 + (P.z - z) ** 2; if (d < bd) { bd = d; best = i; } }
    }
    return best;
  };
}

/**
 * The RENDERED ground: the terrain_fine mesh (a 16 cm grid, terrain/ground.js gridFinish: per cell the diagonal along the smaller
 * height difference), triangle-interpolated exactly like the GPU draws it. Falls back to fallbackAt outside the tile.
 */
export function meshGroundFn(geo, fallbackAt) {
  const P = geo.attributes.position.array, n = P.length / 3;
  // grid size from the first row (constant z)
  let nx = 1; while (nx < n && Math.abs(P[nx * 3 + 2] - P[2]) < 1e-6) nx++;
  const nz = Math.round(n / nx); if (nx < 2 || nz < 2 || nx * nz !== n) return fallbackAt;
  const x0 = P[0], z0 = P[2], dx = (P[(nx - 1) * 3] - x0) / (nx - 1), dz = (P[((nz - 1) * nx) * 3 + 2] - z0) / (nz - 1);
  const Y = (i, j) => P[(j * nx + i) * 3 + 1];
  return (x, z) => {
    const fx = (x - x0) / dx, fz = (z - z0) / dz, i = Math.floor(fx), j = Math.floor(fz);
    if (i < 0 || j < 0 || i >= nx - 1 || j >= nz - 1) return fallbackAt(x, z);
    const u = fx - i, v = fz - j, ya = Y(i, j), yb = Y(i + 1, j), yc = Y(i, j + 1), yd = Y(i + 1, j + 1);
    if (Math.abs(ya - yd) < Math.abs(yb - yc)) return v > u ? ya + (yd - yc) * u + (yc - ya) * v : ya + (yb - ya) * u + (yd - yb) * v;   // diagonal a-d
    return u + v < 1 ? ya + (yb - ya) * u + (yc - ya) * v : yd + (yc - yd) * (1 - u) + (yb - yd) * (1 - v);                       // diagonal b-c
  };
}

/**
 * Stone / ground crossing SEGMENTS of one stone (triangles that cross the rendered ground; flat tops / undersides and the water skipped):
 * pushes { a: [x, y, z], b: [x, y, z], nx, nz } (horizontal outward face normal) into out.
 */
export function crossSegs(pos, index, matrix, groundAt, waterY, out) {
  const n = pos.length / 3, W = new Float32Array(n * 3), Hg = new Float32Array(n), e = matrix ? matrix.elements : null;
  for (let i = 0; i < n; i++) {
    let x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (e) { const X = e[0] * x + e[4] * y + e[8] * z + e[12], Yy = e[1] * x + e[5] * y + e[9] * z + e[13], Z = e[2] * x + e[6] * y + e[10] * z + e[14]; x = X; y = Yy; z = Z; }
    W[i * 3] = x; W[i * 3 + 1] = y; W[i * 3 + 2] = z; Hg[i] = y - groundAt(x, z);
  }
  const det = e ? e[0] * (e[5] * e[10] - e[9] * e[6]) - e[4] * (e[1] * e[10] - e[9] * e[2]) + e[8] * (e[1] * e[6] - e[5] * e[2]) : 1;
  const nt = index ? index.length / 3 : n / 3, cr = [];
  for (let t = 0; t < nt; t++) {
    const a = index ? index[t * 3] : t * 3, b = index ? index[t * 3 + 1] : t * 3 + 1, c = index ? index[t * 3 + 2] : t * 3 + 2;
    const ha = Hg[a], hb = Hg[b], hc = Hg[c], np = (ha > 0) + (hb > 0) + (hc > 0);
    if (np === 0 || np === 3) continue;
    if (Math.abs(ha) > 0.6 && Math.abs(hb) > 0.6 && Math.abs(hc) > 0.6) continue;
    cr.length = 0;
    for (const [p, q, hp, hq] of [[a, b, ha, hb], [b, c, hb, hc], [c, a, hc, ha]]) {
      if ((hp > 0) === (hq > 0)) continue;
      const f = hp / (hp - hq);
      cr.push([W[p * 3] + (W[q * 3] - W[p * 3]) * f, W[p * 3 + 1] + (W[q * 3 + 1] - W[p * 3 + 1]) * f, W[p * 3 + 2] + (W[q * 3 + 2] - W[p * 3 + 2]) * f]);
    }
    if (cr.length < 2) continue;
    const e1x = W[b * 3] - W[a * 3], e1y = W[b * 3 + 1] - W[a * 3 + 1], e1z = W[b * 3 + 2] - W[a * 3 + 2];
    const e2x = W[c * 3] - W[a * 3], e2y = W[c * 3 + 1] - W[a * 3 + 1], e2z = W[c * 3 + 2] - W[a * 3 + 2];
    let fx = e1y * e2z - e1z * e2y, fy = e1z * e2x - e1x * e2z, fz = e1x * e2y - e1y * e2x;
    if (det < 0) { fx = -fx; fy = -fy; fz = -fz; }
    const fl = Math.hypot(fx, fy, fz); if (fl < 1e-12) continue;
    if (Math.abs(fy / fl) > 0.85) continue;
    if (cr[0][1] < waterY + 0.04 || cr[1][1] < waterY + 0.04) continue;
    const l = Math.hypot(fx, fz) || 1;
    out.push({ a: cr[0], b: cr[1], nx: fx / l, nz: fz / l });
  }
  return out;
}

/**
 * FOOT SKIRT G10: welded strips along the crossing segments. Each segment end is a column (welded by a 2 mm key); a column has the
 * mean outward normal of its segments and 5 rows out from the face: d = -2 cm (inside the stone), 0 (on the face, H above the
 * ground), .3W, .6W, W (1.5 cm under the rendered ground). H 2-5 cm (more on uphill faces), W = min(8 cm, 4.5 cm + .7 H).
 * fade(x, z) 0..1 scales H per column (pocket moss / plants, path distance); columns under .05 are dropped and their strips end.
 * returns { pos, idx, rk, stats }  (rk = aRock: x damp shade .7 at the face -> 1 out, y .2 contact soil, z 10.5, w 0)
 */
export function stripSkirt(segs, groundAt, opts = {}) {
  const K = opts.scale ?? 1, fade = opts.fade || (() => 1), upAt = opts.upAt || (() => 0);
  const cols = new Map(), colList = [];
  const key = (p) => Math.round(p[0] * 500) * 73856093 ^ Math.round(p[2] * 500) * 19349663 ^ Math.round(p[1] * 500) * 83492791;
  const col = (p, s) => {
    const k = key(p); let c = cols.get(k);
    if (!c) { c = { x: p[0], y: p[1], z: p[2], nx: 0, nz: 0, deg: 0, id: colList.length }; cols.set(k, c); colList.push(c); }
    const L = Math.hypot(s.b[0] - s.a[0], s.b[2] - s.a[2]) + 1e-4; c.nx += s.nx * L; c.nz += s.nz * L; c.deg++;
    return c;
  };
  const edges = [];
  for (const s of segs) { const A = col(s.a, s), B = col(s.b, s); if (A !== B) edges.push([A, B]); }
  const R = 5, pos = [], rk = [], base = new Int32Array(colList.length).fill(-1);
  let kept = 0;
  for (const c of colList) {
    const l = Math.hypot(c.nx, c.nz); if (l < 1e-6) continue;
    c.nx /= l; c.nz /= l;
    const n1 = fbm(c.x * 6.5 + 11.3, c.z * 6.5 - 4.1), n2 = vnoise(c.x * 19 - 2.7, c.z * 19 + 6.6);
    const f = fade(c.x + c.nx * 0.05, c.z + c.nz * 0.05) * (c.deg < 2 ? 0.35 : 1);
    if (f < 0.05) continue;
    const up = Math.max(0, Math.min(1, upAt(c.x, c.z, c.nx, c.nz)));
    const H = K * f * Math.min(0.05, Math.max(0.02, (0.022 + 0.03 * up) * (0.5 + 1.0 * n1) + 0.006 * (n2 - 0.5)));
    const W = Math.min(0.08, 0.045 + 0.7 * H);
    base[c.id] = pos.length / 3; kept++;
    const D = [-0.02, 0, 0.3 * W, 0.6 * W, W];
    for (let r = 0; r < R; r++) {
      const d = D[r], x = c.x + c.nx * d, z = c.z + c.nz * d, g = groundAt(x, z), u = Math.max(0, d) / W;
      const y = r === 0 ? groundAt(c.x, c.z) + H * 1.05 : r === R - 1 ? g - 0.015 : g + H * (1 - u) * (1 - u) * (1 - 0.15 * sm(0.6, 1, u)) - 0.015 * sm(0.75, 1, u) + 0.003 * (n2 - 0.5) * (1 - u);
      pos.push(x, y, z); rk.push(0.7 + 0.3 * sm(0, 1, u) + 0.06 * (n2 - 0.5), 0.2, 10.5, 0);
    }
  }
  const idx = []; let tris = 0;
  for (const [A, B] of edges) {
    const a = base[A.id], b = base[B.id]; if (a < 0 || b < 0) continue;
    // winding: the strip's top faces up (cross of along x out)
    const ax = B.x - A.x, az = B.z - A.z, ox = A.nx + B.nx, oz = A.nz + B.nz, upw = az * ox - ax * oz;   // y of (along x out)
    for (let r = 0; r < R - 1; r++) {
      const a0 = a + r, a1 = a + r + 1, b0 = b + r, b1 = b + r + 1;
      if (upw > 0) idx.push(a0, b0, a1, a1, b0, b1); else idx.push(a0, a1, b0, a1, b1, b0);
      tris += 2;
    }
  }
  const nv = pos.length / 3;
  return { pos: new Float32Array(pos), idx: nv > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), rk: new Float32Array(rk), stats: { verts: nv, tris, cols: colList.length, kept, segs: segs.length } };
}

/**
 * (G9, kept for the record / tests) FOOT SKIRT + silt collar as a grid heightfield over the band round the contact rings.
 */
export function skirtGeometry(ring, water, groundAt, opts = {}) {
  const G = opts.res ?? 0.035, WY = opts.waterY ?? -1e9, K = opts.scale ?? 1, keep = opts.keep || (() => true);
  const REACH = 0.2, INNER = 0.05;
  const near = ringHash(ring, 0.25), nearW = ringHash(water, 0.25);
  const nodes = new Map(), pos = [], rk = [], info = [];
  const nodeAt = (ix, iz) => {
    const key = ix * 1000003 + iz; if (nodes.has(key)) return nodes.get(key);
    const x = ix * G, z = iz * G; let id = -1;
    const i = near(x, z, REACH + 0.04);
    if (i >= 0 && keep(x, z)) {
      const P = ring[i], dx = x - P.x, dz = z - P.z, d = dx * P.nx + dz * P.nz;
      const g = groundAt(x, z);
      if (d > -INNER && d < REACH && g > WY + 0.02) {
        const n1 = fbm(x * 6.5 + 11.3, z * 6.5 - 4.1), n2 = vnoise(x * 19 - 2.7, z * 19 + 6.6);
        const H = K * Math.min(0.1, Math.max(0.025, (0.03 + 0.05 * (P.up ?? 0)) * (0.45 + 1.1 * n1) + 0.012 * (n2 - 0.5)));
        const W = 0.07 + 1.25 * H + 0.04 * n1;
        const u = Math.max(0, d) / W;
        let y;
        if (u >= 1) y = g - 0.012;
        else y = g + H * (1 - u) * (1 - u) * (1 - 0.15 * sm(0.6, 1, u)) - 0.012 * sm(0.75, 1, u) + 0.004 * (n2 - 0.5) * (1 - u);
        id = pos.length / 3; pos.push(x, y, z); rk.push(0.8 + 0.15 * n2, 0.2, 10.5, 0); info.push(u >= 1 ? 2 : d < -0.02 ? 0 : 1);
      }
    }
    if (id < 0 && water.length) {
      const j = nearW(x, z, 0.1);
      if (j >= 0) {
        const P = water[j], d = (x - P.x) * P.nx + (z - P.z) * P.nz;
        const W = (0.02 + 0.04 * fbm(x * 9.1 - 3.3, z * 9.1 + 1.7)) * K;
        if (d > -0.03 && d < W + G) {
          const u = Math.max(0, d) / W;
          id = pos.length / 3; pos.push(x, WY + (u >= 1 ? -0.004 : 0.0025 * (1 - u) + 0.0005), z);
          rk.push(0.75, 0.6, 10.5, 0); info.push(u >= 1 ? 2 : d < -0.01 ? 0 : 1);
        }
      }
    }
    nodes.set(key, id); return id;
  };
  const sq = new Map();
  for (const R of [ring, water]) for (const P of R) {
    const r = R === ring ? REACH : 0.08, x0 = Math.floor((P.x - r) / G), x1 = Math.floor((P.x + r) / G), z0 = Math.floor((P.z - r) / G), z1 = Math.floor((P.z + r) / G);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) sq.set(ix * 1000003 + iz, [ix, iz]);
  }
  const idx = []; let tris = 0;
  for (const [ix, jz] of sq.values()) {
    const a = nodeAt(ix, jz), b = nodeAt(ix + 1, jz), c = nodeAt(ix, jz + 1), d = nodeAt(ix + 1, jz + 1);
    if (a < 0 || b < 0 || c < 0 || d < 0) continue;
    const s = info[a] + info[b] + info[c] + info[d];
    if (info[a] === 2 && info[b] === 2 && info[c] === 2 && info[d] === 2) continue;
    if (s === 0) continue;
    idx.push(a, c, b, b, c, d); tris += 2;
  }
  const used = new Int32Array(pos.length / 3).fill(-1), P2 = [], R2 = [], I2 = [];
  for (const v of idx) { if (used[v] < 0) { used[v] = P2.length / 3; P2.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); R2.push(rk[v * 4], rk[v * 4 + 1], rk[v * 4 + 2], rk[v * 4 + 3]); } I2.push(used[v]); }
  return { pos: new Float32Array(P2), idx: P2.length / 3 > 65535 ? new Uint32Array(I2) : new Uint16Array(I2), rk: new Float32Array(R2), stats: { verts: P2.length / 3, tris, nodes: nodes.size } };
}

/**
 * SEAM pieces from the joins bake's seam points (Float32Array, 7 per point: x y z nx ny nz gap; up-facing, gap < 1.2 cm).
 * G10 sizes (planner 11-11): wedges 10-25 cm long, cushions 8-20 cm across, tufts (fern / grass clumps 15-30 cm) at the feet.
 * Returns { wedge, moss, spall, tufts } lists: { x, y, z, sx, sy, sz, yaw, rx, rz, dp, px, px0, px1 }
 */
export function seamPieces(seam, opts = {}) {
  const K = opts.scale ?? 1, pdist = opts.pdist || (() => 0);
  const wedge = [], moss = [], spall = [], tufts = [];
  const view = (o, rad) => { o.px0 = clientPx(o.x, o.y, o.z, rad, 0); o.px1 = clientPx(o.x, o.y, o.z, rad, 1); o.px = Math.max(o.px0, o.px1); return o; };
  for (let o = 0; o < seam.length; o += 7) {
    const x = seam[o], y = seam[o + 1], z = seam[o + 2], nx = seam[o + 3], nz = seam[o + 5], gap = Math.max(0, seam[o + 6]);
    const ix = Math.round(x * 100), iy = Math.round(y * 100), iz = Math.round(z * 100), h = (s) => hashU(ix * 31 + s, iy, iz);
    const dp = pdist(x, z);
    if (h(1) > 0.5) continue;                                   // seam points every 8 cm; 10-25 cm pieces need half of them
    const nl = Math.hypot(nx, nz) || 1, ux = nx / nl, uz = nz / nl;
    const yaw = Math.atan2(-uz, ux) + Math.PI / 2;
    const cx = x + ux * gap * 0.5, cz = z + uz * gap * 0.5;
    const L = (0.1 + 0.15 * h(2)) * K, Wd = Math.max(0.045, Math.min(0.1, 2 * gap + 0.04 + 0.03 * h(3))) * K, H = (0.025 + 0.025 * h(4)) * K;
    wedge.push(view({ x: cx, y: y - 0.35 * H, z: cz, sx: L * 0.5, sy: H, sz: Wd * 0.5, yaw, rx: (h(5) - 0.5) * 0.25, rz: (h(6) - 0.5) * 0.25, dp }, L * 0.5));
    if (h(7) < 0.35) { const s = (0.04 + 0.06 * h(8)) * K; moss.push(view({ x: cx + (h(9) - 0.5) * 0.04, y: y - 0.1 * H, z: cz + (h(10) - 0.5) * 0.04, sx: s, sy: s * (0.2 + 0.07 * h(11)), sz: s * (0.75 + 0.3 * h(12)), yaw: h(13) * 6.283, rx: 0, rz: 0, dp }, s)); }
    if (h(14) < 0.3) { const s = (0.02 + 0.02 * h(15)) * K; spall.push(view({ x: cx + (h(16) - 0.5) * 0.05, y: y + 0.1 * s, z: cz + (h(17) - 0.5) * 0.05, sx: s, sy: s * 0.55, sz: s * 0.8, yaw: h(18) * 6.283, rx: (h(19) - 0.5) * 1.2, rz: (h(20) - 0.5) * 1.2, dp }, s)); }
    if (h(21) < 0.12) tufts.push(view({ x: cx, y: y - 0.2 * H, z: cz, fern: h(22) < 0.5, dp }, 0.11));
  }
  return { wedge, moss, spall, tufts };
}

/** SHORE cobbles along the water rings: 2.4-5.6 cm, half in the water, hugging the stone */
export function shorePieces(water, waterY, opts = {}) {
  const K = opts.scale ?? 1, out = [], seen = new Set();
  for (const P of water) {
    const ix = Math.round(P.x * 100), iz = Math.round(P.z * 100), h = (s) => hashU(ix, iz, s + 40);
    const key = Math.floor(P.x / 0.05) * 7919 + Math.floor(P.z / 0.05); if (seen.has(key)) continue; seen.add(key);
    if (h(1) > 0.55 * sm(0.25, 0.6, fbm(P.x * 3.3 + 2.2, P.z * 3.3 - 9.1)) + 0.12) continue;
    const s = (0.012 + 0.016 * Math.pow(h(2), 1.5)) * K, d = s * 0.7 + 0.04 * h(3) * h(3);
    const o = { x: P.x + P.nx * d + (h(4) - 0.5) * 0.02 * -P.nz, y: waterY - s * (0.15 + 0.25 * h(5)), z: P.z + P.nz * d + (h(4) - 0.5) * 0.02 * P.nx, sx: s, sy: s * (0.55 + 0.15 * h(6)), sz: s * (0.8 + 0.25 * h(7)), yaw: h(8) * 6.283, rx: 0, rz: 0, wet: 1 };
    o.px0 = clientPx(o.x, o.y, o.z, s, 0); o.px1 = clientPx(o.x, o.y, o.z, s, 1); o.px = Math.max(o.px0, o.px1);
    out.push(o);
  }
  return out;
}

/** smooth rounded lump (42 verts): soil wedge / moss cushion / cobble; aRock = [shade, y, kind, 0] */
export function lumpGeometry(seed, flat, rkY, kind) {
  let g = new THREE.IcosahedronGeometry(1, 1); g.deleteAttribute('normal'); g.deleteAttribute('uv'); g = mergeVertices(g, 1e-4);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), f = 0.82 + 0.3 * hashU(Math.round(x * 1e3), Math.round(y * 1e3), Math.round(z * 1e3) + seed);
    p.setXYZ(i, x * f, (y > 0 ? y * flat : y * 0.6) * f, z * f);
  }
  g.computeVertexNormals();
  const n = p.count, rk = new Float32Array(n * 4), uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { rk[i * 4] = 0.6 + 0.4 * Math.min(1, (p.getY(i) + 0.6) / 1.2); rk[i * 4 + 1] = rkY; rk[i * 4 + 2] = kind; rk[i * 4 + 3] = 0; uv[i * 2] = p.getX(i) * 0.05; uv[i * 2 + 1] = p.getZ(i) * 0.05; }
  g.setAttribute('aRock', new THREE.BufferAttribute(rk, 4)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/**
 * The page builder. A: { segs (G10 crossing segments), ring (stones in soil + up), water (water rings), groundAt (RENDERED ground),
 * upAt, pocketAt, seam (joins bake) | null, mats, pdist, waterY, yieldNow }. Adds group 'contact_g9' under the 'contact' root.
 */
export async function buildContactGeo(ctx, A) {
  const t0 = performance.now(), yieldNow = A.yieldNow || (() => Promise.resolve());
  let croot = ctx.scene.children.find((c) => c.name === 'contact');
  if (!croot) { croot = new THREE.Group(); croot.name = 'contact'; ctx.scene.add(croot); }
  const group = new THREE.Group(); group.name = 'contact_g9'; croot.add(group);
  ctx.tag?.(group, { noRainOcc: true });
  const mat = A.mats.taihu, stats = { g10: true };
  const tagMesh = (m, name, shadow) => { m.name = name; m.userData.pmNoJunction = true; ctx.tag?.(m, { noCastShadow: !shadow, noPointShadow: true, noRainOcc: true }); group.add(m); };
  // (2) skirt strips (no collar)
  if (GQ[0] > 0 && A.segs) {
    const pk = A.pocketAt || (() => 0);
    const fade = (x, z) => (1 - sm(0.08, 0.3, pk(x, z))) * (A.pdist(x, z) < 14 ? 1 : 0);
    const S = stripSkirt(A.segs, A.groundAt, { scale: GQ[0], fade, upAt: A.upAt });
    if (S.stats.verts) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(S.pos, 3)); g.setAttribute('aRock', new THREE.BufferAttribute(S.rk, 4));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(S.pos.length / 3 * 2), 2));
      g.setIndex(new THREE.BufferAttribute(S.idx, 1)); g.computeVertexNormals();
      g.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(new Float32Array(3), 3));
      const im = new THREE.InstancedMesh(g, mat, 1); im.setMatrixAt(0, new THREE.Matrix4()); im.setColorAt(0, new THREE.Color(1, 1, 1));
      im.computeBoundingBox(); im.computeBoundingSphere(); tagMesh(im, 'contact_g9_skirt', true);
    }
    // projection of the skirt's face row (its visible part) into the client frames
    const fr = [0, 0]; for (let i = 5; i < S.pos.length; i += 15) { const x = S.pos[i - 2], y = S.pos[i - 1], z = S.pos[i]; for (const k of [0, 1]) if (clientPx(x, y, z, 0.03, k) > 0) fr[k]++; }
    stats.skirt = { ...S.stats, colsIn01: fr[0], colsIn03: fr[1] };
    await yieldNow();
  }
  // (1) seam pieces + (3) shore cobbles: client-frame priority
  const P = A.seam && GQ[1] > 0 ? seamPieces(A.seam, { scale: GQ[1], pdist: A.pdist }) : { wedge: [], moss: [], spall: [], tufts: [] };
  let cob = GQ[2] > 0 ? shorePieces(A.water, A.waterY, { scale: GQ[2] }) : [];
  for (const o of cob) o.dp = A.pdist(o.x, o.z);
  stats.pre = { wedge: P.wedge.length, moss: P.moss.length, spall: P.spall.length, cobble: cob.length, tufts: P.tufts.length };
  stats.view = { wedge: viewReport(P.wedge), moss: viewReport(P.moss), spall: viewReport(P.spall), cobble: viewReport(cob), tufts: viewReport(P.tufts) };
  P.wedge = capView(P.wedge, GEO_BUDGET.wedge); P.moss = capView(P.moss, GEO_BUDGET.moss); P.spall = capView(P.spall, GEO_BUDGET.spall); cob = capView(cob, GEO_BUDGET.cobble);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
  const mk = (tpl, list, name, colour) => {
    if (!list.length) return 0;
    const g = tpl.clone(), im = new THREE.InstancedMesh(g, mat, list.length), cc = new Float32Array(list.length * 3);
    list.forEach((o, i) => { p.set(o.x, o.y, o.z); e.set(o.rx || 0, o.yaw || 0, o.rz || 0, 'YXZ'); q.setFromEuler(e); s.set(o.sx, o.sy, o.sz); m4.compose(p, q, s); im.setMatrixAt(i, m4); im.setColorAt(i, new THREE.Color(1, 1, 1)); colour(cc, i, o); });
    g.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
    im.instanceMatrix.needsUpdate = true; im.computeBoundingBox(); im.computeBoundingSphere(); tagMesh(im, name, false);
    return list.length * g.attributes.position.count;
  };
  const h3 = (o, k) => hashU(Math.round(o.x * 1000), Math.round(o.z * 1000), k);
  const soilCol = () => {};   // 0 = the ground's own colour (kind 10 contact soil reads uCtAlb)
  // matint 11-10: the garden's rendered moss sits at hue 83-85 deg, saturation .44-.47: body (.064, .080, .042), brighter tips
  const mossCol = (cc, i, o) => { const v = 0.8 + 0.5 * h3(o, 1), y = h3(o, 2); cc[i * 3] = (0.064 + 0.026 * y) * v; cc[i * 3 + 1] = (0.08 + 0.035 * y) * v; cc[i * 3 + 2] = (0.042 + 0.016 * y) * v; };
  const stoneCol = (cc, i, o) => { const v = 0.1 + 0.09 * h3(o, 3), w = h3(o, 4), d = o.wet ? 0.15 : 0.3; const c = [v * (1.02 + 0.08 * w), v, v * (0.95 - 0.08 * w)].map((c, k) => c + ([0.3, 0.25, 0.19][k] - c) * d * (o.wet ? 0.5 : 1)); cc[i * 3] = c[0]; cc[i * 3 + 1] = c[1]; cc[i * 3 + 2] = c[2]; };
  stats.wedgeV = mk(lumpGeometry(1, 0.55, 0.2, 10.5), P.wedge, 'contact_g9_wedge', soilCol);
  stats.mossV = mk(lumpGeometry(2, 0.7, 0.62, 6.75), P.moss, 'contact_g9_moss', mossCol);
  stats.stoneV = mk(lumpGeometry(3, 0.75, 0.62, 6.75), P.spall.concat(cob), 'contact_g9_stones', stoneCol);
  stats.n = { wedge: P.wedge.length, moss: P.moss.length, spall: P.spall.length, cobble: cob.length };
  // (4) life: tuft spots in the seams + on the uphill feet, client frames first (pocketplants.js adds them on its own material)
  if (GQ[3] > 0) {
    const spots = P.tufts.slice();
    for (const R of A.ring) {
      if ((R.up ?? 0) < 0.3) continue; const hh = hashU(Math.round(R.x * 100), Math.round(R.z * 100), 91); if (hh > 0.08) continue;
      const x = R.x + R.nx * 0.06, z = R.z + R.nz * 0.06, y = A.groundAt(x, z), o = { x, y, z, fern: hh < 0.035, dp: A.pdist(R.x, R.z) };
      o.px0 = clientPx(x, y, z, 0.11, 0); o.px1 = clientPx(x, y, z, 0.11, 1); o.px = Math.max(o.px0, o.px1); spots.push(o);
    }
    stats.view.tuftSpots = viewReport(spots);
    const pick = capView(spots, GEO_BUDGET.tufts).map((o) => ({ ...o, big: true }));
    const tEnd = performance.now() + 30000;   // 30 s wall clock (600 x 50 ms polls took ~an hour on a SwiftShader page without plants)
    while (!ctx.registry.ctTuftAdd && performance.now() < tEnd) await new Promise((r) => setTimeout(r, 250));
    stats.tufts = ctx.registry.ctTuftAdd ? ctx.registry.ctTuftAdd(pick) : 'no tuft system';
    const tg = ctx.scene.getObjectByName('contact_g9_tufts'); if (tg && tg.parent !== group) group.add(tg);   // hidden / clay with the rest
  }
  stats.verts = (stats.skirt?.verts || 0) + stats.wedgeV + stats.mossV + stats.stoneV + (stats.tufts?.verts || 0);
  let draws = 0; group.traverse((o) => { if (o.isMesh) draws++; }); stats.draws = draws;
  stats.ms = Math.round(performance.now() - t0);
  ctx.registry.ctGeo = { group, stats, pieces: { wedge: P.wedge, moss: P.moss, spall: P.spall, cobble: cob } };
  console.log('[contact] g9 geometry ' + JSON.stringify(stats));
  return stats;
}

/**
 * Page inputs, from rockery.js right after the rubble (same items + the pond-shore stones it skips): the G10 crossing segments on
 * the RENDERED ground (terrain_fine), the soil contact rings (with the uphill share 'up', like rubble.js), the water-plane rings,
 * the pocket weight (moss / plants), the path distance. -> ctx.registry.ctGeoIn
 */
export function prepContactGeo(ctx, items, shoreItems, ringOf, pathDistFn, coarseAt) {
  const L = ctx.layout, WY = L.WATER_Y, heightAt = ctx.registry.terrain?.heightAt || L.groundHeight;
  const tf = ctx.scene.getObjectByName('terrain_fine');
  const gm = tf && tf.geometry ? meshGroundFn(tf.geometry, heightAt) : heightAt;
  const ring = [], seen = new Set(), water = [], seenW = new Set(), segs = [];
  for (const it of items.concat(shoreItems)) {
    if (it.kind === 'granite') continue;
    ringOf(it.geo, it.matrix, gm, coarseAt || null, 0.04, ring, seen, WY);
    ringOf(it.geo, it.matrix, () => WY, null, 0.03, water, seenW, -1e9);
    crossSegs(it.geo.attributes.position.array, it.geo.index ? it.geo.index.array : null, it.matrix, gm, WY, segs);
  }
  const gS = 0.18;
  const upAt = (x, z, nx, nz) => {
    const gx = (gm(x + gS, z) - gm(x - gS, z)) / (2 * gS), gz = (gm(x, z + gS) - gm(x, z - gS)) / (2 * gS), sl = Math.hypot(gx, gz);
    if (sl > 1.0) return -1;   // steeper than 45 deg: a bank / cliff
    return sl > 1e-3 ? Math.max(0, (nx * gx + nz * gz) / sl * Math.min(1, Math.max(0, (sl - 0.03) / 0.27))) : 0;
  };
  for (const P of ring) P.up = upAt(P.x, P.z, P.nx, P.nz);
  const segsOk = segs.filter((s) => upAt((s.a[0] + s.b[0]) / 2, (s.a[2] + s.b[2]) / 2, s.nx, s.nz) >= 0);
  const pm = ctx.registry.ctPocket;
  const pocketAt = pm && pm.at ? (x, z) => pm.at(x, z).w || 0 : () => 0;
  const inp = { segs: segsOk, ring: ring.filter((P) => P.up >= 0), water, groundAt: gm, upAt, pocketAt, pdist: pathDistFn(L), waterY: WY, meshGround: gm !== heightAt };
  ctx.registry.ctGeoIn = inp;
  return inp;
}
