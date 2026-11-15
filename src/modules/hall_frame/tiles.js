// hall_frame — REAL roof tiles: every 蝴蝶瓦 pan (底瓦) and cover (盖瓦) is an instanced curved shell with
// thickness, laid 压七露三 (each tile's lower end rests on the tile below, so the courses step by one tile
// thickness), with per-tile jitter. Eave course = 滴水 (pan with a hanging 如意 lip) and 花边 (cover with a
// rimmed face plate). Ridge 正脊: 滚筒 cover-tile rolls, 瓦条 fillets of flat tiles, on-edge 立瓦 leaning toward
// the centre, lime 盖头灰 cap, large scrolled 纹头 ends and a pierced 中堆 of tiles in the 古钱 (coin) pattern.
// Instances carry aTile = (kind, moss, soot, seed) for the shared weathering shader (hfmat.js).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { extrude, bandPolygon, loft, roundRect, boxMM, finish, shade } from './geom.js';
import { KIND } from './hfmat.js';
import { noise } from '../../core/util.js';

const V3 = THREE.Vector3;
const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// ------------------------------------------------------------------ tile dimensions (Suzhou 小青瓦)
export const PAN = { W: 0.200, L: 0.200, sag: 0.030, t: 0.011, taper: 0.05 };
export const COV = { W: 0.170, L: 0.190, rise: 0.042, t: 0.011, taper: 0.04 };

// ------------------------------------------------------------------ indexed shell builder
/**
 * Curved tile shell. Local frame: x across, y up (bed normal), z along: 0 = upper (narrow) end, L = lower end.
 * prof(a) = underside height at across-parameter a in [-1,1]. faces: { top, bottom, low, up, sides }.
 */
function shell({ W, L, t, taper = 0, nx = 8, nz = 3, prof, dprof, faces }) {
  const P = [], N = [], U = [], A = [], I = [];
  const hw = (z) => (W / 2) * (1 - taper * (1 - z / L));
  const pt = (a, z, top) => {
    const h = hw(z), y = prof(a), dy = dprof(a);         // dy = d(prof)/da
    let nx_ = -dy, ny_ = h; const l = Math.hypot(nx_, ny_); nx_ /= l; ny_ /= l;   // curve normal (up side)
    const o = top ? t : 0;
    return { p: [a * h + nx_ * o, y + ny_ * o, z], n: [nx_, ny_, 0], tan: [h / l * 1, dy / l * 1] };
  };
  const vtx = (p, n, u, v, la, lb) => { P.push(p[0], p[1], p[2]); N.push(n[0], n[1], n[2]); U.push(u, v); A.push(la, lb); return P.length / 3 - 1; };
  const as = []; for (let i = 0; i <= nx; i++) as.push(-1 + 2 * i / nx);
  const zs = []; for (let j = 0; j <= nz; j++) zs.push(L * j / nz);
  const surf = (top) => {
    const base = P.length / 3;
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const q = pt(as[i], zs[j], top);
      const n = top ? q.n : [-q.n[0], -q.n[1], 0];
      vtx(q.p, n, q.p[0] + 0.5, zs[j], as[i] * 0.5 + 0.5, zs[j] / L);
    }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const a = base + j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
      if (top) I.push(a, c, b, b, c, d); else I.push(a, b, c, b, d, c);
    }
  };
  const end = (z, sgn) => {
    const base = P.length / 3;
    for (let i = 0; i <= nx; i++) {
      const qb = pt(as[i], z, false), qt = pt(as[i], z, true);
      vtx(qb.p, [0, 0, sgn], qb.p[0] + 0.5, 0, as[i] * 0.5 + 0.5, z / L);
      vtx(qt.p, [0, 0, sgn], qt.p[0] + 0.5, t, as[i] * 0.5 + 0.5, z / L);
    }
    for (let i = 0; i < nx; i++) {
      const b0 = base + i * 2, t0 = b0 + 1, b1 = b0 + 2, t1 = b0 + 3;
      if (sgn > 0) I.push(b0, b1, t0, b1, t1, t0); else I.push(b0, t0, b1, b1, t0, t1);
    }
  };
  const side = (a) => {
    const base = P.length / 3;
    for (let j = 0; j <= nz; j++) {
      const qb = pt(a, zs[j], false), qt = pt(a, zs[j], true);
      // outward normal = curve tangent * sign(a)
      const tx = qb.tan[0] * Math.sign(a), ty = qb.tan[1] * Math.sign(a);
      vtx(qb.p, [tx, ty, 0], zs[j], 0, a * 0.5 + 0.5, zs[j] / L);
      vtx(qt.p, [tx, ty, 0], zs[j], t, a * 0.5 + 0.5, zs[j] / L);
    }
    for (let j = 0; j < nz; j++) {
      const b0 = base + j * 2, t0 = b0 + 1, b1 = b0 + 2, t1 = b0 + 3;
      if (a > 0) I.push(b0, t0, b1, b1, t0, t1); else I.push(b0, b1, t0, b1, t1, t0);
    }
  };
  if (faces.top) surf(true);
  if (faces.bottom) surf(false);
  if (faces.low) end(L, 1);
  if (faces.up) end(0, -1);
  if (faces.sides) { side(1); side(-1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setAttribute('aLoc', new THREE.Float32BufferAttribute(A, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(P.length).fill(1), 3));
  g.setIndex(I);
  return g;
}
const panProf = (sag) => [(a) => sag * a * a, (a) => 2 * sag * a];
const covProf = (rise) => [(a) => rise * (1 - a * a), (a) => -2 * rise * a];

export function panGeo(full = false) {
  const [prof, dprof] = panProf(PAN.sag);
  return shell({ ...PAN, prof, dprof, nx: 8, nz: full ? 2 : 3, faces: full ? { top: 1, bottom: 1, low: 1, up: 1, sides: 1 } : { top: 1, low: 1 } });
}
export function coverGeo(full = false) {
  const [prof, dprof] = covProf(COV.rise);
  return shell({ ...COV, prof, dprof, nx: 8, nz: full ? 2 : 3, faces: full ? { top: 1, bottom: 1, low: 1, up: 1, sides: 1 } : { top: 1, low: 1, sides: 1 } });
}
/** flat tile (瓦条 / 中堆 frame bricks): W x L x t slab, centred in x, z 0..L */
export function flatGeo(W = 0.075, L = 0.2, t = 0.012) {
  return shell({ W, L, t, taper: 0, nx: 1, nz: 1, prof: () => 0, dprof: () => 0, faces: { top: 1, bottom: 1, low: 1, up: 1, sides: 1 } });
}

/** convert an extruded / merged part to the tile layout (indexed not required) */
function asTilePart(g, loc = [0.5, 1]) {
  const ng = g.index ? g.toNonIndexed() : g;
  if (!ng.attributes.normal) ng.computeVertexNormals();
  const n = ng.attributes.position.count;
  if (!ng.attributes.uv) ng.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!ng.attributes.color) ng.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  if (!ng.attributes.aLoc) {
    const a = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { a[i * 2] = loc[0]; a[i * 2 + 1] = loc[1]; }
    ng.setAttribute('aLoc', new THREE.BufferAttribute(a, 2));
  }
  for (const k of Object.keys(ng.attributes)) if (!['position', 'normal', 'uv', 'color', 'aLoc'].includes(k)) ng.deleteAttribute(k);
  return ng;
}
function nonIndexed(g) { const ng = g.index ? g.toNonIndexed() : g; return ng; }

