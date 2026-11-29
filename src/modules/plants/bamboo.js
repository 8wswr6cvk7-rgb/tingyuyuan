// plants/bamboo.js — 淡竹 / 紫竹 groves: noded culms with sheath scars and supranodal ridges, paired
// branches at upper nodes, layered drooping leaf sprays, a few new culms still in their sheaths, shoots.
import * as THREE from 'three';
import {
  Geo, GeoBig, V, leafStrip, trueLeaf, leafLow, tube, scatter, distToPolyline, polyBounds, polyArea, pointInPolygon, distToPolygonEdge,
  clamp, lerp, smoothstep, rotAxis, dirYawElev,
} from './lib.js';
import { makeAtlas, paintLeaf, twig, rgb, jit, leafPath } from './tex.js';
import { rng, hashString } from '../../core/util.js';
import { plantMaterial } from './mat.js';

// ============================================================================ textures
function inTile(c, h, x, y, w, hh, fn) {
  for (const g of [c, h]) { g.save(); g.beginPath(); g.rect(x, y, w, hh); g.clip(); }
  fn(); c.restore(); h.restore();
}
const dirToAng = (dx, dy) => Math.atan2(-dx, dy);   // paintLeaf rotation for a desired canvas direction

const LEAF_GREENS = [[42, 68, 26], [50, 76, 29], [38, 62, 25], [56, 82, 32], [46, 74, 30]];

export function bambooLeafSpec(r, scale = 1, opts = {}) {
  const L = (118 + r() * 58) * scale, W = (7.5 + r() * 3.2) * scale;
  let c0 = LEAF_GREENS[Math.floor(r() * LEAF_GREENS.length)];
  if (r() < 0.12) c0 = [78, 106, 42];              // young leaf
  if (opts.dead || r() < 0.015) c0 = [104, 106, 56]; // yellowing (r5: rarer, duller)
  if (opts.dead) c0 = [150 + r() * 25, 128 + r() * 20, 70 + r() * 15];
  const c1 = [c0[0] + 8, c0[1] + 10, c0[2] + 2];
  return {
    L, hw: (t) => W * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.55)), 0.72),
    c0: jit(c0, r, 5), c1,
    mid: { w: 1.7 * scale, col: [150, 162, 92], a: 0.45, h: 166 },
    parallel: { n: 5, w: 0.6 * scale, col: [115, 140, 70], a: 0.16, h: 126 },
    mottle: { n: 3, a: 0.1 },
    tipBrown: (opts.dead ? null : (r() < 0.1 ? { len: 0.06 + r() * 0.14, col: [128, 112, 72], a: 0.95 } : null)),
    brown: r() < 0.08 ? { a: 0.45, w: 1.5 * scale, col: [122, 106, 66] } : null,
    drops: { n: Math.floor(r() * 3), r: 2.4 * scale },
    petiole: { len: 6 * scale, w: 2.2 * scale, col: [112, 110, 56] },
    hgt: 150,
  };
}

/** A bamboo spray (twig + leaf fans) in a tile; base of the twig at the tile's top-centre. */
function paintSpray(c, h, x0, y0, S, Sh, r, opts = {}) {
  const cx = x0 + S * 0.5 + (r() - 0.5) * 24, cy = y0 + 3;
  const ex = x0 + S * (0.5 + (r() - 0.5) * 0.3), ey = y0 + Sh * (0.6 + r() * 0.12);
  const kx = lerp(cx, ex, 0.5) + (r() - 0.5) * S * 0.18, ky = lerp(cy, ey, 0.45);
  const bez = (t) => [(1 - t) * (1 - t) * cx + 2 * (1 - t) * t * kx + t * t * ex, (1 - t) * (1 - t) * cy + 2 * (1 - t) * t * ky + t * t * ey];
  const dbez = (t) => { const a = bez(Math.max(0, t - 0.02)), b = bez(Math.min(1, t + 0.02)); const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  const pts = []; for (let i = 0; i <= 10; i++) pts.push(bez(i / 10));
  const sc = opts.scale || 1;
  twig(c, h, pts, 4.2 * sc, 2.0 * sc, opts.dead ? [140, 120, 70] : [116, 110, 60]);
  const clusters = [{ p: bez(1), d: dbez(1), n: 4 + Math.floor(r() * 3), end: true }];
  const nSide = opts.nSide ?? (4 + Math.floor(r() * 3));
  for (let j = 0; j < nSide; j++) {
    const t = 0.14 + (j / Math.max(1, nSide)) * 0.7 + r() * 0.06;
    const p = bez(t), d = dbez(t), side = j % 2 ? 1 : -1;
    const a = side * (0.55 + r() * 0.5);
    const dd = [d[0] * Math.cos(a) - d[1] * Math.sin(a), d[0] * Math.sin(a) + d[1] * Math.cos(a)];
    const len = (S * 0.08 + r() * S * 0.14);
    const tip = [p[0] + dd[0] * len, p[1] + dd[1] * len];
    twig(c, h, [p, [lerp(p[0], tip[0], 0.5) + dd[1] * 6, lerp(p[1], tip[1], 0.5)], tip], 2.6 * sc, 1.4 * sc, opts.dead ? [140, 120, 70] : [116, 110, 60]);
    clusters.push({ p: tip, d: dd, n: 3 + Math.floor(r() * 3) });
  }
  // paint side clusters first, end cluster last (on top)
  for (const cl of clusters.reverse()) {
    const base = Math.atan2(cl.d[1], cl.d[0]);
    const spread = 0.38 + r() * 0.2;
    for (let k = 0; k < cl.n; k++) {
      const a = base + (k - (cl.n - 1) / 2) * spread + (r() - 0.5) * 0.25;
      const spec = bambooLeafSpec(r, sc * (opts.leafScale || 1), { dead: opts.dead });
      paintLeaf(c, h, cl.p[0], cl.p[1], dirToAng(Math.cos(a), Math.sin(a)), 1, spec, r);
    }
  }
}

function paintSheath(c, h, x0, y0, W, Hh, r) {
  // r6 (a5-detail#12): culm sheath 箨 — papery, brown, hairy, bleached toward the tip, torn / frayed upper margin,
  // dark ligule band, a narrow crinkled sheath blade on top; NO round spot decals (they read as polka dots)
  const L = Hh - 6;
  const hw = (t) => (t < 0.84 ? (W * 0.49) * (1 - 0.8 * Math.pow(t, 1.5)) : (W * 0.09) * Math.pow(Math.max(0, 1 - (t - 0.84) / 0.16), 0.7));
  // ragged outline: the upper half of the sheath margin is torn into irregular notches
  const rag = []; for (let i = 0; i <= 64; i++) rag.push(r());
  const hwR = (t) => hw(t) * (t > 0.45 && t < 0.84 ? 1 - 0.22 * Math.pow(rag[Math.floor(t * 64)], 3) * smoothstep(0.45, 0.7, t) : 1);
  const path = leafPath(L, hwR, { steps: 96 });
  const cx = x0 + W / 2, cy = y0 + 2;
  c.save(); h.save(); c.translate(cx, cy); h.translate(cx, cy); c.clip(path); h.clip(path);
  // base gradient: chestnut base -> warm buff -> bleached straw at the shoulder -> dull olive-straw blade
  const g = c.createLinearGradient(0, 0, 0, L);
  g.addColorStop(0, rgb(104, 74, 50)); g.addColorStop(0.3, rgb(138, 104, 70)); g.addColorStop(0.62, rgb(168, 140, 100));
  g.addColorStop(0.8, rgb(190, 172, 132)); g.addColorStop(0.86, rgb(120, 92, 60)); g.addColorStop(0.9, rgb(150, 142, 90)); g.addColorStop(1, rgb(132, 128, 78));
  c.fillStyle = g; c.fillRect(-W, 0, W * 2, L);
  h.fillStyle = 'rgba(140,140,140,1)'; h.fillRect(-W, 0, W * 2, L);
  // fine parallel veins (colour + relief)
  for (let i = 0; i < 70; i++) {
    const x = (r() - 0.5) * W, wv = 0.5 + r() * 0.9, dk = r() < 0.6;
    c.fillStyle = dk ? rgb(84, 58, 38, 0.1 + r() * 0.16) : rgb(206, 186, 146, 0.08 + r() * 0.1); c.fillRect(x, 0, wv, L * 0.86);
    h.fillStyle = dk ? 'rgba(112,112,112,0.5)' : 'rgba(168,168,168,0.5)'; h.fillRect(x, 0, wv, L * 0.86);
  }
  // soft elongated brown clouding (blotches stretched along the veins, not dots), denser low on the sheath
  for (let i = 0; i < 26; i++) {
    const x = (r() - 0.5) * W * 0.9, y = L * Math.pow(r(), 1.4) * 0.8, rx = 2 + r() * 6, ry = 14 + r() * 50;
    c.filter = 'blur(2.5px)'; c.fillStyle = rgb(70 + r() * 20, 46 + r() * 12, 30, 0.12 + r() * 0.22);
    c.beginPath(); c.ellipse(x, y, rx, ry, (r() - 0.5) * 0.08, 0, Math.PI * 2); c.fill(); c.filter = 'none';
  }
  // dense short hairs (刚毛): dark bristles pointing up, strongest at the base and along the margins
  c.lineWidth = 0.55; h.lineWidth = 0.6;
  for (let i = 0; i < 1600; i++) {
    const t = Math.pow(r(), 1.3) * 0.82, edge = r() < 0.3;
    const x = edge ? (r() < 0.5 ? -1 : 1) * hw(t) * (0.82 + r() * 0.16) : (r() - 0.5) * 2 * hw(t) * 0.9, y = t * L;
    const len = 2 + r() * 4, ang = (r() - 0.5) * 0.7;
    c.strokeStyle = rgb(52 + r() * 25, 36 + r() * 15, 24, 0.22 + r() * 0.35);
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.sin(ang) * len, y + Math.cos(ang) * len); c.stroke();
    h.strokeStyle = 'rgba(176,176,176,0.5)'; h.beginPath(); h.moveTo(x, y); h.lineTo(x + Math.sin(ang) * len, y + Math.cos(ang) * len); h.stroke();
  }
  // bleached, frayed upper margin + a few longitudinal splits (dry paper)
  for (let i = 0; i < 18; i++) {
    const t = 0.5 + r() * 0.33, side = r() < 0.5 ? -1 : 1, x = side * hw(t) * (0.7 + r() * 0.2), y = t * L;
    c.fillStyle = rgb(206, 192, 156, 0.35 + r() * 0.3); c.fillRect(x - 1.5, y - 10, 3 + r() * 3, 14 + r() * 26);
  }
  c.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 6; i++) {
    const t = 0.55 + r() * 0.26, x = (r() - 0.5) * hw(t) * 1.4, y = t * L;
    c.fillStyle = 'rgba(0,0,0,1)'; c.beginPath(); c.moveTo(x, y); c.lineTo(x + 1.6, y - 18 - r() * 30); c.lineTo(x + 0.4, y - 2); c.closePath(); c.fill();
  }
  c.globalCompositeOperation = 'source-over';
  // ligule (箨舌): a dark fringed band where the blade joins
  c.fillStyle = rgb(70, 50, 34, 0.85); c.fillRect(-W, L * 0.835, W * 2, L * 0.012);
  for (let i = 0; i < 40; i++) { const x = (r() - 0.5) * W * 0.25; c.strokeStyle = rgb(60, 44, 30, 0.6); c.beginPath(); c.moveTo(x, L * 0.84); c.lineTo(x + (r() - 0.5) * 2, L * 0.84 - 3 - r() * 4); c.stroke(); }
  // crinkled sheath blade: cross wrinkles on the height map, greener mid-line
  for (let y = L * 0.86; y < L; y += 2.5 + r() * 2.5) { h.fillStyle = r() < 0.5 ? 'rgba(110,110,110,0.7)' : 'rgba(170,170,170,0.7)'; h.fillRect(-W, y, W * 2, 1.2); }
  c.fillStyle = rgb(110, 124, 62, 0.5); c.fillRect(-1.5, L * 0.86, 3, L * 0.14);
  c.restore(); h.restore();
}

