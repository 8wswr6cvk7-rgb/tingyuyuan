// terrain/leaves.js — fallen-leaf litter on the paving: a canvas-painted atlas of 16 leaf types (maple, ginkgo,
// camphor/osmanthus, willow, bamboo, hackberry, crape-myrtle, crabapple, decayed fragments, a twig) and ONE
// InstancedMesh of slightly curled leaf cards laid on the real paving tops (rasterised from the built geometry),
// gathered in joints, along borders and in corners, thicker under deciduous canopies, swept into wind drifts.
import * as THREE from 'three';
import { noise, distToPolyline, clamp } from '../../core/util.js';

// ------------------------------------------------------------------ top-surface raster
export class TopRaster {
  constructor(x0, x1, z0, z1, cell = 0.05) {
    this.x0 = x0; this.z0 = z0; this.c = cell;
    this.nx = Math.ceil((x1 - x0) / cell); this.nz = Math.ceil((z1 - z0) / cell);
    this.h = new Float32Array(this.nx * this.nz).fill(-99);
    this.e = new Float32Array(this.nx * this.nz).fill(1);
    this.t = new Float32Array(this.nx * this.nz);          // r3b: walked traffic (aStone2.y)
    this.b = new Float32Array(this.nx * this.nz).fill(9);  // r3b: metres to the paved band's outer edge (aStone2.x)
  }
  /** rasterise up-facing triangles: P positions (flat xyz array), I index (array) or null, N normals, E edge attr (stride 2, x used),
   *  X (optional) aStone2 (stride 3: border, traffic, low) */
  add(P, I, N, E, minNy = 0.75, X = null) {
    const c = this.c, nx = this.nx, nz = this.nz, H = this.h, Ed = this.e, Tr = this.t, Bd = this.b;
    const tc = I ? I.length / 3 : P.length / 9;
    for (let t = 0; t < tc; t++) {
      const ia = I ? I[t * 3] : t * 3, ib = I ? I[t * 3 + 1] : t * 3 + 1, ic = I ? I[t * 3 + 2] : t * 3 + 2;
      if (N && (N[ia * 3 + 1] < minNy || N[ib * 3 + 1] < minNy || N[ic * 3 + 1] < minNy)) continue;
      const ax = P[ia * 3], ay = P[ia * 3 + 1], az = P[ia * 3 + 2];
      const bx = P[ib * 3], by = P[ib * 3 + 1], bz = P[ib * 3 + 2];
      const cx = P[ic * 3], cy = P[ic * 3 + 1], cz = P[ic * 3 + 2];
      const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(den) < 1e-12) continue;
      const ea = E ? Math.max(0, E[ia * 2]) : 1, eb = E ? Math.max(0, E[ib * 2]) : 1, ec = E ? Math.max(0, E[ic * 2]) : 1;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - this.x0) / c)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - this.x0) / c));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - this.z0) / c)), j1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - this.z0) / c));
      for (let j = j0; j <= j1; j++) {
        const pz = this.z0 + (j + 0.5) * c;
        for (let i = i0; i <= i1; i++) {
          const px = this.x0 + (i + 0.5) * c;
          const w1 = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / den;
          const w2 = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / den;
          const w3 = 1 - w1 - w2;
          if (w1 < -1e-4 || w2 < -1e-4 || w3 < -1e-4) continue;
          const y = w1 * ay + w2 * by + w3 * cy, k = j * nx + i;
          if (y > H[k]) {
            H[k] = y; Ed[k] = w1 * ea + w2 * eb + w3 * ec;
            if (X) { Tr[k] = w1 * X[ia * 3 + 1] + w2 * X[ib * 3 + 1] + w3 * X[ic * 3 + 1]; Bd[k] = w1 * X[ia * 3] + w2 * X[ib * 3] + w3 * X[ic * 3]; }
            else { Tr[k] = 0; Bd[k] = 9; }
          }
        }
      }
    }
  }
  idx(x, z) { const i = Math.floor((x - this.x0) / this.c), j = Math.floor((z - this.z0) / this.c); return i < 0 || j < 0 || i >= this.nx || j >= this.nz ? -1 : j * this.nx + i; }
  height(x, z) { const k = this.idx(x, z); return k < 0 ? -99 : this.h[k]; }
  /** a higher surface right beside (riser / kerb / step up within r): leaves and debris pile against it */
  riser(x, z, y, r = 0.07) {
    let m = 0;
    for (let a = 0; a < 8; a++) { const k = this.idx(x + Math.cos(a * 0.785) * r, z + Math.sin(a * 0.785) * r); if (k >= 0 && this.h[k] > -50) m = Math.max(m, this.h[k] - y); }
    return m;
  }
  /** fraction of empty cells in a ring of radius r (0 = deep inside paving, ~0.5 = at a border, more in a corner) */
  openness(x, z, r) {
    let open = 0;
    for (let a = 0; a < 8; a++) { const k = this.idx(x + Math.cos(a * 0.785) * r, z + Math.sin(a * 0.785) * r); if (k < 0 || this.h[k] < -50) open++; }
    return open / 8;
  }
}