/** 滴水: full pan shell + hanging 如意 lip with a raised border and a small relief rosette. Lip tip returned. */
export function dishuiGeo() {
  const parts = [nonIndexed(panGeo(true))];
  const W = PAN.W, sag = PAN.sag, L = PAN.L;
  const top = []; for (let i = 0; i <= 10; i++) { const a = 1 - 2 * i / 10; top.push([a * W / 2, sag * a * a + 0.004]); }
  const low = [[-W / 2, 0.012], [-W * 0.49, -0.006], [-W * 0.44, -0.022], [-W * 0.36, -0.036], [-W * 0.26, -0.046], [-W * 0.15, -0.052],
    [-0.034, -0.056], [-0.016, -0.061], [0, -0.071]];
  const curtain = [...low, ...low.slice(0, -1).reverse().map(([x, y]) => [-x, y])];
  const outline = [...curtain, ...top.slice(1, -1)];
  const phi = -0.36, T = 0.013;
  const place = (g, dz) => { g.translate(0, 0, dz); g.rotateX(phi); g.translate(0, 0.002, L - 0.004); return g; };
  parts.push(place(extrude(outline, T, 'xy', [0, 0, 0], { bevel: 0.0035, bevelSegments: 1, curveSegments: 4 }), 0));
  // raised border following the curtain, inset 9 mm
  const inset = curtain.map(([x, y]) => [x * 0.9, y * 0.86 + 0.006]).slice(1, -1);
  parts.push(place(extrude(bandPolygon(inset, 0.0028), 0.006, 'xy', [0, 0, 0], { bevel: 0.0012, bevelSegments: 1 }), T / 2 + 0.0015));
  // relief rosette (four lobes) in the centre of the lip
  const ros = []; for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; const rr = 0.012 + 0.005 * Math.cos(4 * a); ros.push([rr * Math.cos(a), -0.03 + rr * Math.sin(a) * 0.85]); }
  parts.push(place(extrude(ros, 0.006, 'xy', [0, 0, 0], { bevel: 0.0015, bevelSegments: 1 }), T / 2 + 0.0015));
  const g = mergeGeometries(parts.map((p) => asTilePart(p, [0.5, 1])), false);
  // lowest point of the lip (drip origin), in tile-local coordinates
  const tip = new V3(0, -0.071, 0).applyAxisAngle(new V3(1, 0, 0), phi).add(new V3(0, 0.002, L - 0.004));
  return { geo: g, tip };
}
/** 花边: full cover shell + face plate following the arc, raised rim band and a central rosette. */
export function huabianGeo() {
  const parts = [nonIndexed(coverGeo(true))];
  const W = COV.W, rise = COV.rise, t = COV.t, L = COV.L;
  const ro = W / 2 + t + 0.004;
  const top = []; for (let i = 0; i <= 12; i++) { const a = Math.PI * (i / 12); top.push([ro * Math.cos(a), (rise + t + 0.005) * Math.sin(a) + 0.002]); }
  const bottom = [[-ro, -0.004], [-0.05, -0.015], [0, -0.019], [0.05, -0.015], [ro, -0.004]];
  const phi = -0.12, T = 0.014;
  const place = (g, dz) => { g.translate(0, 0, dz); g.rotateX(phi); g.translate(0, 0, L - 0.002); return g; };
  parts.push(place(extrude([...bottom, ...top.slice(1, -1)], T, 'xy', [0, 0, 0], { bevel: 0.0035, bevelSegments: 1, curveSegments: 4 }), 0));
  const arc = []; for (let i = 0; i <= 10; i++) { const a = Math.PI * (0.04 + 0.92 * i / 10); arc.push([(ro - 0.012) * Math.cos(a), (rise + t - 0.006) * Math.sin(a)]); }
  parts.push(place(extrude(bandPolygon(arc, 0.003), 0.006, 'xy', [0, 0, 0], { bevel: 0.0012, bevelSegments: 1 }), T / 2 + 0.0015));
  const ros = []; for (let i = 0; i < 30; i++) { const a = (i / 30) * Math.PI * 2; const rr = 0.014 + 0.005 * Math.cos(5 * a); ros.push([rr * Math.cos(a), 0.022 + rr * Math.sin(a) * 0.9]); }
  parts.push(place(extrude(ros, 0.007, 'xy', [0, 0, 0], { bevel: 0.0015, bevelSegments: 1 }), T / 2 + 0.0015));
  return { geo: mergeGeometries(parts.map((p) => asTilePart(p, [0.5, 1])), false) };
}

