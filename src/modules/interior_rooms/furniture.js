// Ming-dynasty furniture builders (明式家具), proportions after Wang Shixiang's surveys.
// Convention: origin at floor centre of the piece, FRONT faces +Z, width along X, metres.
// Each builder takes a Batch view P and a materials bag W, returns a footprint {w, d, h}.
import * as THREE from 'three';
import { M, rbox, rboxMM, cyl, tube, sweep, loft, extrude, rrectProfile, lathe, scaleUV } from './kit.js';
import { rng } from '../../core/util.js';

const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ----------------------------------------------------------------------------- shared parts
/** Two-step top with 冰盘沿 (ice-plate edge): top face at y. */
function topSlab(P, mat, w, d, y, o = {}) {
  const t1 = o.t1 ?? 0.026, t2 = o.t2 ?? 0.018, inset = o.inset ?? 0.009;
  const uo = o.uo ?? 0;
  const fl = o.wear !== undefined ? { wear: o.wear } : undefined;
  P.add(rbox(w, t1, d, { r: 0.007, grain: 'x', uo }), mat, M(0, y - t1 / 2, 0), fl);
  P.add(rbox(w - inset * 2, t2, d - inset * 2, { r: 0.008, grain: 'x', uo: uo + 0.3 }), mat, M(0, y - t1 - t2 / 2, 0), fl);
  return y - t1 - t2;
}
/** Leg with 马蹄足 (horse-hoof foot turning inward along (ix,iz)). Square section s. */
function hoofLeg(P, mat, x, z, h, s, ix, iz, o = {}) {
  const k = o.hoof ?? 0.014;
  const secs = [
    { y: 0, w: s * 1.02, d: s * 1.02, x: ix * k * 1.25, z: iz * k * 1.25, r: 0.004 },
    { y: 0.012, w: s * 1.08, d: s * 1.08, x: ix * k * 1.1, z: iz * k * 1.1, r: 0.006 },
    { y: 0.035, w: s * 1.0, d: s * 1.0, x: ix * k * 0.55, z: iz * k * 0.55, r: 0.006 },
    { y: 0.07, w: s * 0.86, d: s * 0.86, x: 0, z: 0, r: 0.006 },
    { y: 0.12, w: s * 0.9, d: s * 0.9, r: 0.006 },
    { y: h, w: s, d: s, r: 0.006 },
  ];
  P.add(loft(secs, { uo: x * 3.1 + z }), mat, M(x, 0, z));
}
/** Cabriole leg 三弯腿 with outward-curled foot. Outward direction (ox,oz). */
function cabrioleLeg(P, mat, x, z, h, s, ox, oz) {
  const secs = [];
  const N = 9;
  for (let i = 0; i <= N; i++) {
    const t = i / N, y = t * h;
    // S-curve: knee bulges outward near top, ankle tucks in, foot kicks out
    const off = 0.03 * Math.sin(Math.PI * Math.min(1, t * 1.25)) * (t > 0.6 ? 1 : 0.7) - 0.022 * Math.exp(-(((t - 0.18) / 0.1) ** 2)) + 0.028 * Math.exp(-(((t - 0.02) / 0.05) ** 2));
    const ss = s * (0.62 + 0.38 * sm(0.1, 0.85, t)) * (t < 0.06 ? 1.25 : 1);
    secs.push({ y, w: ss, d: ss, x: ox * off, z: oz * off, r: 0.005 });
  }
  P.add(loft(secs), mat, M(x, 0, z));
}
/** Round tapered leg with slight splay: from floor (x+sx, z+sz) to top (x, z). */
function roundLeg(P, mat, x, z, y1, r0, r1, sx = 0, sz = 0) {
  P.add(tube([[x + sx, 0, z + sz], [x, y1, z]], (t) => r0 + (r1 - r0) * t, { radial: 12, segs: 2, caps: true, vo: Math.abs(x * 7.3 + z * 3.1) % 0.5, uo: Math.abs(x * 2.1) % 1 }), mat);
}
/** Apron (牙条) with 牙头 cloud spandrels flanking each leg (夹头榫 tables). Lies in XY, centred. */
function apronShape(halfLen, legX, hA, hS, ext = 0.085) {
  const pts = [];
  const N = 90;
  const bottom = (x) => {
    const d = Math.abs(Math.abs(x) - legX);
    const lobe = 1 - sm(0.032, ext, d);
    const notch = 0.012 * Math.exp(-((((Math.abs(x) - legX) * Math.sign(Math.abs(x) - legX) - 0.052) / 0.009) ** 2));
    return -(hA + (hS - hA) * lobe) + notch;
  };
  pts.push([-halfLen, 0], [halfLen, 0]);
  for (let i = 0; i <= N; i++) { const x = halfLen - (i / N) * 2 * halfLen; pts.push([x, bottom(x)]); }
  return pts;
}
/** 壸门 (kunmen) arch apron: bottom edge dips near legs and rises to a cusp at the centre. */
function kunmenShape(halfLen, h0, h1, cusp = 0.012) {
  const pts = [[-halfLen, 0], [halfLen, 0]];
  const N = 64;
  for (let i = 0; i <= N; i++) {
    const x = halfLen - (i / N) * 2 * halfLen; const t = Math.abs(x) / halfLen;
    let y = h0 + (h1 - h0) * sm(0.45, 1.0, t) ** 1.4;
    y += cusp * Math.exp(-((t / 0.06) ** 2)) - cusp * 0.6 * Math.exp(-(((t - 0.16) / 0.06) ** 2));
    pts.push([x, -y]);
  }
  return pts;
}
/**
 * 卍字锦 (interlocking wan-character) lattice in the XY plane, w x h, centred, bar width b, thickness t.
 * Period-5 meander on a grid of unit `cell`: horizontal unit segment (i,j) drawn iff (i-2j) mod 5 < 3,
 * vertical (i,j) iff (j+2i) mod 5 < 3; collinear unit segments are merged into single bars (攒接 pieces).
 */
export function wanLattice(P, mat, w, h, cell, b, t) {
  const nx = Math.max(2, Math.round(w / cell)), ny = Math.max(2, Math.round(h / cell));
  const ux = w / nx, uy = h / ny, x0 = -w / 2, y0 = -h / 2;
  const md = (v) => ((v % 5) + 5) % 5;
  const bar = (X0, Y0, X1, Y1, horiz) => {
    X0 = Math.max(X0, -w / 2); X1 = Math.min(X1, w / 2); Y0 = Math.max(Y0, -h / 2); Y1 = Math.min(Y1, h / 2);
    if (X1 - X0 < 1e-4 || Y1 - Y0 < 1e-4) return;
    P.add(rboxMM(X0, Y0, -t / 2, X1, Y1, t / 2, { r: Math.min(0.0011, t * 0.22, b * 0.22), grain: horiz ? 'x' : 'y' }), mat);   // r3b: eased arrises
  };
  for (let j = 1; j < ny; j++) {           // interior rows only (the frame supplies the border)
    let run = -1;
    for (let i = 0; i <= nx; i++) {
      const on = i < nx && md(i - 2 * j) < 3;
      if (on && run < 0) run = i;
      if (!on && run >= 0) { bar(x0 + run * ux - b / 2, y0 + j * uy - b / 2, x0 + i * ux + b / 2, y0 + j * uy + b / 2, true); run = -1; }
    }
  }
  for (let i = 1; i < nx; i++) {
    let run = -1;
    for (let j = 0; j <= ny; j++) {
      const on = j < ny && md(j + 2 * i) < 3;
      if (on && run < 0) run = j;
      if (!on && run >= 0) { bar(x0 + i * ux - b / 2, y0 + run * uy - b / 2, x0 + i * ux + b / 2, y0 + j * uy + b / 2, false); run = -1; }
    }
  }
}
/** Rectangular frame (four members) in XY plane centred, outer w x h, member width m, thickness t. */
function frameXY(P, mat, w, h, m, t, z = 0, o = {}) {
  P.add(rboxMM(-w / 2, h / 2 - m, z - t / 2, w / 2, h / 2, z + t / 2, { r: o.r ?? 0.004, grain: 'x' }), mat);
  P.add(rboxMM(-w / 2, -h / 2, z - t / 2, w / 2, -h / 2 + m, z + t / 2, { r: o.r ?? 0.004, grain: 'x' }), mat);
  P.add(rboxMM(-w / 2, -h / 2 + m, z - t / 2, -w / 2 + m, h / 2 - m, z + t / 2, { r: o.r ?? 0.004, grain: 'y' }), mat);
  P.add(rboxMM(w / 2 - m, -h / 2 + m, z - t / 2, w / 2, h / 2 - m, z + t / 2, { r: o.r ?? 0.004, grain: 'y' }), mat);
}
/** Brass drop pull (吊牌) with backplate, facing +Z at (x,y,z). */
export function brassPull(P, W, x, y, z, s = 1, o = {}) {
  const fl = { noCast: true };
  if (o.plate !== false) P.add(cyl(0.017 * s, 0.017 * s, 0, 0.002, 16), W.brass, M(x, y, z + 0.001, Math.PI / 2, 0, 0), fl);
  P.add(new THREE.TorusGeometry(0.004 * s, 0.0014 * s, 6, 10), W.brass, M(x, y + 0.004 * s, z + 0.004, 0, Math.PI / 2, 0), fl);
  P.add(rbox(0.012 * s, 0.03 * s, 0.003, { r: 0.001 }), W.brass, M(x, y - 0.012 * s, z + 0.006, 0.12, 0, 0), fl);
}

