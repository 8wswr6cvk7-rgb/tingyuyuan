// hall_frame — geometry toolkit (metric UVs, vertex colours, merge buckets).
// All generators return NON-INDEXED BufferGeometry with position / normal / uv / color,
// so anything can be merged with anything (mergeGeometries needs identical layouts).
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const V3 = THREE.Vector3;
export const UP = new V3(0, 1, 0);

// ------------------------------------------------------------------ normalisation
export function finish(g, color = [1, 1, 1]) {
  if (!g.attributes.normal) g.computeVertexNormals();
  let ng = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(ng.attributes)) if (!['position', 'normal', 'uv', 'color', 'aLoc'].includes(k)) ng.deleteAttribute(k);
  const n = ng.attributes.position.count;
  if (!ng.attributes.uv) ng.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!ng.attributes.aLoc) { const a = new Float32Array(n * 2); for (let i = 0; i < n; i++) a[i * 2] = 0.5; ng.setAttribute('aLoc', new THREE.BufferAttribute(a, 2)); }
  if (!ng.attributes.color) {
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = color[0]; c[i * 3 + 1] = color[1]; c[i * 3 + 2] = color[2]; }
    ng.setAttribute('color', new THREE.BufferAttribute(c, 3));
  }
  ng.clearGroups();
  return ng;
}
/** multiply vertex colours by fn(x,y,z) -> [r,g,b] or scalar */
export function shade(g, fn) {
  const p = g.attributes.position, c = g.attributes.color;
  for (let i = 0; i < p.count; i++) {
    const k = fn(p.getX(i), p.getY(i), p.getZ(i));
    if (typeof k === 'number') { c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k); }
    else c.setXYZ(i, c.getX(i) * k[0], c.getY(i) * k[1], c.getZ(i) * k[2]);
  }
  c.needsUpdate = true;
  return g;
}
export function tint(g, rgb) { return shade(g, () => rgb); }
/** offset UVs (so repeated members don't share identical grain) */
export function uvShift(g, du, dv) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + du, uv.getY(i) + dv);
  return g;
}

// ------------------------------------------------------------------ sections
/**
 * Rounded rectangle, CCW, centred. opts: bulge (琴面 convex sides), dig (挖底 raised bottom middle),
 * crown (raised top middle), sideSeg (points on each long side)
 */