// ------------------------------------------------------------------ helpers
const _X = new V3(), _Y = new V3(), _Z = new V3(), _e = new THREE.Euler(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
/** matrix with basis (X,Y,Z) at P, then local jitter rotation (rx, ry, rz) */
function basisM(X, Y, Z, P, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Matrix4().makeBasis(X, Y, Z).setPosition(P);
  if (rx || ry || rz) { _e.set(rx, ry, rz, 'XYZ'); _m.makeRotationFromEuler(_e); m.multiply(_m); }
  return m;
}

// ================================================================== ROOF FIELD
/**
 * Lay both slopes. S = spec. Returns { pans, covers, dishui, huabian } item lists, mortar geometry (lime), eave tips.
 */
export function layRoofTiles(S, r) {
  const L = S.LANE, H = S.H;
  // slope length along the smoothed bed G (from the ridge)
  const NS = 600, ZMAX = 5.6, dz = ZMAX / NS;
  const sT = new Float64Array(NS + 1);
  for (let i = 1; i <= NS; i++) { const z0 = (i - 1) * dz, z1 = i * dz; sT[i] = sT[i - 1] + Math.hypot(dz, S.G(z1) - S.G(z0)); }
  const sAt = (az) => { const f = Math.min(NS - 1e-6, Math.max(0, az / dz)), i = Math.floor(f); return sT[i] + (sT[i + 1] - sT[i]) * (f - i); };
  const azAt = (s) => { // inverse (binary search)
    let lo = 0, hi = NS;
    if (s <= 0) return 0; if (s >= sT[NS]) return ZMAX;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sT[mid] < s) lo = mid; else hi = mid; }
    return (lo + (s - sT[lo]) / (sT[hi] - sT[lo])) * dz;
  };
  const dG = (az) => (S.G(Math.min(ZMAX, az + 0.01)) - S.G(Math.max(0, az - 0.01))) / 0.02;

  const lanes = [];
  const kMax = Math.floor((S.GW.hoodInner - 0.05) / L);
  const z0Main = 0.08;
  for (let k = -kMax; k <= kMax; k++) lanes.push({ type: 'pan', x: k * L, z0: z0Main });
  for (let k = -kMax - 1; k <= kMax; k++) lanes.push({ type: 'cov', x: (k + 0.5) * L, z0: z0Main });
  for (const s2 of [-1, 1]) {   // eave zone over the 垛头
    const z0 = S.GW.hoodFoot + 0.03;
    lanes.push({ type: 'pan', x: s2 * (kMax + 1) * L, z0 }, { type: 'pan', x: s2 * (kMax + 2) * L, z0 });
    lanes.push({ type: 'cov', x: s2 * (kMax + 1.5) * L, z0 }, { type: 'cov', x: s2 * (kMax + 2.5) * L, z0 });
  }
  const xOuter = (kMax + 2.5) * L;
  const out = { pans: [], covers: [], dishui: [], huabian: [], mortar: [], tips: { front: [], rear: [] }, lanes, sAt, azAt, xOuter, kMax };
  const AZ_EAVE = S.TILE_END + 0.10;              // lower end of the eave course (滴水 / 花边)
  const P = new V3(), Pu = new V3(), Pl = new V3();

  for (const sg of [1, -1]) {
    const X = new V3(sg, 0, 0);
    for (const ln of lanes) {
      const pan = ln.type === 'pan';
      const T = pan ? PAN : COV;
      const bedOff = pan ? -0.012 : 0.026;
      const ph = r() * 6.28, ph2 = r() * 6.28, tk = 0.86 + 0.24 * r();
      const laneMossK = 0.75 + 0.5 * r();
      const laneTone = 0.93 + 0.14 * r();                     // r3: lanes laid from different batches / wash differently
      // r5 (art#24): drip channels concentrate run-off in some pan lanes (spatially coherent along x, a few lanes wide):
      // darker damp lanes that grow toward the eave, readable at 10-30 m
      const ldN = 0.5 + 0.5 * noise.noise2(ln.x * 0.45 + sg * 3.3, 1.7) + 0.12 * noise.noise2(ln.x * 2.1 - sg, 4.4);
      const laneDamp = sm(0.5, 0.78, ldN) * (pan ? 1 : 0.75);   // bands ~0.5-1.5 m wide: pans + the covers flanking them
      const sEave = sAt(AZ_EAVE) + (r() - 0.5) * 0.006;
      const sTop = sAt(ln.z0);
      let sLo = sEave, course = 0;
      // r3b: lanes are laid by eye: a slow drift / skew of up to ~1.5 cm over the slope on top of the small wobble
      const skew = (r() - 0.5) * 0.006, ph3 = r() * 6.28;
      const wob = (az) => 0.006 * Math.sin(az * 1.3 + ph) + 0.004 * Math.sin(az * 3.7 + ph2) + skew * (az - 2.6) + 0.005 * Math.sin(az * 0.55 + ph3);
      const bed = (az, out_) => out_.set(ln.x + wob(az), S.G(az) + bedOff, sg * az);
      const nrm = (az, out_) => { const g = dG(az); return out_.set(0, 1, -sg * g).normalize(); };
      const Nl = new V3();
      while (true) {
        const e = 0.066 + (r() - 0.5) * 0.012;                // r3b: uneven courses (was ±4 mm)
        const Lt = T.L * (0.985 + 0.03 * r());
        const sUp = sLo - Lt;
        if (sUp < sTop) break;
        const azU = azAt(sUp), azL = azAt(sLo);
        const h0 = (T.t * Lt) / e;
        bed(azU, Pu);
        bed(azL, Pl); nrm(azL, Nl); Pl.addScaledVector(Nl, h0);
        const Z = new V3().subVectors(Pl, Pu).normalize();
        const Y = new V3().crossVectors(Z, X).normalize();
        P.copy(Pu); P.x += (r() - 0.5) * 0.012;
        P.addScaledVector(Y, (r() - 0.5) * 0.006);                // r3b: bedded a little high / low
        const eave = course === 0;
        // r3b: a few tiles have slipped down the slope out of line (frost, a careless foot)
        const slip = !eave && course > 2 && r() < 0.012;
        if (slip) P.addScaledVector(Z, 0.018 + 0.025 * r());
        const m = basisM(X, Y, Z, P, (r() - 0.5) * 0.02, (r() - 0.5) * (eave ? 0.025 : 0.05) + (slip ? (r() - 0.5) * 0.16 : 0), (r() - 0.5) * (eave ? 0.035 : 0.06));
        // ------------- weathering amounts
        const az = (azU + azL) / 2, ax = Math.abs(ln.x);
        const fb = 0.5 + 0.5 * noise.fbm2(ln.x * 0.45 + sg * 7.3, az * 0.55 + 3.1, 3);         // large patches
        const fb2 = 0.5 + 0.5 * noise.noise2(ln.x * 1.7 + 11, az * 2.3 - sg * 5);
        let moss = (sg < 0 ? 0.42 : 0.1)                            // north (rear) slope stays damp
          + 0.5 * sm(3.4, 5.25, az) * (sg < 0 ? 1.0 : 0.55)          // eaves: drip & splash
          + (pan ? 0.5 : 0.14) * sm(4.2, 5.15, az)                   // r3: pans within ~1 m of the eave silt up
          + 0.30 * sm(4.9, 5.6, ax)                                  // shaded by the gable hoods, coping drip
          + 0.18 * (1 - sm(0.25, 0.9, az));                          // ridge foot
        moss *= (0.35 + 1.1 * fb) * laneMossK * (pan ? 1.0 : 0.75);
        let soot = 0.25 + 0.55 * fb2 + 0.45 * (1 - sm(0.4, 2.6, az)) + 0.25 * sm(5.0, 5.6, ax);
        // r3: dark run-off streaks down-slope from the ridge ornaments (中堆 at the centre, 纹头 at both ends)
        const orn = Math.exp(-((ln.x / 0.5) ** 2)) * (1 - sm(0.6, 3.2, az)) + Math.exp(-(((ax - 5.3) / 0.35) ** 2)) * (1 - sm(0.6, 2.8, az));
        soot += 0.6 * orn + 0.45 * laneDamp;                       // r5: run-off streaks concentrate in the damp lanes
        // ------------- tint
        let c = tk * laneTone * (0.9 + 0.2 * r()) * (1 - 0.12 * sm(3.8, 5.3, az)) * (0.88 + 0.24 * fb);
        c *= 1 - 0.3 * laneDamp * (0.45 + 0.55 * sm(0.5, 4.8, az));
        // r5 (art#24): lichen-crusted, paler cover tiles near the ridge and along the verges (gable hoods), in broad
        // patches; carried in the tile colour so it reads from the court, the shader adds the colonies up close
        const lichK = pan ? 0 : (1 - sm(0.4, 1.8, az)) * (0.55 + 0.45 * fb) * (sg < 0 ? 1.0 : 0.7) + 0.6 * sm(4.75, 5.45, ax) * (0.4 + 0.6 * fb2);
        c *= 1 + 0.2 * Math.min(1, lichK);
        let col = [c * (1 - 0.18 * orn), c * (1 - 0.18 * orn) * (1 + 0.015 * lichK), c * 1.012 * (1 - 0.2 * orn) * (1 - 0.03 * lichK)];
        const rr = r();
        if (rr < 0.025) { col = [c * 0.74, c * 0.77, c * 0.86]; moss *= 0.25; soot *= 0.3; }          // replaced tile: darker, bluer, clean
        else if (rr < 0.05) { col = [c * 1.22, c * 1.22, c * 1.25]; moss *= 0.15; soot *= 0.25; }      // r3: newer replacement, lighter grey
        else if (rr < 0.07) { col = [c * 1.16, c * 1.09, c * 0.98]; }                                   // under-fired, brownish
        if (sg > 0 && r() < 0.06) col = col.map((v) => v * 1.08);                                        // sun-bleached
        const t = [eave ? (pan ? KIND.dishui : KIND.huabian) : (pan ? KIND.pan : KIND.cover), clamp01(moss), clamp01(soot), r() * 100];
        const item = { m, c: col, t };
        if (eave) {
          (pan ? out.dishui : out.huabian).push(item);
        } else (pan ? out.pans : out.covers).push(item);
        if (eave && pan) item.tipOf = sg;
        course++;
        sLo -= e;
      }
      // mortar mound under every cover lane: shows as a thin lime line along the cover rims (夹腮)
      if (!pan) {
        const st = [];
        const ns = Math.max(4, Math.ceil((AZ_EAVE - ln.z0) / 0.12));
        for (let i = 0; i <= ns; i++) {
          const az = ln.z0 + (AZ_EAVE - 0.03 - ln.z0) * (i / ns);
          const y = S.G(az);
          const hw = COV.W / 2 + 0.006, hr = 0.026 + 0.022;   // rim underside ~ bed + h0 - t/2
          const pts = [[-hw - 0.012, -0.002], [-hw, hr - 0.008], [-hw + 0.02, hr + 0.006], [hw - 0.02, hr + 0.006], [hw, hr - 0.008], [hw + 0.012, -0.002]].reverse();
          st.push({ c: new V3(ln.x + wob(az), y + 0.012, sg * az), pts });
        }
        // section in (x, y): loft along slope; ax = x (sg-adjusted so ax × ay = travel)
        const stations = st.map((q, i) => {
          const a = st[Math.max(0, i - 1)].c, b = st[Math.min(st.length - 1, i + 1)].c;
          const d = new V3().subVectors(b, a).normalize();
          const ay = new V3(0, 1, 0).sub(d.clone().multiplyScalar(d.y)).normalize();
          const ax = new V3().crossVectors(ay, d).normalize();
          return { c: q.c, ax, ay, pts: q.pts };
        });
        const g = loft(stations, { caps: [false, true] });
        const k0 = 0.62 + 0.12 * r();
        shade(g, (x, y, z) => { const az = Math.abs(z); return k0 * (1 - 0.25 * sm(4.2, 5.3, az)) * (0.85 + 0.15 * noise.noise2(x * 3, z * 2)); });
        out.mortar.push(g);
      }
    }
  }
  return out;
}