// ----------------------------------------------------------------------------- 画案 / 条桌 (夹头榫)
export function recessedTable(P, W, o = {}) {
  const L = o.L ?? 1.72, D = o.D ?? 0.70, H = o.H ?? 0.80, w = o.mat || W.hhl;
  const yb = topSlab(P, w, L, D, H, { uo: o.uo ?? 0, wear: o.wear });
  const legX = L / 2 - (o.legIn ?? 0.17), legZ = D / 2 - 0.05, lr = o.legR ?? 0.025;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) roundLeg(P, w, sx * legX, sz * legZ, yb + 0.004, lr * 1.04, lr * 0.92, sx * 0.014, sz * 0.008);
  // long aprons with spandrels, clamped in the leg slots
  const halfLen = legX + 0.09;
  for (const sz of [-1, 1]) {
    const sh = apronShape(halfLen, legX, 0.046, 0.105);
    P.add(extrude(sh, 0.019, { grain: 'x', bevel: 0.002 }), w, M(0, yb, sz * legZ));
  }
  // end aprons + double stretchers between front & back legs
  for (const sx of [-1, 1]) {
    const sh = apronShape(legZ, legZ * 3, 0.04, 0.04);
    P.add(extrude(sh, 0.017, { grain: 'x', bevel: 0.002 }), w, M(sx * legX, yb, 0, 0, Math.PI / 2, 0));
    for (const hy of [0.17, 0.27]) {
      const xx = sx * (legX + 0.014 * (1 - hy / H));
      P.add(tube([[xx, hy, -legZ - 0.006], [xx, hy, legZ + 0.006]], 0.0125, { radial: 10, segs: 2 }), w);
    }
  }
  return { w: L, d: D, h: H };
}

// ----------------------------------------------------------------------------- 南官帽椅
export function chairNanGuanmao(P, W, o = {}) {
  const w = o.mat || W.hhl;
  const xL = 0.262, zF = 0.198, zB = -0.205, sh = 0.50;
  // back posts + crest rail as one continuous member (软圆角 joints)
  const post = (s) => [[s * xL, 0, zB], [s * xL, 0.25, zB], [s * xL, sh, zB], [s * (xL - 0.002), 0.70, zB - 0.016], [s * (xL - 0.006), 0.88, zB - 0.038], [s * (xL - 0.014), 0.99, zB - 0.056], [s * (xL - 0.04), 1.045, zB - 0.068], [s * (xL - 0.11), 1.064, zB - 0.08]];
  const pts = [...post(-1), [0, 1.07, zB - 0.092], ...post(1).reverse()];
  P.add(tube(pts, (t) => 0.0158 + 0.0025 * Math.exp(-(((t - 0.5) / 0.12) ** 2)), { radial: 10, step: 0.02, vo: 0.11, uo: 0.3 }), w, null, { wear: (p) => sm(0.75, 1.0, p.y) * 0.8 });
  // front legs -> 鹅脖 -> arms -> back posts
  for (const s of [-1, 1]) {
    const arm = [[s * xL, 0, zF], [s * xL, 0.25, zF], [s * xL, sh, zF], [s * (xL + 0.004), 0.60, zF - 0.006], [s * (xL + 0.01), 0.665, zF - 0.022], [s * (xL + 0.02), 0.695, zF - 0.05], [s * (xL + 0.03), 0.705, zF - 0.1], [s * (xL + 0.036), 0.703, 0.02], [s * (xL + 0.03), 0.698, -0.08], [s * (xL + 0.012), 0.69, -0.165], [s * (xL - 0.001), 0.687, zB - 0.012]];
    P.add(tube(arm, (t) => (t < 0.45 ? 0.0158 : 0.0158 - 0.0028 * sm(0.45, 0.7, t)), { radial: 10, step: 0.02, vo: s > 0 ? 0.23 : 0.37, uo: s > 0 ? 0.9 : 1.7 }), w, null, { wear: (p) => sm(0.6, 0.69, p.y) * (0.6 + 0.4 * sm(-0.1, 0.15, p.z)) });
    // 联帮棍 S-curved arm brace
    P.add(tube([[s * xL, sh - 0.005, 0.0], [s * (xL + 0.018), 0.58, 0.004], [s * (xL + 0.03), 0.65, -0.004], [s * (xL + 0.034), 0.688, -0.006]], (t) => 0.0085 - 0.002 * t, { radial: 8, segs: 10, caps: true, vo: s > 0 ? 0.41 : 0.53 }), w);
  }
  // seat frame (大边 / 抹头) + cane panel
  const fr = { r: 0.008 };
  P.add(rboxMM(-0.298, sh - 0.034, zF - 0.024, 0.298, sh, zF + 0.026, { ...fr, grain: 'x' }), w, null, { wear: 0.6 });
  P.add(rboxMM(-0.298, sh - 0.034, zB - 0.026, 0.298, sh, zB + 0.024, { ...fr, grain: 'x', uo: 0.4 }), w);
  for (const s of [-1, 1]) P.add(rboxMM(s * 0.248, sh - 0.034, zB - 0.02, s * 0.298, sh, zF + 0.02, { ...fr, grain: 'z' }), w);
  P.add(rboxMM(-0.249, sh - 0.012, zB + 0.022, 0.249, sh - 0.005, zF - 0.022, { r: 0.002, grain: 'x' }), W.cane);
  // S-curved back splat (靠背板)
  P.add(sweep([[0, sh - 0.002, zB - 0.004], [0, 0.6, zB - 0.022], [0, 0.72, zB - 0.026], [0, 0.84, zB - 0.04], [0, 0.96, zB - 0.064], [0, 1.058, zB - 0.088]], rrectProfile(0.15, 0.014, 0.004, 2), { up: [0, 0, 1], scale: (t) => [0.84 + 0.16 * t, 1], step: 0.02 }), w);
  // 券口牙子 under the seat front; plain aprons on sides/back
  P.add(extrude(kunmenShape(0.25, 0.022, 0.07, 0.01), 0.014, { grain: 'x' }), w, M(0, sh - 0.034, zF));
  for (const s of [-1, 1]) P.add(extrude(kunmenShape(0.19, 0.022, 0.034, 0), 0.013, { grain: 'x' }), w, M(s * xL, sh - 0.034, (zF + zB) / 2, 0, Math.PI / 2, 0));
  P.add(extrude(kunmenShape(0.25, 0.02, 0.03, 0), 0.013, { grain: 'x' }), w, M(0, sh - 0.034, zB));
  // 步步高赶枨: footrest lowest, sides higher, back highest
  P.add(rboxMM(-0.25, 0.058, zF - 0.012, 0.25, 0.084, zF + 0.012, { r: 0.005, grain: 'x' }), w);
  P.add(extrude(kunmenShape(0.22, 0.012, 0.03, 0), 0.01, { grain: 'x' }), w, M(0, 0.058, zF));
  for (const s of [-1, 1]) P.add(tube([[s * xL, 0.15, zB], [s * xL, 0.15, zF]], 0.0108, { radial: 10, segs: 2, vo: s > 0 ? 0.61 : 0.73 }), w);
  P.add(tube([[-xL, 0.215, zB], [xL, 0.215, zB]], 0.0108, { radial: 10, segs: 2, vo: 0.83 }), w);
  return { w: 0.62, d: 0.52, h: 1.07 };
}

