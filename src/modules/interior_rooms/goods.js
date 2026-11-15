// Small objects: 文房四宝, ceramics, bronze, books, guqin, lamps, flowers, toiletries.
// Convention: origin on the supporting surface, +Y up. Batch view P, materials bag W.
import * as THREE from 'three';
import { M, rbox, rboxMM, cyl, tube, sweep, lathe, extrude, rrectProfile, atlasUV } from './kit.js';
import { rng } from '../../core/util.js';
import { genTaihu } from '../rockery/shapes.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const NC = { noCast: true };
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const TAU = Math.PI * 2;

// ----------------------------------------------------------------------------- brushes
/** Writing brush lying along +X from origin (butt end at 0). tuft: 'ink'|'white'. */
export function brushGeo(P, W, len = 0.2, o = {}) {
  const r = o.r ?? 0.0045, tl = o.tuft ?? 0.03;
  P.add(cyl(r * 0.9, r, 0, len, 10).rotateZ(-Math.PI / 2), W.bambooFine, null, NC);
  // ferrule end & butt cap
  P.add(cyl(r * 1.15, r * 1.05, 0, 0.012, 10).rotateZ(-Math.PI / 2), W.hornDark, M(len - 0.004, 0, 0), NC);
  P.add(cyl(r * 0.85, r * 0.95, 0, 0.008, 10).rotateZ(-Math.PI / 2), W.hornDark, M(-0.006, 0, 0), NC);
  const prof = [[r * 1.0, 0], [r * 1.15, tl * 0.25], [r * 0.95, tl * 0.6], [r * 0.4, tl * 0.88], [0.0004, tl]];
  P.add(lathe(prof, 10).rotateZ(-Math.PI / 2), o.tuftMat || (o.white ? W.hairWhite : W.hairInk), M(len + 0.006, 0, 0), NC);
  if (o.loop) P.add(new THREE.TorusGeometry(0.006, 0.0008, 4, 10), W.cord, M(-0.012, 0, 0, 0, 0, Math.PI / 2), NC);
}
/** Brush standing/leaning in a pot: tip up (inverted) or tip down; returns nothing. */
function brushAt(P, W, x, y, z, rx, rz, len, o = {}) {
  const S = P.sub(M(x, y, z, 0, o.ry || 0, 0).multiply(M(0, 0, 0, rx, 0, rz)).multiply(M(0, 0, 0, 0, 0, Math.PI / 2)));
  brushGeo(S, W, len, o);
}

// ----------------------------------------------------------------------------- desk set
export function brushPot(P, W, o = {}) {
  const R = o.R ?? 0.062, H = o.H ?? 0.15; const r = rng(o.seed ?? 4);
  if (o.mat || !W.bambooCarve) P.add(lathe([[0.0001, 0], [R - 0.004, 0], [R, 0.004], [R + 0.002, H * 0.5], [R + 0.003, H - 0.004], [R - 0.001, H], [R - 0.008, H], [R - 0.009, H - 0.01], [R - 0.008, 0.015], [0.0001, 0.015]], 36), o.mat || W.zitan);
  else {
    // 竹刻笔筒: one bamboo section, slightly out of round, carved skin all round; cut ends show the pale flesh, a
    // turned 紫檀 base plug
    const wall = new THREE.CylinderGeometry(R * 1.004, R, H - 0.006, 56, 6, true);
    { const p = wall.attributes.position; for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getZ(i), p.getX(i)); const k = 1 + 0.018 * Math.sin(a * 2 + 0.7) + 0.006 * Math.sin(a * 5) + 0.012 * Math.exp(-((p.getY(i) + H * 0.38) ** 2) / 0.0002); p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); } wall.computeVertexNormals(); }
    P.add(wall, W.bambooCarve, M(0, 0.003 + (H - 0.006) / 2, 0));
    P.add(lathe([[R * 1.0, H - 0.003], [R * 1.0, H], [R - 0.007, H], [R - 0.008, H - 0.004], [R - 0.008, 0.02], [0.0001, 0.02]], 48), W.bambooFine);
    P.add(lathe([[0.0001, 0], [R * 0.985, 0], [R * 1.0, 0.003], [R * 0.99, 0.006], [0.0001, 0.006]], 48), W.zitan, null, NC);
  }
  for (let i = 0; i < (o.n ?? 7); i++) {
    const a = r() * TAU, d = r() * (R - 0.018); const tilt = 0.06 + r() * 0.16;
    brushAt(P, W, Math.cos(a) * d, 0.016, Math.sin(a) * d, Math.sin(a) * tilt, -Math.cos(a) * tilt, 0.18 + r() * 0.08, { white: r() < 0.3, ry: 0 });
  }
}
/** 笔挂 hanging brush rack (黄花梨): moulded base, two posts held by 站牙 front and back, a straight 搭脑 crossbar
 *  whose ends run out past the posts and turn down into small 回纹 hooks (no lacquer, no flared beam ends). */
export function brushRack(P, W, o = {}) {
  const w = o.mat || W.hhl; const Wd = o.W ?? 0.34, H = o.H ?? 0.36; const r = rng(7);
  const bh = 0.024, px = Wd / 2 - 0.03;
  P.add(rboxMM(-Wd / 2, 0, -0.06, Wd / 2, bh - 0.006, 0.06, { r: 0.004, grain: 'x' }), w);                 // base board
  P.add(rboxMM(-Wd / 2 + 0.008, bh - 0.007, -0.052, Wd / 2 - 0.008, bh, 0.052, { r: 0.003, grain: 'x' }), w); // stepped moulding
  for (const s of [-1, 1]) {
    P.add(rbox(0.017, H - bh, 0.017, { r: 0.0035, grain: 'y' }), w, M(s * px, bh + (H - bh) / 2, 0));
    // 站牙: cloud-cut spandrels on both faces of the post, and a smaller pair along the bar
    const sp = [[0, 0], [0.042, 0], [0.036, 0.006], [0.022, 0.012], [0.016, 0.024], [0.008, 0.032], [0.0, 0.05]];
    for (const ang of [Math.PI / 2, -Math.PI / 2]) P.add(extrude(sp, 0.007, { grain: 'y' }), w, M(s * px, bh, 0, 0, ang, 0).multiply(M(0.0085, 0, 0)));
    P.add(extrude(sp.map(([a, b]) => [a * 0.75, b * 0.75]), 0.007, { grain: 'y' }), w, M(s * px - s * 0.0085, bh, 0, 0, s > 0 ? Math.PI : 0, 0), NC);
  }
  // straight 搭脑 over the posts, running out 2.4 cm each side and ending in a down-turned 回纹 hook
  const bt = 0.016, bw = 0.019, ext = 0.024;
  P.add(rboxMM(-px - ext, H, -bt / 2, px + ext, H + bw, bt / 2, { r: 0.004, grain: 'x' }), w, null, { wear: 0.3 });
  for (const s of [-1, 1]) {
    const x0 = s * (px + ext);
    P.add(rboxMM(Math.min(x0, x0 + s * 0.008), H - 0.016, -bt / 2 + 0.001, Math.max(x0, x0 + s * 0.008), H + bw, bt / 2 - 0.001, { r: 0.0025, grain: 'y' }), w, null, NC);
    P.add(rboxMM(Math.min(x0 - s * 0.012, x0 + s * 0.008), H - 0.022, -bt / 2 + 0.001, Math.max(x0 - s * 0.012, x0 + s * 0.008), H - 0.015, bt / 2 - 0.001, { r: 0.0022, grain: 'x' }), w, null, NC);
    P.add(rboxMM(Math.min(x0 - s * 0.012, x0 - s * 0.006), H - 0.022, -bt / 2 + 0.001, Math.max(x0 - s * 0.012, x0 - s * 0.006), H - 0.008, bt / 2 - 0.001, { r: 0.002, grain: 'y' }), w, null, NC);
  }
  const n = o.n ?? 5;
  for (let i = 0; i < n; i++) {
    const x = -Wd / 2 + 0.065 + i * (Wd - 0.13) / (n - 1) + (r() - 0.5) * 0.008;   // r3b: hand-set hooks, not a ruler
    P.add(new THREE.TorusGeometry(0.004, 0.001, 4, 8, Math.PI * 1.4), W.brass, M(x, H - 0.004, 0, 0, Math.PI / 2, Math.PI * 0.8), NC);
    const len = 0.17 + r() * 0.05;
    if (i === (o.empty ?? 3)) continue;   // r3b: its brush is in use (lying on the 笔山)
    const S = P.sub(M(x, H - 0.018, 0, (r() - 0.5) * 0.05, 0, -Math.PI / 2 + (r() - 0.5) * 0.035));
    brushGeo(S, W, len, { white: i === 2, loop: true });
  }
}
/** Irregular flat ink blot (dry or wet) lying on a surface at y. */
export function inkBlot(P, W, x, z, rad, seed, mat, y = 0.0004) {
  const r = rng(seed); const sh = new THREE.Shape(); const n = 22;
  const lobes = [r() * 0.5, r() * 0.35, r() * 0.25], ph = [r() * 6, r() * 6, r() * 6];
  for (let i = 0; i <= n; i++) {
    const a = i / n * TAU;
    const rr = rad * (1 + 0.22 * Math.sin(a * 2 + ph[0]) * lobes[0] * 2 + 0.15 * Math.sin(a * 3 + ph[1]) * lobes[1] * 2 + 0.1 * Math.sin(a * 5 + ph[2]) * lobes[2] * 2);
    if (i === 0) sh.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); else sh.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  const g = new THREE.ShapeGeometry(sh, 1); g.rotateX(-Math.PI / 2);
  P.add(g, mat || W.inkDry, M(x, y, z, 0, r() * TAU, 0), NC);
  if (r() < 0.7) { const g2 = new THREE.CircleGeometry(rad * (0.18 + r() * 0.2), 10); g2.rotateX(-Math.PI / 2); const a = r() * TAU, d = rad * (1.4 + r()); P.add(g2, mat || W.inkDry, M(x + Math.cos(a) * d, y, z + Math.sin(a) * d), NC); }
}
/** 笔山 mountain-shaped brush rest (bronze). Brush may rest across peaks. */
export function brushRest(P, W, o = {}) {
  // five-peak 笔山 silhouette drawn with curves, thick rounded bevel (cast bronze, worn)
  const sh = new THREE.Shape();
  sh.moveTo(-0.066, 0); sh.lineTo(0.066, 0); sh.lineTo(0.066, 0.008);
  sh.quadraticCurveTo(0.062, 0.022, 0.052, 0.027); sh.quadraticCurveTo(0.044, 0.02, 0.038, 0.016);
  sh.quadraticCurveTo(0.033, 0.036, 0.024, 0.038); sh.quadraticCurveTo(0.017, 0.026, 0.012, 0.022);
  sh.quadraticCurveTo(0.006, 0.05, 0.0, 0.052); sh.quadraticCurveTo(-0.007, 0.05, -0.012, 0.024);
  sh.quadraticCurveTo(-0.018, 0.03, -0.026, 0.035); sh.quadraticCurveTo(-0.034, 0.03, -0.039, 0.017);
  sh.quadraticCurveTo(-0.046, 0.022, -0.054, 0.024); sh.quadraticCurveTo(-0.063, 0.02, -0.066, 0.008);
  sh.lineTo(-0.066, 0);
  P.add(extrude(sh, 0.022, { bevel: 0.005, bevelSegments: 3, curveSegments: 8, grain: 'x' }), o.mat || W.bronze);
  return { y: 0.022 };
}
/** 端砚 inkstone in a zitan box: ink well at the far (-z) end, wet ink pool, ink stick. */
export function inkstone(P, W, o = {}) {
  // 端砚 in a 紫檀 box: flat grinding field (砚堂) and a deep crescent well (砚池) at the far (-z) end
  const L = 0.19, Wd = 0.125;
  P.add(rboxMM(-Wd / 2 - 0.007, 0, -L / 2 - 0.007, Wd / 2 + 0.007, 0.016, L / 2 + 0.007, { r: 0.005, grain: 'z' }), W.zitan);
  const s = W.inkstone, y0 = 0.014, top = y0 + 0.026, rim = 0.011;
  P.add(rboxMM(-Wd / 2, y0, -L / 2, Wd / 2, top - 0.009, L / 2, { r: 0.006, grain: 'z' }), s);     // body
  // raised rim with eased edges
  const R4 = [[-Wd / 2, -L / 2, -Wd / 2 + rim, L / 2], [Wd / 2 - rim, -L / 2, Wd / 2, L / 2], [-Wd / 2 + rim, L / 2 - rim, Wd / 2 - rim, L / 2], [-Wd / 2 + rim, -L / 2, Wd / 2 - rim, -L / 2 + rim]];
  for (const [x0, z0, x1, z1] of R4) P.add(rboxMM(x0, top - 0.011, z0, x1, top, z1, { r: 0.004 }), s);
  // grinding field: slightly domed, dipping toward the well
  const fw = Wd - 2 * rim, fl = L - 2 * rim - 0.05;
  const f = new THREE.PlaneGeometry(fw, fl, 6, 8); f.rotateX(-Math.PI / 2);
  { const p = f.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i) / (fw / 2), z = p.getZ(i) / (fl / 2); p.setY(i, 0.0018 * (1 - x * x) * (1 - z * z) - 0.0016 * Math.max(0, -z)); } f.computeVertexNormals(); }
  P.add(f, s, M(0, top - 0.0085, 0.025), NC);
  const wet = new THREE.CircleGeometry(1, 28); wet.rotateX(-Math.PI / 2); wet.scale(0.03, 1, 0.034);
  P.add(wet, W.inkWet, M(0.0, top - 0.0068, 0.0), NC);
  // crescent well: ink pool and its sloping lip
  const pool = new THREE.CircleGeometry(1, 32, 0, Math.PI); pool.rotateX(-Math.PI / 2); pool.scale(fw / 2 * 0.92, 1, 0.034);
  P.add(pool, W.inkWet, M(0, top - 0.0105, -L / 2 + rim + 0.001, 0, Math.PI, 0), NC);
  P.add(new THREE.TorusGeometry(1, 0.08, 6, 24, Math.PI).rotateX(Math.PI / 2).scale(fw / 2 * 0.96, 0.06, 0.036), s, M(0, top - 0.0092, -L / 2 + rim + 0.001, 0, Math.PI, 0), NC);
  // ink stick resting across the field, gilded inscription band
  P.add(rbox(0.086, 0.011, 0.022, { r: 0.003, grain: 'x' }), W.inkStick, M(0.004, top - 0.0035, 0.034, 0, 0.5, 0.06));
  return { h: top };
}
export function waterDropper(P, W) {
  P.add(lathe([[0.0001, 0], [0.018, 0], [0.03, 0.01], [0.034, 0.022], [0.028, 0.036], [0.012, 0.043], [0.008, 0.046], [0.0001, 0.046]], 24), W.celadon);
  P.add(lathe([[0.0001, 0], [0.006, 0], [0.006, 0.001], [0.0001, 0.001]], 10), W.inkWet, M(0, 0.0462, 0), NC);
  // tiny bronze spoon
  P.add(tube([[0.02, 0.003, 0.02], [0.05, 0.004, 0.045]], 0.0013, { radial: 5, segs: 2 }), W.bronze, null, NC);
  P.add(new THREE.SphereGeometry(0.005, 8, 4, 0, TAU, 0, Math.PI / 2).scale(1, 0.4, 1.3), W.bronze, M(0.052, 0.003, 0.047, 0, 0.7, 0), NC);
}
/** 镇纸: cast bronze bar (tarnished, polished on the handled edges) with a raised cartouche and a looped 钮 in the
 *  middle (o.jade: a pale jade bar with a carved crouching-beast knob instead). */
