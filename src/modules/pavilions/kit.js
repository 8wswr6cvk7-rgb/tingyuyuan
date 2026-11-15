// 亭榭廊 geometry kit: a raw mesh builder (positions/normals/uv/colour), swept members with
// chamfered sections, lathe, polygon slabs, polygon clipping, and material set-up.
// Every builder emits WORLD-SCALE UVs (metres); for timber U runs along the grain.
import * as THREE from 'three';

// ------------------------------------------------------------------ tiny vec3 helpers (arrays)
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const madd = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
export const UP = [0, 1, 0];

// ------------------------------------------------------------------ mesh builder
export class MB {
  constructor() { this.P = []; this.N = []; this.U = []; this.C = []; this.I = []; this.n = 0; this.tint = [1, 1, 1]; this.colorFn = null; this.S = null; this.slab = 0.5; }
  setTint(r, g, b) { this.tint = [r, g ?? r, b ?? r]; return this; }
  /** r4: per-piece value 0..1 (geometry attribute 'mlSlab': library slabVar = per stone / tile value, roughness, drying) */
  setSlab(v) { if (!this.S) this.S = new Array(this.n).fill(0.5); this.slab = v; return this; }
  vert(p, nr, u, v) {
    if (!(nr[0] * nr[0] + nr[1] * nr[1] + nr[2] * nr[2] > 1e-12)) nr = [0, 1, 0];
    let c = this.tint;
    if (this.colorFn) { const k = this.colorFn(p, nr); c = [c[0] * k[0], c[1] * k[1], c[2] * k[2]]; }
    this.P.push(p[0], p[1], p[2]); this.N.push(nr[0], nr[1], nr[2]); this.U.push(u, v); this.C.push(c[0], c[1], c[2]);
    if (this.S) this.S.push(this.slab);
    return this.n++;
  }
  /** triangle whose winding is fixed to agree with the stored vertex normal of a */
  tri(a, b, c) {
    const P = this.P;
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const e1 = [P[b * 3] - ax, P[b * 3 + 1] - ay, P[b * 3 + 2] - az], e2 = [P[c * 3] - ax, P[c * 3 + 1] - ay, P[c * 3 + 2] - az];
    const g = cross(e1, e2);
    const N = this.N;
    const nn = [N[a * 3] + N[b * 3] + N[c * 3], N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1], N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2]];
    if (dot(g, nn) < 0) this.I.push(a, c, b); else this.I.push(a, b, c);
  }
  quad(a, b, c, d) { this.tri(a, b, c); this.tri(a, c, d); }
  /** raw triangle, no winding fix */
  triRaw(a, b, c) { this.I.push(a, b, c); }
  get empty() { return this.n === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.U, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    if (this.S) g.setAttribute('mlSlab', new THREE.Float32BufferAttribute(this.S, 1));
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.I, 1) : new THREE.Uint16BufferAttribute(this.I, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
  /** append a THREE geometry transformed by matrix (uv taken as-is * uvScale) */
  addGeometry(geo, matrix, uvScale = 1) {
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    const nm = new THREE.Matrix3().getNormalMatrix(matrix);
    const v = new THREE.Vector3(), nv = new THREE.Vector3();
    const base = this.n;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      if (nor) nv.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize(); else nv.set(0, 1, 0);
      this.vert([v.x, v.y, v.z], [nv.x, nv.y, nv.z], uv ? uv.getX(i) * uvScale : 0, uv ? uv.getY(i) * uvScale : 0);
    }
    const flip = matrix.determinant() < 0;
    if (geo.index) {
      const ix = geo.index.array;
      for (let i = 0; i < ix.length; i += 3) flip ? this.I.push(base + ix[i], base + ix[i + 2], base + ix[i + 1]) : this.I.push(base + ix[i], base + ix[i + 1], base + ix[i + 2]);
    } else for (let i = 0; i < pos.count; i += 3) flip ? this.I.push(base + i, base + i + 2, base + i + 1) : this.I.push(base + i, base + i + 1, base + i + 2);
  }
}