// ----------------------------------------------------------------------------- 书格
export function bookshelf(P, W, o = {}) {
  const w = o.mat || W.jumu; const Wd = o.W ?? 0.96, D = o.D ?? 0.40, H = o.H ?? 1.86;
  const s = 0.036, px = Wd / 2 - s / 2, pz = D / 2 - s / 2;
  const shelves = o.shelves ?? [0.20, 0.62, 1.06, 1.46];
  const r = rng(o.seed ?? 3);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    P.add(rbox(s, H, s, { r: 0.006, grain: 'y', uo: r() * 3 }), w, M(sx * px, H / 2, sz * pz));
  }
  const board = (y, t = 0.02) => P.add(rboxMM(-Wd / 2 + 0.008, y - t, -D / 2 + 0.008, Wd / 2 - 0.008, y, D / 2 - 0.008, { r: 0.004, grain: 'x', uo: r() * 4 }), w);
  for (const y of shelves) board(y);
  board(H, 0.026); // top
  // edge frames on the shelves (front stile rails)
  for (const y of [...shelves, H]) P.add(rboxMM(-px, y - 0.034, D / 2 - 0.03, px, y - 0.012, D / 2 - 0.006, { r: 0.004, grain: 'x' }), w);
  // low 栏杆 rails on back + sides of each shelf (not top)
  for (const y of shelves) {
    const rh = 0.07;
    P.add(rboxMM(-px, y + rh - 0.016, -pz - 0.012, px, y + rh, -pz + 0.012, { r: 0.003, grain: 'x' }), w);
    for (let k = 1; k < 6; k++) { const x = -px + (2 * px * k) / 6; P.add(rboxMM(x - 0.006, y, -pz - 0.008, x + 0.006, y + rh - 0.016, -pz + 0.008, { r: 0.002, grain: 'y' }), w); }
    for (const sx of [-1, 1]) {
      P.add(rboxMM(sx * px - 0.012, y + rh - 0.016, -pz, sx * px + 0.012, y + rh, pz, { r: 0.003, grain: 'z' }), w);
      for (let k = 1; k < 3; k++) { const z = -pz + (2 * pz * k) / 3; P.add(rboxMM(sx * px - 0.008, y, z - 0.006, sx * px + 0.008, y + rh - 0.016, z + 0.006, { r: 0.002, grain: 'y' }), w); }
    }
  }
  // 券口 arched aprons at the top of each opening (front + sides)
  const tops = [...shelves.slice(1).map((y) => y - 0.02), H - 0.026];
  if (o.drawers !== false) tops[1] = shelves[2] - 0.12;  // drawer band takes the upper part of level 2
  for (let i = 0; i < tops.length; i++) {
    const y = tops[i];
    P.add(extrude(kunmenShape(px - s / 2, 0.012, 0.05, 0.006), 0.012, { grain: 'x' }), w, M(0, y, pz));
    for (const sx of [-1, 1]) P.add(extrude(kunmenShape(pz - s / 2, 0.01, 0.04, 0.0), 0.012, { grain: 'x' }), w, M(sx * px, y, 0, 0, Math.PI / 2, 0));
  }
  // drawers (抽屉) band under shelf 3
  if (o.drawers !== false) {
    const y0 = shelves[2] - 0.12, y1 = shelves[2] - 0.02;
    board(y0 + 0.012, 0.012);
    const dw = (2 * px - s) / 2;
    for (const k of [-1, 1]) {
      const cx = k * dw / 2;
      P.add(rboxMM(cx - dw / 2 + 0.004, y0 + 0.012, D / 2 - 0.022, cx + dw / 2 - 0.004, y1 - 0.004, D / 2 - 0.004, { r: 0.004, grain: 'x', uo: r() }), w);
      brassPull(P, W, cx, (y0 + y1) / 2 + 0.004, D / 2 - 0.004, 0.9);
    }
    P.add(rboxMM(-0.008, y0 + 0.012, D / 2 - 0.026, 0.008, y1, D / 2 - 0.008, { r: 0.002, grain: 'y' }), w);
  }
  // bottom 牙条 between legs
  P.add(extrude(kunmenShape(px - s / 2, 0.02, 0.06, 0.008), 0.014, { grain: 'x' }), w, M(0, shelves[0] - 0.02, pz));
  for (const sx of [-1, 1]) P.add(extrude(kunmenShape(pz - s / 2, 0.02, 0.05, 0), 0.014, { grain: 'x' }), w, M(sx * px, shelves[0] - 0.02, 0, 0, Math.PI / 2, 0));
  return { w: Wd, d: D, h: H, shelves, tops };
}

// ----------------------------------------------------------------------------- 琴桌 (with 罗锅枨 + 矮老)
export function qinTable(P, W, o = {}) {
  const w = o.mat || W.jumu; const L = o.L ?? 1.16, D = o.D ?? 0.42, H = o.H ?? 0.70;
  const yb = topSlab(P, w, L, D, H, { t1: 0.03, t2: 0.016, inset: 0.008 });
  const s = 0.042, lx = L / 2 - s / 2 - 0.012, lz = D / 2 - s / 2 - 0.012;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) hoofLeg(P, w, sx * lx, sz * lz, yb, s, -sx, -sz, { hoof: 0.01 });
  // aprons (straight 牙条)
  for (const sz of [-1, 1]) P.add(rboxMM(-lx, yb - 0.035, sz * lz - 0.009, lx, yb, sz * lz + 0.009, { r: 0.003, grain: 'x' }), w);
  for (const sx of [-1, 1]) P.add(rboxMM(sx * lx - 0.009, yb - 0.035, -lz, sx * lx + 0.009, yb, lz, { r: 0.003, grain: 'z' }), w);
  // humpbacked stretchers 罗锅枨 on long sides + 矮老 struts
  for (const sz of [-1, 1]) {
    const z = sz * lz, yl = yb - 0.13, yh = yb - 0.082;
    P.add(sweep([[-lx, yl, z], [-lx + 0.1, yl, z], [-lx + 0.2, yh, z], [0, yh, z], [lx - 0.2, yh, z], [lx - 0.1, yl, z], [lx, yl, z]], rrectProfile(0.018, 0.026, 0.006, 2), { step: 0.03 }), w);
    for (const fx of [-0.3, 0.3]) P.add(rboxMM(fx * L - 0.009, yh + 0.012, z - 0.008, fx * L + 0.009, yb - 0.035, z + 0.008, { r: 0.002, grain: 'y' }), w);
  }
  for (const sx of [-1, 1]) P.add(rboxMM(sx * lx - 0.01, yb - 0.13, -lz, sx * lx + 0.01, yb - 0.105, lz, { r: 0.004, grain: 'z' }), w);
  return { w: L, d: D, h: H };
}