// ------------------------------------------------------------------ atlas (4 x 4 cells)
const TYPES = [
  // shape, colours [base, edge], size (m), species group
  { s: 'maple', c: ['#5f3321', '#311d13'], L: 0.075, g: 'maple' },
  { s: 'maple', c: ['#57402a', '#2f2316'], L: 0.07, g: 'maple' },
  { s: 'ginkgo', c: ['#a99143', '#735f2d'], L: 0.055, g: 'ginkgo' },
  { s: 'ginkgo', c: ['#776035', '#4a3a21'], L: 0.05, g: 'ginkgo' },
  { s: 'ellip', c: ['#414128', '#252517'], L: 0.075, g: 'ever' },
  { s: 'ellip', c: ['#665233', '#3d2f1e'], L: 0.07, g: 'ever' },
  { s: 'willow', c: ['#928d51', '#5c5830'], L: 0.09, g: 'willow' },
  { s: 'willow', c: ['#9e8b62', '#67583b'], L: 0.11, g: 'bamboo' },
  { s: 'ovate', c: ['#58442c', '#332618'], L: 0.07, g: 'broad' },
  { s: 'ovate', c: ['#30261b', '#1a140e'], L: 0.065, g: 'broad' },
  { s: 'round', c: ['#8c5437', '#532f1d'], L: 0.045, g: 'myrtle' },
  { s: 'ovate', c: ['#7a4833', '#47291c'], L: 0.05, g: 'crab' },
  { s: 'frag', c: ['#3d2e23', '#221912'], L: 0.045, g: 'any' },
  { s: 'twig', c: ['#312820', '#1b1510'], L: 0.16, g: 'any' },
  { s: 'skel', c: ['#675743', '#3e3428'], L: 0.065, g: 'broad' },
  { s: 'ellip', c: ['#4a3523', '#2c1f13'], L: 0.06, g: 'any' },
];

