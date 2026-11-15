// terrain/geom.js — 2D polygon helpers, path frames and a bevelled-stone mesh builder.
// All 2D points are [x, z] arrays in world metres.
import * as THREE from 'three';
import { smoothPolyline, resamplePolyline, clamp, noise } from '../../core/util.js';

// ------------------------------------------------------------------ polygon basics
export function polyArea(p) {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return a * 0.5;
}
export function polyCentroid(p) {
  let cx = 0, cz = 0, a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const f = p[j][0] * p[i][1] - p[i][0] * p[j][1];
    a += f; cx += (p[j][0] + p[i][0]) * f; cz += (p[j][1] + p[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) { let sx = 0, sz = 0; for (const q of p) { sx += q[0]; sz += q[1]; } return [sx / p.length, sz / p.length]; }
  return [cx / (3 * a), cz / (3 * a)];
}
export const ccw = (p) => (polyArea(p) < 0 ? p.slice().reverse() : p);

/** Clip a polygon by the half-plane  (x - px)*nx + (z - pz)*nz <= 0  (Sutherland–Hodgman). */
export function clipHalf(poly, px, pz, nx, nz) {
  const out = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const da = (a[0] - px) * nx + (a[1] - pz) * nz;
    const db = (b[0] - px) * nx + (b[1] - pz) * nz;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}
/** Clip polygon to an axis-aligned rectangle. */
export function clipRect(poly, x0, x1, z0, z1) {
  let p = clipHalf(poly, x1, 0, 1, 0); if (p.length < 3) return p;
  p = clipHalf(p, x0, 0, -1, 0); if (p.length < 3) return p;
  p = clipHalf(p, 0, z1, 0, 1); if (p.length < 3) return p;
  return clipHalf(p, 0, z0, 0, -1);
}

/** Offset a (CCW) polygon inward by d using vertex miters (good for convex / mildly concave). */
export function insetPoly(p, d) {
  const n = p.length, out = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = p[(i - 1 + n) % n], b = p[i], c = p[(i + 1) % n];
    let e1x = b[0] - a[0], e1z = b[1] - a[1]; let l1 = Math.hypot(e1x, e1z) || 1; e1x /= l1; e1z /= l1;
    let e2x = c[0] - b[0], e2z = c[1] - b[1]; let l2 = Math.hypot(e2x, e2z) || 1; e2x /= l2; e2z /= l2;
    // inward normals for CCW = left of edge = (-ez, ex)
    const n1x = -e1z, n1z = e1x, n2x = -e2z, n2z = e2x;
    let mx = n1x + n2x, mz = n1z + n2z; const ml = Math.hypot(mx, mz);
    if (ml < 1e-6) { mx = n1x; mz = n1z; } else { mx /= ml; mz /= ml; }
    const cosh = Math.max(0.35, mx * n1x + mz * n1z);
    out[i] = [b[0] + mx * d / cosh, b[1] + mz * d / cosh];
  }
  return out;
}

/** Round polygon corners: each corner replaced by `segs` points on a quadratic curve of radius ~r. */
export function roundCorners(p, r, segs = 2) {
  if (r <= 0 || segs < 1) return p;
  const n = p.length, out = [];
  for (let i = 0; i < n; i++) {
    const a = p[(i - 1 + n) % n], b = p[i], c = p[(i + 1) % n];
    const la = Math.hypot(a[0] - b[0], a[1] - b[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const rr = Math.min(r, la * 0.42, lc * 0.42);
    const p0 = [b[0] + (a[0] - b[0]) / la * rr, b[1] + (a[1] - b[1]) / la * rr];
    const p2 = [b[0] + (c[0] - b[0]) / lc * rr, b[1] + (c[1] - b[1]) / lc * rr];
    for (let s = 0; s <= segs; s++) {
      const t = s / segs, u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * b[1] + t * t * p2[1]]);
    }
  }
  return out;
}

export function pointInPoly(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
export function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0; t = clamp(t, 0, 1);
  return Math.hypot(ax + t * dx - px, az + t * dz - pz);
}