// ----------------------------------------------------------------------------- 高花几
export function flowerStand(P, W, o = {}) {
  const w = o.mat || W.zitan; const A = o.A ?? 0.36, H = o.H ?? 0.92;
  const yb = topSlab(P, w, A, A, H, { t1: 0.026, t2: 0.014, inset: 0.008 });
  // 束腰 (waist) + 牙条 with kunmen
  P.add(rboxMM(-A / 2 + 0.022, yb - 0.022, -A / 2 + 0.022, A / 2 - 0.022, yb, A / 2 - 0.022, { r: 0.003 }), w);
  const ya = yb - 0.022;
  const s = 0.034, lx = A / 2 - s / 2 - 0.008;
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2;
    P.add(extrude(kunmenShape(lx - s / 2, 0.018, 0.05, 0.01), 0.014, { grain: 'x' }), w, M(Math.sin(a) * lx, ya, Math.cos(a) * lx, 0, a, 0));
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) hoofLeg(P, w, sx * lx, sz * lx, ya, s, -sx, -sz, { hoof: 0.012 });
  // 托泥 base frame with tiny feet
  const ty = 0.03;
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2;
    P.add(rbox(2 * lx + s, 0.026, 0.034, { r: 0.005, grain: 'x' }), w, M(Math.sin(a) * lx, ty + 0.013, Math.cos(a) * lx, 0, a, 0));
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.add(rbox(0.03, ty, 0.03, { r: 0.006 }), w, M(sx * lx, ty / 2, sz * lx));
  // middle stretchers (single 横枨 at 1/3 height)
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2; P.add(rbox(2 * lx, 0.016, 0.016, { r: 0.005, grain: 'x' }), w, M(Math.sin(a) * lx, H * 0.36, Math.cos(a) * lx, 0, a, 0)); }
  return { w: A, d: A, h: H };
}

// ----------------------------------------------------------------------------- 束腰 platform (榻 / bed seat / 脚踏)
/** 束腰 seat platform: top at y=H, frame rails, cane panel (optional), 束腰, kunmen aprons, hoof legs. */
function waistPlatform(P, W, w, L, D, H, o = {}) {
  const ft = o.frameT ?? 0.055, fw = o.frameW ?? 0.07;
  // frame members (大边 & 抹头) with eased edges, bevelled lower edge (冰盘沿)
  P.add(rboxMM(-L / 2, H - ft, D / 2 - fw, L / 2, H, D / 2, { r: 0.008, grain: 'x' }), w, null, { wear: o.frontWear ?? 0.45 });
  P.add(rboxMM(-L / 2, H - ft, -D / 2, L / 2, H, -D / 2 + fw, { r: 0.008, grain: 'x', uo: 0.7 }), w);
  for (const s of [-1, 1]) P.add(rboxMM(s > 0 ? L / 2 - fw : -L / 2, H - ft, -D / 2 + fw - 0.004, s > 0 ? L / 2 : -L / 2 + fw, H, D / 2 - fw + 0.004, { r: 0.008, grain: 'z' }), w);
  if (o.cane !== false) P.add(rboxMM(-L / 2 + fw - 0.002, H - 0.016, -D / 2 + fw - 0.002, L / 2 - fw + 0.002, H - 0.008, D / 2 - fw + 0.002, { r: 0.001, grain: 'x' }), o.panelMat || W.cane);
  else P.add(rboxMM(-L / 2 + fw - 0.002, H - 0.02, -D / 2 + fw - 0.002, L / 2 - fw + 0.002, H - 0.006, D / 2 - fw + 0.002, { r: 0.001, grain: 'x' }), o.panelMat || w);
  // 束腰
  const wh = o.waist ?? 0.022, wi = 0.014;
  P.add(rboxMM(-L / 2 + wi, H - ft - wh, -D / 2 + wi, L / 2 - wi, H - ft, D / 2 - wi, { r: 0.003, grain: 'x' }), w);
  const ya = H - ft - wh;
  const s = o.leg ?? 0.058, lx = L / 2 - s / 2 - 0.004, lz = D / 2 - s / 2 - 0.004;
  const ah = o.apron ?? 0.06;
  for (const sz of [-1, 1]) P.add(extrude(kunmenShape(lx - s / 2, ah * 0.5, ah, 0.012), 0.018, { grain: 'x' }), w, M(0, ya, sz * (lz + s / 2 - 0.009)));
  for (const sx of [-1, 1]) P.add(extrude(kunmenShape(lz - s / 2, ah * 0.5, ah, 0.01), 0.018, { grain: 'x' }), w, M(sx * (lx + s / 2 - 0.009), ya, 0, 0, Math.PI / 2, 0));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) hoofLeg(P, w, sx * lx, sz * lz, ya, s, -sx, -sz, { hoof: o.hoof ?? 0.018 });
  if (o.midLegs) for (const sz of [-1, 1]) hoofLeg(P, w, 0, sz * lz, ya, s, 0, -sz, { hoof: o.hoof ?? 0.018 });
  return ya;
}
export function daybed(P, W, o = {}) {
  const w = o.mat || W.jumu; const L = o.L ?? 1.86, D = o.D ?? 0.78, H = o.H ?? 0.48;
  waistPlatform(P, W, w, L, D, H, { leg: 0.056, apron: 0.07 });
  return { w: L, d: D, h: H };
}
export function footstool(P, W, o = {}) {
  const w = o.mat || W.jumu; const L = o.L ?? 0.94, D = o.D ?? 0.36, H = o.H ?? 0.16;
  waistPlatform(P, W, w, L, D, H, { frameT: 0.035, frameW: 0.045, waist: 0.012, apron: 0.03, leg: 0.036, cane: false, hoof: 0.01 });
  return { w: L, d: D, h: H };
}

// ----------------------------------------------------------------------------- 炕桌 (束腰三弯腿)
export function kangTable(P, W, o = {}) {
  const w = o.mat || W.zitan; const L = o.L ?? 0.72, D = o.D ?? 0.44, H = o.H ?? 0.27;
  const yb = topSlab(P, w, L, D, H, { t1: 0.022, t2: 0.012, inset: 0.007 });
  P.add(rboxMM(-L / 2 + 0.018, yb - 0.016, -D / 2 + 0.018, L / 2 - 0.018, yb, D / 2 - 0.018, { r: 0.003 }), w);
  const ya = yb - 0.016;
  const s = 0.036, lx = L / 2 - s / 2 - 0.01, lz = D / 2 - s / 2 - 0.01;
  for (const sz of [-1, 1]) P.add(extrude(kunmenShape(lx - s / 2, 0.016, 0.042, 0.01), 0.014, { grain: 'x' }), w, M(0, ya, sz * (lz + 0.008)));
  for (const sx of [-1, 1]) P.add(extrude(kunmenShape(lz - s / 2, 0.016, 0.04, 0.008), 0.014, { grain: 'x' }), w, M(sx * (lx + 0.008), ya, 0, 0, Math.PI / 2, 0));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const n = Math.SQRT1_2; cabrioleLeg(P, w, sx * lx, sz * lz, ya, s, sx * n, sz * n);
  }
  return { w: L, d: D, h: H };
}

// ----------------------------------------------------------------------------- 架子床
/**
 * Canopy bed. Long axis X (L), depth Z (D), front (opening) at +Z.
 * Returns geometry anchors for curtains: {top, inner rect, door posts}.
 */