export function paperweight(P, W, len = 0.25, o = {}) {
  const m = o.jade ? W.jade : W.bronze;
  P.add(rbox(len, 0.012, 0.026, { r: 0.0045, grain: 'x' }), m, M(0, 0.006, 0));
  P.add(rbox(len - 0.024, 0.0016, 0.017, { r: 0.0008, grain: 'x' }), m, M(0, 0.0122, 0), NC);
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) P.add(rbox(0.004, 0.0012, 0.004, { r: 0.0005 }), m, M(s * (len / 2 - 0.022 - k * 0.012), 0.0134, (k % 2 ? 1 : -1) * 0.003), NC);
  if (o.jade) P.add(extrude([[-0.026, 0], [0.026, 0], [0.022, 0.006], [0.012, 0.009], [0.004, 0.014], [-0.006, 0.012], [-0.016, 0.008], [-0.024, 0.005]], 0.012, { bevel: 0.002, bevelSegments: 2 }), m, M(0, 0.012, 0));
  else {
    P.add(lathe([[0.012, 0], [0.011, 0.003], [0.007, 0.006], [0.0001, 0.007]], 20).scale(1.4, 1, 1), m, M(0, 0.0128, 0), NC);
    P.add(new THREE.TorusGeometry(0.0065, 0.0022, 8, 18, Math.PI), m, M(0, 0.0175, 0), NC);
  }
}
export function sealAndPaste(P, W) {
  // seal paste box (open, lid beside)
  P.add(lathe([[0.0001, 0], [0.034, 0], [0.036, 0.006], [0.036, 0.022], [0.031, 0.022], [0.031, 0.008], [0.0001, 0.008]], 28), W.white);
  P.add(lathe([[0.0001, 0.008], [0.031, 0.008], [0.031, 0.015], [0.022, 0.019], [0.0001, 0.02]], 24), W.sealPaste, null, NC);
  P.add(lathe([[0.0001, 0.012], [0.032, 0.012], [0.037, 0.008], [0.037, 0.0], [0.034, 0.0], [0.034, 0.006], [0.0001, 0.009]], 28), W.white, M(0.085, 0, 0.01, Math.PI, 0, 0).multiply(M(0, -0.012, 0)));
  // seal stone (寿山石) with knob, standing
  const S = P.sub(M(-0.06, 0, 0.03, 0, 0.4, 0));
  S.add(rbox(0.022, 0.048, 0.022, { r: 0.003, grain: 'y' }), W.sealStone, M(0, 0.024, 0));
  S.add(lathe([[0.012, 0], [0.012, 0.004], [0.009, 0.012], [0.004, 0.019], [0.0001, 0.021]], 12), W.sealStone, M(0, 0.048, 0), NC);
  // a second seal lying on its side
  P.add(rbox(0.018, 0.04, 0.018, { r: 0.003, grain: 'y' }), W.sealStone2, M(-0.03, 0.009, -0.03, 0, 1.1, Math.PI / 2), NC);
}

// ----------------------------------------------------------------------------- books & scrolls
/**
 * r3b: box with ROUNDED arrises (radius r): a segmented BoxGeometry whose first / last segment on every axis is
 * squeezed to r, then the outer ring is pulled onto the rounding arc; normals follow the arc and every face's uv
 * stays proportional to position (0..1 per face, BoxGeometry orientation). Returns the geometry plus a per-vertex
 * 'rounded' flag array (vertices on an arc) so callers that deform it can restore the arc normals.
 */
export function roundBoxGeo(w, h, d, n = [3, 3, 3], r = 0.002) {
  const g = new THREE.BoxGeometry(w, h, d, n[0], n[1], n[2]);
  const p = g.attributes.position, nr = g.attributes.normal, uv = g.attributes.uv;
  const half = [w / 2, h / 2, d / 2], rr = [0, 1, 2].map((a) => Math.min(r, half[a] * 0.45));
  // knot remap per axis: -h, then n-1 inner knots evenly over [-(h-r), h-r], then +h
  const remap = (a, c) => {
    const k = Math.round((c / half[a] + 1) / 2 * n[a]);
    if (k <= 0) return -half[a]; if (k >= n[a]) return half[a];
    const hi = half[a] - rr[a];
    return n[a] === 2 ? 0 : -hi + (k - 1) * (2 * hi) / (n[a] - 2);
  };
  const uvAxes = [[2, 1], [2, 1], [0, 2], [0, 2], [0, 1], [0, 1]];   // px nx py ny pz nz: axis of u, axis of v
  const cnt = [(n[2] + 1) * (n[1] + 1), (n[2] + 1) * (n[1] + 1), (n[0] + 1) * (n[2] + 1), (n[0] + 1) * (n[2] + 1), (n[0] + 1) * (n[1] + 1), (n[0] + 1) * (n[1] + 1)];
  const rounded = new Uint8Array(p.count);
  let f = 0, fEnd = cnt[0];
  const v = [0, 0, 0];
  for (let i = 0; i < p.count; i++) {
    while (i >= fEnd && f < 5) { f++; fEnd += cnt[f]; }
    v[0] = remap(0, p.getX(i)); v[1] = remap(1, p.getY(i)); v[2] = remap(2, p.getZ(i));
    // uv proportional to the remapped position (symmetric remap: direction of u / v does not matter)
    const [au, av] = uvAxes[f];
    const tu = uv.getX(i), tv = uv.getY(i);
    const pu = (v[au] / half[au] + 1) / 2, pv = (v[av] / half[av] + 1) / 2;
    uv.setXY(i, tu > 0.5 === pu > 0.5 || Math.abs(tu - 0.5) < 1e-6 ? pu : 1 - pu, tv > 0.5 === pv > 0.5 || Math.abs(tv - 0.5) < 1e-6 ? pv : 1 - pv);
    // round: clamp into the inner box, push the excess onto the arc
    const q = [0, 1, 2].map((a) => Math.max(-(half[a] - rr[a]), Math.min(half[a] - rr[a], v[a])));
    const e = [v[0] - q[0], v[1] - q[1], v[2] - q[2]];
    const nonzero = (Math.abs(e[0]) > 1e-7) + (Math.abs(e[1]) > 1e-7) + (Math.abs(e[2]) > 1e-7);
    if (nonzero >= 2) {
      const L = Math.hypot(e[0] / rr[0], e[1] / rr[1], e[2] / rr[2]) || 1;
      for (let a = 0; a < 3; a++) v[a] = q[a] + e[a] / L;
      const nl = Math.hypot(e[0] / rr[0], e[1] / rr[1], e[2] / rr[2]) || 1;
      nr.setXYZ(i, e[0] / rr[0] / nl, e[1] / rr[1] / nl, e[2] / rr[2] / nl);
      rounded[i] = 1;
    }
    p.setXYZ(i, v[0], v[1], v[2]);
  }
  return { g, rounded };
}