export function paintAtlas(size = 1024) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const C = size / 4;
  let seed = 7;
  const rr = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  TYPES.forEach((T, k) => {
    const ox = (k % 4) * C, oy = Math.floor(k / 4) * C;
    g.save(); g.translate(ox + C / 2, oy + C / 2);
    const R = C * 0.44;
    const path = new Path2D();
    if (T.s === 'maple') {
      // 鸡爪槭: 7 narrow, finely toothed lobes spread over 300 deg, joined at a small palm
      const lob = [0.62, 0.86, 0.97, 1.0, 0.97, 0.86, 0.62];
      for (let i = 0; i < 7; i++) {
        const ang = -Math.PI / 2 + (i - 3) * (Math.PI * 0.27) + (rr() - 0.5) * 0.08;
        const len = R * lob[i] * (0.92 + 0.12 * rr()), ca = Math.cos(ang), sa = Math.sin(ang);
        const pts = [];
        const N = 14;
        for (let k = 0; k <= N; k++) { const t = k / N; const hw = R * 0.15 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.08)), 0.75) + (k % 2 ? R * 0.018 : 0); pts.push([R * 0.08 + (len - R * 0.08) * t, -hw]); }
        for (let k = N; k >= 0; k--) { const t = k / N; const hw = R * 0.15 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.08)), 0.75) + (k % 2 ? R * 0.018 : 0); pts.push([R * 0.08 + (len - R * 0.08) * t, hw]); }
        pts.forEach(([x, y], k) => { const X = x * ca - y * sa, Y = x * sa + y * ca + R * 0.12; if (k === 0) path.moveTo(X, Y); else path.lineTo(X, Y); });
        path.closePath();
      }
      path.moveTo(R * 0.2, R * 0.12); path.arc(0, R * 0.12, R * 0.2, 0, Math.PI * 2);
    } else if (T.s === 'ginkgo') {
      path.moveTo(0, R * 0.95);
      path.lineTo(-R * 0.05, R * 0.3);
      path.quadraticCurveTo(-R * 0.95, -R * 0.1, -R * 0.85, -R * 0.55);
      path.quadraticCurveTo(-R * 0.4, -R * 0.75, -R * 0.06, -R * 0.62);
      path.lineTo(0, -R * 0.45); path.lineTo(R * 0.06, -R * 0.62);
      path.quadraticCurveTo(R * 0.4, -R * 0.75, R * 0.85, -R * 0.55);
      path.quadraticCurveTo(R * 0.95, -R * 0.1, R * 0.05, R * 0.3);
      path.closePath();
    } else if (T.s === 'ellip' || T.s === 'ovate' || T.s === 'willow' || T.s === 'round' || T.s === 'skel') {
      const w = T.s === 'willow' ? 0.13 : T.s === 'round' ? 0.62 : T.s === 'ovate' || T.s === 'skel' ? 0.42 : 0.33;
      const N = 40;
      for (let i = 0; i <= N; i++) {
        const t = i / N, a = t * Math.PI * 2;
        const y = -Math.cos(a) * R;
        const v = (y / R + 1) / 2;   // 0 tip .. 1 base
        let x = Math.sin(a) * R * w * Math.pow(Math.sin(Math.PI * Math.min(1, v * (T.s === 'ovate' ? 0.95 : 1))), 0.8) * (T.s === 'ovate' ? 1 + 0.25 * v : 1);
        if (T.s === 'ovate' || T.s === 'skel') x *= 1 + 0.05 * Math.sin(t * 90);    // serration
        if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
      }
      path.closePath();
    } else if (T.s === 'frag') {
      const N = 9;
      for (let i = 0; i <= N; i++) { const a = (i / N) * Math.PI * 2; const rad = R * (0.45 + 0.4 * rr()); const x = Math.cos(a) * rad, y = Math.sin(a) * rad * 0.7; if (i === 0) path.moveTo(x, y); else path.lineTo(x, y); }
      path.closePath();
    } else if (T.s === 'twig') {
      path.moveTo(-R * 0.03, -R); path.lineTo(R * 0.03, -R); path.lineTo(R * 0.035, R); path.lineTo(-R * 0.025, R); path.closePath();
      path.moveTo(R * 0.02, -R * 0.2); path.lineTo(R * 0.35, -R * 0.55); path.lineTo(R * 0.37, -R * 0.52); path.lineTo(R * 0.03, -R * 0.14); path.closePath();
    }
    // body: radial gradient base -> edge, blotches of decay, veins
    const grd = g.createRadialGradient(0, 0, R * 0.05, 0, 0, R);
    grd.addColorStop(0, T.c[0]); grd.addColorStop(1, T.c[1]);
    g.fillStyle = grd; g.fill(path);
    g.save(); g.clip(path);
    for (let i = 0; i < 40; i++) {
      const x = (rr() - 0.5) * R * 2, y = (rr() - 0.5) * R * 2, rad = R * (0.03 + 0.12 * rr());
      g.fillStyle = rr() < 0.6 ? 'rgba(25,14,6,' + (0.15 + 0.35 * rr()) + ')' : 'rgba(200,170,90,' + (0.08 + 0.12 * rr()) + ')';
      g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
    }
    if (T.s !== 'twig' && T.s !== 'frag') {
      g.strokeStyle = T.s === 'skel' ? 'rgba(30,20,10,0.9)' : 'rgba(255,230,170,0.22)'; g.lineWidth = Math.max(1.2, R * 0.025);
      if (T.s !== 'maple') { g.beginPath(); g.moveTo(0, R * 0.95); g.lineTo(0, -R * 0.9); g.stroke(); }
      g.lineWidth = Math.max(0.8, R * 0.012);
      if (T.s === 'ginkgo') for (let i = -6; i <= 6; i++) { g.beginPath(); g.moveTo(0, R * 0.3); g.lineTo(Math.sin(i * 0.22) * R, -Math.cos(i * 0.22) * R * 0.7); g.stroke(); }
      else if (T.s === 'maple') for (let i = 0; i < 7; i++) { const a = -Math.PI / 2 + (i - 3) * Math.PI * 0.27; g.beginPath(); g.moveTo(0, R * 0.12); g.lineTo(Math.cos(a) * R * 0.85, Math.sin(a) * R * 0.85 + R * 0.12); g.stroke(); }
      else for (let i = -5; i <= 5; i++) { const y = i * R * 0.15; g.beginPath(); g.moveTo(0, y); g.lineTo(R * 0.4, y - R * 0.18); g.moveTo(0, y); g.lineTo(-R * 0.4, y - R * 0.18); g.stroke(); }
    }
    if (T.s === 'skel') { g.globalCompositeOperation = 'destination-out'; for (let i = 0; i < 60; i++) { g.beginPath(); g.arc((rr() - 0.5) * R, (rr() - 0.5) * R * 1.6, R * 0.04, 0, 6.28); g.fill(); } g.globalCompositeOperation = 'source-over'; }
    g.restore();
    // stalk
    if (T.s !== 'frag' && T.s !== 'twig') { g.strokeStyle = T.c[1]; g.lineWidth = Math.max(1.5, R * 0.03); g.beginPath(); g.moveTo(0, R * 0.9); g.lineTo(R * 0.04, R * 1.12); g.stroke(); }
    g.restore();
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

