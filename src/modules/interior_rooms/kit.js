// Geometry kit for interior_rooms: procedural primitives with WORLD-SCALE UVs (1 unit = 1 m,
// U along the wood grain) and a Batch that merges everything per material into few draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const _e = new THREE.Euler(), _q = new THREE.Quaternion();
const AX = { x: 0, y: 1, z: 2 };

/** Compose a transform. Rotation order YXZ (yaw, then pitch, then roll). */
export function M(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(V3(x, y, z), _q.clone(), V3(sx, sy, sz));
}
export const I4 = () => new THREE.Matrix4();

// --------------------------------------------------------------------------------- UV helpers
/** Box-project UVs in metres. grain: 'x'|'y'|'z' axis the U coordinate follows on side faces. */
export function projectUV(g, grain = 'x', uo = 0, vo = 0) {
  const p = g.attributes.position, n = g.attributes.normal;
  const uv = new Float32Array(p.count * 2);
  const G = AX[grain];
  for (let i = 0; i < p.count; i++) {
    const c = [p.getX(i), p.getY(i), p.getZ(i)];
    const an = [Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i))];
    const a = an[0] > an[1] ? (an[0] > an[2] ? 0 : 2) : (an[1] > an[2] ? 1 : 2);
    const f = [0, 1, 2].filter((k) => k !== a);
    let u, v;
    if (f.includes(G)) { u = c[G]; v = c[f[0] === G ? f[1] : f[0]]; } else { u = c[f[0]]; v = c[f[1]]; }
    uv[i * 2] = u + uo; uv[i * 2 + 1] = v + vo;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}
/** Scale / offset existing UVs. */
export function scaleUV(g, su = 1, sv = 1, ou = 0, ov = 0, swap = false) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    let u = uv.getX(i) * su + ou, v = uv.getY(i) * sv + ov;
    if (swap) { const t = u; u = v; v = t; }
    uv.setXY(i, u, v);
  }
  return g;
}
/** Map UVs into an atlas rect (u0,v0,u1,v1) from their current 0..1 range. */
export function atlasUV(g, r) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, r[0] + (r[2] - r[0]) * uv.getX(i), r[1] + (r[3] - r[1]) * uv.getY(i));
  return g;
}

// --------------------------------------------------------------------------------- primitives
/** Rounded (eased-edge) box centred at origin. */
export function rbox(w, h, d, o = {}) {
  const r = Math.min(o.r ?? 0.004, Math.min(w, h, d) * 0.49);
  let g;
  if (r <= 0.0005) g = new THREE.BoxGeometry(w, h, d);
  else if ((o.seg ?? 1) > 1) g = new RoundedBoxGeometry(w, h, d, o.seg, r);
  else g = chamferBox(w, h, d, r);
  g.userData.boxLike = [w, h, d];
  return projectUV(g, o.grain || longest(w, h, d), o.uo || 0, o.vo || 0);
}
/**
 * Eased-edge box: 24 vertices / 44 triangles. Each corner has one vertex per adjacent face carrying that
 * face's normal, so the bevel strips and corner triangles shade smoothly like a rounded arris.
 */