/** Box with each face mapped into an atlas rect. faces: {px,nx,py,ny,pz,nz} rects. r3b: rounded arrises (r). */
export function atlasBox(w, h, d, faces, r = 0.0018) {
  const g = r > 0 ? roundBoxGeo(w, h, d, [3, 3, 3], r).g : new THREE.BoxGeometry(w, h, d);
  const order = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
  const uv = g.attributes.uv;
  const per = r > 0 ? 16 : 4;
  for (let f = 0; f < 6; f++) {
    const rct = faces[order[f]] || faces.def; if (!rct) continue;
    for (let k = 0; k < per; k++) { const i = f * per + k; uv.setXY(i, rct[0] + (rct[2] - rct[0]) * uv.getX(i), rct[1] + (rct[3] - rct[1]) * uv.getY(i)); }
  }
  return g;
}
/**
 * A cased set (函) lying flat: footprint w (along X) x d (Z, depth into shelf), thickness h.
 * The +Z end (书根) faces out showing page edges.
 */
export function bookCase(P, W, A, x, y, z, w, d, h, ry, v) {
  const R = A.R; const cl = R.cloth;
  const g = atlasBox(w, h, d, { pz: R.caseEnd[v % 4], nz: R.caseEnd[(v + 1) % 4], py: R.caseTop[v % 4], ny: cl, px: cl, nx: cl });
  P.add(g, W.books, M(x, y + h / 2, z, 0, ry, 0));
}
export function looseBooks(P, W, A, x, y, z, w, d, h, ry, v) {
  const R = A.R;
  const g = softAtlasBox(w, h, d, { pz: R.bookEnd[v % 4], nz: R.bookEnd[(v + 2) % 4], py: R.cover[v % 4], ny: R.cover[(v + 1) % 4], px: R.bookEnd[(v + 1) % 4], nx: R.bookEnd[(v + 3) % 4] }, v * 7.3 + x * 31 + z * 17);
  P.add(g, W.books, M(x, y + h / 2, z, 0, ry, 0));
}
/** Atlas box for a stack of soft thread-bound volumes (r3): segmented so it can give: the top cover sags between
 *  the stitched spine and the fore-edge, the fore-edge bulges, the stack leans a little, and a corner of the top
 *  cover is dog-eared up in about half of the stacks. */
function softAtlasBox(w, h, d, faces, seed) {
  const { g, rounded } = roundBoxGeo(w, h, d, [6, 3, 6], Math.min(0.0028, h * 0.3));   // r3b: soft, rounded edges
  const order = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
  const per = [7 * 4, 7 * 4, 7 * 7, 7 * 7, 7 * 4, 7 * 4];
  const uv = g.attributes.uv, p = g.attributes.position;
  let i0 = 0;
  for (let f = 0; f < 6; f++) {
    const rct = faces[order[f]] || faces.def;
    if (rct) for (let i = i0; i < i0 + per[f]; i++) uv.setXY(i, rct[0] + (rct[2] - rct[0]) * uv.getX(i), rct[1] + (rct[3] - rct[1]) * uv.getY(i));
    i0 += per[f];
  }
  const fr = (k) => { const t = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453; return t - Math.floor(t); };
  const sag = h * (0.06 + 0.1 * fr(1)), lean = (fr(2) - 0.5) * 0.01, bulge = 0.0015 + 0.002 * fr(3);
  const dog = fr(4) < 0.5, cx = fr(5) < 0.5 ? 1 : -1, cz = fr(6) < 0.5 ? 1 : -1;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const ux = x / (w / 2), uz = z / (d / 2), uy = y / (h / 2);
    if (uy > 0) y -= sag * (1 - ux * ux) * (0.6 + 0.4 * (1 - uz * uz));
    x += bulge * (1 - uy * uy) * Math.sign(ux) * Math.abs(ux) ** 4 + lean * (uy + 1) * 0.5;
    if (dog && uy > 0.99) { const e = Math.max(0, cx * ux + cz * uz - 1.55) / 0.45; y += 0.008 * e * e; }
    p.setXYZ(i, x, y, z);
  }
  // keep the arc normals on the rounded arrises (the face-only normals would facet them)
  const arcN = g.attributes.normal.array.slice();
  g.computeVertexNormals();
  const nn = g.attributes.normal;
  for (let i = 0; i < p.count; i++) if (rounded[i]) nn.setXYZ(i, arcN[i * 3], arcN[i * 3 + 1], arcN[i * 3 + 2]);
  return g;
}
/** Rolled scroll (卷轴) lying along X centred, radius r, length L. */
export function rolledScroll(P, W, A, L, r, mat4, v = 0) {
  const S = P.sub(mat4);
  const g = cyl(r, r, -L / 2, L / 2, 16).rotateZ(Math.PI / 2);
  const uv = g.attributes.uv; const R = v % 2 ? A.R.scroll : A.R.scrollB;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, R[0] + (R[2] - R[0]) * ((uv.getX(i) / L + 0.5) % 1), R[1] + (R[3] - R[1]) * (((uv.getY(i) / (TAU * r)) % 1 + 1) % 1));
  S.add(g, W.books);
  for (const s of [-1, 1]) {
    S.add(cyl(r * 0.6, r * 0.75, 0, 0.02, 12).rotateZ(-s * Math.PI / 2), v % 3 === 0 ? W.jade : W.zitan, M(s * L / 2, 0, 0), NC);
  }
  // silk tie ribbon
  S.add(new THREE.TorusGeometry(r + 0.0012, 0.0016, 4, 16), W.cord, M(L * 0.1, 0, 0, 0, Math.PI / 2, 0), NC);
}

// ----------------------------------------------------------------------------- ceramics, bronze
export function vaseGall(P, W, o = {}) { // 胆瓶
  const s = o.s ?? 1;
  const prof = [[0.0001, 0], [0.036, 0], [0.04, 0.006], [0.062, 0.03], [0.074, 0.065], [0.072, 0.105], [0.056, 0.14], [0.03, 0.172], [0.017, 0.2], [0.0145, 0.25], [0.016, 0.285], [0.018, 0.293], [0.014, 0.293], [0.012, 0.27]].map(([r, y]) => [r * s, y * s]);
  P.add(lathe(prof, 36, { uvMode: o.unit ? 'unit' : undefined }), o.mat || W.celadon);
  return { top: 0.29 * s };
}
export function vaseSmall(P, W, mat, s = 1, unit = false) { // 玉壶春 small
  const prof = [[0.0001, 0], [0.028, 0], [0.03, 0.008], [0.05, 0.04], [0.052, 0.075], [0.035, 0.11], [0.016, 0.14], [0.014, 0.16], [0.022, 0.185], [0.018, 0.186], [0.012, 0.17]].map(([r, y]) => [r * s, y * s]);
  P.add(lathe(prof, 30, { uvMode: unit ? 'unit' : undefined }), mat);
}
export function lidJar(P, W, mat, s = 1) {
  const prof = [[0.0001, 0], [0.04, 0], [0.045, 0.01], [0.07, 0.05], [0.074, 0.09], [0.06, 0.13], [0.04, 0.15], [0.04, 0.16]].map(([r, y]) => [r * s, y * s]);
  P.add(lathe(prof, 30, { uvMode: 'unit' }), mat);
  P.add(lathe([[0.046, 0], [0.046, 0.008], [0.04, 0.02], [0.012, 0.03], [0.01, 0.04], [0.0001, 0.045]].map(([r, y]) => [r * s, y * s]), 24, { uvMode: 'unit' }), mat, M(0, 0.158 * s, 0));
}
/** 宣德炉 style censer on a zitan stand. Returns {ashY, top}. */
export function censer(P, W, o = {}) {
  const S = P;
  // stand
  S.add(lathe([[0.0001, 0.012], [0.07, 0.012], [0.074, 0.018], [0.07, 0.026], [0.0001, 0.026]], 24, { uvMode: 'planar' }), W.zitan);
  for (let k = 0; k < 4; k++) { const a = k * TAU / 4 + Math.PI / 4; S.add(rbox(0.012, 0.014, 0.012, { r: 0.003 }), W.zitan, M(Math.cos(a) * 0.055, 0.006, Math.sin(a) * 0.055)); }
  // 宣德 冲耳乳足炉: low compressed body (widest below the middle), short neck, everted lipped mouth; two upright
  // loop ears (冲耳) standing on the lip; three nipple feet (乳足). Warm pig-liver bronze, polished where handled.
  const b = 0.036;
  S.add(lathe([[0.0001, b - 0.002], [0.026, b - 0.002], [0.044, b + 0.006], [0.058, b + 0.02], [0.062, b + 0.03], [0.058, b + 0.042], [0.05, b + 0.05], [0.049, b + 0.055], [0.054, b + 0.06], [0.058, b + 0.064], [0.056, b + 0.0665], [0.049, b + 0.064], [0.045, b + 0.058], [0.0001, b + 0.05]], 40), W.bronze);
  const ear = new THREE.Shape([[-0.011, 0], [0.011, 0], [0.012, 0.024], [-0.012, 0.024]].map(([x, y]) => new THREE.Vector2(x, y)));
  ear.holes.push(new THREE.Path([[-0.006, 0.006], [-0.0065, 0.018], [0.0065, 0.018], [0.006, 0.006]].map(([x, y]) => new THREE.Vector2(x, y))));
  for (const s of [-1, 1]) S.add(extrude(ear, 0.0045, { bevel: 0.0012, bevelSegments: 2 }), W.bronze, M(s * 0.051, b + 0.062, 0), NC);
  for (let k = 0; k < 3; k++) { const a = k * TAU / 3 + 0.3; S.add(lathe([[0.0001, 0], [0.0035, 0.001], [0.0065, 0.004], [0.0085, 0.009], [0.0095, 0.012], [0.0001, 0.013]], 12), W.bronze, M(Math.cos(a) * 0.032, b - 0.011, Math.sin(a) * 0.032), NC); }
  // ash + incense stick
  S.add(lathe([[0.0001, b + 0.054], [0.046, b + 0.054], [0.046, b + 0.0545], [0.0001, b + 0.056]], 20), W.ash, null, NC);
  if (!o.noStick) S.add(cyl(0.0011, 0.0011, b + 0.05, b + 0.16, 5), W.incense, null, NC);
  return { tipY: b + 0.16 };
}
/** Small scholar's rock (供石) on a carved 紫檀 座: the rockery's 太湖石 SDF generator (瘦 漏 透 皱: tunnels, worm
 *  holes, flutes, knife-edge folds) run at full scale and shrunk to desk size, so the holes stay proportionate. */