function paintRuoLeaf(c, h, x0, y0, W, Hh, r) { // 箬竹 broad leaf
  const L = Hh - 8, Wm = W * 0.43;
  const s = {
    L, hw: (t) => Wm * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62)), 0.62),
    c0: jit([56, 84, 34], r, 6), c1: [64, 92, 38], edgeCol: [46, 70, 28], edgeW: 0.1,
    mid: { w: 4.5, col: [168, 180, 112], a: 0.6, h: 172 },
    parallel: { n: 13, w: 0.9, col: [110, 138, 70], a: 0.2, h: 122 },
    mottle: { n: 8, a: 0.1 },
    brown: r() < 0.6 ? { a: 0.55, w: 3 + r() * 4, col: [192, 178, 120] } : null,
    tipBrown: r() < 0.4 ? { len: 0.05 + r() * 0.1, col: [190, 170, 110], a: 0.95 } : null,
    drops: { n: 9, r: 5 }, petiole: { len: 7, w: 4, col: [120, 120, 60] }, hgt: 150,
  };
  paintLeaf(c, h, x0 + W / 2, y0 + 4, 0, 1, s, r);
  // tessellated cross veinlets (方格脉) on the height map
  h.save(); h.translate(x0 + W / 2, y0 + 4); h.clip(leafPath(L, s.hw));
  h.strokeStyle = 'rgba(118,118,118,0.5)'; h.lineWidth = 0.8;
  for (let y = 6; y < L; y += 5 + r() * 2) { h.beginPath(); h.moveTo(-Wm, y); h.lineTo(Wm, y + 1); h.stroke(); }
  h.restore();
}

export function paintBambooAtlas(renderer, r) {
  // r3b: atlas 2048 x 1536; the new bottom row holds 16 SINGLE leaves (128 x 512 each) for the true-leaf sprays
  const rS = rng(hashString('plants:bambooSingles'));
  const A = makeAtlas(renderer, 2048, 1536, (c, h) => {
    for (let i = 0; i < 6; i++) {
      const tx = (i % 4) * 512, ty = Math.floor(i / 4) * 512;
      inTile(c, h, tx, ty, 512, 512, () => paintSpray(c, h, tx, ty, 512, 512, r));
    }
    for (let k = 0; k < 3; k++) inTile(c, h, 1024 + k * 170, 512, 170, 512, () => paintRuoLeaf(c, h, 1024 + k * 170, 512, 170, 512, r));
    inTile(c, h, 1536, 512, 256, 512, () => paintSheath(c, h, 1536, 512, 256, 512, r));
    inTile(c, h, 1792, 512, 256, 512, () => paintSpray(c, h, 1792, 512, 256, 512, r, { dead: true, scale: 0.75, leafScale: 0.9, nSide: 2 }));
    // single leaves: 0-7 healthy, 8-9 young, 10-11 dry tip, 12 yellowing, 13 scorched margin, 14-15 dead straw
    for (let k = 0; k < 16; k++) {
      const x0 = k * 128, y0 = 1024;
      inTile(c, h, x0, y0, 128, 512, () => {
        const sp = bambooLeafSpec(rS, 3.1, { dead: k >= 14 });
        sp.L = 486; sp.hw = (t) => 33 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.55)), 0.72);
        if (k === 8 || k === 9) { sp.c0 = jit([80, 108, 44], rS, 4); sp.c1 = [92, 116, 48]; }
        sp.tipBrown = k === 10 || k === 11 ? { len: 0.12 + rS() * 0.12, col: [160, 138, 80], a: 0.95 } : null;
        if (k === 12) { sp.c0 = [116, 116, 54]; sp.c1 = [134, 126, 60]; }
        sp.brown = k === 13 ? { a: 0.6, w: 4.5, col: [150, 130, 70] } : (k < 8 && rS() < 0.12 ? { a: 0.3, w: 3, col: [140, 128, 72] } : null);
        if (k >= 14) sp.c0 = [148 + rS() * 20, 128 + rS() * 16, 74 + rS() * 12];
        paintLeaf(c, h, x0 + 64, y0 + 24, 0, 1, sp, rS);
      });
    }
  }, { bg: [58, 84, 34], normal: 2.4, name: 'bambooLeaf' });
  A.single = Array.from({ length: 16 }, (_, k) => A.uv(k * 128 + 1, 1024 + 2, k * 128 + 127, 1535));
  A.twigRect = A.uv(1536 + 112, 640, 1536 + 144, 860);   // opaque straw strip inside the sheath tile (branchlets)
  A.spray = [];
  for (let i = 0; i < 6; i++) { const tx = (i % 4) * 512, ty = Math.floor(i / 4) * 512; A.spray.push(A.uv(tx + 1, ty + 1, tx + 511, ty + 511)); }
  A.ruo = [0, 1, 2].map((k) => A.uv(1024 + k * 170 + 1, 512, 1024 + k * 170 + 169, 1023));
  A.sheath = A.uv(1536 + 1, 512, 1792 - 1, 1023);
  A.dead = A.uv(1792 + 1, 513, 2047, 1023);
  return A;
}

