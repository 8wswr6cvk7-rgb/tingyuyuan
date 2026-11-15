// plants/lib.js — geometry builder, leaf/tube primitives, placement helpers.
import * as THREE from 'three';
import { pointInPolygon, distToPolyline, distToPolygonEdge, clamp, lerp, smoothstep, noise } from '../../core/util.js';

export { clamp, lerp, smoothstep, noise, pointInPolygon, distToPolyline, distToPolygonEdge };

const _v = new THREE.Vector3(), _q = new THREE.Quaternion();

// ============================================================================ Geo builder
/** Growable vertex soup -> BufferGeometry (position, normal, uv, color, windWeight, windPhase, plLeaf).
 *  r3b: plLeaf (vec2) = per-leaf flutter data: x = 1 + leaf phase (0..1) for true leaves, 2 + phase for riders (drops
 *  hanging on a leaf tip: flutter along world up), 0 = not a leaf; y = lever (m) from the petiole. Set `g.leaf` before
 *  emitting vertices (or pass lf0/lf1 to vert()). */
export class Geo {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.w = []; this.ph = []; this.lf = []; this.idx = []; this.phase = 0; this.leaf = null; this.pv = null; this.piv = null; this.leafN = 0; }
  /**
   * fix2 (H1 perf): per-leaf LOD pivot. `g.leaf` = [1 + phase, lever0, base, len, rank] (true leaves) or `g.piv` (same
   * layout, e.g. a water bead: centre / size) -> plPiv (Int16 x 4): offset to the pivot in 0.5 m / 32767 units, w =
   * round(len / 0.5 x 250) x 128 + rank x 128. Allocated lazily on the first such vertex (zeros before / after: never thinned).
   */
  _pv(px, py, pz) {
    const Q = this.piv || (this.leaf && this.leaf[3] ? this.leaf : null);
    if (!Q && !this.pv) return;
    if (!this.pv) this.pv = new Array((this.p.length / 3 - 1) * 4).fill(0);
    if (!Q) { this.pv.push(0, 0, 0, 0); return; }
    const k = 65534, B = Q[2], ci = (v) => Math.max(-32767, Math.min(32767, Math.round(v)));
    this.pv.push(ci((B.x - px) * k), ci((B.y - py) * k), ci((B.z - pz) * k), Math.max(1, Math.round(Math.min(0.5, Q[3]) * 500)) * 128 + Math.min(127, Math.floor((Q[4] || 0) * 128)));
  }
  /** golden-ratio rank sequence for the leaves of this Geo (well spread: any prefix is an even thinning) */
  nextRank() { const r = (this.leafN++ * 0.6180339887 + 0.137) % 1; return r; }
  get count() { return this.p.length / 3; }
  /** wind phase stamped on subsequently emitted vertices (merged plants: one phase per plant) */
  setPhase(x, z, extra = 0) { this.phase = x * 0.13 + z * 0.17 + extra; return this; }
  vert(px, py, pz, nx, ny, nz, u, v, r = 1, g = 1, b = 1, w = 0, lf0, lf1) {
    this.p.push(px, py, pz); this.n.push(nx, ny, nz); this.uv.push(u, v); this.c.push(r, g, b); this.w.push(w); this.ph.push(this.phase);
    if (lf0 !== undefined) this.lf.push(lf0, lf1 || 0);
    else if (this.leaf) { const L = this.leaf; this.lf.push(L[0], L[1] + (L[2] ? Math.hypot(px - L[2].x, py - L[2].y, pz - L[2].z) : 0)); }
    else this.lf.push(0, 0);
    this._pv(px, py, pz);
    return this.p.length / 3 - 1;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }
  /** Append another Geo transformed by a Matrix4 (normals by its normal matrix). Phase = this.phase. */
  append(o, m4 = null, tint = null, wMul = 1, wAdd = 0) {
    const base = this.count;
    const e = m4 ? m4.elements : null;
    let n00 = 1, n01 = 0, n02 = 0, n10 = 0, n11 = 1, n12 = 0, n20 = 0, n21 = 0, n22 = 1;
    if (m4) { const nm = new THREE.Matrix3().getNormalMatrix(m4).elements; n00 = nm[0]; n10 = nm[1]; n20 = nm[2]; n01 = nm[3]; n11 = nm[4]; n21 = nm[5]; n02 = nm[6]; n12 = nm[7]; n22 = nm[8]; }
    const P = this.p, N = this.n, UV = this.uv, C = this.c, W = this.w, PH = this.ph, ph = this.phase;
    const tr = tint ? tint[0] : 1, tg = tint ? tint[1] : 1, tb = tint ? tint[2] : 1;
    for (let i = 0, cnt = o.count; i < cnt; i++) {
      const x = o.p[i * 3], y = o.p[i * 3 + 1], z = o.p[i * 3 + 2];
      if (e) P.push(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
      else P.push(x, y, z);
      const nx = o.n[i * 3], ny = o.n[i * 3 + 1], nz = o.n[i * 3 + 2];
      if (e) {
        const ax = n00 * nx + n01 * ny + n02 * nz, ay = n10 * nx + n11 * ny + n12 * nz, az = n20 * nx + n21 * ny + n22 * nz;
        const il = 1 / (Math.hypot(ax, ay, az) || 1); N.push(ax * il, ay * il, az * il);
      } else N.push(nx, ny, nz);
      UV.push(o.uv[i * 2], o.uv[i * 2 + 1]);
      C.push(o.c[i * 3] * tr, o.c[i * 3 + 1] * tg, o.c[i * 3 + 2] * tb);
      W.push(o.w[i] * wMul + wAdd); PH.push(ph);
    }
    // per-leaf flutter data: the lever is a length -> scales with the placement matrix (uniform part)
    if (o.lf && o.lf.length === o.count * 2) {
      const sc = e ? Math.cbrt(Math.abs(new THREE.Matrix4().fromArray(e).determinant())) || 1 : 1;
      for (let i = 0, cnt = o.count; i < cnt; i++) this.lf.push(o.lf[i * 2], o.lf[i * 2 + 1] * sc);
    } else for (let i = 0, cnt = o.count; i < cnt; i++) this.lf.push(0, 0);
    // fix2: LOD pivots (offset vectors by the linear part, length by the uniform scale)
    if (o.pv || this.pv) {
      if (!this.pv) this.pv = new Array(base * 4).fill(0);
      if (o.pv) {
        const sc = e ? Math.cbrt(Math.abs(new THREE.Matrix4().fromArray(e).determinant())) || 1 : 1;
        appendPv(this.pv, this.pv.length, o.pv, o.count, e, sc);
      } else for (let i = 0, cnt = o.count; i < cnt; i++) this.pv.push(0, 0, 0, 0);
    }
    const I = this.idx; for (const k of o.idx) I.push(k + base);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('windWeight', new THREE.Float32BufferAttribute(this.w, 1));
    g.setAttribute('windPhase', new THREE.Float32BufferAttribute(this.ph, 1));
    if (this.lf.length === this.count * 2) g.setAttribute('plLeaf', new THREE.Float32BufferAttribute(this.lf, 2));
    if (this.pv && this.pv.length === this.count * 4) g.setAttribute('plPiv', new THREE.Int16BufferAttribute(this.pv, 4));
    const n = this.count;
    g.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

/**
 * r6: Geo for the BIG merged bakes (true-leaf bamboo / shrub crowns: millions of vertices). Same attributes as Geo,
 * but stored in growable typed arrays (a JS number array costs 8 bytes per float and doubles on growth); only
 * append() (from a template Geo), setPhase() and build() are needed. build() hands exact-size arrays to three.
 */
export class GeoBig {
  constructor(cap = 65536) { this.n = 0; this.ni = 0; this.phase = 0; this._alloc(cap, cap * 2); }
  _alloc(cv, ci) {
    const grow = (old, len, T) => { const a = new T(len); if (old) a.set(old.subarray(0, Math.min(old.length, len))); return a; };
    this.cap = cv; this.P = grow(this.P, cv * 3, Float32Array); this.N = grow(this.N, cv * 3, Float32Array); this.UV = grow(this.UV, cv * 2, Float32Array);
    this.C = grow(this.C, cv * 3, Float32Array); this.W = grow(this.W, cv, Float32Array); this.PH = grow(this.PH, cv, Float32Array); this.LF = grow(this.LF, cv * 2, Float32Array);
    if (this.PV) this.PV = grow(this.PV, cv * 4, Int16Array);
    this.capI = ci; this.I = grow(this.I, ci, Uint32Array);
  }
  get count() { return this.n; }
  setPhase(x, z, extra = 0) { this.phase = x * 0.13 + z * 0.17 + extra; return this; }
  /** append a template Geo transformed by m4 (normals by its normal matrix), vertex colours x tint */
  append(o, m4 = null, tint = null, wMul = 1, wAdd = 0) {
    const cnt = o.count, ic = o.idx.length;
    if (this.n + cnt > this.cap || this.ni + ic > this.capI) this._alloc(Math.max(this.cap * 2, this.n + cnt + 1024), Math.max(this.capI * 2, this.ni + ic + 4096));
    const base = this.n, e = m4 ? m4.elements : null;
    let n00 = 1, n01 = 0, n02 = 0, n10 = 0, n11 = 1, n12 = 0, n20 = 0, n21 = 0, n22 = 1, sc = 1;
    if (m4) {
      const nm = new THREE.Matrix3().getNormalMatrix(m4).elements; n00 = nm[0]; n10 = nm[1]; n20 = nm[2]; n01 = nm[3]; n11 = nm[4]; n21 = nm[5]; n02 = nm[6]; n12 = nm[7]; n22 = nm[8];
      sc = Math.cbrt(Math.abs(m4.determinant())) || 1;
    }
    const tr = tint ? tint[0] : 1, tg = tint ? tint[1] : 1, tb = tint ? tint[2] : 1, ph = this.phase;
    const P = this.P, N = this.N, UV = this.UV, C = this.C, W = this.W, PH = this.PH, LF = this.LF;
    const hasLf = o.lf && o.lf.length === cnt * 2;
    for (let i = 0; i < cnt; i++) {
      const j = base + i, x = o.p[i * 3], y = o.p[i * 3 + 1], z = o.p[i * 3 + 2];
      if (e) { P[j * 3] = e[0] * x + e[4] * y + e[8] * z + e[12]; P[j * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; P[j * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]; }
      else { P[j * 3] = x; P[j * 3 + 1] = y; P[j * 3 + 2] = z; }
      const nx = o.n[i * 3], ny = o.n[i * 3 + 1], nz = o.n[i * 3 + 2];
      if (e) {
        const ax = n00 * nx + n01 * ny + n02 * nz, ay = n10 * nx + n11 * ny + n12 * nz, az = n20 * nx + n21 * ny + n22 * nz;
        const il = 1 / (Math.hypot(ax, ay, az) || 1); N[j * 3] = ax * il; N[j * 3 + 1] = ay * il; N[j * 3 + 2] = az * il;
      } else { N[j * 3] = nx; N[j * 3 + 1] = ny; N[j * 3 + 2] = nz; }
      UV[j * 2] = o.uv[i * 2]; UV[j * 2 + 1] = o.uv[i * 2 + 1];
      C[j * 3] = o.c[i * 3] * tr; C[j * 3 + 1] = o.c[i * 3 + 1] * tg; C[j * 3 + 2] = o.c[i * 3 + 2] * tb;
      W[j] = o.w[i] * wMul + wAdd; PH[j] = ph;
      if (hasLf) { LF[j * 2] = o.lf[i * 2]; LF[j * 2 + 1] = o.lf[i * 2 + 1] * sc; } else { LF[j * 2] = 0; LF[j * 2 + 1] = 0; }
    }
    // fix2: LOD pivots (lazily allocated: zeros = never thinned)
    if (o.pv && !this.PV) this.PV = new Int16Array(this.cap * 4);
    if (this.PV) { if (o.pv) appendPv(this.PV, base * 4, o.pv, cnt, e, sc); else this.PV.fill(0, base * 4, (base + cnt) * 4); }
    const I = this.I, oi = o.idx; for (let k = 0; k < ic; k++) I[this.ni + k] = oi[k] + base;
    this.n += cnt; this.ni += ic;
  }
  build() {
    const g = new THREE.BufferGeometry(), n = this.n;
    const A = (arr, k) => new THREE.BufferAttribute(arr.slice(0, n * k), k);
    g.setAttribute('position', A(this.P, 3)); g.setAttribute('normal', A(this.N, 3)); g.setAttribute('uv', A(this.UV, 2));
    g.setAttribute('color', A(this.C, 3)); g.setAttribute('windWeight', A(this.W, 1)); g.setAttribute('windPhase', A(this.PH, 1));
    g.setAttribute('plLeaf', A(this.LF, 2));
    if (this.PV) g.setAttribute('plPiv', new THREE.BufferAttribute(this.PV.slice(0, n * 4), 4));
    g.setIndex(new THREE.BufferAttribute(n > 65535 ? this.I.slice(0, this.ni) : Uint16Array.from(this.I.subarray(0, this.ni)), 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    this.P = this.N = this.UV = this.C = this.W = this.PH = this.LF = this.I = this.PV = null;   // release the growth buffers
    return g;
  }
}

/** fix2: append Int16 x 4 LOD pivots (dst may be a JS array or an Int16Array) transformed by the linear part of e */
function appendPv(dst, at, src, cnt, e, sc) {
  const ci = (v) => Math.max(-32767, Math.min(32767, Math.round(v)));
  for (let i = 0; i < cnt; i++) {
    const x = src[i * 4], y = src[i * 4 + 1], z = src[i * 4 + 2], w = src[i * 4 + 3], j = at + i * 4;
    if (e) { dst[j] = ci(e[0] * x + e[4] * y + e[8] * z); dst[j + 1] = ci(e[1] * x + e[5] * y + e[9] * z); dst[j + 2] = ci(e[2] * x + e[6] * y + e[10] * z); }
    else { dst[j] = x; dst[j + 1] = y; dst[j + 2] = z; }
    if (w > 0 && sc !== 1) { const lu = Math.floor(w / 128); dst[j + 3] = Math.min(250, Math.max(1, Math.round(lu * sc))) * 128 + (w - lu * 128); } else dst[j + 3] = w;
  }
}

const _M = new THREE.Matrix4(), _Q = new THREE.Quaternion(), _E = new THREE.Euler(), _S = new THREE.Vector3(), _P = new THREE.Vector3();
/** Matrix for a placed plant: yaw first, then tilt (ax about X, az about Z), non-uniform scale. */
export function placeMatrix(x, y, z, rotY = 0, scale = 1, tilt = null) {
  _P.set(x, y, z);
  _E.set(tilt ? tilt[0] : 0, rotY, tilt ? tilt[1] : 0, 'XZY'); _Q.setFromEuler(_E);
  if (Array.isArray(scale)) _S.set(scale[0], scale[1], scale[2]); else _S.setScalar(scale);
  return _M.compose(_P, _Q, _S);
}

// ============================================================================ vectors
export const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
/** Any vector perpendicular to d. */
export function perp(d) {
  const a = Math.abs(d.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0);
  return a.clone().cross(d).normalize();
}
/** Rotate vector v about unit axis by angle (in place). */
export function rotAxis(v, axis, ang) { _q.setFromAxisAngle(axis, ang); return v.applyQuaternion(_q); }
/** Direction from yaw (around Y, 0 = +X) and elevation (radians above horizontal). */
export function dirYawElev(yaw, elev) { return V(Math.cos(yaw) * Math.cos(elev), Math.sin(elev), Math.sin(yaw) * Math.cos(elev)); }

// ============================================================================ leaf strip
/**
 * A bent, optionally V-folded leaf/card strip.
 * o: base(V3), dir(V3 along midrib), up(V3 ~ blade normal), len, wid, segs=3,
 *    bend (rad total, +ve curls tip toward -up = droop), twist (rad total about midrib),
 *    fold (rad, halves raised toward +up), rect [u0,v0,u1,v1] (v0 at base), cols (3 or 2),
 *    tint [r,g,b] or fn(t, side)->[r,g,b], wfn(pos)->wind weight, bentDir V3|null, bent 0..1,
 *    taper fn(t)->width factor (default 1), bendPow (bend distribution), lift (rad, initial)
 */
export function leafStrip(g, o) {
  const segs = o.segs ?? 3, cols = o.cols ?? 3;
  const P = o.base.clone();
  const T = o.dir.clone().normalize();
  let N = o.up.clone(); N.addScaledVector(T, -N.dot(T)); if (N.lengthSq() < 1e-6) N = perp(T); N.normalize();
  const r = o.rect || [0, 0, 1, 1];
  const fold = o.fold || 0, bend = o.bend || 0, twist = o.twist || 0, bp = o.bendPow ?? 1.0;
  const step = o.len / segs;
  const rows = [];
  const cf = Math.cos(fold), sf = Math.sin(fold);
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const S = T.clone().cross(N).normalize();       // side (right)
    const hw = 0.5 * o.wid * (o.taper ? o.taper(t) : 1);
    const ptsRow = [];
    const vv = r[1] + (r[3] - r[1]) * t;
    if (cols === 3) {
      const L = P.clone().addScaledVector(S, -hw * cf).addScaledVector(N, hw * sf);
      const R = P.clone().addScaledVector(S, hw * cf).addScaledVector(N, hw * sf);
      // panel normals: left half raised -> normal tilts toward +S, right half toward -S
      ptsRow.push([L, S.clone().multiplyScalar(sf).addScaledVector(N, cf).normalize(), r[0], vv, -1]);
      ptsRow.push([P.clone(), N.clone(), (r[0] + r[2]) / 2, vv, 0]);
      ptsRow.push([R, S.clone().multiplyScalar(-sf).addScaledVector(N, cf).normalize(), r[2], vv, 1]);
    } else {
      ptsRow.push([P.clone().addScaledVector(S, -hw), N.clone(), r[0], vv, -1]);
      ptsRow.push([P.clone().addScaledVector(S, hw), N.clone(), r[2], vv, 1]);
    }
    rows.push(ptsRow);
    if (i < segs) {
      P.addScaledVector(T, step);
      const tb = (i + 1) / segs;
      const db = bend * (Math.pow(tb, bp) - Math.pow(t, bp));
      rotAxis(T, S, -db); rotAxis(N, S, -db);
      if (twist) { rotAxis(N, T, twist / segs); }
      N.addScaledVector(T, -N.dot(T)).normalize();
    }
  }
  const base = g.count;
  const tintFn = typeof o.tint === 'function' ? o.tint : null;
  const tint = tintFn ? null : (o.tint || [1, 1, 1]);
  // r3b: o.leaf = phase (0..1) -> this strip is ONE leaf: per-leaf flutter about its base (plLeaf attribute)
  const prevLeaf = g.leaf;
  if (o.leaf !== undefined && o.leaf !== null) g.leaf = [1 + Math.min(0.999, Math.max(0, o.leaf)), 0, o.base.clone(), o.len, g.nextRank()];
  for (let i = 0; i <= segs; i++) {
    for (const [p, n, u, v, side] of rows[i]) {
      let nn = n;
      if (o.bentDir && o.bent) nn = n.clone().lerp(o.bentDir, o.bent).normalize();
      const c = tintFn ? tintFn(i / segs, side) : tint;
      const w = o.wfn ? o.wfn(p, i / segs) : 0;
      g.vert(p.x, p.y, p.z, nn.x, nn.y, nn.z, u, v, c[0], c[1], c[2], w);
    }
  }
  g.leaf = prevLeaf;
  for (let i = 0; i < segs; i++) {
    for (let k = 0; k < cols - 1; k++) {
      const a = base + i * cols + k, b = a + 1, c = a + cols + 1, d = a + cols;
      g.quad(a, b, c, d);
    }
  }
  return P; // tip position
}

// ============================================================================ true leaf (r3b)
const _tl = { P: [], N: [] };
/**
 * TRUE LEAF geometry (r3b): a short petiole + a curved blade grid mapped onto a SINGLE-leaf atlas tile (base at v0,
 * tip at v1). The grid follows the leaf outline (o.shape), so the alpha cutout only trims the margin detail.
 * Cross-section: both halves raised by `fold` about the midrib, margins rolled by `curl` (cols 5), lengthwise droop
 * `bend` (distributed by bendPow), `twist` about the midrib, small margin `wave`. Normals from the actual surface,
 * optionally blended toward a crown normal (`bentDir`, `bent` <= 0.35 keeps the leaf readable as a sheet).
 * Every vertex carries plLeaf = (1 + phase, distance from the petiole base) -> per-leaf flutter about the petiole.
 * o: base, dir, up (V3), len, wid (m), rect [u0,v0,u1,v1], shape fn(t)->0..1 (relative half width; default elliptic),
 *    petLen, petW (m), petRect, segs (4), cols (3|5), fold, curl, bend, bendPow, twist, wave, tint [r,g,b] | fn(t,s),
 *    wfn(p) -> wind weight, phase 0..1, bentDir, bent
 * returns { tip, tipN, low } (tip position, blade normal at the tip, lowest blade point)
 */
export function trueLeaf(g, o) {
  const segs = o.segs ?? 4, cols = o.cols ?? 5;
  const T = o.dir.clone().normalize();
  let N = o.up.clone(); N.addScaledVector(T, -N.dot(T)); if (N.lengthSq() < 1e-6) N = perp(T); N.normalize();
  const rect = o.rect, shape = o.shape || ((t) => Math.max(0.16, Math.pow(Math.sin(Math.PI * clamp(t, 0.02, 0.98)), 0.7)));
  const uMid = (rect[0] + rect[2]) / 2, uHalf = (rect[2] - rect[0]) / 2;
  const wfn = o.wfn || (() => 0);
  const phase = o.phase ?? 0;
  const base = o.base.clone();
  const prevLeaf = g.leaf;
  g.leaf = [1 + Math.min(0.999, Math.max(0, phase)), 0, base, o.len + (o.petLen ?? 0), g.nextRank()];
  const tintFn = typeof o.tint === 'function' ? o.tint : null, tint = tintFn ? null : (o.tint || [1, 1, 1]);
  // ---- petiole: a thin 2-sided ribbon lying in the leaf plane, arching slightly up
  let P0 = base.clone();
  if ((o.petLen ?? 0) > 0.001) {
    const pl = o.petLen, pw = (o.petW ?? 0.002) / 2, ns = o.petSegs ?? 2;
    const S = T.clone().cross(N).normalize();
    const pr = o.petRect || [uMid - uHalf * 0.04, rect[1], uMid + uHalf * 0.04, rect[1] + (rect[3] - rect[1]) * 0.02];
    const pc = tint || tintFn(0, 0);
    const b0 = g.count;
    for (let i = 0; i <= ns; i++) {
      const f = i / ns, q = base.clone().addScaledVector(T, pl * f).addScaledVector(N, pl * 0.18 * Math.sin(f * Math.PI));
      const w = wfn(q);
      g.vert(q.x - S.x * pw, q.y - S.y * pw, q.z - S.z * pw, N.x, N.y, N.z, pr[0], pr[1] + (pr[3] - pr[1]) * f, pc[0] * 0.8, pc[1] * 0.8, pc[2] * 0.7, w);
      g.vert(q.x + S.x * pw, q.y + S.y * pw, q.z + S.z * pw, N.x, N.y, N.z, pr[2], pr[1] + (pr[3] - pr[1]) * f, pc[0] * 0.8, pc[1] * 0.8, pc[2] * 0.7, w);
    }
    for (let i = 0; i < ns; i++) g.quad(b0 + i * 2, b0 + i * 2 + 1, b0 + i * 2 + 3, b0 + i * 2 + 2);
    P0 = base.clone().addScaledVector(T, pl);
  }
  // ---- blade frames along the (drooping, twisting) midrib
  const fold = o.fold ?? 0.25, curl = o.curl ?? 0, bend = o.bend ?? 0.3, bp = o.bendPow ?? 1.5, twist = o.twist ?? 0;
  const wave = o.wave ?? 0, wph = phase * 40;
  const step = o.len / segs, hwMax = o.wid / 2;
  const P = _tl.P; P.length = 0; const NN = _tl.N; NN.length = 0;
  const p = P0.clone(), t3 = T.clone(), n3 = N.clone();
  const sv = [];
  for (let j = 0; j < cols; j++) sv.push(-1 + (2 * j) / (cols - 1));
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const S = t3.clone().cross(n3).normalize();
    const hw = hwMax * shape(t);
    for (let j = 0; j < cols; j++) {
      const s = sv[j], a = Math.abs(s);
      // cross-section: halves raised by fold (rigid about the midrib), margins rolled by curl (quadratic)
      const x = s * hw * Math.cos(fold * a);
      const z = hw * (Math.sin(fold) * a + curl * a * a * 0.5) + wave * a * a * Math.sin(t * 9.0 + wph + s * 1.3);
      P.push(p.clone().addScaledVector(S, x).addScaledVector(n3, z));
    }
    NN.push(n3.clone());
    if (i < segs) {
      p.addScaledVector(t3, step);
      const db = bend * (Math.pow((i + 1) / segs, bp) - Math.pow(t, bp));
      rotAxis(t3, S, -db); rotAxis(n3, S, -db);
      if (twist) rotAxis(n3, t3, twist / segs);
      n3.addScaledVector(t3, -n3.dot(t3)).normalize();
    }
  }
  // ---- vertices with surface normals (central differences)
  const b0 = g.count, at = (i, j) => P[clamp(i, 0, segs) * cols + clamp(j, 0, cols - 1)];
  const dT = new THREE.Vector3(), dS = new THREE.Vector3(), nrm = new THREE.Vector3();
  let low = null;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    for (let j = 0; j < cols; j++) {
      const q = at(i, j);
      dT.subVectors(at(i + 1, j), at(i - 1, j)); dS.subVectors(at(i, j + 1), at(i, j - 1));
      nrm.crossVectors(dS, dT); if (nrm.lengthSq() < 1e-14) nrm.copy(NN[i]);
      nrm.normalize(); if (nrm.dot(NN[i]) < 0) nrm.negate();
      if (o.bentDir && o.bent) nrm.lerp(o.bentDir, o.bent).normalize();
      const s = sv[j];
      const c = tintFn ? tintFn(t, s) : tint;
      const u = uMid + s * uHalf * shape(t), v = rect[1] + (rect[3] - rect[1]) * t;
      g.vert(q.x, q.y, q.z, nrm.x, nrm.y, nrm.z, u, v, c[0], c[1], c[2], wfn(q));
      if (!low || q.y < low.y) low = q;
    }
  }
  // winding: CCW seen from the adaxial side (front face = upper surface; back faces get the under tint)
  const e1 = at(1, 1).clone().sub(at(0, 0)), e2 = at(0, 1).clone().sub(at(0, 0));
  const flip = e2.clone().cross(e1).dot(NN[0]) < 0;
  for (let i = 0; i < segs; i++) for (let j = 0; j < cols - 1; j++) {
    const a = b0 + i * cols + j, b = a + 1, c = a + cols + 1, d = a + cols;
    if (flip) g.quad(a, d, c, b); else g.quad(a, b, c, d);
  }
  g.leaf = prevLeaf;
  const tipN = NN[segs].clone();
  return { tip: P[segs * cols + (cols >> 1)].clone(), tipN, low: low.clone() };
}

// ============================================================================ low-LOD true leaf (r6)
/**
 * r6 FAR LEAF: the cheapest still-modelled leaf — 5 vertices / 4 triangles. Base, a shoulder row (left margin,
 * midrib, right margin) at `sh` (0.3 of the length) and the tip; both halves raised by `fold` about the midrib
 * (V cross-section) and the outer part bent down by `bend` at the shoulder (droop). Maps onto the same single-leaf
 * atlas tile as trueLeaf (base v0 -> tip v1; the shoulder row is a little wider than the painted blade so the alpha
 * cutout keeps the rounded shoulders, the base / tip wedges trim to a cuneate base and acuminate tip).
 * Same per-leaf flutter data (plLeaf) as trueLeaf. o: base, dir, up, len, wid, rect, fold, bend, twist (rad, applied
 * as a roll of the outer half), tint, wfn, phase, sh, wk (shoulder width factor), uw (u half-width of the painted
 * blade at the shoulder, relative to the tile half-width). returns { tip }
 */
export function leafLow(g, o) {
  const T = o.dir.clone().normalize();
  let N = o.up.clone(); N.addScaledVector(T, -N.dot(T)); if (N.lengthSq() < 1e-6) N = perp(T); N.normalize();
  const S = T.clone().cross(N).normalize();
  const rect = o.rect, uMid = (rect[0] + rect[2]) / 2, uHalf = (rect[2] - rect[0]) / 2;
  const sh = o.sh ?? 0.3, wk = o.wk ?? 1.12, fold = o.fold ?? 0.2, bend = o.bend ?? 0.4, uw = (o.uw ?? 1) * wk;
  const hw = o.wid / 2 * wk;
  const wfn = o.wfn || (() => 0), tint = o.tint || [1, 1, 1];
  const B = o.base;
  const M = B.clone().addScaledVector(T, o.len * sh);
  // outer part droops by `bend` (rotation about the side axis at the shoulder), rolled by `twist`
  const T2 = T.clone(); rotAxis(T2, S, -bend);
  const N2 = N.clone(); rotAxis(N2, S, -bend); if (o.twist) rotAxis(N2, T2, o.twist * 0.5);
  const S2 = T2.clone().cross(N2).normalize();
  const Sm = S.clone().add(S2).normalize(), Nm = N.clone().add(N2).normalize();
  const cf = Math.cos(fold), sf = Math.sin(fold);
  const L = M.clone().addScaledVector(Sm, -hw * cf).addScaledVector(Nm, hw * sf);
  const R = M.clone().addScaledVector(Sm, hw * cf).addScaledVector(Nm, hw * sf);
  const Tp = M.clone().addScaledVector(T2, o.len * (1 - sh));
  // normals: halves tilt outward by the fold
  const nL = Sm.clone().multiplyScalar(sf).addScaledVector(Nm, cf).normalize();
  const nR = Sm.clone().multiplyScalar(-sf).addScaledVector(Nm, cf).normalize();
  const prevLeaf = g.leaf;
  g.leaf = [1 + Math.min(0.999, Math.max(0, o.phase ?? 0)), 0, B, o.len, g.nextRank()];
  const v0 = rect[1], v1 = rect[3], vs = v0 + (v1 - v0) * sh;
  const b0 = g.count;
  g.vert(B.x, B.y, B.z, N.x, N.y, N.z, uMid, v0, tint[0], tint[1], tint[2], wfn(B));
  g.vert(L.x, L.y, L.z, nL.x, nL.y, nL.z, uMid - uHalf * uw, vs, tint[0], tint[1], tint[2], wfn(L));
  g.vert(M.x, M.y, M.z, Nm.x, Nm.y, Nm.z, uMid, vs, tint[0], tint[1], tint[2], wfn(M));
  g.vert(R.x, R.y, R.z, nR.x, nR.y, nR.z, uMid + uHalf * uw, vs, tint[0], tint[1], tint[2], wfn(R));
  g.vert(Tp.x, Tp.y, Tp.z, N2.x, N2.y, N2.z, uMid, v1, tint[0], tint[1], tint[2], wfn(Tp));
  g.leaf = prevLeaf;
  // winding: CCW seen from the adaxial side (+N)
  const flip = R.clone().sub(B).cross(L.clone().sub(B)).dot(N) < 0;   // (R-B) x (L-B) . N > 0 for S = T x N
  if (!flip) { g.tri(b0, b0 + 2, b0 + 1); g.tri(b0, b0 + 3, b0 + 2); g.tri(b0 + 1, b0 + 2, b0 + 4); g.tri(b0 + 2, b0 + 3, b0 + 4); }
  else { g.tri(b0, b0 + 1, b0 + 2); g.tri(b0, b0 + 2, b0 + 3); g.tri(b0 + 1, b0 + 4, b0 + 2); g.tri(b0 + 2, b0 + 4, b0 + 3); }
  return { tip: Tp };
}

// ============================================================================ tube
/**
 * Generalised tube along a polyline of points with per-point radius.
 * o: pts [V3], radii [r], sides, uvU (metres around -> u scale; default circumference),
 *    vScale (u along length per metre), tint, wfn(pos, t)->w, cap (bool), flatten [x scale] (ivy stems on walls)
 *    rect: [u0,v0,u1,v1] atlas sub-rect (u wraps within, v uses length fraction) instead of world-scale UVs
 */
export function tube(g, o) {
  const pts = o.pts, n = pts.length, sides = o.sides || 6;
  if (n < 2) return;
  // tangents
  const Ts = pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    return b.clone().sub(a).normalize();
  });
  // parallel transport frames
  let Nf = o.normal0 ? o.normal0.clone() : perp(Ts[0]);
  const frames = [];
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const axis = Ts[i - 1].clone().cross(Ts[i]);
      const l = axis.length();
      if (l > 1e-6) rotAxis(Nf, axis.multiplyScalar(1 / l), Math.asin(Math.min(1, l)));
    }
    Nf.addScaledVector(Ts[i], -Nf.dot(Ts[i])).normalize();
    frames.push([Nf.clone(), Ts[i].clone().cross(Nf).normalize()]);
  }
  let len = 0; const lens = [0];
  for (let i = 1; i < n; i++) { len += pts[i].distanceTo(pts[i - 1]); lens.push(len); }
  const base = g.count;
  const tintFn = typeof o.tint === 'function' ? o.tint : null;
  const tint = tintFn ? null : (o.tint || [1, 1, 1]);
  const rect = o.rect;
  for (let i = 0; i < n; i++) {
    const [Nn, Bn] = frames[i]; const r = o.radii[i] ?? o.radii[o.radii.length - 1];
    const t = lens[i] / Math.max(len, 1e-6);
    const c = tintFn ? tintFn(t, i) : tint;
    const w = o.wfn ? o.wfn(pts[i], t) : 0;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const fx = o.flatten ?? 1;
      const nx = Nn.x * ca + Bn.x * sa, ny = Nn.y * ca + Bn.y * sa, nz = Nn.z * ca + Bn.z * sa;
      const px = pts[i].x + (Nn.x * ca * fx + Bn.x * sa) * r, py = pts[i].y + (Nn.y * ca * fx + Bn.y * sa) * r, pz = pts[i].z + (Nn.z * ca * fx + Bn.z * sa) * r;
      let u, v;
      if (rect) { u = rect[0] + (rect[2] - rect[0]) * (k / sides); v = rect[1] + (rect[3] - rect[1]) * ((o.vRepeat ?? 1) * t % 1.00001); }
      else { u = (k / sides) * (o.uScale ?? 1); v = lens[i] * (o.vScale ?? 1); }
      g.vert(px, py, pz, nx, ny, nz, u, v, c[0], c[1], c[2], w);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < sides; k++) {
    const a = base + i * (sides + 1) + k, b = a + 1, c = a + sides + 2, d = a + sides + 1;
    g.quad(a, b, c, d);   // CCW seen from outside
  }
}