export function scholarRock(P, W, seed = 9, o = {}) {
  const h = o.h ?? 0.17;
  let g = null;
  try {
    const pl = genTaihu({ seed: 700 + seed, form: 'peak', size: [0.46, 1.0, 0.3], res: o.res ?? 54, holes: 3, worm: 0.8, lod: 0 });
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(Array.from(pl.pos), 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(Array.from(pl.normal), 3));
    const uv = new Float32Array(pl.pos.length / 3 * 2); for (let i = 0, j = 0; i < pl.pos.length; i += 3, j += 2) { uv[j] = pl.pos[i] + pl.pos[i + 2]; uv[j + 1] = pl.pos[i + 1]; }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(Array.from(pl.index));
    const k = h / Math.max(1e-3, pl.bounds.max[1] - pl.bounds.min[1]); g.scale(k, k, k);
  } catch (e) { console.warn('[interior_rooms] scholarRock', e); g = null; }
  if (!g) { g = new THREE.IcosahedronGeometry(0.05, 3); g.scale(0.8, 1.7, 0.55); g.translate(0, 0.085, 0); }
  g.computeBoundingBox(); const bb = g.boundingBox;
  const sx = Math.max(0.05, (bb.max.x - bb.min.x) * 0.62), sz = Math.max(0.035, (bb.max.z - bb.min.z) * 0.62);
  // 座: oval moulded stand and four little feet
  P.add(lathe([[0.0001, 0.006], [1, 0.006], [1.04, 0.012], [0.98, 0.02], [1.0, 0.024], [0.0001, 0.024]], 28).scale(sx, 1, sz), W.zitan);
  for (let i = 0; i < 4; i++) { const a = (i + 0.5) * Math.PI / 2; P.add(rbox(0.012, 0.007, 0.012, { r: 0.003 }), W.zitan, M(Math.cos(a) * sx * 0.78, 0.0035, Math.sin(a) * sz * 0.78), NC); }
  P.add(g, o.mat || W.rock, M(0, 0.02, 0, 0, 0.4, 0.04));
}
/** Bronze mirror (round) facing +Z, radius R. */
export function bronzeMirror(P, W, R = 0.12) {
  P.add(cyl(R, R, -0.004, 0.004, 48).rotateX(Math.PI / 2), W.bronze);
  { const g = lathe([[0.0001, 0.0026], [R * 0.5, 0.002], [R - 0.004, 0.0]], 48, { uvMode: 'planar' }); g.rotateX(Math.PI / 2); const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / (2 * R) + 0.5, -uv.getY(i) / (2 * R) + 0.5); P.add(g, W.mirrorFace || W.mirror, M(0, 0, 0.0042)); }
  P.add(new THREE.TorusGeometry(R - 0.002, 0.004, 6, 48), W.bronze, M(0, 0, 0.0), NC);
  P.add(new THREE.SphereGeometry(0.012, 10, 6), W.bronze, M(0, 0, -0.006).multiply(M(0, 0, 0, 0, 0, 0, 1, 1, 0.5)), NC);
  // red silk tassel through the knob
  P.add(tube([[0, 0, -0.012], [0.004, -0.04, -0.015], [0.01, -0.09, -0.012]], 0.002, { radial: 5, segs: 8 }), W.cordRed, null, NC);
}

// ----------------------------------------------------------------------------- guqin 古琴 (仲尼式)
/** Qin lying along X: head (岳山) at +X, top up, player on the +Z side. */
export function guqin(P, W, Q) {
  const L = 1.22, hx = L / 2;
  const wAt = (x) => { // plan width by position (x from -hx tail to +hx head)
    const K = [[-hx, 0.146], [-0.31, 0.162], [-0.30, 0.150], [-0.225, 0.152], [-0.212, 0.168], [0.40, 0.200], [0.418, 0.150], [0.452, 0.150], [0.47, 0.178], [hx - 0.01, 0.172], [hx, 0.168]];
    for (let i = 0; i < K.length - 1; i++) if (x <= K[i + 1][0]) { const t = (x - K[i][0]) / (K[i + 1][0] - K[i][0]); return K[i][1] + (K[i + 1][1] - K[i][1]) * t; }
    return K[K.length - 1][1];
  };
  const e = 0.03, arch = 0.018;
  const xs = []; for (let i = 0; i <= 120; i++) xs.push(-hx + (i / 120) * L);
  [-0.31, -0.30, -0.225, -0.212, 0.40, 0.418, 0.452, 0.47].forEach((v) => { xs.push(v - 0.0005, v + 0.0005); });
  xs.sort((a, b) => a - b);
  const NZ = 12;
  const pos = [], uv = [], idx = [];
  const topY = (x, v) => e + arch * Math.pow(Math.max(0, 1 - v * v), 0.55) * (1 - 0.25 * Math.max(0, (-x - 0.3) / 0.3));
  // top surface
  xs.forEach((x) => { const w = wAt(x); for (let j = 0; j <= NZ; j++) { const v = -1 + 2 * j / NZ; pos.push(x, topY(x, v), v * w / 2); uv.push((hx - x) / L, (1 - v) / 2); } });
  const R = NZ + 1;
  for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < NZ; j++) { const a = i * R + j, b = a + R; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const top = new THREE.BufferGeometry();
  top.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); top.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); top.setIndex(idx); top.computeVertexNormals();
  P.add(top, W.qinTop);
  // side walls + bottom (lacquer, darker/duller)
  const sp = [], si = [], su = []; let n = 0;
  for (const side of [-1, 1]) {
    xs.forEach((x) => { const w = wAt(x); sp.push(x, 0, side * w / 2, x, topY(x, side), side * w / 2); su.push(x, 0, x, 0.03); });
    for (let i = 0; i < xs.length - 1; i++) { const a = n + i * 2, b = a + 2; if (side > 0) si.push(a, b, a + 1, b, b + 1, a + 1); else si.push(a, a + 1, b, b, a + 1, b + 1); }
    n += xs.length * 2;
  }
  for (const end of [0, xs.length - 1]) { // end caps
    const x = xs[end], w = wAt(x); const base = n;
    for (let j = 0; j <= NZ; j++) { const v = -1 + 2 * j / NZ; sp.push(x, 0, v * w / 2, x, topY(x, v), v * w / 2); su.push(v * w / 2, 0, v * w / 2, 0.03); }
    for (let j = 0; j < NZ; j++) { const a = base + j * 2, b = a + 2; if (end === 0) si.push(a, a + 1, b, b, a + 1, b + 1); else si.push(a, b, a + 1, b, b + 1, a + 1); }
    n += (NZ + 1) * 2;
  }
  const sides = new THREE.BufferGeometry();
  sides.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3)); sides.setAttribute('uv', new THREE.Float32BufferAttribute(su, 2)); sides.setIndex(si);
  const sg = sides.toNonIndexed(); sg.computeVertexNormals();
  P.add(sg, W.lacBlack);
  // 岳山 (bridge), 龙龈 (tail nut), 冠角
  const yYS = hx - Q.yueshan, yLY = hx - Q.longyin;
  P.add(rboxMM(yYS - 0.006, topY(yYS, 0) - 0.004, -0.068, yYS + 0.006, topY(yYS, 0) + 0.011, 0.068, { r: 0.003, grain: 'z' }), W.zitan);
  P.add(rboxMM(yLY - 0.008, topY(yLY, 0) - 0.003, -0.05, yLY + 0.004, topY(yLY, 0) + 0.006, 0.05, { r: 0.003, grain: 'z' }), W.zitan);
  // seven strings (silk), thickest nearest the player (+Z)
  for (let k = 0; k < 7; k++) {
    const zH = 0.051 - k * 0.017, zT = 0.037 - k * 0.0123;
    const y0 = topY(yYS, 0) + 0.0115, y1 = topY(yLY, 0) + 0.0065;
    const rr = 0.0008 - k * 0.00005;
    P.add(tube([[yYS, y0, zH], [yLY, y1, zT]], rr, { radial: 5, segs: 2 }), W.qinString, null, NC);
    P.add(tube([[yLY, y1, zT], [yLY - 0.02, y1 - 0.012, zT * 0.7], [yLY - 0.025, 0.004, zT * 0.5]], rr, { radial: 4, segs: 5 }), W.qinString, null, NC);
    // 琴轸 tuning pegs + tassels hanging under the head (head overhangs the table)
    const px = hx - 0.03, pz = 0.045 - k * 0.015;
    P.add(cyl(0.0042, 0.005, -0.03, 0.0, 8), W.zitan, M(px, 0, pz), NC);
    P.add(lathe([[0.0001, 0], [0.0035, -0.006], [0.006, -0.06], [0.0001, -0.065]], 6), W.tassel, M(px, -0.03, pz, (k - 3) * 0.04, 0, 0), NC);
  }
}

// ----------------------------------------------------------------------------- lamps & flames
/** Bronze oil lamp (灯台). Returns flame local position. */
export function oilLamp(P, W) {
  const prof = [[0.0001, 0], [0.06, 0], [0.062, 0.006], [0.055, 0.014], [0.03, 0.022], [0.016, 0.04], [0.011, 0.07], [0.009, 0.128], [0.03, 0.132], [0.034, 0.139], [0.012, 0.143], [0.008, 0.235], [0.012, 0.246], [0.045, 0.258], [0.05, 0.268], [0.046, 0.27], [0.041, 0.262], [0.0001, 0.258]];
  P.add(lathe(prof, 32), W.bronze);
  const oil = new THREE.CircleGeometry(0.041, 24); oil.rotateX(-Math.PI / 2);
  P.add(oil, W.oil, M(0, 0.2635, 0), NC);
  P.add(tube([[-0.01, 0.2638, 0.004], [0.03, 0.2645, 0.0], [0.043, 0.271, 0.0]], 0.0018, { radial: 5, segs: 6 }), W.wick, null, NC);
  return new THREE.Vector3(0.0445, 0.2835, 0);
}
/** Cinnabar-red taper (2.5-2.9 cm) on a brass 烛扦 pricket: drip pan, the spike hidden in the candle, a cupped melt
 *  pool with a raised, uneven rim, runs of wax down the side and a few drips set hard on the pan. The wax material
 *  glows from inside near the flame (wear.js uIrGlow). Returns the flame's local position. */
