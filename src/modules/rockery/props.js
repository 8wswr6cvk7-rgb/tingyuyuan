// 叠石 — dressed-stone props and small set pieces (three.js side):
//   granite drum table + stools, the 峰石 pebble bed & curb, planter soil beds with creeping moss.
//   Everything renders as single-instance InstancedMeshes with the shared rock material (kind per vertex in aRock.z).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, noise } from '../../core/util.js';

/** A single-instance InstancedMesh: shares the instanced rock shader program (one program for all rockery surfaces). */
export function single(geo, mat) {
  const m = new THREE.InstancedMesh(geo, mat, 1);
  m.setMatrixAt(0, new THREE.Matrix4());
  m.setColorAt(0, new THREE.Color(1, 1, 1));
  m.computeBoundingBox(); m.computeBoundingSphere();
  return m;
}

/** Lathe from a (r, y) profile with world-scale UVs (u around in metres, v along profile) and an aRock attribute. */
export function lathe(profile, segs = 48, opts = {}) {
  const prof = [];
  for (let i = 0; i < profile.length; i++) {   // subdivide flat radial runs (caps) into ~6 cm rings
    const a = profile[i], b = profile[i + 1];
    prof.push(a);
    if (b && Math.abs(a[1] - b[1]) < 1e-4 && Math.abs(a[0] - b[0]) > 0.08) {
      const n = Math.ceil(Math.abs(a[0] - b[0]) / 0.06);
      for (let k = 1; k < n; k++) prof.push([a[0] + (b[0] - a[0]) * k / n, a[1]]);
    }
  }
  profile = prof;
  const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
  const g = new THREE.LatheGeometry(pts, segs, opts.phiStart ?? 0, opts.phiLength ?? Math.PI * 2);
  const pos = g.attributes.position, uv = g.attributes.uv;
  const n = pos.count;
  // arc length along the profile
  const L = [0]; for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const rock = new Float32Array(n * 4);
  const ymin = Math.min(...profile.map((p) => p[1])), ymax = Math.max(...profile.map((p) => p[1]));
  const rr = rng(opts.seed ?? 1);
  const tint = rr();
  for (let i = 0; i < n; i++) {
    const u = uv.getX(i), vi = Math.round(uv.getY(i) * (pts.length - 1));
    const x = pos.getX(i), z = pos.getZ(i), y = pos.getY(i);
    const R = Math.hypot(x, z);
    uv.setXY(i, u * (opts.phiLength ?? Math.PI * 2) * Math.max(R, 0.05), L[Math.min(vi, L.length - 1)]);
    const hN = (y - ymin) / Math.max(1e-3, ymax - ymin);
    rock[i * 4] = (opts.aoBase ?? 0.55) + (1 - (opts.aoBase ?? 0.55)) * Math.min(1, hN * 1.6);   // darker toward the ground
    rock[i * 4 + 1] = 0.5; rock[i * 4 + 2] = 8 + tint * 0.999; rock[i * 4 + 3] = 0;   // kind 8 = dressed granite (library look)
  }
  g.setAttribute('aRock', new THREE.BufferAttribute(rock, 4));
  // flat tops/bottoms: planar world-ish UVs (polar UVs swirl the stone grain)
  const nrm = g.attributes.normal;
  for (let i = 0; i < n; i++) if (Math.abs(nrm.getY(i)) > 0.45) uv.setXY(i, pos.getX(i) + 0.37, pos.getZ(i) + 0.61);
  return g;
}

// ------------------------------------------------------------------------------------------------ r3b dressed stone
// Hand-dressed granite (table, stools, curb, plinth) now renders with the LIBRARY stone_granite (4K bake, parallax,
// granite micro-detail, EDGE bevel / chips / worn arrises, GRIME splash / moss / leaf litter) on plain meshes.
// Geometry has REAL creases (each smooth run of a lathe profile is its own strip), so the library's EDGE shading has
// arrises to work on, UV seams sit on creases, and a few real conchoidal chips are cut into exposed arrises.

