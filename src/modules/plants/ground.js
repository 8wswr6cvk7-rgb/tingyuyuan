// plants/ground.js — Suzhou-garden ground layer (ROUND 2):
//  * a continuous MOSS CARPET draped on every planted soil cell: dark yellow-green velvet with 3 alpha-tested
//    shells (real fuzz at 1 m), coverage from clumped noise, fraying edges, a few damp-soil gaps; moss cushions
//    at rock feet, moss pads on rock tops
//  * 麦冬/沿阶草 (Ophiopogon) strips along every path, paving edge, foundation and wall base: real geometric
//    arching blades (not cards), 1-3 rows, near-continuous
//  * 吉祥草 (Reineckea) colonies and 蝴蝶花 (Iris japonica) under trees, fern drifts in shade, 麦冬 mats
//  * 石菖蒲 at rock feet by the water, taller shore grasses ONLY along the shore
//  * leaf litter under groves and trees, 虎耳草 on wet rock ledges, ferns in rockery crevices
// Rock positions come from the rocks-only rain-occlusion channel (ctx.rainOcc.rockHeightAt).
import * as THREE from 'three';
import {
  Geo, V, leafStrip, trueLeaf, leafLow, tube, instanced, pointInPolygon, distToPolyline, distToPolygonEdge,
  clamp, lerp, smoothstep, rotAxis, dirYawElev, noise, field, alongPolyline,
} from './lib.js';
import { makeAtlas, paintLeaf, SHAPES, twig, rgb, jit, mixc, leafPath, heightToNormal } from './tex.js';
import { plantMaterial, prepMesh } from './mat.js';
import { freeAfterUpload } from '../../core/baked.js';

const dirAng = (dx, dy) => Math.atan2(-dx, dy);
function inRect(c, h, x, y, w, hh, fn) {
  for (const g of [c, h]) { g.save(); g.beginPath(); g.rect(x, y, w, hh); g.clip(); }
  fn(); c.restore(); h.restore();
}

// ============================================================================ painters
/** One grass/strap blade filling a vertical strip (base at the top, tip at the bottom). */
function paintBlade(c, h, x0, y0, W, Hh, r, o) {
  const cx = x0 + W / 2, L = Hh - 4;
  const hw = (t) => (W * 0.5 - 1) * (t < 0.9 ? 1 : Math.pow((1 - t) / 0.1, 0.8));
  const path = leafPath(L, hw, { steps: 40 });
  c.save(); c.translate(cx, y0 + 2); h.save(); h.translate(cx, y0 + 2);
  const g = c.createLinearGradient(0, 0, 0, L);
  g.addColorStop(0, rgb(...o.base)); g.addColorStop(0.1, rgb(...mixc(o.base, o.c0, 0.6))); g.addColorStop(0.24, rgb(...o.c0));
  g.addColorStop(0.7, rgb(...o.c1)); g.addColorStop(o.tip ? 0.86 : 1, rgb(...(o.c2 || o.c1)));
  if (o.tip) g.addColorStop(1, rgb(...o.tip));
  c.fillStyle = g; c.fill(path);
  h.fillStyle = 'rgb(150,150,150)'; h.fill(path);
  c.save(); c.clip(path); h.save(); h.clip(path);
  // darker margins, paler midrib / channel, parallel veins
  const eg = c.createLinearGradient(-W / 2, 0, W / 2, 0);
  eg.addColorStop(0, rgb(10, 20, 6, o.edgeA ?? 0.35)); eg.addColorStop(0.25, rgb(0, 0, 0, 0)); eg.addColorStop(0.75, rgb(0, 0, 0, 0)); eg.addColorStop(1, rgb(10, 20, 6, o.edgeA ?? 0.35));
  c.fillStyle = eg; c.fillRect(-W / 2, 0, W, L);
  if (o.mid) { c.fillStyle = rgb(...o.mid, o.midA ?? 0.45); c.fillRect(-W * 0.07, 0, W * 0.14, L); h.fillStyle = o.groove ? 'rgb(118,118,118)' : 'rgb(182,182,182)'; h.fillRect(-W * 0.08, 0, W * 0.16, L); }
  for (let k = 1; k < (o.veins || 4); k++) {
    const f = (k / (o.veins || 4)) * 2 - 1;
    c.fillStyle = rgb(...mixc(o.c1, [200, 210, 150], 0.4), 0.12); c.fillRect(f * W * 0.42, 0, 1, L);
    h.fillStyle = 'rgba(134,134,134,0.8)'; h.fillRect(f * W * 0.42, 0, 1.2, L);
  }
  // mottling & a few necrotic flecks, sheen streak
  for (let i = 0; i < 26; i++) { c.fillStyle = r() < 0.5 ? rgb(180, 190, 110, 0.06) : rgb(20, 35, 10, 0.1); c.fillRect((r() - 0.5) * W, r() * L, 2 + r() * 4, 10 + r() * 60); }
  if (o.fleck) for (let i = 0; i < o.fleck; i++) { c.fillStyle = rgb(110 + r() * 40, 90 + r() * 20, 50, 0.6); c.beginPath(); c.ellipse((r() - 0.5) * W * 0.6, L * (0.3 + r() * 0.7), 1 + r() * 2, 2 + r() * 5, 0, 0, 6.3); c.fill(); }
  for (let i = 0; i < 18; i++) { const dy = r() * L, dr = 1.5 + r() * 2.5; const gg = h.createRadialGradient(0, dy, 0, 0, dy, dr); gg.addColorStop(0, 'rgb(240,240,240)'); gg.addColorStop(1, 'rgba(150,150,150,0)'); h.fillStyle = gg; h.beginPath(); h.arc((r() - 0.5) * W * 0.5, dy, dr, 0, 6.3); h.fill(); }
  c.restore(); h.restore();
  c.restore(); h.restore();
}

/** r6: ONE fern pinna per tile (base at the top = v0): once-pinnate = a falcate serrate leaflet; bipinnate = a
 *  rachilla with its pinnules (a 3-9 cm pinna, modelled as one leaflet on the frond's real rachis). */
function paintPinna(c, h, x0, y0, W, Hh, r, bip, o = {}) {
  const cx = x0 + W / 2, L = Hh - 10;
  if (!bip) {
    paintLeaf(c, h, cx, y0 + 4, 0, 1, {
      L, hw: (tt) => W * 0.4 * Math.pow(Math.sin(Math.PI * Math.pow(tt, 0.62)), 0.75) * (tt < 0.12 ? 1.12 : 1), asym: 0.25,
      serr: { n: 16, d: 0.05, from: 0.25 }, c0: o.c0 || [30, 58, 24], c1: o.c1 || [38, 68, 27],
      mid: { w: 4, col: o.mid || [90, 120, 60], a: 0.55, h: 170 }, veins: { n: 10, ang: 42, curve: 0.5, col: [80, 110, 50], w: 1.4, a: 0.32, h: 126 },
      sheen: 0.05, drops: { n: 1, r: 6 }, hgt: 150, mottle: { n: 6, a: 0.06 },
      brown: o.brown ? { a: 0.55, w: 4, col: [120, 96, 50] } : null, tipBrown: o.tip ? { len: o.tip, col: [128, 104, 60], a: 0.9 } : null,
    }, r);
    if (o.sori) for (let i = 0; i < 14; i++) {      // brown sori dots in rows near the margins
      const t = 0.2 + r() * 0.65, s2 = r() < 0.5 ? -1 : 1, x = cx + s2 * W * 0.22 * Math.sin(Math.PI * Math.pow(t, 0.62)), y = y0 + 4 + L * t;
      c.fillStyle = rgb(110, 84, 44, 0.75); c.beginPath(); c.arc(x, y, 3.2, 0, 6.3); c.fill();
    }
  } else {
    twig(c, h, [[cx, y0 + 4], [cx + (r() - 0.5) * 6, y0 + 4 + L * 0.5], [cx, y0 + 4 + L]], 5, 1.5, o.stem || [80, 90, 45]);
    const n2 = 9;
    for (let j = 0; j < n2; j++) {
      const tt = (j + 0.45) / (n2 + 0.3), qy = y0 + 4 + L * tt;
      for (const s2 of [-1, 1]) {
        const b = Math.PI / 2 - s2 * 1.05 + (r() - 0.5) * 0.08;
        paintLeaf(c, h, cx, qy, dirAng(Math.cos(b), Math.sin(b)), 1, {
          L: W * 0.44 * (1.08 - tt * 0.62), hw: SHAPES.oblong(W * 0.105 * (1.05 - tt * 0.4)), serr: { n: 5, d: 0.12 },
          c0: jit(o.c0 || [46, 80, 30], r, 6), c1: o.c1 || [54, 88, 34], mid: { w: 1.6, col: [100, 130, 60], a: 0.4, h: 160 }, hgt: 150,
          tipBrown: o.tip && r() < 0.5 ? { len: o.tip, col: [140, 116, 66], a: 0.9 } : null,
        }, r);
      }
    }
  }
}

function paintFern(c, h, x0, y0, W, Hh, r, bip) {
  const cx = x0 + W / 2, L = Hh - 10;
  const sway = (t) => Math.sin(t * 2.2) * W * 0.03;
  const rach = []; for (let i = 0; i <= 16; i++) { const t = i / 16; rach.push([cx + sway(t), y0 + 4 + L * t]); }
  twig(c, h, rach, 5, 1.5, bip ? [96, 84, 46] : [62, 72, 34]);
  const np = bip ? 22 : 17;
  for (let k = 0; k < np; k++) {
    const t = 0.1 + 0.88 * (k / np) + (r() - 0.5) * 0.01;
    const px = cx + sway(t), py = y0 + 4 + L * t;
    const size = Math.sin(Math.PI * Math.min(1, t * 1.05 + 0.05)) * (0.6 + 0.4 * (1 - t));
    for (const s of [-1, 1]) {
      const a = Math.PI / 2 - s * (bip ? 1.15 : 1.0) + (r() - 0.5) * 0.1;
      const dx = Math.cos(a), dy = Math.sin(a);
      if (!bip) {
        const pl = W * 0.42 * size, pw = 22 * (0.7 + 0.5 * size);
        paintLeaf(c, h, px, py + s * 2, dirAng(dx, dy), 1, {
          L: pl, hw: (tt) => pw * Math.pow(Math.sin(Math.PI * Math.pow(tt, 0.7)), 0.7) * (tt < 0.15 ? 1.15 : 1), asym: 0.25,
          serr: { n: 12, d: 0.05, from: 0.3 }, c0: jit([30, 58, 24], r, 5), c1: [36, 66, 26],
          mid: { w: 2, col: [90, 120, 60], a: 0.5, h: 166 }, veins: { n: 7, ang: 40, curve: 0.5, col: [80, 110, 50], w: 0.8, a: 0.3, h: 124 },
          sheen: 0.05, drops: { n: 1, r: 4 }, hgt: 150,
          brown: r() < 0.1 ? { a: 0.5, w: 2, col: [120, 96, 50] } : null,
        }, r);
      } else {
        const pl = W * 0.44 * size, n2 = 7;
        twig(c, h, [[px, py], [px + dx * pl, py + dy * pl]], 2, 0.8, [80, 90, 45]);
        for (let j = 0; j < n2; j++) {
          const tt = (j + 0.6) / (n2 + 0.5), qx = px + dx * pl * tt, qy = py + dy * pl * tt;
          for (const s2 of [-1, 1]) {
            const b = a + s2 * 1.0;
            paintLeaf(c, h, qx, qy, dirAng(Math.cos(b), Math.sin(b)), 1, {
              L: 16 * (1.1 - tt * 0.6) * (0.6 + size * 0.5), hw: SHAPES.oblong(5 * (0.7 + size * 0.4)), serr: { n: 4, d: 0.12 },
              c0: jit([46, 80, 30], r, 6), c1: [54, 88, 34], mid: { w: 1, col: [100, 130, 60], a: 0.4, h: 160 }, hgt: 150,
            }, r);
          }
        }
      }
    }
  }
}

function paintSaxLeaf(c, h, x0, y0, S, r) {
  const R = S * 0.44, cx = x0 + S / 2, top = y0 + S * 0.08;
  paintLeaf(c, h, cx, top, 0, 1, {
    L: R * 2, hw: (t) => R * Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2)) * (t < 0.08 ? 0.5 : 1), serr: { n: 14, d: 0.07 },
    c0: [32, 52, 26], c1: [40, 60, 30], edgeCol: [96, 56, 50], edgeW: 0.06, mottle: { n: 6, a: 0.12 }, hgt: 150,
    petiole: { len: S * 0.08, w: 4, col: [140, 80, 70] },
  }, r);
  for (const [g, isH] of [[c, false], [h, true]]) {
    g.save(); g.translate(cx, top); g.clip(leafPath(R * 2, (t) => R * Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2))));
    for (let k = 0; k < 9; k++) {
      const a = -1.3 + (k / 8) * 2.6;
      g.strokeStyle = isH ? 'rgba(118,118,118,1)' : rgb(170, 190, 170, 0.38); g.lineWidth = isH ? 3 : 4;
      g.beginPath(); g.moveTo(0, R * 0.25); g.lineTo(Math.sin(a) * R * 1.1, R * 0.25 + Math.cos(a) * R * 1.1); g.stroke();
    }
    if (!isH) for (let i = 0; i < 300; i++) { g.fillStyle = rgb(170, 180, 160, 0.18); g.fillRect((r() * 2 - 1) * R, r() * R * 2, 1, 1); }
    g.restore();
  }
}

function paintSaxFlowers(c, h, x0, y0, W, Hh, r) {
  const cx = x0 + W / 2;
  twig(c, h, [[cx, y0 + 2], [cx + 4, y0 + Hh * 0.5], [cx, y0 + Hh * 0.95]], 3, 1.5, [140, 90, 80]);
  for (let i = 0; i < 12; i++) {
    const t = 0.2 + r() * 0.75, py = y0 + Hh * t, s = r() < 0.5 ? -1 : 1, len = 20 + r() * 40;
    const ex = cx + s * len, ey = py + 15;
    twig(c, h, [[cx, py], [ex, ey]], 1.5, 1, [140, 90, 80]);
    c.fillStyle = rgb(248, 246, 240);
    for (let k = 0; k < 3; k++) { c.beginPath(); c.ellipse(ex + (k - 1) * 4, ey - 4, 2.2, 3.5, (k - 1) * 0.5, 0, 6.3); c.fill(); }
    for (const q of [-1, 1]) { c.beginPath(); c.ellipse(ex + q * 4, ey + 8, 2.5, 9, q * 0.35, 0, 6.3); c.fill(); }
    c.fillStyle = rgb(220, 120, 120); c.beginPath(); c.arc(ex, ey - 4, 1.4, 0, 6.3); c.fill();
  }
}