export function candleOnPricket(P, W, o = {}) {
  const h = o.h ?? 0.17, r0 = o.r ?? 0.0145, r1 = r0 * 0.86, wax = o.mat || W.candleRed;
  // pricket: foot dish, knopped stem, drip pan
  P.add(lathe([[0.0001, 0], [0.05, 0], [0.056, 0.006], [0.054, 0.011], [0.046, 0.012], [0.014, 0.016], [0.011, 0.024], [0.016, 0.03], [0.010, 0.037], [0.009, 0.05], [0.036, 0.054], [0.044, 0.058], [0.045, 0.064], [0.041, 0.064], [0.036, 0.059], [0.0001, 0.059]], 32), W.brass, null, NC);
  const y0 = 0.059, yt = y0 + h;
  // taper (slightly irregular from melting) with an uneven, raised rim around a cupped melt pool
  const rr = rng(o.seed ?? 13);
  const prof = [[0.0001, y0], [r0, y0], [r0 * 1.01, y0 + h * 0.3], [r0 * 0.96, y0 + h * 0.7], [r1, yt - 0.006], [r1 * 1.02, yt - 0.002], [r1 * 0.98, yt + 0.0015], [r1 * 0.84, yt + 0.001], [r1 * 0.55, yt - 0.004], [0.0001, yt - 0.0055]];
  const cg = lathe(prof, 24);
  { const p = cg.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (y > yt - 0.004) { const a = Math.atan2(p.getZ(i), p.getX(i)); p.setY(i, y + 0.0018 * Math.sin(a * 3 + 1.3) + 0.001 * Math.sin(a * 7)); } } cg.computeVertexNormals(); }
  P.add(cg, wax, null, NC);
  const pool = new THREE.CircleGeometry(r1 * 0.78, 18); pool.rotateX(-Math.PI / 2);
  P.add(pool, W.waxPool || wax, M(0, yt - 0.0035, 0), NC);
  // runs: from notches in the rim, thinning, ending in a bead
  for (let k = 0; k < 6; k++) {
    const a = rr() * Math.PI * 2, len = 0.015 + rr() * 0.07, c = Math.cos(a), s2 = Math.sin(a);
    const rad = (y) => (y > y0 + h * 0.7 ? r1 + (r0 * 0.96 - r1) * (yt - y) / (h * 0.3) : r0) + 0.0006;
    const pts = []; for (let j = 0; j <= 5; j++) { const y = yt - 0.001 - len * j / 5; const da = (rr() - 0.5) * 0.06; pts.push([Math.cos(a + da) * rad(y), y, Math.sin(a + da) * rad(y)]); }
    P.add(tube(pts, (t) => 0.0021 * (1 - 0.45 * t), { radial: 6, segs: 6, caps: true }), wax, null, NC);
    P.add(new THREE.SphereGeometry(0.0021, 6, 4), wax, M(pts[5][0] * 1.02, pts[5][1], pts[5][2] * 1.02, 0, 0, 0, 1, 1.25, 1), NC);
    void c; void s2;
  }
  // drips set hard on the pan
  for (let k = 0; k < 4; k++) { const a = rr() * Math.PI * 2, d = r0 + 0.004 + rr() * 0.012; P.add(new THREE.SphereGeometry(0.004 + rr() * 0.003, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), wax, M(Math.cos(a) * d, y0 + 0.0002, Math.sin(a) * d, 0, 0, 0, 1, 0.35, 1), NC); }
  // wick: charred, curling over at the tip
  P.add(tube([[0, yt - 0.004, 0], [0, yt + 0.006, 0], [0.0012, yt + 0.011, 0.0004], [0.0028, yt + 0.0135, 0.0008]], 0.0008, { radial: 5, segs: 6 }), W.wick, null, NC);
  return new THREE.Vector3(0, yt + 0.024, 0);
}
/** Square silk lantern (纱灯): frame + 4 silk panels. Base at y=0. Returns light local position. */
export function silkLantern(P, W, silkMat, o = {}) {
  const A = o.A ?? 0.22, H = o.H ?? 0.3, w = o.frame || W.lanternFrame || W.zitan; const a = A / 2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.add(rbox(0.014, H, 0.014, { r: 0.003, grain: 'y' }), w, M(sx * a, H / 2, sz * a));
  for (const y of [0.012, H - 0.012]) for (let k = 0; k < 4; k++) { const ang = k * Math.PI / 2; P.add(rbox(A + 0.014, 0.016, 0.012, { r: 0.003, grain: 'x' }), w, M(Math.sin(ang) * a, y, Math.cos(ang) * a, 0, ang, 0)); }
  // panels (silk) slightly inset, with a thin decorative 'waist' rail
  for (let k = 0; k < 4; k++) {
    const ang = k * Math.PI / 2;
    const pg = new THREE.PlaneGeometry(A - 0.008, H - 0.03);
    P.add(pg, silkMat, M(Math.sin(ang) * (a - 0.002), H / 2, Math.cos(ang) * (a - 0.002), 0, ang, 0), NC);
    P.add(rbox(A, 0.008, 0.006, { r: 0.002, grain: 'x' }), w, M(Math.sin(ang) * (a + 0.001), H * 0.78, Math.cos(ang) * (a + 0.001), 0, ang, 0), NC);
  }
  // cap (small hipped top) + bottom board + finial
  // cap and bottom board never cast into the lamp's own cube shadow (they sit right above / below the flame)
  P.add(lathe([[a * 1.28, 0], [a * 1.22, 0.008], [a * 0.75, 0.022], [a * 0.3, 0.034], [0.0001, 0.038]], 4), w, M(0, H, 0, 0, Math.PI / 4, 0), NC);
  P.add(rboxMM(-a, 0, -a, a, 0.008, a, { r: 0.002 }), w, null, NC);
  P.add(lathe([[0.0001, 0], [0.007, 0], [0.005, 0.012], [0.0001, 0.02]], 8), W.brass, M(0, H + 0.036, 0), NC);
  // red silk tassels at corners
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.add(lathe([[0.0001, 0], [0.004, -0.004], [0.007, -0.05], [0.0001, -0.052]], 6), W.tasselRed, M(sx * a * 1.25, H, sz * a * 1.25), NC);
  return new THREE.Vector3(0, H * 0.48, 0);
}

/** Flame mesh: outer flame + bright inner core, each with an emissive material from mk(color) (registered by caller). */
export function makeFlame(mk, color = 0xffa24a) {
  const withColor = (g) => { g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3)); return g; };
  const prof = [[0.0001, 0], [0.0045, 0.003], [0.0062, 0.009], [0.0052, 0.017], [0.0028, 0.026], [0.0001, 0.034]];
  const g = withColor(lathe(prof, 14));
  g.translate(0, -0.008, 0);
  const m = mk(color ?? 0xffa24a);
  const mesh = new THREE.Mesh(g, m);
  const core = new THREE.Mesh(withColor(lathe([[0.0001, 0], [0.0022, 0.003], [0.0028, 0.008], [0.0001, 0.014]], 10)), mk(0xfff0c8));
  core.position.y = -0.006; mesh.add(core);
  mesh.userData.noShadow = true; core.userData.noShadow = true;
  mesh.userData.noAO = true; core.userData.noAO = true;
  return { mesh, mat: m, coreMat: core.material };
}
// ----------------------------------------------------------------------------- flowers
/** r3b lived-in: osmanthus florets dropped from the sprig, lying on a surface (y = 0) in an annulus rad[0]..rad[1],
 *  denser on one side (the sprig leans), the older ones browned. */
export function fallenFlowers(P, W, n, rad, seed = 5, lean = 0.6) {
  const r = rng(seed);
  for (let k = 0; k < n; k++) {
    const a = lean + (r() - 0.5) * (r() < 0.7 ? 2.2 : 6.2), d = rad[0] + (rad[1] - rad[0]) * Math.sqrt(r());
    const s = 0.0018 + r() * 0.0012;
    const g = new THREE.IcosahedronGeometry(s, 0); g.scale(1, 0.45, 1);
    P.add(g, r() < 0.35 && W.flowerOld ? W.flowerOld : W.flower, M(Math.cos(a) * d, s * 0.4, Math.sin(a) * d, (r() - 0.5) * 0.6, r() * 6, (r() - 0.5) * 0.6), NC);
  }
}
/** Osmanthus (桂花) sprig rising from origin (vase mouth). */
export function osmanthusSprig(P, W, seed = 17) {
  const r = rng(seed);
  const leafGeo = (len, wid) => {
    const g = new THREE.PlaneGeometry(1, 1, 6, 2); const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) + 0.5, v = p.getY(i) * 2; // u 0..1 along leaf, v -1..1 across
      const half = Math.sin(Math.PI * Math.pow(u, 0.8)) * 0.5 * wid * (1 - 0.15 * u);
      const x = u * len, z = v * half;
      const y = -Math.abs(v) * half * 0.08 + Math.sin(u * Math.PI) * 0.003 - u * u * len * 0.1; // slight fold along midrib, drooping tip
      p.setXYZ(i, x, y, z);
    }
    g.computeVertexNormals(); return g;
  };
  const branch = (p0, dir, len, depth) => {
    const pts = [p0]; let p = p0.clone(); const d = dir.clone();
    const n = depth ? 5 : 7;
    for (let i = 0; i < n; i++) { d.x += (r() - 0.5) * 0.25; d.z += (r() - 0.5) * 0.25; d.y += 0.02; d.normalize(); p = p.clone().addScaledVector(d, len / n); pts.push(p); }
    P.add(tube(pts, (t) => 0.0032 * (1 - t * 0.6) * (depth ? 0.7 : 1), { radial: 5, step: 0.02 }), W.twig, null, NC);
    // opposite leaf pairs along the twig
    for (let i = 1; i < pts.length; i++) {
      const q = pts[i]; const yaw = r() * TAU;
      for (const s of [0, Math.PI]) {
        const len2 = 0.07 + r() * 0.04;
        const m = M(q.x, q.y, q.z, 0, yaw + s, -0.35 + r() * 0.6);
        P.add(leafGeo(len2, len2 * 0.4), W.leaf, m);
      }
      // flower clusters at the axils
      if (i > 1 || r() < 0.5) {
        const cnt = 6 + Math.floor(r() * 9);
        for (let k = 0; k < cnt; k++) {
          const a = r() * TAU, rr = 0.004 + r() * 0.01;
          P.add(new THREE.IcosahedronGeometry(0.0022 + r() * 0.0012, 0), W.flower, M(q.x + Math.cos(a) * rr, q.y - 0.004 + r() * 0.012, q.z + Math.sin(a) * rr, r(), r(), r()), NC);
        }
      }
    }
    if (depth < 2) for (let k = 0; k < (depth ? 2 : 3); k++) { const j = 1 + Math.floor(r() * (pts.length - 2)); const nd = dir.clone().add(new THREE.Vector3((r() - 0.5) * 1.6, 0.2, (r() - 0.5) * 1.6)).normalize(); branch(pts[j], nd, len * 0.55, depth + 1); }
    // terminal leaves
    const q = pts[pts.length - 1];
    for (let k = 0; k < 4; k++) P.add(leafGeo(0.055 + r() * 0.03, 0.02), W.leaf, M(q.x, q.y, q.z, 0, k * 1.6 + r(), -0.8 + r() * 0.5));
  };
  branch(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.25, 1, 0.1).normalize(), 0.34, 0);
  branch(new THREE.Vector3(0.002, 0, 0.002), new THREE.Vector3(-0.5, 0.9, -0.2).normalize(), 0.24, 1);
}