/** A set of named builders (one per material key). */
export class Batch {
  constructor() { this.m = new Map(); }
  get(key) { let b = this.m.get(key); if (!b) { b = new MB(); this.m.set(key, b); } return b; }
  /** create meshes under parent; mats: key -> material. returns {key: mesh} */
  flush(parent, mats, tagFn, prep) {
    const out = {};
    for (const [key, mb] of this.m) {
      if (mb.empty) continue;
      const mat = mats[key];
      if (!mat) { console.warn('[pavilions] no material for', key); continue; }
      let geo = mb.geometry();
      if (prep) geo = prep(key, geo) || geo;      // r4: e.g. mats.edges() (soft arrises / crease dirt)
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = key;
      parent.add(mesh);
      if (tagFn) tagFn(key, mesh);
      out[key] = mesh;
    }
    this.m.clear();
    return out;
  }
}

// ------------------------------------------------------------------ profiles (2D, x->binormal, y->normal)
/** chamfered rectangle w x h (centre origin) */
export function rectProfile(w, h, c = 0) {
  const x = w / 2, y = h / 2;
  if (c <= 1e-5) return { pts: [[x, -y], [x, y], [-x, y], [-x, -y]], closed: true };
  c = Math.min(c, x * 0.45, y * 0.45);
  return { pts: [[x - c, -y], [x, -y + c], [x, y - c], [x - c, y], [-x + c, y], [-x, y - c], [-x, -y + c], [-x + c, -y]], closed: true };
}
/** circle radius r with seg segments (smooth) */
export function circleProfile(r, seg = 12) {
  const pts = [];
  for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2; pts.push([Math.cos(a) * r, Math.sin(a) * r]); }
  return { pts, closed: true, smooth: true };
}
/** half-round-top ridge section: flat bottom width w, straight sides to h-r, rounded top */
export function ridgeProfile(w, h, seg = 6) {
  const r = w / 2, pts = [[r, -h * 0.5]];
  const yc = h * 0.5 - r * 0.75;
  for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI; pts.push([Math.cos(a) * r, yc + Math.sin(a) * r * 0.75]); }
  pts.push([-r, -h * 0.5]);
  return { pts, closed: true, smoothTop: true };
}

function profileNormals(prof) {
  const pts = prof.pts, n = pts.length;
  let cx = 0, cy = 0; for (const p of pts) { cx += p[0]; cy += p[1]; } cx /= n; cy /= n;
  const en = [];
  const m = prof.closed === false ? n - 1 : n;
  for (let i = 0; i < m; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    let nx = b[1] - a[1], ny = -(b[0] - a[0]); const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    const mx = (a[0] + b[0]) / 2 - cx, my = (a[1] + b[1]) / 2 - cy;
    if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
    en.push([nx, ny]);
  }
  return { en, cx, cy };
}