/** Culm texture: 4 internode variants stacked in v (v=0 just above a node -> v=1 just below the next). */
function paintCulmTex(renderer, r) {
  // r3b: painted at 2x (512 x 4096 "4K" bake; logical 256 x 2048 coordinates kept) + fine striations and patina mottling
  const W = 256, HH = 2048, SC = 2;
  return makeAtlas(renderer, W * SC, HH * SC, (c, h) => {
    c.save(); h.save(); c.scale(SC, SC); h.scale(SC, SC);
    for (let k = 0; k < 4; k++) {
      const y0 = k * 512;
      c.save(); c.beginPath(); c.rect(0, y0, W, 512); c.clip();
      h.save(); h.beginPath(); h.rect(0, y0, W, 512); h.clip();
      const g = c.createLinearGradient(0, y0, 0, y0 + 512);
      g.addColorStop(0, rgb(132, 150, 80)); g.addColorStop(0.12, rgb(118, 142, 70)); g.addColorStop(0.6, rgb(110, 136, 66)); g.addColorStop(1, rgb(116, 138, 72));
      c.fillStyle = g; c.fillRect(0, y0, W, 512);
      // longitudinal fibres
      for (let i = 0; i < 340; i++) {
        const x = r() * W, y = y0 + r() * 512 - 100, len = 40 + r() * 340, kk = (r() * 2 - 1);
        c.fillStyle = kk > 0 ? rgb(170, 185, 120, 0.06 + r() * 0.1) : rgb(50, 70, 30, 0.06 + r() * 0.12);
        c.fillRect(x, y, 0.8 + r() * 1.6, len);
        h.fillStyle = kk > 0 ? 'rgba(140,140,140,0.25)' : 'rgba(116,116,116,0.25)'; h.fillRect(x, y, 1, len);
      }
      // waxy powder band below the upper node, and faint bloom overall
      let gg = c.createLinearGradient(0, y0 + 512 * 0.72, 0, y0 + 512);
      gg.addColorStop(0, rgb(210, 218, 205, 0)); gg.addColorStop(0.8, rgb(212, 220, 208, 0.22)); gg.addColorStop(1, rgb(200, 208, 196, 0.3));
      c.fillStyle = gg; c.fillRect(0, y0 + 512 * 0.72, W, 512 * 0.28);
      // r5: the white powder ring (粉环) directly under the node: dense, chalky, slightly blotchy lower edge
      const pk = 0.22 + r() * 0.22;                              // per variant: older internodes have lost most of it
      gg = c.createLinearGradient(0, y0 + 512 * 0.91, 0, y0 + 512);
      gg.addColorStop(0, rgb(200, 208, 198, 0)); gg.addColorStop(0.5, rgb(204, 210, 200, pk * 0.7)); gg.addColorStop(1, rgb(206, 212, 202, pk));
      c.fillStyle = gg; c.fillRect(0, y0 + 512 * 0.91, W, 512 * 0.09);
      for (let i = 0; i < 26; i++) { c.fillStyle = rgb(206, 212, 202, pk * (0.3 + r() * 0.5)); c.fillRect(r() * W, y0 + 512 * (0.87 + r() * 0.06), 2 + r() * 8, 3 + r() * 12); }
      for (let i = 0; i < 30; i++) { c.fillStyle = rgb(215, 222, 210, 0.05 + r() * 0.06); c.fillRect(r() * W, y0 + r() * 512, 2 + r() * 10, 30 + r() * 160); }
      // sheath scar ring at the bottom + ridge highlight
      c.fillStyle = rgb(78, 74, 42, 0.7); c.fillRect(0, y0, W, 3);
      c.fillStyle = rgb(96, 92, 58, 0.4); c.fillRect(0, y0 + 3, W, 3);
      c.fillStyle = rgb(150, 160, 96, 0.25); c.fillRect(0, y0 + 9, W, 4);
      h.fillStyle = 'rgba(70,70,70,1)'; h.fillRect(0, y0, W, 4);
      h.fillStyle = 'rgba(190,190,190,1)'; h.fillRect(0, y0 + 8, W, 5);
      // water streaks running down from the node
      for (let i = 0; i < 6; i++) {
        const x = r() * W, w = 3 + r() * 9, len = 60 + r() * 260;
        const sg = c.createLinearGradient(0, y0, 0, y0 + len);
        sg.addColorStop(0, rgb(60, 70, 40, 0.28)); sg.addColorStop(1, rgb(60, 70, 40, 0));
        c.fillStyle = sg; c.fillRect(x, y0, w, len);
      }
      // lichen blotches
      const nl = k === 0 ? 7 : 1 + Math.floor(r() * 4);      // r5: fewer, fainter (they read as pale dot decals)
      for (let i = 0; i < nl; i++) {
        const x = r() * W, y = y0 + r() * 512, rr = 4 + r() * 14;
        c.filter = 'blur(2.5px)'; c.fillStyle = rgb(160 + r() * 25, 168 + r() * 20, 150, 0.12 + r() * 0.16);
        c.beginPath(); c.ellipse(x, y, rr, rr * (0.5 + r() * 0.6), 0, 0, Math.PI * 2); c.fill(); c.filter = 'none';
        h.fillStyle = 'rgba(150,150,150,0.6)'; h.beginPath(); h.ellipse(x, y, rr, rr * 0.7, 0, 0, Math.PI * 2); h.fill();
      }
      // dark age spots
      const ns = k === 0 ? 24 : 4 + Math.floor(r() * 12);       // r5: fewer, softer (read as dot decals)
      for (let i = 0; i < ns; i++) {
        c.fillStyle = rgb(62 + r() * 20, 54 + r() * 15, 32, 0.2 + r() * 0.3);
        c.beginPath(); c.ellipse(r() * W, y0 + r() * 512, 1 + r() * 3, 1 + r() * 4, 0, 0, Math.PI * 2); c.fill();
      }
      if (k === 0) { // base: soil splash + moss tint near ground
        for (let i = 0; i < 40; i++) { c.fillStyle = rgb(60, 70, 35, 0.15 + r() * 0.2); c.beginPath(); c.arc(r() * W, y0 + 512 * (0.1 + r() * 0.9), 2 + r() * 6, 0, Math.PI * 2); c.fill(); }
      }
      // r3b: fine vascular striations (sub-mm, the full internode) and a soft olive / grey patina (older culms)
      for (let i = 0; i < 900; i++) {
        const x = r() * W, lt = r() < 0.5;
        c.fillStyle = lt ? rgb(176, 190, 128, 0.04 + r() * 0.05) : rgb(46, 62, 28, 0.05 + r() * 0.06);
        c.fillRect(x, y0, 0.35 + r() * 0.3, 512);
        h.fillStyle = lt ? 'rgba(136,136,136,0.22)' : 'rgba(120,120,120,0.22)'; h.fillRect(x, y0, 0.4, 512);
      }
      for (let i = 0; i < 16 + k * 4; i++) {
        const mx = r() * W, my = y0 + r() * 512, rr = 12 + r() * 40;
        const gg2 = c.createRadialGradient(mx, my, 0, mx, my, rr);
        const cc = r() < 0.5 ? [96, 108, 70] : r() < 0.5 ? [132, 140, 96] : [84, 104, 52];
        gg2.addColorStop(0, rgb(...cc, 0.1 + r() * 0.12)); gg2.addColorStop(1, rgb(...cc, 0));
        c.save(); c.translate(mx, my); c.scale(0.5, 2.2); c.translate(-mx, -my); c.fillStyle = gg2; c.fillRect(mx - rr, my - rr, rr * 2, rr * 2); c.restore();
      }
      c.restore(); h.restore();
    }
    c.restore(); h.restore();
  }, { opaque: true, bg: [116, 140, 70], normal: 1.6, repeat: true, name: 'culm' });
}

// ============================================================================ culm template
const VAR_V = (variant, vl) => (variant * 512 + 2 + vl * 507) / 2048;

/**
 * One culm with branches and leaf sprays, as raw Geo (baked later). P: H, R, nodes, lean, curve, branchFrom, blen,
 * topCards, cardScale, leafDensity, sheaths (new culm), broken (fraction of H where the culm snapped), deadP
 */
/**
 * r3b TRUE-LEAF spray (replaces one card where a visitor sees it from 0.6-3 m): a thin branchlet with 1-3 side
 * twigs; every tip carries a drooping fan of 3-6 lanceolate leaves (single-leaf atlas tiles), each with its own
 * petiole, fold, droop and twist; drip-tip water drops on some leaf tips (g.drops).
 */