function paintLitter(c, h, x0, y0, W, Hh, r, kind) {
  const cx = x0 + W / 2;
  const K = {
    bamboo: { L: Hh * 0.9, hw: SHAPES.lanceolate(W * 0.14), c0: [150, 128, 80], c1: [136, 112, 66] },
    brown: { L: Hh * 0.7, hw: SHAPES.elliptic(W * 0.34), c0: [92, 66, 40], c1: [80, 58, 34] },
    camphor: { L: Hh * 0.62, hw: SHAPES.ovate(W * 0.3), c0: [126, 72, 42], c1: [108, 62, 38] },   // r5: browner (June litter)
    yellow: { L: Hh * 0.66, hw: SHAPES.elliptic(W * 0.3), c0: [164, 132, 62], c1: [150, 118, 54] },
    dark: { L: Hh * 0.8, hw: SHAPES.lanceolate(W * 0.2), c0: [62, 48, 30], c1: [54, 42, 28] },
    green: { L: Hh * 0.7, hw: SHAPES.elliptic(W * 0.3), c0: [78, 92, 42], c1: [90, 98, 46] },
  }[kind];
  if (kind === 'maple') {
    const p = new Path2D(); const R = W * 0.44, cy = y0 + Hh * 0.45;
    for (let i = 0; i <= 200; i++) {
      const a = (i / 200) * Math.PI * 2; const f = (a / (Math.PI * 2)) * 5 % 1;
      const rr = R * (0.4 + 0.6 * Math.pow(Math.sin(Math.PI * f), 0.6)) * (1 - 0.15 * Math.max(0, Math.cos(a)));
      const x = cx + Math.sin(a) * rr, y = cy + Math.cos(a) * rr; if (i) p.lineTo(x, y); else p.moveTo(x, y);
    }
    c.fillStyle = rgb(120, 36, 24); c.fill(p); h.fillStyle = 'rgb(150,150,150)'; h.fill(p);
    c.strokeStyle = rgb(90, 26, 18, 0.7); c.lineWidth = 2;
    for (let k = 0; k < 5; k++) { const a = (k / 5) * Math.PI * 2 + Math.PI / 5; c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx + Math.sin(a) * R, cy + Math.cos(a) * R); c.stroke(); }
    twig(c, h, [[cx, cy], [cx, y0 + Hh * 0.98]], 3, 1.5, [100, 34, 22]);
    return;
  }
  if (kind === 'twig') { // fallen twig with a forked side shoot
    twig(c, h, [[x0 + 8, y0 + 6], [cx + 6, y0 + Hh * 0.5], [cx - 4, y0 + Hh - 8]], 6, 3, [74, 58, 42]);
    twig(c, h, [[cx + 4, y0 + Hh * 0.45], [x0 + W - 10, y0 + Hh * 0.62]], 3, 1.5, [80, 64, 46]);
    return;
  }
  paintLeaf(c, h, cx, y0 + 4, 0, 1, { ...K, mid: { w: 2, col: mixc(K.c0, [60, 40, 20], 0.4), a: 0.6, h: 160 }, veins: kind === 'bamboo' ? null : { n: 6, ang: 50, curve: 0.4, col: mixc(K.c0, [60, 40, 20], 0.4), w: 1, a: 0.4, h: 124 }, mottle: { n: 8, a: 0.2, c2: [60, 40, 20] }, spots: { n: 6, r: 2, col: [60, 40, 25] }, holes: { n: r() < 0.5 ? 2 : 0, r: 3 }, hgt: 150 }, r);
}

function paintViolet(c, h, x0, y0, S, r) { // heart-shaped 堇菜 leaf on a petiole (petiole at tile top)
  const cx = x0 + S / 2, top = y0 + S * 0.3, R = S * 0.33;
  twig(c, h, [[cx, y0 + 2], [cx, top + 6]], 3, 2, [90, 100, 50]);
  paintLeaf(c, h, cx, top, 0, 1, {
    L: R * 1.9, hw: (t) => R * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.7)), 0.7) * (t < 0.12 ? 0.75 + t * 2 : 1), serr: { n: 16, d: 0.05 },
    c0: jit([46, 76, 30], r, 6), c1: [52, 82, 32], mid: { w: 3, col: [110, 140, 70], a: 0.5, h: 165 },
    veins: { n: 5, ang: 45, curve: 0.6, col: [100, 130, 60], w: 1.2, a: 0.3, h: 124 }, drops: { n: 3, r: 5 }, hgt: 150,
  }, r);
}

function paintGroundAtlas(renderer, r) {
  const A = makeAtlas(renderer, 2048, 2048, (c, h) => {
    // 16 blade strips 64 x 1024
    const B = [
      { base: [176, 186, 150], c0: [26, 46, 20], c1: [30, 52, 22], mid: [70, 92, 50], groove: true, veins: 3 },            // 麦冬
      { base: [170, 176, 140], c0: [28, 50, 22], c1: [34, 58, 24], mid: [74, 96, 52], groove: true, veins: 3 },
      { base: [176, 186, 150], c0: [28, 48, 20], c1: [36, 56, 24], c2: [60, 66, 30], tip: [130, 108, 62], mid: [70, 92, 50], groove: true, fleck: 3 },
      { base: [168, 172, 140], c0: [40, 58, 24], c1: [58, 70, 30], c2: [90, 88, 44], tip: [140, 118, 70], mid: [90, 100, 60], groove: true, fleck: 6 },
      { base: [190, 160, 160], c0: [46, 78, 30], c1: [54, 88, 34], mid: [110, 140, 74], veins: 5 },                       // 吉祥草 (pinkish base)
      { base: [196, 168, 166], c0: [50, 82, 32], c1: [60, 94, 36], mid: [116, 146, 80], veins: 5 },
      { base: [190, 162, 160], c0: [48, 78, 30], c1: [58, 86, 34], c2: [80, 90, 40], tip: [150, 128, 76], mid: [110, 140, 74], veins: 5, fleck: 4 },
      { base: [190, 196, 150], c0: [40, 76, 28], c1: [48, 88, 32], mid: [150, 176, 110], midA: 0.6, veins: 2 },          // 石菖蒲
      { base: [186, 190, 146], c0: [44, 80, 30], c1: [54, 92, 34], c2: [70, 96, 38], tip: [150, 130, 80], mid: [150, 176, 110], midA: 0.6, veins: 2 },
      { base: [170, 180, 130], c0: [60, 96, 34], c1: [70, 108, 40], mid: [120, 150, 80], veins: 9, edgeA: 0.2 },          // 蝴蝶花 iris
      { base: [176, 184, 136], c0: [64, 100, 36], c1: [76, 112, 42], c2: [84, 112, 44], tip: [140, 130, 76], mid: [120, 150, 80], veins: 9, edgeA: 0.2 },
      { base: [150, 150, 110], c0: [54, 84, 36], c1: [70, 98, 42], c2: [110, 112, 60], tip: [170, 150, 96], mid: [120, 140, 80], veins: 5 }, // shore grass
      { base: [150, 150, 110], c0: [58, 88, 38], c1: [76, 102, 44], mid: [126, 146, 84], veins: 5 },
      { base: [150, 140, 100], c0: [80, 96, 46], c1: [120, 116, 64], c2: [150, 134, 84], tip: [176, 156, 104], mid: [150, 150, 96], veins: 5, fleck: 8 },
      { base: [140, 120, 86], c0: [120, 100, 64], c1: [134, 112, 70], c2: [146, 124, 78], mid: [160, 140, 96], veins: 3, fleck: 10, edgeA: 0.2 },   // dead straw
      { base: [180, 190, 140], c0: [56, 92, 34], c1: [70, 108, 40], mid: [120, 150, 84], veins: 3 },                     // young bright
    ];
    B.forEach((o, i) => inRect(c, h, i * 64, 0, 64, 1024, () => paintBlade(c, h, i * 64, 0, 64, 1024, r, o)));
    // r6 (client: real leaves, no painted frond cards): pinna tiles 256 x 512 (the fronds are modelled: rachis + pinnae)
    const PIN = [[false, {}], [false, { c0: [34, 62, 26], c1: [44, 74, 30], sori: true }], [false, { c0: [52, 86, 30], c1: [64, 98, 36], mid: [120, 150, 80] }], [false, { c0: [40, 64, 26], c1: [58, 70, 30], tip: 0.25, brown: true }],
      [true, {}], [true, { c0: [40, 72, 28], c1: [50, 80, 30] }], [true, { c0: [60, 96, 34], c1: [70, 104, 38] }], [true, { c0: [56, 74, 30], c1: [74, 80, 36], tip: 0.35, stem: [100, 90, 50] }]];
    PIN.forEach(([bip, o], i) => { const x = 1024 + (i % 4) * 256, y = Math.floor(i / 4) * 512; inRect(c, h, x, y, 256, 512, () => paintPinna(c, h, x, y, 256, 512, r, bip, o)); });
    for (let k = 0; k < 3; k++) { const sx = (k % 2) * 256, sy = 1024 + Math.floor(k / 2) * 256; inRect(c, h, sx, sy, 256, 256, () => paintSaxLeaf(c, h, sx, sy, 256, r)); }
    inRect(c, h, 256, 1280, 256, 256, () => paintSaxFlowers(c, h, 256, 1280, 256, 256, r));
    const kinds = ['bamboo', 'bamboo', 'maple', 'brown', 'camphor', 'yellow', 'dark', 'bamboo', 'green', 'twig', 'camphor', 'brown'];
    kinds.forEach((k, i) => { const sx = 512 + (i % 6) * 128, sy = 1024 + Math.floor(i / 6) * 256; inRect(c, h, sx, sy, 128, 256, () => paintLitter(c, h, sx, sy, 128, 256, r, k)); });
    for (let k = 0; k < 2; k++) inRect(c, h, 1280 + k * 256, 1024, 256, 256, () => paintViolet(c, h, 1280 + k * 256, 1024, 256, r));
  }, { bg: [36, 58, 26], normal: 2.2, name: 'ground' });
  const s = (x, y, w, hh) => A.uv(x + 1, y + 1, x + w - 1, y + hh - 1);
  const bl = (i) => A.uv(i * 64 + 2, 2, i * 64 + 62, 1022);
  A.r = {
    oph: [bl(0), bl(1), bl(0), bl(1), bl(0), bl(1), bl(0), bl(1), bl(0), bl(2)], rein: [bl(4), bl(5), bl(4), bl(6)], acorus: [bl(7), bl(7), bl(8)],
    iris: [bl(9), bl(9), bl(10)], grass: [bl(11), bl(12), bl(13)], straw: bl(14), young: bl(15),
    pinna: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => s(1024 + (i % 4) * 256, Math.floor(i / 4) * 512, 256, 512)),
    sax: [s(0, 1024, 256, 256), s(256, 1024, 256, 256), s(0, 1280, 256, 256)], saxFl: s(256, 1280, 256, 256),
    litter: Array.from({ length: 12 }, (_, i) => s(512 + (i % 6) * 128, 1024 + Math.floor(i / 6) * 256, 128, 256)),
    violet: [s(1280, 1024, 256, 256), s(1536, 1024, 256, 256)],
  };
  return A;
}

/** Tileable moss texture: RGB = moss colour, A = shoot height (drives the shells); + normal map.
 *  Two populations: a continuous feathery carpet (Hypnum/Thuidium, low) and scattered cushions (taller). */
function makeMossTex(r) {
  const N = 512, data = new Uint8Array(N * N * 4), hgt = new Float32Array(N * N);
  const col = new Float32Array(N * N * 3);
  for (let i = 0; i < N * N; i++) { col[i * 3] = 0.035; col[i * 3 + 1] = 0.045; col[i * 3 + 2] = 0.016; hgt[i] = 0.04; }
  // linear albedo: deep olive .. yellow-green (wet moss under overcast reads ~ sRGB 60-100 green)
  const PAL = [[0.11, 0.14, 0.032], [0.085, 0.118, 0.026], [0.066, 0.096, 0.021], [0.125, 0.145, 0.036], [0.078, 0.09, 0.028], [0.058, 0.084, 0.02], [0.1, 0.13, 0.03]];
  const stamp = (x, y, sr, sh, c, tint) => {
    const R = Math.ceil(sr);
    for (let oy = -R; oy <= R; oy++) for (let ox = -R; ox <= R; ox++) {
      const dd = Math.hypot(ox, oy); if (dd > sr) continue;
      const px = ((Math.floor(x) + ox) % N + N) % N, py = ((Math.floor(y) + oy) % N + N) % N, i = py * N + px;
      const hh = sh * (1 - 0.45 * dd / sr);
      if (hh > hgt[i]) {
        hgt[i] = hh; const lit = 0.7 + 0.5 * hh;
        col[i * 3] = c[0] * tint * lit; col[i * 3 + 1] = c[1] * tint * lit; col[i * 3 + 2] = c[2] * tint * lit;
      }
    }
  };
  // 1. feathery carpet: short pinnate shoots (a stalk of tiny dots) at random angles, everywhere
  const regions = 70, regC = [];
  for (let k = 0; k < regions; k++) regC.push([r() * N, r() * N, PAL[Math.floor(r() * PAL.length)]]);
  const palAt = (x, y) => {
    let best = 1e9, c = PAL[0];
    for (const [cx, cy, cc] of regC) { let dx = Math.abs(x - cx), dy = Math.abs(y - cy); dx = Math.min(dx, N - dx); dy = Math.min(dy, N - dy); const d = dx * dx + dy * dy; if (d < best) { best = d; c = cc; } }
    return c;
  };
  for (let k = 0; k < 9000; k++) {
    const x0 = r() * N, y0 = r() * N, a = r() * 6.283, len = 5 + r() * 9, c = palAt(x0, y0), tint = 0.8 + r() * 0.4, h0 = 0.18 + r() * 0.22;
    for (let t = 0; t <= len; t += 1.2) {
      const x = x0 + Math.cos(a) * t, y = y0 + Math.sin(a) * t, w = 1.3 * (1 - t / (len + 2));
      stamp(x, y, 0.8 + w * 0.6, h0 * (1 - 0.3 * t / len), c, tint);
      if (((t * 1.7) | 0) % 2 === 0) for (const sgn of [-1, 1]) stamp(x + Math.cos(a + sgn * 1.2) * 2.2 * w, y + Math.sin(a + sgn * 1.2) * 2.2 * w, 0.7, h0 * 0.85, c, tint * 1.05);
    }
  }
  // 2. cushions: small domes of upright shoots (Bryum/Leucobryum), taller => they reach into the shells
  for (let k = 0; k < 150; k++) {
    const cx = r() * N, cy = r() * N, R = 5 + r() * 16, base = PAL[Math.floor(r() * PAL.length)], top = 0.5 + r() * 0.5;
    const n = Math.round(R * R * 0.9);
    for (let s = 0; s < n; s++) {
      const a = r() * 6.283, d = Math.sqrt(r()) * R;
      stamp(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 0.9 + r() * 1.0, top * (1 - 0.5 * (d / R) * (d / R)) * (0.75 + r() * 0.25), base, 0.85 + r() * 0.35);
    }
  }
  // 3. red-brown sporophyte setae, dead brown flecks, a few soil specks
  for (let k = 0; k < 380; k++) {
    const x = Math.floor(r() * N), y = Math.floor(r() * N), dead = r() < 0.5;
    const c = dead ? [0.09, 0.065, 0.03] : [0.15, 0.055, 0.028];
    for (let t = 0; t < (dead ? 3 : 2); t++) { const j = ((y + t) % N) * N + x; col[j * 3] = c[0]; col[j * 3 + 1] = c[1]; col[j * 3 + 2] = c[2]; hgt[j] = Math.max(hgt[j], dead ? 0.35 : 0.95); }
  }
  for (let k = 0; k < 60; k++) {
    const x = r() * N, y = r() * N, rr = 1.5 + r() * 3;
    for (let oy = -4; oy <= 4; oy++) for (let ox = -4; ox <= 4; ox++) {
      if (Math.hypot(ox, oy) > rr) continue;
      const j = ((Math.floor(y) + oy + N) % N) * N + ((Math.floor(x) + ox + N) % N);
      hgt[j] = 0.02; col[j * 3] = 0.04; col[j * 3 + 1] = 0.032; col[j * 3 + 2] = 0.02;
    }
  }
  for (let i = 0; i < N * N; i++) {
    data[i * 4] = Math.round(Math.pow(clamp(col[i * 3], 0, 1), 1 / 2.2) * 255);
    data[i * 4 + 1] = Math.round(Math.pow(clamp(col[i * 3 + 1], 0, 1), 1 / 2.2) * 255);
    data[i * 4 + 2] = Math.round(Math.pow(clamp(col[i * 3 + 2], 0, 1), 1 / 2.2) * 255);
    data[i * 4 + 3] = Math.round(clamp(hgt[i], 0, 1) * 255);
  }
  const map = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter; map.minFilter = THREE.LinearMipmapLinearFilter; map.generateMipmaps = true; map.anisotropy = 8; map.needsUpdate = true;
  const hd = new Uint8Array(N * N * 4); for (let i = 0; i < N * N; i++) hd[i * 4] = data[i * 4 + 3];
  const normalMap = heightToNormal(hd, N, N, 4.0, true);
  return { map, normalMap };
}

