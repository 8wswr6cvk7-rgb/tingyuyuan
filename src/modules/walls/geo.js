// Geometry helpers for the walls module: triangle-soup builder, profile sweeps,
// chamfered boxes, polygon faces, material buckets (merge by material).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _n = new THREE.Vector3();

/** Non-indexed triangle soup with position / normal / uv (+ optional color). */
export class Soup {
  constructor(withColor = false) { this.p = []; this.n = []; this.uv = []; this.c = withColor ? [] : null; this.col = [1, 1, 1]; }
  get count() { return this.p.length / 3; }
  v(p, n, uv) {
    this.p.push(p[0], p[1], p[2]); this.n.push(n[0], n[1], n[2]); this.uv.push(uv[0], uv[1]);
    if (this.c) this.c.push(this.col[0], this.col[1], this.col[2]);
  }
  /** triangle with explicit per-vertex normals; vertices: {p,n,uv} or arrays; winding CCW from front */
  tri(a, b, c) { this.v(a.p, a.n, a.uv); this.v(b.p, b.n, b.uv); this.v(c.p, c.n, c.uv); }
  /** flat triangle; normal computed from winding */
  ftri(p0, p1, p2, uv0, uv1, uv2) {
    _v.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]); _w.set(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
    _n.crossVectors(_v, _w).normalize(); const n = [_n.x, _n.y, _n.z];
    this.v(p0, n, uv0); this.v(p1, n, uv1); this.v(p2, n, uv2);
  }
  /** flat quad p0..p3 CCW from front */
  fquad(p0, p1, p2, p3, uv0, uv1, uv2, uv3) { this.ftri(p0, p1, p2, uv0, uv1, uv2); this.ftri(p0, p2, p3, uv0, uv2, uv3); }
  /** quad with per-vertex normals; auto-fix winding to agree with the supplied normals */
  quad(a, b, c, d) {
    _v.set(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]); _w.set(c.p[0] - a.p[0], c.p[1] - a.p[1], c.p[2] - a.p[2]);
    _n.crossVectors(_v, _w);
    const nx = a.n[0] + b.n[0] + c.n[0] + d.n[0], ny = a.n[1] + b.n[1] + c.n[1] + d.n[1], nz = a.n[2] + b.n[2] + c.n[2] + d.n[2];
    if (_n.x * nx + _n.y * ny + _n.z * nz < 0) { this.tri(a, c, b); this.tri(a, d, c); }
    else { this.tri(a, b, c); this.tri(a, c, d); }
  }
  /** append another soup */
  append(s) { this.p.push(...s.p); this.n.push(...s.n); this.uv.push(...s.uv); if (this.c) { if (s.c) this.c.push(...s.c); else for (let i = 0; i < s.count; i++) this.c.push(1, 1, 1); } }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.c) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    return g;
  }
}

/** Apply a Matrix4 to a soup in place (positions + normals). */
export function transformSoup(s, m) {
  const nm = new THREE.Matrix3().getNormalMatrix(m);
  for (let i = 0; i < s.p.length; i += 3) {
    _v.set(s.p[i], s.p[i + 1], s.p[i + 2]).applyMatrix4(m); s.p[i] = _v.x; s.p[i + 1] = _v.y; s.p[i + 2] = _v.z;
    _v.set(s.n[i], s.n[i + 1], s.n[i + 2]).applyMatrix3(nm).normalize(); s.n[i] = _v.x; s.n[i + 1] = _v.y; s.n[i + 2] = _v.z;
  }
  return s;
}

/**
 * Generic profile sweep.
 * frames: [{ p:[x,y,z], a:[..] (profile u axis), b:[..] (profile v axis), s: arc length }]
 * profile: [[u, v, smooth?], ...] (or function(i) -> such array, same length for all frames)
 *   Listed so that the outside is on the RIGHT of travel in (u right, v up) — i.e. CCW around a solid.
 * opts: { closedProfile, uScale=1, vScale=1, capStart, capEnd, vOffset }
 */