// ------------------------------------------------------------------ frames along a path
/** points: [[x,y,z]...]; up: [x,y,z] or fn(i,p,t)->up. returns [{p,t,n,b}] */
export function makeFrames(points, up = UP) {
  const F = [];
  const N = points.length;
  for (let i = 0; i < N; i++) {
    const p = points[i];
    const a = points[Math.max(0, i - 1)], b = points[Math.min(N - 1, i + 1)];
    let t = norm(sub(b, a));
    const u = typeof up === 'function' ? up(i, p, t) : up;
    let bn = cross(t, u);
    if (len(bn) < 1e-5) bn = cross(t, Math.abs(t[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]);
    bn = norm(bn);
    const n = cross(bn, t);
    F.push({ p, t, n, b: bn });
  }
  return F;
}

/**
 * Sweep a 2D profile along frames.
 * o: { u0 (grain offset), caps:[start,end] (default true), scale: fn(i)->[sx,sy] or number,
 *      vOff (perimeter uv offset) }
 */
export function sweep(mb, frames, prof, o = {}) {
  const pts = prof.pts, np = pts.length;
  const closed = prof.closed !== false;
  const L = [o.u0 || 0];
  for (let i = 1; i < frames.length; i++) L.push(L[i - 1] + len(sub(frames[i].p, frames[i - 1].p)));
  const scl = (i) => { const s = typeof o.scale === 'function' ? o.scale(i, frames.length) : (o.scale ?? 1); return Array.isArray(s) ? s : [s, s]; };
  // optional planar end cuts: o.cut0 / o.cut1 = { p:[x,y,z], n:[x,y,z] } — the first / last ring is slid along the
  // member axis onto that plane (mitred joints, rafters cut against a hip, boards meeting at a corner)
  const fLast = frames[frames.length - 1];
  const cutOf = (f) => (f === frames[0] ? o.cut0 : f === fLast ? o.cut1 : null);
  const P0 = (f, q, s) => [f.p[0] + f.b[0] * q[0] * s[0] + f.n[0] * q[1] * s[1], f.p[1] + f.b[1] * q[0] * s[0] + f.n[1] * q[1] * s[1], f.p[2] + f.b[2] * q[0] * s[0] + f.n[2] * q[1] * s[1]];
  const P = (f, q, s) => {
    const x = P0(f, q, s), c = cutOf(f);
    if (!c) return x;
    const tn = f.t[0] * c.n[0] + f.t[1] * c.n[1] + f.t[2] * c.n[2];
    if (Math.abs(tn) < 0.08) return x;
    const lam = -((x[0] - c.p[0]) * c.n[0] + (x[1] - c.p[1]) * c.n[1] + (x[2] - c.p[2]) * c.n[2]) / tn;
    return [x[0] + f.t[0] * lam, x[1] + f.t[1] * lam, x[2] + f.t[2] * lam];
  };
  const D = (f, d) => norm([f.b[0] * d[0] + f.n[0] * d[1], f.b[1] * d[0] + f.n[1] * d[1], f.b[2] * d[0] + f.n[2] * d[1]]);
  const { en, cx, cy } = profileNormals(prof);
  const vo = o.vOff || 0;
  if (prof.smooth) {
    // smooth: normals radial from centroid (good for circles / ellipses)
    const per = [0]; for (let k = 1; k <= np; k++) per.push(per[k - 1] + Math.hypot(pts[k % np][0] - pts[k - 1][0], pts[k % np][1] - pts[k - 1][1]));
    const rings = [];
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i], s = scl(i), ring = [];
      for (let k = 0; k <= np; k++) {
        const q = pts[k % np];
        const nd = D(f, [(q[0] - cx) / s[0], (q[1] - cy) / s[1]]);
        ring.push(mb.vert(P(f, q, s), nd, L[i], per[k] * (s[0] + s[1]) * 0.5 + vo));
      }
      rings.push(ring);
    }
    for (let i = 0; i < frames.length - 1; i++) for (let k = 0; k < np; k++) mb.quad(rings[i][k], rings[i][k + 1], rings[i + 1][k + 1], rings[i + 1][k]);
  } else {
    const m = closed ? np : np - 1;
    let per = vo;
    const edgeV = [];
    for (let k = 0; k < m; k++) { const a = pts[k], b = pts[(k + 1) % np]; const l = Math.hypot(b[0] - a[0], b[1] - a[1]); edgeV.push([per, per + l]); per += l; }
    let prev = null;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i], s = scl(i), cur = [];
      for (let k = 0; k < m; k++) {
        const a = pts[k], b = pts[(k + 1) % np];
        const nd = D(f, [en[k][0] / s[0], en[k][1] / s[1]]);
        cur.push([mb.vert(P(f, a, s), nd, L[i], edgeV[k][0]), mb.vert(P(f, b, s), nd, L[i], edgeV[k][1])]);
      }
      if (prev) for (let k = 0; k < m; k++) mb.quad(prev[k][0], prev[k][1], cur[k][1], cur[k][0]);
      prev = cur;
    }
  }
  const caps = o.caps ?? [true, true];
  if (closed && (caps === true || caps[0] || caps[1])) {
    const cs = caps === true ? [true, true] : caps;
    for (const end of [0, 1]) {
      if (!cs[end]) continue;
      const i = end ? frames.length - 1 : 0;
      const f = frames[i], s = scl(i);
      const cc = end ? o.cut1 : o.cut0;
      let nd = end ? f.t : mul(f.t, -1);
      if (cc) { nd = norm(cc.n); if (dot(nd, end ? f.t : mul(f.t, -1)) < 0) nd = mul(nd, -1); }
      const c = mb.vert(P(f, [cx, cy], s), nd, cx, cy);
      const ids = pts.map((q) => mb.vert(P(f, q, s), nd, q[0] + L[i] * 0.37, q[1]));
      for (let k = 0; k < np; k++) mb.tri(c, ids[k], ids[(k + 1) % np]);
    }
  }
  return L[L.length - 1];
}

