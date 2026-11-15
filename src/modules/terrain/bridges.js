// terrain/bridges.js — 曲桥 zigzag granite slab bridge on capped stone piers (墩) with a low worn rail on the
// open-pond side only, and the 平桥 granite slab bridge across the NE inlet on abutments set into the banks
// (the bank is regraded around them before the terrain is built, wing boulders retain the soil).
import * as THREE from 'three';
import { addStone, blobOutline } from './geom.js';
import { tintGranite } from './stone.js';
import { smoothstep, distToPolyline } from '../../core/util.js';

const lineX = (p, d, q, e) => { // intersection of p + t d and q + s e
  const den = d[0] * e[1] - d[1] * e[0];
  if (Math.abs(den) < 1e-6) return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / den;
  return [p[0] + d[0] * t, p[1] + d[1] * t];
};

/** mitred left/right edge points of a polyline ribbon of half width hw */
function mitre(pts, hw) {
  const n = pts.length, L = [], R = [], dirs = [];
  for (let i = 0; i < n - 1; i++) { const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1], l = Math.hypot(dx, dz); dirs.push([dx / l, dz / l]); }
  for (let i = 0; i < n; i++) {
    const dA = dirs[Math.max(0, i - 1)], dB = dirs[Math.min(n - 2, i)];
    const nA = [-dA[1], dA[0]], nB = [-dB[1], dB[0]];
    if (i === 0 || i === n - 1) { const nn = i === 0 ? nB : nA; L.push([pts[i][0] + nn[0] * hw, pts[i][1] + nn[1] * hw]); R.push([pts[i][0] - nn[0] * hw, pts[i][1] - nn[1] * hw]); continue; }
    L.push(lineX([pts[i][0] + nA[0] * hw, pts[i][1] + nA[1] * hw], dA, [pts[i][0] + nB[0] * hw, pts[i][1] + nB[1] * hw], dB));
    R.push(lineX([pts[i][0] - nA[0] * hw, pts[i][1] - nA[1] * hw], dA, [pts[i][0] - nB[0] * hw, pts[i][1] - nB[1] * hw], dB));
  }
  return { L, R, dirs };
}
const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** oriented box obstacle (collision proxy) */
function obstacleBox(ctx, cx, cy, cz, sx, sy, sz, yaw) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  g.rotateY(yaw); g.translate(cx, cy, cz);
  ctx.collision.addObstacle(new THREE.Mesh(g));
}

function block(mb, r, poly, top, bottom, o = {}) {
  addStone(o.mb || mb.granite, { poly, top: { y: top, gx: o.gx || 0, gz: o.gz || 0 }, bottom, bevel: o.bevel ?? (0.002 + 0.006 * r()), segs: o.segs ?? 2, round: o.round ?? 0.006,
    chip: o.chip ?? (0.3 + 0.4 * r()), chipSize: o.chipSize ?? (0.012 + 0.012 * r()),
    color: (o.tint || tintGranite)(r).map((v) => v * (o.dark ?? 1)), edgeDark: o.edgeDark ?? 0.85, footDark: 0.6, uvRot: o.uvRot ?? 0, uvOff: [r() * 20, r() * 20], rand: r(),
    topNoise: o.noise ?? 0.002, topFreq: o.freq ?? 3.5, dome: o.dome ?? 0, sideJag: o.jag ?? 0,
    sideJoints: o.joints ?? true, exFn: o.exFn });   // r3b: dirt / moss in the vertical joints; walked deck (exFn)
}
/** r3b: walked line along a bridge deck (aStone2.y): worn smooth, polished, clean of lichen */
const walkEx = (B, k = 0.85) => (x, z) => [9, k * Math.exp(-((distToPolyline(x, z, B.path) / (0.32 * B.width)) ** 2)), 0];
const rectAt = (c, d, along, across) => { // centre, unit dir (along), half sizes
  const n = [-d[1], d[0]];
  return [
    [c[0] - d[0] * along - n[0] * across, c[1] - d[1] * along - n[1] * across],
    [c[0] + d[0] * along - n[0] * across, c[1] + d[1] * along - n[1] * across],
    [c[0] + d[0] * along + n[0] * across, c[1] + d[1] * along + n[1] * across],
    [c[0] - d[0] * along + n[0] * across, c[1] - d[1] * along + n[1] * across],
  ];
};