export function chamferBox(w, h, d, r) {
  const hx = w / 2, hy = h / 2, hz = d / 2;
  const pos = [], nor = [], idx = [];
  const vid = {};
  const V = (sx, sy, sz, f) => { // corner (sx,sy,sz) in {-1,1}^3, face axis f (0,1,2)
    const k = `${sx}${sy}${sz}${f}`; if (vid[k] !== undefined) return vid[k];
    const p = [sx * (hx - (f === 0 ? 0 : r)), sy * (hy - (f === 1 ? 0 : r)), sz * (hz - (f === 2 ? 0 : r))];
    const n = [f === 0 ? sx : 0, f === 1 ? sy : 0, f === 2 ? sz : 0];
    vid[k] = pos.length / 3; pos.push(...p); nor.push(...n); return vid[k];
  };
  const quad = (a, b, c, e) => { idx.push(a, b, c, a, c, e); };
  // faces (CCW seen from outside)
  quad(V(1, -1, 1, 0), V(1, -1, -1, 0), V(1, 1, -1, 0), V(1, 1, 1, 0));
  quad(V(-1, -1, -1, 0), V(-1, -1, 1, 0), V(-1, 1, 1, 0), V(-1, 1, -1, 0));
  quad(V(-1, 1, 1, 1), V(1, 1, 1, 1), V(1, 1, -1, 1), V(-1, 1, -1, 1));
  quad(V(-1, -1, -1, 1), V(1, -1, -1, 1), V(1, -1, 1, 1), V(-1, -1, 1, 1));
  quad(V(-1, -1, 1, 2), V(1, -1, 1, 2), V(1, 1, 1, 2), V(-1, 1, 1, 2));
  quad(V(1, -1, -1, 2), V(-1, -1, -1, 2), V(-1, 1, -1, 2), V(1, 1, -1, 2));
  // edge strips: for each pair of face axes (a,b) and signs, connect along the third axis c
  const pairs = [[0, 1, 2], [0, 2, 1], [1, 2, 0]];
  const C = (a, sa, b, sb, c, sc) => { const s = [0, 0, 0]; s[a] = sa; s[b] = sb; s[c] = sc; return s; };
  for (const [a, b, c] of pairs) for (const sa of [-1, 1]) for (const sb of [-1, 1]) {
    const p0 = C(a, sa, b, sb, c, -1), p1 = C(a, sa, b, sb, c, 1);
    const A0 = V(...p0, a), A1 = V(...p1, a), B0 = V(...p0, b), B1 = V(...p1, b);
    idx.push(A0, B0, B1, A0, B1, A1);
  }
  // corner triangles
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) idx.push(V(sx, sy, sz, 0), V(sx, sy, sz, 1), V(sx, sy, sz, 2));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  fixWinding(g);
  return g;
}
/** Make every triangle face away from the origin (geometry centred at 0) — robust winding for convex shapes. */
function fixWinding(g) {
  const p = g.attributes.position.array, ix = g.index.array;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const cx = p[a] + p[b] + p[c], cy = p[a + 1] + p[b + 1] + p[c + 1], cz = p[a + 2] + p[b + 2] + p[c + 2];
    if (nx * cx + ny * cy + nz * cz < 0) { const tmp = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = tmp; }
  }
}
const longest = (w, h, d) => (w >= h && w >= d ? 'x' : h >= d ? 'y' : 'z');

/** Box from min/max corners (eased edges). */
export function rboxMM(x0, y0, z0, x1, y1, z1, o = {}) {
  const g = rbox(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), o);
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  g.userData.boxCentre = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  if (o.uvWorld !== false) projectUV(g, o.grain || longest(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0)), o.uo || 0, o.vo || 0);
  return g;
}

/** Cylinder along Y from y0..y1 with radii r0 (bottom), r1 (top). U along Y (grain). */
export function cyl(r0, r1, y0, y1, seg = 12, o = {}) {
  const g = new THREE.CylinderGeometry(r1, r0, y1 - y0, seg, o.hseg || 1, !!o.open);
  g.translate(0, (y0 + y1) / 2, 0);
  const p = g.attributes.position, uv = g.attributes.uv, rr = (r0 + r1) / 2;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i));
    uv.setXY(i, p.getY(i) + (o.uo || 0), a * rr + (o.vo || 0));
  }
  return g;
}

