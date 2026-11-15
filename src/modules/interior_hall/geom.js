// interior_hall — procedural geometry helpers (furniture-grade).
// All builders emit position / normal / uv (UVs in METRES; u along the grain / length).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
/** Tessellation multipliers (ULTRA: triangles are cheap, draw calls are not — every curve stays round at 0.5 m). */
export const DETAIL = { radial: 1.6, step: 0.6, lathe: 1.5, box: 2 };
const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(1, 1, 1);
let _seed = 12345;
const _rnd = () => { _seed = (_seed * 16807) % 2147483647; return _seed / 2147483647; };

/** Matrix from translation + Euler (YXZ order: yaw first) + uniform/vector scale. */
export function M(x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0, s = 1) {
  _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e);
  if (typeof s === 'number') _s.set(s, s, s); else _s.set(s[0], s[1], s[2]);
  return new THREE.Matrix4().compose(V3(x, y, z), _q, _s);
}

/** Normalise a geometry so it can be merged with every other one (pos/normal/uv/aWear + index).
 *  aWear (vec3, 0 = neutral): x albedo offset (×(1+x)), y warmth offset (patina hue shift), z roughness offset (×(1+z)). */
export function prep(g) {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'aWear') g.deleteAttribute(k);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!g.attributes.aWear) g.setAttribute('aWear', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3));
  if (!g.index) {
    const n = g.attributes.position.count, idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  g.morphAttributes = {}; g.clearGroups();
  return g;
}

/** Collects geometry per material key, merges at the end.
 *  o.uvScale: { key: [su, sv] } scales the (metric) UVs of that key's parts (e.g. stretch a figure along the grain).
 *  Wood keys (woodKeys) also get, per added part (= per member): a random tone / warmth (±o.tint, default 0.06),
 *  darker, rougher END GRAIN and lighter, glossier ARRISES from the aGrain attribute written by boxUV / cbox /
 *  extrude / sweep caps (x end grain 0/1, y edge 0..1). */
export const W_END = [-0.3, 0.25, 0.4], W_EDGE = [0.1, -0.2, -0.3];
export class Builder {
  constructor(alias = {}, woodKeys = [], o = {}) { this.parts = new Map(); this.alias = alias; this.wood = new Set(woodKeys); this.uvScale = o.uvScale || {}; this.tint = o.tint ?? 0.06; this.cav = o.cav || {}; }
  add(key, g, m) {
    key = this.alias[key] || key;
    const wood = this.wood.has(key);
    // turned (lathe) parts in solid wood: grain runs straight across the piece, not around it
    if (g.userData.lathe && wood) { boxUV(g, 'x', [_rnd() * 3, _rnd() * 3]); g.userData.lathe = false; }
    if (m) g.applyMatrix4(m);
    if (wood) woodMember(g, this.tint);
    const cw = this.cav[key];
    if (cw && g.attributes.aCav) cavWear(g, cw[0], cw[1]);
    const us = this.uvScale[key];
    if (us && g.attributes.uv && !g.userData.uvScaled) {
      const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * us[0], uv.getY(i) * us[1]);
      g.userData.uvScaled = true;
    }
    prep(g);
    if (!this.parts.has(key)) this.parts.set(key, []);
    this.parts.get(key).push(g);
    return g;
  }
  /** Returns a function add(geom, localMatrix?) that applies base * local. */
  at(key, base) {
    return (g, local) => this.add(key, g, local ? base.clone().multiply(local) : base.clone());
  }
  /** Take every part of another builder (keys preserved), transformed by m. */
  absorb(other, m) {
    for (const [k, arr] of other.parts) for (const g of arr) this.add(k, g, m);
    other.parts.clear();
  }
  keys() { return [...this.parts.keys()]; }
  merged(key) {
    const arr = this.parts.get(key); if (!arr || !arr.length) return null;
    const g = arr.length === 1 ? arr[0] : mergeGeometries(arr, false);
    if (arr.length > 1) arr.forEach((x) => x.dispose());
    this.parts.delete(key);
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

/** Per-member wood variation: tone / warmth jitter for the whole part + end grain and arrises from aGrain. */
function woodMember(g, tint) {
  const p = g.attributes.position;
  let w = g.attributes.aWear;
  if (!w) { w = new THREE.Float32BufferAttribute(new Float32Array(p.count * 3), 3); g.setAttribute('aWear', w); }
  const t = (_rnd() - 0.5) * 2 * tint, h = (_rnd() - 0.5) * 2 * tint * 2.5;
  const gr = g.attributes.aGrain;
  for (let i = 0; i < p.count; i++) {
    let a = t, b = h, c = 0;
    if (gr) {
      const e = gr.getX(i), d = gr.getY(i);
      a += W_END[0] * e + W_EDGE[0] * d; b += W_END[1] * e + W_EDGE[1] * d; c += W_END[2] * e + W_EDGE[2] * d;
    }
    w.setXYZ(i, w.getX(i) + a, w.getY(i) + b, w.getZ(i) + c);
  }
  w.needsUpdate = true;
}
/** Turned-profile concavity (aCav x = valley 0..1, y = ridge 0..1, from lathe()) -> wear: dirt / tarnish packed
 *  into the valleys, ridges rubbed bright. wc, wr: [albedo, warmth, rough] offsets at full valley / ridge. */
function cavWear(g, wc, wr) {
  const p = g.attributes.position, a = g.attributes.aCav;
  let w = g.attributes.aWear;
  if (!w) { w = new THREE.Float32BufferAttribute(new Float32Array(p.count * 3), 3); g.setAttribute('aWear', w); }
  for (let i = 0; i < p.count; i++) {
    const c = a.getX(i), r = a.getY(i);
    w.setXYZ(i, w.getX(i) + wc[0] * c + wr[0] * r, w.getY(i) + wc[1] * c + wr[1] * r, w.getZ(i) + wc[2] * c + wr[2] * r);
  }
  w.needsUpdate = true;
}
function grainAttr(g) {
  let a = g.attributes.aGrain;
  if (!a) { a = new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2); g.setAttribute('aGrain', a); }
  return a;
}