/**
 * Lathe with hard creases. profile: [[r, y, hard?], ...] (bottom -> top on the outside); a point with hard = 1 is a crease
 * (normals are not averaged across it). Extra rings are graded toward every crease (0.8 / 2 / 4 cm) so chips, jitter and
 * the EDGE bevel have vertices to work with. UVs in metres: u around (arc length), v along the profile (up on the
 * sides); near-horizontal runs get planar (x, z) UVs (no polar swirl of the 剁斧 striations).
 * opts: { phiStart, phiLength, maxLen = 0.06, caps (partial lathe: close both ends), uvOff: [u, v] }
 */
export function latheHard(profile, segs = 48, opts = {}) {
  const phi0 = opts.phiStart ?? 0, phiL = opts.phiLength ?? Math.PI * 2;
  const maxLen = opts.maxLen ?? 0.06, grade = opts.grade ?? [0.008, 0.02, 0.04];
  const uvRot = opts.uvRot ?? 0;   // side UVs rotated: diagonal 剁斧 tooling (vertical strokes read as barrel staves)
  const P = [];
  for (let i = 0; i < profile.length; i++) {
    const a = profile[i], b = profile[i + 1];
    const hardA = i === 0 || i === profile.length - 1 || !!a[2];
    P.push({ r: a[0], y: a[1], hard: hardA });
    if (!b) break;
    const hardB = i + 1 === profile.length - 1 || !!b[2];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ts = [];
    const n = Math.ceil(L / maxLen);
    for (let k = 1; k < n; k++) ts.push(k / n);
    for (const d of grade) if (d < L * 0.45) { if (hardA) ts.push(d / L); if (hardB) ts.push(1 - d / L); }
    ts.sort((x, y) => x - y);
    let last = 0;
    for (const t of ts) {
      if ((t - last) * L < 0.005 || (1 - t) * L < 0.005) continue;
      P.push({ r: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, hard: false });
      last = t;
    }
  }
  const pos = [], nrm = [], uv = [], idx = [];
  const [uo, vo] = opts.uvOff || [0, 0];
  let vAcc = 0;
  let s = 0;
  while (s < P.length - 1) {
    let e = s + 1;
    while (e < P.length - 1 && !P[e].hard) e++;
    // segment normals (outward: tangent (dr, dy) -> normal (dy, -dr))
    const sn = [];
    for (let k = s; k < e; k++) {
      const dr = P[k + 1].r - P[k].r, dy = P[k + 1].y - P[k].y, l = Math.hypot(dr, dy) || 1;
      sn.push([dy / l, -dr / l]);
    }
    const flat = sn.every((q) => Math.abs(q[1]) > 0.75);
    const base = pos.length / 3;
    let vRun = vAcc;
    for (let k = s; k <= e; k++) {
      let nr, ny;
      if (k === s) [nr, ny] = sn[0]; else if (k === e) [nr, ny] = sn[sn.length - 1];
      else { nr = sn[k - s - 1][0] + sn[k - s][0]; ny = sn[k - s - 1][1] + sn[k - s][1]; const l = Math.hypot(nr, ny) || 1; nr /= l; ny /= l; }
      if (k > s) vRun += Math.hypot(P[k].r - P[k - 1].r, P[k].y - P[k - 1].y);
      for (let i = 0; i <= segs; i++) {
        const ph = phi0 + phiL * i / segs, c = Math.cos(ph), sn2 = Math.sin(ph);
        const x = P[k].r * c, z = P[k].r * sn2;
        pos.push(x, P[k].y, z);
        nrm.push(nr * c, ny, nr * sn2);
        if (flat) uv.push(x + uo, z + vo);
        else { const u0 = ph * Math.max(P[k].r, 0.03), cr = Math.cos(uvRot), sr = Math.sin(uvRot); uv.push(u0 * cr - vRun * sr + uo, u0 * sr + vRun * cr + vo); }
      }
    }
    for (let k = 0; k < e - s; k++) for (let i = 0; i < segs; i++) {
      const a0 = base + k * (segs + 1) + i, a1 = a0 + 1, b0 = a0 + segs + 1, b1 = b0 + 1;
      idx.push(a0, b0, a1, a1, b0, b1);
    }
    vAcc = vRun;
    s = e;
  }
  // end caps of a partial lathe (curb segments): the closed profile polygon at both ends
  if (opts.caps && phiL < Math.PI * 2 - 1e-4) {
    const contour = profile.map((q) => new THREE.Vector2(q[0], q[1]));
    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const [ph, sgn] of [[phi0, -1], [phi0 + phiL, 1]]) {
      const c = Math.cos(ph), sn2 = Math.sin(ph), tx = -sn2 * sgn, tz = c * sgn;   // outward = along the sweep direction
      const base = pos.length / 3;
      for (const q of contour) { pos.push(q.x * c, q.y, q.x * sn2); nrm.push(tx, 0, tz); uv.push(q.x + uo, q.y + vo); }
      for (const t of tris) idx.push(base + t[0], base + t[1], base + t[2]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  orientOutward(g);
  return g;
}

/** Flip triangles whose winding disagrees with their vertex normals (generators above build either way round). */
function orientOutward(g) {
  const p = g.attributes.position, n = g.attributes.normal, ix = g.index.array;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), f = new THREE.Vector3(), m = new THREE.Vector3();
  for (let t = 0; t < ix.length; t += 3) {
    a.fromBufferAttribute(p, ix[t]); b.fromBufferAttribute(p, ix[t + 1]); c.fromBufferAttribute(p, ix[t + 2]);
    f.subVectors(b, a).cross(c.sub(a));
    if (f.lengthSq() < 1e-14) continue;
    m.fromBufferAttribute(n, ix[t]).add(b.fromBufferAttribute(n, ix[t + 1])).add(c.fromBufferAttribute(n, ix[t + 2]));
    if (f.dot(m) < 0) { const tmp = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = tmp; }
  }
  g.index.needsUpdate = true;
}

/**
 * Cut real chips (fresh conchoidal spalls) into the arrises of NON-INDEXED geometry: every vertex within rc of the chip
 * centre that lies outside a cutting plane (normal = the outward bisector `dir`, `depth` inside the arris, wavy) is
 * projected onto it; touched triangles get flat normals (fresh fracture facets). Position-based -> no cracks.
 */
function cutChips(g, chips) {
  const p = g.attributes.position, nr = g.attributes.normal;
  const moved = new Uint8Array(p.count);
  const v = new THREE.Vector3(), d = new THREE.Vector3(), lat = new THREE.Vector3();
  for (const C of chips) {
    const c = new THREE.Vector3(...C.c), dir = new THREE.Vector3(...C.dir).normalize();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      d.subVectors(v, c);
      const sd = d.dot(dir);
      lat.copy(d).addScaledVector(dir, -sd);
      const l = lat.length() / C.rc;
      if (l >= 1) continue;
      const wav = 0.72 + 0.56 * (noise.noise3(v.x * 90 + C.seed, v.y * 90, v.z * 90) * 0.5 + 0.5);
      const deff = C.depth * (1 - l * l) * wav;
      if (sd > -deff) { v.addScaledVector(dir, -(sd + deff)); p.setXYZ(i, v.x, v.y, v.z); moved[i] = 1; }
    }
  }
  const a = new THREE.Vector3(), b = new THREE.Vector3(), cc = new THREE.Vector3();
  for (let t = 0; t < p.count; t += 3) {
    if (!(moved[t] | moved[t + 1] | moved[t + 2])) continue;
    a.fromBufferAttribute(p, t); b.fromBufferAttribute(p, t + 1); cc.fromBufferAttribute(p, t + 2);
    b.sub(a); cc.sub(a); b.cross(cc);
    if (b.lengthSq() < 1e-16) continue;
    b.normalize();
    for (let k = 0; k < 3; k++) nr.setXYZ(t + k, b.x, b.y, b.z);
  }
  p.needsUpdate = true; nr.needsUpdate = true;
  return g;
}