/** Lathe around Y from profile [[r,y],...]. U = y (along), V = arc length around. */
export function lathe(prof, seg = 24, o = {}) {
  const pts = prof.map(([r, y]) => new THREE.Vector2(Math.max(r, 0.00001), y));
  const g = new THREE.LatheGeometry(pts, seg, o.phi0 || 0, o.phiLen || Math.PI * 2);
  const p = g.attributes.position, uv = g.attributes.uv;
  if (o.uvMode === 'unit') { /* keep lathe 0..1 uvs (u around, v along profile) */ } else if (o.uvMode === 'planar') {
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) + (o.uo || 0), p.getZ(i) + (o.vo || 0));
  } else {
    for (let i = 0; i < p.count; i++) {
      const r = Math.hypot(p.getX(i), p.getZ(i)); const a = Math.atan2(p.getZ(i), p.getX(i));
      uv.setXY(i, p.getY(i) + (o.uo || 0), a * Math.max(r, 0.01) + (o.vo || 0));
    }
  }
  g.userData.member = o.member || 'none';   // turned parts: no joint grime along a bounding-box axis
  return g;
}

/**
 * Tube along a polyline/curve with variable radius. pts: [[x,y,z],...] (Catmull-Rom through them).
 * r: number or fn(t 0..1). U = arc length (m, along grain), V = around (m).
 */
export function tube(pts, r = 0.01, o = {}) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => (p.isVector3 ? p : V3(...p))), !!o.closed, 'centripetal', 0.5);
  const segs = o.segs || Math.max(4, Math.ceil(curve.getLength() / (o.step || 0.025)));
  const rad = o.radial || 8;
  const frames = curve.computeFrenetFrames(segs, !!o.closed);
  const L = curve.getLength();
  const rf = typeof r === 'function' ? r : () => r;
  const pos = [], nor = [], uvs = [], idx = [];
  const P = V3(), N = V3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs; curve.getPointAt(t, P);
    const nn = frames.normals[i], bb = frames.binormals[i]; const rr = rf(t);
    for (let j = 0; j <= rad; j++) {
      const a = (j / rad) * Math.PI * 2 + (o.twist || 0);
      N.set(0, 0, 0).addScaledVector(nn, Math.cos(a)).addScaledVector(bb, Math.sin(a)).normalize();
      pos.push(P.x + N.x * rr, P.y + N.y * rr, P.z + N.z * rr); nor.push(N.x, N.y, N.z);
      uvs.push(t * L + (o.uo || 0), (j / rad) * Math.PI * 2 * rr + (o.vo || 0));
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < rad; j++) {
    const a = i * (rad + 1) + j, b = a + rad + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);   // outward winding (matches the analytic normals)
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  if (o.caps) return mergeGeometries([g, ...tubeCaps(curve, rf, rad)].map(ensureIndexed), false);
  return g;
}
function tubeCaps(curve, rf, rad) {
  const out = [];
  for (const t of [0, 1]) {
    const P = curve.getPointAt(t), T = curve.getTangentAt(t).multiplyScalar(t === 0 ? -1 : 1);
    const g = new THREE.CircleGeometry(rf(t), rad);
    const q = new THREE.Quaternion().setFromUnitVectors(V3(0, 0, 1), T);
    g.applyQuaternion(q); g.translate(P.x, P.y, P.z);
    out.push(g);
  }
  return out;
}

/**
 * Sweep a 2D profile (closed loop [[px,py],...] in the side/up plane) along a curve.
 * up: reference up vector (default +Y; use +Z for vertical curves). Caps ends.
 * U = arc length (grain), V = profile perimeter distance.
 */