/** r5 settled span: points along p0 -> p1 dropped by sag(t) (o.sag: metres at mid-span, parabolic, or a function
 *  t -> drop). Members that carry each other (枋 -> 连机 -> 桁 -> rafters) use the SAME curve, so nothing dips into
 *  anything (arch#8: the roof skin used to sag over straight purlins). */
function spanPts(p0, p1, segs, sag) {
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, p = lerp3(p0, p1, t);
    if (sag) p[1] -= typeof sag === 'function' ? sag(t) : sag * 4 * t * (1 - t);
    pts.push(p);
  }
  return pts;
}
/** straight member between two points with chamfered w x h section. o.up, o.chamfer, o.caps, o.u0, o.segs, o.sag */
export function member(mb, p0, p1, w, h, o = {}) {
  const segs = o.sag ? Math.max(o.segs || 1, 8) : (o.segs || 1);
  const pts = spanPts(p0, p1, segs, o.sag);
  const fr = makeFrames(pts, o.up || (Math.abs(norm(sub(p1, p0))[1]) > 0.95 ? [1, 0, 0] : UP));
  return sweep(mb, fr, rectProfile(w, h, o.chamfer ?? Math.min(w, h) * 0.12), o);
}
/** round member (column / purlin) between points, radius r0 -> r1 */
export function roundMember(mb, p0, p1, r0, r1 = r0, o = {}) {
  const segs = o.sag ? Math.max(o.segs || 1, 10) : (o.segs || 1), seg = o.seg || 14;
  const pts = spanPts(p0, p1, segs, o.sag);
  const up = o.up || (Math.abs(norm(sub(p1, p0))[1]) > 0.95 ? [1, 0, 0] : UP);
  const fr = makeFrames(pts, up);
  return sweep(mb, fr, circleProfile(1, seg), { ...o, scale: (i, n) => { const r = lerp(r0, r1, i / (n - 1)); return [r, r]; } });
}
/** lathe around vertical axis at c=[x,y,z]; prof [[r,y]...] bottom->top. smooth normals.
 *  o: { a0, uv: 'world' (r5: metre UVs for stone, see below) } */