/** Per-piece constant attribute for the library's per-stone variation (userData.slabVar). */
function slabAttr(g, v) { g.setAttribute('mlSlab', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(v), 1)); return g; }
/** Inert EDGE attribute (w = 1 -> the EDGE block is off) for smooth parts merged with edged ones (drum nails). */
function noEdgeAttr(g) { const a = new Float32Array(g.attributes.position.count * 4); for (let i = 0; i < a.length; i += 4) { a[i] = a[i + 1] = a[i + 2] = 9999; a[i + 3] = 1; } g.setAttribute('mlEdge', new THREE.Float32BufferAttribute(a, 4)); return g; }

/** Finish one dressed piece: non-indexed, hand-dressed waviness, chips, per-stone value, crease attribute for EDGE. */
function dressed(ctx, g, { seed, chips = [], slab, jitterAmp = 0.0012, angle = 40 }) {
  const M = ctx.mats;
  if (g.index) g = g.toNonIndexed();
  M.deperf.jitter(g, { amp: jitterAmp, scale: 0.16, seed });
  if (chips.length) cutChips(g, chips);
  slabAttr(g, slab);
  return M.edges(g, { angle });
}

/** chips on a lathe arris at profile point (r, y) with outward bisector (dr, dy) (unnormalised), at angles phs (world). */
function latheChips(cx, cy, cz, r, y, dr, dy, list) {
  return list.map(([ph, rc, depth], k) => ({ c: [cx + r * Math.cos(ph), cy + y, cz + r * Math.sin(ph)], dir: [dr * Math.cos(ph), dy, dr * Math.sin(ph)], rc, depth, seed: k * 13.7 + ph }));
}