export function sweep(soup, frames, profile, opts = {}) {
  const prof = typeof profile === 'function' ? profile : () => profile;
  const P0 = prof(0); const np = P0.length; const closed = !!opts.closedProfile;
  const ne = closed ? np : np - 1;
  const uS = opts.uScale ?? 1, vS = opts.vScale ?? 1;
  // per-frame vertex rings
  const rings = frames.map((f, i) => {
    const pr = prof(i);
    // profile lengths & 2D normals
    const len = [0];
    for (let j = 1; j < np; j++) len.push(len[j - 1] + Math.hypot(pr[j][0] - pr[j - 1][0], pr[j][1] - pr[j - 1][1]));
    if (closed) len.push(len[np - 1] + Math.hypot(pr[0][0] - pr[np - 1][0], pr[0][1] - pr[np - 1][1]));
    const en = [];
    for (let j = 0; j < ne; j++) {
      const q0 = pr[j], q1 = pr[(j + 1) % np];
      const du = q1[0] - q0[0], dv = q1[1] - q0[1], l = Math.hypot(du, dv) || 1;
      en.push([dv / l, -du / l]);
    }
    const pts = pr.map((q) => [f.p[0] + f.a[0] * q[0] + f.b[0] * q[1], f.p[1] + f.a[1] * q[0] + f.b[1] * q[1], f.p[2] + f.a[2] * q[0] + f.b[2] * q[1]]);
    const n3 = (n2) => { const x = f.a[0] * n2[0] + f.b[0] * n2[1], y = f.a[1] * n2[0] + f.b[1] * n2[1], z = f.a[2] * n2[0] + f.b[2] * n2[1]; const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
    // vertex normals per edge end (hard unless smooth flag)
    const edgeN = [];
    for (let j = 0; j < ne; j++) {
      const j1 = (j + 1) % np;
      let nA = en[j], nB = en[j];
      if (pr[j][2] && (closed || j > 0)) { const pe = en[(j - 1 + ne) % ne]; nA = [nA[0] + pe[0], nA[1] + pe[1]]; }
      if (pr[j1][2] && (closed || j + 1 < ne)) { const ne2 = en[(j + 1) % ne]; nB = [nB[0] + ne2[0], nB[1] + ne2[1]]; }
      edgeN.push([n3(nA), n3(nB)]);
    }
    return { pts, len, edgeN, s: f.s };
  });
  const vo = opts.vOffset || 0;
  for (let i = 0; i < frames.length - 1; i++) {
    const R0 = rings[i], R1 = rings[i + 1];
    for (let j = 0; j < ne; j++) {
      const j1 = (j + 1) % np;
      const a = { p: R0.pts[j], n: R0.edgeN[j][0], uv: [R0.s * uS, (R0.len[j] + vo) * vS] };
      const b = { p: R1.pts[j], n: R1.edgeN[j][0], uv: [R1.s * uS, (R1.len[j] + vo) * vS] };
      const c = { p: R1.pts[j1], n: R1.edgeN[j][1], uv: [R1.s * uS, (R1.len[j + 1] + vo) * vS] };
      const d = { p: R0.pts[j1], n: R0.edgeN[j][1], uv: [R0.s * uS, (R0.len[j + 1] + vo) * vS] };
      soup.quad(a, b, c, d);
    }
  }
  const cap = (R, f, dirSign) => {
    // fan cap (convex-ish profiles); normal = +-tangent
    const t = f.t || [0, 0, 0];
    const n = [t[0] * dirSign, t[1] * dirSign, t[2] * dirSign];
    const c = R.pts.reduce((acc, p) => [acc[0] + p[0] / np, acc[1] + p[1] / np, acc[2] + p[2] / np], [0, 0, 0]);
    const pr = prof(0);
    const cu = pr.reduce((a, q) => a + q[0] / np, 0), cv = pr.reduce((a, q) => a + q[1] / np, 0);
    for (let j = 0; j < np; j++) {
      const j1 = (j + 1) % np;
      if (!closed && j1 === 0) break;
      const A = { p: c, n, uv: [cu, cv] }, B = { p: R.pts[j], n, uv: [pr[j][0], pr[j][1]] }, C = { p: R.pts[j1], n, uv: [pr[j1][0], pr[j1][1]] };
      _v.set(B.p[0] - A.p[0], B.p[1] - A.p[1], B.p[2] - A.p[2]); _w.set(C.p[0] - A.p[0], C.p[1] - A.p[1], C.p[2] - A.p[2]);
      _n.crossVectors(_v, _w);
      if (_n.x * n[0] + _n.y * n[1] + _n.z * n[2] < 0) soup.tri(A, C, B); else soup.tri(A, B, C);
    }
  };
  if (opts.capStart) cap(rings[0], frames[0], -1);
  if (opts.capEnd) cap(rings[rings.length - 1], frames[frames.length - 1], 1);
  return soup;
}

/** Frames along a 3D polyline with a fixed "up" (b) axis = world up; a = horizontal left normal, mitered at corners. */
export function framesHorizontal(pts3, opts = {}) {
  // pts3: [[x,y,z],...]; returns frames with miter-scaled lateral axis
  const n = pts3.length, out = [];
  let s = 0;
  for (let i = 0; i < n; i++) {
    const p = pts3[i];
    if (i > 0) s += Math.hypot(p[0] - pts3[i - 1][0], p[1] - pts3[i - 1][1], p[2] - pts3[i - 1][2]);
    const prev = pts3[Math.max(0, i - 1)], next = pts3[Math.min(n - 1, i + 1)];
    let d0x, d0z, d1x, d1z;
    if (i > 0) { d0x = p[0] - prev[0]; d0z = p[2] - prev[2]; const l = Math.hypot(d0x, d0z) || 1; d0x /= l; d0z /= l; }
    if (i < n - 1) { d1x = next[0] - p[0]; d1z = next[2] - p[2]; const l = Math.hypot(d1x, d1z) || 1; d1x /= l; d1z /= l; }
    if (i === 0) { d0x = d1x; d0z = d1z; }
    if (i === n - 1) { d1x = d0x; d1z = d0z; }
    // left normals (rotate +90 in x-z): (-dz, dx)
    const n0 = [-d0z, d0x], n1 = [-d1z, d1x];
    let ax = n0[0] + n1[0], az = n0[1] + n1[1]; const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;
    const cosh = ax * n1[0] + az * n1[1];
    const k = opts.noMiter ? 1 : 1 / Math.max(0.35, cosh);
    const tx = d0x + d1x, tz = d0z + d1z, tl = Math.hypot(tx, tz) || 1;
    out.push({ p, a: [ax * k, 0, az * k], b: [0, 1, 0], s, t: [tx / tl, 0, tz / tl] });
  }
  return out;
}

/** Frames along a planar curve in a vertical wall plane. origin O, along-wall unit d (x,z), wall normal nrm (x,z).
 *  pts2: [[s,y],...] in wall coordinates; closed: wrap. a = outward 2D normal (in wall plane), b = wall normal. */
export function framesInWall(O, d, nrm, pts2, closed, outwardSign = 1, miter = true) {
  const n = pts2.length, out = [];
  let s = 0;
  const W = (q) => [O[0] + d[0] * q[0], O[1] + q[1], O[2] + d[1] * q[0]];
  for (let i = 0; i < (closed ? n + 1 : n); i++) {
    const ii = i % n;
    const q = pts2[ii];
    if (i > 0) { const pq = pts2[(i - 1) % n]; s += Math.hypot(q[0] - pq[0], q[1] - pq[1]); }
    const prev = closed ? pts2[(ii - 1 + n) % n] : pts2[Math.max(0, ii - 1)];
    const next = closed ? pts2[(ii + 1) % n] : pts2[Math.min(n - 1, ii + 1)];
    let t0 = [q[0] - prev[0], q[1] - prev[1]], t1 = [next[0] - q[0], next[1] - q[1]];
    if (!closed && ii === 0) t0 = t1; if (!closed && ii === n - 1) t1 = t0;
    const l0 = Math.hypot(...t0) || 1, l1 = Math.hypot(...t1) || 1;
    t0 = [t0[0] / l0, t0[1] / l0]; t1 = [t1[0] / l1, t1[1] / l1];
    // outward normal of a CCW curve = right of travel = (ty, -tx)
    const n0 = [t0[1], -t0[0]], n1 = [t1[1], -t1[0]];
    let nx = n0[0] + n1[0], ny = n0[1] + n1[1]; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const k = miter ? 1 / Math.max(typeof miter === 'number' ? miter : 0.35, nx * n1[0] + ny * n1[1]) : 1;
    nx *= k * outwardSign; ny *= k * outwardSign;
    const a = [d[0] * nx, ny, d[1] * nx];
    const tt = [t0[0] + t1[0], t0[1] + t1[1]]; const tl = Math.hypot(...tt) || 1;
    out.push({ p: W(q), a, b: [nrm[0], 0, nrm[1]], s, t: [d[0] * tt[0] / tl, tt[1] / tl, d[1] * tt[0] / tl] });
  }
  return out;
}

/** Chamfered box centred at origin (w along x, h along y, d along z), chamfer c. World-scale box UVs.
 *  uvOpts.grain: 'x'|'y'|'z' axis that maps to U on side faces (wood grain direction). */
export function chamferBox(soup, w, h, d, c, m, uvOpts = {}) {
  const x = w / 2, y = h / 2, z = d / 2;
  c = Math.max(0, Math.min(c, x * 0.9, y * 0.9, z * 0.9));
  const local = new Soup(!!soup.c);
  local.col = soup.col;
  const P = (sx, sy, sz, ox, oy, oz) => [sx * (x - ox), sy * (y - oy), sz * (z - oz)];
  const grain = uvOpts.grain || 'x';
  const uvf = (p, n) => {
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    if (grain === 'y') { if (ay >= ax && ay >= az) return [p[0], p[2]]; return ax >= az ? [p[1], p[2]] : [p[1], p[0]]; }
    if (grain === 'z') { if (az >= ax && az >= ay) return [p[0], p[1]]; return ax >= ay ? [p[2], p[1]] : [p[2], p[0]]; }
    if (ax >= ay && ax >= az) return [p[2], p[1]];
    return ay >= az ? [p[0], p[2]] : [p[0], p[1]];
  };
  const face = (pts) => {
    _v.set(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]);
    _w.set(pts[2][0] - pts[0][0], pts[2][1] - pts[0][1], pts[2][2] - pts[0][2]);
    _n.crossVectors(_v, _w);
    const cx = pts.reduce((a, q) => a + q[0], 0), cy = pts.reduce((a, q) => a + q[1], 0), cz = pts.reduce((a, q) => a + q[2], 0);
    if (_n.x * cx + _n.y * cy + _n.z * cz < 0) pts = pts.slice().reverse();
    _v.set(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]);
    _w.set(pts[2][0] - pts[0][0], pts[2][1] - pts[0][1], pts[2][2] - pts[0][2]);
    _n.crossVectors(_v, _w).normalize(); const n = [_n.x, _n.y, _n.z];
    for (let i = 1; i < pts.length - 1; i++) local.ftri(pts[0], pts[i], pts[i + 1], uvf(pts[0], n), uvf(pts[i], n), uvf(pts[i + 1], n));
  };
  for (const s of [1, -1]) {
    face([P(1, -1, s, c, c, 0), P(1, 1, s, c, c, 0), P(-1, 1, s, c, c, 0), P(-1, -1, s, c, c, 0)]);
    face([P(s, -1, -1, 0, c, c), P(s, 1, -1, 0, c, c), P(s, 1, 1, 0, c, c), P(s, -1, 1, 0, c, c)]);
    face([P(-1, s, -1, c, 0, c), P(-1, s, 1, c, 0, c), P(1, s, 1, c, 0, c), P(1, s, -1, c, 0, c)]);
  }
  if (c > 1e-5) {
    for (const a of [1, -1]) for (const b of [1, -1]) {
      face([P(a, b, 1, c, 0, c), P(a, b, -1, c, 0, c), P(a, b, -1, 0, c, c), P(a, b, 1, 0, c, c)]);
      face([P(a, 1, b, 0, c, c), P(a, -1, b, 0, c, c), P(a, -1, b, c, c, 0), P(a, 1, b, c, c, 0)]);
      face([P(1, a, b, c, 0, c), P(-1, a, b, c, 0, c), P(-1, a, b, c, c, 0), P(1, a, b, c, c, 0)]);
    }
    for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) face([P(sx, sy, sz, 0, c, c), P(sx, sy, sz, c, 0, c), P(sx, sy, sz, c, c, 0)]);
  }
  if (m) transformSoup(local, m);
  soup.append(local);
  return soup;
}