export function lathe(mb, c, prof, seg = 16, o = {}) {
  const a0 = o.a0 || 0;
  const n = prof.length;
  const vlen = [0]; for (let i = 1; i < n; i++) vlen.push(vlen[i - 1] + Math.hypot(prof[i][0] - prof[i - 1][0], prof[i][1] - prof[i - 1][1]));
  const ringP = [], ringN = [];
  for (let i = 0; i < n; i++) {
    const a = prof[Math.max(0, i - 1)], b = prof[Math.min(n - 1, i + 1)];
    let tr = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tr, ty) || 1; tr /= l; ty /= l;
    const nr = ty, ny = -tr; // outward (r increasing) normal for upward profile
    const rp = [], rn = [];
    for (let k = 0; k <= seg; k++) {
      const ang = a0 + (k / seg) * Math.PI * 2, ca = Math.cos(ang), sa = Math.sin(ang);
      const r = prof[i][0];
      rp.push([c[0] + ca * r, c[1] + prof[i][1], c[2] + sa * r]); rn.push(norm([ca * nr, ny, sa * nr]));
    }
    ringP.push(rp); ringN.push(rn);
  }
  if (o.uv === 'world') {
    // r5 (reqs#8 / detail#3): metre UVs for stone. Polar UVs (u = angle * r, v = profile length) put the texture's
    // rows on concentric rings across flat tops (the "record groove" swirl). Per quad: up/down-facing quads take a
    // planar (x, z) projection, the rest a cylindrical one at ONE reference radius (no shear on tapered sides) and
    // world height. Quads get their own vertices (smooth normals kept), so the two projections never smear.
    let rRef = 0; for (const p of prof) rRef = Math.max(rRef, p[0]);
    for (let i = 0; i < n - 1; i++) for (let k = 0; k < seg; k++) {
      if (prof[i][0] < 1e-5 && prof[i + 1][0] < 1e-5) continue;
      const q = [[i, k], [i, k + 1], [i + 1, k + 1], [i + 1, k]];
      let ny = 0; for (const [a, b] of q) ny += ringN[a][b][1];
      const flat = Math.abs(ny / 4) > 0.62;
      const id = q.map(([a, b]) => { const p = ringP[a][b]; return mb.vert(p, ringN[a][b], flat ? p[0] : (a0 + (b / seg) * Math.PI * 2) * rRef, flat ? p[2] : p[1]); });
      mb.quad(id[0], id[1], id[2], id[3]);
    }
    return;
  }
  const rings = ringP.map((rp, i) => rp.map((p, k) => mb.vert(p, ringN[i][k], (k / seg) * Math.PI * 2 * Math.max(prof[i][0], 0.02), vlen[i])));
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < seg; k++) {
    if (prof[i][0] < 1e-5 && prof[i + 1][0] < 1e-5) continue;
    mb.quad(rings[i][k], rings[i][k + 1], rings[i + 1][k + 1], rings[i + 1][k]);
  }
}

/** flat polygon (plan [[x,z]...], convex or star-shaped around centroid) at height y facing ny (+1 up / -1 down) */
export function flatPoly(mb, poly, y, ny = 1, uvRot = 0) {
  const nr = [0, ny, 0];
  let cx = 0, cz = 0; for (const p of poly) { cx += p[0]; cz += p[1]; } cx /= poly.length; cz /= poly.length;
  const cr = Math.cos(uvRot), sr = Math.sin(uvRot);
  const uv = (x, z) => [x * cr - z * sr, x * sr + z * cr];
  const c = mb.vert([cx, y, cz], nr, ...uv(cx, cz));
  const ids = poly.map((p) => mb.vert([p[0], y, p[1]], nr, ...uv(p[0], p[1])));
  for (let k = 0; k < ids.length; k++) mb.tri(c, ids[k], ids[(k + 1) % ids.length]);
}

/** vertical wall strip along plan polyline from y0(pt) to y1(pt), facing side (normal = left of travel * side) */
export function wallStrip(mb, pts, y0, y1, side = 1) {
  let u = 0, prev = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    const nrm = [dz / l * side, 0, -dx / l * side];
    if (i > 0) u += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const ya = typeof y0 === 'function' ? y0(pts[i], i) : y0, yb = typeof y1 === 'function' ? y1(pts[i], i) : y1;
    const lo = mb.vert([pts[i][0], ya, pts[i][1]], nrm, u, ya), hi = mb.vert([pts[i][0], yb, pts[i][1]], nrm, u, yb);
    if (prev) mb.quad(prev[0], lo, hi, prev[1]);
    prev = [lo, hi];
  }
}