/** Small domed drum nails (鼓钉) in a ring on a drum stool (smooth: no EDGE). */
function drumNails(cx, cy, cz, ring, y, n, rot, slab) {
  const dome = new THREE.SphereGeometry(1, 10, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  const out = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3();
  for (let k = 0; k < n; k++) {
    const ph = rot + k / n * Math.PI * 2;
    dir.set(Math.cos(ph), 0, Math.sin(ph));
    q.setFromUnitVectors(up, dir);
    const g = dome.clone();
    g.applyMatrix4(m.compose(new THREE.Vector3(cx + Math.cos(ph) * (ring - 0.002), cy + y, cz + Math.sin(ph) * (ring - 0.002)), q, new THREE.Vector3(0.0105, 0.0065, 0.0105)));
    out.push(g);
  }
  const g = mergeGeometries(out.map((x) => x.toNonIndexed()), false);
  const p = g.attributes.position, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) + p.getZ(i); uv[i * 2 + 1] = p.getY(i); }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  slabAttr(g, slab); noEdgeAttr(g);
  return g;
}

/** Edge-chamfered box (chamfer c on all 12 edges), faces subdivided ~0.1 m, flat-shaded, box UVs, centred at origin. */
export function chamferedBox(w, h, d, c, step = 0.1) {
  const E = [w / 2, h / 2, d / 2];
  const pos = [], nrm = [];
  const V = (a, va, b, vb, cc, vc) => { const q = [0, 0, 0]; q[a] = va; q[b] = vb; q[cc] = vc; return q; };
  const quad = (A, B, C, Dd, n) => {   // bilinear patch A-B-C-D, subdivided ~step
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const nu = Math.max(1, Math.round(dist(A, B) / step)), nv = Math.max(1, Math.round(dist(A, Dd) / step));
    const P = (u, v) => [0, 1, 2].map((k) => A[k] + (B[k] - A[k]) * u + (Dd[k] - A[k]) * v + (C[k] - B[k] - Dd[k] + A[k]) * u * v);
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const p00 = P(i / nu, j / nv), p10 = P((i + 1) / nu, j / nv), p11 = P((i + 1) / nu, (j + 1) / nv), p01 = P(i / nu, (j + 1) / nv);
      for (const q of [p00, p10, p11, p00, p11, p01]) { pos.push(...q); nrm.push(...n); }
    }
  };
  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, cc = (a + 2) % 3;
    for (const s of [-1, 1]) {
      // main face (inset by the chamfer on all sides)
      const n = [0, 0, 0]; n[a] = s;
      const fb = E[b] - c, fc = E[cc] - c;
      quad(V(a, s * E[a], b, -fb, cc, -fc), V(a, s * E[a], b, fb, cc, -fc), V(a, s * E[a], b, fb, cc, fc), V(a, s * E[a], b, -fb, cc, fc), n);
      // chamfer strips on the edges between axis a and axis b (running along cc)
      for (const t of [-1, 1]) {
        const m = [0, 0, 0]; m[a] = s * Math.SQRT1_2; m[b] = t * Math.SQRT1_2;
        quad(V(a, s * E[a], b, t * fb, cc, -fc), V(a, s * E[a], b, t * fb, cc, fc), V(a, s * (E[a] - c), b, t * E[b], cc, fc), V(a, s * (E[a] - c), b, t * E[b], cc, -fc), m);
      }
    }
  }
  // corner triangles
  const s3 = 1 / Math.sqrt(3);
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const A = [sx * E[0], sy * (E[1] - c), sz * (E[2] - c)], B = [sx * (E[0] - c), sy * E[1], sz * (E[2] - c)], C = [sx * (E[0] - c), sy * (E[1] - c), sz * E[2]];
    for (const q of [A, B, C]) { pos.push(...q); nrm.push(sx * s3, sy * s3, sz * s3); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  // winding from the stored normals (non-indexed)
  const p = g.attributes.position, nn = g.attributes.normal;
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3();
  for (let t = 0; t < p.count; t += 3) {
    A.fromBufferAttribute(p, t); B.fromBufferAttribute(p, t + 1); C.fromBufferAttribute(p, t + 2); N.fromBufferAttribute(nn, t);
    if (B.clone().sub(A).cross(C.clone().sub(A)).dot(N) < 0) { p.setXYZ(t + 1, C.x, C.y, C.z); p.setXYZ(t + 2, B.x, B.y, B.z); }
  }
  return g;
}