// ------------------------------------------------------------------ Voronoi (bounded)
/** Voronoi cells of `pts` clipped to convex polygon `bound`. Returns array of polygons (or null). */
export function voronoiCells(pts, bound, radius = 1.2) {
  const cells = [];
  const order = pts.map((p, i) => i).sort((a, b) => pts[a][0] - pts[b][0]);
  const sx = order.map((i) => pts[i][0]);
  for (let ii = 0; ii < order.length; ii++) {
    const i = order[ii], p = pts[i];
    let cell = bound.slice();
    for (let jj = ii - 1; jj >= 0 && p[0] - sx[jj] < radius; jj--) cell = cut(cell, p, pts[order[jj]]);
    for (let jj = ii + 1; jj < order.length && sx[jj] - p[0] < radius; jj++) cell = cut(cell, p, pts[order[jj]]);
    cells[i] = cell.length >= 3 ? cell : null;
  }
  function cut(cell, p, q) {
    if (cell.length < 3) return cell;
    const dz = q[1] - p[1]; if (Math.abs(dz) > radius) return cell;
    const mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2;
    return clipHalf(cell, mx, mz, q[0] - p[0], q[1] - p[1]);
  }
  return cells;
}

// ------------------------------------------------------------------ path frame
/** Smoothed, arclength-parametrised path. map(s, u) -> [x, z]; u = left offset. */
export class PathFrame {
  constructor(pts, { smooth = true, spacing = 0.04 } = {}) {
    const sm = smooth && pts.length > 2 ? smoothPolyline(pts, 10, false) : pts.map((p) => p.slice());
    this.pts = resamplePolyline(sm, spacing, false);
    const P = this.pts; this.s = [0];
    for (let i = 1; i < P.length; i++) this.s.push(this.s[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    this.length = this.s[this.s.length - 1];
    this.tan = P.map((_, i) => {
      const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
      const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l];
    });
  }
  _idx(s) {
    const S = this.s; s = clamp(s, 0, this.length);
    let lo = 0, hi = S.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; }
    const t = S[hi] > S[lo] ? (s - S[lo]) / (S[hi] - S[lo]) : 0;
    return [lo, hi, t];
  }
  at(s) {
    const [lo, hi, t] = this._idx(s), P = this.pts, T = this.tan;
    let tx = T[lo][0] + (T[hi][0] - T[lo][0]) * t, tz = T[lo][1] + (T[hi][1] - T[lo][1]) * t;
    const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    let x = P[lo][0] + (P[hi][0] - P[lo][0]) * t, z = P[lo][1] + (P[hi][1] - P[lo][1]) * t;
    // extrapolate beyond ends
    if (s < 0) { x += tx * s; z += tz * s; } else if (s > this.length) { x += tx * (s - this.length); z += tz * (s - this.length); }
    return { x, z, tx, tz, nx: -tz, nz: tx };
  }
  map(s, u) { const f = this.at(s); return [f.x + f.nx * u, f.z + f.nz * u]; }
  /** distance from (x,z) to the centre line and the arclength there (coarse search). */
  project(x, z) {
    const P = this.pts; let best = Infinity, bi = 0;
    for (let i = 0; i < P.length; i += 2) { const d = (P[i][0] - x) ** 2 + (P[i][1] - z) ** 2; if (d < best) { best = d; bi = i; } }
    let b2 = Infinity, bj = bi;
    for (let i = Math.max(0, bi - 3); i < Math.min(P.length, bi + 4); i++) { const d = (P[i][0] - x) ** 2 + (P[i][1] - z) ** 2; if (d < b2) { b2 = d; bj = i; } }
    const f = this.at(this.s[bj]);
    const u = (x - f.x) * f.nx + (z - f.z) * f.nz, ds = (x - f.x) * f.tx + (z - f.z) * f.tz;
    return { s: this.s[bj] + ds, u, d: Math.sqrt(b2) };
  }
}

// ------------------------------------------------------------------ mesh builder
/** Accumulates vertices: position, normal, uv, color, aStone(edgeDist, slabRand),
 *  aStone2(border: metres to the paved band's outer edge (9 = interior / not a path), traffic 0..1 (walked
 *  centre of a main route), low 0..1 (stone sits in a low spot / sunk / dished: standing water)), mlSlab (= slabRand). */