export function sweep(pts, profile, o = {}) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => (p.isVector3 ? p : V3(...p))), false, 'centripetal', 0.5);
  const segs = o.segs || Math.max(2, Math.ceil(curve.getLength() / (o.step || 0.03)));
  const L = curve.getLength();
  const up = o.up ? V3(...o.up) : V3(0, 1, 0);
  const prof = profile;
  const np = prof.length;
  const per = [0]; for (let k = 1; k <= np; k++) per.push(per[k - 1] + Math.hypot(prof[k % np][0] - prof[k - 1][0], prof[k % np][1] - prof[k - 1][1]));
  const sfn = o.scale || (() => 1);
  const pos = [], uvs = [], idx = [];
  const P = V3(), T = V3(), B = V3(), N = V3();
  const rings = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs; curve.getPointAt(t, P); curve.getTangentAt(t, T);
    B.crossVectors(T, up); if (B.lengthSq() < 1e-8) B.set(1, 0, 0); B.normalize();
    N.crossVectors(B, T).normalize();
    const s = sfn(t); const sx = Array.isArray(s) ? s[0] : s, sy = Array.isArray(s) ? s[1] : s;
    const ring = [];
    for (let k = 0; k <= np; k++) {
      const [px, py] = prof[k % np];
      const q = V3().copy(P).addScaledVector(B, px * sx).addScaledVector(N, py * sy);
      pos.push(q.x, q.y, q.z); uvs.push(t * L + (o.uo || 0), per[k] + (o.vo || 0));
      ring.push(q);
    }
    rings.push(ring);
  }
  const W = np + 1;
  for (let i = 0; i < segs; i++) for (let k = 0; k < np; k++) {
    const a = i * W + k, b = a + W;
    idx.push(a, b, a + 1, b, b + 1, a + 1);   // outward winding
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g = g.toNonIndexed(); g.computeVertexNormals();
  if (o.caps !== false) {
    const caps = [];
    for (const end of [0, segs]) {
      const ring = rings[end].slice(0, np);
      const c = ring.reduce((a, q) => a.add(q), V3()).multiplyScalar(1 / np);
      const cp = [], cu = [];
      for (let k = 0; k < np; k++) {
        const a = ring[k], b = ring[(k + 1) % np];
        if (end === 0) { cp.push(c.x, c.y, c.z, a.x, a.y, a.z, b.x, b.y, b.z); cu.push(0, 0, prof[k][0], prof[k][1], prof[(k + 1) % np][0], prof[(k + 1) % np][1]); }
        else { cp.push(c.x, c.y, c.z, b.x, b.y, b.z, a.x, a.y, a.z); cu.push(0, 0, prof[(k + 1) % np][0], prof[(k + 1) % np][1], prof[k][0], prof[k][1]); }
      }
      const cg = new THREE.BufferGeometry();
      cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
      cg.setAttribute('uv', new THREE.Float32BufferAttribute(cu, 2));
      cg.computeVertexNormals(); caps.push(cg);
    }
    g = mergeGeometries([g, ...caps], false);
  }
  return g;
}
/** Rounded-rectangle profile (closed loop) of size w x h, corner radius r. */
export function rrectProfile(w, h, r = 0.004, n = 3) {
  r = Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4);
  const out = []; const cx = w / 2 - r, cy = h / 2 - r;
  const corners = [[cx, cy, 0], [-cx, cy, Math.PI / 2], [-cx, -cy, Math.PI], [cx, -cy, Math.PI * 1.5]];
  for (const [x, y, a0] of corners) for (let i = 0; i <= n; i++) { const a = a0 + (i / n) * Math.PI / 2; out.push([x + Math.cos(a) * r, y + Math.sin(a) * r]); }
  return out;
}

/**
 * Loft between rounded-rectangle sections stacked along Y (legs with 马蹄足, cabriole 三弯腿...).
 * secs: [{y, w, d, x=0, z=0, r}] bottom->top. Caps top & bottom. U = y (grain).
 */
export function loft(secs, o = {}) {
  const n = o.n || 3;
  const rings = secs.map((s) => rrectProfile(s.w, s.d, s.r ?? 0.006, n).map(([px, pz]) => [px + (s.x || 0), s.y, pz + (s.z || 0)]));
  const np = rings[0].length;
  const pos = [], uvs = [], idx = [];
  const per = [0]; const r0 = rings[0];
  for (let k = 1; k <= np; k++) per.push(per[k - 1] + Math.hypot(r0[k % np][0] - r0[k - 1][0], r0[k % np][2] - r0[k - 1][2]));
  rings.forEach((ring) => { for (let k = 0; k <= np; k++) { const p = ring[k % np]; pos.push(p[0], p[1], p[2]); uvs.push(p[1] + (o.uo || 0), per[k] + (o.vo || 0)); } });
  const W = np + 1;
  for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < np; k++) {
    const a = i * W + k, b = a + W;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const caps = [];
  for (const [ri, up] of [[0, false], [rings.length - 1, true]]) {
    const ring = rings[ri]; const c = ring.reduce((a, p) => [a[0] + p[0] / np, a[1] + p[1] / np, a[2] + p[2] / np], [0, 0, 0]);
    const cp = [], cu = [];
    for (let k = 0; k < np; k++) {
      const a = ring[k], b = ring[(k + 1) % np];
      if (up) cp.push(...c, ...b, ...a); else cp.push(...c, ...a, ...b);
      cu.push(c[0], c[2], b[0], b[2], a[0], a[2]);
    }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
    cg.setAttribute('uv', new THREE.Float32BufferAttribute(cu, 2));
    cg.computeVertexNormals(); caps.push(cg);
  }
  return mergeGeometries([g, ...caps].map(ensureIndexed), false);
}