// ------------------------------------------------------------------ wear / shading helpers
/**
 * Bake per-vertex wear into the aWear attribute. fn(p: Vector3, n: Vector3) -> [albedoOff, warmOff, roughOff]
 * (or null = neutral), evaluated in the geometry's CURRENT coordinates (call before placing it). Offsets add up
 * with any wear already present.
 */
const _wp = new THREE.Vector3(), _wn = new THREE.Vector3();
export function applyWear(g, fn) {
  if (!fn) return g;
  if (!g.attributes.normal) g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal;
  let w = g.attributes.aWear;
  if (!w) { w = new THREE.Float32BufferAttribute(new Float32Array(p.count * 3), 3); g.setAttribute('aWear', w); }
  for (let i = 0; i < p.count; i++) {
    _wp.set(p.getX(i), p.getY(i), p.getZ(i)); _wn.set(n.getX(i), n.getY(i), n.getZ(i));
    const r = fn(_wp, _wn);
    if (!r) continue;
    w.setXYZ(i, w.getX(i) + r[0], w.getY(i) + (r[1] || 0), w.getZ(i) + (r[2] || 0));
  }
  w.needsUpdate = true;
  return g;
}
/**
 * Lantern frames sit right next to the hidden flame: a point light at `lp` would blow out every frame face
 * that points at it (in reality the silk and the frame itself shadow those faces). Bend such normals so they
 * no longer face the light (n·L <= 0) — the frame is then lit only by the room and the sky.
 */
export function shadeAway(g, lp, keep = 0.0) {
  const p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    _wp.set(lp.x - p.getX(i), lp.y - p.getY(i), lp.z - p.getZ(i)).normalize();
    _wn.set(n.getX(i), n.getY(i), n.getZ(i));
    const d = _wn.dot(_wp);
    if (d > keep) { _wn.addScaledVector(_wp, -(d - keep) * 1.05).normalize(); n.setXYZ(i, _wn.x, _wn.y, _wn.z); }
  }
  n.needsUpdate = true;
  return g;
}