// ================================================================== RIDGE 正脊
/**
 * Returns { items: {liwa, guntong, flat, coin}, lime: [geometries], y0, top, X1 } in hall-local coordinates.
 */
export function layRidge(S, r) {
  const y0 = S.G(0) + 0.10;                 // above the cover crowns of the top courses
  const X1 = S.GW.hoodInner - 0.16;          // ridge body ends (纹头 beyond, against the hood)
  const items = { liwa: [], guntong: [], flat: [], coin: [] };
  const lime = [];
  const tint = (k = 1) => { const c = (0.86 + 0.24 * r()) * k; return [c, c, c * 1.01]; };
  const tt = (moss, soot) => [KIND.ridge, moss, soot, r() * 100];
  const CZ = 0.6;                           // 中堆 half-length
  let zd = null;
  const Y = {
    gun: 0.0, w1: 0.122, w2: 0.152, liwa: 0.166, liwaH: 0.205, w3: 0.374, cap: 0.392, capT: 0.455,
    zd: 0.66,                                // 中堆 top (frame)
  };

  // ---- mortar bed hugging both slopes + core between the rolls
  {
    const sec = [];
    const zs = [[0.42, -0.012], [0.35, 0.012], [0.27, 0.03], [0.19, 0.05], [0.11, 0.065]];
    for (const [z, k] of zs) sec.push([-z, Math.min(S.Gt(z) - y0 + k, 0.07)]);
    sec.push([0.0, 0.075]);
    for (const [z, k] of zs.slice().reverse()) sec.push([z, Math.min(S.Gt(z) - y0 + k, 0.07)]);
    // section (z,y) lofted along +x: ax = (0,0,-1) so ax × ay = +x ; z flips
    const secXY = sec.map(([z, y]) => [-z, y]).reverse();
    const st = [];
    for (let i = 0; i <= 40; i++) {
      const x = -X1 - 0.12 + (2 * X1 + 0.24) * (i / 40);
      const w = 0.006 * noise.noise2(x * 3.1, 1.7);
      st.push({ c: new V3(x, y0 + w, 0), ax: new V3(0, 0, -1), ay: new V3(0, 1, 0), pts: secXY });
    }
    const g = loft(st);
    shade(g, (x, y) => 0.72 + 0.1 * noise.noise2(x * 2.3, y * 5));
    lime.push(g);
    // core body (recessed behind the tiles)
    // r5: the lime core sits just behind the 立瓦 edges (shallow, lit lime joints between the tiles, not black voids)
    lime.push(shade(boxMM(-X1, y0 + 0.05, -0.093, X1, y0 + Y.cap + 0.01, 0.093, 0.006, 'x'), () => 0.58));
  }
  // ---- 滚筒: cover tiles laid along the ridge on both faces
  {
    const step = 0.168;
    for (const zs of [-1, 1]) {
      const n = Math.floor((2 * X1) / step);
      for (let i = 0; i < n; i++) {
        const xa = -X1 + i * step + (r() - 0.5) * 0.006;
        const dir = xa < 0 ? 1 : -1;   // lay from both ends toward the centre (upper tile over lower)
        const Z = new V3(dir, 0, 0);
        const Yv = new V3(0, Math.cos(0.5), zs * Math.sin(0.5));      // tilted outward-up
        const Xv = new V3().crossVectors(Yv, Z).normalize();
        const Pp = new V3(dir > 0 ? xa : xa + step, y0 + 0.04 + (r() - 0.5) * 0.004, zs * 0.112);
        items.guntong.push({ m: basisM(Xv, Yv, Z, Pp, -0.058 + (r() - 0.5) * 0.02, (r() - 0.5) * 0.02, (r() - 0.5) * 0.03), c: tint(0.95), t: tt(0.35 + 0.3 * r(), 0.5) });
      }
    }
  }
  // ---- 瓦条: two courses of flat tiles below, one above the 立瓦
  {
    const course = (y, zOut, len = 0.2) => {
      const n = Math.ceil((2 * X1) / (len + 0.005));
      for (let i = 0; i < n; i++) {
        const xa = -X1 + i * (2 * X1) / n;
        for (const zs of [-1, 1]) {
          // flat tile along x: local z -> +x, local x -> z (across), local y -> up
          const Z = new V3(1, 0, 0), Yv = new V3(0, 1, 0), Xv = new V3(0, 0, -1);
          const Pp = new V3(xa + 0.004, y + (r() - 0.5) * 0.003, zs * (zOut - 0.0375) + (r() - 0.5) * 0.004);
          items.flat.push({ m: basisM(Xv, Yv, Z, Pp, 0, (r() - 0.5) * 0.02, (r() - 0.5) * 0.02).scale(new V3(1, 1, (2 * X1 / n - 0.005) / 0.2)), c: tint(0.92), t: tt(0.2, 0.6) });
        }
      }
      lime.push(shade(boxMM(-X1, y + 0.001, -(zOut - 0.009), X1, y + 0.011, zOut - 0.009, 0.002, 'x'), () => 0.7));
    };
    course(y0 + Y.w1, 0.168);
    course(y0 + Y.w2, 0.156);
    course(y0 + Y.w3, 0.142);
    // lime strips between the fillet courses (mortar joints, slightly recessed)
    for (const [ya, yb, zz] of [[Y.w1 + 0.012, Y.w2, 0.148], [Y.w2 + 0.012, Y.liwa, 0.13], [Y.w3 + 0.012, Y.cap, 0.12]]) {
      lime.push(shade(boxMM(-X1, y0 + ya - 0.002, -zz, X1, y0 + yb + 0.002, zz, 0.003, 'x'), () => 0.78));
    }
  }
  // ---- 立瓦: on-edge tiles; laid from both ends toward the 中堆, each leaning on the last => tops lean outward
  {
    const sp = 0.018;                         // r5: packed tighter in lime (was 0.024: a comb with dark gaps)
    const Z = new V3(0, 1, 0);
    for (const side of [-1, 1]) {
      const Yl = new V3(side, 0, 0), Xl = new V3(0, 0, side);      // concave side toward the end; Xl x Yl = +y
      let x = side * (CZ + 0.035);
      // r3: the run is broken by lime plugs every 0.8-1.2 m; each stretch has its own lean (hand-laid in sections),
      // tiles jitter +-4 deg in tilt, +-9 mm in height, spacing varies, a few are broken short or a different batch
      // r5 (arch#7): batches lean clearly (20-31 deg) so the run reads as hand-set hatching at 8 m; each batch from its
      // own kiln load (tone), tile tops +-1.5 cm, wide weathered lime plugs between batches
      let nextBreak = CZ + 0.5 + 0.5 * r(), base = 0.36 + 0.18 * r(), batchK = 0.86 + 0.26 * r();
      while (Math.abs(x) < X1 - 0.02) {
        if (Math.abs(x) > nextBreak && Math.abs(x) < X1 - 0.3) {
          const bw = 0.05 + 0.03 * r(), xa = x + side * 0.004, xb = x + side * (0.004 + bw);
          const zz = 0.1 + 0.005 * r();                           // flush with / a hair proud of the tile edges
          const pk = 0.6 + 0.1 * r();
          lime.push(shade(boxMM(Math.min(xa, xb), y0 + Y.liwa - 0.004, -zz, Math.max(xa, xb), y0 + Y.w3 + 0.004, zz, 0.008, 'x'), (px, py) => pk * (0.9 + 0.1 * noise.noise2(px * 31, py * 23))));     // weathered, sooty lime plug
          x = xb + side * 0.006;
          nextBreak = Math.abs(x) + 0.8 + 0.4 * r();
          base = 0.36 + 0.18 * r(); batchK = 0.86 + 0.26 * r();
          continue;
        }
        const lean = -side * (base + (r() - 0.5) * 0.09 + 0.04 * Math.sin(x * 2.3 + side));
        const short = r() < 0.06;
        const m = new THREE.Matrix4().makeTranslation(x, y0 + Y.liwa + (r() - 0.5) * 0.03 - (short ? 0.012 : 0), (r() - 0.5) * 0.012)
          .multiply(new THREE.Matrix4().makeRotationZ(lean))
          .multiply(new THREE.Matrix4().makeBasis(Xl, Yl, Z))
          .multiply(new THREE.Matrix4().makeRotationY((r() - 0.5) * 0.1))
          .multiply(new THREE.Matrix4().makeScale(1, 1, (Y.liwaH / PAN.L) * (short ? 0.82 : 1)));
        const q = r();
        const cc = tint((q < 0.07 ? 0.78 : q < 0.13 ? 1.14 : 1.0) * batchK);
        items.liwa.push({ m, c: cc, t: tt(0.15 + 0.25 * r(), 0.55 + 0.25 * r()) });
        x += side * (sp + (r() - 0.5) * 0.012 + (r() < 0.07 ? 0.014 : 0));
      }
    }
  }
  // ---- 盖头灰 cap (slightly wavy, crowned)
  {
    const st = [];
    for (let i = 0; i <= 120; i++) {
      const x = -X1 + (2 * X1) * (i / 120);
      // r3: uneven hand-trowelled cap: slow sag + lumps, width varies
      const w = 0.008 * noise.noise2(x * 1.3, 4.2) + 0.004 * noise.noise2(x * 5.1, 1.3);
      const pts = roundRect(0.27 + 0.022 * noise.noise2(x * 3.3, 7.7), Y.capT - Y.cap + 0.006 * noise.noise2(x * 4.1, 2.2), 0.03, 3, { crown: 0.014 + 0.006 * noise.noise2(x * 2.2, 5.5), topSeg: 4, sideSeg: 0 });
      st.push({ c: new V3(x, y0 + (Y.cap + Y.capT) / 2 + w, 0), ax: new V3(0, 0, -1), ay: new V3(0, 1, 0), pts });
    }
    lime.push(shade(loft(st), (x, y) => 0.95 + 0.08 * noise.noise2(x * 4, y * 9)));
  }
  // ---- 中堆: pierced panel of tiles in the 古钱 pattern, lime frame, raised cap and a 宝瓶-like finial
  {
    const cols = 5, rows = 2, cell = 0.19;
    const w = cols * cell, h = rows * cell;
    const xL = -w / 2, yB = y0 + Y.liwa + 0.012;
    // tiles on edge forming the coin lattice: chord along each lattice edge, length through the ridge (z)
    const isStar = (i, j) => (i + j) % 2 === 0;
    const edgeTile = (cx, cy, horiz, bulgeSign) => {
      // chord (local x) along the lattice edge; the pan's centre sits lower (local -y) than its edges, so local y
      // points AWAY from the bulge; local z runs through the ridge thickness
      const Xv = horiz ? new V3(1, 0, 0) : new V3(0, 1, 0);
      const b = horiz ? new V3(0, bulgeSign, 0) : new V3(bulgeSign, 0, 0);
      const Yf = b.clone().negate(), Zf = new V3().crossVectors(Xv, Yf).normalize();
      const Pp = new V3(cx, cy, 0).addScaledVector(Zf, -PAN.L / 2).addScaledVector(b, PAN.sag * 0.9);
      items.coin.push({ m: basisM(Xv, Yf, Zf, Pp, 0, 0, 0).scale(new V3(cell / PAN.W * 1.04, 1, 1)), c: tint(0.95), t: tt(0.3, 0.5) });
    };
    for (let j = 0; j <= rows; j++) for (let i = 0; i < cols; i++) {        // horizontal edges
      const below = j > 0 ? [i, j - 1] : null, above = j < rows ? [i, j] : null;
      let b = 1;
      if (above && isStar(...above)) b = 1; else if (below && isStar(...below)) b = -1; else b = above ? -1 : 1;
      edgeTile(xL + (i + 0.5) * cell, yB + j * cell, true, b);
    }
    for (let i = 0; i <= cols; i++) for (let j = 0; j < rows; j++) {        // vertical edges
      const left = i > 0 ? [i - 1, j] : null, right = i < cols ? [i, j] : null;
      let b = 1;
      if (right && isStar(...right)) b = 1; else if (left && isStar(...left)) b = -1; else b = right ? -1 : 1;
      edgeTile(xL + i * cell, yB + (j + 0.5) * cell, false, b);
    }
    // lime frame around the panel (both faces), cap steps up over it
    const fr = 0.05, zt = 0.115;
    const top = yB + h + 0.012;
    lime.push(shade(boxMM(xL - fr - 0.02, yB - 0.02, -zt, xL + 0.01, top + fr, zt, 0.01, 'y'), () => 0.92));
    lime.push(shade(boxMM(-xL - 0.01, yB - 0.02, -zt, -xL + fr + 0.02, top + fr, zt, 0.01, 'y'), () => 0.92));
    lime.push(shade(boxMM(xL - fr - 0.02, top - 0.004, -zt, -xL + fr + 0.02, top + fr, zt, 0.01, 'x'), () => 0.92));
    lime.push(shade(boxMM(xL - 0.01, yB - 0.03, -0.07, -xL + 0.01, yB + 0.004, 0.07, 0.006, 'x'), () => 0.8));
    // shoulders easing the cap up from the ridge line to the 中堆 top
    for (const s2 of [-1, 1]) {
      const prof = [[0, 0], [0.24, 0], [0.24, 0.02], [0.17, 0.045], [0.11, 0.09], [0.07, 0.15], [0.05, top + fr - (y0 + Y.capT) + 0.015], [0, top + fr - (y0 + Y.capT) + 0.015]];
      const pts = prof.map(([a, b]) => [s2 * (-xL + fr + 0.02 - 0.05 + a), y0 + Y.capT - 0.03 + b]);
      lime.push(shade(extrude(s2 > 0 ? pts : pts.slice().reverse(), 0.24, 'xy', [0, 0, 0], { bevel: 0.012, bevelSegments: 2, crease: 1.2 }), () => 0.93));
    }
    // 中堆 cap
    const capY = top + fr;
    const st = [];
    for (let i = 0; i <= 8; i++) { const x = (xL - fr - 0.04) + (2 * (fr + 0.04) - 2 * xL) * (i / 8); st.push({ c: new V3(x, capY + 0.03, 0), ax: new V3(0, 0, -1), ay: new V3(0, 1, 0), pts: roundRect(0.29, 0.06, 0.028, 3, { crown: 0.012, topSeg: 4 }) }); }
    lime.push(shade(loft(st), () => 1.0));
    // finial: lotus base + gourd vase (宝瓶) in lime
    const lat = (prof, seg = 20) => {
      const g = new THREE.LatheGeometry(prof.map(([a, b]) => new THREE.Vector2(a, b)), seg);
      g.translate(0, capY + 0.055, 0);
      return finish(g);
    };
    lime.push(shade(lat([[0.0, 0], [0.09, 0], [0.1, 0.018], [0.085, 0.035], [0.05, 0.05], [0.055, 0.07], [0.075, 0.1], [0.08, 0.13], [0.065, 0.165], [0.035, 0.185], [0.03, 0.2],
      [0.045, 0.22], [0.05, 0.245], [0.035, 0.27], [0.012, 0.285], [0.0, 0.29]], 24), () => 0.95));
    zd = { x0: xL - fr - 0.02, x1: -xL + fr + 0.02, top: capY + 0.35 };
  }
  // ---- 纹头 ends: a block rising from the ridge into an inward-rolled scroll; proud double scroll bands, an eye,
  //      a moulded cap line following the silhouette, and a key-fret (回纹) panel on the block faces
  for (const s2 of [-1, 1]) {
    const xe = s2 * (X1 + 0.04);                     // outer face of the 纹头
    const SC = 1.4;                                  // r3: scaled up 1.4x for a 12 m hall (was small)
    const P = (u, v) => [xe - s2 * u * SC, y0 + v * SC];   // u measured inward from the outer face
    const Pc = (u, v) => [xe - s2 * u * SC, y0 + v];       // points that must meet the ridge cap height
    const sc = { u: 0.19, v: 0.71, r: 0.17 };          // scroll centre (inward u, height v) and outer radius
    const blk = [P(0, 0.02), P(0, 0.56)];
    for (let i = 0; i <= 16; i++) { const a = (i / 16) * Math.PI * 1.05; blk.push(P(sc.u - sc.r * Math.cos(a), sc.v + sc.r * Math.sin(a) * 0.95)); }
    blk.push(P(sc.u + sc.r * 1.02, sc.v - 0.055), P(sc.u + sc.r + 0.05, (Y.capT + 0.1) / SC + 0.05), Pc(sc.u + sc.r + 0.15, Y.capT + 0.06), Pc(0.74, Y.capT - 0.005), P(0.74, 0.02));
    const W0 = 0.26;
    const tone = (k) => (x, y) => k * (0.92 + 0.08 * noise.noise2(x * 9, y * 9));
    lime.push(shade(extrude(blk, W0, 'xy', [0, 0, 0], { bevel: 0.014, bevelSegments: 3, crease: 1.1, curveSegments: 4 }), tone(0.93)));
    // cap moulding: a thin proud band along the top silhouette (outer face -> scroll -> down to the ridge cap)
    const capLine = blk.slice(1, blk.length - 1);
    lime.push(shade(extrude(bandPolygon(capLine, 0.012), W0 + 0.022, 'xy', [0, 0, 0], { bevel: 0.004, bevelSegments: 1, curveSegments: 3 }), tone(1.0)));
    // double scroll bands standing proud
    for (const [r0, r1, wd, th] of [[0.8, 0.2, 0.024, W0 + 0.05], [0.56, 0.12, 0.014, W0 + 0.036]]) {
      const cl = [];
      for (let i = 0; i <= 44; i++) { const t = i / 44, a = Math.PI * (0.06 + 1.94 * t), rr = sc.r * (r0 - (r0 - r1) * t); cl.push(P(sc.u - rr * Math.cos(a), sc.v + rr * Math.sin(a) * 0.95)); }
      lime.push(shade(extrude(bandPolygon(cl, (t) => wd * (1 - 0.45 * t)), th, 'xy', [0, 0, 0], { bevel: 0.005, bevelSegments: 2, crease: 1.1, curveSegments: 3 }), tone(1.02)));
    }
    const eye = []; for (let i = 0; i < 18; i++) { const a = (i / 18) * Math.PI * 2; eye.push(P(sc.u + 0.026 * Math.cos(a) + 0.008, sc.v + 0.018 + 0.026 * Math.sin(a))); }
    lime.push(shade(extrude(eye, W0 + 0.06, 'xy', [0, 0, 0], { bevel: 0.006, bevelSegments: 2 }), tone(1.04)));
    // inset relief panel on the block faces: frame + 回纹 key-fret
    const fr = [[0.07, 0.08], [0.58, 0.08], [0.58, 0.31], [0.07, 0.31]].map(([u, v]) => P(u, v));
    lime.push(shade(extrude(bandPolygon([...fr, fr[0]], 0.009), W0 + 0.014, 'xy', [0, 0, 0], { bevel: 0.003, bevelSegments: 1 }), tone(0.98)));
    const key = [[0.12, 0.12], [0.24, 0.12], [0.24, 0.26], [0.15, 0.26], [0.15, 0.17], [0.2, 0.17], [0.2, 0.22]].map(([u, v]) => P(u, v));
    const key2 = [[0.53, 0.27], [0.41, 0.27], [0.41, 0.13], [0.5, 0.13], [0.5, 0.22], [0.45, 0.22], [0.45, 0.17]].map(([u, v]) => P(u, v));
    for (const k of [key, key2]) lime.push(shade(extrude(bandPolygon(k, 0.0075), W0 + 0.014, 'xy', [0, 0, 0], { bevel: 0.002, bevelSegments: 1 }), tone(0.98)));
    const link = [[0.24, 0.195], [0.41, 0.195]].map(([u, v]) => P(u, v));
    lime.push(shade(extrude(bandPolygon(link, 0.0075), W0 + 0.014, 'xy', [0, 0, 0], { bevel: 0.002, bevelSegments: 1 }), tone(0.98)));
  }
  return { items, lime, y0, top: y0 + Y.capT, X1, Y, zd };
}