/** Granite drum table with four drum stools (鼓墩), for the south grove. */
export function buildStoneTable(ctx, root, mat, pos) {
  const { groundHeight, PATHS } = ctx.layout;
  let [x0, z0] = pos;
  let approach = Math.PI * 1.25;
  // the stepping-stone path that arrives at the table sets the orientation of the stools
  const path = PATHS.find((p) => { const e = p.pts[p.pts.length - 1]; return Math.hypot(e[0] - x0, e[1] - z0) < 1.6; });
  if (path) {
    const e = path.pts[path.pts.length - 1];
    approach = Math.atan2(e[1] - z0, e[0] - x0);
    if (Math.hypot(e[0] - x0, e[1] - z0) < 0.75) {   // never stand the table on the last stepping stone
      const q = path.pts[path.pts.length - 2], dx = e[0] - q[0], dz = e[1] - q[1], l = Math.hypot(dx, dz) || 1;
      x0 = e[0] + dx / l * 0.95; z0 = e[1] + dz / l * 0.95;
    }
  }
  const g0 = groundHeight(x0, z0);
  const r = rng(808);
  const geos = [];
  // r3b: crisp hand-dressed profiles (hard creases -> library EDGE bevel / chips / worn arrises), a few REAL chips on the
  // exposed arrises, slight waviness, settled tilt; 鼓钉 drum-nail rows on the stools
  const pedP = [[0.0, -0.08, 1], [0.29, -0.08, 1], [0.29, 0.035, 1], [0.276, 0.05, 1], [0.262, 0.05, 1], [0.25, 0.08], [0.232, 0.12], [0.215, 0.17], [0.204, 0.3], [0.206, 0.45], [0.196, 0.56], [0.18, 0.62, 1], [0.205, 0.625, 1], [0.205, 0.668, 1], [0.0, 0.668]];
  const topP = [[0.0, 0.665, 1], [0.39, 0.665, 1], [0.425, 0.69, 1], [0.43, 0.752, 1], [0.419, 0.773, 1], [0.0, 0.777]];
  const ph0 = r() * 6.28;
  const tableM = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(r.range(-0.006, 0.006), 0, r.range(-0.006, 0.006))).setPosition(x0, g0, z0);
  const ped = dressed(ctx, latheHard(pedP, 120, { uvOff: [r() * 3, r() * 3], uvRot: 0.8 }), { seed: 11, slab: r(), chips: latheChips(0, 0, 0, 0.286, 0.04, 1, 0.8, [[ph0 + 1.1, 0.032, 0.011]]) });
  const top = dressed(ctx, latheHard(topP, 200, { uvOff: [r() * 3, r() * 3], uvRot: 0.8 }), { seed: 12, slab: r(), chips: [
    ...latheChips(0, 0, 0, 0.427, 0.762, 1, 0.75, [[ph0, 0.034, 0.012], [ph0 + 2.3, 0.022, 0.008], [ph0 + 4.05, 0.03, 0.011]]),
    ...latheChips(0, 0, 0, 0.428, 0.69, 1, -0.5, [[ph0 + 3.1, 0.026, 0.009]]) ] });
  for (const g of [ped, top]) { g.applyMatrix4(tableM); geos.push(g); }
  // stools: 鼓墩 barrel drums with beaded rims and two rows of drum nails
  // (beads are soft rolls, < 40 deg between segments: only the seat arris and the buried foot are EDGE creases - narrow
  // crease-bounded strips made the EDGE bevel zig-zag)
  const stoolP = [[0.0, -0.06, 1], [0.152, -0.06, 1], [0.152, 0.0, 1], [0.158, 0.006], [0.165, 0.01], [0.1715, 0.017], [0.1745, 0.026], [0.1735, 0.035], [0.169, 0.043], [0.166, 0.05], [0.168, 0.062], [0.174, 0.09], [0.186, 0.15], [0.192, 0.222], [0.186, 0.295], [0.174, 0.355], [0.166, 0.388], [0.1695, 0.396], [0.1755, 0.405], [0.1775, 0.415], [0.1755, 0.424], [0.17, 0.43], [0.161, 0.433], [0.152, 0.446, 1], [0.0, 0.45]];
  const stools = [];
  const base = approach + Math.PI / 4;
  for (let k = 0; k < 4; k++) {
    const a = base + k * Math.PI / 2 + r.range(-0.16, 0.16);
    const d = 0.72 + r.range(-0.04, 0.08);
    const sx = x0 + Math.cos(a) * d, sz = z0 + Math.sin(a) * d;
    const slab = r();
    const chips = k % 2 === 0 ? latheChips(0, 0, 0, 0.156, 0.44, 1, 1, [[r() * 6.28, 0.026, 0.009]]) : latheChips(0, 0, 0, 0.165, 0.006, 1, 0.6, [[r() * 6.28, 0.024, 0.008]]);
    const g = dressed(ctx, latheHard(stoolP, 120, { uvOff: [r() * 3, r() * 3], uvRot: 0.8 + r() * 0.4 }), { seed: 20 + k, slab, chips });
    const nails = [drumNails(0, 0, 0, 0.17, 0.075, 18, r() * 0.3, slab), drumNails(0, 0, 0, 0.17, 0.37, 18, r() * 0.3, slab)];
    // slight settling tilt
    const gy = groundHeight(sx, sz);
    const sm = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(r.range(-0.018, 0.018), r() * 6.28, r.range(-0.018, 0.018))).setPosition(sx, gy - r.range(0.0, 0.015), sz);
    for (const x of [g, ...nails]) { x.applyMatrix4(sm); geos.push(x); }
    stools.push([sx, sz]);
  }
  const mesh = new THREE.Mesh(mergeGeometries(geos, false), mat);
  mesh.name = 'stoneTable';
  ctx.tag(mesh, { terrainFeature: true });
  root.add(mesh);
  ctx.collision.addCylinder(x0, z0, 0.43, g0, g0 + 0.78);
  for (const [sx, sz] of stools) ctx.collision.addCylinder(sx, sz, 0.19, g0, g0 + 0.45);
  return mesh;
}