export function canopyBed(P, W, o = {}) {
  const w = o.mat || W.hhl; const L = o.L ?? 2.16, D = o.D ?? 1.42, SH = o.seat ?? 0.52, TH = o.top ?? 2.24;
  waistPlatform(P, W, w, L, D, SH, { frameT: 0.07, frameW: 0.08, leg: 0.068, apron: 0.085, waist: 0.026, hoof: 0.022, midLegs: true });
  const ps = 0.052; const px = L / 2 - ps / 2 - 0.006, pz = D / 2 - ps / 2 - 0.006;
  const doorX = o.doorX ?? 0.56;   // 门柱 at ±doorX
  const postH = TH - SH;
  // posts (corner + front door posts)
  const posts = [[-px, -pz], [px, -pz], [-px, pz], [px, pz], [-doorX, pz], [doorX, pz]];
  posts.forEach(([x, z], i) => P.add(rbox(ps, postH, ps, { r: 0.008, grain: 'y', uo: i * 1.3 }), w, M(x, SH + postH / 2, z), { wear: i >= 4 ? (p) => Math.exp(-(((p.y + postH / 2 - 0.55) / 0.35) ** 2)) * 0.9 : 0 }));
  // top frame (顶架) + 挂檐 frieze
  const ft = 0.06, fy = TH - ft / 2;
  P.add(rboxMM(-L / 2 + 0.002, TH - ft, pz - ps / 2, L / 2 - 0.002, TH, pz + ps / 2 + 0.004, { r: 0.006, grain: 'x' }), w);
  P.add(rboxMM(-L / 2 + 0.002, TH - ft, -pz - ps / 2 - 0.004, L / 2 - 0.002, TH, -pz + ps / 2, { r: 0.006, grain: 'x' }), w);
  for (const s of [-1, 1]) P.add(rboxMM(s * px - ps / 2 - (s < 0 ? 0.004 : 0), TH - ft, -pz, s * px + ps / 2 + (s > 0 ? 0.004 : 0), TH, pz, { r: 0.006, grain: 'z' }), w);
  void fy;
  // canopy slats across (支撑)
  for (const fx of [-0.33, 0, 0.33]) P.add(rboxMM(fx * L - 0.018, TH - 0.03, -pz, fx * L + 0.018, TH - 0.008, pz, { r: 0.004, grain: 'z' }), w);
  // 挂檐: frieze below the top frame on front + ends: frame + 卍 lattice + 倒挂牙子 brackets
  const fh = 0.17, fyc = TH - ft - fh / 2;
  const frieze = (len, mat4) => {
    const S = P.sub(mat4);
    frameXY(S, w, len, fh, 0.022, 0.024);
    wanLattice(S, w, len - 0.044, fh - 0.044, 0.02, 0.006, 0.014);
  };
  frieze(2 * px - ps, M(0, fyc, pz));
  for (const s of [-1, 1]) frieze(2 * pz - ps, M(s * px, fyc, 0, 0, Math.PI / 2, 0));
  // 倒挂牙子 (hanging spandrel brackets) under the frieze at each post
  const bracket = [[0, 0], [0.13, 0], [0.11, -0.02], [0.06, -0.04], [0.03, -0.075], [0.012, -0.12], [0, -0.13]];
  const brk = (x, z, ry, flip) => P.add(extrude(bracket.map(([a, b]) => [a * flip, b]), 0.014, { grain: 'x' }), w, M(x, TH - ft - fh, z, 0, ry, 0));
  for (const [x, z] of [[-px, pz], [px, pz], [-doorX, pz], [doorX, pz]]) { brk(x + ps / 2, z, 0, 1); brk(x - ps / 2, z, 0, -1); }
  for (const s of [-1, 1]) { brk(s * px, pz - ps / 2, Math.PI / 2, 1); brk(s * px, -pz + ps / 2, Math.PI / 2, -1); }
  // 围子 railings: back (long), two ends, front 门围子
  const rh = 0.34, ry = SH + rh / 2 + 0.01;
  const rail = (len, mat4) => { const S = P.sub(mat4); frameXY(S, w, len, rh, 0.026, 0.026); wanLattice(S, w, len - 0.052, rh - 0.052, 0.024, 0.0068, 0.016); };
  rail(2 * px - ps, M(0, ry, -pz));
  for (const s of [-1, 1]) rail(2 * pz - ps, M(s * px, ry, 0, 0, Math.PI / 2, 0));
  for (const s of [-1, 1]) { const len = px - doorX - ps; rail(len, M(s * (doorX + ps / 2 + len / 2), ry, pz)); }
  return { L, D, SH, TH, px, pz, ps, doorX, innerTop: TH - ft - fh };
}

// ----------------------------------------------------------------------------- 衣架
export function clothesRack(P, W, o = {}) {
  const w = o.mat || W.hhl; const Wd = o.W ?? 1.62, H = o.H ?? 1.74, base = 0.44;
  const px = Wd / 2 - 0.2; const ps = 0.042;
  for (const s of [-1, 1]) {
    const x = s * px;
    // 墩子 base block (shaped foot) + 站牙 spandrels
    const foot = [[-base / 2, 0], [base / 2, 0], [base / 2, 0.035], [base / 2 - 0.04, 0.05], [0.07, 0.07], [0.05, 0.12], [-0.05, 0.12], [-0.07, 0.07], [-base / 2 + 0.04, 0.05], [-base / 2, 0.035]];
    P.add(extrude(foot, 0.075, { grain: 'x', bevel: 0.006, bevelSegments: 2 }), w, M(x, 0, 0, 0, Math.PI / 2, 0));
    const zhan = [[0, 0], [0.11, 0], [0.09, 0.03], [0.05, 0.06], [0.02, 0.12], [0, 0.17]];
    for (const f of [-1, 1]) P.add(extrude(zhan.map(([a, b]) => [a * f, b]), 0.016, { grain: 'y' }), w, M(x, 0.12, f * ps / 2, 0, Math.PI / 2, 0));
    P.add(rbox(ps, H - 0.12, ps, { r: 0.007, grain: 'y', uo: s }), w, M(x, 0.12 + (H - 0.12) / 2 - 0.03, 0));
  }
  // 搭脑 crest rail with upturned carved ends (翘头)
  const half = Wd / 2;
  P.add(sweep([[-half, H + 0.05, 0], [-half + 0.05, H + 0.012, 0], [-half + 0.16, H - 0.006, 0], [0, H - 0.012, 0], [half - 0.16, H - 0.006, 0], [half - 0.05, H + 0.012, 0], [half, H + 0.05, 0]], rrectProfile(0.04, 0.046, 0.012, 3), { scale: (t) => { const e = Math.abs(t - 0.5) * 2; return [1 - 0.15 * e, 1 + 0.15 * sm(0.85, 1, e)]; }, step: 0.025 }), w, null, { wear: 0.35 });
  // 中牌子 middle panel (frame with three lattice openings)
  const mpY = 1.32, mpH = 0.22, mpW = 2 * px - ps;
  const S = P.sub(M(0, mpY, 0));
  frameXY(S, w, mpW, mpH, 0.028, 0.03);
  for (let k = 0; k < 3; k++) {
    const cx = -mpW / 2 + 0.028 + (k + 0.5) * (mpW - 0.056) / 3;
    if (k > 0) S.add(rboxMM(cx - (mpW - 0.056) / 6 - 0.01, -mpH / 2 + 0.028, -0.01, cx - (mpW - 0.056) / 6 + 0.01, mpH / 2 - 0.028, 0.01, { r: 0.002, grain: 'y' }), w);
    const T = S.sub(M(cx, 0, 0));
    wanLattice(T, w, (mpW - 0.056) / 3 - 0.02, mpH - 0.056, 0.022, 0.0065, 0.014);
  }
  // lower stretchers + shoe rack panel
  for (const y of [0.32, 0.46]) P.add(rbox(2 * px - ps, 0.03, 0.032, { r: 0.006, grain: 'x' }), w, M(0, y, 0));
  for (let k = 1; k < 6; k++) { const x = -px + (2 * px * k) / 6; P.add(rboxMM(x - 0.008, 0.335, -0.01, x + 0.008, 0.445, 0.01, { r: 0.002, grain: 'y' }), w); }
  P.add(rbox(2 * px - ps, 0.028, 0.03, { r: 0.006, grain: 'x' }), w, M(0, H - 0.17, 0));
  return { w: Wd, d: base, h: H + 0.05, railY: H - 0.012, px };
}