// ================================================================== hood (观音兜) coping tiles
/** coping list from walls.js -> dishui/huabian items + 滚筒 cover items along the crest */
export function layCoping(S, r, coping, crest) {
  const res = { dishui: [], huabian: [], guntong: [] };
  // coping bed is pitched (walls.js): ridge 0.11 above the curve, eaves at 0 over +-(halfW + 0.03)
  for (const c of coping) {
    const out = new V3(c.side, 0, 0);
    const run = c.halfW + 0.03, beta = Math.atan2(0.11, run);
    const Z = out.clone().multiplyScalar(Math.cos(beta)).addScaledVector(c.n, -Math.sin(beta)).normalize();   // down the coping side
    const Yv = c.n.clone().multiplyScalar(Math.cos(beta)).addScaledVector(out, Math.sin(beta)).normalize();
    const X = new V3().crossVectors(Yv, Z).normalize();
    const pan = c.kind === 0;
    const Lt = pan ? PAN.L : COV.L;
    const k = 0.8;                                                                                  // smaller tiles on the narrow coping
    const Pl = c.p.clone().addScaledVector(out, c.halfW + 0.05).addScaledVector(c.n, 0.006);        // lower end over the face
    const Pu = Pl.clone().addScaledVector(Z, -Lt * k).addScaledVector(Yv, pan ? -0.004 : 0.018);
    const m = basisM(X, Yv, Z, Pu, -0.03 + (r() - 0.5) * 0.03, (r() - 0.5) * 0.03, (r() - 0.5) * 0.04).scale(new V3(k * 1.05, k, k));
    const moss = 0.35 + 0.4 * r(), cc = 0.82 + 0.25 * r();
    (pan ? res.dishui : res.huabian).push({ m, c: [cc, cc, cc * 1.01], t: [pan ? KIND.dishui : KIND.huabian, moss, 0.5 + 0.4 * r(), r() * 100] });
  }
  // crest roll: cover tiles following the hood curve (convex up), laid from both feet upward, each lapping the one below
  for (const line of crest) {
    let acc = 0, next = 0;
    for (let i = 1; i < line.length; i++) {
      acc += line[i].p.distanceTo(line[i - 1].p);
      if (acc < next) continue;
      next = acc + 0.135;
      const q = line[i];
      const Z = q.t.clone().multiplyScalar(q.p.z < 0 ? -1 : 1);    // points down the curve, toward the nearer foot
      const Yv = q.n.clone();
      const X = new V3().crossVectors(Yv, Z).normalize();
      const P = q.p.clone().addScaledVector(Z, -COV.L * 0.45).addScaledVector(Yv, -0.012);
      const cc = 0.8 + 0.25 * r();
      res.guntong.push({ m: basisM(X, Yv, Z, P, -0.045 + (r() - 0.5) * 0.015, 0, (r() - 0.5) * 0.03).scale(new V3(1.0, 1.0, 0.9)), c: [cc, cc, cc], t: [KIND.ridge, 0.45 + 0.3 * r(), 0.6, r() * 100] });
    }
  }
  return res;
}