// ------------------------------------------------------------------ build
const DEBRIS = [12, 14, 12, 15];   // decayed fragments, leaf skeletons (twigs only away from edges: they would overhang)
const DECID = { maple: ['maple'], ginkgo: ['ginkgo'], willow: ['willow'], hackberry: ['broad'], wingnut: ['broad'], crapemyrtle: ['myrtle', 'broad', 'broad'], crabapple: ['crab'],
  magnolia: ['broad'], plum: ['broad', 'crab'], pomegranate: ['myrtle', 'broad'], osmanthus: ['ever'], camphor: ['ever'], loquat: ['ever'], wintersweet: ['broad'] };

/**
 * raster: TopRaster with every paving top added. Returns the InstancedMesh (or null).
 * opts: { rand, count, exclude(x,z) }
 */
export async function buildLeaves(ctx, raster, opts = {}) {
  const { layout: L } = ctx;
  const r = opts.rand('leaves');
  const groupIdx = {};
  TYPES.forEach((T, k) => { (groupIdx[T.g] = groupIdx[T.g] || []).push(k); });
  const any = TYPES.map((_, k) => k);
  const trees = L.SPECIMENS.filter((s) => DECID[s.sp]).map((s) => ({ x: s.pos[0], z: s.pos[1], R: Math.max(2.5, s.height * 0.7), groups: DECID[s.sp] }));
  const leaves = [];
  const target = opts.count ?? 14000;
  const x0 = raster.x0, z0 = raster.z0, W = raster.nx * raster.c, D = raster.nz * raster.c, W0 = W;
  let tY = performance.now();
  for (let tries = 0; tries < target * 60 && leaves.length < target; tries++) {
    if ((tries & 1023) === 0 && ctx.yield && performance.now() - tY > 90) { await ctx.yield(); tY = performance.now(); }
    const x = x0 + r() * W, z = z0 + r() * D;
    const k = raster.idx(x, z); if (k < 0) continue;
    const y = raster.h[k]; if (y < -50) continue;
    if (opts.exclude && opts.exclude(x, z)) continue;
    // weight: joints, borders & corners, canopy, wind drifts
    const e = raster.e[k];
    let w = 0.06 + (e < 0.012 ? 0.9 : e < 0.035 ? 0.35 : 0);
    const op = raster.openness(x, z, 0.12);
    w += op * 1.6 + (op > 0.45 ? 1.2 : 0);
    // r3b: kicked out of the walked centre band, piled along the outer edge of the band and against risers
    const bd = raster.b[k], ri = raster.riser(x, z, y);
    w += bd < 0.15 ? (1 - bd / 0.15) * 0.9 : 0;
    w += ri > 0.035 ? 1.6 : 0;
    w *= 1 - 0.85 * raster.t[k];
    let tw = 0, near = null;
    for (const t of trees) { const d = Math.hypot(x - t.x, z - t.z); if (d < t.R) { const f = 1 - d / t.R; if (f > tw) { tw = f; near = t; } } }
    w *= 0.45 + 2.2 * tw;
    w *= 0.35 + 1.3 * Math.max(0, noise.noise2(x * 0.35 + 7.1, z * 0.35 - 3.3) * 0.5 + 0.5) ** 1.5;
    if (r() * 3.2 > w) continue;
    const pool = near && r() < 0.75 ? near.groups.flatMap((g2) => groupIdx[g2] || []) : any;
    // debris (fragments, twigs, skeletons) gathers with the leaves in corners
    const type = (op > 0.45 || ri > 0.035) && r() < 0.3 ? DEBRIS[Math.floor(r() * DEBRIS.length)] : pool[Math.floor(r() * pool.length)];
    // r3b: a leaf near an edge must lie on the stone (no card hanging in the air over a 3 cm drop): its size and
    // yaw are chosen here and its tip / base / sides checked against the raster
    const szP = TYPES[type].L * (0.95 + 0.6 * r()), yawP = r() * Math.PI * 2;
    if (op > 0.01 || bd < 0.15) {
      const ca = Math.cos(yawP), sa = Math.sin(yawP), hl = szP * 0.42;
      let ok = true;
      for (const [u, v] of [[0, hl], [0, -hl], [hl * 0.5, 0], [-hl * 0.5, 0]]) {
        const kx = raster.idx(x + u * ca + v * sa, z - u * sa + v * ca);
        if (kx < 0 || raster.h[kx] < y - 0.008) { ok = false; break; }
      }
      if (!ok) continue;
    }
    leaves.push({ x, z, y, type, cluster: op, sz: szP, yaw: yawP });
  }
  // r3b: litter on the GROUND where wind and run-off collect it: against the paving edges (the stones stand
  // ~3 cm proud, a kerb), at the foot of the garden walls, round the trodden patches' rims; sparse in the open
  // (the soil texture carries its own fine litter). Wall feet use the layout walls; trees as above.
  const nG = opts.ground ?? 0;
  if (ctx.yield) await ctx.yield();      // r5: one task per half (paving leaves / ground litter)
  if (nG > 0 && opts.gh) {
    const W = L.WALLS, wallT = W.thickness / 2;
    let got = 0;
    let tY2 = performance.now();
    for (let tries = 0; tries < nG * 30 && got < nG; tries++) {
      if ((tries & 1023) === 0 && ctx.yield && performance.now() - tY2 > 90) { await ctx.yield(); tY2 = performance.now(); }
      const x = x0 + r() * W0, z = z0 + r() * D;
      if (Math.abs(x) > 27.7 || Math.abs(z) > 21.7) continue;
      const k = raster.idx(x, z); if (k < 0 || raster.h[k] > -50) continue;         // not on paving
      // cheap weight first (most candidates are rejected), the expensive tests only for the survivors
      const dWall = Math.min(Math.abs(Math.abs(x) - 28) - 0.25, Math.abs(Math.abs(z) - 22) - 0.25, distToPolyline(x, z, W.inner.path) - wallT);
      if (dWall < 0.02) continue;
      const opP = 1 - raster.openness(x, z, 0.09), opP2 = 1 - raster.openness(x, z, 0.22);
      // (r5 detail#14: a sparse scatter of leaves and twigs in the open lawn too, base 0.025 -> 0.08)
      let w = 0.08 + opP * 1.4 + opP2 * 0.45 + (dWall < 0.55 ? (1 - dWall / 0.55) * 1.5 : 0);
      let tw = 0, near = null;
      for (const t of trees) { const d = Math.hypot(x - t.x, z - t.z); if (d < t.R) { const f = 1 - d / t.R; if (f > tw) { tw = f; near = t; } } }
      w *= 0.45 + 2.2 * tw;
      w *= 0.3 + 1.4 * Math.max(0, noise.noise2(x * 0.35 + 7.1, z * 0.35 - 3.3) * 0.5 + 0.5) ** 1.5;
      if (r() * 3.2 > w) continue;
      const tr = opts.trodden ? opts.trodden(x, z) : 0;
      if (tr > 0 && r() < 0.75 * tr) continue;                                      // kicked off the trodden soil
      const y = opts.gh(x, z);
      if (y < L.WATER_Y + 0.04) continue;
      if (!L.isClear(x, z, 0.03, { paths: true, walls: true })) continue;
      const pool = near && r() < 0.75 ? near.groups.flatMap((g2) => groupIdx[g2] || []) : any;
      const type = r() < 0.22 ? DEBRIS[Math.floor(r() * DEBRIS.length)] : pool[Math.floor(r() * pool.length)];
      // ground slope (cards follow it)
      const e = 0.12, gx = (opts.gh(x + e, z) - opts.gh(x - e, z)) / (2 * e), gz = (opts.gh(x, z + e) - opts.gh(x, z - e)) / (2 * e);
      leaves.push({ x, z, y, type, cluster: opP > 0.2 || dWall < 0.3 ? 0.5 : 0, gx: clamp(gx, -0.7, 0.7), gz: clamp(gz, -0.7, 0.7), ground: true });
      got++;
    }
    console.log(`[terrain] ground litter ${got} / ${nG}`);
  }
  if (!leaves.length) return null;
  // geometry: a card with a raised midrib and lifted tip/base (curl), 1 x 1 in local units (x across, z along)
  const g = new THREE.BufferGeometry();
  const P = [-0.5, 0.02, -0.5, 0, 0, -0.5, 0.5, 0.02, -0.5, -0.5, 0.0, 0, 0, -0.012, 0, 0.5, 0.0, 0, -0.5, 0.025, 0.5, 0, 0.01, 0.5, 0.5, 0.025, 0.5];
  const UV = [0, 1, 0.5, 1, 1, 1, 0, 0.5, 0.5, 0.5, 1, 0.5, 0, 0, 0.5, 0, 1, 0];
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex([0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 3, 6, 4, 4, 6, 7, 4, 7, 5, 5, 7, 8]);
  g.computeVertexNormals();
  const cell = new Float32Array(leaves.length * 2);
  const mesh = new THREE.InstancedMesh(g, null, leaves.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e3 = new THREE.Euler(), s3 = new THREE.Vector3(), p3 = new THREE.Vector3(), col = new THREE.Color();
  const qS = new THREE.Quaternion(), yUp = new THREE.Vector3(0, 1, 0), nUp = new THREE.Vector3();
  leaves.forEach((lf, i) => {
    const T = TYPES[lf.type];
    const sz = lf.sz ?? T.L * (0.95 + 0.6 * r());
    const curl = T.s === 'twig' ? 0.3 : 1 + r() * 1.6;
    e3.set((r() - 0.5) * 0.25, lf.yaw ?? r() * Math.PI * 2, (r() - 0.5) * 0.25, 'YXZ');
    q.setFromEuler(e3);
    if (lf.ground && (lf.gx || lf.gz)) { nUp.set(-lf.gx, 1, -lf.gz).normalize(); qS.setFromUnitVectors(yUp, nUp); q.premultiply(qS); }
    s3.set(sz * (T.s === 'twig' ? 1 : 1), sz * curl, sz);
    p3.set(lf.x, lf.y + 0.003 + r() * 0.004 + (lf.cluster > 0.4 ? r() * 0.01 : 0), lf.z);
    m4.compose(p3, q, s3); mesh.setMatrixAt(i, m4);
    const v = 0.72 + 0.5 * r();
    col.setRGB(v * (0.95 + 0.1 * r()), v, v * (0.9 + 0.12 * r())); mesh.setColorAt(i, col);
    cell[i * 2] = (lf.type % 4) * 0.25; cell[i * 2 + 1] = 0.75 - Math.floor(lf.type / 4) * 0.25;
  });
  g.setAttribute('aCell', new THREE.InstancedBufferAttribute(cell, 2));
  const map = paintAtlas();
  const mat = new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.62, metalness: 0, name: 'terrain_leaves' });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aCell;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = ( mapTransform * vec3( uv * 0.25 + aCell, 1.0 ) ).xy;\n#endif');
  };
  mat.customProgramCacheKey = () => 'terrainLeaves1';
  // r7 s2 (PT only, read by photomode/diet.js): the atlas cell is a per-instance vertex-shader offset the tracer cannot see
  mat.userData.pmInstUV = { attr: 'aCell', scale: 0.25 };
  try { ctx.mats.applyWetness(mat, { exposure: 'auto', puddles: false, porosity: 0.3, wetRough: 0.16 }); } catch (e) { /* stub */ }
  mesh.material = mat;
  mesh.name = 'terrain_leaf_litter';
  mesh.frustumCulled = false;
  mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  ctx.tag(mesh, { noCastShadow: true, noPointShadow: true, noAO: true, noReflect: true, noRainOcc: true });
  // No prepassMaterial on purpose: the litter lies flat 3-10 mm on the paving and casts no shadow, so the paving
  // depth / normal under it is what GTAO, contact, SSR and DOF should see. (A MeshNormalMaterial prepass with a
  // patched-in alpha discard was tried: the cut-out did not take and every leaf showed its square card in SSR /
  // contact — see shots/r3/terrain/a/final/t_leaf_pre.png vs t_leaf_nopre.png.)
  return mesh;
}