// ----------------------------------------------------------------------------- 坐墩 (drum stool, 5 开光)
export function drumStool(P, W, o = {}) {
  const w = o.mat || W.jumu; const H = o.H ?? 0.47, R = o.R ?? 0.185, Rt = o.Rt ?? 0.145;
  // seat: thick disc with rounded edge
  P.add(lathe([[0, H], [Rt - 0.01, H], [Rt, H - 0.008], [Rt + 0.004, H - 0.024], [Rt - 0.004, H - 0.04], [0, H - 0.04]], 32, { uvMode: 'planar' }), w);
  // top & bottom drum rings with 鼓钉 studs
  const ring = (y, rr) => P.add(new THREE.TorusGeometry(rr, 0.018, 8, 40).rotateX(Math.PI / 2), w, M(0, y, 0));
  ring(H - 0.055, Rt + 0.012); ring(0.06, Rt + 0.008);
  P.add(lathe([[0, 0.0], [Rt + 0.02, 0.0], [Rt + 0.026, 0.02], [Rt + 0.02, 0.045], [0, 0.045]], 32, { uvMode: 'planar' }), w);
  for (const [y, rr] of [[H - 0.055, Rt + 0.03], [0.06, Rt + 0.026]]) {
    for (let k = 0; k < 28; k++) { const a = k / 28 * Math.PI * 2; P.add(new THREE.SphereGeometry(0.0045, 6, 4), W.brass, M(Math.cos(a) * rr, y, Math.sin(a) * rr), { noCast: true }); }
  }
  // five bowed legs (the wood left between the 开光 openings)
  for (let k = 0; k < 5; k++) {
    const a = k / 5 * Math.PI * 2 + 0.3;
    const pt = (y, r) => [Math.cos(a) * r, y, Math.sin(a) * r];
    P.add(sweep([pt(0.07, Rt + 0.01), pt(0.16, R - 0.005), pt(H * 0.5, R + 0.004), pt(H - 0.16, R - 0.01), pt(H - 0.07, Rt + 0.012)], rrectProfile(0.026, 0.05, 0.01, 2), { up: [-Math.sin(a), 0, Math.cos(a)], step: 0.03 }), w);
  }
  if (o.cushion) {
    // r3: a sat-on cushion: crowned rim bulging just past the seat edge, the middle pressed down off-centre, a corded
    // piping round the edge, and a slightly uneven, creased top
    const cg = lathe([[Rt - 0.01, H], [Rt + 0.002, H + 0.004], [Rt + 0.008, H + 0.014], [Rt + 0.004, H + 0.026], [Rt - 0.012, H + 0.034], [Rt * 0.7, H + 0.03], [Rt * 0.35, H + 0.023], [0, H + 0.022]], 40, { uvMode: 'planar' });   // bottom -> top (outward faces)
    { const p = cg.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), y = p.getY(i); const a = Math.atan2(z, x), rr = Math.hypot(x, z);
      const dent = 0.006 * Math.exp(-((x - 0.03) ** 2 + (z + 0.02) ** 2) / 0.006); const crease = 0.0015 * Math.sin(a * 7 + rr * 40) * (rr / Rt);
      p.setY(i, y - (y > H + 0.015 ? dent - crease : 0)); } cg.computeVertexNormals(); }
    P.add(cg, o.cushion);
    P.add(new THREE.TorusGeometry(Rt + 0.006, 0.0032, 6, 64).rotateX(Math.PI / 2), W.cord, M(0, H + 0.02, 0), { noCast: true });
  }
  return { w: R * 2, d: R * 2, h: H };
}

// ----------------------------------------------------------------------------- 面盆架 (tall, six legs)
export function washStand(P, W, o = {}) {
  const w = o.mat || W.hhl; const Rr = 0.22, H1 = 0.68, H2 = o.H ?? 1.72;
  const legs = [];
  for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; legs.push([Math.cos(a) * Rr, Math.sin(a) * Rr, a]); }
  // the two rear legs (most -z) continue up as the towel-rack posts
  const rear = legs.map((l, i) => [l[1], i]).sort((a, b) => a[0] - b[0]).slice(0, 2).map((x) => x[1]);
  legs.forEach(([x, z, a], i) => {
    const tall = rear.includes(i);
    const hh = tall ? H2 - 0.04 : H1 + 0.04;
    P.add(rbox(0.032, hh, 0.032, { r: 0.007, grain: 'y', uo: i }), w, M(x, hh / 2, z, 0, -a, 0));
    if (!tall) P.add(lathe([[0.0001, 0], [0.015, 0], [0.017, 0.006], [0.012, 0.016], [0.006, 0.026], [0.0001, 0.03]], 10), w, M(x, hh, z)); // 净瓶头 finial
  });
  // hexagon stretchers at two levels
  for (const y of [0.16, H1 - 0.06]) {
    for (let k = 0; k < 6; k++) {
      const [x0, z0] = legs[k], [x1, z1] = legs[(k + 1) % 6];
      const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz);
      P.add(rbox(L, 0.02, 0.014, { r: 0.004, grain: 'x' }), w, M((x0 + x1) / 2, y + (k % 2) * 0.022, (z0 + z1) / 2, 0, -Math.atan2(dz, dx), 0));
    }
  }
  // tall back: crest rail with upturned ends + 中牌子
  const [i0, i1] = rear; const xa = legs[i0][0], xb = legs[i1][0], zz = (legs[i0][1] + legs[i1][1]) / 2;
  const xl = Math.min(xa, xb), xr = Math.max(xa, xb);
  P.add(sweep([[xl - 0.13, H2 + 0.04, zz], [xl - 0.08, H2 + 0.004, zz], [xl, H2 - 0.01, zz], [(xl + xr) / 2, H2 - 0.016, zz], [xr, H2 - 0.01, zz], [xr + 0.08, H2 + 0.004, zz], [xr + 0.13, H2 + 0.04, zz]], rrectProfile(0.034, 0.04, 0.01, 3), { step: 0.025 }), w);
  const S = P.sub(M((xl + xr) / 2, H2 - 0.3, zz));
  frameXY(S, w, xr - xl - 0.032, 0.26, 0.024, 0.024);
  S.add(rboxMM(-(xr - xl) / 2 + 0.04, -0.105, -0.006, (xr - xl) / 2 - 0.04, 0.105, 0.006, { r: 0.001, grain: 'y' }), w); // 绦环板 panel
  P.add(rbox(xr - xl - 0.032, 0.026, 0.026, { r: 0.006, grain: 'x' }), w, M((xl + xr) / 2, H2 - 0.5, zz));
  return { w: 0.56, d: 0.5, h: H2, basinY: H1 + 0.03, rackX: [xl - 0.13, xr + 0.13], rackZ: zz, rackY: H2 - 0.01 };
}

// ----------------------------------------------------------------------------- 顶箱柜
export function wardrobe(P, W, o = {}) {
  const w = o.mat || W.jumu; const Wd = o.W ?? 0.86, D = o.D ?? 0.50, H1 = o.H1 ?? 1.72, H2 = o.H2 ?? 0.56;
  const legH = 0.07;
  const box = (y0, h) => {
    // carcass
    P.add(rboxMM(-Wd / 2, y0, -D / 2, Wd / 2, y0 + h, D / 2 - 0.02, { r: 0.006, grain: 'y' }), w);
    // front frame (边抹) + two doors with recessed panels + 闩杆
    const fy = y0 + h / 2, fz = D / 2 - 0.02;
    const F = P.sub(M(0, fy, fz));
    frameXY(F, w, Wd, h, 0.04, 0.03, 0.012);
    const dw = (Wd - 0.08) / 2 - 0.012, dh = h - 0.09;
    for (const s of [-1, 1]) {
      const cx = s * (dw / 2 + 0.012);
      const Dd = F.sub(M(cx, 0, 0.012));
      frameXY(Dd, w, dw, dh, 0.042, 0.024, 0.004);
      // r5 (audit detail#18): the two door panels are book-matched (consecutive leaves of one board, mirrored about
      // the centre seam) and the figure is set at a smaller scale (x1.4), not one giant printed cathedral per door
      { const pg = rboxMM(-dw / 2 + 0.04, -dh / 2 + 0.04, -0.008, dw / 2 - 0.04, dh / 2 - 0.04, 0.004, { r: 0.002, grain: 'y', uo: 0.37 + y0 * 0.6 }); scaleUV(pg, 1.4, s < 0 ? -1.4 : 1.4, 0, 0.21); Dd.add(pg, w); }
      // hinges (合页) at outer edge
      for (const hy of [dh / 2 - 0.09, -dh / 2 + 0.09]) Dd.add(rboxMM(s * (dw / 2 - 0.004) - 0.03, hy - 0.045, 0.016, s * (dw / 2 - 0.004) + 0.03, hy + 0.045, 0.019, { r: 0.002 }), W.brass, null, { noCast: true });
    }
    // central 面叶 plate with lock + pulls
    F.add(rboxMM(-0.05, -0.11, 0.028, 0.05, 0.11, 0.031, { r: 0.004 }), W.brass, null, { noCast: true });
    F.add(rboxMM(-0.012, -0.03, 0.031, 0.012, 0.03, 0.04, { r: 0.003 }), W.brass, null, { noCast: true });
    for (const s of [-1, 1]) brassPull(F, W, s * 0.03, -0.065, 0.031, 0.8, { plate: false });
  };
  box(legH, H1); box(legH + H1 + 0.004, H2);
  // 柜膛 legs & 牙条
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.add(rbox(0.05, legH + 0.01, 0.05, { r: 0.006 }), w, M(sx * (Wd / 2 - 0.025), legH / 2, sz * (D / 2 - 0.045)));
  P.add(extrude(kunmenShape(Wd / 2 - 0.05, 0.02, 0.05, 0.008), 0.016, { grain: 'x' }), w, M(0, legH, D / 2 - 0.03));
  return { w: Wd, d: D, h: legH + H1 + H2 };
}