// ================================================================== r3b: fallen leaves where the wind leaves them
/** one cupped leaf, ~1 m long in x (scaled per instance to 5-8 cm), normal +y, aLoc = (across 0..1, along 0..1) */
export function leafGeo() {
  const nu = 8, nv = 4, P = [], U = [], A = [], I = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = i / nu, v = j / nv;                          // u along the leaf (stalk 0 -> tip 1), v across
    const w = 0.42 * Math.sin(Math.PI * Math.min(1, u * 1.08)) ** 0.8 * (1 - 0.25 * u);   // ovate outline
    const x = u - 0.5, z = (v - 0.5) * 2 * w;
    const y = 0.09 * (v - 0.5) ** 2 * 4 * w + 0.05 * (u - 0.5) ** 2 + 0.02 * Math.sin(u * 7.0) * (v - 0.5);   // cupped, curled
    P.push(x, y, z); U.push(u, v); A.push(v, u);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    I.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setAttribute('aLoc', new THREE.Float32BufferAttribute(A, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(P.length).fill(1), 3));
  g.setIndex(I);
  g.computeVertexNormals();
  return g;
}
/**
 * Leaves caught in the pan troughs (the exposed lower band of a pan tile): mostly within ~1.2 m of the eave where water
 * slows, in the outer lanes along the gable hoods (eddies), a few at the ridge foot. tiles = layRoofTiles() result
 * (matrices already final). Returns hf items (kind 11).
 */