/**
 * r3b: the 峰石 plinth as a hand-dressed granite block (was an organic SDF lump that read as soap): crisp 2 cm chamfers,
 * slightly wavy faces, two knocked corners, library granite (4K + parallax + EDGE + GRIME). size [w, h, d] (m), centre,
 * yaw; returns the mesh. The feature stone stands in it, so the top is kept exactly at centre.y + h / 2.
 */
export function buildPlinth(ctx, root, mat, { size, center, yaw }) {
  const [w, h, d] = size;
  let g = chamferedBox(w, h, d, 0.022, 0.08);
  ctx.mats.deperf.boxUV(g);
  const W = w / 2, H = h / 2, D = d / 2;
  const chips = [
    { c: [W - 0.012, H - 0.012, D - 0.012], dir: [1, 0.9, 1], rc: 0.05, depth: 0.016, seed: 3 },
    { c: [-W + 0.012, H - 0.03, -D + 0.012], dir: [-1, 0.5, -1], rc: 0.04, depth: 0.012, seed: 7 },
    { c: [-W + 0.01, H - 0.01, 0.12], dir: [-1, 1, 0], rc: 0.035, depth: 0.009, seed: 9 },
  ];
  g = dressed(ctx, g, { seed: 41, slab: 0.37, chips, jitterAmp: 0.0025 });
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(center[0], center[1], center[2]));
  g.computeBoundingBox(); g.computeBoundingSphere();
  const m = new THREE.Mesh(g, mat);
  m.name = 'featurePlinth';
  ctx.tag(m, { terrainFeature: true });
  root.add(m);
  return m;
}