// ------------------------------------------------------------------ 2D polygon utilities ([x,z])
export function polyCentroid(poly) { let x = 0, z = 0; for (const p of poly) { x += p[0]; z += p[1]; } return [x / poly.length, z / poly.length]; }
export function polyArea(poly) { let a = 0; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1]); return a / 2; }
/** Sutherland–Hodgman: clip subject polygon by convex clip polygon */
export function clipPoly(subject, clip) {
  let out = subject.slice();
  const ccw = polyArea(clip) > 0;
  for (let i = 0; i < clip.length && out.length; i++) {
    const A = clip[i], B = clip[(i + 1) % clip.length];
    const inside = (p) => { const c = (B[0] - A[0]) * (p[1] - A[1]) - (B[1] - A[1]) * (p[0] - A[0]); return ccw ? c >= 0 : c <= 0; };
    const inter = (p, q) => {
      const x1 = p[0], y1 = p[1], x2 = q[0], y2 = q[1], x3 = A[0], y3 = A[1], x4 = B[0], y4 = B[1];
      const d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4); if (Math.abs(d) < 1e-12) return p.slice();
      const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / d;
      return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
    };
    const inp = out; out = [];
    for (let k = 0; k < inp.length; k++) {
      const P = inp[k], Q = inp[(k + 1) % inp.length];
      const pi = inside(P), qi = inside(Q);
      if (pi) { out.push(P); if (!qi) out.push(inter(P, Q)); } else if (qi) out.push(inter(P, Q));
    }
  }
  return out;
}
/** inset a convex polygon by d (positive = shrink) */
export function insetPoly(poly, d) {
  const n = poly.length, ccw = polyArea(poly) > 0, lines = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    let nx = -(b[1] - a[1]), nz = b[0] - a[0]; const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
    if (!ccw) { nx = -nx; nz = -nz; }  // inward normal
    lines.push([[a[0] + nx * d, a[1] + nz * d], [b[0] + nx * d, b[1] + nz * d]]);
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const L1 = lines[(i + n - 1) % n], L2 = lines[i];
    out.push(lineInter(L1[0], L1[1], L2[0], L2[1]) || L2[0]);
  }
  return out;
}
export function lineInter(p1, p2, p3, p4) {
  const d = (p1[0] - p2[0]) * (p3[1] - p4[1]) - (p1[1] - p2[1]) * (p3[0] - p4[0]);
  if (Math.abs(d) < 1e-10) return null;
  const t = ((p1[0] - p3[0]) * (p3[1] - p4[1]) - (p1[1] - p3[1]) * (p3[0] - p4[0])) / d;
  return [p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])];
}
/** offset an open polyline by d to the LEFT of travel (left normal of heading (dx,dz) = (dz,-dx)), mitered */
export function offsetPolyline(pts, d) {
  const n = pts.length, out = [];
  const segN = [];
  for (let i = 0; i < n - 1; i++) { const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1], l = Math.hypot(dx, dz); segN.push([dz / l, -dx / l]); }
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1) { const s = segN[i === 0 ? 0 : n - 2]; out.push([pts[i][0] + s[0] * d, pts[i][1] + s[1] * d]); continue; }
    const a = segN[i - 1], b = segN[i];
    const p1 = [pts[i - 1][0] + a[0] * d, pts[i - 1][1] + a[1] * d], p2 = [pts[i][0] + a[0] * d, pts[i][1] + a[1] * d];
    const p3 = [pts[i][0] + b[0] * d, pts[i][1] + b[1] * d], p4 = [pts[i + 1][0] + b[0] * d, pts[i + 1][1] + b[1] * d];
    out.push(lineInter(p1, p2, p3, p4) || p2);
  }
  return out;
}

/**
 * Slab: extruded plan polygon from yBot to yTop with a chamfered top edge (bevel b).
 * o: { uvRot, sides: true, bottom: false }
 */