export function scatterLeaves(tiles, S, r) {
  const items = [], T = new THREE.Matrix4(), R = new THREE.Matrix4(), Sc = new THREE.Matrix4();
  const xMax = Math.max(...tiles.pans.map((it) => Math.abs(it.m.elements[12])));
  // wet, weeks-old leaves: dark umber / tobacco browns, a few ochre (camphor, osmanthus, maple), never confetti-bright
  const COLS = [[0.09, 0.065, 0.04], [0.12, 0.085, 0.048], [0.07, 0.055, 0.04], [0.13, 0.11, 0.06], [0.10, 0.07, 0.045], [0.15, 0.095, 0.05]];
  for (const it of tiles.pans) {
    const e = it.m.elements, ax = Math.abs(e[12]), az = Math.abs(e[14]);
    const eaveK = sm(3.9, 4.9, az), edgeK = sm(xMax - 0.55, xMax, ax), ridgeK = 1 - sm(0.2, 0.7, az);
    const p = 0.025 + 0.22 * eaveK + 0.2 * edgeK + 0.08 * ridgeK;
    if (r() > p) continue;
    const n = 1 + (r() < 0.3 ? 1 : 0) + (r() < 0.12 ? 1 : 0);
    for (let k = 0; k < n; k++) {
      const a = (r() - 0.5) * 0.55, s = 0.055 + 0.035 * r();
      const y = PAN.sag * a * a + PAN.t + 0.0025 + 0.002 * r();
      T.makeTranslation(a * PAN.W / 2, y, PAN.L - 0.022 - 0.02 * r());
      R.makeRotationFromEuler(new THREE.Euler((r() - 0.5) * 0.2, r() * Math.PI * 2, (r() - 0.5) * 0.25 + (a * 0.6)));
      Sc.makeScale(s, s * (0.8 + 0.4 * r()), s * (0.85 + 0.3 * r()));
      const m = it.m.clone().multiply(T).multiply(R).multiply(Sc);
      const c = COLS[Math.floor(r() * COLS.length)].map((v) => v * (0.85 + 0.3 * r()));
      items.push({ m, c, t: [KIND.leaf, 0, 0, r() * 100] });
    }
  }
  return items;
}