/** Extrude a 2D shape (THREE.Shape or [[x,y]...]) along +Z by depth, centred on z. Small bevel. */
export function extrude(shape, depth, o = {}) {
  const sh = Array.isArray(shape) ? new THREE.Shape(shape.map(([x, y]) => new THREE.Vector2(x, y))) : shape;
  const bev = o.bevel ?? Math.min(0.003, depth * 0.3);
  const g = new THREE.ExtrudeGeometry(sh, {
    depth: Math.max(depth - bev * 2, 0.0005), bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev * 0.9,
    bevelSegments: o.bevelSegments ?? 1, curveSegments: o.curveSegments ?? 10,
  });
  g.translate(0, 0, -depth / 2 + bev);
  if (o.grain) projectUV(g, o.grain, o.uo || 0, o.vo || 0);
  return g;
}

/** Flat plane in XZ (facing +Y) of size w x d, UV 0..1 (or metres if o.metres). */
export function plane(w, d, o = {}) {
  const g = new THREE.PlaneGeometry(w, d, o.sx || 1, o.sz || 1);
  g.rotateX(-Math.PI / 2);
  if (o.metres) scaleUV(g, w, d);
  return g;
}

// --------------------------------------------------------------------------------- batching
export function ensureIndexed(g) {
  if (!g.index) { const n = g.attributes.position.count; const a = new (n > 65535 ? Uint32Array : Uint16Array)(n); for (let i = 0; i < n; i++) a[i] = i; g.setIndex(new THREE.BufferAttribute(a, 1)); }
  return g;
}
function normalize(g, color) {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  const n = g.attributes.position.count; const c = new Float32Array(n * 3);
  const r = color ? color.r : 1, gg = color ? color.g : 1, b = color ? color.b : 1;
  for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = gg; c[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.morphAttributes = {};
  ensureIndexed(g);
  sanitize(g);
  g.clearGroups();
  return g;
}
/** Drop zero-area triangles and repair zero/NaN normals (they turn into NaN pixels that bloom spreads). */
function sanitize(g) {
  const p = g.attributes.position.array, nrm = g.attributes.normal, ix = g.index.array;
  const out = new Uint32Array(ix.length); let k = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const area2 = cx * cx + cy * cy + cz * cz;
    if (!(area2 > 1e-18)) continue;               // also rejects NaN
    out[k++] = ix[t]; out[k++] = ix[t + 1]; out[k++] = ix[t + 2];
  }
  g.setIndex(new THREE.BufferAttribute(out.slice(0, k), 1));
  const n = nrm.array;
  for (let i = 0; i < n.length; i += 3) {
    const l = n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2];
    if (!(l > 1e-12)) { n[i] = 0; n[i + 1] = 1; n[i + 2] = 0; }
  }
}

/** A vertex-colour tint of a shared base material (merges many tiny parts into one draw call). */
export function tint(base, hex) { return { isTint: true, base, color: new THREE.Color(hex), transparent: !!base.transparent, name: base.name }; }

/** Append a back-facing copy (reversed winding, negated normals): double-sided cloth/paper on a FrontSide material
 *  (one shader program fewer than side: DoubleSide). */