/** Matrix helper: translate + yaw (radians about Y) + optional pitch/roll (Euler XYZ order 'YXZ'). */
export function mat4(x, y, z, yaw = 0, pitch = 0, roll = 0) {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ'));
  m.setPosition(x, y, z); return m;
}

/** Cylinder (open or capped) along +y from y0 to y1, radius r (or [r0,r1]), seg segments. World uv: u = arc, v = y. */
export function cylinder(soup, cx, cz, y0, y1, r, seg = 12, opts = {}) {
  const r0 = Array.isArray(r) ? r[0] : r, r1 = Array.isArray(r) ? r[1] : r;
  const a0 = opts.a0 ?? 0, a1 = opts.a1 ?? Math.PI * 2;
  const slope = (r0 - r1) / (y1 - y0);
  for (let i = 0; i < seg; i++) {
    const t0 = a0 + (a1 - a0) * i / seg, t1 = a0 + (a1 - a0) * (i + 1) / seg;
    const c0 = Math.cos(t0), s0 = Math.sin(t0), c1 = Math.cos(t1), s1 = Math.sin(t1);
    const nl = Math.hypot(1, slope);
    const n0 = [c0 / nl, slope / nl, s0 / nl], n1 = [c1 / nl, slope / nl, s1 / nl];
    const u0 = t0 * (r0 + r1) / 2, u1 = t1 * (r0 + r1) / 2;
    soup.quad(
      { p: [cx + c0 * r0, y0, cz + s0 * r0], n: n0, uv: opts.grainY ? [y0, u0] : [u0, y0] },
      { p: [cx + c1 * r0, y0, cz + s1 * r0], n: n1, uv: opts.grainY ? [y0, u1] : [u1, y0] },
      { p: [cx + c1 * r1, y1, cz + s1 * r1], n: n1, uv: opts.grainY ? [y1, u1] : [u1, y1] },
      { p: [cx + c0 * r1, y1, cz + s0 * r1], n: n0, uv: opts.grainY ? [y1, u0] : [u0, y1] },
    );
    if (opts.capTop) soup.tri({ p: [cx, y1, cz], n: [0, 1, 0], uv: [cx, cz] }, { p: [cx + c1 * r1, y1, cz + s1 * r1], n: [0, 1, 0], uv: [cx + c1 * r1, cz + s1 * r1] }, { p: [cx + c0 * r1, y1, cz + s0 * r1], n: [0, 1, 0], uv: [cx + c0 * r1, cz + s0 * r1] });
    if (opts.capBottom) soup.tri({ p: [cx, y0, cz], n: [0, -1, 0], uv: [cx, cz] }, { p: [cx + c0 * r0, y0, cz + s0 * r0], n: [0, -1, 0], uv: [cx, cz] }, { p: [cx + c1 * r0, y0, cz + s1 * r0], n: [0, -1, 0], uv: [cx, cz] });
  }
  return soup;
}