export const EX_DEFAULT = [9, 0, 0];
export class MeshBuilder {
  constructor() { this.P = []; this.N = []; this.U = []; this.C = []; this.S = []; this.X = []; this.I = []; this.n = 0; this.ex = EX_DEFAULT; this.exFn = null; }
  v(x, y, z, nx, ny, nz, u, w, r, g, b, e, k) {
    this.P.push(x, y, z); this.N.push(nx, ny, nz); this.U.push(u, w); this.C.push(r, g, b); this.S.push(e, k);
    const ex = this.exFn ? this.exFn(x, z) : this.ex;
    this.X.push(ex[0], ex[1], ex[2]);
    return this.n++;
  }
  /** triangle, flipped if its geometric normal opposes (ex,ey,ez) */
  tri(a, b, c, ex, ey, ez) {
    const P = this.P;
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az;
    const vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * ex + ny * ey + nz * ez < 0) this.I.push(a, c, b); else this.I.push(a, b, c);
  }
  get triCount() { return this.I.length / 3; }
  build() {
    if (!this.n) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.U, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    g.setAttribute('aStone', new THREE.Float32BufferAttribute(this.S, 2));
    g.setAttribute('aStone2', new THREE.Float32BufferAttribute(this.X, 3));
    // library per-slab variation (userData.slabVar): value / hue / roughness / drying per stone
    const sl = new Float32Array(this.n); for (let i = 0; i < this.n; i++) sl[i] = this.S[i * 2 + 1];
    g.setAttribute('mlSlab', new THREE.BufferAttribute(sl, 1));
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.I, 1) : new THREE.Uint16BufferAttribute(this.I, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
  /** walkable proxy: only up-facing triangles */
  buildTopProxy(minNy = 0.6) {
    const P = this.P, N = this.N, I = this.I, pos = [];
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t], b = I[t + 1], c = I[t + 2];
      if (N[a * 3 + 1] < minNy || N[b * 3 + 1] < minNy || N[c * 3 + 1] < minNy) continue;
      pos.push(P[a * 3], P[a * 3 + 1], P[a * 3 + 2], P[b * 3], P[b * 3 + 1], P[b * 3 + 2], P[c * 3], P[c * 3 + 1], P[c * 3 + 2]);
    }
    if (!pos.length) return null;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return g;
  }
}

/**
 * Add a bevelled stone (slab / block / brick / stepping stone) to a MeshBuilder.
 * o.poly      outline [[x,z],...] (any orientation; convex or star-shaped about centroid)
 * o.top       {y, gx, gz} plane through the centroid (y at centroid, slopes dy/dx, dy/dz) or a function (x,z)->y
 * o.bevel     edge radius (m)         o.segs  bevel segments (1..3)
 * o.bottom    absolute bottom y       (or o.depth below the lowest top point)
 * o.round     plan corner radius      o.roundSegs
 * o.dome      centre raise (m)        o.color [r,g,b]; o.edgeDark factor for bevel/sides; o.footDark
 * o.uvRot/o.uvOff  random texture placement (world-metre UVs)   o.rand  per-stone random 0..1
 * o.sideJag   random per-vertex outward jitter of the outline (m) (natural stones)
 * o.ex [border, traffic, low] per-stone constants or o.exFn(x, z) -> [..] per vertex (aStone2, see MeshBuilder)
 */