// ----------------------------------------------------------------------------- 衣箱 (chest) on a stand
export function chest(P, W, o = {}) {
  const w = o.mat || W.zitan; const L = o.L ?? 0.70, D = o.D ?? 0.40, H = o.H ?? 0.30;
  P.add(rboxMM(-L / 2, 0, -D / 2, L / 2, H * 0.78, D / 2, { r: 0.006, grain: 'x', uo: o.uo ?? 0 }), w);
  P.add(rboxMM(-L / 2 - 0.002, H * 0.78 + 0.003, -D / 2 - 0.002, L / 2 + 0.002, H, D / 2 + 0.002, { r: 0.008, grain: 'x', uo: (o.uo ?? 0) + 1 }), w);
  const fl = { noCast: true };
  // brass corner wraps (包角) & front 拍子 lock plate
  // L-shaped corner wraps: one plate on the front/back face and one on the end, at the foot and at the lid
  const cw = 0.036, ct = 0.0022;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) for (const [y0, y1] of [[0.0, 0.05], [H * 0.78 - 0.035, H * 0.78], [H - 0.045, H + 0.001]]) {
    const ox = y0 > H * 0.7 ? 0.002 : 0, X = sx * (L / 2 + ox), Z = sz * (D / 2 + ox);
    P.add(rboxMM(Math.min(X, X - sx * cw), y0, Z, Math.max(X, X - sx * cw), y1, Z + sz * ct, { r: 0.001 }), W.brass, null, fl);
    P.add(rboxMM(X, y0, Math.min(Z, Z - sz * cw), X + sx * ct, y1, Math.max(Z, Z - sz * cw), { r: 0.001 }), W.brass, null, fl);
  }
  P.add(rboxMM(-0.06, H * 0.56, D / 2, 0.06, H * 0.78 - 0.004, D / 2 + 0.003, { r: 0.003 }), W.brass, null, fl);
  P.add(rboxMM(-0.022, H * 0.62, D / 2 + 0.002, 0.022, H * 0.95, D / 2 + 0.005, { r: 0.003 }), W.brass, null, fl);
  for (const sx of [-1, 1]) P.add(new THREE.TorusGeometry(0.03, 0.004, 6, 16, Math.PI), W.brass, M(sx * (L / 2 + 0.006), H * 0.55, 0, 0, Math.PI / 2, Math.PI), fl);
  return { w: L, d: D, h: H };
}
export function chestStand(P, W, o = {}) {
  const w = o.mat || W.jumu; const L = o.L ?? 0.78, D = o.D ?? 0.46, H = o.H ?? 0.14;
  P.add(rboxMM(-L / 2, H - 0.03, -D / 2, L / 2, H, D / 2, { r: 0.006, grain: 'x' }), w);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) hoofLeg(P, w, sx * (L / 2 - 0.025), sz * (D / 2 - 0.025), H - 0.03, 0.04, -sx, -sz, { hoof: 0.008 });
  for (const sz of [-1, 1]) P.add(extrude(kunmenShape(L / 2 - 0.045, 0.012, 0.035, 0.006), 0.014, { grain: 'x' }), w, M(0, H - 0.03, sz * (D / 2 - 0.012)));
  return { w: L, d: D, h: H };
}

// ----------------------------------------------------------------------------- 屏风 (3-fold)
/** 紫檀 three-leaf 围屏. Panels zig-zag along +X starting at origin. Each leaf: a 36 mm frame on a 墩子 foot block with
 *  站牙 on both faces; from the bottom, a carved 裙板 (raised 壸门 bead and a ruyi-cloud boss), a pierced 绦环板 (cusped
 *  开光 cut right through), then the painted silk (uv 0..1 across all leaves). */
export function foldingScreen(P, W, o = {}) {
  const w = o.mat || W.zitan; const pw = o.pw ?? 0.46, H = o.H ?? 1.32, n = o.n ?? 3;
  const angs = o.angles ?? [0.45, -0.4, 0.45];
  const m = 0.036, t = 0.03, footH = 0.05;
  const iw = pw - 2 * m;                                   // inner width between stiles
  // 绦环板 with a cusped oval 开光 pierced through
  const band = (h) => {
    const sh = new THREE.Shape(); sh.moveTo(-iw / 2, -h / 2); sh.lineTo(iw / 2, -h / 2); sh.lineTo(iw / 2, h / 2); sh.lineTo(-iw / 2, h / 2); sh.closePath();
    const hole = new THREE.Path(); const a = iw * 0.36, b = h * 0.3, N = 40;
    for (let i = 0; i <= N; i++) { const th = i / N * Math.PI * 2; const cusp = 1 - 0.1 * Math.pow(Math.abs(Math.cos(th * 2)), 6); const x = Math.cos(th) * a * cusp, y = Math.sin(th) * b * (0.92 + 0.08 * Math.abs(Math.cos(th))); if (i === 0) hole.moveTo(x, y); else hole.lineTo(x, y); }
    sh.holes.push(hole);
    return extrude(sh, 0.012, { bevel: 0.0012, grain: 'x' });
  };
  // 壸门 bead outline (raised ring) for the 裙板
  const kunmen = (wd, ht, inset) => {
    const outline = (k) => { const pts = []; const hw = wd / 2 - k, hh = ht / 2 - k;
      pts.push([-hw, -hh], [hw, -hh], [hw, hh * 0.45]);
      for (let i = 0; i <= 16; i++) { const u = i / 16; const x = hw - 2 * hw * u; const y = hh * 0.45 + (hh * 0.55) * Math.sin(u * Math.PI) * (1 - 0.35 * Math.pow(Math.sin(u * Math.PI * 3), 2)); pts.push([x, y]); }
      pts.push([-hw, hh * 0.45]); return pts; };
    const sh = new THREE.Shape(outline(inset).map(([x, y]) => new THREE.Vector2(x, y)));
    sh.holes.push(new THREE.Path(outline(inset + 0.006).reverse().map(([x, y]) => new THREE.Vector2(x, y))));
    return sh;
  };
  let x = 0, z = 0; const ends = [[0, 0]];
  for (let i = 0; i < n; i++) {
    const a = angs[i % angs.length];
    const cx = x + Math.cos(a) * pw / 2, cz = z - Math.sin(a) * pw / 2;
    const S = P.sub(M(cx, 0, cz, 0, a, 0));
    const F = S.sub(M(0, footH + H / 2, 0));
    frameXY(F, w, pw, H, m, t, 0, { r: 0.005 });
    const yb = -H / 2;
    const rail = (y0, y1) => F.add(rboxMM(-iw / 2, yb + y0, -t / 2 + 0.002, iw / 2, yb + y1, t / 2 - 0.002, { r: 0.004, grain: 'x' }), w);
    rail(0.2, 0.225); rail(0.31, 0.335);
    // 裙板: board + raised 壸门 bead + ruyi-cloud boss, both faces
    const qh = 0.2 - m, qy = yb + m + qh / 2;
    F.add(rboxMM(-iw / 2, yb + m, -0.005, iw / 2, yb + 0.2, 0.005, { r: 0.001, grain: 'x' }), w, null, { noCast: true });
    for (const side of [-1, 1]) {
      F.add(extrude(kunmen(iw, qh, 0.014), 0.004, { bevel: 0.0012, grain: 'x' }), w, M(0, qy, side * 0.006), { noCast: true });
      const boss = new THREE.Shape(); const N = 48, ra = Math.min(iw, qh) * 0.26;
      for (let k = 0; k <= N; k++) { const th = k / N * Math.PI * 2; const r = ra * (0.72 + 0.28 * Math.pow(Math.abs(Math.cos(th * 2)), 0.6)) * (1 + 0.06 * Math.cos(th * 8)); const px = Math.cos(th) * r * 1.35, py = Math.sin(th) * r; if (k === 0) boss.moveTo(px, py); else boss.lineTo(px, py); }
      F.add(extrude(boss, 0.005, { bevel: 0.0018, bevelSegments: 2, grain: 'x' }), w, M(0, qy - qh * 0.06, side * 0.006), { noCast: true });
    }
    // 绦环板, pierced
    F.add(band(0.31 - 0.225), w, M(0, yb + 0.2675, 0));
    // painted silk
    const sh = H - m - 0.335, sw = iw;
    const pg = new THREE.PlaneGeometry(sw, sh);
    const uv = pg.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / n);
    F.add(pg, o.silk || W.paper, M(0, yb + 0.335 + sh / 2, 0));
    // 墩子 foot block under each stile (cut-away arch underneath) + 站牙 on both faces of the stile
    const dz = 0.2, dun = [[-dz / 2, 0], [-dz / 2 + 0.03, 0], [-dz / 2 + 0.045, 0.012], [dz / 2 - 0.045, 0.012], [dz / 2 - 0.03, 0], [dz / 2, 0], [dz / 2 - 0.008, footH * 0.7], [dz / 2 - 0.03, footH], [-dz / 2 + 0.03, footH], [-dz / 2 + 0.008, footH * 0.7]];
    const spand = [[0, 0], [0.055, 0], [0.046, 0.008], [0.03, 0.016], [0.024, 0.034], [0.012, 0.05], [0.006, 0.07], [0, 0.09]];
    for (const f of [-1, 1]) {
      const fx = f * (pw / 2 - m / 2);
      S.add(extrude(dun, 0.046, { bevel: 0.003, grain: 'x' }), w, M(fx, 0, 0, 0, Math.PI / 2, 0), { wear: 0 });
      for (const sd of [-1, 1]) S.add(extrude(spand, 0.012, { bevel: 0.0015, grain: 'y' }), w, M(fx, footH, sd * t / 2, 0, sd > 0 ? -Math.PI / 2 : Math.PI / 2, 0), { noCast: true });
    }
    x += Math.cos(a) * pw; z -= Math.sin(a) * pw; ends.push([x, z]);
  }
  return { ends, h: H + footH };
}