function mossMaterial(ctx, M) {
  const m = plantMaterial(ctx, {
    name: 'moss', map: M.map, normalMap: M.normalMap, normalScale: 1.0, roughness: 0.82, specular: 0.4, wet: 0.7,
    alphaTest: 0.5, side: THREE.FrontSide, bent: 0, transl: 0.08, translTint: [1.1, 1.1, 0.6], clearcoat: 0.12, ccRough: 0.35, ccNormalScale: 0.6,
    sheen: 0.32, sheenColor: [0.3, 0.34, 0.14], sheenRoughness: 0.5, alphaMip: 0, under: [1, 1, 1], color: 0xd8dcd0,
  });
  m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -2;
  // r7 s3 matint: the carpet joins the ground reflectance switches (terrain/ground.js mtDefines). ?mtrefl (on with ?mtsoil, =0 off):
  // wet moss per component in the live view - shoot tops stay matte, only the low shoots / gaps keep the rain film (was one wet
  // gloss over the whole carpet, roughness .82 -> .45 + clear coat; the tracer already makes the carpet matte: materials.js
  // pmmossmatte). ?mtdebug=spec: carpet albedo 0 too (colour black reaches the tracer as well), so the reflectance view covers it.
  const P = ctx.params || new URLSearchParams();
  const mossRefl = P.get('mtsoil') !== '0' && P.get('mtrefl') !== '0';   // client 11-05: DEFAULT ON with ?mtsoil
  if (P.get('mtdebug') === 'spec') m.color.setRGB(0, 0, 0);
  // r3b: the carpet writes the prepass too (same coverage erosion via plMoss, same polygon offset as the colour pass)
  m.userData.plUniforms.plMoss.value = 1;
  const pre = m.userData.plPrepass; pre.polygonOffset = true; pre.polygonOffsetFactor = -1; pre.polygonOffsetUnits = -2;
  pre.side = THREE.DoubleSide;   // same program as every other plant prepass (FrontSide would compile a new one)
  const prev = m.onBeforeCompile;
  const noiseTex = ctx.noiseTexture || null;
  m.onBeforeCompile = (sh, rr) => {
    prev(sh, rr);
    // r5 (detail#14): the 0.6 m moss tile read as a repeating yellow-green blotch pattern at 1-3 m. Three rotated /
    // rescaled lookups of the same tile are blended by world-space value noise (~1 m and ~1.8 m cells) and a 4 m
    // value / hue drift is laid over them (damp olive <-> yellow-green), so no two metres repeat. Height (alpha =
    // shell coverage) blends with the colour. Colour pass only: the prepass keeps the plain lookup (shells 1-3 cm).
    if (noiseTex) {
      sh.uniforms.plNoise = { value: noiseTex };
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
uniform sampler2D plNoise;`)
        .replace('#include <map_fragment>', `#ifdef USE_MAP
  {
    vec2 mW = vMapUv * 0.6;
    vec2 mU2 = mat2( 0.788, 0.616, -0.616, 0.788 ) * vMapUv * 0.69 + vec2( 0.31, 0.77 );
    vec2 mU3 = mat2( -0.416, 0.909, -0.909, -0.416 ) * vMapUv * 1.31 + vec2( 0.53, 0.19 );
    float mN1 = texture2D( plNoise, mW * 0.13 ).r, mN2 = texture2D( plNoise, mW * 0.071 + vec2( 0.37, 0.11 ) ).r;
    vec4 mS = texture2D( map, vMapUv );
    mS = mix( mS, texture2D( map, mU2 ), smoothstep( 0.4, 0.6, mN1 ) );
    mS = mix( mS, texture2D( map, mU3 ), smoothstep( 0.42, 0.62, mN2 ) * 0.75 );
    diffuseColor *= mS;
    float mV = texture2D( plNoise, mW * 0.031 + vec2( 0.71, 0.29 ) ).r;
    diffuseColor.rgb *= mix( vec3( 0.8, 0.86, 0.92 ), vec3( 1.12, 1.07, 0.84 ), smoothstep( 0.25, 0.75, mV ) );
  }
#endif`);
    }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 mossA;\nvarying vec2 vMossA;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMossA = mossA;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vMossA;' + (mossRefl ? '\n#define MT_MOSS_REFL\nfloat mtMossH = 1.0;' : ''))
      .replace('#include <alphatest_fragment>', `{
    float plH = diffuseColor.a;
    #ifdef MT_MOSS_REFL
      mtMossH = plH;
    #endif
    // coverage erodes the carpet from its edges through the lowest shoots first; shells keep only the tallest
    diffuseColor.a = clamp( ( plH - vMossA.y - ( 1.0 - vMossA.x ) * 0.95 ) * 14.0 + 0.5, 0.0, 1.0 );
    diffuseColor.rgb *= mix( vec3( 0.82, 0.86, 0.8 ), vec3( 1.12, 1.1, 0.92 ), clamp( vMossA.y * 1.4 + plH * 0.35, 0.0, 1.0 ) );
  }
  #include <alphatest_fragment>`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
  #ifdef MT_MOSS_REFL
  {
    float mtW = clamp( plWet * plWetAmt, 0.0, 1.0 ), mtTip = smoothstep( 0.35, 0.7, mtMossH );
    material.roughness = mix( material.roughness, max( material.roughness, 0.85 ), mtTip * mtW );
    #ifdef USE_CLEARCOAT
      material.clearcoat *= 1.0 - 0.85 * mtTip;
    #endif
  }
  #endif`);
  };
  m.customProgramCacheKey = () => 'plmoss4' + (noiseTex ? 'N' : '') + (mossRefl ? 'R' : '');
  return m;
}

/**
 * r3: moss patch CONFORMING to a rock top: a small grid draped on the rendered rock height map (5 cm), two
 * shells, coverage fading to a frayed edge; quads that would bridge a rock edge are dropped.
 */
function mossPatch(gm, r, x0, z0, R, hAt) {
  const N = 7, step = (2 * R) / (N - 1);
  const H = new Float32Array(N * N), use = new Uint8Array(N * N), cov = new Float32Array(N * N);
  const ph = r() * 9;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = x0 - R + i * step, z = z0 - R + j * step, k = j * N + i;
    const h = hAt(x, z); if (h < -50) continue;
    const d = Math.hypot(x - x0, z - z0) / R;
    const c = (1 - d * d) * (0.5 + 0.75 * noise.noise2(x * 6 + ph, z * 6) + 0.3 * noise.noise2(x * 17 - ph, z * 17)) + 0.05;
    if (c <= 0.02) continue;
    H[k] = h; use[k] = 1; cov[k] = clamp(c, 0, 1);
  }
  const tintC = CUSHION_TINTS[Math.floor(r() * CUSHION_TINTS.length)];
  const uo = r() * 7, vo = r() * 7;
  for (const [off, lev] of [[0.006, 0.0], [0.014, 0.42]]) {
    const idx = new Int32Array(N * N).fill(-1);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i; if (!use[k]) continue;
      const hl = i > 0 && use[k - 1] ? H[k - 1] : H[k], hr = i < N - 1 && use[k + 1] ? H[k + 1] : H[k];
      const hd = j > 0 && use[k - N] ? H[k - N] : H[k], hu = j < N - 1 && use[k + N] ? H[k + N] : H[k];
      const nn = V(-(hr - hl) / (2 * step), 1, -(hu - hd) / (2 * step)).normalize();
      const x = x0 - R + i * step, z = z0 - R + j * step;
      idx[k] = gm.g.vert(x + nn.x * off, H[k] + nn.y * off, z + nn.z * off, nn.x, nn.y, nn.z, x / 0.6 + uo, z / 0.6 + vo, tintC[0], tintC[1], tintC[2], 0);
      gm.a.push(cov[k], lev);
    }
    for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
      const a = idx[j * N + i], b = idx[j * N + i + 1], c = idx[(j + 1) * N + i + 1], d = idx[(j + 1) * N + i];
      if (a < 0 || b < 0 || c < 0 || d < 0) continue;
      const hs = [H[j * N + i], H[j * N + i + 1], H[(j + 1) * N + i + 1], H[(j + 1) * N + i]];
      if (Math.max(...hs) - Math.min(...hs) > step * 1.1) continue;     // would bridge a rock edge
      gm.g.quad(a, d, c, b);
    }
  }
}

// ============================================================================ templates (Geo, instanced later)
/**
 * Fountain tuft of real arching blades. o: n, h (blade length), w (blade width m), r (base radius), el [min,max] start elevation,
 * arch (rad of droop over the length), cols (2 flat, 3 V-folded), rects, straw (fraction of dead blades), wind
 */
function bladeTuft(r, A, o) {
  const g = new Geo(); const n = o.n, H = o.h;
  for (let i = 0; i < n; i++) {
    const a = r() * 6.283;
    const inner = r();                                       // 0 = centre (upright) .. 1 = rim (splayed)
    const el = lerp(o.el[1], o.el[0], Math.pow(inner, 0.7)) + (r() - 0.5) * 0.12;
    const len = H * (0.6 + 0.5 * r()) * (1 - 0.25 * inner);
    const dir = dirYawElev(a, el);
    const side = V(-Math.sin(a), 0, Math.cos(a));
    const up = side.clone().cross(dir).normalize();
    rotAxis(up, dir, (r() - 0.5) * 0.7);
    const dead = r() < (o.straw ?? 0);
    const rect = dead ? A.r.straw : o.rects[Math.floor(r() * o.rects.length)];
    const base = V(Math.cos(a) * o.r * inner, -0.02, Math.sin(a) * o.r * inner);
    const ao = (0.55 + 0.45 * (1 - inner * 0.4)) * (0.88 + r() * 0.2);
    leafStrip(g, {
      base, dir, up, len, wid: o.w * (0.8 + r() * 0.4), segs: o.segs ?? 4, cols: o.cols ?? 2, fold: o.fold ?? 0,
      bend: (o.arch ?? 1.2) * (0.6 + 0.6 * r()) * (0.5 + inner), bendPow: 1.6, twist: (r() - 0.5) * (o.twist ?? 0.8),
      taper: (t) => (t < 0.08 ? 0.6 + t * 5 : 1), rect,
      tint: (t) => { const k = lerp(0.5, 1.0, Math.min(1, t * 2.2)) * ao; return dead ? [k * 1.05, k, k * 0.9] : [k, k * (1.0 + 0.03 * inner), k * 0.97]; },
      bentDir: V(Math.cos(a) * 0.35, 1, Math.sin(a) * 0.35).normalize(), bent: 0.5,
      wfn: (p, t) => (o.wind ?? 0.1) * t * t,
    });
  }
  return g;
}
/** 石菖蒲 / iris: flattened fans of sword leaves (equitant) */
function fanTuft(r, A, o) {
  const g = new Geo(); const H = o.h;
  for (let f = 0; f < o.fans; f++) {
    const fa = r() * 6.28, fd = r() * o.r, fyaw = r() * 3.14;
    const n = o.leaves[0] + Math.floor(r() * (o.leaves[1] - o.leaves[0] + 1));
    for (let k = 0; k < n; k++) {
      const off = (k - (n - 1) / 2) / n;
      const el = 1.4 - Math.abs(off) * (o.splay ?? 1.0) + (r() - 0.5) * 0.12;
      const yaw = fyaw + (off < 0 ? Math.PI : 0);
      const len = H * (1 - Math.abs(off) * 0.55) * (0.8 + r() * 0.35);
      const base = V(Math.cos(fa) * fd + Math.cos(fyaw) * off * 0.025, -0.03, Math.sin(fa) * fd + Math.sin(fyaw) * off * 0.025);
      const dir = dirYawElev(yaw, el);
      const up = V(-Math.sin(fyaw + 1.57), 0, Math.cos(fyaw + 1.57));
      leafStrip(g, {
        base, dir, up, len, wid: o.w * (0.85 + r() * 0.3), segs: 4, cols: 3, fold: 0.22, bend: (o.arch ?? 0.4) * (0.4 + Math.abs(off) * 2) * (0.6 + r() * 0.8), bendPow: 1.5,
        twist: (r() - 0.5) * 0.5, taper: (t) => (t < 0.06 ? 0.7 : 1), rect: o.rects[Math.floor(r() * o.rects.length)],
        tint: (t) => { const k = lerp(0.55, 1.0, Math.min(1, t * 2)); return [k, k, k * 0.96]; },
        bentDir: V(0, 1, 0), bent: 0.3, wfn: (p, t) => (o.wind ?? 0.1) * t * t,
      });
    }
  }
  return g;
}
/**
 * r6 (client complaint: flat painted slabs -> real leaves): a fern crown of MODELLED fronds. Each frond = a stipe /
 * rachis tube along the arching, drooping frond curve and 13-16 pairs of individual pinnae (trueLeaf 4 x 3 for the
 * larger ones, the 5-vertex leafLow for the small basal / apical ones), each with its own angle to the rachis, fold,
 * droop and twist; the pinna tile is once-pinnate (kind 0) or a bipinnate pinna with its pinnules (kind 1).
 * Fiddlehead fronds (young) stand steeper with small pinnae and a coiled tip.
 */