// ----------------------------------------------------------------------------- tea, toiletries, misc
export function teaSet(P, W) {
  // 紫砂 teapot
  const T = P.sub(M(0, 0, 0, 0, 0.6, 0));
  T.add(lathe([[0.0001, 0], [0.035, 0], [0.05, 0.015], [0.056, 0.04], [0.05, 0.065], [0.03, 0.078], [0.03, 0.082], [0.0001, 0.082]], 28), W.zisha);
  T.add(lathe([[0.031, 0], [0.031, 0.004], [0.022, 0.012], [0.008, 0.016], [0.007, 0.024], [0.0001, 0.026]], 20), W.zisha, M(0, 0.081, 0));
  T.add(tube([[0.045, 0.035, 0], [0.065, 0.05, 0], [0.078, 0.072, 0], [0.084, 0.082, 0]], (t) => 0.0085 - 0.004 * t, { radial: 8, segs: 10, caps: true }), W.zisha);
  T.add(new THREE.TorusGeometry(0.026, 0.0055, 6, 14, Math.PI * 1.15), W.zisha, M(-0.05, 0.042, 0, 0, 0, Math.PI * 0.42));
  // cups
  for (const [x, z] of [[0.11, 0.05], [0.12, -0.06]]) P.add(lathe([[0.0001, 0], [0.013, 0], [0.014, 0.004], [0.025, 0.03], [0.027, 0.034], [0.024, 0.034], [0.012, 0.008], [0.0001, 0.008]], 24), W.white, M(x, 0, z));
}
export function lacquerBox(P, W, R = 0.06, H = 0.05, mat) {
  P.add(lathe([[0.0001, 0], [R - 0.004, 0], [R, 0.004], [R, H * 0.55], [R - 0.002, H * 0.56], [R - 0.002, H * 0.6], [R, H * 0.62], [R, H - 0.006], [R - 0.008, H], [0.0001, H]], 32), mat || W.lacRed);
}
export function comb(P, W) {
  const pts = []; for (let i = 0; i <= 16; i++) { const a = Math.PI * i / 16; pts.push([Math.cos(a) * 0.05, Math.sin(a) * 0.028]); }
  pts.push([-0.05, -0.012], [0.05, -0.012]);
  P.add(extrude(pts.reverse(), 0.008, { grain: 'x' }), W.hornComb, M(0, 0.004, 0, -Math.PI / 2, 0, 0), NC);
}
export function roundFan(P, W, fanMat) {
  const g = new THREE.CircleGeometry(0.12, 40); g.rotateX(-Math.PI / 2);
  P.add(g, fanMat, M(0, 0.004, 0), NC);
  P.add(new THREE.TorusGeometry(0.12, 0.0025, 5, 48).rotateX(Math.PI / 2), W.bambooFine, M(0, 0.004, 0), NC);
  P.add(cyl(0.0045, 0.0045, 0, 0.14, 8).rotateZ(-Math.PI / 2), W.bambooFine, M(0.12, 0.005, 0), NC);
  P.add(cyl(0.0035, 0.0035, -0.11, 0.11, 6).rotateZ(-Math.PI / 2), W.bambooFine, M(0, 0.0055, 0), NC);
  P.add(lathe([[0.0001, 0], [0.004, -0.004], [0.007, -0.05], [0.0001, -0.052]], 6), W.tasselRed, M(0.27, 0.006, 0, 0, 0, Math.PI / 2), NC);
}
/** Pair of cloth shoes (云头履): layered white sole, indigo upper closed over the toe, open heel, upturned cloud toe. Toes toward +Z. */
export function shoes(P, W) {
  const L = 0.245;
  // foot outline (half-width) along the length t: 0 heel .. 1 toe
  const hw = (t) => 0.026 + 0.012 * Math.sin(Math.PI * Math.min(1, t * 1.25)) - 0.01 * Math.max(0, (t - 0.8) / 0.2) ** 2 - 0.006 * Math.exp(-(((t - 0.5) / 0.12) ** 2));
  const outline = [];
  const N = 28;
  for (let i = 0; i <= N; i++) { const t = i / N; outline.push([hw(t), t]); }
  for (let i = N; i >= 0; i--) { const t = i / N; outline.push([-hw(t), t]); }
  for (const s of [-1, 1]) {
    const S = P.sub(M(s * 0.058 + (s > 0 ? 0.014 : 0), 0, (s > 0 ? 0.03 : -0.006) - L / 2, 0, s > 0 ? 0.23 : -0.035, 0));   // r3b: stepped out of, not lined up
    // sole: extruded outline, white layered cloth (千层底)
    const sh = new THREE.Shape(outline.map(([x, t]) => new THREE.Vector2(x, t * L)));
    const sg = extrude(sh, 0.018, { bevel: 0.003, bevelSegments: 2, curveSegments: 4 });
    sg.rotateX(Math.PI / 2); sg.translate(0, 0.009, 0);
    S.add(sg, W.soleWhite, null, NC);
    // upper: wall loft around the outline; closes over the toe, open from the instep to the heel
    const nu = outline.length, nv = 7; const pos = [], idx = [];
    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      for (let i = 0; i < nu; i++) {
        const [x, t] = outline[i];
        const toe = sm(0.42, 0.62, t);                       // 1 over the toe cap, 0 at the open heel
        const hgt = (0.046 + 0.01 * toe) * (1 - 0.15 * (1 - t));
        const inset = toe * (1 - Math.cos(v * Math.PI / 2)) + (1 - toe) * 0.18 * v;   // dome over the toe, slight lean at the heel
        const yy = 0.017 + hgt * Math.sin(v * Math.PI / 2 * (toe > 0.5 ? 1 : 0.999)) * (toe > 0 ? 1 : 1) * (1 - 0.0 * v);
        pos.push(x * (1 - inset), yy, t * L);
      }
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu - 1; i++) { const a = j * nu + i, b = a + nu; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    const ug = new THREE.BufferGeometry(); ug.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); ug.setIndex(idx); ug.computeVertexNormals();
    S.add(ug, W.shoeCloth, null, NC);
    // dark binding along the opening rim (heel part of the top edge)
    const rim = [];
    for (let i = 0; i < nu; i++) { const [x, t] = outline[i]; if (t < 0.5) rim.push([x * 0.82, 0.017 + 0.046 * (1 - 0.15 * (1 - t)) + 0.001, t * L]); }
    const left = rim.filter((p) => p[0] > 0).sort((a, b) => b[2] - a[2]), right = rim.filter((p) => p[0] <= 0).sort((a, b) => a[2] - b[2]);
    const loop = [...left, ...right];
    if (loop.length > 3) S.add(tube(loop, 0.0028, { radial: 5, step: 0.01 }), W.shoeTrim, null, NC);
    // 云头: upturned cloud-scroll toe
    S.add(sweep([[0, 0.02, L - 0.012], [0, 0.045, L + 0.006], [0, 0.068, L + 0.002], [0, 0.07, L - 0.016]], rrectProfile(0.034, 0.008, 0.0035, 2), { up: [0, 0, 1], step: 0.006 }), W.shoeTrim, null, NC);
  }
}
/** Brass basin with a little water. */
export function basin(P, W, R = 0.2) {
  P.add(lathe([[0.0001, 0], [R * 0.55, 0], [R * 0.8, 0.03], [R * 0.95, 0.07], [R + 0.012, 0.085], [R + 0.016, 0.09], [R + 0.004, 0.091], [R * 0.93, 0.075], [R * 0.78, 0.035], [R * 0.53, 0.008], [0.0001, 0.008]], 40), W.brass);
  const wg = new THREE.CircleGeometry(R * 0.7, 32); wg.rotateX(-Math.PI / 2);
  P.add(wg, W.water, M(0, 0.03, 0), NC);
}

/** 兰花 orchid in a square celadon pot: arching ribbon leaves + two flower spikes. */
export function orchidPot(P, W, seed = 23) {
  const r = rng(seed);
  const pot = [[0.0001, 0], [0.075, 0], [0.08, 0.008], [0.088, 0.1], [0.095, 0.11], [0.09, 0.115], [0.082, 0.108], [0.0001, 0.1]];
  P.add(lathe(pot, 4), W.celadon, M(0, 0.012, 0, 0, Math.PI / 4, 0));
  P.add(lathe([[0.0001, 0], [0.07, 0], [0.072, 0.012], [0.0001, 0.012]], 4), W.zitan, M(0, 0, 0, 0, Math.PI / 4, 0));
  P.add(lathe([[0.0001, 0.116], [0.078, 0.116], [0.0001, 0.119]], 4), W.soilTint, M(0, 0.0, 0, 0, Math.PI / 4, 0), NC);
  const leaf = (ang, len, arch, wid) => {
    const n = 14; const pos = [], idx = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n; const w = wid * Math.sin(Math.PI * Math.min(1, t * 1.1 + 0.05)) * (1 - 0.6 * t);
      const hx = t * len * Math.cos(arch * t), hy = t * len * Math.sin(Math.PI / 2 - arch * t * 1.6) ;
      const tw = t * 1.2; // twist
      for (const s of [-1, 1]) pos.push(hx + s * w * 0.0, hy + s * w * Math.sin(tw) * 0.5, s * w * Math.cos(tw));
    }
    for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    P.add(g, W.leaf, M(0, 0.108, 0, 0, ang, 0), NC);
  };
  for (let i = 0; i < 26; i++) leaf(r() * TAU, 0.26 + r() * 0.26, 0.8 + r() * 1.0, 0.0045 + r() * 0.0035);
  for (let k = 0; k < 2; k++) {
    const a = r() * TAU; const pts = [[0, 0.108, 0], [Math.cos(a) * 0.03, 0.25, Math.sin(a) * 0.03], [Math.cos(a) * 0.07, 0.36, Math.sin(a) * 0.07]];
    P.add(tube(pts, 0.0018, { radial: 4, segs: 8 }), W.twigGreen, null, NC);
    for (let j = 0; j < 4; j++) {
      const t = 0.55 + j * 0.15; const q = [Math.cos(a) * 0.07 * t, 0.108 + 0.25 * t, Math.sin(a) * 0.07 * t];
      for (let pp = 0; pp < 5; pp++) { const b = pp / 5 * TAU; P.add(new THREE.SphereGeometry(1, 5, 3).scale(0.009, 0.003, 0.004), W.orchidFlower, M(q[0] + Math.cos(b) * 0.008, q[1] + 0.004, q[2] + Math.sin(b) * 0.008, 0, -b, 0.4), NC); }
    }
  }
}