// ------------------------------------------------------------------ UV helpers
/** Box-project UVs in metres. grain = axis the wood grain runs along ('x'|'y'|'z'). */
export function boxUV(g, grain = 'x', off = [0, 0]) {
  const p = g.attributes.position, n = g.attributes.normal;
  let uv = g.attributes.uv;
  if (!uv) { uv = new THREE.Float32BufferAttribute(new Float32Array(p.count * 2), 2); g.setAttribute('uv', uv); }
  const ax = { x: 0, y: 1, z: 2 }[grain];
  const P = [0, 0, 0], N = [0, 0, 0];
  const ga = grainAttr(g);
  for (let i = 0; i < p.count; i++) {
    P[0] = p.getX(i); P[1] = p.getY(i); P[2] = p.getZ(i);
    N[0] = Math.abs(n.getX(i)); N[1] = Math.abs(n.getY(i)); N[2] = Math.abs(n.getZ(i));
    const dom = N[0] > N[1] ? (N[0] > N[2] ? 0 : 2) : (N[1] > N[2] ? 1 : 2);
    let u, v;
    if (dom === ax) { const o = [0, 1, 2].filter((k) => k !== ax); u = P[o[0]] * 0.6; v = P[o[1]]; } // end grain
    else { const o = 3 - ax - dom; u = P[ax]; v = P[o]; }
    uv.setXY(i, u + off[0], v + off[1]);
    // end grain (only where the face really looks down the grain: not the rounded arris between)
    ga.setX(i, dom === ax ? sm01((N[ax] - 0.75) / 0.2) : 0);
  }
  uv.needsUpdate = true;
  return g;
}
const sm01 = (t) => { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };

/** Chamfered / eased box (radius r) with metric grain-aligned UVs. Centered at origin. */
export function cbox(w, h, d, r = 0.004, grain = 'x', seg = 1, off) {
  const rr = Math.max(0.0005, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
  const g = new RoundedBoxGeometry(w, h, d, Math.max(seg, DETAIL.box), rr);
  boxUV(g, grain, off || [_rnd() * 3, _rnd() * 3]);
  // arrises: the rounded edge band (normal not aligned with an axis) — rubbed lighter and glossier on wood
  const n = g.attributes.normal, ga = g.attributes.aGrain;
  for (let i = 0; i < n.count; i++) {
    const e = 1 - Math.max(Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i)));
    ga.setY(i, sm01((e - 0.04) / 0.2));
  }
  return g;
}

/** Taper a geometry along Y: x/z scaled from s0 at y0 to s1 at y1 (about the Y axis). */
export function taperY(g, y0, y1, s0, s1) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const t = THREE.MathUtils.clamp((p.getY(i) - y0) / (y1 - y0), 0, 1);
    const s = s0 + (s1 - s0) * t;
    p.setX(i, p.getX(i) * s); p.setZ(i, p.getZ(i) * s);
  }
  p.needsUpdate = true; return g;
}

// ------------------------------------------------------------------ sweeps / rods
function superXY(c, s, n) {
  const e = 2 / n;
  return [Math.sign(c) * Math.pow(Math.abs(c), e), Math.sign(s) * Math.pow(Math.abs(s), e)];
}
function superN(c, s, n, a, b) {
  const e = 2 - 2 / n;
  return [Math.sign(c) * Math.pow(Math.abs(c), e) / a, Math.sign(s) * Math.pow(Math.abs(s), e) / b];
}

/**
 * Sweep a (super)ellipse section along a smooth curve through pts.
 * o.r: number | fn(t) -> number | [rn, rb]   (rn along the frame normal ~ "up", rb sideways)
 * o.n: superellipse exponent (2 = ellipse, 4..8 = rounded rectangle)
 * o.up: reference vector for frames (default +Y; use +Z for near-vertical members)
 * o.seg / o.radial / o.caps (true) / o.curve ('centripetal' | 'chordal' | 'line')
 */