function fernTpl(r, A, o) {
  const g = new Geo(); const n = o.n;
  const a0 = r() * 6.28;
  const pr = A.r.pinna, set = o.kind ? [4, 5, 6, 7] : [0, 1, 2, 3];
  const stipe = (() => { const q = pr[o.kind ? 4 : 0], um = (q[0] + q[2]) / 2, du = (q[2] - q[0]) * 0.012; return [um - du, q[1] + (q[3] - q[1]) * 0.05, um + du, q[1] + (q[3] - q[1]) * 0.9]; })();
  for (let i = 0; i < n; i++) {
    const az = a0 + (i / n) * 6.28 + (r() - 0.5) * 0.5;
    const young = r() < 0.15, old = !young && r() < 0.18;
    const el = young ? 1.25 : 0.6 + r() * 0.5;
    const len = o.len * (0.7 + r() * 0.45) * (young ? 0.6 : 1);
    const bend = young ? 0.6 : 1.3 + r() * 0.8, bp = 1.5, twist = (r() - 0.5) * 0.4;
    const sh = (0.78 + r() * 0.25);
    // frond frame along the arching rachis (same parametrisation as the old card: base -> tip, droop about the side axis)
    const SEG = 10, P = V(Math.cos(az) * 0.02, -0.01, Math.sin(az) * 0.02);
    const T = dirYawElev(az, el), N = V(-Math.sin(az), 0, Math.cos(az)).cross(T).normalize();
    const pts = [], fr = [];
    for (let k = 0; k <= SEG; k++) {
      const t = k / SEG, Sd = T.clone().cross(N).normalize();
      pts.push(P.clone()); fr.push([T.clone(), N.clone(), Sd]);
      if (k < SEG) {
        P.addScaledVector(T, len / SEG);
        const db = bend * (Math.pow((k + 1) / SEG, bp) - Math.pow(t, bp));
        rotAxis(T, Sd, -db); rotAxis(N, Sd, -db); rotAxis(N, T, twist / SEG);
        N.addScaledVector(T, -N.dot(T)).normalize();
      }
    }
    const wfn = (p, t) => 0.1 * t * t;
    // stipe + rachis (thin tube, tapering), browner near the base
    tube(g, {
      pts, radii: pts.map((_, k) => 0.0026 * (1 - 0.75 * k / SEG) * (o.len / 0.44)), sides: 3, rect: stipe,
      tint: (t) => (t < 0.3 ? [0.95, 0.78, 0.55] : [0.85, 0.9, 0.7]), wfn: (p, t) => wfn(p, t),
    });
    const at = (t) => {      // position + frame at parameter t along the rachis
      const f = t * SEG, k = Math.min(SEG - 1, Math.floor(f)), u = f - k;
      return [pts[k].clone().lerp(pts[k + 1], u), fr[k]];
    };
    const np = young ? 9 : (o.kind ? 16 : 14);
    for (let k = 0; k < np; k++) {
      const t = 0.14 + 0.84 * (k + 0.5) / np;
      const size = Math.sin(Math.PI * Math.min(1, t * 1.05 + 0.05)) * (0.6 + 0.4 * (1 - t)) * (young ? 0.55 : 1);
      const [p, [Tk, Nk, Sk]] = at(t);
      const pl = len * (o.kind ? 0.2 : 0.22) * size;
      if (pl < 0.006) continue;
      for (const sd of [-1, 1]) {
        const ang = (o.kind ? 1.12 : 1.02) - 0.3 * t + (r() - 0.5) * 0.12;          // angle to the rachis (forward-swept)
        const dir = Tk.clone().multiplyScalar(Math.cos(ang)).addScaledVector(Sk, sd * Math.sin(ang)).addScaledVector(Nk, -0.12 - 0.15 * r()).normalize();
        const up = Nk.clone().addScaledVector(Sk, -sd * 0.15).normalize();
        const tk = (k + sd * 0.25 + 1) / (np + 1);
        const kk = sh * lerp(0.8, 1, Math.min(1, t * 1.6)) * (0.94 + r() * 0.12);
        const tint = old ? [kk * 1.12, kk * 1.0, kk * 0.72] : [kk, kk, kk];
        const rect = pr[set[old ? 3 : (r() < 0.62 ? 0 : r() < 0.6 ? 1 : 2)]];
        const base = p.clone().addScaledVector(Sk, sd * 0.0015);
        const lw = (q) => wfn(q, t) + 0.01;
        if (pl > 0.03) {
          trueLeaf(g, {
            base, dir, up, len: pl, wid: pl * (o.kind ? 0.5 : 0.42), rect, segs: 3, cols: 3,
            shape: (tt) => Math.max(0.2, Math.pow(Math.sin(Math.PI * Math.min(0.97, Math.pow(tt, 0.62) + 0.03)), 0.6)),
            fold: 0.12 + r() * 0.12, curl: 0.15, bend: 0.25 + r() * 0.35 + (old ? 0.4 : 0), bendPow: 1.6, twist: (r() - 0.5) * 0.35,
            tint, wfn: lw, phase: (tk * 7.3) % 1, bentDir: V(Math.cos(az), 1.8, Math.sin(az)).normalize(), bent: 0.22,
          });
        } else {
          leafLow(g, { base, dir, up, len: pl, wid: pl * (o.kind ? 0.5 : 0.42), rect, fold: 0.15, bend: 0.3, twist: (r() - 0.5) * 0.3, tint, wfn: lw, phase: (tk * 7.3) % 1 });
        }
      }
    }
    if (young) {
      // fiddlehead: the tip of the young frond still coiled (a small crozier of the rachis)
      const [p, [Tk, Nk]] = at(1);
      const ax = Tk.clone().cross(Nk).normalize();
      const cz = [p.clone()]; const d = Tk.clone(); const c0 = p.clone();
      for (let q = 1; q <= 6; q++) { rotAxis(d, ax, 0.75); c0.addScaledVector(d, 0.01 * (1 - q * 0.1)); cz.push(c0.clone()); }
      tube(g, { pts: cz, radii: cz.map((_, q) => 0.0028 * (1 - q * 0.1)), sides: 4, rect: stipe, tint: [0.9, 1.0, 0.7], wfn: () => 0.1 });
    }
  }
  return g;
}
function saxTpl(r, A) {
  const g = new Geo(); const n = 5 + Math.floor(r() * 4); const a0 = r() * 6.28;
  for (let i = 0; i < n; i++) {
    const az = a0 + (i / n) * 6.28 + (r() - 0.5) * 0.4, len = 0.05 + r() * 0.03;
    const dir = dirYawElev(az, 0.15 + r() * 0.3);
    leafStrip(g, { base: V(0, 0.005, 0), dir, up: V(0, 1, 0), len, wid: len, segs: 1, cols: 3, fold: -0.15, rect: A.r.sax[Math.floor(r() * 3)], tint: [1, 1, 1], bentDir: V(0, 1, 0), bent: 0.3, wfn: () => 0.01 });
  }
  if (r() < 0.35) {
    const d = V(0, 1, 0);
    for (let q = 0; q < 2; q++) leafStrip(g, { base: V(0, 0, 0), dir: d, up: V(Math.cos(q * 1.57), 0, Math.sin(q * 1.57)), len: 0.13, wid: 0.11, segs: 2, cols: 2, bend: 0.2, rect: A.r.saxFl, tint: [1, 1, 1], bentDir: V(0, 1, 0), bent: 0.3, wfn: (p, t) => 0.05 * t });
  }
  return g;
}
function violetTpl(r, A) {
  const g = new Geo(); const n = 6 + Math.floor(r() * 5); const a0 = r() * 6.28;
  for (let i = 0; i < n; i++) {
    const az = a0 + (i / n) * 6.28 + (r() - 0.5) * 0.5, len = 0.07 + r() * 0.04;
    leafStrip(g, { base: V(0, -0.005, 0), dir: dirYawElev(az, 0.5 + r() * 0.5), up: V(0, 1, 0), len, wid: len * 0.95, segs: 2, cols: 3, fold: 0.2, bend: 0.6, rect: A.r.violet[Math.floor(r() * 2)], tint: [0.95, 0.95, 0.95], bentDir: V(0, 1, 0), bent: 0.4, wfn: (p, t) => 0.03 * t });
  }
  return g;
}
function litterTpl(r, A, n, R, rects, narrow) {
  const g = new Geo();
  for (let i = 0; i < n; i++) {
    const a = r() * 6.28, d = Math.sqrt(r()) * R, az = r() * 6.28, len = 0.07 + r() * 0.07;
    const p = V(Math.cos(a) * d, 0.008 + r() * 0.01, Math.sin(a) * d);
    const dir = V(Math.cos(az), (r() - 0.5) * 0.12, Math.sin(az)).normalize();
    const k = Math.floor(r() * rects.length);
    const w = narrow[k] ? len * 0.3 : len * 0.5;
    const sh = 0.75 + r() * 0.3;
    leafStrip(g, { base: p.clone().addScaledVector(dir, -len / 2), dir, up: V((r() - 0.5) * 0.3, 1, (r() - 0.5) * 0.3).normalize(), len, wid: w, segs: 2, cols: 3, fold: -0.3 + r() * 0.6, bend: (r() - 0.5) * 0.6, rect: rects[k], tint: [sh, sh, sh * 0.95], bentDir: V(0, 1, 0), bent: 0.3, wfn: () => 0 });
  }
  return g;
}
/** low moss cushion (dome) — merged into the moss carpet geometry (mossA = full coverage, base level). */
const CUSHION_TINTS = [[0.95, 0.97, 0.9], [1.08, 1.04, 0.78], [0.8, 0.88, 0.86], [1.0, 0.94, 0.74], [0.86, 0.95, 0.95], [1.12, 1.08, 0.86]];
/** r3: moss cushion with 6 variants: tint, squash, 1-3 lobes, own texture offset (no identical knitted pucks) */
function mossCushion(gm, r, x, y, z, w, hgt, tilt) {
  const lobes = r() < 0.35 ? 2 + (r() < 0.4 ? 1 : 0) : 1;
  const tintC = CUSHION_TINTS[Math.floor(r() * CUSHION_TINTS.length)];
  const uo = r() * 7, vo = r() * 7, squash = 0.6 + r() * 0.8;
  for (let l = 0; l < lobes; l++) {
    const a = r() * 6.28, d = l ? w * (0.55 + r() * 0.35) : 0;
    mossDome(gm, r, x + Math.cos(a) * d, y, z + Math.sin(a) * d, w * (l ? 0.55 + r() * 0.3 : 1), hgt * squash * (l ? 0.7 + r() * 0.3 : 1), tilt, tintC, uo, vo);
  }
}
function mossDome(gm, r, x, y, z, w, hgt, tilt, tintC, uo, vo) {
  const seg = 10, rings = 4, ph = r() * 6, base = gm.g.count;
  const ct = Math.cos(tilt?.[0] || 0), st = Math.sin(tilt?.[0] || 0);
  const cz = Math.cos(tilt?.[1] || 0), sz = Math.sin(tilt?.[1] || 0);
  const k0 = 0.92 + r() * 0.16;
  for (let i = 0; i <= rings; i++) {
    const v = (i / rings) * Math.PI / 2;
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const k = 1 + 0.16 * Math.sin(a * 3 + ph) + 0.09 * Math.sin(a * 5 - ph) + 0.05 * Math.sin(a * 9 + v * 4);
      const bump = 1 + 0.22 * Math.sin(a * 4 + ph * 2) * Math.sin(v * 3);
      let lx = Math.cos(a) * Math.cos(v) * w * k, lz = Math.sin(a) * Math.cos(v) * w * k * 0.85, ly = Math.pow(Math.sin(v), 0.8) * hgt * bump - 0.01;
      const ny0 = ly; ly = ny0 * ct - lz * st; lz = ny0 * st + lz * ct;
      const ny1 = ly; ly = ny1 * cz + lx * sz; lx = -ny1 * sz + lx * cz;      // both tilt axes (follow the rock normal)
      const n = V(Math.cos(a) * Math.cos(v) / w, Math.sin(v) / hgt, Math.sin(a) * Math.cos(v) / w).normalize();
      const sh = k0 * (0.86 + 0.14 * Math.sin(v));
      gm.g.vert(x + lx, y + ly, z + lz, n.x, n.y, n.z, (x + lx) / 0.6 + uo, (z + lz) / 0.6 + vo, tintC[0] * sh, tintC[1] * sh, tintC[2] * sh, 0);
      gm.a.push(1, 0);
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < seg; j++) { const a = base + i * (seg + 1) + j; gm.g.quad(a, a + seg + 1, a + seg + 2, a + 1); }
}

/** r7 s3 matint (?mtcontact + contact's ?ctpocket): moss dome on a steep pocket face - like mossDome, but built in the bank's own frame
 *  (N = surface normal) so positions AND normals follow the face; 8 x 3 segments (vertex budget) */
/** r7 s3 matint pocket v4: the colony mask, bit-identical to terrain/ground.js mtPkColony (integer hash, smoothstep value noise) */
function pkHash(cx, cz, s) {
  let h = (Math.imul((cx + 4096) >>> 0, 0x8da6b343) ^ Math.imul((cz + 4096) >>> 0, 0xd8163841) ^ s) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0; h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0; h ^= h >>> 16;
  return (h >>> 8) / 16777216;
}
function pkVN(x, z, s) {
  const ix = Math.floor(x), iz = Math.floor(z); let fx = x - ix, fz = z - iz;
  fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz);
  const a = pkHash(ix, iz, s), b = pkHash(ix + 1, iz, s), c = pkHash(ix, iz + 1, s), d = pkHash(ix + 1, iz + 1, s);
  const ab = a + (b - a) * fx, cd = c + (d - c) * fx;
  return (ab + (cd - ab) * fz) * 2 - 1;
}
const pkColony = (x, z) => 0.68 * pkVN(x * 5.5, z * 5.5, 17) + 0.32 * pkVN(x * 14, z * 14, 29);
/** v4 pocket lobe: flat irregular dome in the bank frame as a POLE FAN (base + mid ring of `seg` vertices + 1 pole: 2 seg + 1 verts,
 *  3 seg triangles; no uv seam - uv = local bank-plane coordinates) */