/** Catmull-Rom resample of 3D control points (n subdivisions per span). */
export function spline3(ctrl, sub = 4) {
  const out = [], n = ctrl.length;
  const get = (i) => ctrl[clamp(i, 0, n - 1)];
  for (let i = 0; i < n - 1; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    for (let s = 0; s < sub; s++) {
      const t = s / sub, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push(V(f(p0.x, p1.x, p2.x, p3.x), f(p0.y, p1.y, p2.y, p3.y), f(p0.z, p1.z, p2.z, p3.z)));
    }
  }
  out.push(ctrl[n - 1].clone());
  return out;
}

// ============================================================================ instancing
/** Build an InstancedMesh from a geometry and an array of {pos:[x,y,z], rotY, scale:[sx,sy,sz]|s, tilt:[ax,az], color:[r,g,b]}. */
export function instanced(geo, mat, list, name) {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  m.name = name || 'inst';
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), S = new THREE.Vector3(), P = new THREE.Vector3();
  const C = new THREE.Color();
  let hasColor = false;
  list.forEach((it, i) => {
    P.set(...it.pos);
    E.set(it.tilt ? it.tilt[0] : 0, it.rotY || 0, it.tilt ? it.tilt[1] : 0, 'XZY');   // yaw first, then world-ish tilt
    Q.setFromEuler(E);
    if (Array.isArray(it.scale)) S.set(...it.scale); else S.setScalar(it.scale ?? 1);
    M.compose(P, Q, S); m.setMatrixAt(i, M);
    if (it.color) { hasColor = true; C.setRGB(it.color[0], it.color[1], it.color[2]); m.setColorAt(i, C); }
  });
  if (!list.length) m.count = 0;
  if (hasColor && m.instanceColor) m.instanceColor.needsUpdate = true;
  m.instanceMatrix.needsUpdate = true;
  m.computeBoundingSphere(); m.computeBoundingBox?.();
  return m;
}