const TWIG_T = [0.8, 0.88, 0.56];   // r6: olive branchlets (straw-bright lines read as hair)
function bambooSpray(g, r, A, base, dir, len, tint, ww, dead, lod = 0) {
  const W = (p) => ww(p.y);
  const tw = dir.clone().normalize();
  const L = len * (0.45 + r() * 0.2);
  const end = base.clone().addScaledVector(tw, L).add(V(0, -L * 0.18, 0));
  const twigRect = A.twigRect;
  // r6: geometric LOD of the spray (static, chosen by the culm's distance from the walks — never switches at run time)
  //  lod 0: 3-ring twig, 16-vertex leaves with petiole (as r3b); lod 1: 2-ring twig, 9-vertex leaves (fold + droop);
  //  lod 2: 2-ring twig, 5-vertex leaves (leafLow: fold + droop at the shoulder)
  // lod 2 twigs: a 4-vertex ribbon (1-2 mm wide, sub-pixel beyond ~6 m: a tube would only alias)
  const twigT = (a, b, r0, r1) => {
    if (lod < 2) { tube(g, { pts: [a, b], radii: [r0, r1], sides: 3, rect: twigRect, tint: TWIG_T, wfn: W }); return; }
    const t = b.clone().sub(a).normalize(), s = t.clone().cross(V(0, 1, 0)); if (s.lengthSq() < 1e-6) s.set(1, 0, 0); s.normalize();
    const n = s.clone().cross(t).normalize(), b0 = g.count, c = TWIG_T;
    for (const [p, rr, v] of [[a, r0, twigRect[1]], [b, r1, twigRect[3]]]) {
      g.vert(p.x - s.x * rr, p.y - s.y * rr, p.z - s.z * rr, n.x, n.y, n.z, twigRect[0], v, c[0], c[1], c[2], W(p));
      g.vert(p.x + s.x * rr, p.y + s.y * rr, p.z + s.z * rr, n.x, n.y, n.z, twigRect[2], v, c[0], c[1], c[2], W(p));
    }
    g.quad(b0, b0 + 1, b0 + 3, b0 + 2);
  };
  if (lod === 0) tube(g, { pts: [base, base.clone().lerp(end, 0.5).add(V(0, L * 0.04, 0)), end], radii: [0.0019, 0.0014, 0.0009], sides: 3, rect: twigRect, tint: TWIG_T, wfn: W });
  else twigT(base, end, 0.002, 0.001);
  const tips = [[end, tw.clone()]];
  const side = tw.clone().cross(V(0, 1, 0)); if (side.lengthSq() < 1e-4) side.set(1, 0, 0); side.normalize();
  // r6: far sprays (lod 2) carry a fuller fan: the painted cards they replace held ~30 leaves each
  const ns = lod === 2 ? 2 + Math.floor(r() * 2.2) : 1 + Math.floor(r() * 2.6);
  for (let k = 0; k < ns; k++) {
    const t = 0.3 + 0.5 * (k / Math.max(1, ns)) + r() * 0.1;
    const p = base.clone().lerp(end, t);
    const sg = k % 2 ? 1 : -1;
    const d = tw.clone().multiplyScalar(0.6).addScaledVector(side, sg * (0.6 + r() * 0.4)).add(V(0, -0.1 + r() * 0.2, 0)).normalize();
    const l2 = L * (0.35 + r() * 0.3);
    const e2 = p.clone().addScaledVector(d, l2).add(V(0, -l2 * 0.15, 0));
    twigT(p, e2, lod ? 0.0013 : 0.0011, 0.0008);
    tips.push([e2, d]);
  }
  for (const [tp, td] of tips) {
    const n = lod === 2 ? 5 + Math.floor(r() * 3) : 4 + Math.floor(r() * 3);
    const roll = (r() - 0.5) * 1.2;
    const fs = td.clone().cross(V(0, 1, 0)); if (fs.lengthSq() < 1e-4) fs.set(1, 0, 0); fs.normalize();
    rotAxis(fs, td, roll);
    const fanUp = td.clone().cross(fs).normalize().negate(); if (fanUp.y < 0) fanUp.negate();
    for (let i = 0; i < n; i++) {
      const a = (i - (n - 1) / 2) * (0.42 + r() * 0.18) + (r() - 0.5) * 0.25;
      const ld = td.clone().multiplyScalar(Math.cos(a)).addScaledVector(fs, Math.sin(a));
      ld.y -= 0.25 + r() * 0.45; ld.normalize();
      const lenL = (0.095 + r() * 0.07) * (dead ? 0.9 : 1);
      const q = r();
      const vk = dead ? 14 + Math.floor(r() * 2) : q < 0.89 ? Math.floor(r() * 8) : q < 0.93 ? 8 + Math.floor(r() * 2) : q < 0.97 ? 10 + Math.floor(r() * 2) : q < 0.985 ? 12 : 13;   // r6: a little less yellow (the far crowns read olive)
      const ph = r();
      const k = 0.92 + r() * 0.16;
      const fold = 0.12 + r() * 0.12, bend = 0.45 + r() * 0.7, twist = (r() - 0.5) * 0.9;
      const up = fanUp.clone().addScaledVector(ld, -fanUp.dot(ld)), lt = [tint[0] * k, tint[1] * k, tint[2] * k];
      if (lod === 2) { leafLow(g, { base: tp, dir: ld, up, len: lenL, wid: lenL * 0.262 * 0.6, rect: A.single[vk], fold: fold + 0.06, bend: bend * 0.55, twist, tint: lt, wfn: W, phase: ph, sh: 0.3, wk: 1.12, uw: 0.6 }); continue; }
      const info = trueLeaf(g, { base: tp, dir: ld, up, len: lenL, wid: lenL * 0.262, rect: A.single[vk],
        shape: (t) => Math.max(0.1, 0.6 * Math.pow(Math.sin(Math.PI * Math.pow(clamp(t, 0.01, 0.99), 0.55)), 0.72)),
        segs: lod ? 2 : 3, cols: 3, fold, bend, bendPow: 1.6, twist,
        petLen: lod ? 0 : 0.004, petW: 0.0016, petSegs: 1, tint: lt, wfn: W, phase: ph });
      if (!lod && !dead && info.tip.y < tp.y - 0.02 && r() < 0.12) { (g.drops || (g.drops = [])).push({ p: info.tip.clone(), lever: info.tip.distanceTo(tp), phase: ph, w: W(info.tip) }); }
    }
  }
}