export function sweep(pts, o = {}) {
  const curve = (pts instanceof THREE.Curve) ? pts : (o.curve === 'line' && pts.length === 2
    ? new THREE.LineCurve3(pts[0], pts[1]) : new THREE.CatmullRomCurve3(pts, false, o.curve || 'centripetal', o.tension ?? 0.5));
  const L = curve.getLength();
  const segs = o.seg ?? Math.max(3, Math.ceil(L / ((o.step ?? 0.03) * DETAIL.step)));
  const rad = Math.max(3, Math.round((o.radial ?? 10) * DETAIL.radial)), n = o.n ?? 2;
  const up = (o.up || V3(0, 1, 0)).clone().normalize();
  const alt = Math.abs(up.y) > 0.9 ? V3(0, 0, 1) : V3(0, 1, 0);
  const rf = typeof o.r === 'function' ? o.r : () => o.r ?? 0.01;
  const pos = [], nor = [], uvs = [], idx = [];
  const T = V3(), N = V3(), B = V3(), P = V3();
  const ring = rad + 1;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    curve.getPointAt(t, P); curve.getTangentAt(t, T);
    B.crossVectors(T, up); if (B.lengthSq() < 1e-6) B.crossVectors(T, alt); B.normalize();
    N.crossVectors(B, T).normalize();
    let r = rf(t); const rn = Array.isArray(r) ? r[0] : r, rb = Array.isArray(r) ? r[1] : r;
    const perim = Math.PI * (rn + rb);
    for (let j = 0; j <= rad; j++) {
      const th = (j / rad) * Math.PI * 2, c = Math.cos(th), s = Math.sin(th);
      const [x, y] = superXY(c, s, n); const [nx, ny] = superN(c, s, n, rn, rb);
      pos.push(P.x + N.x * x * rn + B.x * y * rb, P.y + N.y * x * rn + B.y * y * rb, P.z + N.z * x * rn + B.z * y * rb);
      const vx = N.x * nx + B.x * ny, vy = N.y * nx + B.y * ny, vz = N.z * nx + B.z * ny; const l = Math.hypot(vx, vy, vz) || 1;
      nor.push(vx / l, vy / l, vz / l);
      uvs.push(t * L, (j / rad) * perim);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < rad; j++) {
    const a = i * ring + j, b = a + ring, c = b + 1, d = a + 1;
    idx.push(a, d, b, b, d, c);
  }
  if (o.caps !== false) {
    for (const end of [0, 1]) {
      const t = end; curve.getPointAt(t, P); curve.getTangentAt(t, T);
      const sgn = end ? 1 : -1;
      const base = pos.length / 3;
      pos.push(P.x + T.x * sgn * 0.0004, P.y + T.y * sgn * 0.0004, P.z + T.z * sgn * 0.0004); nor.push(T.x * sgn, T.y * sgn, T.z * sgn); uvs.push(0, 0);
      const r0 = (end ? segs : 0) * ring;
      for (let j = 0; j <= rad; j++) {
        const k = (r0 + j) * 3;
        pos.push(pos[k], pos[k + 1], pos[k + 2]); nor.push(T.x * sgn, T.y * sgn, T.z * sgn);
        uvs.push((pos[k] - P.x) + (pos[k + 2] - P.z), pos[k + 1] - P.y);
      }
      for (let j = 0; j < rad; j++) { if (end) idx.push(base, base + 1 + j, base + 2 + j); else idx.push(base, base + 2 + j, base + 1 + j); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  // cap vertices = end grain (the protruding arm / crest-rail ends 出头 show it)
  const nBody = (segs + 1) * ring, ga = grainAttr(g);
  for (let i = nBody; i < pos.length / 3; i++) ga.setX(i, 1);
  return g;
}

/** Straight round rod from a to b (arrays or vectors), radius r (or [r0, r1] taper). */
export function rod(a, b, r = 0.01, radial = 10, n = 2) {
  const A = Array.isArray(a) ? V3(...a) : a, Bv = Array.isArray(b) ? V3(...b) : b;
  const rr = Array.isArray(r) ? (t) => r[0] + (r[1] - r[0]) * t : r;
  const dir = Bv.clone().sub(A).normalize();
  return sweep([A, Bv], { r: rr, curve: 'line', seg: 1, radial, n, up: Math.abs(dir.y) > 0.9 ? V3(0, 0, 1) : V3(0, 1, 0) });
}

/**
 * Loft of horizontal (super)ellipse rings — for legs that must stand flat on the floor.
 * secs: [{ y, x, z, rx, rz, n? }] bottom -> top.
 */
export function loftY(secs, o = {}) {
  const rad = Math.max(8, Math.round((o.radial ?? 16) * DETAIL.radial / 4) * 4), nE = o.n ?? 2;
  const pos = [], uvs = [], idx = [];
  const ring = rad + 1;
  let vAcc = 0;
  for (let i = 0; i < secs.length; i++) {
    const s = secs[i], n = s.n ?? nE;
    if (i > 0) vAcc += Math.hypot(s.y - secs[i - 1].y, s.x - secs[i - 1].x, s.z - secs[i - 1].z);
    for (let j = 0; j <= rad; j++) {
      const th = (j / rad) * Math.PI * 2 + (o.phase ?? Math.PI / 4);
      const [x, y] = superXY(Math.cos(th), Math.sin(th), n);
      pos.push(s.x + x * s.rx, s.y, s.z + y * s.rz);
      uvs.push(vAcc, (j / rad) * Math.PI * (s.rx + s.rz));
    }
  }
  for (let i = 0; i < secs.length - 1; i++) for (let j = 0; j < rad; j++) {
    const a = i * ring + j, b = a + ring, c = b + 1, d = a + 1;
    idx.push(a, b, d, d, b, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  seamFix(g, secs.length, ring);
  if (o.capBottom !== false) capRing(g, 0, ring, -1);
  if (o.capTop !== false) capRing(g, (secs.length - 1) * ring, ring, 1);
  return g;
}
function seamFix(g, rows, ring) {
  const n = g.attributes.normal;
  for (let i = 0; i < rows; i++) {
    const a = i * ring, b = a + ring - 1;
    const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b); const l = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / l, y / l, z / l); n.setXYZ(b, x / l, y / l, z / l);
  }
}
function capRing(g, start, ring, dirY) {
  // append a flat cap (normal ±Y) to an indexed geometry
  const p = g.attributes.position, nn = g.attributes.normal, uv = g.attributes.uv;
  const P = [...p.array], Nn = [...nn.array], U = [...uv.array], I = [...g.index.array];
  let cx = 0, cy = 0, cz = 0;
  for (let j = 0; j < ring - 1; j++) { cx += p.getX(start + j); cy += p.getY(start + j); cz += p.getZ(start + j); }
  cx /= ring - 1; cy /= ring - 1; cz /= ring - 1;
  const base = P.length / 3;
  P.push(cx, cy, cz); Nn.push(0, dirY, 0); U.push(cx, cz);
  for (let j = 0; j < ring; j++) { const x = p.getX(start + j), y = p.getY(start + j), z = p.getZ(start + j); P.push(x, y, z); Nn.push(0, dirY, 0); U.push(x, z); }
  for (let j = 0; j < ring - 1; j++) { if (dirY > 0) I.push(base, base + 2 + j, base + 1 + j); else I.push(base, base + 1 + j, base + 2 + j); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(Nn, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setIndex(I);
}

// ------------------------------------------------------------------ lathe
/**
 * Lathe around +Y. profile: [[r, y], ...] bottom -> top. UV: u = around (0..1), v = arc length (0..1)
 * (o.metric: u,v in metres instead). Smooth normals from the profile tangent.
 * o.sharp: indices of profile points where a crease is wanted (point duplicated).
 */
export function lathe(profile, seg = 32, o = {}) {
  seg = Math.max(6, Math.round(seg * DETAIL.lathe));
  let prof = profile;
  // orientation: outside must run upward (CCW in r/y, closed via the axis). Reverse clockwise profiles.
  {
    let area = 0; const n = profile.length;
    for (let i = 0; i < n; i++) { const a = profile[i], c = profile[(i + 1) % n]; area += a[0] * c[1] - c[0] * a[1]; }
    if (area < 0) {
      prof = profile.slice().reverse();
      if (o.sharp) o = { ...o, sharp: o.sharp.map((i) => n - 1 - i) };
    }
  }
  if (o.sharp && o.sharp.length) {
    const src = prof; prof = []; src.forEach((p, i) => { prof.push(p); if (o.sharp.includes(i)) prof.push(p.slice()); });
  }
  const L = [0]; for (let i = 1; i < prof.length; i++) L.push(L[i - 1] + Math.hypot(prof[i][0] - prof[i - 1][0], prof[i][1] - prof[i - 1][1]));
  const total = L[L.length - 1] || 1;
  // profile normals (2D), handling duplicated (sharp) points
  const pn = prof.map((p, i) => {
    let a = prof[Math.max(0, i - 1)], b = prof[Math.min(prof.length - 1, i + 1)];
    if (i > 0 && dist2(prof[i - 1], p) < 1e-12) a = p;            // second of a duplicate pair: use forward tangent
    if (i < prof.length - 1 && dist2(prof[i + 1], p) < 1e-12) b = p; // first of a pair: backward tangent
    if (a === b) { a = prof[Math.max(0, i - 1)]; b = prof[Math.min(prof.length - 1, i + 1)]; }
    let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    return [ty, -tx]; // outward for profiles going up with r>0
  });
  const phi0 = o.phiStart ?? 0, phiL = o.phiLength ?? Math.PI * 2;
  const pos = [], nor = [], uvs = [], idx = [];
  const ring = seg + 1;
  for (let i = 0; i < prof.length; i++) {
    const [r, y] = prof[i];
    for (let j = 0; j <= seg; j++) {
      const a = phi0 + (j / seg) * phiL, s = Math.sin(a), c = Math.cos(a);
      pos.push(r * s, y, r * c);
      nor.push(pn[i][0] * s, pn[i][1], pn[i][0] * c);
      if (o.metric) uvs.push(a * Math.max(r, 0.01), L[i]); else uvs.push(j / seg, L[i] / total);
    }
  }
  for (let i = 0; i < prof.length - 1; i++) {
    if (dist2(prof[i], prof[i + 1]) < 1e-12) continue;
    for (let j = 0; j < seg; j++) {
      const a = i * ring + j, b = a + ring, c = b + 1, d = a + 1;
      idx.push(a, d, b, b, d, c);
    }
  }
  // profile concavity per ring: turn of the profile direction (outside running up): < 0 valley, > 0 ridge.
  // Spread to the neighbours (a valley is a band, not a line). Duplicated (sharp) points share the value.
  const turn = prof.map((p, i) => {
    let a = i - 1; while (a >= 0 && dist2(prof[a], p) < 1e-12) a--;
    let b = i + 1; while (b < prof.length && dist2(prof[b], p) < 1e-12) b++;
    if (a < 0 || b >= prof.length || p[0] < 1e-4) return 0;
    let ax = p[0] - prof[a][0], ay = p[1] - prof[a][1], bx = prof[b][0] - p[0], by = prof[b][1] - p[1];
    const la = Math.hypot(ax, ay) || 1, lb = Math.hypot(bx, by) || 1; ax /= la; ay /= la; bx /= lb; by /= lb;
    return ax * by - ay * bx;
  });
  const cavA = new Float32Array(prof.length * ring * 2);
  for (let i = 0; i < prof.length; i++) {
    const t = turn[i] + 0.5 * ((turn[i - 1] || 0) + (turn[i + 1] || 0)) * 0.5;
    const cv = sm01((-t - 0.08) / 0.5), rg = sm01((t - 0.15) / 0.6);
    for (let j = 0; j <= seg; j++) { cavA[(i * ring + j) * 2] = cv; cavA[(i * ring + j) * 2 + 1] = rg; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('aCav', new THREE.Float32BufferAttribute(cavA, 2));
  g.setIndex(idx);
  g.userData.lathe = true;
  return g;
}
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

// ------------------------------------------------------------------ extrusions
/** Extrude a THREE.Shape by depth (centred on z), small bevel. UVs in shape metres. */
export function extrude(shape, depth, bevel = 0.0015, curveSegments = 10) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(1e-4, depth - 2 * bevel), bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.9,
    bevelSegments: 1, curveSegments, steps: 1,
  });
  g.translate(0, 0, -(depth - 2 * bevel) / 2);
  // bevel faces (normal partly along z) = the eased arris of the cut board
  const n = g.attributes.normal, ga = grainAttr(g);
  for (let i = 0; i < n.count; i++) { const z = Math.abs(n.getZ(i)); ga.setY(i, sm01((z - 0.12) / 0.2) * (1 - sm01((z - 0.75) / 0.17))); }
  return g;
}

/** Mitred rectangular frame of four members (攒边), top at y = 0, thickness t, member width fw.
 *  Returns geometries with grain along each member. W along x, D along z. */
export function miterFrame(W, D, fw, t, bevel = 0.003) {
  const out = [];
  const mk = (len, rotY, cx, cz) => {
    // trapezoid in x (length) / y (width) plane: outer edge full length, inner edge shortened by fw each side
    const s = new THREE.Shape();
    s.moveTo(-len / 2, 0); s.lineTo(len / 2, 0); s.lineTo(len / 2 - fw, fw); s.lineTo(-len / 2 + fw, fw); s.closePath();
    const g = extrude(s, t, bevel, 1);
    // shape plane (x,y) -> horizontal: y(width) -> -z (inward), extrude z -> y (thickness)
    g.rotateX(Math.PI / 2);          // shape y -> z, extrude z -> -y
    g.translate(0, -t / 2, 0);       // top at y=0
    g.rotateY(rotY); g.translate(cx, 0, cz);
    out.push(g);
  };
  // front (outer edge at +D/2, inward -z): shape y axis maps to +z after rotateX(+90)?  rotateX(+90): y -> z. So inward must be -z:
  mk(W, Math.PI, 0, D / 2);       // rotY=PI flips z: shape +y (-> +z) becomes -z (inward) at front edge
  mk(W, 0, 0, -D / 2);            // back edge: +y -> +z = inward
  mk(D, -Math.PI / 2, D / 2 * 0 + W / 2, 0);
  mk(D, Math.PI / 2, -W / 2, 0);
  return out;
}

/**
 * r5: mitred 攒边 frame with a MOULDED outer edge (e.g. 冰盘沿 ice-plate edge): the cross-section `prof`
 * ([a = inward distance from the outer edge, y <= 0 below the top], ordered underside -> outer edge -> top -> inner
 * face) is swept along the four sides, each member a ruled strip between its two 45° mitres (at inward distance a the
 * member spans a .. len - a). Normals come from the profile (indices in `sharp` are creases). UVs in metres: u along the
 * member (grain runs round the frame), v = arc length of the profile. aGrain.y marks `arris` profile indices (the
 * handled, rounded top arris). Returns 4 geometries (front, back, right, left), top at y = 0.
 */
export function mouldFrame(W, D, prof, o = {}) {
  const sharp = new Set(o.sharp || []), arris = new Set(o.arris || []);
  // duplicate crease points so each side of a crease gets its own normal
  const P = [], A = [];
  prof.forEach((p, i) => { P.push(p); A.push(arris.has(i) ? 1 : 0); if (sharp.has(i) && i > 0 && i < prof.length - 1) { P.push(p.slice()); A.push(A[A.length - 1]); } });
  const n2 = P.map((p, i) => {
    let a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
    if (i > 0 && dist2(P[i - 1], p) < 1e-14) a = p;
    if (i < P.length - 1 && dist2(P[i + 1], p) < 1e-14) b = p;
    let ta = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(ta, ty) || 1; ta /= l; ty /= l;
    return [-ty, ta];                 // [along inward a, along y]: outward-facing for this ordering
  });
  const L = [0]; for (let i = 1; i < P.length; i++) L.push(L[i - 1] + Math.sqrt(dist2(P[i], P[i - 1])));
  const sides = [ // [start corner, direction along the side, inward normal, length]
    [[-W / 2, D / 2], [1, 0], [0, -1], W], [[W / 2, -D / 2], [-1, 0], [0, 1], W],
    [[W / 2, D / 2], [0, -1], [-1, 0], D], [[-W / 2, -D / 2], [0, 1], [1, 0], D],
  ];
  const out = [];
  for (const [c0, d, n, len] of sides) {
    const pos = [], nor = [], uvs = [], gr = [], idx = [];
    const mid = [c0[0] + d[0] * len / 2 + n[0] * 0.03, c0[1] + d[1] * len / 2 + n[1] * 0.03];
    for (let i = 0; i < P.length; i++) {
      const [a, y] = P[i];
      for (const s of [a, len - a]) {
        pos.push(c0[0] + d[0] * s + n[0] * a, y, c0[1] + d[1] * s + n[1] * a);
        nor.push(n[0] * n2[i][0], n2[i][1], n[1] * n2[i][0]);
        uvs.push(s, L[i]); gr.push(0, A[i]);
      }
    }
    for (let i = 0; i < P.length - 1; i++) {
      if (dist2(P[i], P[i + 1]) < 1e-14) continue;
      const a = i * 2, b = a + 1, c = a + 2, e = a + 3;
      // orient each quad so its face normal agrees with the profile normal
      const fx = pos[c * 3] - pos[a * 3], fy = pos[c * 3 + 1] - pos[a * 3 + 1], fz = pos[c * 3 + 2] - pos[a * 3 + 2];
      const gx = pos[b * 3] - pos[a * 3], gy = pos[b * 3 + 1] - pos[a * 3 + 1], gz = pos[b * 3 + 2] - pos[a * 3 + 2];
      const cx = gy * fz - gz * fy, cy = gz * fx - gx * fz, cz = gx * fy - gy * fx;
      const dn = cx * (nor[a * 3] + nor[c * 3]) + cy * (nor[a * 3 + 1] + nor[c * 3 + 1]) + cz * (nor[a * 3 + 2] + nor[c * 3 + 2]);
      if (dn >= 0) idx.push(a, b, c, b, e, c); else idx.push(a, c, b, b, c, e);
    }
    void mid;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('aGrain', new THREE.Float32BufferAttribute(gr, 2));
    g.setIndex(idx);
    out.push(g);
  }
  return out;
}

// ------------------------------------------------------------------ misc
/** Noise-displaced blob (rocks, foliage pads). */
export function blob(radius, detail, amp, freq, noise3, seed = 0, squash = [1, 1, 1]) {
  const g = new THREE.IcosahedronGeometry(radius, detail);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const l = Math.hypot(x, y, z) || 1;
    const n = noise3(x * freq + seed, y * freq - seed * 0.7, z * freq + seed * 1.3) * 0.65
      + noise3(x * freq * 2.7 + seed, y * freq * 2.7, z * freq * 2.7) * 0.35;
    const k = 1 + amp * n;
    p.setXYZ(i, x * k * squash[0], y * k * squash[1], z * k * squash[2]);
    void l;
  }
  g.deleteAttribute('normal');
  const m = mergeVerticesSimple(g);
  m.computeVertexNormals();
  return m;
}
function mergeVerticesSimple(g) {
  // Icosahedron is non-indexed; weld identical positions so normals are smooth
  const p = g.attributes.position, map = new Map(), pos = [], idx = [];
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(5)},${p.getY(i).toFixed(5)},${p.getZ(i).toFixed(5)}`;
    let id = map.get(k);
    if (id === undefined) { id = pos.length / 3; map.set(k, id); pos.push(p.getX(i), p.getY(i), p.getZ(i)); }
    idx.push(id);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setIndex(idx);
  const uv = []; for (let i = 0; i < pos.length; i += 3) uv.push(pos[i] + pos[i + 2] * 0.7, pos[i + 1]);
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return out;
}

/** Thin vertical plane (for scrolls etc.) w x h, segments, centred, facing +z. */
export function plane(w, h, sx = 1, sy = 1) {
  const g = new THREE.PlaneGeometry(w, h, sx, sy);
  return g;
}

export { mergeGeometries };