/** Pebble bed and low granite curb ring around the feature stone's plinth. */
export function buildPebbleBed(ctx, root, graniteMat, center, opts = {}) {
  const [cx, cz] = center;
  const R0 = opts.inner ?? 0.62, R1 = opts.outer ?? 0.86;
  const r = rng(515);
  // curb: 9 curved granite segments with irregular joints; r3b: crisp chamfered arrises (library EDGE), closed ends,
  // each segment slightly settled (tilt / twist / height), a chip here and there
  const nseg = 9, geos = [];
  const prof = [[R1 - 0.1, -0.05, 1], [R1 - 0.1, 0.069, 1], [R1 - 0.088, 0.083, 1], [R1 - 0.014, 0.083, 1], [R1, 0.07, 1], [R1, -0.05, 1]];
  for (let k = 0; k < nseg; k++) {
    const gap = r.range(0.006, 0.016);
    const phiStart = k * Math.PI * 2 / nseg + gap / 2 + r.range(-0.004, 0.004), phiLength = Math.PI * 2 / nseg - gap;
    const mid = phiStart + phiLength / 2;
    const chips = r() < 0.45 ? latheChips(0, 0, 0, R1 - 0.006, 0.078, 1, 1, [[phiStart + phiLength * (r() < 0.5 ? 0.04 : 0.96), 0.03, 0.01]]) : [];
    let g = latheHard(prof, 26, { phiStart, phiLength, caps: true, uvOff: [r() * 3, r() * 3] });
    g = dressed(ctx, g, { seed: 30 + k, slab: r(), chips, jitterAmp: 0.0015 });
    // settle: tilt about the segment's own tangent / radial axes, around its middle
    const cxm = Math.cos(mid) * (R1 - 0.05), czm = Math.sin(mid) * (R1 - 0.05);
    const m = new THREE.Matrix4().makeTranslation(-cxm, 0, -czm)
      .premultiply(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(Math.cos(mid), 0, Math.sin(mid)), r.range(-0.012, 0.012)))
      .premultiply(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(-Math.sin(mid), 0, Math.cos(mid)), r.range(-0.01, 0.01)))
      .premultiply(new THREE.Matrix4().makeTranslation(cxm + cx, r.range(-0.008, 0.006), czm + cz));
    g.applyMatrix4(m);
    geos.push(g);
  }
  const curb = new THREE.Mesh(mergeGeometries(geos, false), graniteMat);
  curb.name = 'featureCurb';
  ctx.tag(curb, { terrainFeature: true, noCastShadow: true });
  root.add(curb);
  // pebbles: river cobbles set loose in the bed (instanced), greys with a few dark & pale ones
  // r3: detail 2 with smooth (analytic ellipsoid) normals - the flat-shaded detail-1 icosahedra read as faceted gems at 1 m
  const peb = new THREE.IcosahedronGeometry(1, 2);
  const pp = peb.attributes.position;
  const pn = new Float32Array(pp.count * 3);
  for (let i = 0; i < pp.count; i++) { // squash & dent a little
    const x = pp.getX(i), y = pp.getY(i), z = pp.getZ(i);
    const f = 1 + 0.08 * noise.noise3(x * 1.7, y * 1.7, z * 1.7);
    pp.setXYZ(i, x * f, y * f * 0.62, z * f);
    const L = Math.hypot(x, y / 0.62, z) || 1; pn[i * 3] = x / L; pn[i * 3 + 1] = y / 0.62 / L; pn[i * 3 + 2] = z / L;
  }
  peb.setAttribute('normal', new THREE.BufferAttribute(pn, 3));
  const rock = new Float32Array(pp.count * 4);
  for (let i = 0; i < pp.count; i++) { rock[i * 4] = 0.55 + 0.45 * Math.min(1, (pp.getY(i) + 0.6) / 1.0); rock[i * 4 + 1] = 0.6; rock[i * 4 + 2] = 6.5; }   // kind 6 = pebble
  peb.setAttribute('aRock', new THREE.BufferAttribute(rock, 4));
  const uvs = new Float32Array(pp.count * 2); for (let i = 0; i < pp.count; i++) { uvs[i * 2] = pp.getX(i) * 0.05; uvs[i * 2 + 1] = pp.getZ(i) * 0.05; }
  peb.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  const count = opts.count ?? 420;
  const im = new THREE.InstancedMesh(peb, opts.pebbleMat, count);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  let n = 0;
  for (let k = 0; k < count * 3 && n < count; k++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r.range((R0 - 0.02) ** 2, (R1 - 0.12) ** 2));
    // r3b: river cobbles of mixed habit (flat discs, eggs, a few chunky), settled into the bed, muted greys
    const sz = r.range(0.022, 0.05) * (r() < 0.12 ? 1.45 : 1);
    const habit = r();
    const fy = habit < 0.45 ? r.range(0.5, 0.7) : habit < 0.85 ? r.range(0.75, 1.0) : r.range(1.0, 1.25);
    p.set(cx + Math.cos(a) * d, 0.006 + sz * 0.62 * fy * r.range(0.25, 0.6), cz + Math.sin(a) * d);
    e.set(r.range(-0.25, 0.25), r() * 6.28, r.range(-0.25, 0.25));
    q.setFromEuler(e);
    s.set(sz * r.range(1.05, 1.6), sz * fy, sz * r.range(0.8, 1.15));
    m4.compose(p, q, s);
    im.setMatrixAt(n, m4);
    const t = r();
    if (t < 0.08) col.setRGB(0.085, 0.085, 0.09); else if (t < 0.17) col.setRGB(0.36, 0.345, 0.32); else if (t < 0.24) { const v = r.range(0.17, 0.24); col.setRGB(v * 1.08, v, v * 0.86); } else { const v = r.range(0.13, 0.27); col.setRGB(v * 0.97, v, v * 1.04); }
    im.setColorAt(n, col);
    n++;
  }
  im.count = n;
  im.name = 'featurePebbles';
  ctx.tag(im, { noCastShadow: true });
  root.add(im);
  return { curb, pebbles: im };
}