export function addStone(mb, o) {
  mb.ex = o.ex || EX_DEFAULT; mb.exFn = o.exFn || null;
  try { addStone0(mb, o); } finally { mb.ex = EX_DEFAULT; mb.exFn = null; }
}
function addStone0(mb, o) {
  let poly = ccw(o.poly);
  if (o.round) poly = roundCorners(poly, o.round, o.roundSegs ?? 2);
  // o.chip (0..1): broken arrises — a per-vertex flake facet cut into the top edge (corners break first).
  // Needs a fine outline, so the polygon is densified to o.chipRes; corner weight falls off over ~8 cm.
  const chip = o.chip || 0;
  let cornerW = null;
  if (chip > 0 && poly.length >= 3) {
    const res = o.chipRes ?? 0.045, nn = poly.length, sharp = [];
    for (let i = 0; i < nn; i++) {
      const a = poly[(i - 1 + nn) % nn], p = poly[i], c = poly[(i + 1) % nn];
      const e1x = p[0] - a[0], e1z = p[1] - a[1], e2x = c[0] - p[0], e2z = c[1] - p[1];
      const l1 = Math.hypot(e1x, e1z) || 1, l2 = Math.hypot(e2x, e2z) || 1;
      const cosT = (e1x * e2x + e1z * e2z) / (l1 * l2);      // 1 = straight, 0 = right-angle corner
      sharp.push(clamp((0.94 - cosT) / 0.8, 0, 1));
    }
    const dense = [], dW = [];
    for (let i = 0; i < nn; i++) {
      const a = poly[i], b = poly[(i + 1) % nn];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), m = Math.max(1, Math.ceil(len / res));
      for (let k = 0; k < m; k++) {
        const t = k / m, da = t * len, db = (1 - t) * len;
        dense.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        dW.push(Math.max(sharp[i] * Math.max(0, 1 - da / 0.08), sharp[(i + 1) % nn] * Math.max(0, 1 - db / 0.08)));
      }
    }
    poly = dense; cornerW = dW;
  }
  const n = poly.length; if (n < 3) return;
  const [cx, cz] = polyCentroid(poly);
  const top = typeof o.top === 'function' ? o.top : (() => { const t = o.top; return (x, z) => t.y + (t.gx || 0) * (x - cx) + (t.gz || 0) * (z - cz); })();
  const tg = typeof o.top === 'function' ? null : o.top;
  // top-plane normal
  let tnx = 0, tny = 1, tnz = 0;
  if (tg) { const l = Math.hypot(tg.gx || 0, 1, tg.gz || 0); tnx = -(tg.gx || 0) / l; tny = 1 / l; tnz = -(tg.gz || 0) / l; }
  const b = o.bevel ?? 0.012, segs = o.segs ?? 2;
  const col = o.color || [1, 1, 1], ed = o.edgeDark ?? 0.82, fd = o.footDark ?? 0.55;
  const rot = o.uvRot ?? 0, cr = Math.cos(rot), sr = Math.sin(rot);
  const uo = o.uvOff || [0, 0], rnd = o.rand ?? 0.5;
  const uvOf = (x, z) => [(x * cr - z * sr) + uo[0], (x * sr + z * cr) + uo[1]];
  const hj = (i, k) => { const v = Math.sin(i * 12.9898 + k * 78.233 + rnd * 437.585) * 43758.5453; return v - Math.floor(v); };
  // outward miter dirs
  const mdir = [];
  for (let i = 0; i < n; i++) {
    const a = poly[(i - 1 + n) % n], p = poly[i], c = poly[(i + 1) % n];
    let e1x = p[0] - a[0], e1z = p[1] - a[1]; const l1 = Math.hypot(e1x, e1z) || 1; e1x /= l1; e1z /= l1;
    let e2x = c[0] - p[0], e2z = c[1] - p[1]; const l2 = Math.hypot(e2x, e2z) || 1; e2x /= l2; e2z /= l2;
    let mx = e1z + e2z, mz = -e1x - e2x; const ml = Math.hypot(mx, mz) || 1; // outward = right of edge for CCW
    mdir.push([mx / ml, mz / ml]);
  }
  let perim = 0; const perAt = [0];
  for (let i = 0; i < n; i++) { perim += Math.hypot(poly[(i + 1) % n][0] - poly[i][0], poly[(i + 1) % n][1] - poly[i][1]); perAt.push(perim); }
  perim = Math.max(perim, 1e-3);
  // per-vertex chip: periodic noise along the perimeter (seamless) + corner weight -> flake depth cDrop, reach cIn
  const cIn = new Float32Array(n), cDrop = new Float32Array(n);
  if (chip > 0) {
    const size = o.chipSize ?? 0.022;
    // simplex noise sampled on a circle whose length is the perimeter (seamless, aperiodic): feature sizes
    // ~25 cm (clusters), ~9 cm (flakes), ~4 cm (detail) — well above the outline resolution: no saw teeth
    const R = perim / (Math.PI * 2), ox = hj(7, 1) * 50, oz = hj(8, 2) * 50;
    const N = (u, f, o) => noise.noise2(Math.cos(u) * R * f + ox + o, Math.sin(u) * R * f + oz - o);
    const thr = 1 - chip * 0.42;
    for (let i = 0; i < n; i++) {
      const u = perAt[i] / perim * Math.PI * 2;
      const v = 0.5 + 0.5 * (0.55 * N(u, 4, 0) + 0.45 * N(u, 9, 17));   // >= 11 cm features: never saw teeth
      const t = clamp((v + cornerW[i] * 0.4 * chip - thr) / 0.3, 0, 1);   // wide window: scalloped, not notched
      const c = size * t * t * (3 - 2 * t) * (0.65 + 0.35 * (0.5 + 0.5 * N(u, 7, 53)));
      cDrop[i] = c; cIn[i] = c * (1.25 + 0.5 * hj(i, 9));
    }
  }
  // rings: k=0 inner top (inset b + chip reach) ... k=segs outer (inset 0, drop b + chip depth)
  let minTop = Infinity;
  for (const p of poly) minTop = Math.min(minTop, top(p[0], p[1]));
  const bottom = o.bottom ?? (minTop - (o.depth ?? 0.12));
  const rings = [];
  for (let k = 0; k <= segs; k++) {
    const th = (k / segs) * Math.PI / 2;
    const ins = b * (1 - Math.sin(th)), drop = b * (1 - Math.cos(th));
    const ring = ins > 1e-5 ? insetPoly(poly, ins) : poly;
    rings.push({ ring, drop, th, ins });
  }
  const ringIdx = [];
  // distance-from-edge for the centre
  let dCentre = Infinity;
  for (let i = 0; i < n; i++) { const a = poly[i], c = poly[(i + 1) % n]; dCentre = Math.min(dCentre, segDist(cx, cz, a[0], a[1], c[0], c[1])); }
  dCentre = Math.min(dCentre, 0.5);
  // UVs on the fillet are unfolded (the texture continues around the arris at its true surface length: no
  // stretched "rope" bead); the arc length is accumulated per vertex across the rings
  const arc = new Float32Array(n), lastIns = new Float32Array(n), lastDrop = new Float32Array(n);
  const ring0P = [];
  for (let k = 0; k <= segs; k++) {
    const { ring, th } = rings[k];
    const t = k / segs;
    const shade = 1 - (1 - ed) * t;
    const ids = [];
    for (let i = 0; i < n; i++) {
      const m = mdir[i];
      const ci = cIn[i] * (1 - t), cd = cDrop[i] * t;
      const x = ring[i][0] - m[0] * ci, z = ring[i][1] - m[1] * ci;
      const insT = rings[k].ins + ci, dropT = rings[k].drop + cd;
      if (k === 0) ring0P.push([x, z]);
      else arc[i] += Math.hypot(lastIns[i] - insT, dropT - lastDrop[i]);
      lastIns[i] = insT; lastDrop[i] = dropT;
      const y = top(x, z) - dropT;
      // profile normal (outward, up) from the profile derivative: round part + linear flake facet
      const po = b * Math.sin(th) * 1.5708 + cDrop[i], pu = b * Math.cos(th) * 1.5708 + cIn[i];
      const pl = Math.hypot(po, pu) || 1, so = po / pl, su = pu / pl;
      let nx = tnx * su + m[0] * so, ny = tny * su, nz = tnz * su + m[1] * so;
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      const hk = (b + cIn[i]) - insT, sh = arc[i] - hk;
      const [u, w] = uvOf(x + m[0] * sh, z + m[1] * sh);
      // chipped facets are fresh, paler stone
      const fresh = chip > 0 ? 1 + 0.05 * clamp(cDrop[i] / 0.012, 0, 1) * Math.sin(t * Math.PI) : 1;
      ids.push(mb.v(x, y, z, nx, ny, nz, u, w, col[0] * shade * fresh, col[1] * shade * fresh, col[2] * shade * fresh, insT, rnd));
    }
    ringIdx.push(ids);
  }
  // interior rings (optional surface undulation, dish / dome) + centre
  const amp = o.topNoise ?? 0, kf = o.topFreq ?? 3.5, sd = rnd * 97.3;
  const amp2 = o.topNoise2 ?? 0, kf2 = o.topFreq2 ?? 11;
  const dome = o.dome ?? 0;
  const und = (x, z, taper) => {
    if (!amp && !amp2) return [0, 0, 0];
    const e = 0.01, f = (a, c) => amp * noise.noise2(a * kf + sd, c * kf - sd) + amp2 * noise.noise2(a * kf2 - sd * 0.7, c * kf2 + sd * 1.3);
    const h = f(x, z), gx = (f(x + e, z) - f(x - e, z)) / (2 * e), gz = (f(x, z + e) - f(x, z - e)) / (2 * e);
    return [h * taper, -gx * taper, -gz * taper];
  };
  let inner = ringIdx[0];
  const fracs = (amp || amp2) ? (o.topRings || [0.62, 0.28]) : [];
  for (const fr of fracs) {
    const ids = [];
    for (let i = 0; i < n; i++) {
      const x = cx + (ring0P[i][0] - cx) * fr, z = cz + (ring0P[i][1] - cz) * fr;
      const [dh, px, pz] = und(x, z, 1 - fr * 0.6);
      const y = top(x, z) + dh + dome * (1 - fr * fr);
      // dome / dish slope adds to the normal (radial derivative of dome*(1-fr^2))
      const R = Math.max(0.05, Math.hypot(ring0P[i][0] - cx, ring0P[i][1] - cz));
      const rx = x - cx, rz = z - cz, rl = Math.hypot(rx, rz) || 1;
      const dr = -2 * dome * fr / R;
      let nx = tnx + px - dr * rx / rl, ny = tny, nz = tnz + pz - dr * rz / rl; const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
      const [u, w] = uvOf(x, z);
      const ed = b + (dCentre - b) * (1 - fr);
      ids.push(mb.v(x, y, z, nx, ny, nz, u, w, col[0], col[1], col[2], ed, rnd));
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      mb.tri(inner[i], ids[i], ids[j], tnx, tny, tnz); mb.tri(inner[i], ids[j], inner[j], tnx, tny, tnz);
    }
    inner = ids;
  }
  const [dhc, pcx, pcz] = und(cx, cz, 1);
  const cy = top(cx, cz) + dome + dhc;
  const [cu, cw] = uvOf(cx, cz);
  let cnx = tnx + pcx, cny = tny, cnz = tnz + pcz; { const l = Math.hypot(cnx, cny, cnz); cnx /= l; cny /= l; cnz /= l; }
  const ci = mb.v(cx, cy, cz, cnx, cny, cnz, cu, cw, col[0], col[1], col[2], dCentre, rnd);
  const r0 = inner;
  for (let i = 0; i < n; i++) mb.tri(ci, r0[i], r0[(i + 1) % n], tnx, tny, tnz);
  for (let k = 0; k < segs; k++) {
    const A = ringIdx[k], B = ringIdx[k + 1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ex = mdir[i][0] + mdir[j][0], ez = mdir[i][1] + mdir[j][1];
      mb.tri(A[i], B[i], B[j], ex, 1, ez); mb.tri(A[i], B[j], A[j], ex, 1, ez);
    }
  }
  // sides: vertical (or, with o.sideJag, irregular natural faces in two bands). aStone.x on the sides is
  // -(fraction of the way down to the foot) so the shader can put grime / moss at the soil line.
  // Side UVs run along the perimeter (true length, never stretched) and are rotated per stone, so the tooling
  // rows of the library texture never line up as horizontal "wood grain" from stone to stone.
  if (o.noSides) return;
  const jag = o.sideJag || 0;
  const fr = jag > 0 ? (o.sideRows === 4 ? [0, 0.14 + 0.08 * hj(7, 3), 0.42 + 0.16 * hj(8, 4), 1] : [0, 0.32 + 0.22 * hj(7, 3), 1]) : [0, 1];
  const Rr = perim / (Math.PI * 2), sox = hj(13, 7) * 40, soz = hj(14, 8) * 40;
  // o.sideJoints: side vertices carry -(metres along the face to the nearest vertical arris / joint) in aStone2.x
  // (negative = joint distance; the shader puts dirt and moss in the vertical joints of coursed walls)
  let jointD = null;
  if (o.sideJoints) {
    const sharpV = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const a = poly[(i - 1 + n) % n], p = poly[i], c = poly[(i + 1) % n];
      const e1x = p[0] - a[0], e1z = p[1] - a[1], e2x = c[0] - p[0], e2z = c[1] - p[1];
      const cosT = (e1x * e2x + e1z * e2z) / ((Math.hypot(e1x, e1z) || 1) * (Math.hypot(e2x, e2z) || 1));
      sharpV[i] = cosT < 0.85 ? 1 : 0;
    }
    jointD = new Float32Array(n).fill(9);
    for (let i = 0; i < n; i++) if (sharpV[i]) jointD[i] = 0;
    for (let pass = 0; pass < 2; pass++) for (let k = 0; k < 2 * n; k++) {
      const i = pass ? (2 * n - k) % n : k % n, j = pass ? (i + 1) % n : (i - 1 + n) % n;
      const d = Math.hypot(poly[i][0] - poly[j][0], poly[i][1] - poly[j][1]);
      jointD[i] = Math.min(jointD[i], jointD[j] + d);
    }
  }
  const Nc = (u, f, o) => noise.noise2(Math.cos(u) * Rr * f + sox + o, Math.sin(u) * Rr * f + soz - o);
  const k1 = Math.max(2, Math.round(perim * 1.4)), k2 = Math.max(3, Math.round(perim * 3.7));
  const sRot = o.sideUvRot ?? (Math.PI / 2 * (hj(11, 5) < 0.6 ? 1 : 0) + (hj(12, 6) - 0.5) * 0.9);
  const scr = Math.cos(sRot), ssr = Math.sin(sRot);
  const rows = [];
  for (let ri = 0; ri < fr.length; ri++) {
    const f = fr[ri], row = [];
    let per = 0;
    const shade = ed + (fd - ed) * f;
    for (let i = 0; i <= n; i++) {
      const ii = i % n;
      if (i > 0) per += Math.hypot(poly[ii][0] - poly[i - 1][0], poly[ii][1] - poly[i - 1][1]);
      const [px, pz] = poly[ii];
      const yT = top(px, pz) - b - cDrop[ii];
      const y = yT + (bottom - yT) * f;
      const m = mdir[ii];
      // smooth bulges along the perimeter (no saw-tooth): periodic sines of the running perimeter length
      const ph = rnd * 37.1 + ri * 1.7, u = per / perim * Math.PI * 2;
      let jj = 0;
      if (ri > 0 && o.sideRows === 4) {
        // irregular split face: aperiodic bulges and hollows, the foot spreading a little (bedded stone)
        const nv = 0.7 * Nc(u, 4, ri * 13.1) + 0.3 * Nc(u, 8, ri * 7.7);
        jj = jag * (ri === 1 ? 0.05 + 0.35 * nv : ri === 2 ? 0.1 + 0.4 * nv : 0.15 + 0.35 * nv);   // near-vertical, undulating (no loaf belly)
      } else if (ri > 0) {
        const wav = 0.5 + 0.32 * Math.sin(u * k1 + ph) + 0.18 * Math.sin(u * k2 + ph * 2.3);
        jj = jag * (wav - 0.3) * (ri === fr.length - 1 ? 0.6 : 1.0);
      }
      const su = per * scr - y * ssr + uo[0], sv = per * ssr + y * scr + uo[1];
      // (r5: o.sideEffl 0..1 rides in aStone2.y on these side vertices: efflorescence / lime run-off under the joints)
      if (jointD) { mb.exFn = null; mb.ex = [-(jointD[ii] + 0.001), o.sideEffl ?? 0, 0]; }
      row.push(mb.v(px + m[0] * jj, y, pz + m[1] * jj, m[0], 0, m[1], su, sv, col[0] * shade, col[1] * shade, col[2] * shade, -f - 1e-4, rnd));
    }
    rows.push(row);
  }
  if (jag > 0) {
    const P = mb.P, Nn = mb.N, at = (ri, i) => rows[ri][((i % n) + n) % n];
    for (let ri = 0; ri < rows.length; ri++) {
      for (let i = 0; i <= n; i++) {
        const a = at(ri, i - 1), c = at(ri, i + 1), up = at(Math.max(0, ri - 1), i), dn = at(Math.min(rows.length - 1, ri + 1), i);
        const tx = P[c * 3] - P[a * 3], ty = P[c * 3 + 1] - P[a * 3 + 1], tz = P[c * 3 + 2] - P[a * 3 + 2];
        const dx = P[dn * 3] - P[up * 3], dy = P[dn * 3 + 1] - P[up * 3 + 1], dz = P[dn * 3 + 2] - P[up * 3 + 2];
        let nx = dy * tz - dz * ty, ny = dz * tx - dx * tz, nz = dx * ty - dy * tx;
        const m = mdir[i % n];
        if (nx * m[0] + nz * m[1] < 0) { nx = -nx; ny = -ny; nz = -nz; }
        const l = Math.hypot(nx, ny, nz) || 1, id = rows[ri][i];
        // keep the top row close to the arris normal (smooth shading into the fillet)
        const k = ri === 0 ? 0.5 : 1;
        Nn[id * 3] = Nn[id * 3] * (1 - k) + nx / l * k; Nn[id * 3 + 1] = Nn[id * 3 + 1] * (1 - k) + ny / l * k; Nn[id * 3 + 2] = Nn[id * 3 + 2] * (1 - k) + nz / l * k;
      }
    }
  }
  for (let ri = 0; ri < rows.length - 1; ri++) {
    const A = rows[ri], B = rows[ri + 1];
    for (let i = 0; i < n; i++) {
      const m0 = mdir[i], m1 = mdir[(i + 1) % n];
      const ex = m0[0] + m1[0], ez = m0[1] + m1[1];
      mb.tri(A[i], B[i], B[i + 1], ex, 0, ez); mb.tri(A[i], B[i + 1], A[i + 1], ex, 0, ez);
    }
  }
}