// ----------------------------------------------------------------------------- lived-in additions (round 2)
/** 笔洗: lobed (海棠式) celadon brush washer holding grey, inky water. */
export function brushWasher(P, W, R = 0.062) {
  const lob = (a) => 1 + 0.07 * Math.cos(a * 4);                       // four-lobed rim
  const g = lathe([[0.0001, 0], [R * 0.62, 0], [R * 0.7, 0.004], [R * 0.93, 0.016], [R, 0.03], [R * 1.02, 0.034], [R * 0.98, 0.036], [R * 0.93, 0.03], [R * 0.86, 0.014], [R * 0.6, 0.007], [0.0001, 0.007]], 48, { uvMode: 'unit' });
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getZ(i), p.getX(i)); const k = lob(a); p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); }
  g.computeVertexNormals();
  P.add(g, W.celadon);
  const w = new THREE.CircleGeometry(R * 0.9, 48); w.rotateX(-Math.PI / 2);
  { const q = w.attributes.position; for (let i = 0; i < q.count; i++) { const a = Math.atan2(q.getZ(i), q.getX(i)); const k = lob(a) * 0.985; q.setX(i, q.getX(i) * k); q.setZ(i, q.getZ(i) * k); } }
  P.add(w, W.waterInk, M(0, 0.024, 0), NC);
}
/** 臂搁: split-bamboo wrist rest, convex up, lying along X. */
export function wristRest(P, W, L = 0.23) {
  // r5: a split section of bamboo culm, smooth-shaded (32 steps across the arc, shared vertices: the old swept
  // version was flat-shaded in 8 facets), its long edges rounded over (half-round lips), bowed 1 mm along its length,
  // ends cut square with eased corners; end caps triangulated between the outer and inner arcs
  const n = 32, ro = 0.05, ri = 0.046, cy = -0.0405, a0 = Math.PI * 0.3, a1 = Math.PI * 0.7, nl = 6, segs = 14;
  const prof = [];
  for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; prof.push([Math.cos(a) * ro, Math.sin(a) * ro + cy]); }
  const lip = (a, sgn) => { for (let k = 1; k < nl; k++) { const t = Math.PI * k / nl, rr = (ro + ri) / 2 + sgn * (ro - ri) / 2 * Math.cos(t), aa = a + sgn * 0.035 * Math.sin(t); prof.push([Math.cos(aa) * rr, Math.sin(aa) * rr + cy]); } };
  lip(a1, 1);
  for (let i = n; i >= 0; i--) { const a = a0 + (a1 - a0) * i / n; prof.push([Math.cos(a) * ri, Math.sin(a) * ri + cy]); }
  lip(a0, -1);
  const np = prof.length, per = [0];
  for (let k = 1; k <= np; k++) per.push(per[k - 1] + Math.hypot(prof[k % np][0] - prof[k - 1][0], prof[k % np][1] - prof[k - 1][1]));
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, x = -L / 2 + L * t, bow = 0.001 * Math.sin(Math.PI * t);
    for (let k = 0; k <= np; k++) { const q = prof[k % np]; pos.push(x, q[1] + bow, q[0]); uv.push(x, per[k]); }
  }
  const R = np + 1;
  for (let i = 0; i < segs; i++) for (let k = 0; k < np; k++) { const a = i * R + k, b = a + R; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const side = new THREE.BufferGeometry();
  side.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); side.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  side.setIndex(idx); side.computeVertexNormals();
  // orient: outward normals must point away from the arc centre on the outer face
  { const nr = side.attributes.normal; if (nr.getY(Math.floor(n / 2)) < 0) { for (let t = 0; t < idx.length; t += 3) { const q = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = q; } side.setIndex(idx); side.computeVertexNormals(); } }
  const caps = [];
  for (const e of [0, 1]) {
    const x = e ? L / 2 : -L / 2, cp = [], cu = [];
    const tri = (A, B, C) => { const T = e ? [A, C, B] : [A, B, C]; for (const q of T) { cp.push(x, q[1], q[0]); cu.push(q[0], q[1]); } };
    const inner = (i) => prof[n + nl + (n - i)];
    for (let i = 0; i < n; i++) { tri(prof[i], prof[i + 1], inner(i + 1)); tri(prof[i], inner(i + 1), inner(i)); }
    for (let k = 0; k < nl; k++) tri(prof[n], k < nl - 1 ? prof[n + 1 + k] : inner(n), k === 0 ? prof[n + 1] : prof[n + k]);
    for (let k = 0; k < nl; k++) { const base = n + nl + n + 1; tri(inner(0), k < nl - 1 ? prof[(base + k) % np] : prof[0], k === 0 ? prof[base % np] : prof[(base + k - 1) % np]); }
    const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3)); cg.setAttribute('uv', new THREE.Float32BufferAttribute(cu, 2));
    cg.computeVertexNormals(); caps.push(cg);
  }
  P.add(side, W.bambooFine, M(0, 0.002, 0), NC);
  for (const cg of caps) P.add(cg, W.bambooFine, M(0, 0.002, 0), NC);
}
/** 墨床: little zitan ink rest with a second ink stick laid across it. */
export function inkRest(P, W) {
  P.add(rboxMM(-0.04, 0.006, -0.018, 0.04, 0.014, 0.018, { r: 0.003, grain: 'x' }), W.zitan);
  for (const s of [-1, 1]) P.add(rboxMM(s * 0.034 - 0.006, 0, -0.018, s * 0.034 + 0.006, 0.006, 0.018, { r: 0.002 }), W.zitan);
  P.add(rbox(0.09, 0.012, 0.024, { r: 0.003, grain: 'x' }), W.inkStick, M(0.004, 0.0205, 0, 0, 0.06, 0));
  P.add(rbox(0.05, 0.0006, 0.016, { r: 0.0002 }), W.gilt, M(0.012, 0.0268, 0, 0, 0.06, 0), NC);   // gilded name band
}
/**
 * Open thread-bound book (線裝書) read at the desk: two page blocks of different thickness, pages curling up from the
 * gutter, soft paper covers beneath. Reader on the -Z side; text page texture W.openBook (u = 0 at the left page edge).
 */
export function openBook(P, W, o = {}) {
  const pw = o.pw ?? 0.16, pd = o.pd ?? 0.245, hL = o.hL ?? 0.006, hR = o.hR ?? 0.011;
  const cover = W.bookCover || W.paperSheet2;
  for (const s of [-1, 1]) P.add(rboxMM(s > 0 ? 0 : -pw - 0.004, 0, -pd / 2 - 0.003, s > 0 ? pw + 0.004 : 0, 0.0012, pd / 2 + 0.003, { r: 0.0006 }), cover, null, NC);
  // page surfaces: y(x) rises from the gutter, outer edge curls slightly
  const nx = 18, nz = 6;
  for (const s of [1, -1]) {                       // s = +1 the left page (+X for the reader), -1 the right page
    const hb = s > 0 ? hL : hR;
    const surf = (t) => hb * (0.35 + 0.65 * (1 - Math.exp(-t / 0.12))) + 0.006 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + 0.004 * Math.max(0, t - 0.85) / 0.15;
    const pos = [], uv = [], idx = [];
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const t = i / nx, z = -pd / 2 + (j / nz) * pd;
      const lift = 0.0015 * Math.sin(Math.PI * j / nz);      // page middle bows a touch
      pos.push(s * t * pw, 0.0012 + surf(t) + lift * t, z);
      uv.push(0.5 - s * 0.5 * t, j / nz);
    }
    const R = nx + 1;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = j * R + i, b = a + R; if (s > 0) idx.push(a, b, a + 1, b, b + 1, a + 1); else idx.push(a, a + 1, b, b, a + 1, b + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    P.add(g, W.openBook, null, NC);
    // page-block edges: head and tail (stacked page edges, cream) + fore-edge
    const yb = (t) => 0.0012 + surf(t);
    const edge = [];
    for (let i = 0; i <= nx; i++) { const t = i / nx; edge.push([s * t * pw, yb(t)]); }
    for (const zz of [-pd / 2, pd / 2]) {
      const ep = [], ei = [];
      edge.forEach(([x, y]) => { ep.push(x, 0.0012, zz, x, y, zz); });
      for (let i = 0; i < nx; i++) { const a = i * 2; if ((zz > 0) === (s > 0)) ei.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); else ei.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.Float32BufferAttribute(ep, 3)); eg.setIndex(ei); eg.computeVertexNormals();
      P.add(eg, W.paperSheet, null, NC);
    }
    P.add(rboxMM(s > 0 ? pw - 0.0008 : -pw, 0.0012, -pd / 2, s > 0 ? pw : -pw + 0.0008, yb(1), pd / 2, { r: 0 }), W.paperSheet, null, NC);
  }
  // silk thread stitching visible at the gutter
  for (let k = 0; k < 4; k++) P.add(cyl(0.0006, 0.0006, -0.004, 0.004, 4).rotateZ(Math.PI / 2), W.cord, M(0, 0.0012 + 0.35 * Math.min(hL, hR), -pd / 2 + 0.03 + k * (pd - 0.06) / 3), NC);
}
/**
 * 手卷 half unrolled on the 榻: the viewed part rolled at the right (+X), the unseen rest still on the 軸 (jade knobs)
 * at the left; the open length shows the landscape. Viewer on the +Z side; painting top toward -Z.
 */