export function roundRect(w, h, r = 0.01, seg = 3, opts = {}) {
  r = Math.max(0.0005, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4));
  const bulge = opts.bulge || 0, dig = opts.dig || 0, crown = opts.crown || 0, ss = opts.sideSeg ?? (bulge ? 4 : 0);
  const hs = opts.topSeg ?? ((dig || crown) ? 4 : 0);
  const pts = [];
  const corner = (cx, cy, a0) => { for (let i = 0; i <= seg; i++) { const a = a0 + (i / seg) * Math.PI / 2; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
  // top-right corner (0..90deg), top side, top-left, left side, bottom-left, bottom side, bottom-right, right side
  corner(w / 2 - r, h / 2 - r, 0);
  for (let i = 1; i <= hs; i++) { const t = i / (hs + 1); const x = (w / 2 - r) * (1 - 2 * t); const k = 1 - (x / (w / 2)) ** 2; pts.push([x, h / 2 + crown * k]); }
  corner(-w / 2 + r, h / 2 - r, Math.PI / 2);
  for (let i = 1; i <= ss; i++) { const t = i / (ss + 1); const y = (h / 2 - r) * (1 - 2 * t); const k = 1 - (y / (h / 2)) ** 2; pts.push([-w / 2 - bulge * k, y]); }
  corner(-w / 2 + r, -h / 2 + r, Math.PI);
  for (let i = 1; i <= hs; i++) { const t = i / (hs + 1); const x = -(w / 2 - r) * (1 - 2 * t); const k = 1 - (x / (w / 2)) ** 2; pts.push([x, -h / 2 + dig * k]); }
  corner(w / 2 - r, -h / 2 + r, 1.5 * Math.PI);
  for (let i = 1; i <= ss; i++) { const t = i / (ss + 1); const y = -(h / 2 - r) * (1 - 2 * t); const k = 1 - (y / (h / 2)) ** 2; pts.push([w / 2 + bulge * k, y]); }
  return pts;
}
/** 荷包椽 rafter section: flat top, half-elliptic belly. CCW, origin at section centre. */
export function rafterSection(w = 0.075, d = 0.05, n = 8) {
  const pts = [];
  const top = d / 2, mid = d / 2 - d * 0.42;
  pts.push([w / 2 - 0.004, top], [-w / 2 + 0.004, top], [-w / 2, top - 0.004]);
  for (let i = 0; i <= n; i++) { const a = Math.PI + (i / n) * Math.PI; pts.push([(w / 2) * Math.cos(a), mid + (mid + d / 2) * Math.sin(a)]); }
  pts.push([w / 2, top - 0.004]);
  return pts;
}

// ------------------------------------------------------------------ loft
/**
 * stations: [{ c: Vector3 centre, ax: Vector3, ay: Vector3, pts: [[x,y],...] CCW }]; ax × ay must point along the path.
 * opts: { caps: [start,end], u0, v0, flatCaps }
 */
export function loft(stations, opts = {}) {
  const n = stations[0].pts.length, m = stations.length;
  const pos = [], uv = [], idx = [];
  let u = opts.u0 || 0;
  for (let j = 0; j < m; j++) {
    const s = stations[j];
    if (j > 0) u += s.c.distanceTo(stations[j - 1].c);
    let v = opts.v0 || 0;
    for (let i = 0; i <= n; i++) {
      const p = s.pts[i % n];
      if (i > 0) { const q = s.pts[i - 1]; v += Math.hypot(p[0] - q[0], p[1] - q[1]); }
      pos.push(s.c.x + s.ax.x * p[0] + s.ay.x * p[1], s.c.y + s.ax.y * p[0] + s.ay.y * p[1], s.c.z + s.ax.z * p[0] + s.ay.z * p[1]);
      uv.push(u, v);
    }
  }
  for (let j = 0; j < m - 1; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i, b = a + 1, c = a + (n + 1), d = c + 1;
    idx.push(a, b, c, c, b, d);
  }
  const side = new THREE.BufferGeometry();
  side.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  side.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  side.setIndex(idx);
  side.computeVertexNormals();
  const parts = [finish(side)];
  const caps = opts.caps ?? [true, true];
  const cap = (s, flip) => {
    let cx = 0, cy = 0; for (const p of s.pts) { cx += p[0]; cy += p[1]; } cx /= n; cy /= n;
    const P = [], U = [];
    const w = (x, y) => { P.push(s.c.x + s.ax.x * x + s.ay.x * y, s.c.y + s.ax.y * x + s.ay.y * y, s.c.z + s.ax.z * x + s.ay.z * y); U.push(x, y); };
    for (let i = 0; i < n; i++) {
      const p = s.pts[i], q = s.pts[(i + 1) % n];
      if (flip) { w(cx, cy); w(q[0], q[1]); w(p[0], p[1]); } else { w(cx, cy); w(p[0], p[1]); w(q[0], q[1]); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    g.computeVertexNormals();
    parts.push(finish(g));
  };
  if (caps[0]) cap(stations[0], true);
  if (caps[1]) cap(stations[m - 1], false);
  return parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
}

/** section frame for a direction: ay ~ up-ish (or given), ax = ay × dir */
export function frameFor(dir, upHint = UP) {
  const d = dir.clone().normalize();
  let ay = upHint.clone().sub(d.clone().multiplyScalar(upHint.dot(d)));
  if (ay.lengthSq() < 1e-8) { ay = new V3(1, 0, 0).sub(d.clone().multiplyScalar(d.x)); }
  ay.normalize();
  const ax = new V3().crossVectors(ay, d).normalize();
  return { ax, ay, d };
}

/** Straight member A->B with constant section pts (CCW in (ax,ay)). */
export function member(A, B, pts, upHint = UP, opts = {}) {
  const d = new V3().subVectors(B, A);
  const { ax, ay } = frameFor(d, upHint);
  return loft([{ c: A.clone(), ax, ay, pts }, { c: B.clone(), ax, ay, pts }], opts);
}
/** chamfered box member between two points: w across (ax), h (ay), corner radius r */
export function beam(A, B, w, h, r = 0.012, upHint = UP, opts = {}) {
  return member(A, B, roundRect(w, h, r, 2), upHint, opts);
}
/** axis-aligned chamfered box from min/max */
export function boxMM(x0, y0, z0, x1, y1, z1, r = 0.01, along = 'x') {
  if (x0 > x1) [x0, x1] = [x1, x0];
  if (y0 > y1) [y0, y1] = [y1, y0];
  if (z0 > z1) [z0, z1] = [z1, z0];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  if (along === 'x') return beam(new V3(x0, cy, cz), new V3(x1, cy, cz), z1 - z0, y1 - y0, r);
  if (along === 'z') return beam(new V3(cx, cy, z0), new V3(cx, cy, z1), x1 - x0, y1 - y0, r);
  // along y: section in x (ax) / z; use upHint z
  return beam(new V3(cx, y0, cz), new V3(cx, y1, cz), x1 - x0, z1 - z0, r, new V3(0, 0, 1));
}

// ------------------------------------------------------------------ lathe
/** profile: [[r, y], ...] bottom->top. u = along profile (m), v = around (m at r=vR). */
export function lathe(profile, segs = 24, opts = {}) {
  const pos = [], uv = [], idx = [];
  const n = profile.length;
  const vR = opts.vR ?? Math.max(...profile.map((p) => p[0]));
  const ox = opts.x || 0, oy = opts.y || 0, oz = opts.z || 0;
  const wob = opts.wobble || null;   // fn(angle, y) -> radial multiplier
  let u = opts.u0 || 0;
  for (let k = 0; k < n; k++) {
    if (k > 0) u += Math.hypot(profile[k][0] - profile[k - 1][0], profile[k][1] - profile[k - 1][1]);
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      let r = profile[k][0];
      if (wob) r *= wob(a, profile[k][1]);
      pos.push(ox + r * Math.sin(a), oy + profile[k][1], oz + r * Math.cos(a));
      uv.push(u, (opts.v0 || 0) + a * vR);
    }
  }
  for (let k = 0; k < n - 1; k++) for (let i = 0; i < segs; i++) {
    const a = k * (segs + 1) + i, b = a + 1, c = a + segs + 1, d = c + 1;
    idx.push(a, b, c, c, b, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const parts = [finish(g)];
  if (opts.capTop) {
    const top = profile[n - 1];
    const cg = new THREE.CircleGeometry(top[0], segs); cg.rotateX(-Math.PI / 2); cg.translate(ox, oy + top[1], oz);
    parts.push(finish(cg));
  }
  if (opts.capBottom) {
    const b = profile[0];
    const cg = new THREE.CircleGeometry(b[0], segs); cg.rotateX(Math.PI / 2); cg.translate(ox, oy + b[1], oz);
    parts.push(finish(cg));
  }
  return parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
}

// ------------------------------------------------------------------ extrusions
/**
 * Extrude a 2D outline (THREE.Shape or [[a,b],...]) with soft bevels, then place it.
 * plane: 'zy' (shape a->z, b->y, extruded along x), 'xy' (a->x, b->y, along z), 'xz' (a->x, b->z, along y)
 * at: [x,y,z] offset of shape origin; thick: total thickness (centred on the plane coordinate).
 */
export function extrude(shape, thick, plane = 'zy', at = [0, 0, 0], opts = {}) {
  const sh = Array.isArray(shape) ? new THREE.Shape(shape.map((p) => new THREE.Vector2(p[0], p[1]))) : shape;
  const bev = Math.min(opts.bevel ?? 0.006, thick * 0.3);
  const g = new THREE.ExtrudeGeometry(sh, {
    depth: Math.max(1e-4, thick - 2 * bev), bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev, bevelOffset: -bev,
    bevelSegments: opts.bevelSegments ?? 2, curveSegments: opts.curveSegments ?? 10, steps: 1,
  });
  g.translate(0, 0, -thick / 2 + bev);
  // remap UVs to metric (shape coords) — ExtrudeGeometry's default already uses shape x/y on caps
  if (plane === 'zy') g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1)); // (a,b,c)->(c,b,a): x=c, y=b, z=a
  else if (plane === 'xz') g.applyMatrix4(new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1)); // a->x, b->z, extruded along -y (centred)
  g.translate(at[0], at[1], at[2]);
  // a reflection (zy) flips winding: fix by recomputing with flipped index order
  let out = g.index ? g.toNonIndexed() : g;
  out.deleteAttribute('normal');
  if (plane === 'zy') flipWinding(out);
  out = creased(out, opts.crease ?? 0.85);
  return finish(out);
}
/** toCreasedNormals hashes positions at 1e-2 units: work in centimetres so mm details survive. */
export function creased(g, angle = 0.85) {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.scale(100, 100, 100);
  const out = toCreasedNormals(ng, angle);
  out.scale(0.01, 0.01, 0.01);
  return out;
}
export function flipWinding(g) {
  const keys = Object.keys(g.attributes);
  for (const k of keys) {
    const a = g.attributes[k], s = a.itemSize, arr = a.array;
    for (let i = 0; i < a.count; i += 3) {
      for (let j = 0; j < s; j++) { const t = arr[(i + 1) * s + j]; arr[(i + 1) * s + j] = arr[(i + 2) * s + j]; arr[(i + 2) * s + j] = t; }
    }
    a.needsUpdate = true;
  }
  return g;
}

// ------------------------------------------------------------------ planar panels
/**
 * Flat polygon panel (with holes) on an axis plane, metric UVs.
 * axis 'x': polygon in (z,y) at x=c, normal sign s (+1 => +x). axis 'z': polygon in (x,y) at z=c. axis 'y': polygon (x,z) at y=c.
 */
export function panel(outline, holes, axis, c, s, uvOff = [0, 0]) {
  const contour = outline.map((p) => new THREE.Vector2(p[0], p[1]));
  const hs = (holes || []).map((h) => h.map((p) => new THREE.Vector2(p[0], p[1])));
  // triangulateShape wants CW/CCW consistency; ensure contour CCW and holes CW
  if (THREE.ShapeUtils.isClockWise(contour)) contour.reverse();
  for (const h of hs) if (!THREE.ShapeUtils.isClockWise(h)) h.reverse();
  const tris = THREE.ShapeUtils.triangulateShape(contour, hs);
  const all = contour.concat(...hs);
  const pos = [], uv = [];
  const put = (p) => {
    if (axis === 'x') pos.push(c, p.y, p.x);
    else if (axis === 'z') pos.push(p.x, p.y, c);
    else pos.push(p.x, c, p.y);
    uv.push(p.x + uvOff[0], p.y + uvOff[1]);
  };
  for (const t of tris) {
    const a = all[t[0]], b = all[t[1]], d = all[t[2]];
    put(a); put(b); put(d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  // orient
  const n = g.attributes.normal;
  const want = axis === 'x' ? [s, 0, 0] : axis === 'z' ? [0, 0, s] : [0, s, 0];
  if (n.count && n.getX(0) * want[0] + n.getY(0) * want[1] + n.getZ(0) * want[2] < 0) { flipWinding(g); g.computeVertexNormals(); }
  return finish(g);
}
/** quad strip between two polylines A[i], B[i] (Vector3), uv u along, v across. */
export function strip(A, B, opts = {}) {
  const pos = [], uv = [], idx = [];
  let u = 0;
  for (let i = 0; i < A.length; i++) {
    if (i > 0) u += A[i].distanceTo(A[i - 1]);
    const w = A[i].distanceTo(B[i]);
    pos.push(A[i].x, A[i].y, A[i].z, B[i].x, B[i].y, B[i].z);
    uv.push(u + (opts.u0 || 0), opts.v0 || 0, u + (opts.u0 || 0), (opts.v0 || 0) + w);
  }
  for (let i = 0; i < A.length - 1; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  if (opts.flip) { const ng = g.toNonIndexed(); flipWinding(ng); ng.computeVertexNormals(); return finish(ng); }
  return finish(g);
}
/** grid surface: fn(i/(nu), j/(nv)) -> {p:Vector3, u, v}; normals smooth. */
export function grid(nu, nv, fn, flip = false) {
  const pos = [], uv = [], idx = [], col = [], loc = [];
  let hasC = false, hasL = false;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const r = fn(i / nu, j / nv, i, j);
    pos.push(r.p.x, r.p.y, r.p.z); uv.push(r.u, r.v);
    if (r.c) { hasC = true; col.push(r.c[0], r.c[1], r.c[2]); } else col.push(1, 1, 1);
    if (r.l) { hasL = true; loc.push(r.l[0], r.l[1]); } else loc.push(0.5, 0);   // r5: optional per-vertex aLoc
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    if (flip) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, c, b, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (hasC) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  if (hasL) g.setAttribute('aLoc', new THREE.Float32BufferAttribute(loc, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return finish(g);
}
/** thick polyline (2D) -> closed polygon; half-width w(t) */
export function bandPolygon(cl, w) {
  const L = [], Rr = [];
  for (let i = 0; i < cl.length; i++) {
    const a = cl[Math.max(0, i - 1)], b = cl[Math.min(cl.length - 1, i + 1)];
    let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    const hw = typeof w === 'function' ? w(i / (cl.length - 1)) : w;
    L.push([cl[i][0] - ty * hw, cl[i][1] + tx * hw]); Rr.push([cl[i][0] + ty * hw, cl[i][1] - tx * hw]);
  }
  return Rr.concat(L.reverse());
}

// ------------------------------------------------------------------ buckets
export class Buckets {
  constructor() { this.map = new Map(); }
  add(key, g) {
    if (!g) return;
    if (Array.isArray(g)) { for (const x of g) this.add(key, x); return; }
    let a = this.map.get(key); if (!a) { a = []; this.map.set(key, a); }
    a.push(g);
  }
  merged(key) {
    const a = this.map.get(key); if (!a || !a.length) return null;
    const m = mergeGeometries(a, false);
    a.forEach((g) => g.dispose());
    m.computeBoundingSphere(); m.computeBoundingBox();
    return m;
  }
  keys() { return [...this.map.keys()]; }
}

export function applyMatrix(g, m) { g.applyMatrix4(m); return g; }
export const mat4 = () => new THREE.Matrix4();

// ------------------------------------------------------------------ tessellated wall panels (vertex-colour weathering)
/**
 * Like panel(), but tessellated in vertical columns (width da) with nRows rows per column, so per-vertex colour
 * can carry rain streaks, algae bands and patches. colFn(a, b) -> [r,g,b] multiplier (a, b = panel coordinates).
 * Regions: even-odd rule over outline + holes. Columns share edges exactly (no T-junctions).
 */
export function scanPanel(outline, holes, axis, c, s, colFn, opts = {}) {
  const da = opts.da ?? 0.035, nRows = opts.rows ?? 60;
  const polys = [outline, ...(holes || [])];
  const edges = [];
  for (const p of polys) for (let i = 0; i < p.length; i++) edges.push([p[i], p[(i + 1) % p.length]]);
  let amin = Infinity, amax = -Infinity;
  for (const p of outline) { amin = Math.min(amin, p[0]); amax = Math.max(amax, p[0]); }
  const intervalsAt = (a) => {
    const ys = [];
    for (const [p, q] of edges) {
      if ((p[0] <= a) !== (q[0] <= a)) ys.push(p[1] + (a - p[0]) * (q[1] - p[1]) / (q[0] - p[0]));
    }
    ys.sort((x, y) => x - y);
    const out = [];
    for (let i = 0; i + 1 < ys.length; i += 2) if (ys[i + 1] - ys[i] > 1e-4) out.push([ys[i], ys[i + 1]]);
    return out;
  };
  const match = (list, lo, hi) => {
    let best = null, bo = 0;
    for (const iv of list) { const o = Math.min(hi, iv[1]) - Math.max(lo, iv[0]); if (o > bo) { bo = o; best = iv; } }
    return best;
  };
  const pos = [], uv = [], col = [];
  const put = (a, b) => {
    if (axis === 'x') pos.push(c, b, a); else if (axis === 'z') pos.push(a, b, c); else pos.push(a, c, b);
    uv.push(a, b);
    const k = colFn ? colFn(a, b) : [1, 1, 1];
    col.push(k[0], k[1], k[2]);
  };
  const nCol = Math.max(1, Math.ceil((amax - amin) / da));
  // r3: column breaks also at every outline / hole vertex, so no column straddles an opening edge (that left
  // see-through slits beside windows); the regular grid is kept elsewhere
  const brk = [];
  for (let k = 0; k <= nCol; k++) brk.push([amin + (amax - amin) * k / nCol, k === 0 || k === nCol]);
  for (const p of polys) for (const q of p) if (q[0] > amin && q[0] < amax) brk.push([q[0], true]);
  brk.sort((x, y) => x[0] - y[0]);
  const cuts = [brk[0][0]];
  let lastV = true;
  for (let i = 1; i < brk.length; i++) {
    const [b, v] = brk[i];
    if (b - cuts[cuts.length - 1] > 2e-3) { cuts.push(b); lastV = v; }
    else if (v && !lastV && cuts.length > 1) { cuts[cuts.length - 1] = b; lastV = true; }   // a vertex wins over a grid line
  }
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a0 = cuts[k], a1 = cuts[k + 1];
    const eps = Math.min(1e-4, (a1 - a0) * 0.01);
    const ivC = intervalsAt((a0 + a1) / 2), ivL = intervalsAt(a0 + eps), ivR = intervalsAt(a1 - eps);
    for (const [lo, hi] of ivC) {
      const L = match(ivL, lo, hi) || [lo, hi], R = match(ivR, lo, hi) || [lo, hi];
      const wp = opts.warp || ((t) => t);       // r3: optional row spacing warp (finer rows near the bottom)
      for (let j = 0; j < nRows; j++) {
        const t0 = wp(j / nRows), t1 = wp((j + 1) / nRows);
        const l0 = L[0] + (L[1] - L[0]) * t0, l1 = L[0] + (L[1] - L[0]) * t1;
        const r0 = R[0] + (R[1] - R[0]) * t0, r1 = R[0] + (R[1] - R[0]) * t1;
        // two triangles (a0,l0) (a1,r0) (a0,l1) | (a1,r0) (a1,r1) (a0,l1)
        put(a0, l0); put(a1, r0); put(a0, l1);
        put(a1, r0); put(a1, r1); put(a0, l1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const n = g.attributes.normal;
  const want = axis === 'x' ? [s, 0, 0] : axis === 'z' ? [0, 0, s] : [0, s, 0];
  if (n.count && n.getX(0) * want[0] + n.getY(0) * want[1] + n.getZ(0) * want[2] < 0) { flipWinding(g); g.computeVertexNormals(); }
  // flat normal exactly
  for (let i = 0; i < n.count; i++) n.setXYZ(i, want[0], want[1], want[2]);
  return finish(g);
}

/**
 * Plinth block (勒脚) tessellated on its exposed face so a moss / grime mask can live in aLoc.y.
 * Box [x0..x1]x[0..y1]x[z0..z1]; face: 'x+'|'x-'|'z+'|'z-' is the exposed face; mossFn(along, y) -> 0..1.
 */
export function plinthBlock(x0, x1, z0, z1, y1, face, mossFn, opts = {}) {
  const parts = [];
  const along = face[0] === 'x' ? 'z' : 'x';
  const [a0, a1] = along === 'z' ? [z0, z1] : [x0, x1];
  const nA = Math.max(1, Math.ceil((a1 - a0) / (opts.da ?? 0.08))), nY = Math.max(2, Math.ceil(y1 / (opts.dy ?? 0.05)));
  const sgn = face[1] === '+' ? 1 : -1;
  const fc = face[0] === 'x' ? (sgn > 0 ? x1 : x0) : (sgn > 0 ? z1 : z0);
  const g = grid(nA, nY, (u, v) => {
    const a = a0 + (a1 - a0) * u, y = y1 * v;
    const p = face[0] === 'x' ? new THREE.Vector3(fc, y, a) : new THREE.Vector3(a, y, fc);
    return { p, u: a, v: y };
  }, (face[0] === 'x') === (sgn > 0));
  // fix orientation explicitly
  const want = face[0] === 'x' ? [sgn, 0, 0] : [0, 0, sgn];
  const nn = g.attributes.normal;
  if (nn.getX(0) * want[0] + nn.getZ(0) * want[2] < 0) { flipWinding(g); g.computeVertexNormals(); }
  const pp = g.attributes.position, loc = g.attributes.aLoc;
  for (let i = 0; i < pp.count; i++) {
    const a = along === 'z' ? pp.getZ(i) : pp.getX(i);
    loc.setXY(i, 0.5, mossFn ? mossFn(a, pp.getY(i)) : 0);
  }
  parts.push(g);
  // rest of the block (top + ends + back) as a plain chamfered box, inset a hair behind the face
  const ins = 0.002;
  const bx = face === 'x+' ? [x0, x1 - ins] : face === 'x-' ? [x0 + ins, x1] : [x0, x1];
  const bz = face === 'z+' ? [z0, z1 - ins] : face === 'z-' ? [z0 + ins, z1] : [z0, z1];
  const b = boxMM(bx[0], 0, bz[0], bx[1], y1, bz[1], 0.004, along);
  const bl = b.attributes.aLoc, bp = b.attributes.position;
  for (let i = 0; i < bp.count; i++) bl.setXY(i, 0.5, mossFn ? 0.6 * mossFn(along === 'z' ? bp.getZ(i) : bp.getX(i), bp.getY(i)) : 0);
  parts.push(b);
  return mergeGeometries(parts, false);
}

// ------------------------------------------------------------------ r3b: de-perfection helpers
/**
 * Split triangles (longest-|dx| edge bisection) until no edge spans more than maxDx in x, so long members laid along x
 * (eave boards, ridge lime boxes, tile mortar) can follow the roof sag. Non-indexed in/out, every attribute lerped.
 */
export function tessX(g, maxDx = 0.3) {
  if (g.index) g = g.toNonIndexed();
  const names = Object.keys(g.attributes), sizes = names.map((n) => g.attributes[n].itemSize);
  const stride = sizes.reduce((a, b) => a + b, 0), pi = names.indexOf('position'), ni = names.indexOf('normal');
  const off = []; { let o = 0; for (const s of sizes) { off.push(o); o += s; } }
  const n = g.attributes.position.count;
  let need = false;
  const px = g.attributes.position.array;
  for (let t = 0; t < n && !need; t += 3) {
    const a = px[t * 3], b = px[t * 3 + 3], c = px[t * 3 + 6];
    if (Math.max(Math.abs(a - b), Math.abs(b - c), Math.abs(c - a)) > maxDx) need = true;
  }
  if (!need) return g;
  const vert = (i) => { const v = new Float32Array(stride); names.forEach((nm, k) => { const A = g.attributes[nm]; for (let c = 0; c < sizes[k]; c++) v[off[k] + c] = A.array[i * sizes[k] + c]; }); return v; };
  const mid = (a, b) => {
    const m = new Float32Array(stride);
    for (let i = 0; i < stride; i++) m[i] = (a[i] + b[i]) * 0.5;
    if (ni >= 0) { const o = off[ni]; const l = Math.hypot(m[o], m[o + 1], m[o + 2]) || 1; m[o] /= l; m[o + 1] /= l; m[o + 2] /= l; }
    return m;
  };
  const xo = off[pi], out = [];
  const stack = [];
  for (let t = 0; t < n; t += 3) stack.push([vert(t), vert(t + 1), vert(t + 2)]);
  while (stack.length) {
    const [a, b, c] = stack.pop();
    const dab = Math.abs(a[xo] - b[xo]), dbc = Math.abs(b[xo] - c[xo]), dca = Math.abs(c[xo] - a[xo]);
    const m = Math.max(dab, dbc, dca);
    if (m <= maxDx) { out.push(a, b, c); continue; }
    if (m === dab) { const q = mid(a, b); stack.push([a, q, c], [q, b, c]); }
    else if (m === dbc) { const q = mid(b, c); stack.push([a, b, q], [a, q, c]); }
    else { const q = mid(c, a); stack.push([a, b, q], [q, b, c]); }
  }
  const ng = new THREE.BufferGeometry();
  names.forEach((nm, k) => {
    const arr = new Float32Array(out.length * sizes[k]);
    for (let i = 0; i < out.length; i++) for (let c = 0; c < sizes[k]; c++) arr[i * sizes[k] + c] = out[i][off[k] + c];
    ng.setAttribute(nm, new THREE.BufferAttribute(arr, sizes[k]));
  });
  return ng;
}
/** displace vertices down by S.sag(x, z) (hall-local), weighted by w(x, y, z) (default 1) */
export function sagGeo(g, S, w = null) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = w ? w(x, y, z) : 1;
    if (k > 0) p.setY(i, y - k * S.sag(x, z));
  }
  p.needsUpdate = true;
  return g;
}