/** Irregular rounded outline (stepping stone / natural slab). */
export function blobOutline(cx, cz, rx, rz, rot, rnd, n = 14, irregular = 0.18) {
  const out = [];
  const ph1 = rnd() * 6.28, ph2 = rnd() * 6.28, ph3 = rnd() * 6.28;
  const a1 = irregular * (0.5 + rnd()), a2 = irregular * 0.6 * rnd(), a3 = irregular * 0.35 * rnd();
  const sq = 2.6 + rnd() * 1.6; // superellipse exponent: squarish natural slabs
  const c = Math.cos(rot), s = Math.sin(rot);
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const ct = Math.cos(t), st = Math.sin(t);
    const k = Math.pow(Math.pow(Math.abs(ct), sq) + Math.pow(Math.abs(st), sq), -1 / sq);
    let r = 1 + a1 * Math.sin(2 * t + ph1) * 0.5 + a2 * Math.sin(3 * t + ph2) + a3 * Math.sin(5 * t + ph3) + (rnd() - 0.5) * irregular * 0.25;
    const lx = ct * k * rx * r, lz = st * k * rz * r;
    out.push([cx + lx * c - lz * s, cz + lx * s + lz * c]);
  }
  return out;
}

/** Convex hull (monotone chain) of [x,z] points. */
export function convexHull(pts) {
  const P = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of P) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  up.pop(); lo.pop();
  return lo.concat(up);
}