export function slab(mb, poly, yBot, yTop, bevel = 0.01, o = {}) {
  const ccw = polyArea(poly) > 0;
  const P = ccw ? poly : poly.slice().reverse();
  const inner = bevel > 0 ? insetPoly(P, bevel) : P;
  flatPoly(mb, inner, yTop, 1, o.uvRot || 0);
  const n = P.length;
  let u = 0;
  for (let i = 0; i < n; i++) {
    const a = P[i], b = P[(i + 1) % n], ia = inner[i], ib = inner[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    const on = [dz / l, 0, -dx / l]; // outward for ccw (x right, z down: left normal (dz,-dx) points outward when ccw in x-z with +z down?)
    // determine outward by testing against centroid
    const c = polyCentroid(P), mx = (a[0] + b[0]) / 2 - c[0], mz = (a[1] + b[1]) / 2 - c[1];
    const sgn = on[0] * mx + on[2] * mz < 0 ? -1 : 1;
    const nO = [on[0] * sgn, 0, on[2] * sgn];
    if (bevel > 0) {
      const nb = norm([nO[0], 1, nO[2]]);
      mb.quad(mb.vert([ia[0], yTop, ia[1]], nb, u, 0), mb.vert([ib[0], yTop, ib[1]], nb, u + l, 0), mb.vert([b[0], yTop - bevel, b[1]], nb, u + l, bevel * 1.4), mb.vert([a[0], yTop - bevel, a[1]], nb, u, bevel * 1.4));
    }
    if (o.sides !== false) {
      const yt = yTop - bevel;
      mb.quad(mb.vert([a[0], yt, a[1]], nO, u, yt), mb.vert([b[0], yt, b[1]], nO, u + l, yt), mb.vert([b[0], yBot, b[1]], nO, u + l, yBot), mb.vert([a[0], yBot, a[1]], nO, u, yBot));
    }
    u += l;
  }
  if (o.bottom) flatPoly(mb, P, yBot, -1, o.uvRot || 0);
}

/** oriented box (with chamfer) centred at c, axes: dir (length axis, plan or 3D), size [L, w, h] */
export function box(mb, c, dir, L, w, h, o = {}) {
  const d = norm(dir);
  return member(mb, madd(c, d, -L / 2), madd(c, d, L / 2), w, h, o);
}

// ------------------------------------------------------------------ monotone cubic profile y(x)
export function monoCurve(pts, m0, m1) {
  // pts [[x,y]...] increasing x. m0/m1 optional end slopes.
  const n = pts.length, xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const d = []; for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m = new Array(n);
  m[0] = m0 ?? d[0]; m[n - 1] = m1 ?? d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  const f = (x) => {
    if (x <= xs[0]) return ys[0] + m[0] * (x - xs[0]);
    if (x >= xs[n - 1]) return ys[n - 1] + m[n - 1] * (x - xs[n - 1]);
    let i = 0; while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
  f.slope = (x) => (f(x + 1e-3) - f(x - 1e-3)) / 2e-3;
  return f;
}

// ------------------------------------------------------------------ materials
/**
 * Build the module's material table. Wood/stone clones get vertexColors (per-member tint) and
 * rain wetness (outdoor), using the shared library so they match the rest of the garden.
 */
export function makeMaterials(ctx, extra = {}) {
  const { mats } = ctx;
  const has = (n) => mats.has(n);
  const isWetPatched = (m) => {
    try {
      if (m.userData && (m.userData.wet || m.userData.wetness || m.userData.wetPatched || m.userData.mlibWet)) return true;
      const k = typeof m.customProgramCacheKey === 'function' ? String(m.customProgramCacheKey()) : '';
      return /ml:W/.test(k) || /wet/i.test(k);
    } catch (e) { return false; }
  };
  /** clone a catalog material with vertex colours; colour factor k multiplies the base colour;
   *  wetness is applied only if the library did not pre-patch it. */
  const mk = (name, props = {}, wet = true) => {
    const nm = has(name) ? name : 'wood_frame';
    const base = mats.get(nm);
    const p = { vertexColors: true, ...props };
    if (p.colorK !== undefined) { p.color = base.color.clone().multiplyScalar(p.colorK); delete p.colorK; }
    if (p.colorMul) { p.color = base.color.clone().multiply(p.colorMul); delete p.colorMul; }
    const m = mats.clone(nm, p);
    if (wet && !isWetPatched(base) && !isWetPatched(m)) { try { mats.applyWetness(m, { exposure: 'auto' }); } catch (e) { /* */ } }
    m.name = 'pav_' + name;
    return m;
  };
  const M = {
    frame: mk('wood_frame'),
    rafter: mk('wood_rafter'),
    lattice: mk('wood_lattice', { roughness: 0.62 }),   // r5 art#18: satin, not lacquer-hot: no specular line from the lanterns
    ext: mk('wood_exterior'),
    panel: mk('wood_panel'),
    granite: mk('stone_granite'),
    floor: mk('floor_tile'),
    brick: mk('brick_grey'),
    plaster: mk('plaster_white'),
    ...extra,
  };
  M._mk = mk;
  return M;
}

/**
 * Solid block with vertical side faces, profiled in its own vertical plane: plan origin base [x,z], plan direction
 * dir [x,z] (unit), stations ss (metres along dir), bottom / top heights yb(s), yt(s), thickness w across.
 * Used for carved timber pieces whose outline is y-monotone along their length (梁垫 蜂头, 栱 卷杀, 雀替).
 */
export function profiledBlock(mb, base, dir, ss, yb, yt, w) {
  const side = [-dir[1], 0, dir[0]];
  const P = (s, y, o) => [base[0] + dir[0] * s + side[0] * o, y, base[1] + dir[1] * s + side[2] * o];
  const n = ss.length;
  const rows = ss.map((s) => ({ s, b: yb(s), t: Math.max(yt(s), yb(s) + 1e-4) }));
  for (const sg of [1, -1]) {
    const nn = mul(side, sg);
    const ids = rows.map((r) => [mb.vert(P(r.s, r.b, sg * w / 2), nn, r.s, r.b), mb.vert(P(r.s, r.t, sg * w / 2), nn, r.s, r.t)]);
    for (let i = 0; i < n - 1; i++) { if (sg > 0) mb.quad(ids[i][0], ids[i + 1][0], ids[i + 1][1], ids[i][1]); else mb.quad(ids[i][0], ids[i][1], ids[i + 1][1], ids[i + 1][0]); }
  }
  const D3 = [dir[0], 0, dir[1]];
  for (let i = 0; i < n - 1; i++) {
    const a = rows[i], b = rows[i + 1], ds = b.s - a.s;
    for (const [key, sg] of [['t', 1], ['b', -1]]) {
      let nn = norm(add(mul([0, 1, 0], ds), mul(D3, -(b[key] - a[key]))));
      if (sg < 0) nn = mul(nn, -1);
      const v = (r, o) => mb.vert(P(r.s, r[key], o), nn, r.s, o);
      if (sg > 0) mb.quad(v(a, w / 2), v(b, w / 2), v(b, -w / 2), v(a, -w / 2));
      else mb.quad(v(a, w / 2), v(a, -w / 2), v(b, -w / 2), v(b, w / 2));
    }
  }
  for (const [r, sg] of [[rows[0], -1], [rows[n - 1], 1]]) {
    const nn = mul(D3, sg);
    const q = [mb.vert(P(r.s, r.b, w / 2), nn, 0, r.b), mb.vert(P(r.s, r.b, -w / 2), nn, w, r.b), mb.vert(P(r.s, r.t, -w / 2), nn, w, r.t), mb.vert(P(r.s, r.t, w / 2), nn, 0, r.t)];
    if (sg > 0) mb.quad(q[0], q[1], q[2], q[3]); else mb.quad(q[0], q[3], q[2], q[1]);
  }
}