export function culmTemplate(r, A, P, TO = {}) {
  const culm = new Geo(), leaves = new Geo(), leavesT = new Geo();
  const trueBelow = TO.trueBelow ?? -1;
  const H = P.H, R = P.R, N = P.nodes;
  const Hc = P.broken ? H * P.broken : H;                // culm actually ends here
  const ww = (y) => Math.pow(clamp(y / H, 0, 1.15), 2) * (H / 7.5);
  const wobA = r() * 6, wobB = r() * 6;
  const axis = (y) => {
    const t = y / H;
    return V(H * (P.lean * t + P.curve * t * t * t) + 0.012 * H * Math.sin(t * 3 + wobA) * t,
      y, 0.015 * H * Math.sin(t * 2.3 + wobB) * t);
  };
  const tang = (y) => axis(y + 0.05).sub(axis(y - 0.05)).normalize();
  const rad = (y) => R * (1 - 0.74 * Math.pow(clamp(y / H, 0, 1), 1.3)) + 0.0025;
  const raw = [];
  for (let i = 0; i < N; i++) { const t = i / (N - 1); raw.push((0.3 + 0.7 * smoothstep(0, 0.45, t) - 0.25 * smoothstep(0.6, 1, t)) * (0.92 + r() * 0.16)); }
  const sum = raw.reduce((a, b) => a + b, 0);
  const ys = [-0.06]; for (let i = 0; i < N; i++) ys.push(ys[i] + raw[i] / sum * (H * 0.97 + 0.06));
  const X = V(1, 0, 0);
  const ring = (g, y, rr, sides, uoff, v, w, ao, jag = 0, slope = 0) => {
    const c = axis(y), T = tang(y);
    const Nf = X.clone().addScaledVector(T, -T.dot(X)).normalize(), B = T.clone().cross(Nf);
    const base = g.count;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const nx = Nf.x * ca + B.x * sa, ny = Nf.y * ca + B.y * sa, nz = Nf.z * ca + B.z * sa;
      const dy = jag ? jag * (0.5 + 0.5 * Math.sin(k * 2.7 + wobA * 3)) * (k % sides === 0 ? 0.5 : 1) : 0;
      // r5: the surface normal tilts with the radius slope (dr/dy) so node ridges / scars actually shade
      let mx = nx - T.x * slope, my = ny - T.y * slope, mz = nz - T.z * slope; const ml = Math.hypot(mx, my, mz) || 1; mx /= ml; my /= ml; mz /= ml;
      g.vert(c.x + nx * rr, c.y + ny * rr + dy, c.z + nz * rr, mx, my, mz, uoff + k / sides, v, ao, ao, ao, w);
    }
    return base;
  };
  const nearT = trueBelow > 0;
  const link = (g, a, b, sides) => { for (let k = 0; k < sides; k++) g.quad(a + k, a + k + 1, b + k + 1, b + k); };
  let lastNode = N;
  for (let i = 0; i < N; i++) {
    const y0 = ys[i]; let y1 = ys[i + 1];
    if (y0 >= Hc) { lastNode = i; break; }
    const snapped = y1 > Hc;
    if (snapped) y1 = Hc;
    const lower = y0 < 1.9, mid = y0 < 4.0;
    const sides = lower ? (nearT ? 12 : 8) : mid ? (nearT ? 8 : 6) : 5;
    const variant = i < 3 ? 0 : 1 + Math.floor(r() * 3);
    const uoff = r();
    // r5 (detail#24): a modelled node on the near culms — the sheath scar (箨环, a thin sharp ridge right at the node),
    // the nodal band and the supranodal ridge (竿环, ~2 mm proud, 6-12 mm above); internode slightly waisted
    const rings = (lower || mid) && nearT
      ? [[y0, 0.99], [y0 + 0.0012, 1.034], [y0 + 0.0028, 1.0], [y0 + 0.0055, 0.992], [y0 + 0.0085, 1.045], [y0 + 0.0115, 1.082], [y0 + 0.016, 1.05], [y0 + 0.026, 1.006], [y0 + 0.06, 0.996], [y1, 0.984]]
      : lower
        ? [[y0, 0.985], [y0 + 0.004, 1.05], [y0 + 0.015, 1.08], [y0 + 0.03, 1.0], [y1, 0.982]]
        : [[y0, 1.045], [y0 + 0.02, 1.0], [y1, 0.985]];
    let prev = -1;
    for (let q = 0; q < rings.length; q++) {
      const [y, m] = rings[q];
      const ao = (0.72 + 0.28 * smoothstep(-0.05, 0.7, y)) * (nearT && q === 3 ? 0.82 : 1);   // shaded nodal groove
      const qa = rings[Math.max(0, q - 1)], qb = rings[Math.min(rings.length - 1, q + 1)];
      const slope = qb[0] > qa[0] ? (rad(qb[0]) * qb[1] - rad(qa[0]) * qa[1]) / (qb[0] - qa[0]) : 0;
      const id = ring(culm, y, rad(y) * m, sides, uoff, VAR_V(variant, (y - y0) / (ys[i + 1] - y0)), ww(y), ao, snapped && y === y1 ? 0.09 : 0, clamp(slope, -3, 3));
      if (prev >= 0) link(culm, prev, id, sides);
      prev = id;
    }
    if (snapped) { // splintered stump: a few thin slivers and a dark hollow
      const c = axis(Hc), rr = rad(Hc);
      for (let k = 0; k < 4; k++) {
        const a = r() * 6.28, L = 0.06 + r() * 0.22;
        const p0 = c.clone().add(V(Math.cos(a) * rr, 0, Math.sin(a) * rr));
        tube(culm, { pts: [p0, p0.clone().add(V(Math.cos(a) * 0.012 + (r() - 0.5) * 0.02, L, Math.sin(a) * 0.012))], radii: [rr * 0.35, 0.0012], sides: 3, rect: [0, VAR_V(1, 0.2), 0.2, VAR_V(1, 0.6)], tint: [1.1, 1.0, 0.7], wfn: () => ww(Hc) });
      }
      const base = culm.count; culm.vert(c.x, c.y - 0.02, c.z, 0, 1, 0, 0.5, VAR_V(1, 0.5), 0.08, 0.07, 0.05, ww(Hc));
      for (let k = 0; k <= 6; k++) { const a = (k / 6) * 6.283; culm.vert(c.x + Math.cos(a) * rr * 0.8, c.y + 0.03, c.z + Math.sin(a) * rr * 0.8, 0, 1, 0, 0.5, VAR_V(1, 0.5), 0.15, 0.13, 0.09, ww(Hc)); }
      for (let k = 0; k < 6; k++) culm.tri(base, base + 2 + k, base + 1 + k);
      lastNode = i + 1; break;
    }
    if (P.sheaths && i < P.sheaths && i > 0) {
      const Ls = (y1 - y0) * (1.05 + r() * 0.25), sd = 8;
      const fl = 1.12 + r() * 0.1 + (i < 2 ? 0.12 : 0);
      const a0 = r() * Math.PI * 2; const ur = A.sheath;
      let pr = -1;
      for (let s = 0; s <= 2; s++) {
        const t = s / 2, y = y0 + Ls * t, c = axis(y), rr = rad(y) * (1.06 + (fl - 1.06) * t * t);
        const base = leaves.count;
        for (let k = 0; k <= sd; k++) {
          const a = a0 + (k / sd) * Math.PI * 2; const nx = Math.cos(a), nz = Math.sin(a);
          leaves.vert(c.x + nx * rr, y, c.z + nz * rr, nx, 0.15, nz, ur[0] + (ur[2] - ur[0]) * (k / sd), ur[1] + (ur[3] - ur[1]) * t, 0.85, 0.85, 0.85, ww(y));
        }
        if (pr >= 0) for (let k = 0; k < sd; k++) leaves.quad(pr + k, base + k, base + k + 1, pr + k + 1);
        pr = base;
      }
    }
  }
  if (!P.broken) { const yT = ys[N], yE = H; const a = ring(culm, yT, rad(yT) * 0.98, 5, 0, VAR_V(1, 0.95), ww(yT), 1); const b = ring(culm, yE, 0.0015, 5, 0, VAR_V(1, 1), ww(yE), 1); link(culm, a, b, 5); }

  // ---------------------------------------------------------------- branches & sprays
  const iB = Math.floor(N * P.branchFrom);
  let az = r() * Math.PI * 2;
  const culmRect = [0, VAR_V(2, 0.1), 1, VAR_V(2, 0.9)];
  const sprays = A.spray;
  const card = (base, dir, len, axisPt, crownT, opts = {}) => {
    const up = V(0, 1, 0); rotAxis(up, dir, (r() - 0.5) * 2.4);
    const out = base.clone().sub(axisPt); out.y = 0; const dist = out.length();
    const bentDir = out.normalize().multiplyScalar(0.8).add(V(0, 0.55, 0)).normalize();
    const ao = (0.62 + 0.38 * smoothstep(0.04, 0.75, dist)) * (0.8 + 0.2 * crownT);
    const k = 0.88 + r() * 0.24;
    const dead = opts.dead ?? (r() < (P.deadP ?? 0.012));        // r5 (art#22): <= 1-2 % dry sprays, old culms only
    const tint = dead ? [1.05 * ao, 1.0 * ao, 0.8 * ao] : [k * ao * (0.97 + r() * 0.06), k * ao, k * ao * (0.92 + r() * 0.1)];
    const rect = dead ? A.dead : sprays[Math.floor(r() * sprays.length)];
    // r6 (client: "make real leaves"): EVERY spray is modelled (twig + individual leaves); the painted spray cards
    // are gone. Static geometric LOD by template: near-walk culms lod 0 below 4.6 m / lod 1 above; the others lod 1
    // below 3 m (seen from >= 2.6 m) / lod 2 above. `cards` = the old card path (?plcards=1, A/B only).
    if (!TO.cards) { const lod = nearT ? (base.y < trueBelow ? 0 : 1) : (base.y < 3.0 ? 1 : 2); bambooSpray(leavesT, r, A, base, dir, len, tint, ww, dead, lod); return; }
    leafStrip(leaves, {
      base, dir, up, len, wid: dead ? len * 0.5 : len * (0.9 + r() * 0.15), segs: 3, cols: 2,
      bend: 0.35 + r() * 0.75, bendPow: 1.4, twist: (r() - 0.5) * 0.6, rect, tint,
      bentDir, bent: 0.5, wfn: (p) => ww(p.y),
    });
  };
  const topNode = P.broken ? lastNode - 1 : N - 1;
  for (let i = iB; i < topNode; i++) {
    const y0 = ys[i] + 0.015;
    if (P.branchSkip && r() < P.branchSkip) continue;
    const tN = (i - iB) / Math.max(1, N - 1 - iB);
    az += Math.PI + (r() - 0.5) * 0.7;
    const nb = tN > 0.85 ? 1 : 2;
    const ap = axis(y0);
    for (let b = 0; b < nb; b++) {
      const a = az + (b ? (0.35 + r() * 0.35) * (r() < 0.5 ? 1 : -1) : 0);
      const el = (0.62 + r() * 0.28) + tN * 0.25;
      const d = dirYawElev(a, el);
      const Lb = lerp(P.blen, P.blen * 0.32, Math.pow(tN, 0.8)) * (0.75 + r() * 0.4) * (b ? 0.62 : 1);
      const rb = Math.max(0.0022, rad(y0) * (b ? 0.16 : 0.24));
      const start = ap.clone().add(V(Math.cos(a), 0, Math.sin(a)).multiplyScalar(rad(y0) * 0.9));
      const pts = [start, start.clone().addScaledVector(d, Lb * 0.5).add(V(0, -Lb * 0.06, 0)), start.clone().addScaledVector(d, Lb).add(V(0, -Lb * 0.2, 0))];
      tube(culm, { pts, radii: [rb, rb * 0.65, rb * 0.3], sides: 3, rect: culmRect, tint: [1.05, 1.05, 0.95], wfn: (p) => ww(p.y) });
      // r6: modelled sprays are smaller than the painted cards: 0.15 -> 0.115 m apart along the branch
      const nc = Math.max(2, Math.round(Lb / (TO.cards ? 0.15 : 0.115) * (P.leafDensity ?? 1)));
      for (let k = 0; k < nc; k++) {
        const t = 0.28 + 0.72 * (k / Math.max(1, nc - 1)) + (r() - 0.5) * 0.05;
        const bp = start.clone().addScaledVector(d, Lb * t).add(V(0, -Lb * 0.2 * t, 0));
        const yaw = Math.atan2(d.z, d.x) + (t > 0.95 ? (r() - 0.5) * 0.6 : (r() < 0.5 ? 1 : -1) * (0.5 + r() * 0.9));
        const elev = Math.atan2(d.y, Math.hypot(d.x, d.z)) * 0.4 - (0.15 + r() * 0.75);
        card(bp, dirYawElev(yaw, elev), (0.42 + r() * 0.2) * (P.cardScale ?? 1), ap, (y0 - ys[iB]) / (H - ys[iB]), { dead: P.broken ? r() < 0.3 : undefined });
      }
    }
  }
  if (!P.broken) {
    const nTop = Math.round((P.topCards ?? 10) * (P.leafDensity ?? 1) * (TO.cards ? 1 : 1.35));
    for (let k = 0; k < nTop; k++) {
      const y = H * (0.88 + r() * 0.12); const ap = axis(y);
      const yaw = r() * Math.PI * 2, elev = -0.2 + r() * 0.9;
      card(ap.clone(), dirYawElev(yaw, elev), (0.36 + r() * 0.14) * (P.cardScale ?? 1), axis(y - 0.5), 1);
    }
  }
  return { culm, leaves, leavesT, H, R };
}

