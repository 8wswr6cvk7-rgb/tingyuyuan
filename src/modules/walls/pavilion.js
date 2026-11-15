// 听松半亭: half pavilion against the north wall. Half-歇山 roof (front slope + two hipped side slopes
// with half 山花 gables, upswept 水戗 corners), two front columns + engaged back columns, side beams with
// 童柱, purlins, rafters under 望砖, 挂落 fretwork, 吴王靠 benches, plaque 「听松」, 书条石 tablet, lantern.
import * as THREE from 'three';
import { Soup, sweep, chamferBox, cylinder, framesHorizontal } from './geo.js';
import { buildTileSurface } from './roof.js';
import { ridgeSweep, atlasUV } from './openings.js';
import { TINT } from './materials.js';
import { smoothstep, rng } from '../../core/util.js';

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const nrm = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** chamfered beam from p0 to p1 (world), cross-section w (horizontal) x h (vertical-ish) */
function beam(soup, p0, p1, w, h, c = 0.008, up = [0, 1, 0]) {
  const X = nrm(sub(p1, p0)); let Z = crs(X, up); if (Math.hypot(...Z) < 1e-4) Z = [0, 0, 1]; Z = nrm(Z); const Y = crs(Z, X);
  const L = Math.hypot(...sub(p1, p0)), m = add(p0, sub(p1, p0), 0.5);
  const M = new THREE.Matrix4().set(X[0], Y[0], Z[0], m[0], X[1], Y[1], Z[1], m[1], X[2], Y[2], Z[2], m[2], 0, 0, 0, 1);
  chamferBox(soup, L, h, w, c, M, { grain: 'x' });
}
/** round member (purlin) from p0 to p1 */
function roundBar(soup, p0, p1, r, seg = 10) {
  const X = nrm(sub(p1, p0)); let Z = crs(X, [0, 1, 0]); if (Math.hypot(...Z) < 1e-4) Z = [0, 0, 1]; Z = nrm(Z); const Y = crs(Z, X);
  const L = Math.hypot(...sub(p1, p0));
  const fr = [{ p: p0, a: Y, b: Z, s: 0, t: X }, { p: p1, a: Y, b: Z, s: L, t: X }];
  const prof = []; for (let k = 0; k < seg; k++) { const a = k / seg * Math.PI * 2; prof.push([r * Math.cos(a), r * Math.sin(a), 1]); }
  sweep(soup, fr, prof, { closedProfile: true, capStart: true, capEnd: true });
}

/** built-up ridge of stacked tiles along a 3D path: 滚筒 base, two 瓦条 lips, body, rounded cap, a joint groove
 *  every course; tapers over the last part to an upturned tip. Uses the tile material (courses read across). */
function stackedRidge(B, pts, o = {}) {
  const prof = [[0.1, -0.06], [0.074, 0.02, 1], [0.088, 0.032], [0.088, 0.05], [0.065, 0.056], [0.065, 0.118], [0.08, 0.124], [0.08, 0.14], [0.058, 0.146],
    [0.05, 0.168, 1], [0.028, 0.186, 1], [0, 0.193, 1]];
  const P = [...prof, ...prof.slice(0, -1).reverse().map(([u, v, sm]) => [-u, v, sm])];
  // resample by arc length
  const L = [0]; for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(...sub(pts[i], pts[i - 1])));
  const total = L[L.length - 1];
  const at = (s) => { let i = 1; while (i < L.length - 1 && L[i] < s) i++; const t = (s - L[i - 1]) / Math.max(1e-6, L[i] - L[i - 1]); return add(pts[i - 1], sub(pts[i], pts[i - 1]), Math.min(1, Math.max(0, t))); };
  const ss = []; const cs = o.courses ?? 0.14;
  for (let s = 0; s < total - 1e-4; s += cs) { ss.push([s, 1]); ss.push([Math.min(total, s + 0.006), 0.92]); ss.push([Math.min(total, s + 0.012), 1]); }
  ss.push([total, 1]);
  const fr = [];
  for (const [s, k0] of ss) {
    const p = at(s), q = at(Math.min(total, s + 0.02)), pp = at(Math.max(0, s - 0.02));
    const t = nrm(sub(q, pp));
    let a = nrm([-t[2], 0, t[0]]);
    let bb = crs(a, t); if (bb[1] < 0) { bb = bb.map((v) => -v); a = a.map((v) => -v); }
    const u = s / total;
    const tf = o.taperFrom ?? 0.8;
    const k = k0 * (u > tf ? 1 - 0.6 * Math.pow((u - tf) / (1 - tf), 1.3) : 1);
    fr.push({ p, a: a.map((v) => v * k), b: bb.map((v) => v * k), s, t });
  }
  sweep(B.soup('tileV', [0.85, 0.85, 0.3]), fr, P, { closedProfile: true, capStart: true, capEnd: true });
}