function addBackFaces(g) {
  const n = g.attributes.position.count;
  const out = new THREE.BufferGeometry();
  for (const k of Object.keys(g.attributes)) {
    const a = g.attributes[k]; const arr = new Float32Array(a.count * a.itemSize * 2);
    arr.set(a.array); arr.set(a.array, a.array.length);
    if (k === 'normal') for (let i = a.array.length; i < arr.length; i++) arr[i] = -arr[i];
    out.setAttribute(k, new THREE.BufferAttribute(arr, a.itemSize));
  }
  const ix = g.index.array, oi = new Uint32Array(ix.length * 2); oi.set(ix);
  for (let t = 0; t < ix.length; t += 3) { oi[ix.length + t] = ix[t] + n; oi[ix.length + t + 1] = ix[t + 2] + n; oi[ix.length + t + 2] = ix[t + 1] + n; }
  out.setIndex(new THREE.BufferAttribute(oi, 1));
  return out;
}

/**
 * r3b de-perfection: one continuous, low-frequency displacement field over the whole room (sum of plane waves,
 * wavelengths 0.3-1.7 m, ~1.5-2.5 mm). Applied to every part AFTER placement, so parts that touch keep touching
 * (joints stay closed, props stay on their tops) while no long member, top or rail is CG-straight / flat any more.
 * Vertical displacement fades out within 8 cm of the floor (feet stay down). Normals follow the field's Jacobian
 * (first order), so the slight cupping / twist shows in reflections.
 */
export function makeWarp(seed = 1, amp = 1) {
  let s = seed >>> 0 || 1; const r = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100003) / 100003; };
  const waves = [];
  for (let c = 0; c < 3; c++) for (let k = 0; k < 4; k++) {
    const lam = k < 3 ? 0.7 + r() * 1.0 : 0.28 + r() * 0.14;           // three long waves + one short ripple per axis
    const th = r() * Math.PI * 2, ph = (r() - 0.5) * 1.6;               // direction (mostly horizontal, some vertical)
    const d = [Math.cos(th) * Math.cos(ph), Math.sin(ph), Math.sin(th) * Math.cos(ph)];
    const kk = Math.PI * 2 / lam;
    const a = amp * (k < 3 ? 0.00085 : 0.0004) * (c === 1 ? 0.8 : 1);
    waves.push({ c, kx: d[0] * kk, ky: d[1] * kk, kz: d[2] * kk, p: r() * Math.PI * 2, a });
  }
  return { waves, floorY: 0 };
}
function warpGeo(g, W) {
  const p = g.attributes.position, n = g.attributes.normal;
  const D = [0, 0, 0], J = [0, 0, 0, 0, 0, 0, 0, 0, 0];   // J[c*3+i] = dD_c / dx_i
  for (let v = 0; v < p.count; v++) {
    const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    D[0] = D[1] = D[2] = 0; J.fill(0);
    for (const w of W.waves) {
      const t = w.kx * x + w.ky * y + w.kz * z + w.p;
      D[w.c] += w.a * Math.sin(t);
      const cc = w.a * Math.cos(t);
      J[w.c * 3] += cc * w.kx; J[w.c * 3 + 1] += cc * w.ky; J[w.c * 3 + 2] += cc * w.kz;
    }
    // vertical part fades to zero at the floor (f(y) = smoothstep(0, 0.08, y - floor)); d(f*Dy)/dy gains Dy*f'
    const h = (y - W.floorY) / 0.08, f = h <= 0 ? 0 : h >= 1 ? 1 : h * h * (3 - 2 * h), fp = h <= 0 || h >= 1 ? 0 : 6 * h * (1 - h) / 0.08;
    J[3] = J[3] * f; J[5] = J[5] * f; J[4] = J[4] * f + D[1] * fp; D[1] *= f;
    p.setXYZ(v, x + D[0], y + D[1], z + D[2]);
    if (n) {   // n' ~ (I - J^T) n
      const nx = n.getX(v), ny = n.getY(v), nz = n.getZ(v);
      let ax = nx - (J[0] * nx + J[3] * ny + J[6] * nz), ay = ny - (J[1] * nx + J[4] * ny + J[7] * nz), az = nz - (J[2] * nx + J[5] * ny + J[8] * nz);
      const l = Math.hypot(ax, ay, az) || 1; n.setXYZ(v, ax / l, ay / l, az / l);
    }
  }
  p.needsUpdate = true; if (n) n.needsUpdate = true;
}