// ============================================================================ shoots 竹笋
function shootGeo(g, r, A, x, y, z, h, R) {
  const layers = 7, sd = 8, ur = A.sheath;
  for (let k = 0; k < layers; k++) {
    const yb = (k / layers) * h * 0.62, rb = R * Math.pow(1 - k / (layers + 1), 0.85);
    const yt = h * (0.42 + 0.58 * (k + 1) / layers), rt = 0.004;
    const a0 = r() * Math.PI * 2; const lean = (r() - 0.5) * 0.04;
    let pr = -1;
    for (let s = 0; s <= 3; s++) {
      const t = s / 3, yy = lerp(yb, yt, t), rr = lerp(rb, rt, Math.pow(t, 0.8)) * (1 + 0.15 * Math.sin(t * Math.PI));
      const base = g.count;
      for (let i = 0; i <= sd; i++) {
        const a = a0 + (i / sd) * Math.PI * 2, nx = Math.cos(a), nz = Math.sin(a);
        g.vert(x + nx * rr + lean * yy * 3, y + yy, z + nz * rr, nx, 0.35, nz, ur[0] + (ur[2] - ur[0]) * (i / sd), ur[1] + (ur[3] - ur[1]) * t, 0.9, 0.85, 0.8, 0);
      }
      if (pr >= 0) for (let i = 0; i < sd; i++) g.quad(pr + i, base + i, base + i + 1, pr + i + 1);
      pr = base;
    }
  }
}

// ============================================================================ build
// height classes x 2 variants, + new sheathed culms, young thin culms, broken culms, sparse (yellowing) culms
export const TEMPLATES = [];
{
  const classes = [[9.0, 0.027, 31], [8.2, 0.025, 29], [7.4, 0.023, 28], [6.6, 0.021, 26], [5.8, 0.019, 25], [5.0, 0.016, 23], [4.3, 0.014, 22], [3.6, 0.012, 20]];
  classes.forEach(([H, R, n], i) => {
    TEMPLATES.push({ H, R, nodes: n, lean: 0.01 + (i % 3) * 0.012, curve: 0.05 + (i % 2) * 0.04, branchFrom: 0.36 + i * 0.01, blen: 0.6 + H * 0.08, topCards: 8 + Math.round(H / 2.5) });
    TEMPLATES.push({ H: H * 0.97, R: R * 1.04, nodes: n, lean: 0.04 - (i % 2) * 0.02, curve: 0.08 + (i % 3) * 0.02, branchFrom: 0.42 + (i % 2) * 0.05, blen: 0.55 + H * 0.085, topCards: 9 + Math.round(H / 2.2), branchSkip: 0.12 });
  });
}
const T_NEW = TEMPLATES.length;
TEMPLATES.push({ H: 8.0, R: 0.027, nodes: 28, lean: 0.01, curve: 0.04, branchFrom: 0.7, blen: 0.55, topCards: 7, sheaths: 10, leafDensity: 0.55, isNew: true });
TEMPLATES.push({ H: 5.6, R: 0.02, nodes: 24, lean: 0.02, curve: 0.05, branchFrom: 0.72, blen: 0.45, topCards: 6, sheaths: 9, leafDensity: 0.45, isNew: true });
const T_THIN = TEMPLATES.length;
TEMPLATES.push({ H: 3.2, R: 0.0085, nodes: 18, lean: 0.05, curve: 0.12, branchFrom: 0.45, blen: 0.45, topCards: 6, cardScale: 0.8, leafDensity: 0.7 });
TEMPLATES.push({ H: 2.5, R: 0.007, nodes: 16, lean: 0.07, curve: 0.14, branchFrom: 0.5, blen: 0.35, topCards: 5, cardScale: 0.75, leafDensity: 0.6, sheaths: 5 });
const T_BROKEN = TEMPLATES.length;
TEMPLATES.push({ H: 7.6, R: 0.024, nodes: 28, lean: 0.02, curve: 0.04, branchFrom: 0.3, blen: 0.9, broken: 0.52, leafDensity: 0.6, deadP: 0.1 });
TEMPLATES.push({ H: 6.2, R: 0.021, nodes: 26, lean: 0.03, curve: 0.05, branchFrom: 0.33, blen: 0.8, broken: 0.64, leafDensity: 0.55, deadP: 0.12 });
const T_SPARSE = TEMPLATES.length;
TEMPLATES.push({ H: 7.8, R: 0.025, nodes: 29, lean: 0.02, curve: 0.05, branchFrom: 0.45, blen: 0.9, topCards: 6, leafDensity: 0.5, deadP: 0.04 });
TEMPLATES.push({ H: 6.0, R: 0.02, nodes: 25, lean: 0.03, curve: 0.07, branchFrom: 0.42, blen: 0.8, topCards: 5, leafDensity: 0.45, deadP: 0.05 });