// ============================================================================ placement
/** Spatial hash of discs to keep plants from piling into each other. */
export class Occ {
  constructor(cell = 1.0) { this.cell = cell; this.map = new Map(); }
  _k(ix, iz) { return ix * 73856093 ^ iz * 19349663; }
  add(x, z, r, kind = 0) {
    const c = this.cell, i0 = Math.floor((x - r) / c), i1 = Math.floor((x + r) / c), j0 = Math.floor((z - r) / c), j1 = Math.floor((z + r) / c);
    const rec = { x, z, r, kind };
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = this._k(i, j); let a = this.map.get(k); if (!a) { a = []; this.map.set(k, a); } a.push(rec);
    }
  }
  /** min clearance: returns true if disc (x,z,r) overlaps nothing by more than (1-allow) of the radii. */
  free(x, z, r, allow = 0, filter = null) {
    const c = this.cell, i0 = Math.floor((x - r) / c), i1 = Math.floor((x + r) / c), j0 = Math.floor((z - r) / c), j1 = Math.floor((z + r) / c);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const a = this.map.get(this._k(i, j)); if (!a) continue;
      for (const q of a) {
        if (filter && !filter(q)) continue;
        const d = Math.hypot(q.x - x, q.z - z);
        if (d < (q.r + r) * (1 - allow)) return false;
      }
    }
    return true;
  }
  /** Nearest distance to any disc edge (negative if inside). */
  near(x, z, maxR = 3, filter = null) {
    const c = this.cell, i0 = Math.floor((x - maxR) / c), i1 = Math.floor((x + maxR) / c), j0 = Math.floor((z - maxR) / c), j1 = Math.floor((z + maxR) / c);
    let best = maxR; const seen = new Set();
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const a = this.map.get(this._k(i, j)); if (!a) continue;
      for (const q of a) { if (seen.has(q)) continue; seen.add(q); if (filter && !filter(q)) continue; best = Math.min(best, Math.hypot(q.x - x, q.z - z) - q.r); }
    }
    return best;
  }
}