const _bb = new THREE.Box3();
let _mh = 0x2545f491;
/** deterministic per-member hash 0..1 (xorshift; same sequence every build) */
function memberHash() { _mh ^= _mh << 13; _mh ^= _mh >>> 17; _mh ^= _mh << 5; return ((_mh >>> 0) % 10007) / 10007; }
/**
 * Wood "member" attributes written into the colour attribute (decoded by the wood wear shader patch, see
 * interior_rooms/wear.js): R = position along the member's long axis (0..1), G = member length / 4 m,
 * B = hand-wear amount. Computed in the piece's local space, before placement.
 */
function memberAttr(g, src, flags, isMember = true) {
  const p = g.attributes.position, c = g.attributes.color;
  const mode = !isMember ? 'none' : src.userData?.member ?? (/Torus|Sphere|Circle|Icosahedron/.test(src.type || '') ? 'none' : 'auto');
  let ax = -1, lo = 0, len = 0;
  if (mode !== 'none') {
    _bb.setFromBufferAttribute(p);
    const s = [_bb.max.x - _bb.min.x, _bb.max.y - _bb.min.y, _bb.max.z - _bb.min.z];
    ax = mode === 'x' ? 0 : mode === 'y' ? 1 : mode === 'z' ? 2 : (s[0] >= s[1] && s[0] >= s[2] ? 0 : s[1] >= s[2] ? 1 : 2);
    lo = [_bb.min.x, _bb.min.y, _bb.min.z][ax]; len = s[ax];
  }
  const wear = flags?.wear; const wf = typeof wear === 'function' ? wear : null; const wv = typeof wear === 'number' ? wear : 0;
  const v = new THREE.Vector3();
  // G = member length / 4 m in 1 mm steps + a per-member hash in the sub-step digits (decoded in wear.js)
  const G = ((ax < 0 ? 0 : Math.floor(Math.min(len, 4) / 4 * 1000)) + 0.1 + 0.8 * memberHash()) / 1000;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const r = ax < 0 || len < 1e-4 ? 0.5 : (v.getComponent(ax) - lo) / len;
    c.setXYZ(i, r, G, wf ? Math.min(1, Math.max(0, wf(v))) : wv);
  }
}

/**
 * Collects geometry per (material, flags) and merges into one mesh each on build().
 * sub(matrix) returns a view whose add() pre-multiplies a placement matrix.
 * Shadows: visible meshes never cast (they would otherwise cost a draw each in the per-frame sun shadow pass);
 * every casting part is also merged, exactly, into one shadow proxy per `proxyTag` that is drawn ONLY into
 * point-light cube shadows (static, rendered when the lamps switch on) and skipped in every other pass.
 * Materials flagged userData.irDS get back faces appended; userData.irWood ones get member/wear attributes.
 */