export async function buildBamboo(ctx, root, S) {
  const { layout } = ctx;
  const r = S.rand('bamboo');
  const A = paintBambooAtlas(ctx.renderer, S.rand('paintBambooAtlas'));
  await (S.yield ? S.yield() : null);
  const culmTex = paintCulmTex(ctx.renderer, S.rand('paintCulmTex'));
  const leafMat = plantMaterial(ctx, {
    name: 'bambooLeaf', map: A.map, normalMap: A.normalMap, normalScale: 0.22, roughness: 0.62, wet: 0.5,
    bent: 1, under: [1.06, 1.12, 1.0], transl: 0.45, translTint: [1.0, 1.05, 0.75], clearcoat: 0.14, ccRough: 0.42, ccNormalScale: 0.25, alphaTest: 0.45,
    roughMin: 0.4, specOcc: 1.0, specular: 0.38,
    wind: { amp: 0.5, flutter: 0.028, freq: 0.72 },
  });
  // culms share the leaf program: opaque texture (alpha 1) with the same alpha-test / double-side config
  const culmMat = plantMaterial(ctx, {
    name: 'bambooCulm', map: culmTex.map, normalMap: culmTex.normalMap, normalScale: 0.5, roughness: 0.38,
    alphaTest: 0.42, bent: 0, transl: 0.04, clearcoat: 0.55, ccRough: 0.14, under: [1, 1, 1],
    wind: { amp: 0.5, flutter: 0, freq: 0.72 },
  });
  // r3b: true-leaf sprays (culms near the paths, below ~4.6 m): real sheet normals (bent 0), leaf flutter
  const leafTMat = plantMaterial(ctx, {
    name: 'bambooLeavesT', map: A.map, normalMap: A.normalMap, normalScale: 0.3, roughness: 0.62, wet: 0.55,
    bent: 0, under: [1.08, 1.12, 1.0], transl: 0.45, translTint: [1.0, 1.05, 0.75], clearcoat: 0.16, ccRough: 0.4, ccNormalScale: 0.3, alphaTest: 0.45,
    roughMin: 0.4, specOcc: 1.0, specular: 0.38, wetDark: 0.18,
    wind: { amp: 0.5, flutter: 0.028, freq: 0.72, branch: 0.06, leaf: 0.38, leafFreq: 8.5 },
  });
  const leafG = new Geo();
  S.bamboo = { atlas: A, leafMat, leafG };
  S.bakes.push({ name: 'bambooLeaves', geo: leafG, mat: leafMat, opts: { pointShadow: false } });   // fix2 (H1): leaf crowns stay out of the lamp cube shadows (sun only)
  // r6: the leaves / culms of each grove are their own merged mesh (6 groves: frustum / shadow-cascade culling works,
  // the photo-mode diet scores them per grove); typed-array storage (millions of leaf vertices)
  const zoneGeo = [];
  const zoneOf = (zi) => {
    if (!zoneGeo[zi]) {
      zoneGeo[zi] = { leaves: new GeoBig(1 << 18), culms: new GeoBig(1 << 16) };
      S.bakes.push({ name: 'bambooLeavesT', geo: zoneGeo[zi].leaves, mat: leafTMat, opts: { pointShadow: false } });
      S.bakes.push({ name: 'bambooCulms', geo: zoneGeo[zi].culms, mat: culmMat, opts: {} });
    }
    return zoneGeo[zi];
  };

  const useCards = ctx.params?.has?.('plcards') ? ctx.params.get('plcards') === '1' : !(ctx.quality?.trueLeaves ?? true);
  const tpl = [], rF = S.rand('bambooFar');   // r6: templates on their own stream (placement no longer depends on them)
  for (const P of TEMPLATES) { tpl.push(culmTemplate(rF, A, P, { cards: useCards })); if (tpl.length % 4 === 0) await (S.yield ? S.yield() : null); }
  await (S.yield ? S.yield() : null);
  // near-path twins (own rng stream, the stage-A placement sequence is untouched): sprays below 4.6 m are lod 0
  const rT = S.rand('bambooTrue');
  const useTrue = ctx.params?.has?.('pltrue') ? ctx.params.get('pltrue') !== '0' : (ctx.quality?.trueLeaves ?? true);
  const tplT = useTrue ? [] : null;
  if (useTrue) for (const P of TEMPLATES) { tplT.push(culmTemplate(rT, A, P, { trueBelow: useCards ? 4.6 : 3.4, cards: useCards })); if (tplT.length % 3 === 0) await (S.yield ? S.yield() : null); }
  S.stats.bambooTpl = { far: tpl.reduce((a, t) => a + t.leavesT.count, 0), near: tplT ? tplT.reduce((a, t) => a + t.leavesT.count, 0) : 0 };
  const nearPath = (x, z) => {
    for (const p of layout.PATHS) if (distToPolyline(x, z, p.pts) < 2.6 + p.width / 2) return true;
    for (const s of S.standpoints) if (Math.hypot(x - s[0], z - s[1]) < 3.0) return true;
    return false;
  };
  const rd = S.rand('bambooDrops');
  S.extraBeads = S.extraBeads || [];
  const _dv = new THREE.Vector3();

  const Z = layout.PLANT_ZONES.bamboo;
  const ZONES = [
    // r3: wall-backed groves 2-3x denser (clumped: dense rhizome clumps with open gaps between them)
    // r6 (a5-detail#12): the rear-yard grove (seen from the hall's rear windows) at 15-25 culms per 6 m: smaller, denser
    // clumps and only 0.8 m kept clear around the rear-yard standpoints (was 1.4 m: a 3 m hole in front of the wall)
    { poly: Z[0], Hmin: 5.8, Hmax: 8.8, dens: 5.2, purple: 0, newP: 0.08, clA: 1.15, wall: true, stand: 0.8, minSp: 0.11 },
    { poly: Z[1], Hmin: 5.0, Hmax: 7.6, dens: 3.0, purple: 0.0, newP: 0.06, clA: 3.0, wall: true },
    { poly: Z[2], Hmin: 3.4, Hmax: 5.2, dens: 2.6, purple: 0.85, newP: 0, clA: 3.2, wall: true },
    { poly: Z[3], Hmin: 6.0, Hmax: 9.0, dens: 2.6, purple: 0.0, newP: 0.06, clA: 3.2, wall: true },
    { poly: Z[4], Hmin: 3.6, Hmax: 5.6, dens: 2.2, purple: 0.35, newP: 0, clA: 3.0 },
    { poly: Z[5], Hmin: 5.0, Hmax: 7.4, dens: 3.0, purple: 0, newP: 0.08, clA: 2.8, wall: true },
  ];
  const G = layout.GARDEN;
  const avoid = [
    ...layout.SPECIMENS.filter((s) => s.sp === 'banana').map((s) => [s.pos[0], s.pos[1], 1.3]),
    ...layout.ROCKS.stoneShoots.map((p) => [p[0], p[1], 0.55]),
    ...layout.SPECIMENS.filter((s) => s.sp !== 'banana').map((s) => [s.pos[0], s.pos[1], 0.9]),
  ];
  const placed = [];          // [x, z] of every culm (min spacing)
  const tooClose = (x, z, d) => placed.some((q) => Math.abs(q[0] - x) < d && Math.abs(q[1] - z) < d && Math.hypot(q[0] - x, q[1] - z) < d);
  // standpoints: first-person POIs keep zn.stand (rear yard 0.8 m), screenshot / 运镜 camera views keep 1.5 m
  const viewPts = Object.values(layout.SHOT_VIEWS).filter((v) => v.pos[1] < 8).map((v) => [v.pos[0], v.pos[2]]);
  const poiPts = Object.values(layout.POIS).filter((v) => v.pos[1] < 8).map((v) => [v.pos[0], v.pos[2]]);
  const siteOk = (x, z, zn) => S.clear(x, z, 0.12) && S.soilFree(x, z, 0.06) && !avoid.some((a) => Math.hypot(x - a[0], z - a[1]) < a[2])
    && !poiPts.some((p) => Math.hypot(x - p[0], z - p[1]) < (zn?.stand ?? 1.4)) && !viewPts.some((p) => Math.hypot(x - p[0], z - p[1]) < Math.max(1.4, zn?.stand ?? 1.4) + 0.1);
  const shootSpots = [];
  const stats = { culms: 0, clumps: 0, broken: 0, yellow: 0, young: 0, newC: 0 };
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), SC = new THREE.Vector3(), P3 = new THREE.Vector3(), Ax = new THREE.Vector3(), QY = new THREE.Quaternion();
  const plant = (zn, x, z, hd, leanDir, leanAng, kind, purple) => {
    let ti;
    if (kind === 'new' || kind === 'dead') ti = T_NEW + (hd > 6.5 ? 0 : 1);
    else if (kind === 'young') ti = T_THIN + (hd > 2.9 ? 0 : 1);
    else if (kind === 'broken') ti = T_BROKEN + (hd > 6.8 ? 0 : 1);
    else if (kind === 'yellow') ti = T_SPARSE + (hd > 6.8 ? 0 : 1);
    else { let best = 1e9; for (let k = 0; k < 16; k++) { const d = Math.abs(TEMPLATES[k].H - hd) + r() * 0.5; if (d < best) { best = d; ti = k; } } }
    const near = tplT && nearPath(x, z);
    const T = near ? tplT[ti] : tpl[ti], P = TEMPLATES[ti];
    const sc = clamp(hd / P.H, 0.7, 1.25);
    let rw = (0.8 + r() * 0.4) * Math.pow(sc, 0.3);
    { const rr0 = P.R * sc * rw; if (rr0 > 0.025) rw *= 0.025 / rr0; else if (rr0 < 0.0075) rw *= 0.0075 / rr0; }
    const y = S.ground(x, z) - 0.05;
    // yaw (branch variety) then lean: rotate about the horizontal axis perpendicular to the lean direction
    QY.setFromAxisAngle(V(0, 1, 0), r() * 6.283);
    Ax.set(leanDir[1], 0, -leanDir[0]).normalize();
    Q.setFromAxisAngle(Ax, leanAng).multiply(QY);
    M.compose(P3.set(x, y, z), Q, SC.set(sc * rw, sc * (0.96 + r() * 0.08), sc * rw));
    let cc;
    if (purple) cc = r() < 0.18 ? [0.55, 0.47, 0.4] : [0.27 + r() * 0.06, 0.19 + r() * 0.04, 0.23 + r() * 0.05];
    else if (kind === 'new') cc = [0.95, 1.04, 1.04];
    else if (kind === 'yellow') cc = [1.06, 1.0, 0.74];          // r5: old culm, olive-grey, not ochre
    else if (kind === 'dead') cc = [1.0, 0.93, 0.74];
    else if (kind === 'broken') cc = [1.03, 0.95, 0.72];
    else { const q = r(); cc = q < 0.35 ? [0.92, 1.0, 0.86] : q < 0.6 ? [0.97, 1.03, 1.0] : q < 0.85 ? [1.02, 0.99, 0.8] : [1.07, 1.0, 0.72]; }
    const bri = 0.9 + r() * 0.18; cc = cc.map((v) => v * bri);
    const lk = (0.9 + r() * 0.16);
    let lc = purple ? [1.04 * lk, 1.08 * lk, 0.95 * lk] : [lk * (0.97 + r() * 0.06), lk, lk * (0.94 + r() * 0.08)];
    // r5 (art#22): old / sparse culms keep a green crown with only a faint olive cast (the yellow-crown speckle in the
    // rear yard read as autumn); the few dying culms are dull olive-straw, not yellow
    if (kind === 'yellow') lc = [1.05 * lk, 1.03 * lk, 0.88 * lk];
    if (kind === 'dead') lc = [1.06 * lk, 0.98 * lk, 0.74 * lk];
    const ZG = zoneOf(zn.i ?? 0), culmG = ZG.culms, leafTG = ZG.leaves;
    culmG.setPhase(x, z); culmG.append(T.culm, M, cc);
    if (T.leaves.count) { leafG.setPhase(x, z); leafG.append(T.leaves, M, lc); }
    if (T.leavesT.count) { leafTG.setPhase(x, z); leafTG.append(T.leavesT, M, lc); }
    if (near && T.leavesT.count) {
      stats.trueCulms = (stats.trueCulms || 0) + 1;
      if (T.leavesT.drops) for (const d of T.leavesT.drops) {
        _dv.copy(d.p).applyMatrix4(M);
        const br = 0.0011 + rd() * 0.0008;   // r6 (a5-detail#22): 2-4 mm drops
        S.extraBeads.push({ pos: [_dv.x, _dv.y - br * 0.95, _dv.z], scale: [br, br * 1.35, br], w: d.w, ph: leafTG.phase, lf: [2 + d.phase, d.lever * sc], low: true, src: leafTMat });   // fix1: src = wind of the leaf it rides
      }
    }
    placed.push([x, z]);
    stats.zone = stats.zone || []; stats.zone[zn.i ?? 0] = (stats.zone[zn.i ?? 0] || 0) + 1;
    S.occ.add(x, z, 0.12, 'culm');
    const rr = P.R * sc * rw;
    if (rr > 0.009) S.blockers.push([x, z, rr + 0.025, y, y + 2.4]);
    stats.culms++; if (kind === 'dead') stats.dead = (stats.dead || 0) + 1; if (kind === 'broken') stats.broken++; if (kind === 'yellow') stats.yellow++; if (kind === 'young') stats.young++; if (kind === 'new') stats.newC++;
  };
  ZONES.forEach((zn, i) => { zn.i = i; });
  for (const zn of ZONES) {
    await (S.yield ? S.yield() : null);
    const poly = zn.poly, b = polyBounds(poly), area = polyArea(poly);
    const sd = (x, z) => (pointInPolygon(x, z, poly) ? -1 : 1) * distToPolygonEdge(x, z, poly);
    // wall push: culms lean away from the boundary / cloud walls toward the light
    const wallPush = (x, z) => {
      const k = (d) => Math.max(0, 1 - d / 2.5);
      let ox = k(x - G.minX) - k(G.maxX - x), oz = k(z - G.minZ) - k(G.maxZ - z);
      if (Math.abs(x + 21.5) < 2.5 && z < 9) ox += (x > -21.5 ? 1 : -1) * k(Math.abs(x + 21.5));
      return [ox, oz];
    };
    // rhizome clumps: a few centres, culms gaussian around them, runners between, open gaps elsewhere
    const nCl = Math.max(2, Math.round(area / (zn.clA || 4.5)));
    const centres = scatter(r, b, nCl, (x, z) => (sd(x, z) < -0.25 && S.clear(x, z, 0.2) ? 1.6 : 0), 0.8);
    stats.clumps += centres.length;
    const Hz = (zn.Hmin + zn.Hmax) / 2;
    const clumpH = centres.map(() => lerp(zn.Hmin, zn.Hmax, 0.25 + 0.75 * r()));
    centres.forEach(([cx, cz], ci) => {
      const rc = 0.55 + r() * 0.8;
      const n = Math.max(3, Math.round(Math.PI * rc * rc * zn.dens * (0.9 + r() * 0.5)));
      let got = 0;
      for (let t = 0; t < n * 10 && got < n; t++) {
        const x = cx + r.gauss() * rc * 0.55, z = cz + r.gauss() * rc * 0.55;
        if (sd(x, z) > 0.5) continue;
        const dx = x - cx, dz = z - cz, d = Math.hypot(dx, dz) / rc;
        if (tooClose(x, z, d < 0.6 ? (zn.minSp ?? 0.13) : 0.16) || !siteOk(x, z, zn)) continue;
        const [wx, wz] = wallPush(x, z);
        let lx = dx / (d * rc + 1e-3) * (0.6 + d) + wx * 1.5 + (r() - 0.5) * 0.6, lz = dz / (d * rc + 1e-3) * (0.6 + d) + wz * 1.5 + (r() - 0.5) * 0.6;
        const ll = Math.hypot(lx, lz) || 1; lx /= ll; lz /= ll;
        const leanAng = (3 + 5 * Math.min(1, 0.3 + 0.7 * d * r() + 0.25 * r())) * Math.PI / 180;
        let hd = clumpH[ci] * (0.7 + 0.6 * r()) * lerp(1.06, 0.78, Math.min(1, d * d));
        const purple = r() < zn.purple;
        if (purple) hd = Math.min(hd, 5.2);
        let kind = 'normal';
        const q = r();
        if (q < 0.03 && d < 1.1) kind = 'broken';
        else if (q < 0.075 && d < 0.9) kind = 'yellow';
        else if (q < 0.09 && d < 0.9) kind = 'dead';
        else if (q < 0.105 + zn.newP && d < 0.9) kind = 'new';
        else if (d > 0.85 && r() < 0.32) { kind = 'young'; hd = 2.2 + r() * 1.2; }
        plant(zn, x, z, clamp(hd, 2.2, zn.Hmax * 1.12), [lx, lz], leanAng, kind, purple);
        got++;
        if (d > 0.75 && !purple && r() < 0.12) shootSpots.push([x + (r() - 0.5) * 0.7, z + (r() - 0.5) * 0.7]);
      }
    });
    // runners: sparse culms strung between neighbouring clumps
    for (let i = 0; i < centres.length; i++) for (let j = i + 1; j < centres.length; j++) {
      const [ax, az] = centres[i], [bx, bz] = centres[j], L = Math.hypot(bx - ax, bz - az);
      if (L > 4.2 || r() < 0.4) continue;
      for (let t = 0.8; t < L - 0.8; t += 0.55 + r() * 0.6) {
        if (r() < 0.45) continue;
        const u = t / L, x = lerp(ax, bx, u) + (r() - 0.5) * 0.35, z = lerp(az, bz, u) + (r() - 0.5) * 0.35;
        if (sd(x, z) > 0.3 || tooClose(x, z, 0.22) || !siteOk(x, z, zn)) continue;
        const [wx, wz] = wallPush(x, z);
        const lx = (r() - 0.5) + wx, lz = (r() - 0.5) + wz, ll = Math.hypot(lx, lz) || 1;
        plant(zn, x, z, Hz * (0.65 + 0.4 * r()), [lx / ll, lz / ll], (3 + 5 * r()) * Math.PI / 180, r() < 0.2 ? 'young' : 'normal', r() < zn.purple);
      }
    }
    // a few stray young culms just outside the grove edge (rhizomes wander)
    for (let k = 0, got = 0; k < 40 && got < 2 + Math.floor(r() * 3); k++) {
      const x = lerp(b[0] - 1, b[1] + 1, r()), z = lerp(b[2] - 1, b[3] + 1, r()), s = sd(x, z);
      if (s < 0.15 || s > 1.0 || tooClose(x, z, 0.3) || !siteOk(x, z, zn)) continue;
      const [wx, wz] = wallPush(x, z);
      const lx = (r() - 0.5) + wx, lz = (r() - 0.5) + wz, ll = Math.hypot(lx, lz) || 1;
      plant(zn, x, z, 2.2 + r() * 1.4, [lx / ll, lz / ll], (4 + 4 * r()) * Math.PI / 180, 'young', r() < zn.purple);
      if (r() < 0.5) shootSpots.push([x + (r() - 0.5) * 0.5, z + (r() - 0.5) * 0.5]);
      got++;
    }
    S.canopy.push({ poly, kind: 'bamboo' });
  }
  // 箨 fallen culm sheaths: papery straw cards curled on the grove floor (0-2 per culm, near its foot)
  let sheathLitter = 0;
  for (const [px, pz] of placed) {
    const nS = r() < 0.55 ? 1 + (r() < 0.35 ? 1 : 0) : 0;
    for (let k = 0; k < nS; k++) {
      const a = r() * 6.28, d = 0.1 + r() * 0.55, x = px + Math.cos(a) * d, z = pz + Math.sin(a) * d;
      if (!S.clear(x, z, 0.06)) continue;
      const y = S.ground(x, z) + 0.012, L = 0.12 + r() * 0.16, az = r() * 6.28;
      const dir = V(Math.cos(az), (r() - 0.3) * 0.15, Math.sin(az)).normalize();
      const sh = 0.75 + r() * 0.3;
      leafG.setPhase(x, z);
      leafStrip(leafG, { base: V(x, y, z).addScaledVector(dir, -L / 2), dir, up: V((r() - 0.5) * 0.4, 1, (r() - 0.5) * 0.4).normalize(), len: L, wid: L * (0.3 + r() * 0.25), segs: 3, cols: 3, fold: -0.6 - r() * 0.6, bend: (r() - 0.5) * 0.8, rect: A.sheath, tint: [sh * 1.05, sh * 0.95, sh * 0.8], bentDir: V(0, 1, 0), bent: 0.2, wfn: () => 0 });
      sheathLitter++;
    }
  }
  // shoots 竹笋 at the grove margins
  let shoots = 0;
  for (const [x, z] of shootSpots) {
    if (!S.clear(x, z, 0.1) || tooClose(x, z, 0.12)) continue;
    leafG.setPhase(x, z);
    shootGeo(leafG, r, A, x, S.ground(x, z) - 0.03, z, 0.12 + r() * 0.38, 0.03 + r() * 0.028);
    shoots++;
  }
  S.stats.bamboo = { ...stats, shoots, sheathLitter };
  return stats;
}