/** continuous invisible walkable deck (slab joints over water would otherwise let the walker's ray fall through) */
function deckProxy(ctx, quads, y) {
  const pos = [];
  for (const q of quads) {
    const [a, b, c, d] = q;
    pos.push(a[0], y, a[1], b[0], y, b[1], c[0], y, c[1], a[0], y, a[1], c[0], y, c[1], d[0], y, d[1]);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  ctx.collision.addWalkable(new THREE.Mesh(g));
}

// ---------------------------------------------------------------- plan (before the terrain mesh)
const INLET = { slab: 0.2, abutLen: 0.62 };
/** Abutment geometry of the 平桥 and a terrain adjuster that beds them into the banks. */
export function prepareBridges(L) {
  const B = L.BRIDGES.inlet;
  const a = B.path[0], b = B.path[1];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], n = [-d[1], d[0]];
  const hw = B.width / 2;
  // the water edge along the bridge line
  let t0 = 0, t1 = 1;
  for (let t = 0; t <= 0.5; t += 0.005) { const p = lerp2(a, b, t); if (L.shoreDistance(p[0], p[1]) > 0.0) t0 = t; }
  for (let t = 1; t >= 0.5; t -= 0.005) { const p = lerp2(a, b, t); if (L.shoreDistance(p[0], p[1]) > 0.0) t1 = t; }
  const abTop = B.deckY - INLET.slab;
  const ends = [{ t: t0, dir: -1 }, { t: t1, dir: 1 }];
  const x0 = Math.min(a[0], b[0]) - 2, x1 = Math.max(a[0], b[0]) + 2, z0 = Math.min(a[1], b[1]) - 2, z1 = Math.max(a[1], b[1]) + 2;
  const adjust = (x, z, h) => {
    if (x < x0 || x > x1 || z < z0 || z > z1) return h;
    const rx = x - a[0], rz = z - a[1];
    const t = (rx * d[0] + rz * d[1]) / len, u = rx * n[0] + rz * n[1], au = Math.abs(u);
    let out = h;
    for (const e of ends) {
      const tt = (t - e.t) * e.dir * len;                  // metres inland of the abutment face
      if (tt < -0.9 || tt > 1.8 || au > hw + 1.3) continue;
      // bank soil heaped around the abutment up to just under its top course, sloping away
      const across = 1 - smoothstep(hw + 0.3, hw + 1.25, au);
      const inland = smoothstep(-0.55, 0.05, tt) * (1 - smoothstep(0.9, 1.7, tt));
      const target = abTop - 0.05 - 0.12 * smoothstep(0.25, 1.2, au - hw) - 0.22 * (1 - smoothstep(-0.5, 0.1, tt));
      const w = across * inland;
      if (target > out) out = out + (target - out) * w;
      // keep the water in front of the face open (the face rises straight out of the water)
      if (tt < 0 && au < hw + 0.12) out = Math.min(out, h + (Math.min(h, L.WATER_Y - 0.25) - h) * smoothstep(0.0, 0.25, -tt));
    }
    return out;
  };
  return { adjust, inlet: { a, b, len, d, n, hw, t0, t1, abTop } };
}

export function buildBridges(ctx, { rand, mb, gh }, prep) {
  const L = ctx.layout;
  zigzag(ctx, L.BRIDGES.zigzag, rand('zigzag'), mb, gh);
  flatBridge(ctx, L.BRIDGES.inlet, rand('inlet'), mb, gh, prep.inlet);
}