export function polyBounds(poly) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return [x0, x1, z0, z1];
}
export function polyArea(poly) {
  let a = 0; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  return Math.abs(a / 2);
}
/**
 * Dart-throwing Poisson-ish sampling inside bounds [x0,x1,z0,z1] with variable spacing.
 * accept(x,z) -> spacing (metres) or 0/false to reject.
 */
export function scatter(rnd, bounds, n, accept, minSpacing = 0.2) {
  const [x0, x1, z0, z1] = bounds;
  const out = []; const cell = Math.max(minSpacing, 0.05);
  const grid = new Map(); const key = (i, j) => i * 92821 + j;
  const tries = n * 6;
  for (let t = 0; t < tries && out.length < n; t++) {
    const x = x0 + (x1 - x0) * rnd(), z = z0 + (z1 - z0) * rnd();
    const s = accept(x, z); if (!s) continue;
    const ci = Math.floor(x / cell), cj = Math.floor(z / cell), rr = Math.ceil(s / cell);
    let ok = true;
    for (let i = ci - rr; i <= ci + rr && ok; i++) for (let j = cj - rr; j <= cj + rr && ok; j++) {
      const a = grid.get(key(i, j)); if (!a) continue;
      for (const q of a) if (Math.hypot(q[0] - x, q[1] - z) < Math.min(s, q[2])) { ok = false; break; }
    }
    if (!ok) continue;
    const p = [x, z, s]; out.push(p);
    const k = key(ci, cj); let a = grid.get(k); if (!a) { a = []; grid.set(k, a); } a.push(p);
  }
  return out;
}

/** Points along a polyline every ~step (with jitter), returning [x,z,tangentAngle]. */
export function alongPolyline(pts, step, rnd, jitter = 0.3) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const L = Math.hypot(bx - ax, bz - az); const ang = Math.atan2(bz - az, bx - ax);
    let t = rnd() * step;
    while (t < L) { const u = t / L; out.push([ax + (bx - ax) * u, az + (bz - az) * u, ang]); t += step * (1 - jitter + 2 * jitter * rnd()); }
  }
  return out;
}

/** Fractional-Brownian density field helper in [0,1]. */
export function field(x, z, f = 0.25, seed = 0) { return 0.5 + 0.5 * noise.fbm2(x * f + seed * 17.3, z * f - seed * 9.1, 3); }

/** HSV-ish tint helper: jitter an rgb triple multiplicatively. */
export function jitterColor(rnd, base, amt = 0.08, hue = 0.04) {
  const k = 1 + (rnd() * 2 - 1) * amt;
  const h = (rnd() * 2 - 1) * hue;
  return [clamp(base[0] * k * (1 + h), 0, 2), clamp(base[1] * k, 0, 2), clamp(base[2] * k * (1 - h), 0, 2)];
}