function pocketLobe(gm, r, x, y, z, w, hgt, N, tintC, seg) {
  const ph = r() * 6, ph2 = r() * 6, rot = r() * 6.2832, cr = Math.cos(rot), sr = Math.sin(rot), el = 0.62 + r() * 0.38;
  const uo = r() * 7, vo = r() * 7, base = gm.g.count, k0 = 0.9 + r() * 0.12;
  let tx = N[1], ty = -N[0]; const tz = 0, tl = Math.hypot(tx, ty); if (tl < 1e-3) { tx = 1; ty = 0; } else { tx /= tl; ty /= tl; }
  const bx = ty * N[2] - tz * N[1], by = tz * N[0] - tx * N[2], bz = tx * N[1] - ty * N[0];
  const put = (lx, ly, lz, ax, ay, az, sh) => {
    let nx = tx * ax + N[0] * ay + bx * az, ny = ty * ax + N[1] * ay + by * az, nz = tz * ax + N[2] * ay + bz * az; const nl = Math.hypot(nx, ny, nz) || 1;
    gm.g.vert(x + tx * lx + N[0] * ly + bx * lz, y + ty * lx + N[1] * ly + by * lz, z + tz * lx + N[2] * ly + bz * lz, nx / nl, ny / nl, nz / nl,
      lx / 0.6 + uo, lz / 0.6 + vo, tintC[0] * sh, tintC[1] * sh, tintC[2] * sh, 0);
    gm.a.push(1, 0);
  };
  const h4 = seg >= 8 ? 1 : 0;
  for (let i = 0; i < 2; i++) {
    const v = i * Math.PI / 4, cv = Math.cos(v), sv = Math.sin(v);
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * 6.2832 + ph;
      const k = 1 + 0.17 * Math.sin(a * 2 + ph2) + 0.15 * Math.sin(a * 3 + ph) + h4 * 0.09 * Math.sin(a * 4 - ph2);
      const bump = 1 + h4 * 0.2 * Math.sin(a * 4 + ph * 2) * Math.sin(v * 3);
      const ex = Math.cos(a) * cv * w * k, ez = Math.sin(a) * cv * w * k * el;
      const n0x = Math.cos(a) * cv / w, n0z = Math.sin(a) * cv / (w * el);
      put(ex * cr - ez * sr, Math.pow(sv, 0.8) * hgt * bump - 0.3 * hgt - 0.003, ex * sr + ez * cr, n0x * cr - n0z * sr, sv / hgt, n0x * sr + n0z * cr, k0 * (0.86 + 0.14 * sv));
    }
  }
  put(0, 0.7 * hgt - 0.003, 0, 0, 1, 0, k0);
  for (let j = 0; j < seg; j++) { const j1 = (j + 1) % seg; gm.g.quad(base + j, base + seg + j, base + seg + j1, base + j1); gm.g.tri(base + seg + j, base + 2 * seg, base + seg + j1); }
}
/** v4 LOD tile: level from the distance camera -> tile box, x tan(fov/2) / tan(21 deg) (the default 42 deg lens; telephoto = nearer) */
const PK_NEAR = 4, PK_FAR = 10, PK_TREF = Math.tan(21 * Math.PI / 180);
function pocketLevel(b, cx, cy, cz, fov, zoom) {
  const dx = Math.max(b[0] - cx, 0, cx - b[3]), dy = Math.max(b[1] - cy, 0, cy - b[4]), dz = Math.max(b[2] - cz, 0, cz - b[5]);
  const d = Math.hypot(dx, dy, dz) * Math.tan(fov * Math.PI / 360) / (PK_TREF * (zoom || 1));
  return d < PK_NEAR ? 0 : d < PK_FAR ? 1 : 2;
}
// v4b: tiles outside the camera frustum (box widened 1 m) are level 2 too (telephoto rigs would otherwise count every near tile)
const _pkFr = new THREE.Frustum(), _pkM = new THREE.Matrix4(), _pkB = new THREE.Box3();
function pocketInView(b, camera) {
  _pkM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); _pkFr.setFromProjectionMatrix(_pkM);
  _pkB.min.set(b[0] - 1, b[1] - 1, b[2] - 1); _pkB.max.set(b[3] + 1, b[4] + 1, b[5] + 1);
  return _pkFr.intersectsBox(_pkB);
}
class PocketLOD extends THREE.Object3D {
  constructor(box, cam) { super(); this.isLOD = true; this.autoUpdate = true; this.box = box; this.cam = cam || null; this.lv = [null, null]; this.level = 1; this.name = 'mtPocketTile'; }
  update(camera) {   // WebGLRenderer.projectObject calls this for isLOD objects; only the main camera decides (reflection / probe passes keep it)
    if (this.cam && camera !== this.cam) return;
    const e = camera.matrixWorld.elements;
    let L = pocketLevel(this.box, e[12], e[13], e[14], camera.isPerspectiveCamera ? camera.fov : 42, camera.zoom);
    if (L < 2 && !pocketInView(this.box, camera)) L = 2;
    if (L === this.level) return;
    this.level = L;
    if (this.lv[0]) this.lv[0].visible = L === 0;
    if (this.lv[1]) this.lv[1].visible = L === 1;
  }
}
function pocketDome(gm, r, x, y, z, w, hgt, N, tintC, uo, vo) {
  const seg = 10, rings = 2, ph = r() * 6, base = gm.g.count;   // v3b: 10 x 2 (flat lobes; overlapping lobes hide each other's rims)
  const ph2 = r() * 6, rot = r() * 6.2832, cr = Math.cos(rot), sr = Math.sin(rot), el = 0.62 + r() * 0.38;   // irregular, elongated, rotated
  let tx = N[1], ty = -N[0], tz = 0; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;   // T = N x Z (horizontal along the bank)
  if (Math.hypot(N[0], N[1]) < 1e-3) { tx = 1; ty = 0; }
  const bx = ty * N[2] - tz * N[1], by = tz * N[0] - tx * N[2], bz = tx * N[1] - ty * N[0];       // B = T x N
  const k0 = 0.9 + r() * 0.12;   // v3b: small tone spread - one colony reads as one cushion
  for (let i = 0; i <= rings; i++) {
    const v = (i / rings) * Math.PI / 2;
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const k = 1 + 0.17 * Math.sin(a * 2 + ph2) + 0.15 * Math.sin(a * 3 + ph) + 0.09 * Math.sin(a * 4 - ph2) + 0.06 * Math.sin(a * 5 - ph);
      const bump = 1 + 0.22 * Math.sin(a * 4 + ph * 2) * Math.sin(v * 3);
      const ex = Math.cos(a) * Math.cos(v) * w * k, ez = Math.sin(a) * Math.cos(v) * w * k * el;
      const lx = ex * cr - ez * sr, lz = ex * sr + ez * cr, ly = Math.pow(Math.sin(v), 0.8) * hgt * bump - 0.3 * hgt - 0.003;
      const n0x = Math.cos(a) * Math.cos(v) / w, n0z = Math.sin(a) * Math.cos(v) / (w * el);
      const nl = V(n0x * cr - n0z * sr, Math.sin(v) / hgt, n0x * sr + n0z * cr).normalize();
      const px = x + tx * lx + N[0] * ly + bx * lz, py = y + ty * lx + N[1] * ly + by * lz, pz = z + tz * lx + N[2] * ly + bz * lz;
      const nx = tx * nl.x + N[0] * nl.y + bx * nl.z, ny = ty * nl.x + N[1] * nl.y + by * nl.z, nz = tz * nl.x + N[2] * nl.y + bz * nl.z;
      const sh = k0 * (0.86 + 0.14 * Math.sin(v));
      gm.g.vert(px, py, pz, nx, ny, nz, (x + lx) / 0.6 + uo, (z + lz) / 0.6 + vo, tintC[0] * sh, tintC[1] * sh, tintC[2] * sh, 0);
      gm.a.push(1, 0);
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < seg; j++) { const a = base + i * (seg + 1) + j; gm.g.quad(a, a + seg + 1, a + seg + 2, a + 1); }
}
function pocketCushion(gm, r, x, y, z, w, hgt, N) {
  const lobes = r() < 0.3 ? 2 : 1;
  const tintC = CUSHION_TINTS[Math.floor(r() * CUSHION_TINTS.length)].map((c) => c * 0.9);   // shaded, damp
  const uo = r() * 7, vo = r() * 7, squash = 0.7 + r() * 0.6;
  let tx = N[1], ty = -N[0]; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
  for (let l = 0; l < lobes; l++) {
    const a = r() * 6.28, d = l ? w * (0.55 + r() * 0.35) : 0, ox = Math.cos(a) * d, oz = Math.sin(a) * d;
    // lobe offset in the bank plane: along T (horizontal) and along the fall line (B = T x N)
    const bx = ty * N[2], by = -tx * N[2], bz = tx * N[1] - ty * N[0];
    pocketDome(gm, r, x + tx * ox + bx * oz, y + ty * ox + by * oz, z + bz * oz, w * (l ? 0.55 + r() * 0.3 : 1), hgt * squash * (l ? 0.7 + r() * 0.3 : 1), N, tintC, uo, vo);
  }
}