// ---------------------------------------------------------------- 曲桥
function zigzag(ctx, B, r, mb, gh) {
  const pts = B.path, hw = B.width / 2, top = B.deckY;
  const { L: Le, R: Re, dirs } = mitre(pts, hw);
  deckProxy(ctx, dirs.map((_, i) => [Le[i], Le[i + 1], Re[i + 1], Re[i]]), top - 0.004);
  const runLen = dirs.map((_, i) => Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]));
  // long runs are laid in two slab lengths (joint over a pier at an irregular point)
  const cutAt = runLen.map((l) => (l > 2.3 ? 0.42 + r() * 0.16 : null));
  // deck: each run = 2 granite slabs (18-22 cm) side by side, mitred at the turns, slightly irregular
  for (let i = 0; i < pts.length - 1; i++) {
    const split = 0.44 + r() * 0.12;
    const segsAlong = cutAt[i] ? [[0, cutAt[i]], [cutAt[i], 1]] : [[0, 1]];
    for (const [f0, f1] of [[0, split], [split, 1]]) {
      for (const [g0, g1] of segsAlong) {
        const P = (fa, fb) => lerp2(lerp2(Le[i], Le[i + 1], fa), lerp2(Re[i], Re[i + 1], fa), fb);
        // mitre ends follow the edge lines; interior joints are square
        const a0 = g0 === 0 ? lerp2(Le[i], Re[i], f0) : P(g0, f0), a1 = g1 === 1 ? lerp2(Le[i + 1], Re[i + 1], f0) : P(g1, f0);
        const b0 = g0 === 0 ? lerp2(Le[i], Re[i], f1) : P(g0, f1), b1 = g1 === 1 ? lerp2(Le[i + 1], Re[i + 1], f1) : P(g1, f1);
        const d = dirs[i], n = [-d[1], d[0]];
        const gA = 0.003 + r() * 0.008, gB = 0.003 + r() * 0.008, gs = 0.004;
        const sh = (p, sa, sn) => [p[0] + d[0] * sa + n[0] * sn, p[1] + d[1] * sa + n[1] * sn];
        const poly = [sh(a0, gA, -gs), sh(a1, -gB, -gs), sh(b1, -gB, gs), sh(b0, gA, gs)];
        const thick = 0.18 + r() * 0.04;
        block(mb, r, poly, top + (r() - 0.5) * 0.008, top - thick, { bevel: 0.003 + r() * 0.006, noise: 0.0028, uvRot: Math.atan2(d[1], d[0]),
          gx: (r() - 0.5) * 0.006, gz: (r() - 0.5) * 0.006, dome: -0.002 - r() * 0.003, freq: 2.5, exFn: walkEx(B) });
      }
    }
  }
  // piers 墩: a cap stone (帽石) under the slab ends on two or three battered courses from the pond floor
  const piers = [];
  for (let i = 1; i < pts.length - 1; i++) {
    const dA = dirs[i - 1], dB = dirs[i];
    let bx = dA[0] + dB[0], bz = dA[1] + dB[1]; const bl = Math.hypot(bx, bz) || 1; bx /= bl; bz /= bl;   // bisector (along)
    const half = Math.acos(Math.max(-1, Math.min(1, dA[0] * dB[0] + dA[1] * dB[1]))) / 2;
    piers.push({ c: pts[i], d: [bx, bz], across: Math.min(hw - 0.06, (hw - 0.1) / Math.max(0.5, Math.cos(half))), along: 0.24 });
  }
  for (let i = 0; i < pts.length - 1; i++) if (cutAt[i]) piers.push({ c: lerp2(pts[i], pts[i + 1], cutAt[i]), d: dirs[i], across: hw - 0.1, along: 0.19 });
  for (const p of piers) {
    const floor = Math.min(gh(p.c[0], p.c[1]), -0.9);
    const capTop = top - 0.222;
    block(mb, r, rectAt(p.c, p.d, p.along + 0.025, p.across + 0.02), capTop, capTop - 0.14, { bevel: 0.006, dark: 0.9, noise: 0.003, round: 0.012 });
    let y = capTop - 0.14, k = 0;
    while (y > floor - 0.1 && k < 5) {
      const h = 0.24 + r() * 0.1;
      const grow = 0.015 * k;
      const poly = rectAt(p.c, p.d, p.along + grow + (r() - 0.5) * 0.02, p.across - 0.03 + grow + (r() - 0.5) * 0.02);
      block(mb, r, poly, y - 0.003, y - h, { bevel: 0.008, dark: 0.86 - 0.04 * k, noise: 0.004, jag: 0.008 });
      y -= h; k++;
    }
  }
  // end sills bedded into the bank under each landing
  for (const end of [0, pts.length - 1]) {
    const d = dirs[end === 0 ? 0 : dirs.length - 1];
    const c = end === 0 ? lerp2(pts[0], pts[1], 0.07) : lerp2(pts[end], pts[end - 1], 0.07);
    block(mb, r, rectAt(c, d, 0.3, hw + 0.12), top - 0.2, top - 0.6, { bevel: 0.008, dark: 0.88 });
  }
  // low worn rail on the open-pond (east) side only: posts with rounded caps, a round-topped bar between them
  const railH = 0.42, postW = 0.115;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = dirs[i], n = [-d[1], d[0]];
    const E0 = Le[i], E1 = Le[i + 1];
    const inward = [-n[0], -n[1]], off = 0.085;
    const p0 = [E0[0] + inward[0] * off, E0[1] + inward[1] * off], p1 = [E1[0] + inward[0] * off, E1[1] + inward[1] * off];
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const nPosts = Math.max(2, Math.round(len / 1.05) + 1);
    const posts = [];
    // r3b: hand-set posts — a few mm off the line, slightly turned, uneven heights
    for (let k = 0; k < nPosts; k++) { const c = lerp2(p0, p1, k / (nPosts - 1)), j = (r() - 0.5) * 0.012, jt = (r() - 0.5) * 0.012; posts.push([c[0] + n[0] * j + d[0] * jt, c[1] + n[1] * j + d[1] * jt]); }
    posts.forEach((c, k) => {
      if (i > 0 && k === 0) return;   // shared with the previous run
      const h = railH + (r() - 0.5) * 0.028;
      const ya = (r() - 0.5) * 0.07, dr = [d[0] * Math.cos(ya) - d[1] * Math.sin(ya), d[0] * Math.sin(ya) + d[1] * Math.cos(ya)];
      block(mb, r, rectAt(c, dr, postW / 2, postW / 2), top + h, top - 0.03, { bevel: 0.03, round: 0.012, dome: 0.012, noise: 0.003, edgeDark: 0.9,
        gx: (r() - 0.5) * 0.04, gz: (r() - 0.5) * 0.04 });
    });
    for (let k = 0; k < nPosts - 1; k++) {
      const a = posts[k], b = posts[k + 1];
      const sl = Math.hypot(b[0] - a[0], b[1] - a[1]) - postW + 0.03;
      if (sl < 0.1) continue;
      const mid = lerp2(a, b, 0.5), barTop = top + railH - 0.075 + (r() - 0.5) * 0.012;
      // bars not quite level (one end settled a few mm), hand-worn on the top
      const tl = (r() - 0.5) * 0.012;
      block(mb, r, rectAt(mid, d, sl / 2, 0.042), barTop, barTop - 0.085, { bevel: 0.034, segs: 3, round: 0.01, dome: 0.004, noise: 0.002, uvRot: Math.atan2(d[1], d[0]), edgeDark: 0.92,
        gx: d[0] * tl, gz: d[1] * tl, exFn: () => [9, 0.35, 0] });
    }
    const mid = lerp2(p0, p1, 0.5);
    obstacleBox(ctx, mid[0], top + 0.5, mid[1], len + 0.08, 0.9, 0.13, -Math.atan2(d[1], d[0]));
  }
}