export class Batch {
  constructor(name = 'batch') { this.name = name; this.map = new Map(); this.base = new THREE.Matrix4(); this.root = this; this.tris = 0; this.proxies = {}; this.proxyTag = 'main'; this.proxyMaterial = null; }
  sub(m) { const s = Object.create(Batch.prototype); s.root = this.root; s.base = this.base.clone().multiply(m); s.name = this.name; return s; }
  /** add(geometry, material|tint, localMatrix?, flags?) flags: {noCast, noAO, wear: number|fn(localPos)} */
  add(g, mat, m, flags) {
    if (!g || !mat) return;
    let color = null;
    if (mat.isTint) { color = mat.color; mat = mat.base; }
    let geo = normalize(g, color);
    if (mat.userData.irWood) memberAttr(geo, g, flags, mat.userData.irMember !== false);
    const mm = m ? this.base.clone().multiply(m) : this.base;
    geo.applyMatrix4(mm);
    if (mm.determinant() < 0) { const ix = geo.index.array; for (let i = 0; i < ix.length; i += 3) { const t = ix[i]; ix[i] = ix[i + 2]; ix[i + 2] = t; } }
    if (this.root.warp && !(flags && flags.noWarp)) warpGeo(geo, this.root.warp);
    const key = mat.uuid + (flags && flags.noAO ? '|noAO' : '');
    const R = this.root;
    let e = R.map.get(key);
    if (!e) { e = { mat, flags: { noAO: !!(flags && flags.noAO) }, list: [] }; R.map.set(key, e); }
    if (!(flags && flags.noCast) && !mat.transparent && !mat.alphaToCoverage) {
      // full attribute set (shared arrays) so the proxy compiles to the very same program as its material's meshes
      const pg = new THREE.BufferGeometry();
      for (const k of ['position', 'normal', 'uv', 'color']) pg.setAttribute(k, geo.attributes[k]);
      pg.setIndex(geo.index);
      (R.proxies[R.proxyTag] ||= []).push(pg);
    }
    if (mat.userData.irDS) geo = addBackFaces(geo);
    e.list.push(geo);
  }
  /** Merge and add the meshes. r5: `yieldFn` (ctx.yield) is awaited whenever ~60 ms of merging have run, so the
   *  build never holds the main thread in one long task (CONTRACT 11.9). */
  async build(parent, yieldFn = null) {
    const meshes = [];
    let t0 = performance.now();
    const slice = async () => { if (yieldFn && performance.now() - t0 > 60) { await yieldFn(); t0 = performance.now(); } };
    for (const e of this.map.values()) {
      await slice();
      if (!e.list.length) continue;
      const merged = e.list.length === 1 ? e.list[0] : mergeGeometries(e.list, false);
      if (!merged) { console.warn('[interior_rooms] merge failed for', e.mat.name); continue; }
      merged.computeBoundingSphere(); merged.computeBoundingBox();
      const mesh = new THREE.Mesh(merged, e.mat);
      mesh.name = this.name + ':' + (e.mat.name || 'mat');
      mesh.userData.noCastShadow = true;
      if (e.flags.noAO) mesh.userData.noAO = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      parent.add(mesh); meshes.push(mesh);
      this.tris += merged.index ? merged.index.count / 3 : merged.attributes.position.count / 3;
    }
    for (const [tag, list] of Object.entries(this.proxies)) {
      await slice();
      const merged = mergeGeometries(list, false); if (!merged) continue;
      merged.computeBoundingSphere();
      const pm = new THREE.Mesh(merged, this.proxyMaterial);
      pm.name = this.name + ':shadowProxy:' + tag;
      Object.assign(pm.userData, { noRainOcc: true, noReflect: true, castShadow: true, irProxy: true });
      // Draw into point-light cube shadows only: an out-of-range draw start makes three skip the draw call
      // in the beauty, prepass and reflection passes and in the directional (sun) shadow.
      const skip = () => merged.setDrawRange(1e9, 0), draw = () => merged.setDrawRange(0, Infinity);
      pm.onBeforeRender = skip;
      pm.onBeforeShadow = (r, o, cam, shadowCam) => (shadowCam && shadowCam.isPerspectiveCamera ? draw() : skip());
      skip();
      pm.matrixAutoUpdate = false; pm.updateMatrix();
      parent.add(pm); meshes.push(pm);
      this.shadowTris = (this.shadowTris || 0) + merged.index.count / 3;
    }
    for (const e of this.map.values()) if (e.list.length > 1) e.list.forEach((g) => g.dispose());
    this.map.clear(); this.proxies = {};
    return meshes;
  }
}

// --------------------------------------------------------------------------------- misc
/** Deterministic jitter helper. */
export const jit = (r, a) => (r() * 2 - 1) * a;
export { V3 };