/** Triangulated planar polygon (with holes) in a local 2D frame -> 3D via map(u,v)->[x,y,z]; normal n. */
export function polyFace(soup, contour, holes, map, n, uvMap) {
  const c2 = contour.map((p) => new THREE.Vector2(p[0], p[1]));
  const h2 = (holes || []).map((h) => h.map((p) => new THREE.Vector2(p[0], p[1])));
  const tris = THREE.ShapeUtils.triangulateShape(c2, h2);
  const all = [...c2, ...h2.flat()];
  for (const t of tris) {
    const q = t.map((i) => all[i]);
    const P = q.map((v) => map(v.x, v.y));
    const U = q.map((v) => (uvMap ? uvMap(v.x, v.y) : [v.x, v.y]));
    // orient by normal
    _v.set(P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]); _w.set(P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]);
    _n.crossVectors(_v, _w);
    const A = { p: P[0], n, uv: U[0] }, B = { p: P[1], n, uv: U[1] }, C = { p: P[2], n, uv: U[2] };
    if (_n.x * n[0] + _n.y * n[1] + _n.z * n[2] < 0) soup.tri(A, C, B); else soup.tri(A, B, C);
  }
}

/** Buckets: accumulate soups/geometries per material key, then emit one mesh per key. */
export class Buckets {
  constructor(colorKeys = []) { this.map = new Map(); this.colorKeys = new Set(colorKeys); }
  /** new soup in bucket; col = vertex colour tint for coloured buckets */
  soup(key, col) {
    let b = this.map.get(key);
    if (!b) { b = { soups: [], geos: [], color: this.colorKeys.has(key) }; this.map.set(key, b); }
    const s = new Soup(b.color); if (col && b.color) s.col = col; b.soups.push(s); return s;
  }
  geo(key, g, col) {
    let b = this.map.get(key); if (!b) { b = { soups: [], geos: [], color: this.colorKeys.has(key) }; this.map.set(key, b); }
    if (b.color && !g.attributes.color) { const n = g.attributes.position.count, c = col || [1, 1, 1], a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c[0]; a[i * 3 + 1] = c[1]; a[i * 3 + 2] = c[2]; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); }
    b.geos.push(g);
  }
  /** r5: async (core 11.9) — opts.yield() between buckets and between the jitter / crease passes of big ones */
  async build(root, materials, opts = {}) {
    const meshes = {};
    const Y = typeof opts.yield === 'function' ? opts.yield : async () => {};
    for (const [key, b] of this.map) {
      await Y();
      const list = [];
      for (const s of b.soups) if (s.count) list.push(s.geometry());
      for (const g of b.geos) list.push(g.index ? g.toNonIndexed() : g);
      if (!list.length) continue;
      // keep only common attributes
      const names = ['position', 'normal', 'uv'].concat(b.color ? ['color'] : []);
      for (const g of list) { for (const a of Object.keys(g.attributes)) if (!names.includes(a)) g.deleteAttribute(a); }
      const merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
      if (!merged) { console.warn('[walls] merge failed', key); continue; }
      // r3b: crease distances for the library EDGE shading (soft / chipped arrises, crease dirt) on the keys asked for
      let geoF = merged;
      // r3b: coherent hand-made warp (deperf.jitter: welded vertices stay welded) BEFORE the crease pass
      const jo = opts.jitter && opts.jitter[key];
      if (jo && opts.mats && opts.mats.deperf && opts.mats.deperf.jitter) {
        try { opts.mats.deperf.jitter(geoF, jo); } catch (e) { console.warn('[walls] jitter failed', key, e); }
        await Y();
      }
      const eo = opts.edges && opts.edges[key];
      if (eo && opts.mats && opts.mats.edges) {
        const te = performance.now();
        try { geoF = opts.mats.edges(merged, eo) || merged; } catch (e) { console.warn('[walls] edges failed', key, e); }
        if (opts.debug) opts.debug.push(key + '_edgesMs:' + Math.round(performance.now() - te));
      }
      geoF.computeBoundingSphere(); geoF.computeBoundingBox();
      const mat = materials[key];
      if (!mat) { console.warn('[walls] no material for', key); continue; }
      const mesh = new THREE.Mesh(geoF, mat);
      mesh.name = 'walls_' + key;
      if (opts.debug) opts.debug.push(key + ':' + Math.round(geoF.attributes.position.count / 3));
      root.add(mesh);
      meshes[key] = mesh;
    }
    return meshes;
  }
}