// ============================================================================ build
export async function buildGround(ctx, root, S) {
  const { layout } = ctx;
  const r = S.rand('ground');
  // r7 s3 matint pockets (planner 11-05, joint with r7_s3_contact): ?mtcontact=1 + contact's ?ctpocket=1 map, DEFAULT OFF
  const MTFAR = ctx.params?.has('mtfar') && ctx.params.get('mtfar') !== '0';   // r7 s3 matint #12 mid-distance ground (DEFAULT OFF)
  const PKM = ctx.params?.get('mtcontact') !== '0' ? ctx.registry?.ctPocket || null : null;   // client 11-05: ?mtcontact DEFAULT ON
  const PKO2 = [[0.35, 0], [-0.35, 0], [0, 0.35], [0, -0.35], [0.25, 0.25], [-0.25, 0.25], [0.25, -0.25], [-0.25, -0.25]];
  const PKO = [[0, 0], [0.1, 0], [-0.1, 0], [0, 0.1], [0, -0.1], [0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2], [0.14, 0.14], [-0.14, 0.14], [0.14, -0.14], [-0.14, -0.14]];
  const TT = [['start', performance.now()]]; const tm = (n) => TT.push([n, performance.now()]);
  const A = paintGroundAtlas(ctx.renderer, S.rand('paintGroundAtlas'));
  await (S.yield ? S.yield() : null);
  const MT = makeMossTex(S.rand('mossTex'));
  await (S.yield ? S.yield() : null);
  S.atlases = S.atlases || {}; S.atlases.ground = A;
  tm('atlas');
  const mat = plantMaterial(ctx, {
    name: 'ground', map: A.map, normalMap: A.normalMap, normalScale: 0.35, roughness: 0.6, specular: 0.45, wet: 0.6,
    bent: 1, under: [1.0, 1.04, 0.95], transl: 0.3, translTint: [1.0, 1.05, 0.7], clearcoat: 0.14, ccRough: 0.4, ccNormalScale: 0.5, alphaTest: 0.42,
    roughMin: 0.42, specOcc: 0.8, wind: { amp: 0.11, flutter: 0.012, freq: 1.1 },
  });
  const mossMat = mossMaterial(ctx, MT);

  const tpl = {
    oph: [bladeTuft(r, A, { n: 38, h: 0.21, w: 0.005, r: 0.05, el: [0.6, 1.42], arch: 1.75, rects: A.r.oph, straw: 0.005, wind: 0.08, segs: 3 }),
      bladeTuft(r, A, { n: 30, h: 0.17, w: 0.0045, r: 0.04, el: [0.55, 1.38], arch: 1.85, rects: A.r.oph, straw: 0.008, wind: 0.07, segs: 3 }),
      bladeTuft(r, A, { n: 46, h: 0.24, w: 0.0052, r: 0.065, el: [0.55, 1.42], arch: 1.95, rects: A.r.oph, straw: 0.006, wind: 0.09, segs: 3 })],
    rein: [bladeTuft(r, A, { n: 16, h: 0.3, w: 0.013, r: 0.05, el: [0.6, 1.25], arch: 1.2, cols: 3, fold: 0.25, rects: A.r.rein, straw: 0.03, wind: 0.1, segs: 3 }),
      bladeTuft(r, A, { n: 22, h: 0.34, w: 0.014, r: 0.08, el: [0.5, 1.2], arch: 1.3, cols: 3, fold: 0.25, rects: A.r.rein, straw: 0.05, wind: 0.11, segs: 3 })],
    acorus: [fanTuft(r, A, { fans: 3, r: 0.06, h: 0.32, w: 0.008, leaves: [6, 9], rects: A.r.acorus, arch: 0.5 }), fanTuft(r, A, { fans: 2, r: 0.04, h: 0.26, w: 0.007, leaves: [5, 8], rects: A.r.acorus, arch: 0.6 })],
    iris: [fanTuft(r, A, { fans: 4, r: 0.12, h: 0.42, w: 0.028, leaves: [5, 7], rects: A.r.iris, arch: 0.9, splay: 1.2, wind: 0.12 })],
    grass: [bladeTuft(r, A, { n: 30, h: 0.75, w: 0.008, r: 0.07, el: [0.9, 1.45], arch: 1.3, rects: A.r.grass, straw: 0.12, wind: 0.22, segs: 5 })],
    fern: [fernTpl(r, A, { n: 9, len: 0.44, kind: 0 }), fernTpl(r, A, { n: 7, len: 0.34, kind: 0 }), fernTpl(r, A, { n: 10, len: 0.4, kind: 1 })],
    sax: [saxTpl(r, A), saxTpl(r, A)],
    violet: [violetTpl(r, A)],
    litterB: [litterTpl(r, A, 30, 0.42, [A.r.litter[0], A.r.litter[1], A.r.litter[7], A.r.litter[6], A.r.litter[9]], [1, 1, 1, 1, 0])],
    litterM: [litterTpl(r, A, 16, 0.38, [A.r.litter[3], A.r.litter[4], A.r.litter[5], A.r.litter[8], A.r.litter[10], A.r.litter[11], A.r.litter[9], A.r.litter[0]], [0, 0, 0, 0, 0, 0, 1, 1])],
    // r5 (detail#14): fallen twigs and a few leaves lying ON the moss lawn (own rng stream: placement unchanged)
    twig: [litterTpl(S.rand('twigTpl'), A, 5, 0.3, [A.r.litter[9], A.r.litter[9], A.r.litter[3], A.r.litter[11]], [1, 1, 0, 0])],
  };
  const L = {}; for (const k of Object.keys(tpl)) L[k] = tpl[k].map(() => []);
  tm('tpl');
  await (S.yield ? S.yield() : null);

  // ---------------------------------------------------------------- site field (0.25 m cells)
  const G = layout.GARDEN, CS = 0.25, CW = Math.round((G.maxX - G.minX) / CS), CH = Math.round((G.maxZ - G.minZ) / CS);
  const N = CW * CH;
  const elig = new Uint8Array(N), shadeG = new Float32Array(N), rockG = new Float32Array(N), bedG = new Uint8Array(N), groveG = new Uint8Array(N);
  const gF = S.gFast, occH = S.heightAt, rockH = S.rockHeightAt;
  const H = layout.HALL, hx = H.center[0], hz = H.center[1];
  const planters = layout.ROCKS.planters;
  const inPlanter = (x, z) => planters.find((p) => Math.hypot(x - p.pos[0], z - p.pos[1]) < p.radius - 0.12);
  // r3: the rockery owns the planter soil mesh (dome); plants owns the moss/groundcover ON it -> follow its real surface
  const planterY = (x, z) => { const h = S.planterSoilAt(x, z); return h > -50 ? h : -100; };
  const planterYMax = (x, z, e = 0.13) => { let m = -100; for (const [dx, dz] of [[0, 0], [e, 0], [-e, 0], [0, e], [0, -e], [e, e], [-e, e], [e, -e], [-e, -e]]) m = Math.max(m, planterY(x + dx, z + dz)); return m; };
  const rockAt = (x, z) => { if (!rockH) return 0; const h = rockH(x, z); return h < -50 ? 0 : Math.max(0, h - gF(x, z)); };
  const solidAt = (x, z) => { if (!occH) return 0; const h = occH(x, z); if (h < -50) return 0; const d = h - gF(x, z); return d > 0.06 && d < 1.9 ? d : 0; };
  const shadeAt = (x, z) => {
    let s = 0;
    for (const sp of layout.SPECIMENS) { const d = Math.hypot(x - sp.pos[0], z - sp.pos[1]); s = Math.max(s, 1 - smoothstep(sp.height * 0.22, sp.height * 0.55, d)); }
    if (z < G.minZ + 3.5) s = Math.max(s, 0.6 * (1 - (z - G.minZ) / 3.5));
    if (x > G.maxX - 2.5 || x < G.minX + 2.5 || z > G.maxZ - 2.5) s = Math.max(s, 0.35);
    if (x > hx - 7 && x < hx + 7 && z < hz - 4.9 && z > hz - 9) s = Math.max(s, 0.55);   // north of the hall
    return s;
  };
  const hillDbg = { soil: 0, solid: 0, notClear: 0, rock: 0, rockPocket: 0, drapeDrop: 0 }; S.stats.hill = hillDbg;
  // r5 (terrain request): never on terrain stones standing above the soil (the rendered terrain height map sees their
  // tops), never on / round the stone lanterns, and keep the trodden soil (bank walk by the 水榭, junctions) bare
  const tReg = ctx.registry?.terrain, tSoil = tReg?.heightAt, trodAt = tReg?.trodden ? (x, z) => tReg.trodden(x, z) : () => 0;
  let nStone = 0;
  const onStone = tSoil ? (x, z) => { const st = gF(x, z) - tSoil(x, z) > 0.05; if (st) nStone++; return st; } : () => false;
  const lanterns = ctx.registry?.stoneLanterns || [];
  const nearLantern = (x, z, e = 0.15) => lanterns.some((l) => Math.hypot(x - l.x, z - l.z) < (l.r || 0.3) + e);
  const specimenTrunks = layout.SPECIMENS.filter((s) => s.sp !== 'banana').map((s) => [s.pos[0], s.pos[1]]);
  for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) {
    const x = G.minX + (i + 0.5) * CS, z = G.minZ + (j + 0.5) * CS, k = j * CW + i;
    rockG[k] = rockAt(x, z);
    shadeG[k] = shadeAt(x, z);
    bedG[k] = layout.PLANT_ZONES.shrubBeds.some((p) => pointInPolygon(x, z, p)) ? 1 : 0;
    groveG[k] = S.canopy.some((c) => pointInPolygon(x, z, c.poly) || distToPolygonEdge(x, z, c.poly) < 0.6) ? 1 : 0;
    if (S.dressed(x, z, 0.1)) continue;                                   // r3: never on / through dressed stone (table, stools, curb)
    if (nearLantern(x, z) || onStone(x, z) || trodAt(x, z) > 0.45) continue;
    if (inPlanter(x, z)) { if (planterY(x, z) > -50) elig[k] = 2; continue; }   // only on the rockery's own soil disc
    if (rockG[k] > 0.04) {
      // 土石相间: gentle, low rock / earth-rock tops hold soil pockets -> plantable at the rock-top height
      const rk = rockG[k];
      if (Math.hypot(x - layout.HILL.center[0], z - layout.HILL.center[1]) < layout.HILL.footR) hillDbg.rock++;
      if (rk < 1.4 && !S.structure(x, z) && S.clear(x, z, 0, { water: true }) && layout.shoreDistance(x, z) > 0.3) {
        const e = 0.1, sl = Math.hypot(rockAt(x + e, z) - rockAt(x - e, z), rockAt(x, z + e) - rockAt(x, z - e)) / (2 * e);
        if (sl < 0.42) elig[k] = 3;
      }
      continue;
    }
    const onHill = Math.hypot(x - layout.HILL.center[0], z - layout.HILL.center[1]) < layout.HILL.footR;
    if (solidAt(x, z)) { if (onHill) hillDbg.solid++; continue; }
    if (!S.clear(x, z, 0.02)) { if (onHill) hillDbg.notClear++; continue; }
    if (onHill) hillDbg.soil++;
    if (specimenTrunks.some((t) => Math.hypot(x - t[0], z - t[1]) < 0.28)) continue;
    elig[k] = 1;
  }
  hillDbg.onStoneCells = nStone;
  const ci = (x, z) => clamp(Math.floor((x - G.minX) / CS), 0, CW - 1) + clamp(Math.floor((z - G.minZ) / CS), 0, CH - 1) * CW;
  const shade = (x, z) => shadeG[ci(x, z)];
  // distance (in cells, capped) to the nearest rock footprint — for rock-foot planting
  const rockD = new Float32Array(N).fill(99);
  for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) {
    if (rockG[j * CW + i] < 0.12) continue;
    for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) {
      const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= CW || jj >= CH) continue;
      const d = Math.hypot(di, dj) * CS, kk = jj * CW + ii; if (d < rockD[kk]) rockD[kk] = d;
    }
  }
  tm('field');
  await (S.yield ? S.yield() : null);

  const ok = (x, z, rad = 0.05) => {
    const k = ci(x, z); const e = elig[k];
    if (!e) return null;
    if (e === 2) { const h = planterY(x, z); return h > -50 ? h : null; }
    if (e === 3) { const rk = rockAt(x, z); return rk > 0.03 ? gF(x, z) + rk - 0.015 : null; }
    if (rad > 0.06 && !S.clear(x, z, rad)) return null;
    return S.ground(x, z);
  };
  const add = (kind, x, z, y, s = 1, extra = {}) => {
    const T = tpl[kind]; const k = extra.k ?? Math.floor(r() * T.length);
    const sh = (0.86 + r() * 0.24) * (extra.tint ?? 1);
    L[kind][k].push({ pos: [x, y - 0.01, z], rotY: r() * 6.28, scale: [s * (0.85 + r() * 0.3), s * (0.8 + r() * 0.4), s * (0.85 + r() * 0.3)], color: [sh, sh * (0.97 + r() * 0.06), sh * (0.93 + r() * 0.06)], tilt: extra.tilt || [(r() - 0.5) * 0.12, (r() - 0.5) * 0.12] });
  };
  const taken = new Set();   // cells already holding a tuft (avoid stacking colonies on edging)
  const takeCell = (x, z) => taken.add(ci(x, z));
  let count = 0;

  // ---------------------------------------------------------------- 1. moss carpet (continuous, 3 shells)
  const moss = { g: new Geo(), a: [] };
  let mossGrid = null;
  /** moss carpet coverage (0..1) at (x,z): nearest carpet vertex */
  const mossAt = (x, z) => { if (!mossGrid) return 0; const i = Math.round((x - G.minX) / CS), j = Math.round((z - G.minZ) / CS); if (i < 0 || j < 0 || i >= mossGrid.VW) return 0; return mossGrid.cov[j * mossGrid.VW + i] || 0; };
  {
    const VW = CW + 1, VH = CH + 1;
    const cov = new Float32Array(VW * VH), vy = new Float32Array(VW * VH), use = new Uint8Array(VW * VH), vrk = new Uint8Array(VW * VH);
    for (let j = 0; j < VH; j++) for (let i = 0; i < VW; i++) {
      const x = G.minX + i * CS, z = G.minZ + j * CS, v = j * VW + i;
      // a vertex is "soil" if any adjacent cell is eligible; coverage = mean of adjacent eligible cells x density
      let e = 0, n = 0, sh = 0, rk = 99, gv = 0, bd = 0, pl = 0, rkTop = 0;
      for (const [di, dj] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= CW || jj >= CH) continue;
        const k = jj * CW + ii; n++;
        if (elig[k]) { e++; if (elig[k] === 2) pl++; if (elig[k] === 3) rkTop++; }
        sh += shadeG[k]; rk = Math.min(rk, rockD[k]); gv += groveG[k]; bd += bedG[k];
      }
      if (!e) continue;
      if (rkTop === e && !pl) continue;                       // r3: rock tops get conforming moss patches instead
      use[v] = 1;
      sh /= n;
      const f1 = noise.noise2(x * 1.25 + 7.1, z * 1.25 - 3.3), f2 = noise.fbm2(x * 0.32 - 11.0, z * 0.32 + 5.0, 3);
      // r3: under the bamboo groves the floor is mostly leaf litter on damp soil (moss only in patches)
      let c = 0.9 + 0.3 * sh + 0.25 * (1 - smoothstep(0.2, 1.0, rk)) - 0.42 * (gv / n) + 0.22 * f1 + 0.3 * f2;
      const sd = layout.shoreDistance(x, z);
      if (sd < 0.6) c -= (0.6 - sd) * 0.9;                   // muddy bank right at the water
      // r3: occasional bare damp-soil / litter patches (never a continuous golf green)
      c -= 0.75 * smoothstep(0.42, 0.62, noise.noise2(x * 0.42 + 61.0, z * 0.42 - 17.0)) * (1 - 0.6 * sh);
      // r5 (detail#14): smaller torn holes / broken carpet edges (~0.5 m) and trodden soil kept bare
      c -= 0.45 * smoothstep(0.38, 0.66, noise.noise2(x * 1.7 + 13.0, z * 1.7 - 29.0)) * (1 - 0.4 * sh);
      c -= 1.4 * trodAt(x, z);
      c = clamp(c, 0, 1) * (e / n);
      cov[v] = c;
      let yy = S.ground(x, z);
      if (pl) {
        const ph = planterYMax(x, z);
        if (ph < -50) { use[v] = 0; continue; }
        yy = ph + 0.002;
        // fray out toward the rim of the soil disc (no hard circular edge)
        const P = planters.find((p) => Math.hypot(x - p.pos[0], z - p.pos[1]) < p.radius + 0.2);
        if (P) cov[v] = clamp(c + 0.25, 0, 1) * (1 - smoothstep(P.radius - 0.5, P.radius - 0.3, Math.hypot(x - P.pos[0], z - P.pos[1]) + 0.12 * noise.noise2(x * 3.1, z * 3.1)));
      }
      if (rkTop) vrk[v] = 1;
      if (rkTop) { const rt = rockAt(x, z); if (rt > 0.03) { yy += rt - 0.01; c *= 0.72 + 0.28 * noise.noise2(x * 2.0 + 9, z * 2.0); cov[v] = clamp(c, 0, 1); } }
      if (PKM) {   // pockets between stacked stones: no continuous carpet (max over +-20 cm: pockets are narrow in plan; v3 wider, so no
        // straight-edged 25 cm carpet remnants are left beside / under the stones)
        let pw = 0, pd = 9; for (const [ox, oz] of PKO) { const q = PKM.at(x + ox, z + oz); pw = Math.max(pw, q.w); pd = Math.min(pd, q.d); }
        if (pd < 0.2) {   // v3b: the window touches a stone (footprint cells have w = 0, d = 0): a steep vertex there is pocket too
          const gx = (S.ground(x + 0.06, z) - S.ground(x - 0.06, z)) / 0.12, gz = (S.ground(x, z + 0.06) - S.ground(x, z - 0.06)) / 0.12;
          pw = Math.max(pw, smoothstep(0.7, 1.0, Math.hypot(gx, gz)) * 0.6);
          // v4b: ledges / footprint edges inside a pocket complex (pocket cells within +-35 cm): cut whatever the slope
          let pw2 = 0; for (const [ox, oz] of PKO2) pw2 = Math.max(pw2, PKM.at(x + ox, z + oz).w);
          if (pw2 > 0.3) pw = Math.max(pw, 0.6);
        }
        if (pw > 0.04) cov[v] *= 1 - 0.97 * smoothstep(0.05, 0.4, pw);
      }
      // gentle cushion relief + r3 hummocks (2-4 cm, only upward so tufts never float)
      vy[v] = yy + 0.003 * noise.noise2(x * 9.0, z * 9.0) + 0.006 * Math.max(0, f1) + (pl ? 0 : 0.032 * Math.max(0, noise.fbm2(x * 1.1 + 3.3, z * 1.1 - 8.1, 2)));
    }
    const pathD = new Float32Array(VW * VH).fill(9);
    { const lines = [...layout.PATHS.map((p) => [p.pts, p.width / 2]), [[...layout.COURTYARD.poly, layout.COURTYARD.poly[0]], 0], [[...layout.COURTYARD.terrace, layout.COURTYARD.terrace[0]], 0]];
      for (let v = 0; v < VW * VH; v++) { if (!use[v]) continue; const x = G.minX + (v % VW) * CS, z = G.minZ + ((v / VW) | 0) * CS; let m = 9; for (const [pts, hw] of lines) m = Math.min(m, distToPolyline(x, z, pts) - hw); pathD[v] = m; } }
    if (MTFAR) for (let v = 0; v < VW * VH; v++) {   // #12: moss / soil mosaic in open ground + ragged path edges (coverage, both renderers)
      if (!use[v]) continue;
      const x = G.minX + (v % VW) * CS, z = G.minZ + ((v / VW) | 0) * CS, sh = shadeG[ci(x, z)];
      const nb = noise.noise2(x * 0.75 + 31.0, z * 0.75 - 9.0) * 0.7 + noise.noise2(x * 2.6 - 5.0, z * 2.6 + 23.0) * 0.3;
      let c = cov[v] - 0.5 * smoothstep(0.0, 0.4, nb) * (1 - 0.7 * sh);
      c *= smoothstep(0.05, 0.45, (pathD[v] ?? 9) + 0.12 * noise.noise2(x * 3.3 + 7.0, z * 3.3 - 2.0));
      cov[v] = clamp(c, 0, 1);
    }
    mossGrid = { cov, VW };
    const SHELLS = [[0.012, 0.0], [0.021, 0.42], [0.031, 0.68]];
    for (const [off, lev] of SHELLS) {
      const base = moss.g.count;
      const idx = new Int32Array(VW * VH).fill(-1);
      for (let v = 0; v < VW * VH; v++) {
        if (!use[v]) continue;
        const i = v % VW, j = (v / VW) | 0, x = G.minX + i * CS, z = G.minZ + j * CS;
        // approximate normal from neighbouring heights
        const hl = use[v - 1] ? vy[v - 1] : vy[v], hr = use[v + 1] ? vy[v + 1] : vy[v], hd = use[v - VW] ? vy[v - VW] : vy[v], hu = use[v + VW] ? vy[v + VW] : vy[v];
        const nn = V(-(hr - hl) / (2 * CS), 1, -(hu - hd) / (2 * CS)).normalize();
        // r3: +-15 % low-frequency value, darker wet moss along paths / paving / water
        const wetB = 1 - smoothstep(0.15, 1.1, Math.min(pathD[v] ?? 9, Math.max(0, layout.shoreDistance(x, z))));
        const tint = (0.84 + 0.26 * noise.fbm2(x * 0.55 + 3, z * 0.55, 2) - 0.12 * shadeG[ci(x, z)]) * (1 + 0.15 * noise.fbm2(x * 0.14 - 21, z * 0.14 + 4, 2)) * (1 - 0.24 * wetB);
        const yel = clamp(0.5 + 0.5 * noise.noise2(x * 0.32 - 9, z * 0.32 + 2) + 0.35 * noise.noise2(x * 0.11 + 5, z * 0.11 - 3) - 0.4 * wetB, 0, 1);
        const brn = smoothstep(0.55, 0.85, noise.noise2(x * 0.9 + 31, z * 0.9 - 7)) * (1 - shadeG[ci(x, z)]);
        let fr = 1, fg = 1, fb = 1;
        if (MTFAR) {   // #12: 0.5-2 m tint mosaic that survives at 4-8 m (value + dry olive-brown patches in the open), a little less saturated
          const mv = 0.86 + 0.28 * (0.5 + 0.5 * noise.fbm2(x * 0.6 + 13.0, z * 0.6 - 7.0, 2));
          const dry = smoothstep(0.15, 0.6, noise.noise2(x * 0.45 + 3.0, z * 0.45 + 17.0)) * (1 - shadeG[ci(x, z)]) * (1 - wetB);
          fr = mv * lerp(1.03, 1.14, dry); fg = mv * lerp(1.0, 0.98, dry); fb = mv * lerp(1.0, 0.8, dry);
        }
        idx[v] = moss.g.vert(x + nn.x * off, vy[v] + nn.y * off, z + nn.z * off, nn.x, nn.y, nn.z, x / 0.6, z / 0.6,
          fr * tint * lerp(lerp(0.9, 1.12, yel), 1.25, brn), fg * tint * lerp(lerp(0.96, 1.05, yel), 0.95, brn), fb * tint * lerp(lerp(1.05, 0.78, yel), 0.62, brn), 0);
        moss.a.push(cov[v], lev);
      }
      for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) {
        const a = idx[j * VW + i], b = idx[j * VW + i + 1], c = idx[(j + 1) * VW + i + 1], d = idx[(j + 1) * VW + i];
        if (a < 0 || b < 0 || c < 0 || d < 0) continue;
        if (Math.max(cov[j * VW + i], cov[j * VW + i + 1], cov[(j + 1) * VW + i + 1], cov[(j + 1) * VW + i]) < 0.04) continue;
        { const y0 = vy[j * VW + i], y1 = vy[j * VW + i + 1], y2 = vy[(j + 1) * VW + i + 1], y3 = vy[(j + 1) * VW + i];
          // r3: soil slopes (hill flanks up to ~0.9) keep their carpet; only rock-top / soil seams and cliffs drop out
          const mixed = vrk[j * VW + i] + vrk[j * VW + i + 1] + vrk[(j + 1) * VW + i + 1] + vrk[(j + 1) * VW + i];
          const rng4 = Math.max(y0, y1, y2, y3) - Math.min(y0, y1, y2, y3);
          if ((mixed > 0 && rng4 > 0.13) || rng4 > 0.42) { if (lev === 0 && Math.hypot(G.minX + i * CS - layout.HILL.center[0], G.minZ + j * CS - layout.HILL.center[1]) < layout.HILL.footR) hillDbg.drapeDrop++; continue; } }           // never drape over a rock edge
        if (lev > 0 && Math.max(cov[j * VW + i], cov[j * VW + i + 1], cov[(j + 1) * VW + i + 1], cov[(j + 1) * VW + i]) < 0.35) continue;
        moss.g.quad(a, d, c, b);
      }
      void base;
    }
  }
  tm('moss');
  await (S.yield ? S.yield() : null);

  // ---------------------------------------------------------------- 2. 麦冬 edging along paths, paving, foundations, walls
  const edgeRow = (pts, off0, rows, step, kindFn, gateSeed, closed = false) => {
    const P = closed ? [...pts, pts[0]] : pts;
    for (const [x, z, ang] of alongPolyline(P, step, r, 0.25)) {
      const nx = -Math.sin(ang), nz = Math.cos(ang);
      for (const s of [-1, 1]) {
        const gate = field(x, z, 0.55, gateSeed + s);
        if (gate < 0.3) continue;                         // natural gaps
        const nr = gate > 0.62 ? rows : Math.max(1, rows - 1);
        for (let row = 0; row < nr; row++) {
          const o = off0 + row * 0.17 + r() * 0.06;
          const px = x + nx * o * s + (r() - 0.5) * 0.05, pz = z + nz * o * s + (r() - 0.5) * 0.05;
          const y = ok(px, pz); if (y === null) continue;
          const sd = layout.shoreDistance(px, pz);
          if (sd < 0.5) continue;
          const kind = kindFn(px, pz, row);
          add(kind, px, pz, y, kind === 'oph' ? 0.85 + r() * 0.35 : 0.9 + r() * 0.3);
          takeCell(px, pz); count++;
        }
      }
    }
  };
  const ophOrRein = (x, z, row) => (shade(x, z) > 0.5 && row > 0 && r() < 0.35 ? 'rein' : 'oph');
  for (const p of layout.PATHS) {
    const off = p.width / 2 + 0.2;
    edgeRow(p.pts, off, p.type === 'stepping' ? 1 : 2, 0.14, ophOrRein, 3 + p.pts.length);
  }
  edgeRow(layout.COURTYARD.poly, 0.22, 2, 0.14, ophOrRein, 21, true);
  edgeRow(layout.COURTYARD.terrace, 0.22, 1, 0.15, ophOrRein, 23, true);
  const hallEdge = [[hx + H.platform.minXr, hz + H.platform.minZr], [hx + H.platform.maxXr, hz + H.platform.minZr], [hx + H.platform.maxXr, hz + H.platform.maxZr], [hx + H.platform.minXr, hz + H.platform.maxZr]];
  edgeRow(hallEdge, 0.25, 3, 0.14, ophOrRein, 31, true);
  const wallLines = [[[G.minX + 0.3, G.minZ + 0.3], [G.maxX - 0.3, G.minZ + 0.3]], [[G.maxX - 0.3, G.minZ + 0.3], [G.maxX - 0.3, G.maxZ - 0.3]], [[G.maxX - 0.3, G.maxZ - 0.3], [G.minX + 0.3, G.maxZ - 0.3]], [[G.minX + 0.3, G.maxZ - 0.3], [G.minX + 0.3, G.minZ + 0.3]]];
  for (const wl of wallLines) edgeRow(wl, 0.05, 2, 0.15, (x, z) => (shade(x, z) > 0.5 && r() < 0.12 ? 'fern' : r() < 0.25 ? 'rein' : 'oph'), 41);
  edgeRow(layout.WALLS.inner.path, 0.3, 2, 0.15, (x, z) => (r() < 0.1 ? 'fern' : r() < 0.25 ? 'rein' : 'oph'), 47);
  edgeRow(layout.CORRIDOR.path, layout.CORRIDOR.width / 2 + 0.3, 2, 0.15, ophOrRein, 53);
  for (const R of [layout.WATER_PAVILION, layout.WALL_PAVILION]) edgeRow([[R.minX, R.minZ], [R.maxX, R.minZ], [R.maxX, R.maxZ], [R.minX, R.maxZ]], 0.25, 2, 0.15, ophOrRein, 59, true);
  S.stats.edging = count;
  tm('edging');

  // ---------------------------------------------------------------- 3. colonies: dense MASSES with ragged margins (no weedy scatter)
  const jgrid = (step, fn) => { for (let z = G.minZ + step / 2; z < G.maxZ; z += step) for (let x = G.minX + step / 2; x < G.maxX; x += step) fn(x + (r() - 0.5) * step * 0.95, z + (r() - 0.5) * step * 0.95); };
  let colonies = 0;
  const cD = { tries: 0, notElig: 0, taken: 0, occ: 0, noKind: 0, dens: 0, okNull: 0, placed: 0 }; hillDbg.col = cD;
  jgrid(0.14, (x, z) => {
    const k = ci(x, z); const hd = Math.hypot(x - layout.HILL.center[0], z - layout.HILL.center[1]) < layout.HILL.footR;
    if (hd) cD.tries++;
    if (!elig[k] || taken.has(k)) { if (hd) { if (!elig[k]) cD.notElig++; else cD.taken++; } return; }
    const sh = shadeG[k], sd = layout.shoreDistance(x, z);
    if (sd < 0.9) return;
    if (!S.occ.free(x, z, 0.03, 0.45, (q) => q.kind !== 'gc')) { if (hd) cD.occ++; return; }        // under a shrub crown / culm
    const P = noise.fbm2(x * 0.3 + 21.0, z * 0.3 - 4.0, 3), Q = noise.fbm2(x * 0.42 - 13.0, z * 0.42 + 8.0, 2), R2 = noise.noise2(x * 0.8 + 40, z * 0.8);
    const grove = groveG[k], hill = gF(x, z) > 0.3;
    let kind = null, m = 0, dens = 1;
    const jag = 0.05 * noise.noise2(x * 3.1 + 5, z * 3.1);            // jagged but crisp colony outlines
    const onHillSoil = hd && hill && elig[k] === 1;
    if (onHillSoil) {
      // r3 假山 soil (土石相间): fern drifts on the cooler north / east faces, 吉祥草 and dense 麦冬 elsewhere,
      // moss left open between drifts; nothing on the paths (edging handles those)
      const e2 = 0.25, nz = gF(x, z + e2) - gF(x, z - e2), nx = gF(x + e2, z) - gF(x - e2, z);
      const cool = clamp((nz - nx * 0.5) * 1.6 + 0.5, 0, 1);           // faces north (-z) / east (+x) -> cool & shaded
      const fT = 0.28 - 0.32 * cool - 0.2 * sh + jag;
      if (P > fT) { kind = 'fern'; m = P - fT; dens = 0.34; }
      else if (R2 > 0.22 + jag) { kind = 'rein'; m = R2 - 0.22 - jag; dens = 0.9; }
      else if (Q > -0.22 + jag) { kind = 'oph'; m = Q + 0.22 - jag; dens = 1; }
    }
    else if (grove) { if (P > 0.3 + jag) { kind = 'rein'; m = P - 0.3 - jag; dens = 0.5; } }
    else if (sh > 0.55 && P > 0.16 + jag) { kind = R2 > 0.2 ? 'fern' : 'rein'; m = P - 0.16 - jag; dens = kind === 'fern' ? 0.16 : 1; }
    else if (sh > 0.3 && P > 0.12 + jag) { kind = R2 > 0.42 ? 'iris' : 'rein'; m = P - 0.12 - jag; dens = kind === 'iris' ? 0.42 : 1; }
    else if (Q > (hill ? -0.18 : 0.27) + jag) { kind = 'oph'; m = Q - (hill ? -0.18 : 0.27) - jag; }
    else if (hill && P > 0.32 + jag) { kind = 'rein'; m = P - 0.32 - jag; }
    else {   // small tussocks / clumps from a finer noise: breaks open moss into a mosaic, never a lawn
      const R3 = noise.noise2(x * 0.95 - 17, z * 0.95 + 23);
      if (R3 > 0.58 + jag) { kind = sh > 0.4 && R2 < 0 ? 'rein' : 'oph'; m = (R3 - 0.58 - jag) * 0.8; }
    }
    if (!kind && hd) cD.noKind++;
    if (!kind) { if (r() < 0.006 + 0.012 * sh) { const y = ok(x, z); if (y !== null) { add('violet', x, z, y, 0.8 + r() * 0.5); colonies++; } } return; }
    const edgeK = smoothstep(0.0, 0.06, m);
    // r5 (detail#14): less regular tufts — irregular gaps inside the masses and a clumped size field (big old clumps
    // next to young ones) instead of one even scatter
    const gapN = noise.noise2(x * 2.6 + 91.0, z * 2.6 - 37.0);
    if (kind !== 'fern' && gapN > 0.5 - 0.25 * (1 - edgeK)) return;
    const clumpK = 0.72 + 0.42 * (0.5 + 0.5 * noise.noise2(x * 1.9 - 5.0, z * 1.9 + 71.0));
    if (elig[k] === 3) { if (kind === 'iris') kind = 'fern'; dens *= 0.45; }
    if (r() > dens * (0.55 + 0.45 * edgeK)) { if (hd) cD.dens++; return; }
    const y = ok(x, z, kind === 'fern' ? 0.15 : 0.05); if (y === null) { if (hd) cD.okNull++; return; }
    add(kind, x, z, y, kind === 'fern' ? (onHillSoil ? 0.85 + r() * 0.55 : 0.75 + r() * 0.5) : (0.7 + 0.35 * edgeK) * (0.9 + r() * 0.3) * (onHillSoil ? 1.2 : 1) * clumpK);
    takeCell(x, z); colonies++; if (hd) cD.placed++;
  });
  S.stats.colonies = colonies;
  tm('colonies');

  // ---------------------------------------------------------------- 4. shore: 石菖蒲 at rock feet, grasses on open banks
  let shore = 0;
  for (let i = 0; i < layout.POND.length; i++) {
    const [ax, az] = layout.POND[i], [bx, bz] = layout.POND[(i + 1) % layout.POND.length];
    const segL = Math.hypot(bx - ax, bz - az);
    for (let t = 0; t < segL; t += 0.16) {
      const u = t / segL, px = lerp(ax, bx, u), pz = lerp(az, bz, u);
      for (let q = 0; q < 2; q++) {
        const x = px + (r() - 0.5) * 1.4, z = pz + (r() - 0.5) * 1.4;
        const sd = layout.shoreDistance(x, z);
        if (sd < -0.25 || sd > 1.1) continue;
        if (!S.clear(x, z, 0.08, { water: true })) continue;
        const rk = rockAt(x, z); if (rk > 0.05) continue;
        const nearRock = rockD[ci(x, z)] < 0.5;
        const gate = field(x, z, 0.5, 77);
        const y = Math.max(layout.WATER_Y - 0.03, S.ground(x, z));
        if (nearRock && gate > 0.35 && r() < 0.5) { add('acorus', x, z, y, 0.8 + r() * 0.5); shore++; }
        else if (!nearRock && sd > -0.1 && sd < 0.7 && gate > 0.58 && r() < 0.18) { add('grass', x, z, y, 0.7 + r() * 0.5); shore++; }
        else if (sd > 0.35 && gate > 0.45 && r() < 0.3 && elig[ci(x, z)]) { add(r() < 0.5 ? 'acorus' : 'rein', x, z, y, 0.8 + r() * 0.3); shore++; }
      }
    }
  }
  S.stats.shore = shore;
  tm('shore');

  // ---------------------------------------------------------------- 5. rock tops, crevices & rock feet
  let rockTop = 0, crevice = 0, rockFoot = 0;
  if (rockH) {
    jgrid(0.17, (x, z) => {
      const rk = rockAt(x, z);
      if (rk > 0.15 && rk < 4.5) {
        if (S.structure(x, z) || !S.clear(x, z, 0, { water: true })) return;
        const e = 0.07, gx = (rockAt(x + e, z) - rockAt(x - e, z)) / (2 * e), gz = (rockAt(x, z + e) - rockAt(x, z - e)) / (2 * e);
        const slope = Math.hypot(gx, gz);
        if (slope > 1.1) return;
        // crevice/pocket: surrounded by higher rock within ~0.45 m
        let higher = 0; for (let q = 0; q < 8; q++) { const a = q * 0.785; if (rockAt(x + Math.cos(a) * 0.45, z + Math.sin(a) * 0.45) > rk + 0.18) higher++; }
        const y = gF(x, z) + rk;
        const nrm = V(-gx, 1, -gz).normalize();
        const tilt = [Math.atan2(nrm.z, nrm.y), -Math.atan2(nrm.x, nrm.y)];
        const sd = layout.shoreDistance(x, z);
        if (higher >= 4 && slope < 0.6 && r() < 0.5) {                       // planting pocket
          const q = r();
          add(q < 0.45 ? 'fern' : q < 0.75 ? 'acorus' : 'oph', x, z, y, 0.55 + r() * 0.35, { tilt: [tilt[0] * 0.4, tilt[1] * 0.4] });
          mossCushion(moss, r, x + (r() - 0.5) * 0.1, y, z + (r() - 0.5) * 0.1, 0.1 + r() * 0.06, 0.03);
          crevice++; return;
        }
        if (slope < 0.55 && r() < 0.16) {
          if (sd < 3 && sd > -0.4 && r() < 0.45) add('sax', x, z, y + 0.006, 0.9 + r() * 0.5, { tilt });
          else if (r() < 0.7) mossPatch(moss, r, x, z, 0.1 + r() * 0.16, (px, pz) => { const h = rockH(px, pz); return h > gF(px, pz) + 0.1 ? h : -100; });
          else mossCushion(moss, r, x, y - 0.006, z, 0.05 + r() * 0.06, 0.015 + r() * 0.01, tilt);
          rockTop++;
        }
        return;
      }
      // rock feet: moss cushions, ferns, 麦冬 nestled against the stone
      const k = ci(x, z);
      if (!elig[k] || rockD[k] > 0.4) return;
      if (r() > 0.55) return;
      const sd = layout.shoreDistance(x, z);
      const y = ok(x, z); if (y === null) return;
      const q = r();
      if (sd < 0.9) { if (q < 0.5) add('acorus', x, z, Math.max(layout.WATER_Y - 0.02, y), 0.8 + r() * 0.4); }
      else if (q < 0.22) add('fern', x, z, y, 0.6 + r() * 0.4);
      else if (q < 0.55) mossCushion(moss, r, x, y, z, 0.07 + r() * 0.08, 0.025 + r() * 0.02);
      else if (q < 0.8 && !taken.has(k)) add('oph', x, z, y, 0.75 + r() * 0.35);
      rockFoot++;
    });
  }
  S.stats.rock = { rockTop, crevice, rockFoot };
  tm('rock');

  // ---------------------------------------------------------------- 6. leaf litter: groves, under trees, wall feet
  let litter = 0;
  jgrid(0.32, (x, z) => {
    const k = ci(x, z); if (!elig[k]) return;
    const grove = groveG[k], sh = shadeG[k];
    const bareN = smoothstep(0.42, 0.62, noise.noise2(x * 0.42 + 61.0, z * 0.42 - 17.0));   // bare damp-soil patches collect litter
    const p = (grove ? 0.7 : sh > 0.35 ? 0.06 + 0.1 * sh : 0.03) + 0.22 * bareN;
    if (r() > p) return;
    let y = ok(x, z); if (y === null) return;
    y += 0.024 * mossAt(x, z);                                  // r5: lie ON the moss shells, not under them
    if (grove) L.litterB[0].push({ pos: [x, y, z], rotY: r() * 6.28, scale: 0.8 + r() * 0.5, color: [0.85 + r() * 0.25, 0.85 + r() * 0.2, 0.8] });
    else L.litterM[0].push({ pos: [x, y, z], rotY: r() * 6.28, scale: 0.6 + r() * 0.5, color: [0.85 + r() * 0.2, 0.85 + r() * 0.15, 0.82] });
    litter++;
  });
  // r3: leaf litter caught on stone treads / stepping stones (under trees, on the hill stairs)
  if (occH) for (const p of layout.PATHS) {
    if (p.type !== 'steps' && p.type !== 'stepping') continue;
    for (const [x0, z0, ang] of alongPolyline(p.pts, 0.3, r, 0.2)) {
      const sh = shade(x0, z0), hillish = gF(x0, z0) > 0.8;
      if (r() > 0.12 + 0.5 * sh + (hillish ? 0.25 : 0)) continue;
      const o = (r() - 0.5) * p.width * 0.35, x = x0 - Math.sin(ang) * o, z = z0 + Math.cos(ang) * o;
      const h = occH(x, z), d = h - gF(x, z);
      if (h < -50 || d < -0.05 || d > 0.7 || S.structure(x, z)) continue;
      // flat tread only: the same height a few cm around
      let flat = true; for (const [dx, dz] of [[0.09, 0], [-0.09, 0], [0, 0.09], [0, -0.09]]) if (Math.abs(occH(x + dx, z + dz) - h) > 0.025) flat = false;
      if (!flat) continue;
      L.litterM[0].push({ pos: [x, h + 0.004, z], rotY: r() * 6.28, scale: 0.45 + r() * 0.2, color: [0.8 + r() * 0.2, 0.8 + r() * 0.15, 0.78] });
      litter++;
    }
  }
  // r3b de-perfection: fallen leaves under every shrub (drip line, biased downwind where the wind collects them),
  // yellowed / browned; own rng stream so the stage-A ground sequence is unchanged
  if (S.shrubBases) {
    const rl = S.rand('shrubLitter');
    const wd = [0.87, 0.49];
    let nSL = 0;
    for (const [sx, sz, rad, sp, sy] of S.shrubBases) {
      if (sp === 'ruo') continue;
      const n = 1 + Math.floor(rl() * (sp === 'azalea' || sp === 'lamei' || sp === 'gardenia' ? 3 : 2));
      for (let k = 0; k < n; k++) {
        const a = rl() * 6.28, d = rad * (0.25 + rl() * 0.7);
        const x = sx + Math.cos(a) * d + wd[0] * rad * 0.35, z = sz + Math.sin(a) * d + wd[1] * rad * 0.35;
        const y = ok(x, z); if (y === null || Math.abs(y - sy) > 0.35) continue;
        const kk = rl();
        L.litterM[0].push({ pos: [x, y, z], rotY: rl() * 6.28, scale: 0.32 + rl() * 0.3, color: kk < 0.5 ? [1.0 + rl() * 0.15, 0.92 + rl() * 0.1, 0.62] : [0.82 + rl() * 0.15, 0.8 + rl() * 0.12, 0.74] });
        litter++; nSL++;
      }
    }
    S.stats.shrubLitter = nSL;
  }
  // r5 (detail#14): fallen twigs (and a leaf or two) lying on the lawn moss and under the trees; own rng stream
  {
    const rt = S.rand('lawnTwigs'); let nT = 0;
    jgrid(0.45, (x, z) => {
      const k = ci(x, z); if (elig[k] !== 1) return;
      const sh = shadeG[k], mv = mossAt(x, z);
      if (rt() > 0.035 + 0.1 * sh + 0.05 * groveG[k]) return;
      const y = ok(x, z); if (y === null) return;
      L.twig[0].push({ pos: [x, y + 0.024 * mv, z], rotY: rt() * 6.28, scale: 0.7 + rt() * 0.6, color: [0.72 + rt() * 0.2, 0.7 + rt() * 0.16, 0.66 + rt() * 0.12] });
      nT++;
    });
    S.stats.twigs = nT;
  }
  // r5 (detail#14): real 3-D moss cushions (lobed domes, broken outlines) in the shaded / damp parts of the lawn moss
  {
    const rc = S.rand('lawnCushions'); let nC = 0;
    jgrid(0.4, (x, z) => {
      const k = ci(x, z); if (elig[k] !== 1) return;
      const mv = mossAt(x, z); if (mv < 0.5) return;
      const cl = noise.noise2(x * 0.9 - 41.0, z * 0.9 + 17.0);
      if (rc() > (0.16 + 0.3 * shadeG[k]) * smoothstep(-0.2, 0.45, cl)) return;
      const y = ok(x, z); if (y === null) return;
      const n = 1 + Math.floor(rc() * 3);
      for (let q = 0; q < n; q++) {
        const a = rc() * 6.28, d = q ? 0.05 + rc() * 0.12 : 0;
        mossCushion(moss, rc, x + Math.cos(a) * d, y + 0.004, z + Math.sin(a) * d, 0.04 + rc() * 0.12, 0.016 + rc() * 0.026);
      }
      nC++;
    });
    S.stats.lawnCushions = nC;
  }
  // r7 s3 matint pockets v4 (planner 11-05 budget: v3 added +619k verts to the moss mesh; whole pocket stack <= 0.5 M in the hill view).
  // The colony layout is ONE integer-hash mask shared with the terrain shader (pkColony == GLSL mtPkColony, same terms): the terrain
  // draws the colonies flat at every distance (and in the PT bake); the 3-D lobes live in 3 m LOD TILES (PocketLOD): full lobes < 4 m
  // (8-segment pole fans, 17 verts, ragged small edge lobes, tiny clumps in the gaps), simplified interior lobes 4-10 m (6 segments,
  // 13 verts), none beyond. Photomode's capture skips hidden meshes -> a photo gets the live camera's level. Separate meshes with the
  // carpet material + mossA (1, 0) = full coverage, as before. Colonies thinner on steep faces, none at sl > 2.6 or in contact's crease.
  if (PKM) {
    const RES = PKM.res, TILE = 3.0, tiles = new Map();
    const tileOf = (x, y, z) => {
      const k = Math.floor(x / TILE) + ',' + Math.floor(z / TILE); let T = tiles.get(k);
      if (!T) { T = { l0: { g: new Geo(), a: [] }, l1: { g: new Geo(), a: [] }, box: [1e9, 1e9, 1e9, -1e9, -1e9, -1e9] }; tiles.set(k, T); }
      const b = T.box; b[0] = Math.min(b[0], x - 0.12); b[1] = Math.min(b[1], y - 0.12); b[2] = Math.min(b[2], z - 0.12);
      b[3] = Math.max(b[3], x + 0.12); b[4] = Math.max(b[4], y + 0.12); b[5] = Math.max(b[5], z + 0.12);
      return T;
    };
    const colonyM = (px, pz, pk) => pkColony(px, pz) + 0.1 + 0.12 * (smoothstep(0.3, 0.8, pk.w) - 0.5) - 0.48 * smoothstep(1.4, 2.6, pk.sl) - 0.6 * pk.crease;
    const nrmAt = (x, z) => { const e = 0.03; const n = V(-(S.ground(x + e, z) - S.ground(x - e, z)) / (2 * e), 1, -(S.ground(x, z + e) - S.ground(x, z - e)) / (2 * e)).normalize(); return [n.x, n.y, n.z]; };
    const tintAt = (px, pz) => { const ts = noise.noise2(px * 2.2 + 5.1, pz * 2.2 - 3.3) * 0.5 + 0.5; return CUSHION_TINTS[Math.min(CUSHION_TINTS.length - 1, Math.max(0, Math.floor(ts * CUSHION_TINTS.length)))].map((c) => c * 0.88); };
    const scan = (rp, SP, fn) => {
      const nPer = (RES / SP) ** 2;
      for (let j = 0; j < PKM.nz; j++) for (let i = 0; i < PKM.nx; i++) {
        if (PKM.W[j * PKM.nx + i] < 0.3) continue;
        const ns = Math.floor(nPer + rp());
        for (let q = 0; q < ns; q++) {
          const px = PKM.x0 + (i + rp() - 0.5) * RES, pz = PKM.z0 + (j + rp() - 0.5) * RES;
          const pk = PKM.at(px, pz); if (pk.w >= 0.3) fn(px, pz, colonyM(px, pz, pk));
        }
      }
    };
    let nS = 0, nIn = 0, nGap = 0, n0 = 0, n1 = 0;
    {   // level 0 (< 4 m): lobes 2.8-9 cm on 4 cm jittered samples, big inner lobes sparser, tiny 1-3 lobe clumps in the humus gaps
      const rp = S.rand('pocketCushions'), SP = 0.04;
      scan(rp, SP, (px, pz, m) => {
        nS++;
        if (m > 0) {
          nIn++;
          const e = smoothstep(0, 0.35, m), w = (0.028 + 0.062 * e) * (0.8 + 0.4 * rp());
          if (rp() > Math.min(1, (SP / w) ** 2)) return;
          const y = S.ground(px, pz);
          pocketLobe(tileOf(px, y, pz).l0, rp, px, y, pz, w, w * (0.26 + 0.14 * rp()) * (0.7 + 0.3 * e), nrmAt(px, pz), tintAt(px, pz), 8); n0++;
        } else if (m > -0.25 && rp() < 0.05) {
          nGap++;
          const ng = 1 + Math.floor(rp() * 2.2), w = 0.012 + 0.012 * rp();
          for (let g = 0; g < ng; g++) {
            const ga = rp() * 6.28, gd = g ? w * (0.7 + 0.5 * rp()) : 0, gx = px + Math.cos(ga) * gd, gz = pz + Math.sin(ga) * gd, gy = S.ground(gx, gz);
            pocketLobe(tileOf(gx, gy, gz).l0, rp, gx, gy, gz, w * (g ? 0.55 + 0.35 * rp() : 1), w * 0.4, nrmAt(gx, gz), CUSHION_TINTS[g % CUSHION_TINTS.length].map((c) => c * 0.88), 6); n0++;
          }
        }
      });
    }
    {   // level 1 (4-10 m): colony interiors only, bigger 6-segment lobes on 6 cm samples (the terrain colony carries the ragged edge)
      const rp = S.rand('pocketCushionsL1'), SP = 0.06;
      scan(rp, SP, (px, pz, m) => {
        if (m < 0.06) return;
        const e = smoothstep(0, 0.35, m), w = (0.045 + 0.05 * e) * (0.85 + 0.3 * rp());
        if (rp() > Math.min(1, (SP / (0.9 * w)) ** 2)) return;
        const y = S.ground(px, pz);
        pocketLobe(tileOf(px, y, pz).l1, rp, px, y, pz, w, w * (0.26 + 0.1 * rp()) * (0.7 + 0.3 * e), nrmAt(px, pz), tintAt(px, pz), 6); n1++;
      });
    }
    const grp = new THREE.Group(); grp.name = 'mtPocketCushions';
    const list = []; let v0 = 0, v1 = 0;
    for (const T of tiles.values()) {
      const lod = new PocketLOD(T.box, ctx.camera);
      const mk = (gm, L) => {
        if (!gm.g.count) return 0;
        const n = gm.g.count, g = gm.g.build(); g.setAttribute('mossA', new THREE.Float32BufferAttribute(gm.a, 2));
        const m = new THREE.Mesh(g, mossMat); m.name = 'mossPocket' + L; m.userData.pmGroundDrape = true;
        prepMesh(ctx, m, { castShadow: false, pointShadow: false, reflect: false, prepass: true });
        m.visible = L === 1; lod.lv[L] = m; lod.add(m);
        return n;
      };
      const a = mk(T.l0, 0), b = mk(T.l1, 1);
      v0 += a; v1 += b; list.push({ box: T.box, v0: a, v1: b });
      grp.add(lod);
    }
    root.add(grp);
    const count = (pos, fov = 42, look = null, aspect = 16 / 9) => {   // verts a camera there would keep (frustum too when `look` is given)
      let cam = null; if (look) { cam = new THREE.PerspectiveCamera(fov, aspect, 0.05, 4000); cam.position.set(...pos); cam.lookAt(...look); cam.updateMatrixWorld(); }
      let n = 0; for (const t of list) { let L = pocketLevel(t.box, pos[0], pos[1], pos[2], fov, 1); if (L < 2 && cam && !pocketInView(t.box, cam)) L = 2; n += L === 0 ? t.v0 : L === 1 ? t.v1 : 0; }
      return n;
    };
    const live = () => { let n = 0; grp.traverse((o) => { if (o.isMesh && o.visible) n += o.geometry.attributes.position.count; }); return n; };
    if (ctx.registry) ctx.registry.mtPocketLOD = { tiles: list.length, v0, v1, count, live };
    S.stats.pocketCushions = { tiles: list.length, samples: nS, cover: +(nIn / Math.max(1, nS)).toFixed(3), gap: nGap, lobes0: n0, lobes1: n1, verts0: v0, verts1: v1, hillView: count([4, 7, 4], 42, [17, 3, 6]), rockZ14: count([4, 7, 4], 14, [14.778, 2.755, 7.132]) };
    console.log('[matint] pocket cushions ' + JSON.stringify(S.stats.pocketCushions));
  }
  S.stats.litter = litter;
  tm('litter');

  // ---------------------------------------------------------------- meshes
  let nInst = 0;
  const gcMeshes = [];
  for (const k of Object.keys(tpl)) tpl[k].forEach((geo, i) => {
    const rawList = L[k][i]; if (!rawList.length) return;
    const _pd = ctx.quality?.plantDensity ?? 1.0;
    const list = _pd < 0.99 ? rawList.filter((_, _idx) => (((_idx * 2654435761) >>> 0) / 4294967296) < _pd) : rawList;
    if (!list.length) return;
    const m = instanced(geo.build(), mat, list, 'gc_' + k + i);
    if (ctx.quality?.zeroLossOpt) freeAfterUpload(m.geometry);
    m.userData.pmGroundRest = true;   // GROUND V3 (parity): instances rest on the ground -> re-seated on the displaced PT surface
    const shoreKind = k === 'grass' || k === 'acorus';
    // r3: every tuft writes the AO / contact / SSR prepass (CONTRACT 11.2); r3b: the litter too (every foliage mesh)
    prepMesh(ctx, m, { castShadow: false, pointShadow: false, reflect: shoreKind && !ctx.quality?.pondReflLean, prepass: true });
    root.add(m); nInst += list.length;
    if (!shoreKind) gcMeshes.push(m);
  });
  if (ctx.quality?.zeroLossOpt && gcMeshes.length) {
    const gcMaxY = ctx.quality.id === 'low' ? 7.5 : ctx.quality.id === 'medium' ? 9.0 : 11.5;
    let gcVis = true;
    ctx.onUpdate(() => {
      const y = ctx.camera.position.y;
      const lim = gcMaxY * (ctx.lodScale || 1);
      if (gcVis && y > lim + 0.6) { gcVis = false; for (const m of gcMeshes) m.visible = false; }
      else if (!gcVis && y < lim - 0.6) { gcVis = true; for (const m of gcMeshes) m.visible = true; }
    });
  }
  // r7 s3 GROUND step 5 (contact's litter piles at rock feet / tree roots / path edges): the litter templates, geometry built ON DEMAND
  // (nothing is built or drawn unless a module asks; the instanced groundcover material is shared read-only)
  if (ctx.registry) {
    const ltG = { litterB: tpl.litterB, litterM: tpl.litterM, twig: tpl.twig }, ltC = {};
    ctx.registry.litterTpl = { kinds: Object.keys(ltG), variants: (k) => ltG[k]?.length || 0, geo: (k, i = 0) => (ltC[k + ':' + i] ||= ltG[k]?.[i]?.build() || null), material: mat };
  }
  // r7 s3 matint #12 diagnosis: ?mtnocarpet=1 (review only) builds no moss carpet mesh (shows the terrain under it, live + PT)
  const mossMaxY = ctx.quality?.mossMaxY ?? 999;
  if (moss.g.count && ctx.params?.get('mtnocarpet') !== '1' && mossMaxY > 0) {
    const g = moss.g.build(); g.setAttribute('mossA', new THREE.Float32BufferAttribute(moss.a, 2));
    if (ctx.quality?.zeroLossOpt) freeAfterUpload(g);
    const m = new THREE.Mesh(g, mossMat); m.name = 'mossCarpet'; m.userData.pmGroundDrape = true;   // GROUND V3 (parity): draped shell, re-seat per vertex
    prepMesh(ctx, m, { castShadow: false, pointShadow: false, reflect: false, prepass: true });
    root.add(m);
    if (mossMaxY < 100) {
      let mVis = true;
      ctx.onUpdate(() => {
        const lim = mossMaxY * (ctx.lodScale || 1);
        const y = ctx.camera.position.y;
        if (mVis && y > lim + 0.5) { mVis = false; m.visible = false; }
        else if (!mVis && y < lim - 0.5) { mVis = true; m.visible = true; }
      });
    }
  }
  S.groundMat = mat;
  S.stats.groundcover = nInst;
  S.stats.groundT = TT.slice(1).map((t, i) => t[0] + ':' + Math.round(t[1] - TT[i][1])).join(' ');
}