// ---------------------------------------------------------------- 平桥
function flatBridge(ctx, B, r, mb, gh, I) {
  const L = ctx.layout;
  const { a, len, d, n, hw, t0, t1, abTop } = I;
  const top = B.deckY;
  const P = (t, u) => [a[0] + d[0] * len * t + n[0] * u, a[1] + d[1] * len * t + n[1] * u];
  const bear = 0.3 / len;
  const sA = t0 - bear, sB = t1 + bear;
  deckProxy(ctx, [[P(-0.02, -hw), P(1.02, -hw), P(1.02, hw), P(-0.02, hw)]], top - 0.004);
  // two long slabs side by side spanning abutment to abutment
  const split = (r() - 0.5) * 0.08;
  for (const [u0, u1] of [[-hw, split], [split, hw]]) {
    const e0 = (r() - 0.5) * 0.02 / len, e1 = (r() - 0.5) * 0.02 / len;
    const poly = [P(sA + e0, u0 + 0.004), P(sB + e1, u0 + 0.004), P(sB + e1, u1 - 0.004), P(sA + e0, u1 - 0.004)];
    block(mb, r, poly, top + (r() - 0.5) * 0.006, top - INLET.slab, { bevel: 0.004, noise: 0.003, uvRot: Math.atan2(d[1], d[0]), dome: -0.003, freq: 2.5, exFn: walkEx(B, 0.7) });
  }
  // abutments: face at the water edge, running 0.6 m back into the bank; three battered courses
  for (const [t, dir] of [[t0, -1], [t1, 1]]) {
    const fl = INLET.abutLen / len;
    const c = P(t + dir * fl * 0.5, 0);
    let y = abTop, k = 0;
    while (k < 3) {
      const h = 0.25 + r() * 0.06;
      const grow = 0.035 * k;
      const cc = P(t + dir * (fl * 0.5 - grow / len), 0);
      block(mb, r, rectAt(k ? cc : c, d, INLET.abutLen / 2 + grow, hw + 0.16 + 0.025 * k), y - 0.002, y - h, { bevel: 0.008, dark: 0.9 - 0.05 * k, noise: 0.004, jag: 0.01 });
      y -= h; k++;
    }
    // wing boulders retaining the bank either side of the face
    for (const side of [-1, 1]) {
      const nW = 1 + Math.floor(r() * 2);
      for (let k = 0; k < nW; k++) {
        const u = side * (hw + 0.3 + 0.22 * k + 0.1 * r());
        const tt = t + dir * (-0.08 + 0.22 * k + 0.12 * r()) / len;
        const [cx, cz] = P(tt, u);
        const rx = 0.2 + 0.14 * r(), rz = 0.17 + 0.12 * r();
        const g = gh(cx, cz);
        const topY = Math.max(L.WATER_Y + 0.12, Math.min(abTop - 0.02, g + 0.12 + 0.1 * r()));
        // rough-dressed granite wing blocks stepping down the bank
        addStone(mb.granite, { poly: blobOutline(cx, cz, rx, rz, Math.atan2(d[1], d[0]) + (r() - 0.5) * 0.5, r, 12, 0.12), top: { y: topY, gx: (r() - 0.5) * 0.12, gz: (r() - 0.5) * 0.12 },
          bottom: Math.min(g, L.WATER_Y) - 0.35, bevel: 0.025 + 0.02 * r(), segs: 2, color: tintGranite(r).map((v) => v * 0.85), edgeDark: 0.82, footDark: 0.5,
          uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), dome: 0.01 + 0.02 * r(), topNoise: 0.01, topFreq: 3.5, sideJag: 0.03 });
      }
    }
  }
  // landings: granite slabs from the abutments to the path ends
  const landing = (tA, tB) => {
    if (tB - tA < 0.02) return;
    const pts = [P(tA, -hw - 0.04), P(tB, -hw - 0.04), P(tB, hw + 0.04), P(tA, hw + 0.04)];
    const gy = Math.max(gh(...P((tA + tB) / 2, 0)), -0.25);
    block(mb, r, pts, top - 0.004, Math.min(gy - 0.15, top - 0.3), { bevel: 0.005, noise: 0.003, uvRot: Math.atan2(d[1], d[0]), dome: -0.002 });
  };
  landing(-0.02, sA - 0.002 / len);
  landing(sB + 0.002 / len, 1.02);
  // link to the north-shore path end (12.4,-7.2): two natural slabs stepping onto the landing
  const pe = L.PATHS.find((p) => p.id === 'northShore').pts.slice(-1)[0];
  const q = P(-0.02, 0);
  for (let k = 0; k < 2; k++) {
    const f = 0.3 + 0.42 * k;
    const cx = q[0] + (pe[0] - q[0]) * f, cz = q[1] + (pe[1] - q[1]) * f;
    const ang = Math.atan2(pe[1] - q[1], pe[0] - q[0]) + Math.PI / 2 + (r() - 0.5) * 0.3;
    const poly = blobOutline(cx, cz, 0.5 + 0.08 * r(), 0.24 + 0.05 * r(), ang, r, 18, 0.12);
    const g = gh(cx, cz);
    block(mb, r, poly, Math.max(g + 0.03, top - 0.02 - 0.03 * k), g - 0.12, { mb: mb.blue, bevel: 0.006, noise: 0.004, dome: 0.003, jag: 0.02 });
  }
}