/** Douglas-free polygon helpers */
export function polyArea(pts) { let a = 0; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j][0] - pts[i][0]) * (pts[j][1] + pts[i][1]); return a / 2; }
export function ensureCCW(pts) { return polyArea(pts) < 0 ? pts.slice().reverse() : pts; }

/** horizontal span [minS, maxS] of a closed polygon at height y (null if no hit) */
export function spanAt(poly, y) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a[1] <= y && b[1] >= y) || (b[1] <= y && a[1] >= y)) {
      const t = Math.abs(b[1] - a[1]) < 1e-9 ? 0.5 : (y - a[1]) / (b[1] - a[1]);
      const s = a[0] + (b[0] - a[0]) * t; lo = Math.min(lo, s); hi = Math.max(hi, s);
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

/** Part of a closed CCW polygon above y=yb, as an open polyline from the left crossing to the right crossing over the top. */
export function outlineAbove(poly, yb) {
  // walk polygon (CCW: right side goes up, left side comes down). Find crossing edges.
  const n = poly.length; const out = [];
  // find start: an edge going upward across yb (that's on the right side for CCW); we need left->right over top,
  // so we walk CLOCKWISE: reverse
  const P = poly.slice().reverse();
  let start = -1;
  for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; if (a[1] < yb && b[1] >= yb) { start = i; break; } }
  if (start < 0) return null;
  const a = P[start], b = P[(start + 1) % n];
  const t = (yb - a[1]) / (b[1] - a[1]); out.push([a[0] + (b[0] - a[0]) * t, yb]);
  for (let k = 1; k <= n; k++) {
    const i = (start + k) % n, q = P[i], r = P[(i + 1) % n];
    out.push(q.slice());
    if (q[1] >= yb && r[1] < yb) { const tt = (yb - q[1]) / (r[1] - q[1]); out.push([q[0] + (r[0] - q[0]) * tt, yb]); break; }
  }
  return out;
}

export function lerp3(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