/** Mossy soil beds inside the rock planters (top at soilY). Rendered with the shared rock program (aRock kind 10, w = rim). */
export function buildPlanterBeds(ctx, root, soils, mat) {
  const soilGeos = [];
  for (const S of soils) {
    const r = rng(S.seed);
    const seg = 48, rings = 7;
    const pos = [], idx = [], uv = [], rk = [];
    for (let j = 0; j <= rings; j++) {
      const t = j / rings;
      for (let i = 0; i < seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        const rr = S.r * t * (1 + 0.05 * noise.noise2(Math.cos(a) * 2 + S.seed, Math.sin(a) * 2));
        const x = S.x + Math.cos(a) * rr, z = S.z + Math.sin(a) * rr;
        const dome = 0.018 * (1 - t * t) - 0.11 * Math.max(0, t - 0.8) / 0.2;
        const y = S.y + dome + 0.012 * noise.noise2(x * 6, z * 6);
        pos.push(x, y, z); uv.push(x, z); rk.push(1, 0.5, 10.5, Math.max(0, (t - 0.55) / 0.45));
        if (j === 0) break;
      }
    }
    // indices: centre fan + rings
    for (let i = 0; i < seg; i++) idx.push(0, 1 + ((i + 1) % seg), 1 + i);
    for (let j = 1; j < rings; j++) {
      const a0 = 1 + (j - 1) * seg, a1 = 1 + j * seg;
      for (let i = 0; i < seg; i++) {
        const i1 = (i + 1) % seg;
        idx.push(a0 + i, a0 + i1, a1 + i, a0 + i1, a1 + i1, a1 + i);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aRock', new THREE.Float32BufferAttribute(rk, 4));
    g.setIndex(idx); g.computeVertexNormals();
    soilGeos.push(g);
    void r;
  }
  const soil = single(mergeGeometries(soilGeos, false), mat);
  soil.name = 'planterSoil';
  ctx.tag(soil, { noCastShadow: true });
  root.add(soil);
  const moss = null;
  for (const S of soils) ctx.collision.addCylinder(S.x, S.z, S.r + 0.42, -0.05, S.y + 0.15);   // whole bed incl. rim
  return { soil, moss };
}