export function handscroll(P, W, A, o = {}) {
  const Lo = o.open ?? 0.62, Hh = o.H ?? 0.28, rL = 0.024, rR = 0.015;
  const nx = 24;
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= 4; j++) for (let i = 0; i <= nx; i++) {
    const t = i / nx, x = -Lo / 2 + t * Lo, z = -Hh / 2 + (j / 4) * Hh;
    const y = 0.0012 + 0.012 * Math.pow(Math.max(0, 0.1 - t) / 0.1, 2) + 0.008 * Math.pow(Math.max(0, t - 0.92) / 0.08, 2) + 0.0015 * Math.sin(Math.PI * t * 3 + j);
    pos.push(x, y, z); uv.push(0.08 + t * 0.84, j / 4);
  }
  const R = nx + 1;
  for (let j = 0; j < 4; j++) for (let i = 0; i < nx; i++) { const a = j * R + i, b = a + R; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
  P.add(g, W.hengpi, null, NC);
  // brocade borders along both long edges
  for (const s of [-1, 1]) P.add(rboxMM(-Lo / 2, 0.0008, s * Hh / 2 - (s > 0 ? 0.012 : 0), Lo / 2, 0.0024, s * Hh / 2 + (s < 0 ? 0.012 : 0), { r: 0 }), W.scrollEdge, null, NC);
  // rolls: the 軸 (left, thick, jade knobs) and the viewed part (right, thinner) with its silk tie and jade clasp
  rolledScroll(P, W, A, Hh + 0.024, rL, M(-Lo / 2 - rL * 0.6, rL, 0, 0, Math.PI / 2, 0), 0);
  rolledScroll(P, W, A, Hh + 0.02, rR, M(Lo / 2 + rR * 0.6, rR, 0, 0, Math.PI / 2, 0), 1);
  P.add(tube([[Lo / 2 + rR, rR * 1.4, -0.05], [Lo / 2 + 0.06, 0.003, -0.02], [Lo / 2 + 0.13, 0.002, 0.03]], 0.0018, { radial: 4, segs: 10 }), W.cord, null, NC);
  P.add(rbox(0.024, 0.006, 0.012, { r: 0.002 }), W.jade, M(Lo / 2 + 0.135, 0.004, 0.035, 0, 0.4, 0), NC);
}
/** Folded robe (疊衣) lying on a chest: three soft layers with the collar edging showing at the front. */
export function foldedRobe(P, W, softBox, o = {}) {
  const w = o.w ?? 0.46, d = o.d ?? 0.3, t = 0.024;
  for (let i = 0; i < 3; i++) P.add(softBox(w - i * 0.012, t, d - i * 0.008, { r: t * 0.45, bulge: 0.1, wrinkle: 0.003, seed: 31 + i, nx: 20, ny: 3, nz: 12 }), W.robe, M(0, t / 2 + i * t * 0.92, 0, 0, (i - 1) * 0.02, 0));
  for (let i = 0; i < 2; i++) P.add(tube([[-w / 2 + 0.02, (i + 1) * t * 0.92, d / 2 - t * 0.4], [w / 2 - 0.02, (i + 1) * t * 0.92 + 0.002, d / 2 - t * 0.4]], t * 0.5, { radial: 10, segs: 4, caps: true }), W.robe);
  // dark collar band with the white 護領 showing along the front of the top fold (sits just above the soft top)
  const yt = t / 2 + 2 * t * 0.92 + t / 2 + 0.0015;
  P.add(rboxMM(-w / 2 + 0.03, yt - 0.006, d / 2 - 0.055, w / 2 - 0.12, yt + 0.0012, d / 2 - 0.02, { r: 0.0015 }), W.robeTrim, null, NC);
  P.add(rboxMM(-w / 2 + 0.03, yt - 0.006, d / 2 - 0.024, w / 2 - 0.12, yt + 0.0016, d / 2 - 0.008, { r: 0.0015 }), W.robeCollar, null, NC);
}
/** 妝奩: open lacquered toilet box: lid hinged back, inner tray with combs, hairpins, a string of pearls, rouge. */
export function vanityBox(P, W, o = {}) {
  const w = o.w ?? 0.2, d = o.d ?? 0.15, h = o.h ?? 0.085, t = 0.007, m = W.lacRed;
  P.add(rboxMM(-w / 2, 0, -d / 2, w / 2, 0.01, d / 2, { r: 0.003 }), m);
  for (const s of [-1, 1]) {
    P.add(rboxMM(-w / 2, 0.01, s * d / 2 - (s > 0 ? t : 0), w / 2, h, s * d / 2 + (s < 0 ? t : 0), { r: 0.002, grain: 'x' }), m);
    P.add(rboxMM(s * w / 2 - (s > 0 ? t : 0), 0.01, -d / 2 + t, s * w / 2 + (s < 0 ? t : 0), h, d / 2 - t, { r: 0.002, grain: 'z' }), m);
  }
  P.add(rboxMM(-w / 2 + t, h - 0.03, -d / 2 + t, w / 2 - t, h - 0.026, d / 2 - t, { r: 0.001 }), W.lacBlack);   // inner tray floor
  P.add(rboxMM(-0.004, h - 0.03, -d / 2 + t, 0.004, h - 0.012, d / 2 - t, { r: 0.001 }), W.lacBlack);          // divider
  // lid: hinged on the back edge, opened ~105 degrees, leaning back
  const L = P.sub(M(0, h, -d / 2, -Math.PI * 0.58, 0, 0));
  L.add(rboxMM(-w / 2 - 0.002, 0, 0, w / 2 + 0.002, 0.012, d + 0.002, { r: 0.003, grain: 'x' }), m);
  L.add(rboxMM(-w / 2 + 0.01, 0.012, 0.01, w / 2 - 0.01, 0.0135, d - 0.01, { r: 0.001 }), W.lacBlack);
  for (const s of [-1, 1]) P.add(rboxMM(s * 0.05 - 0.012, h - 0.004, -d / 2 - 0.0025, s * 0.05 + 0.012, h + 0.006, -d / 2 + 0.0005, { r: 0.001 }), W.brass, null, NC);
  P.add(rboxMM(-0.016, h - 0.03, d / 2, 0.016, h - 0.006, d / 2 + 0.002, { r: 0.001 }), W.brass, null, NC);       // front lock plate
  // contents
  const y = h - 0.026;
  const combG = []; for (let i = 0; i <= 12; i++) { const a = Math.PI * i / 12; combG.push([Math.cos(a) * 0.035, Math.sin(a) * 0.018]); } combG.push([-0.035, -0.006], [0.035, -0.006]);
  P.add(extrude(combG.slice().reverse(), 0.005, { grain: 'x' }), W.hornComb, M(-0.05, y + 0.004, 0.02, -Math.PI / 2 + 0.25, 0.3, 0), NC);
  P.add(extrude(combG.slice().reverse(), 0.004, { grain: 'x' }), W.zisha, M(-0.055, y + 0.012, -0.03, -Math.PI / 2 + 0.3, -0.2, 0), NC);
  for (const [x, z, ry, mm] of [[0.05, -0.04, 0.2, W.goldPin], [0.045, 0.0, -0.1, W.silverPin], [0.06, 0.04, 0.35, W.goldPin]]) {
    P.add(cyl(0.0012, 0.0016, 0, 0.12, 5).rotateZ(-Math.PI / 2), mm, M(x - 0.06, y + 0.003, z, 0, ry, 0), NC);
    P.add(new THREE.SphereGeometry(0.005, 8, 6), mm === W.silverPin ? W.jade : mm, M(x - 0.06 + Math.cos(ry) * 0.122, y + 0.004, z - Math.sin(ry) * 0.122), NC);
  }
  for (let k = 0; k < 22; k++) { const a = k / 22 * Math.PI * 1.7; P.add(new THREE.SphereGeometry(0.0032, 6, 4), W.pearl, M(0.04 + Math.cos(a) * 0.022, y + 0.0032, Math.sin(a) * 0.022 + 0.035), NC); }
  P.add(lathe([[0.0001, 0], [0.014, 0], [0.016, 0.004], [0.016, 0.009], [0.013, 0.009], [0.012, 0.003], [0.0001, 0.003]], 18), W.white, M(-0.02, 0, d / 2 + 0.05));
  P.add(lathe([[0.0001, 0.003], [0.012, 0.003], [0.0001, 0.006]], 16), W.rouge, M(-0.02, 0, d / 2 + 0.05), NC);
}

/** 如意: zitan scepter lying on its side: S-curved shaft, lingzhi-cloud head set with a jade plaque, small end plaque. */
export function ruyi(P, W, L = 0.36) {
  const pts = []; for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push([-L / 2 + t * L * 0.86, 0.008 + 0.012 * Math.sin(Math.PI * t) * (1 - t), 0.018 * Math.sin(Math.PI * 1.6 * t)]); }
  P.add(sweep(pts, rrectProfile(0.016, 0.009, 0.004, 2), { step: 0.02, scale: (t) => [1 - 0.25 * Math.sin(Math.PI * t), 1] }), W.zitan);
  // lingzhi head: three-lobed cloud, extruded and laid nearly flat, tilted up at the end
  const sh = new THREE.Shape();
  sh.moveTo(0, -0.012); sh.quadraticCurveTo(0.018, -0.036, 0.04, -0.03); sh.quadraticCurveTo(0.062, -0.022, 0.058, 0.0);
  sh.quadraticCurveTo(0.066, 0.024, 0.044, 0.032); sh.quadraticCurveTo(0.03, 0.044, 0.016, 0.03); sh.quadraticCurveTo(0.006, 0.02, 0, 0.012);
  sh.quadraticCurveTo(-0.006, 0.0, 0, -0.012);
  const hx = -L / 2 + L * 0.86;
  P.add(extrude(sh, 0.012, { bevel: 0.003, bevelSegments: 2, grain: 'x' }), W.zitan, M(hx, 0.012, pts[8][2], -Math.PI / 2 + 0.12, 0, 0));
  P.add(cyl(0.013, 0.013, 0, 0.003, 18), W.jade, M(hx + 0.03, 0.019, pts[8][2] + 0.002, 0.12, 0, 0), NC);
  // end plaque + silk tassel
  P.add(cyl(0.011, 0.011, 0, 0.004, 14).rotateX(Math.PI / 2), W.jade, M(-L / 2 + 0.002, 0.01, 0, 0, Math.PI / 2, 0), NC);
  P.add(tube([[-L / 2 - 0.004, 0.008, 0], [-L / 2 - 0.03, 0.003, 0.02], [-L / 2 - 0.07, 0.002, 0.03]], 0.0016, { radial: 4, segs: 8 }), W.tasselRed, null, NC);
  P.add(lathe([[0.0001, 0], [0.004, -0.003], [0.007, -0.06], [0.0001, -0.063]], 6), W.tasselRed, M(-L / 2 - 0.07, 0.004, 0.03, 0, 0, Math.PI / 2 - 0.1), NC);
}

/** 字纸篓: woven bamboo waste-paper basket with crumpled practice sheets (one fallen beside it). */
export function wasteBasket(P, W, o = {}) {
  const R = o.R ?? 0.13, H = o.H ?? 0.3; const r = rng(o.seed ?? 31);
  P.add(lathe([[0.0001, 0.004], [R * 0.86, 0.004], [R * 0.9, 0.02], [R, H - 0.02], [R * 1.02, H], [R * 0.97, H], [R * 0.87, 0.024], [0.0001, 0.024]], 40, { uvMode: 'unit' }).scale(1, 1, 0.97), W.cane);
  P.add(new THREE.TorusGeometry(R * 1.01, 0.006, 6, 40).rotateX(Math.PI / 2), W.bambooFine, M(0, H, 0), NC);
  P.add(new THREE.TorusGeometry(R * 0.88, 0.005, 6, 40).rotateX(Math.PI / 2), W.bambooFine, M(0, 0.012, 0), NC);
  // crumpled sheets: many small creased facets (ridged multi-octave displacement), not a few big ones
  const ball = (x, y, z, s, k) => {
    let g = new THREE.IcosahedronGeometry(s, 4); g.deleteAttribute('normal'); g.deleteAttribute('uv'); g = mergeVertices(g, 1e-6);
    const p = g.attributes.position; const f = (u) => 1 - Math.abs(Math.sin(u));
    for (let i = 0; i < p.count; i++) { const a = p.getX(i) / s, b = p.getY(i) / s, c = p.getZ(i) / s;
      const n = 0.8 + 0.16 * f(a * 3.1 + b * 2.3 + k) + 0.12 * f(b * 5.7 - c * 4.1 + k * 2) + 0.07 * f(c * 11 + a * 9 - k) - 0.1 * Math.abs(Math.sin(a * 2 + c * 1.5 + k));
      const cr = 0.05 * f(a * 17.3 - b * 13.1 + c * 7.7 + k * 3) ** 6 + 0.035 * f(b * 23.9 + c * 19.3 - k) ** 6;   // r3b: sharp paper creases
      p.setXYZ(i, p.getX(i) * (n + cr), p.getY(i) * (n + cr) * 0.82, p.getZ(i) * (n + cr)); }
    g.computeVertexNormals();
    // r3b: crumpled failed practice sheets (the practice atlas, inked fragments showing), not white cotton
    const u0 = (k % 2) * 0.5 + 0.25, v0 = 0.3 + 0.4 * ((k * 0.37) % 1);
    const uv = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { uv[i * 2] = u0 + p.getX(i) / s * 0.2; uv[i * 2 + 1] = v0 + p.getZ(i) / s * 0.25 + p.getY(i) / s * 0.08; } g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    P.add(g, W.practice || (k % 2 ? W.paperSheet : W.paperSheet2), M(x, y, z, r() * 3, r() * 3, r() * 3), NC);
  };
  for (let k = 0; k < 6; k++) { const a = r() * TAU, d = r() * R * 0.55; ball(Math.cos(a) * d, H - 0.03 + r() * 0.04, Math.sin(a) * d, 0.035 + r() * 0.015, k); }
  if (o.fallen !== false) ball(R + 0.09, 0.028, 0.05, 0.034, 9);
}
/** 渣斗 (slop jar kept by the bed): small body, wide flaring dish mouth; blue-and-white porcelain. */
export function zhadou(P, W, s = 1) {
  const prof = [[0.0001, 0], [0.04, 0], [0.042, 0.004], [0.039, 0.008], [0.05, 0.03], [0.056, 0.055], [0.05, 0.075], [0.036, 0.085], [0.034, 0.09], [0.06, 0.11], [0.085, 0.13], [0.088, 0.134], [0.084, 0.135], [0.057, 0.115], [0.03, 0.098], [0.0001, 0.094]];
  P.add(lathe(prof.map(([a, b]) => [a * s, b * s]), 40, { uvMode: 'unit' }), W.bwJar);
}