export function buildPavilion(ctx, B, M, out) {
  const { layout } = ctx;
  const PV = layout.WALL_PAVILION;
  const r = rng(808);
  const dbgSkip = ctx.params.get('wallsSkip') || '';
  const X0 = (PV.minX + PV.maxX) / 2, Zw = layout.WALLS.boundary[0][1] + layout.WALLS.thickness / 2; // wall face
  const W = (x, y, z) => [X0 + x, y, Zw + z];       // local (x', y, z') -> world, z' south from wall face
  const FY = PV.floorY;
  // ---------------- key dimensions
  const colX = 1.3, colZ = 1.85, eaveZ = 2.45, eaveX = 1.9, gableX = 1.15;
  const hE = 3.12; // eave line height (before corner lift)
  const h = (e) => hE + 0.48 * e + 0.085 * e * e;           // 举折: steeper towards the ridge
  const lift = (dc, e) => 0.2 * (1 - smoothstep(0, 1.2, dc)) * (1 - smoothstep(0, 0.95, e));
  const eMax = eaveZ;                                       // front slope: e from eave (0) to the wall (2.45)
  // front slope surface
  const Sf = (u, t) => { const e = eaveZ - t; const dc = Math.max(0, eaveX - Math.abs(u)); return W(u, h(e) + lift(dc, e), t); };
  const tRf = (u) => { const a = Math.abs(u); return a <= gableX ? [0, eaveZ] : [Math.min(eaveZ - 0.02, 0.55 + a), eaveZ]; };
  // side slopes: u = z' across, t = |x'| - gableX (0 at gable base .. 0.75 at side eave)
  const Ss = (sx) => (u, t) => { const ax = gableX + t; const es = eaveX - ax; const dc = Math.max(0, eaveZ - u); return W(sx * ax, h(es) + lift(dc, es), u); };
  const tRs = (u) => (u <= eaveZ - (eaveX - gableX) ? [0, eaveX - gableX] : [Math.min(eaveX - gableX - 0.02, u - (eaveZ - (eaveX - gableX))), eaveX - gableX]);
  const sideY = (ax, z) => { const es = eaveX - ax; return h(es) + lift(Math.max(0, eaveZ - z), es); };
  const surfY = (x, z) => { // roof surface height at local (x', z') — whichever slope applies
    const ax = Math.abs(x);
    const eF = eaveZ - z, eS = eaveX - ax;
    if (ax <= gableX || eF <= eS) return h(eF) + lift(Math.max(0, eaveX - ax), eF);
    return h(eS) + lift(Math.max(0, eaveZ - z), eS);
  };
  // ---------------- tiles
  buildTileSurface(B, Sf, -eaveX, eaveX, tRf, { pitch: 0.235, nt: 9, keyUnder: 'wangzhuan', underOff: 0.075, seed: 3 });
  for (const sx of [-1, 1]) buildTileSurface(B, Ss(sx), 0.02, eaveZ, tRs, { pitch: 0.235, nt: 4, keyUnder: 'wangzhuan', underOff: 0.075, seed: 5 + sx });
  // ---------------- ridges
  // main ridge against the wall
  { const pts = []; for (let k = 0; k <= 6; k++) { const x = -gableX - 0.05 + (2 * gableX + 0.1) * k / 6; pts.push(W(x, h(eMax) + 0.02, 0.07)); } ridgeSweep(B, pts, 0.085, 0.16); }
  for (const sx of [-1, 1]) {
    // 垂脊 along the front-slope verge (gable top edge)
    const vp = []; for (let k = 0; k <= 7; k++) { const t = 0.06 + (eaveZ - (eaveX - gableX) - 0.06) * k / 7; vp.push(add(Sf(sx * gableX, t), [0, 0.03, 0])); }
    if (!dbgSkip.includes('verge')) ridgeSweep(B, vp, 0.06, 0.12);
    // 戗脊: a built-up ridge of stacked tiles down the hip; beyond the corner it sweeps up as the 水戗 on the
    // 嫩戗 (see the timber frame below), tapering to a small upturned tip
    const hp = [];
    for (let k = 0; k <= 10; k++) {
      const q = k / 10; const ax = gableX + (eaveX - gableX) * q, z = (eaveZ - (eaveX - gableX)) + (eaveX - gableX) * q;
      hp.push(W(sx * ax, surfY(sx * ax, z) + 0.02, z));
    }
    const C = hp[hp.length - 1], Cm = hp[hp.length - 2];
    const hd = nrm(sub(C, Cm));                                  // hip direction at the corner (down & out)
    const tip = add(W(sx * (eaveX + 0.33), 0, eaveZ + 0.33), [0, C[1] + 0.34, 0]);
    const ctrl = add(C, hd, 0.2);
    for (let k = 1; k <= 8; k++) { const q = k / 8; const a = (1 - q) * (1 - q), b = 2 * (1 - q) * q, c = q * q; hp.push([a * C[0] + b * ctrl[0] + c * tip[0], a * C[1] + b * ctrl[1] + c * tip[1], a * C[2] + b * ctrl[2] + c * tip[2]]); }
    if (!dbgSkip.includes('hip')) stackedRidge(B, hp, { courses: 0.14, taperFrom: 0.86 });
    // 博脊 flashing where the side slope meets the gable
    const bp = []; for (let k = 0; k <= 4; k++) { const z = 0.02 + (eaveZ - (eaveX - gableX) - 0.04) * k / 4; bp.push(add(Ss(sx)(z, 0.0), [0, 0.03, 0])); }
    if (!dbgSkip.includes('bo')) ridgeSweep(B, bp, 0.05, 0.08);
    // half 山花 gable (plastered) + 博风 board
    const gs = B.soup('plaster', TINT.gable);
    const zTop = eaveZ - (eaveX - gableX), yBase = h(eaveX - gableX) - 0.06;
    const N = 8, pts = [];
    for (let k = 0; k <= N; k++) { const z = zTop * (1 - k / N); pts.push([z, h(eaveZ - z) - 0.09]); }
    // polygon in (z, y): base from (0,yBase) to (zTop,yBase), then up the verge back to (0, top)
    const poly = [[0.0, yBase], [zTop, yBase], ...pts.slice(1)];
    const n = [sx, 0, 0];
    const tris = THREE.ShapeUtils.triangulateShape(poly.map((p) => new THREE.Vector2(p[0], p[1])), []);
    for (const t of tris) {
      const P = t.map((i) => W(sx * (gableX - 0.02), poly[i][1], poly[i][0]));
      const U = t.map((i) => [poly[i][0], poly[i][1]]);
      const A = { p: P[0], n, uv: U[0] }, Bv = { p: P[1], n, uv: U[1] }, C = { p: P[2], n, uv: U[2] };
      const cr = crs(sub(P[1], P[0]), sub(P[2], P[0]));
      if (cr[0] * sx < 0) gs.tri(A, C, Bv); else gs.tri(A, Bv, C);
    }
    const bf = []; for (let k = 0; k <= 8; k++) { const z = 0.02 + (zTop - 0.02) * k / 8; bf.push(W(sx * (gableX + 0.012), h(eaveZ - z) - 0.12, z)); }
    if (!dbgSkip.includes('bofeng')) for (let k = 0; k < bf.length - 1; k++) beam(B.soup('woodFrame'), bf[k], bf[k + 1], 0.03, 0.16, 0.004);
  }
  // ---------------- 泛水 / 披水 where the roof meets the boundary wall: a lime fillet run up the wall face and,
  // above it, a projecting drip course of real tiles set into the wall that throws water clear of the joint
  {
    const fil = B.soup('plaster', [0.64, 0.64, 0.8]);
    const strip = (pA, pB, qA, qB) => { fil.quad({ p: pA, n: [0, 0.6, 0.8], uv: [pA[0], pA[1]] }, { p: pB, n: [0, 0.6, 0.8], uv: [pB[0], pB[1]] }, { p: qB, n: [0, 0.6, 0.8], uv: [qB[0], qB[1]] }, { p: qA, n: [0, 0.6, 0.8], uv: [qA[0], qA[1]] }); };
    // top: behind the half ridge
    const yT = h(eMax) + 0.13, yP = h(eMax) + 0.34;
    const NT = 6;
    for (let k = 0; k < NT; k++) {
      const xa = -gableX - 0.08 + (2 * gableX + 0.16) * k / NT, xb = -gableX - 0.08 + (2 * gableX + 0.16) * (k + 1) / NT;
      strip(W(xa, yT, 0.075), W(xb, yT, 0.075), W(xa, yP - 0.03, 0.002), W(xb, yP - 0.03, 0.002));
    }
    buildTileSurface(B, (u, t) => W(u, yP - 0.38 * t, t + 0.004), -gableX - 0.12, gableX + 0.12, () => 0.17, { pitch: 0.2, nt: 1, keyUnder: 'dressed', underOff: 0.03, seed: 41, moss: 0.9 });
    // sides: down the hipped side slopes
    for (const sx of [-1, 1]) {
      const ys = (ax) => sideY(Math.min(ax, eaveX), 0.12) + 0.025;
      const N2 = 5;
      for (let k = 0; k < N2; k++) {
        const aA = gableX + (eaveX - 0.04 - gableX) * k / N2, aB = gableX + (eaveX - 0.04 - gableX) * (k + 1) / N2;
        const p1 = W(sx * aA, ys(aA), 0.12), p2 = W(sx * aB, ys(aB), 0.12), q1 = W(sx * aA, ys(aA) + 0.19, 0.002), q2 = W(sx * aB, ys(aB) + 0.19, 0.002);
        if (sx > 0) strip(p1, p2, q1, q2); else strip(p2, p1, q2, q1);
      }
      buildTileSurface(B, (u, t) => { const y = ys(u) + 0.22; return W(sx * u, y - 0.38 * t, t + 0.004); }, gableX + 0.02, eaveX - 0.04, () => 0.16, { pitch: 0.2, nt: 1, keyUnder: 'dressed', underOff: 0.03, seed: 43 + sx, moss: 0.9 });
    }
  }
  // ---------------- timber frame
  const wf = B.soup('woodFrame');
  const colTop = 3.16;
  for (const sx of [-1, 1]) {
    const c = W(sx * colX, 0, colZ);
    cylinder(wf, c[0], c[2], FY + 0.1, colTop, [0.105, 0.097], 14, { grainY: true });
    // engaged back column (half-round against the wall)
    const b = W(sx * colX, 0, 0.0);
    cylinder(wf, b[0], b[2], FY + 0.1, colTop, 0.1, 8, { grainY: true, a0: 0, a1: Math.PI });
    // stone drum bases
    const gb = B.soup('granite');
    cylinder(gb, c[0], c[2], FY, FY + 0.11, [0.16, 0.13], 14, { capTop: true });
    // side tie beam (枋) + 双步梁 carrying the 童柱
    beam(wf, W(sx * colX, colTop - 0.25, 0.02), W(sx * colX, colTop - 0.25, colZ), 0.09, 0.17);
    // gable beam (山界梁) inside the gable plane, resting on the front eave purlin and the wall
    beam(wf, W(sx * (gableX - 0.06), colTop + 0.06, 0.02), W(sx * (gableX - 0.06), colTop + 0.06, colZ - 0.04), 0.12, 0.2);
    // 童柱 (short post) on it supporting the 金桁
    const zj = 0.95;
    cylinder(wf, X0 + sx * (gableX - 0.06), Zw + zj, colTop + 0.16, h(eaveZ - zj) - 0.24, 0.07, 10, { grainY: true });
    // eave purlin along the side
    roundBar(wf, W(sx * colX, h(eaveX - colX) - 0.17, 0.0), W(sx * colX, h(eaveX - colX) - 0.17, colZ + 0.06), 0.075);
    // 老戗 hip beam from the gable corner down to the eave corner, projecting 0.2 m beyond it (水戗发戗: the
    // timber only lifts a little; the tile 水戗 above does the sweep)
    const p0 = W(sx * (gableX - 0.05), surfY(sx * gableX, eaveZ - (eaveX - gableX)) - 0.2, eaveZ - (eaveX - gableX) - 0.05);
    const p1 = W(sx * (eaveX + 0.14), surfY(sx * eaveX, eaveZ) - 0.13, eaveZ + 0.14);
    beam(wf, p0, p1, 0.1, 0.12, 0.012);
    // short 嫩戗 rising from the 老戗 end under the 水戗 curl, 菱角木 wedge filling the angle
    const dOut = nrm([sx, 0, 1]);
    const nd = nrm(add(dOut, [0, 0.62, 0]));
    const p2 = add(p1, nd, 0.26);
    beam(wf, add(p1, nd, -0.04), p2, 0.08, 0.075, 0.01);
    const ld = nrm(sub(p1, p0));
    const wA = add(p1, ld, -0.24), wB = add(p1, nd, 0.2);
    beam(wf, add(wA, [0, 0.035, 0]), add(wB, [0, -0.015, 0]), 0.065, 0.05, 0.008);
  }
  // front tie beam + eave purlin
  beam(wf, W(-colX, colTop - 0.25, colZ), W(colX, colTop - 0.25, colZ), 0.09, 0.19);
  roundBar(wf, W(-colX - 0.06, h(eaveZ - colZ) - 0.17, colZ), W(colX + 0.06, h(eaveZ - colZ) - 0.17, colZ), 0.078);
  // 金桁 (intermediate purlin) + ridge purlin (half buried in wall)
  roundBar(wf, W(-gableX - 0.0, h(eaveZ - 0.95) - 0.17, 0.95), W(gableX + 0.0, h(eaveZ - 0.95) - 0.17, 0.95), 0.075);
  roundBar(wf, W(-gableX + 0.02, h(eMax - 0.1) - 0.18, 0.1), W(gableX - 0.02, h(eMax - 0.1) - 0.18, 0.1), 0.075);
  // ---------------- rafters (椽) under the 望砖
  const rs = B.soup('woodFrame');
  const under = 0.075 + 0.026;   // rafter centre below tile surface
  const rafterAlong = (pts) => { for (let k = 0; k < pts.length - 1; k++) beam(rs, pts[k], pts[k + 1], 0.066, 0.045, 0.01); };
  for (let x = -gableX + 0.06; x <= gableX - 0.05; x += 0.235) {
    const pts = []; for (let k = 0; k <= 5; k++) { const z = 0.08 + (eaveZ - 0.05 - 0.08) * k / 5; pts.push(W(x, surfY(x, z) - under, z)); }
    rafterAlong(pts);
  }
  for (const sx of [-1, 1]) {
    // front jack rafters in the hip zone
    for (let ax = gableX + 0.2; ax < eaveX; ax += 0.235) {
      const zh = 0.55 + ax + 0.04; const pts = [];
      for (let k = 0; k <= 2; k++) { const z = zh + (eaveZ - 0.05 - zh) * k / 2; pts.push(W(sx * ax, surfY(sx * ax, z) - under, z)); }
      rafterAlong(pts);
    }
    // side rafters
    for (let z = 0.12; z < eaveZ; z += 0.235) {
      const ax0 = z <= eaveZ - (eaveX - gableX) ? gableX : z - 0.55 + 0.04;
      if (eaveX - 0.05 - ax0 < 0.1) continue;
      const pts = []; for (let k = 0; k <= 3; k++) { const ax = ax0 + 0.02 + (eaveX - 0.05 - ax0 - 0.02) * k / 3; pts.push(W(sx * ax, sideY(ax, z) - under, z)); }
      rafterAlong(pts);
    }
  }
  // ---------------- 连檐 eave board (+ thin 瓦口板 lip) round the side and front eaves, mitred at the corners
  {
    const ep = [];
    const NS = 10, NF = 24;
    for (let k = 0; k <= NS; k++) { const z = 0.03 + (eaveZ - 0.03) * k / NS; ep.push(Ss(-1)(z, eaveX - gableX)); }
    for (let k = 1; k < NF; k++) { const u = -eaveX + 2 * eaveX * k / NF; ep.push(Sf(u, eaveZ)); }
    for (let k = NS; k >= 0; k--) { const z = 0.03 + (eaveZ - 0.03) * k / NS; ep.push(Ss(1)(z, eaveX - gableX)); }
    const fr = framesHorizontal(ep);
    // profile (u outward, v up) relative to the tile-surface eave point: board face 1 cm behind the drip line
    const prof = [[-0.012, -0.03], [-0.012, -0.112], [-0.06, -0.112], [-0.06, -0.03], [-0.03, -0.03], [-0.03, -0.018], [-0.014, -0.018]];
    sweep(B.soup('woodFrame'), fr, prof.slice().reverse(), { closedProfile: true, capStart: true, capEnd: true });
  }
  // ---------------- 挂落 hanging fretwork under the front beam (步步锦-like lattice)
  const gl = B.soup('woodFrame');
  const gy0 = colTop - 0.62, gy1 = colTop - 0.34;
  const fz = colZ + 0.0;
  const bar = (a, b, w = 0.022, d = 0.035) => beam(gl, W(a[0], a[1], fz), W(b[0], b[1], fz), w, d, 0.004, [0, 0, 1]);
  const gx0 = -colX + 0.1, gx1 = colX - 0.1;
  // r3: denser 步步锦 fret (1.8 cm sticks): top rail, mid rail, bottom rail; staggered posts with short
  // T-bars in each band; stiles run down into the 挂落脚
  const fb = (a, b) => bar(a, b, 0.018, 0.03);
  bar([gx0, gy1], [gx1, gy1], 0.026, 0.04); fb([gx0, gy0 + 0.05], [gx1, gy0 + 0.05]);
  for (const x of [gx0, gx1]) bar([x, gy0 - 0.02], [x, gy1], 0.026, 0.04);
  const ym = (gy0 + 0.05 + gy1) / 2; fb([gx0, ym], [gx1, ym]);
  const yU = (ym + gy1) / 2, yL = (gy0 + 0.05 + ym) / 2;
  for (let x = gx0 + 0.07; x < gx1 - 0.03; x += 0.12) { fb([x, ym], [x, gy1]); if (x + 0.06 < gx1 - 0.02) fb([x, yU], [x + 0.06, yU]); }
  for (let x = gx0 + 0.13; x < gx1 - 0.03; x += 0.12) { fb([x, gy0 + 0.05], [x, ym]); fb([x - 0.06, yL], [x, yL]); }
  // pendant 'feet' at the ends (挂落脚)
  for (const x of [gx0, gx1]) { const q = new Soup(); chamferBox(q, 0.05, 0.12, 0.05, 0.01, new THREE.Matrix4().makeTranslation(...W(x, gy0 - 0.06, fz))); gl.append(q); }
  // ---------------- platform, curbs, step, floor
  const gr = B.soup('granite');
  const px = 1.65, pz = 2.22;
  const gbox = (w, hh, d, x, y, z, c = 0.015) => { const q = new Soup(); chamferBox(q, w, hh, d, c, new THREE.Matrix4().makeTranslation(...W(x, y, z))); gr.append(q); };
  // r3b: the curbs are laid as separate 阶沿石 slabs (1.0-1.25 m) with 4 mm lime joints, each a few mm off level /
  // line (no 3.3 m monolith); jitter from a fixed seed
  const rj = rng(4711);
  const slabs = (L, n) => { const w = []; let a = 0; for (let i = 0; i < n; i++) { const l = i === n - 1 ? L - a : L / n * (0.85 + 0.3 * rj()); w.push([a, l]); a += l; } return w; };
  for (const [a, l] of slabs(2 * px, 3)) {
    gbox(l - 0.004, 0.34, 0.3, -px + a + l / 2, FY - 0.17 + (rj() - 0.5) * 0.005, pz - 0.15 + (rj() - 0.5) * 0.004, 0.012 + 0.008 * rj());
  }
  for (const sx of [-1, 1]) for (const [a, l] of slabs(pz - 0.3, 2)) {
    gbox(0.3 + (rj() - 0.5) * 0.004, 0.34, l - 0.004, sx * (px - 0.15), FY - 0.17 + (rj() - 0.5) * 0.004, a + l / 2, 0.012 + 0.008 * rj());
  }
  gbox(1.3, 0.16, 0.36, 0, FY / 2 - 0.08 + 0.005, pz + 0.18, 0.02);         // step (踏跺)
  const fl = B.soup('floor');
  { // diagonal square tiles: rotate UVs 45°
    const x0 = -px + 0.3, x1 = px - 0.3, z0 = 0.0, z1 = pz - 0.3, y = FY - 0.004;
    const uv = (x, z) => { const c = Math.SQRT1_2; return [(x * c - z * c), (x * c + z * c)]; };
    fl.quad({ p: W(x0, y, z0), n: [0, 1, 0], uv: uv(x0, z0) }, { p: W(x1, y, z0), n: [0, 1, 0], uv: uv(x1, z0) }, { p: W(x1, y, z1), n: [0, 1, 0], uv: uv(x1, z1) }, { p: W(x0, y, z1), n: [0, 1, 0], uv: uv(x0, z1) });
  }
  const walk = new THREE.Mesh(new THREE.BoxGeometry(2 * px, 0.34, pz)); walk.position.set(...W(0, FY - 0.17, pz / 2)); walk.updateMatrix(); walk.geometry.applyMatrix4(walk.matrix); out.walkables.push(new THREE.Mesh(walk.geometry));
  const stepW = new THREE.BoxGeometry(1.3, 0.16, 0.36); stepW.translate(...W(0, FY / 2 - 0.075, pz + 0.18)); out.walkables.push(new THREE.Mesh(stepW));
  // ---------------- 吴王靠 benches on both open sides
  const wx = B.soup('woodExt', TINT.bench);
  const dr = B.soup('dressed');
  for (const sx of [-1, 1]) {
    const bx = sx * colX, z0 = 0.12, z1 = colZ - 0.13, L = z1 - z0, zc = (z0 + z1) / 2;
    // low brick seat wall (半墙) + seat board
    { const q = new Soup(); chamferBox(q, 0.24, 0.4, L, 0.01, new THREE.Matrix4().makeTranslation(...W(bx, FY + 0.2, zc))); dr.append(q); }
    { const q = new Soup(); chamferBox(q, 0.34, 0.055, L + 0.06, 0.012, new THREE.Matrix4().makeTranslation(...W(bx + sx * 0.02, FY + 0.43, zc)), { grain: 'z' }); wx.append(q); }
    // goose-neck balusters (鹅颈): smooth S-curves leaning outwards (cubic Bezier in the x'-y plane)
    const bez = (q) => { const P0 = [0, 0], P1 = [0.0, 0.22], P2 = [0.3, 0.26], P3 = [0.27, 0.5]; const a = (1 - q) ** 3, b = 3 * (1 - q) ** 2 * q, c = 3 * (1 - q) * q * q, d = q ** 3; return [a * P0[0] + b * P1[0] + c * P2[0] + d * P3[0], a * P0[1] + b * P1[1] + c * P2[1] + d * P3[1]]; };
    const curve = (z) => { const pts = []; for (let k = 0; k <= 9; k++) { const q = bez(k / 9); pts.push(W(bx + sx * (0.13 + q[0]), FY + 0.455 + q[1], z)); } return pts; };
    const sw = 0.013, sd = 0.018, sc2 = 0.005; const slat = [[sw, -sd + sc2], [sw, sd - sc2], [sw - sc2, sd], [-sw + sc2, sd], [-sw, sd - sc2], [-sw, -sd + sc2], [-sw + sc2, -sd], [sw - sc2, -sd]];
    for (let z = z0 + 0.06; z <= z1 - 0.05; z += 0.105) {
      const c = curve(z); const fr = []; let sl = 0;
      for (let k = 0; k < c.length; k++) {
        const a2 = c[Math.max(0, k - 1)], b2 = c[Math.min(c.length - 1, k + 1)];
        const t = nrm(sub(b2, a2)); const A = [0, 0, 1]; const Bv = nrm(crs(t, A));
        if (k > 0) sl += Math.hypot(...sub(c[k], c[k - 1]));
        fr.push({ p: c[k], a: A, b: Bv, s: sl, t });
      }
      sweep(wx, fr, slat, { closedProfile: true, capStart: true, capEnd: true });
    }
    // top rail + bottom rail
    const top = curve(0)[9], bot = curve(0)[0];
    beam(wx, [top[0], top[1] + 0.02, Zw + z0], [top[0], top[1] + 0.02, Zw + z1], 0.07, 0.05, 0.012);
    beam(wx, [bot[0], bot[1], Zw + z0], [bot[0], bot[1], Zw + z1], 0.05, 0.04, 0.01);
    { const xa = W(bx - sx * 0.2, 0, 0)[0], xb = W(bx + sx * 0.45, 0, 0)[0]; ctx.collision.addBox([Math.min(xa, xb), FY, Zw + z0], [Math.max(xa, xb), FY + 1.0, Zw + z1]); }
  }
  // columns collision
  for (const sx of [-1, 1]) { const c = W(sx * colX, 0, colZ); ctx.collision.addCylinder(c[0], c[2], 0.14, FY, colTop); }
  // ---------------- plaque 「听松」 on the front beam (tilted forward)
  {
    const pw = 0.86, ph = 0.36, yC = colTop - 0.18, zP = colZ + 0.1, tilt = 0.16;
    const ps = B.soup('signs'); const PR = M.signRects.pine;
    const n = nrm([0, -Math.sin(tilt), Math.cos(tilt)]);
    const P = (u, v) => W(u, yC + v * Math.cos(tilt), zP + v * Math.sin(tilt));
    ps.quad({ p: P(-pw / 2, -ph / 2), n, uv: atlasUV(PR, 0, 0) }, { p: P(pw / 2, -ph / 2), n, uv: atlasUV(PR, 1, 0) }, { p: P(pw / 2, ph / 2), n, uv: atlasUV(PR, 1, 1) }, { p: P(-pw / 2, ph / 2), n, uv: atlasUV(PR, 0, 1) });
    const q = new Soup(); const m = new THREE.Matrix4().makeRotationX(tilt); m.setPosition(...W(0, yC, zP - 0.022));
    chamferBox(q, pw + 0.02, ph + 0.02, 0.04, 0.008, m); B.soup('woodFrame').append(q);
  }
  // ---------------- 书条石 tablet set in the back wall
  {
    const tw = 1.16, th = 0.42, yC = FY + 1.38;
    const ts = B.soup('signs'); const TR = M.signRects.tablet;
    const n = [0, 0, 1];
    const P = (u, v) => W(u, yC + v, 0.019);
    ts.quad({ p: P(-tw / 2, -th / 2), n, uv: atlasUV(TR, 0, 0) }, { p: P(tw / 2, -th / 2), n, uv: atlasUV(TR, 1, 0) }, { p: P(tw / 2, th / 2), n, uv: atlasUV(TR, 1, 1) }, { p: P(-tw / 2, th / 2), n, uv: atlasUV(TR, 0, 1) });
    const q = new Soup(); chamferBox(q, tw + 0.08, th + 0.08, 0.02, 0.006, new THREE.Matrix4().makeTranslation(...W(0, yC, 0.004))); B.soup('dressed').append(q);
  }
  // ---------------- hanging lantern point (built by walls.js / lantern.js)
  { const cl = W(0, 0, 1.02); out.lantern = { hang: [cl[0], h(eaveZ - 0.95) - 0.25, cl[2]], center: [cl[0], 2.5, cl[2]] }; }
  // ---------------- eave drip line (front + sides, following the lifted eave)
  const ep = [];
  for (let k = 0; k <= 6; k++) { const z = 0.25 + (eaveZ - 0.25) * k / 6; ep.push(add(Ss(-1)(z, eaveX - gableX + 0.02), [0, -0.07, 0])); }
  for (let k = 1; k <= 12; k++) { const u = -eaveX + 2 * eaveX * k / 12; ep.push(add(Sf(u, eaveZ + 0.02), [0, -0.07, 0])); }
  for (let k = 6; k >= 0; k--) { const z = 0.25 + (eaveZ - 0.25) * k / 6; ep.push(add(Ss(1)(z, eaveX - gableX + 0.02), [0, -0.07, 0])); }
  out.eaves.push(ep);
  void r;
}