// ----------------------------------------------------------------------------- lamp stands
/** Floor stand with cross base (十字座 + 站牙) and a post; returns top height. */
export function crossStand(P, W, o = {}) {
  const w = o.mat || W.jumu; const H = o.H ?? 1.2, B = o.B ?? 0.42;
  for (const ry of [0, Math.PI / 2]) {
    const foot = [[-B / 2, 0], [B / 2, 0], [B / 2, 0.03], [B / 2 - 0.05, 0.045], [0.05, 0.06], [-0.05, 0.06], [-B / 2 + 0.05, 0.045], [-B / 2, 0.03]];
    P.add(extrude(foot, 0.05, { grain: 'x', bevel: 0.005 }), w, M(0, ry ? 0.0 : 0.0, 0, 0, ry, 0));
  }
  const zhan = [[0, 0], [0.085, 0], [0.065, 0.025], [0.035, 0.05], [0.015, 0.1], [0, 0.13]];
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2; P.add(extrude(zhan, 0.012, { grain: 'y' }), w, M(Math.cos(a) * 0.016, 0.06, -Math.sin(a) * 0.016, 0, a, 0)); }
  P.add(rbox(0.034, H - 0.06, 0.034, { r: 0.008, grain: 'y' }), w, M(0, 0.06 + (H - 0.06) / 2, 0));
  // top tray (灯盘): square with a rim, or a round dished one. It never casts into the lamp's own shadow (it sits
  // a hand's breadth under the flame and would throw a metre-wide hard shadow on the floor).
  const tf = o.trayCast ? undefined : { noCast: true };
  if (o.round) P.add(lathe([[0.0001, H], [0.088, H], [0.095, H + 0.008], [0.094, H + 0.024], [0.088, H + 0.026], [0.084, H + 0.012], [0.0001, H + 0.01]], 36, { uvMode: 'planar' }), w, null, tf);
  else {
    P.add(rboxMM(-0.09, H, -0.09, 0.09, H + 0.022, 0.09, { r: 0.005, grain: 'x' }), w, null, tf);
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2; P.add(rbox(0.18, 0.012, 0.01, { r: 0.002, grain: 'x' }), w, M(Math.sin(a) * 0.085, H + 0.028, Math.cos(a) * 0.085, 0, a, 0), tf); }  // rim
  }
  if (o.round) {   // turned collar and small cloud brackets under a round dish
    P.add(lathe([[0.0001, H - 0.06], [0.021, H - 0.06], [0.026, H - 0.05], [0.022, H - 0.035], [0.03, H - 0.012], [0.045, H - 0.002], [0.0001, H]], 20), w);
    const br = [[0, 0], [0.05, 0], [0.042, -0.008], [0.03, -0.01], [0.02, -0.022], [0.012, -0.04], [0, -0.05]];
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4; P.add(extrude(br, 0.008, { grain: 'x' }), w, M(Math.cos(a) * 0.017, H - 0.002, -Math.sin(a) * 0.017, 0, a, 0), tf); }
  } else {
    const br = [[0, 0], [0.07, 0], [0.05, -0.02], [0.02, -0.05], [0, -0.07]];
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2; P.add(extrude(br, 0.01, { grain: 'x' }), w, M(Math.cos(a) * 0.017, H, -Math.sin(a) * 0.017, 0, a, 0)); }
  }
  return o.round ? H + 0.011 : H + 0.022;
}

// ----------------------------------------------------------------------------- round 香几 (three legs on a ring 托泥)
export function roundStand(P, W, o = {}) {
  const w = o.mat || W.zitan; const H = o.H ?? 0.86, R = o.R ?? 0.17;
  P.add(lathe([[0.0001, H], [R, H], [R + 0.005, H - 0.01], [R, H - 0.025], [R - 0.015, H - 0.032], [0.0001, H - 0.032]], 36, { uvMode: 'planar' }), w);
  P.add(lathe([[R - 0.02, H - 0.032], [R - 0.02, H - 0.055], [0.0001, H - 0.055]], 32), w);
  P.add(lathe([[0.0001, H - 0.055], [R - 0.005, H - 0.055], [R - 0.002, H - 0.07], [R - 0.01, H - 0.085], [0.0001, H - 0.085]], 32, { uvMode: 'planar' }), w);
  for (let k = 0; k < (o.legs ?? 3); k++) {
    const a = k * Math.PI * 2 / (o.legs ?? 3);
    const ca = Math.cos(a), sa = Math.sin(a);
    const pts = [[R - 0.025, H - 0.08], [R - 0.005, H * 0.72], [R - 0.04, H * 0.44], [R - 0.055, H * 0.14], [R - 0.03, 0.04]].map(([rr, y]) => [ca * rr, y, sa * rr]);
    P.add(sweep(pts, rrectProfile(0.026, 0.03, 0.009, 2), { up: [-sa, 0, ca], step: 0.03 }), w);
  }
  P.add(new THREE.TorusGeometry(R - 0.03, 0.014, 6, 40).rotateX(Math.PI / 2), w, M(0, 0.03, 0));
  for (let k = 0; k < (o.legs ?? 3); k++) { const a = k * Math.PI * 2 / (o.legs ?? 3) + Math.PI / 3; P.add(rbox(0.03, 0.02, 0.03, { r: 0.006 }), w, M(Math.cos(a) * (R - 0.03), 0.01, Math.sin(a) * (R - 0.03))); }
  return { h: H, w: 2 * R };
}
