// plants/aquatic.js — 荷 lotus bed (emergent cupped leaves with wavy margins and rolling water beads, floating leaves
// with turned-up edges, pink flowers, buds, seed pods), 睡莲 water lilies (V-notched pads, white/pink flowers),
// 芦苇 reeds and 菖蒲 sweet flag along the shore stretches, 浮萍 duckweed patches.
import * as THREE from 'three';
import {
  Geo, V, leafStrip, trueLeaf, tube, placeMatrix, polyBounds, pointInPolygon, distToPolygonEdge,
  clamp, lerp, smoothstep, rotAxis, dirYawElev, perp, alongPolyline, spline3, noise,
} from './lib.js';
import { makeAtlas, paintLeaf, SHAPES, twig, rgb, jit, mixc } from './tex.js';
import { plantMaterial } from './mat.js';

function inRect(c, h, x, y, w, hh, fn) {
  for (const g of [c, h]) { g.save(); g.beginPath(); g.rect(x, y, w, hh); g.clip(); }
  fn(); c.restore(); h.restore();
}

// ============================================================================ painters
function paintLotusLeaf(c, h, x0, y0, S, r, o) {
  const cx = x0 + S / 2, cy = y0 + S / 2, R = S * 0.485;
  const edge = new Path2D();
  for (let i = 0; i <= 160; i++) {
    const a = (i / 160) * Math.PI * 2;
    const rr = R * (1 - 0.015 * Math.sin(a * 9 + o.ph) - 0.01 * Math.sin(a * 23)) * (o.notch ? (1 - 0.97 * Math.exp(-Math.pow((a - Math.PI / 2) / 0.085, 2))) : 1);
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr; if (i) edge.lineTo(x, y); else edge.moveTo(x, y);
  }
  edge.closePath();
  const g = c.createRadialGradient(cx, cy, 0, cx, cy, R);
  g.addColorStop(0, rgb(...o.center)); g.addColorStop(0.12, rgb(...mixc(o.center, o.base, 0.6))); g.addColorStop(0.5, rgb(...o.base)); g.addColorStop(1, rgb(...o.rim));
  c.fillStyle = g; c.fill(edge);
  h.fillStyle = 'rgb(150,150,150)'; h.fill(edge);
  c.save(); c.clip(edge); h.save(); h.clip(edge);
  // waxy bloom mottling
  for (let i = 0; i < 70; i++) {
    const a = r() * 6.28, d = Math.sqrt(r()) * R, mx = cx + Math.cos(a) * d, my = cy + Math.sin(a) * d, rr = S * (0.03 + r() * 0.08);
    const gg = c.createRadialGradient(mx, my, 0, mx, my, rr); const cc = r() < 0.5 ? o.bloom : [30, 55, 30];
    gg.addColorStop(0, rgb(...cc, 0.08 + r() * 0.08)); gg.addColorStop(1, rgb(...cc, 0)); c.fillStyle = gg; c.fillRect(mx - rr, my - rr, rr * 2, rr * 2);
  }
  // radial primary veins forking toward the margin.
  // r6 (a5-detail#13 "perfect radial veins"): uneven spacing, each vein drifts (curved), forks at its own radius
  // (one or two forks, unequal arms), lower contrast on the upper surface (the veins stand out underneath).
  const nv = o.veins;
  const gaps = []; let gs = 0;
  for (let k = 0; k < nv; k++) { const gk = 0.7 + r() * 0.6; gaps.push(gk); gs += gk; }
  let acc = r() * 6.28;
  const vAlpha = o.veinA ?? 0.34;
  for (let k = 0; k < nv; k++) {
    const a = acc; acc += (gaps[k] / gs) * Math.PI * 2;
    const curv = (r() - 0.5) * 0.22, fr = 0.5 + r() * 0.24;
    const at = (rho) => a + curv * rho * rho;
    const P = (rho, da = 0) => [cx + Math.cos(at(rho) + da) * R * rho, cy + Math.sin(at(rho) + da) * R * rho];
    const stroke = (pts, wc, wh, al) => {
      c.strokeStyle = rgb(...o.vein, al); c.lineWidth = S * wc; c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke();
      h.strokeStyle = 'rgba(176,176,176,1)'; h.lineWidth = S * wh; h.beginPath(); pts.forEach(([x, y], i) => (i ? h.lineTo(x, y) : h.moveTo(x, y))); h.stroke();
    };
    const trunk = []; for (let i = 0; i <= 8; i++) trunk.push(P(0.02 + (fr - 0.02) * i / 8));
    stroke(trunk, 0.0055 * (0.8 + r() * 0.4), 0.008, vAlpha);
    const spread = 0.04 + r() * 0.07, skew = (r() - 0.5) * 0.04;
    for (const s of [-1, 1]) {
      const arm = []; const da = s * spread + skew;
      for (let i = 0; i <= 6; i++) { const rho = fr + (0.985 - fr) * i / 6; arm.push(P(rho, da * Math.pow(i / 6, 0.6))); }
      stroke(arm, 0.0032 * (0.75 + r() * 0.5), 0.005, vAlpha * 0.85);
      if (r() < 0.45) {        // second fork near the margin on one arm
        const f2 = fr + (0.985 - fr) * (0.45 + r() * 0.3), sub = [];
        for (let i = 0; i <= 4; i++) { const rho = f2 + (0.985 - f2) * i / 4; sub.push(P(rho, da + s * (0.025 + r() * 0.01) * (i / 4))); }
        stroke(sub, 0.0022, 0.0035, vAlpha * 0.6);
      }
    }
  }
  // fine reticulate veinlets (polygon mesh look) on the height map + faint colour (wobbling, not concentric circles)
  h.strokeStyle = 'rgba(138,138,138,0.6)'; h.lineWidth = 1; c.strokeStyle = rgb(...o.vein, 0.06);
  const rph = r() * 50;
  for (let ring = 1; ring < 14; ring++) {
    const rr = R * (ring + (r() - 0.5) * 0.5) / 14; h.beginPath(); c.beginPath();
    for (let i = 0; i <= 90; i++) { const a = (i / 90) * 6.283; const q = rr * (1 + 0.035 * Math.sin(a * nv + ring) + 0.05 * noise.noise2(Math.cos(a) * 2 + rph, Math.sin(a) * 2 + ring * 0.7)); const px = cx + Math.cos(a) * q, py = cy + Math.sin(a) * q; if (i) { h.lineTo(px, py); c.lineTo(px, py); } else { h.moveTo(px, py); c.moveTo(px, py); } }
    h.stroke(); c.stroke();
  }
  // damage: browned / yellowed margin patches, small holes
  if (o.damage) {
    for (let i = 0; i < o.damage; i++) {
      const a = r() * 6.28, mx = cx + Math.cos(a) * R, my = cy + Math.sin(a) * R, rr = S * (0.04 + r() * 0.1);
      const gg = c.createRadialGradient(mx, my, 0, mx, my, rr); gg.addColorStop(0, rgb(130, 105, 55, 0.95)); gg.addColorStop(0.6, rgb(150, 130, 70, 0.7)); gg.addColorStop(1, rgb(150, 140, 70, 0));
      c.fillStyle = gg; c.fillRect(mx - rr, my - rr, rr * 2, rr * 2);
    }
  }
  // the navel (where the stalk attaches beneath)
  c.fillStyle = rgb(...mixc(o.center, [200, 205, 150], 0.3)); c.beginPath(); c.arc(cx, cy, S * 0.018, 0, 6.3); c.fill();
  h.fillStyle = 'rgb(110,110,110)'; h.beginPath(); h.arc(cx, cy, S * 0.02, 0, 6.3); h.fill();
  c.restore(); h.restore();
  if (o.drops) for (let i = 0; i < o.drops; i++) {
    const a = r() * 6.28, d = Math.sqrt(r()) * R * 0.9, dx = cx + Math.cos(a) * d, dy = cy + Math.sin(a) * d, dr = S * (0.008 + r() * 0.016);
    const gg = h.createRadialGradient(dx, dy, 0, dx, dy, dr); gg.addColorStop(0, 'rgb(255,255,255)'); gg.addColorStop(0.75, 'rgba(205,205,205,0.8)'); gg.addColorStop(1, 'rgba(150,150,150,0)');
    h.fillStyle = gg; h.beginPath(); h.arc(dx, dy, dr, 0, 6.3); h.fill();
    c.fillStyle = rgb(...mixc(o.base, [190, 200, 190], 0.25), 0.5); c.beginPath(); c.arc(dx, dy, dr * 0.8, 0, 6.3); c.fill();
  }
  c.strokeStyle = rgb(...o.rim, 0.8); c.lineWidth = 2; c.stroke(edge);
  if (o.damage) { c.save(); c.globalCompositeOperation = 'destination-out'; for (let i = 0; i < o.damage; i++) { const a = r() * 6.28, d = R * (0.92 + r() * 0.1); c.beginPath(); c.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, S * 0.02 + r() * S * 0.03, S * 0.012, a, 0, 6.3); c.fill(); } c.restore(); }
}

function paintPetal(c, h, x0, y0, W, Hh, r, o) {
  const L = Hh - 6;
  paintLeaf(c, h, x0 + W / 2, y0 + 2, 0, 1, {
    L, hw: o.hw || SHAPES.obovate(W * 0.45), c0: o.c0, c1: o.c1, edgeCol: o.edge, edgeW: 0.12,
    parallel: { n: o.pv || 9, w: 1, col: o.vein, a: 0.3, h: 128 }, mottle: { n: 6, a: 0.06 }, hgt: 160,
  }, r);
  // pink flush toward the tip (lotus)
  if (o.flush) {
    c.save(); c.translate(x0 + W / 2, y0 + 2);
    const g = c.createLinearGradient(0, L * 0.35, 0, L); g.addColorStop(0, rgb(...o.flush, 0)); g.addColorStop(1, rgb(...o.flush, 0.85));
    c.globalCompositeOperation = 'source-atop'; c.fillStyle = g; c.fillRect(-W / 2, 0, W, L); c.restore();
  }
}

function paintPod(c, h, x0, y0, S, r, dry) {
  const cx = x0 + S / 2, cy = y0 + S / 2, R = S * 0.46;
  c.fillStyle = rgb(...(dry ? [120, 100, 62] : [118, 150, 70])); c.beginPath(); c.arc(cx, cy, R, 0, 6.3); c.fill();
  h.fillStyle = 'rgb(160,160,160)'; h.beginPath(); h.arc(cx, cy, R, 0, 6.3); h.fill();
  const n = 18;
  for (let i = 0; i < n; i++) {
    const a = i < 1 ? 0 : (i < 7 ? (i / 6) * 6.28 : ((i - 7) / 11) * 6.28 + 0.3), d = i < 1 ? 0 : (i < 7 ? R * 0.38 : R * 0.72);
    const px = cx + Math.cos(a) * d, py = cy + Math.sin(a) * d, sr = R * 0.12;
    c.fillStyle = rgb(...(dry ? [50, 40, 26] : [70, 92, 40])); c.beginPath(); c.arc(px, py, sr, 0, 6.3); c.fill();
    c.fillStyle = rgb(...(dry ? [90, 70, 40] : [150, 170, 90])); c.beginPath(); c.arc(px - sr * 0.2, py - sr * 0.2, sr * 0.55, 0, 6.3); c.fill();
    h.fillStyle = 'rgb(90,90,90)'; h.beginPath(); h.arc(px, py, sr, 0, 6.3); h.fill();
    h.fillStyle = 'rgb(170,170,170)'; h.beginPath(); h.arc(px, py, sr * 0.6, 0, 6.3); h.fill();
  }
}

function paintStamens(c, h, x0, y0, S, r) {
  const cx = x0 + S / 2;
  for (let i = 0; i < 70; i++) {
    const a = (r() - 0.5) * 1.6, len = S * (0.5 + r() * 0.4);
    const ex = cx + Math.sin(a) * len, ey = y0 + Math.cos(a) * len;
    c.strokeStyle = rgb(236, 210, 120, 0.9); c.lineWidth = 2; c.beginPath(); c.moveTo(cx, y0); c.lineTo(ex, ey); c.stroke();
    c.fillStyle = rgb(240, 196, 70); c.beginPath(); c.ellipse(ex, ey, 2.5, 6, a, 0, 6.3); c.fill();
    h.strokeStyle = 'rgb(170,170,170)'; h.lineWidth = 2; h.beginPath(); h.moveTo(cx, y0); h.lineTo(ex, ey); h.stroke();
  }
}

/** r3: duckweed MAT (浮萍): connected dense mats with gaps and a soft, irregular edge fading out over the
 *  outer ~40 % of the card; dark yellow-green (linear ~0.05,0.09,0.02), a few paler new fronds. */
function paintDuckweed(c, h, x0, y0, S, r) {
  const cx = x0 + S / 2, cy = y0 + S / 2, sd = r() * 50;
  const mask = (x, y) => {
    const u = (x - cx) / (S * 0.5), v = (y - cy) / (S * 0.5), d = Math.hypot(u, v);
    const edge = 1 - smoothstep(0.45 + 0.18 * noise.noise2(u * 2.2 + sd, v * 2.2), 0.98, d);
    const m = 0.5 + 0.5 * noise.fbm2(u * 2.6 + sd, v * 2.6 - sd, 3);
    return edge * smoothstep(0.32, 0.55, m);
  };
  for (let i = 0; i < 9000; i++) {
    const x = x0 + 4 + r() * (S - 8), y = y0 + 4 + r() * (S - 8);
    if (r() > mask(x, y)) continue;
    const rr = 2.4 + r() * 2.6, k = r();
    const col = k < 0.08 ? [96, 112, 50] : k < 0.9 ? [56 + r() * 16, 78 + r() * 14, 32 + r() * 8] : [44, 62, 28];
    const a = r() * 3.14;
    // frond = 1-3 oval thalli budding from each other
    const nb = 1 + Math.floor(r() * 2.6);
    for (let b = 0; b < nb; b++) {
      const bx = x + Math.cos(a + b * 2.1) * rr * 0.9 * (b ? 1 : 0), by = y + Math.sin(a + b * 2.1) * rr * 0.9 * (b ? 1 : 0), br = rr * (b ? 0.7 : 1);
      c.fillStyle = rgb(...col); c.beginPath(); c.ellipse(bx, by, br, br * 0.72, a + b, 0, 6.3); c.fill();
      c.fillStyle = rgb(...mixc(col, [20, 28, 12], 0.35), 0.5); c.beginPath(); c.ellipse(bx + br * 0.15, by + br * 0.15, br * 0.35, br * 0.25, a, 0, 6.3); c.fill();
      h.fillStyle = 'rgb(170,170,170)'; h.beginPath(); h.ellipse(bx, by, br, br * 0.72, a + b, 0, 6.3); h.fill();
    }
  }
}

function paintReedLeaf(c, h, x0, y0, W, Hh, r, o) {
  paintLeaf(c, h, x0 + W / 2, y0 + 2, 0, 1, {
    L: Hh - 6, hw: (t) => W * o.w * Math.min(1, 0.5 + t * 5) * Math.pow(Math.max(0, 1 - t), 0.6),
    c0: o.c0, c1: o.c1, mid: { w: 3, col: mixc(o.c1, [210, 220, 170], 0.45), a: 0.6, h: 172 },
    parallel: { n: 7, w: 0.8, col: mixc(o.c1, [180, 195, 140], 0.4), a: 0.22, h: 124 }, mottle: { n: 4, a: 0.08 },
    tipBrown: o.tip ? { len: o.tip, col: [160, 140, 90], a: 0.95 } : null, drops: { n: 4, r: 4 }, hgt: 150,
  }, r);
}

function paintAquaticAtlas(renderer, r) {
  const A = makeAtlas(renderer, 2048, 2048, (c, h) => {
    const LOTUS = { base: [60, 94, 62], center: [134, 150, 100], rim: [54, 84, 52], bloom: [150, 172, 156], vein: [130, 152, 106], veins: 21 };
    inRect(c, h, 0, 0, 1024, 1024, () => paintLotusLeaf(c, h, 0, 0, 1024, r, { ...LOTUS, ph: 0.3 }));
    inRect(c, h, 1024, 0, 512, 512, () => paintLotusLeaf(c, h, 1024, 0, 512, r, { ...LOTUS, base: [84, 116, 70], rim: [110, 112, 60], ph: 1.7, damage: 9 }));
    inRect(c, h, 1536, 0, 512, 512, () => paintLotusLeaf(c, h, 1536, 0, 512, r, { ...LOTUS, base: [92, 130, 70], center: [160, 175, 110], rim: [96, 126, 64], ph: 2.5, veins: 19 }));
    // water lily pads (V notch)
    inRect(c, h, 1024, 512, 512, 512, () => paintLotusLeaf(c, h, 1024, 512, 512, r, { base: [30, 58, 26], center: [40, 66, 30], rim: [34, 56, 28], bloom: [60, 86, 46], vein: [56, 84, 44], veins: 15, ph: 0.9, notch: true, damage: 2, drops: 26 }));
    const LP = [
      { base: [62, 38, 30], center: [70, 46, 34], rim: [80, 40, 32], bloom: [92, 64, 50], vein: [96, 66, 48], ph: 2.1 },            // young maroon-bronze
      { base: [118, 112, 52], center: [126, 118, 58], rim: [132, 96, 46], bloom: [150, 140, 80], vein: [140, 130, 70], ph: 3.3, damage: 6 }, // yellowing
      { base: [38, 64, 28], center: [46, 72, 32], rim: [70, 50, 34], bloom: [70, 96, 50], vein: [62, 90, 46], ph: 4.1 },               // green, bronze rim
      { base: [54, 66, 30], center: [62, 74, 34], rim: [84, 54, 36], bloom: [100, 90, 50], vein: [80, 96, 50], ph: 5.0, damage: 3 },   // olive, mottled
    ];
    LP.forEach((o, k) => { const x = 1536 + (k % 2) * 256, y = 512 + Math.floor(k / 2) * 256; inRect(c, h, x, y, 256, 256, () => paintLotusLeaf(c, h, x, y, 256, r, { veins: 15, notch: true, drops: 10, ...o })); });
    // lotus petals (2), lily petals (4)
    inRect(c, h, 0, 1024, 256, 512, () => paintPetal(c, h, 0, 1024, 256, 512, r, { hw: LOTUS_HW(256 * 0.46), pv: 13, c0: [246, 236, 230], c1: [238, 196, 206], edge: [214, 120, 150], vein: [226, 160, 180], flush: [222, 110, 150] }));
    inRect(c, h, 256, 1024, 256, 512, () => paintPetal(c, h, 256, 1024, 256, 512, r, { hw: LOTUS_HW(256 * 0.46), pv: 13, c0: [248, 240, 236], c1: [244, 214, 220], edge: [226, 150, 176], vein: [232, 186, 200], flush: [230, 140, 170] }));
    const lily = [[[250, 250, 244], [246, 246, 236]], [[250, 248, 240], [240, 236, 222]], [[246, 214, 222], [232, 160, 184]], [[250, 236, 236], [240, 200, 210]]];
    lily.forEach((cc, i) => inRect(c, h, 512 + i * 128, 1024, 128, 256, () => paintPetal(c, h, 512 + i * 128, 1024, 128, 256, r, { hw: SHAPES.lanceolate(48), c0: cc[0], c1: cc[1], edge: mixc(cc[1], [200, 180, 180], 0.3), vein: mixc(cc[1], [220, 210, 210], 0.5), pv: 5 })));
    inRect(c, h, 512, 1280, 256, 256, () => paintPod(c, h, 512, 1280, 256, r, false));
    inRect(c, h, 768, 1280, 256, 256, () => paintPod(c, h, 768, 1280, 256, r, true));
    inRect(c, h, 1024, 1024, 256, 256, () => paintStamens(c, h, 1024, 1024, 256, r));
    // receptacle top (yellow)
    inRect(c, h, 1024, 1280, 256, 256, () => { c.fillStyle = rgb(226, 206, 110); c.beginPath(); c.arc(1152, 1408, 118, 0, 6.3); c.fill(); for (let i = 0; i < 16; i++) { const a = r() * 6.28, d = r() * 90; c.fillStyle = rgb(196, 178, 80); c.beginPath(); c.arc(1152 + Math.cos(a) * d, 1408 + Math.sin(a) * d, 9, 0, 6.3); c.fill(); } });
    // reed leaves (4) & sweet-flag swords (2)
    const reeds = [{ w: 0.4, c0: [62, 90, 40], c1: [74, 100, 46] }, { w: 0.38, c0: [68, 96, 44], c1: [82, 106, 50], tip: 0.12 }, { w: 0.42, c0: [58, 86, 38], c1: [70, 96, 42] }, { w: 0.36, c0: [80, 100, 50], c1: [104, 112, 58], tip: 0.25 }];
    reeds.forEach((o, i) => inRect(c, h, 1280 + i * 128, 1024, 128, 512, () => paintReedLeaf(c, h, 1280 + i * 128, 1024, 128, 512, r, o)));
    for (let i = 0; i < 2; i++) inRect(c, h, 1792 + i * 128, 1024, 128, 512, () => paintReedLeaf(c, h, 1792 + i * 128, 1024, 128, 512, r, { w: 0.34, c0: [62, 100, 40], c1: [78, 118, 46], tip: i ? 0.06 : 0 }));
    // duckweed patches
    for (let k = 0; k < 2; k++) inRect(c, h, k * 512, 1536, 512, 512, () => paintDuckweed(c, h, k * 512, 1536, 512, r));
    // stalk texture (opaque): green with prickle dots
    inRect(c, h, 1024, 1536, 256, 256, () => { c.fillStyle = rgb(92, 120, 64); c.fillRect(1024, 1536, 256, 256); for (let i = 0; i < 500; i++) { const x = 1024 + r() * 256, y = 1536 + r() * 256; c.fillStyle = rgb(60, 70, 40, 0.6); c.fillRect(x, y, 1.5, 1.5); h.fillStyle = 'rgb(200,200,200)'; h.fillRect(x, y, 2, 2); } for (let i = 0; i < 40; i++) { c.fillStyle = rgb(130, 150, 90, 0.25); c.fillRect(1024 + r() * 256, 1536, 2, 256); } });
  }, { bg: [70, 104, 60], normal: 2.0, name: 'aquatic' });
  const s = (x, y, w, hh) => A.uv(x + 1, y + 1, x + w - 1, y + hh - 1);
  A.r = {
    lotus: s(0, 0, 1024, 1024), lotusOld: s(1024, 0, 512, 512), lotusYoung: s(1536, 0, 512, 512),
    lily: [s(1024, 512, 512, 512), s(1536, 512, 256, 256), s(1792, 512, 256, 256), s(1536, 768, 256, 256), s(1792, 768, 256, 256)],
    bead: s(1100, 1600, 8, 8),
    petal: [s(0, 1024, 256, 512), s(256, 1024, 256, 512)], lilyPetal: [0, 1, 2, 3].map((i) => s(512 + i * 128, 1024, 128, 256)),
    pod: s(512, 1280, 256, 256), podDry: s(768, 1280, 256, 256), stamens: s(1024, 1024, 256, 256), recept: s(1024, 1280, 256, 256),
    reed: [0, 1, 2, 3].map((i) => s(1280 + i * 128, 1024, 128, 512)), sword: [0, 1].map((i) => s(1792 + i * 128, 1024, 128, 512)),
    duck: [s(0, 1536, 512, 512), s(512, 1536, 512, 512)], stalk: s(1028, 1540, 248, 248),
  };
  return A;
}

// ============================================================================ geometry
/** Disc leaf (peltate) with cup, wavy turned edge. c = centre, n = up normal. */
function disc(g, r, c, n, R, rect, o, wfn) {
  const rings = o.rings ?? 5, segs = o.segs ?? 22;
  const s = perp(n); rotAxis(s, n, r() * 6.28);
  const t = n.clone().cross(s).normalize();
  const uc = (rect[0] + rect[2]) / 2, vc = (rect[1] + rect[3]) / 2, uh = (rect[2] - rect[0]) / 2, vh = (rect[3] - rect[1]) / 2;
  const ph = r() * 6.28, ph2 = r() * 6.28, lobes = o.lobes ?? (5 + Math.floor(r() * 3));
  // r6: a radial TEAR along the seam (local angle 0 = 2pi): the two flaps part by `gap` rad at the rim and sag by `drop`
  const tear = o.tear || null;
  const tearF = (rho, a) => {
    if (!tear) return 0;
    const da = Math.min(a, Math.PI * 2 - a);
    return smoothstep(tear.rho0, 1, rho) * Math.exp(-da / 0.4);
  };
  // r6: a second, shallower wave (lotus leaves undulate irregularly, not in one clean sine)
  const lobes2 = lobes * 2 + 1, ph3 = r() * 6.28, wave2 = o.wave2 ?? 0;
  const zf = (rho, a) => {
    let z = o.cup * rho * rho;                                         // bowl
    z += o.wave * Math.pow(rho, 3) * Math.sin(a * lobes + ph);          // wavy margin
    z += wave2 * Math.pow(rho, 4) * Math.sin(a * lobes2 + ph3);
    z += o.edge * Math.pow(Math.max(0, rho - 0.7) / 0.3, 2);           // turned-up (or down) rim
    z += (o.tilt || 0) * rho * Math.cos(a - ph2);
    z -= o.navel ? 0.06 * Math.exp(-rho * rho * 60) : 0;               // central dip where water pools
    if (tear) z -= tear.drop * tearF(rho, a);
    return z;
  };
  const base = g.count;
  for (let i = 0; i <= rings; i++) {
    const rho = Math.pow(i / rings, 0.85);
    for (let j = 0; j <= segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      const x = Math.cos(a) * rho, y = Math.sin(a) * rho;
      const z = zf(rho, a);
      const ag = tear ? a + (a < Math.PI ? 1 : -1) * tear.gap * tearF(rho, a) : a;
      const p = c.clone().addScaledVector(s, Math.cos(ag) * rho * R).addScaledVector(t, Math.sin(ag) * rho * R).addScaledVector(n, z * R);
      // numeric normal
      const e = 0.02;
      const dzr = (zf(Math.min(1, rho + e), a) - zf(Math.max(0, rho - e), a)) / (2 * e);
      const dza = rho > 0.01 ? (zf(rho, a + e) - zf(rho, a - e)) / (2 * e * rho) : 0;
      const er = s.clone().multiplyScalar(Math.cos(a)).addScaledVector(t, Math.sin(a)), ea = s.clone().multiplyScalar(-Math.sin(a)).addScaledVector(t, Math.cos(a));
      const nn = n.clone().addScaledVector(er, -dzr).addScaledVector(ea, -dza).normalize();
      const sh = o.shade ? o.shade(rho) : 1;
      const cm = o.col ? o.col(rho, a) : null;      // r6: per-pad colour field (edge yellowing / scorch patches)
      const k0 = sh * o.tint[0] * (cm ? cm[0] : 1), k1 = sh * o.tint[1] * (cm ? cm[1] : 1), k2 = sh * o.tint[2] * (cm ? cm[2] : 1);
      g.vert(p.x, p.y, p.z, nn.x, nn.y, nn.z, uc + x * uh, vc + y * vh, k0, k1, k2, wfn(p));
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) {
    const a = base + i * (segs + 1) + j;
    g.quad(a, a + segs + 1, a + segs + 2, a + 1);
  }
  // (a tear is a real SPLIT: the seam columns j = 0 and j = segs are separate vertices, so the parted flaps leave a gap)
  // surface evaluator (for seating water beads on the real leaf shape)
  return (rho, a) => c.clone().addScaledVector(s, Math.cos(a) * rho * R).addScaledVector(t, Math.sin(a) * rho * R).addScaledVector(n, zf(rho, a) * R);
}

// ============================================================================ lotus flowers (r6)
// r6 (a5-detail#13 + a5-art#15): every petal is a modelled, cupped blade (trueLeaf 6 x 5 grid on the painted petal
// tile: concave face toward the flower axis, margins curled, lengthwise curve), stamens are real filaments + anthers
// around a flat-topped obconical receptacle, pods have a domed seed face. Stages: bud, half (day-1 / closing),
// open (day-2), closed (the night pose of a half / open flower: the module swaps day <-> night heads by env.day).
// lotus petal outline: narrow claw, widest at 0.6, broadly ROUNDED tip (not the pointed obovate of a leaf)
const LOTUS_F = (t) => (t < 0.6 ? 0.2 + 0.8 * Math.pow(Math.sin(Math.PI / 2 * t / 0.6), 0.75) : Math.pow(Math.max(0, 1 - Math.pow((t - 0.6) / 0.4, 2)), 0.55));
const LOTUS_HW = (W) => (t) => W * LOTUS_F(t);
const PETAL_SHAPE = (t) => Math.min(1, Math.max(0.12, 0.92 * LOTUS_F(clamp(t, 0, 0.97)) + 0.07));
// whorls: [count, elevation of the petal base (rad above the horizontal), lengthwise bend (- incurved), length factor]
const LOTUS_STAGE = {
  bud:    { wh: [[3, 1.28, -0.78, 1.0], [4, 1.36, -0.86, 0.95]], fold: 0.95, curl: 0.5, wid: 0.56 },
  closed: { wh: [[6, 1.16, -0.52, 1.0], [6, 1.27, -0.62, 0.95], [5, 1.38, -0.74, 0.86]], fold: 0.9, curl: 0.5, wid: 0.66 },
  half:   { wh: [[6, 0.86, -0.18, 1.0], [6, 1.14, -0.42, 0.95], [5, 1.34, -0.7, 0.86]], fold: 0.85, curl: 0.5, wid: 0.7 },
  open:   { wh: [[7, 0.42, 0.1, 1.0], [6, 0.72, -0.06, 0.95], [5, 0.94, -0.12, 0.86]], fold: 0.8, curl: 0.55, wid: 0.74 },
};
const mix3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const solidRect = (rc, k = 0.07) => { const um = (rc[0] + rc[2]) / 2, vm = (rc[1] + rc[3]) / 2, du = (rc[2] - rc[0]) * k, dv = (rc[3] - rc[1]) * k; return [um - du, vm - dv, um + du, vm + dv]; };

/** one modelled petal at `base`, leaving the axis `n` along `out` at elevation `elev`; concave face toward the axis */
function lotusPetal(g, r, base, out, n, elev, o) {
  const ce = Math.cos(elev), se = Math.sin(elev);
  const dir = out.clone().multiplyScalar(ce).addScaledVector(n, se).normalize();
  const up = n.clone().multiplyScalar(ce).addScaledVector(out, -se).normalize();
  return trueLeaf(g, {
    base, dir, up, len: o.len, wid: o.wid, rect: o.rect, shape: PETAL_SHAPE, segs: o.segs ?? 5, cols: 5,
    fold: o.fold, curl: o.curl ?? 0.35, bend: o.bend, bendPow: o.bendPow ?? 1.4, twist: o.twist ?? 0, wave: o.wave ?? 0.003,
    tint: o.tint, wfn: o.wfn, phase: r(),
  });
}

/** flat-topped head: obconical side (stalk tile) + slightly domed seed face (pod tile). Returns the face centre. */
function podHead(g, A, top, n, R, H, o) {
  const s = perp(n), t = n.clone().cross(s), wfn = o.wfn;
  tube(g, { pts: [top.clone(), top.clone().addScaledVector(n, H * 0.45), top.clone().addScaledVector(n, H)], radii: [R * 0.3, R * 0.72, R], sides: 14, rect: A.r.stalk, tint: o.side, wfn });
  // rounded lip: a short ring just inside the rim, then the seed face
  const rect = o.rect, uc = (rect[0] + rect[2]) / 2, vc = (rect[1] + rect[3]) / 2, uh = (rect[2] - rect[0]) / 2, vh = (rect[3] - rect[1]) / 2;
  const c = top.clone().addScaledVector(n, H + R * (o.dome ?? 0.08)), base = g.count, tf = o.face;
  g.vert(c.x, c.y, c.z, n.x, n.y, n.z, uc, vc, tf[0], tf[1], tf[2], wfn(c));
  const NS = 16;
  for (let j = 0; j <= NS; j++) {
    const a = (j / NS) * 6.2832, ca = Math.cos(a), sa = Math.sin(a);
    const p = top.clone().addScaledVector(n, H + R * 0.02).addScaledVector(s, ca * R * 0.97).addScaledVector(t, sa * R * 0.97);
    const nn = n.clone().addScaledVector(s, ca * 0.35).addScaledVector(t, sa * 0.35).normalize();
    g.vert(p.x, p.y, p.z, nn.x, nn.y, nn.z, uc + ca * uh * 0.97, vc + sa * vh * 0.97, tf[0] * 0.92, tf[1] * 0.92, tf[2] * 0.92, wfn(p));
  }
  for (let j = 0; j < NS; j++) g.tri(base, base + 1 + j, base + 2 + j);
  return c;
}

/** filaments + anthers radiating from the receptacle foot (lotus: ~200 stamens; `count` of them modelled) */
function lotusStamens(g, A, r, top, n, count, o) {
  const rc = solidRect(A.r.recept), s0 = perp(n), wfn = o.wfn;
  for (let i = 0; i < count; i++) {
    const az = i * 2.39996 + r() * 0.3, out = s0.clone(); rotAxis(out, n, az);
    const el = o.elev[0] + r() * (o.elev[1] - o.elev[0]);
    const d = out.clone().multiplyScalar(Math.cos(el)).addScaledVector(n, Math.sin(el)).normalize();
    const len = o.len * (0.8 + r() * 0.4);
    const b = top.clone().addScaledVector(n, 0.002 + r() * 0.004).addScaledVector(out, o.r0 * (0.85 + r() * 0.3));
    const m = b.clone().addScaledVector(d, len * 0.62), e = b.clone().addScaledVector(d, len);
    if (o.droop) { m.addScaledVector(n, -len * 0.15 * o.droop); e.addScaledVector(n, -len * 0.45 * o.droop); }
    tube(g, { pts: [b, m], radii: [0.0006, 0.0005], sides: 3, rect: rc, tint: o.fil, wfn });
    tube(g, { pts: [m, e], radii: [0.0012, 0.0009], sides: 3, rect: rc, tint: o.anth, wfn });
  }
}

/** a lotus head of `stage` at `top` (axis n, size sz): petals; open / half heads also get stamens + receptacle */
function lotusHead(g, r, A, top, n, stage, sz, o) {
  const S = LOTUS_STAGE[stage], wfn = o.wfn;
  const s0 = perp(n); let a0 = o.az ?? 0;
  const pink = o.pink ?? 0.5;
  // petal tint: deeper pink flowers / paler ones; buds green-flushed at the base
  const tintFn = stage === 'bud'
    ? (t) => mix3([0.66, 0.86, 0.6], [1.0, 0.9 - 0.06 * pink, 0.95], smoothstep(0.12, 0.72, t))
    : (t) => mix3([1.02, 1.0, 0.95], [1.0, 0.94 - 0.08 * pink, 0.97], smoothstep(0.2, 0.9, t));
  S.wh.forEach(([cnt, el, bend, lk], wi) => {
    for (let k = 0; k < cnt; k++) {
      const az = a0 + (k / cnt) * 6.2832 + (r() - 0.5) * 0.22;
      const out = s0.clone(); rotAxis(out, n, az);
      const len = sz * lk * (0.9 + r() * 0.2);
      // petals attach in a ring round the receptacle foot (outer whorl lowest / widest), never inside the receptacle
      const ring = stage === 'open' ? 0.017 - wi * 0.002 : stage === 'half' ? 0.013 - wi * 0.0015 : 0.011 - wi * 0.002;
      const base = top.clone().addScaledVector(n, 0.002 + wi * 0.003).addScaledVector(out, ring);
      lotusPetal(g, r, base, out, n, el + (r() - 0.5) * (stage === 'open' ? 0.18 : 0.1), {
        len, wid: len * S.wid * (0.92 + r() * 0.16), rect: A.r.petal[(k + wi) % 2], fold: S.fold * (0.9 + r() * 0.2), curl: S.curl,
        bend: bend + (r() - 0.5) * 0.12, twist: (r() - 0.5) * 0.18, tint: tintFn, wfn,
      });
    }
    a0 += 6.2832 / cnt / 2 + 0.15;
  });
  if (stage === 'bud') {
    // two small green bracts clasping the bud foot
    for (let q = 0; q < 2; q++) {
      const out = s0.clone(); rotAxis(out, n, (o.az ?? 0) + q * 3.14 + 0.5);
      lotusPetal(g, r, top.clone().addScaledVector(n, -0.006), out, n, 1.05, { len: sz * 0.32, wid: sz * 0.26, rect: A.r.stalk, fold: 0.7, bend: -0.3, tint: [0.85, 0.9, 0.7], wfn });
    }
  }
  if (stage === 'open' || stage === 'half') {
    const Rr = stage === 'open' ? 0.019 + r() * 0.004 : 0.014;
    podHead(g, A, top.clone().addScaledVector(n, 0.004), n, Rr, Rr * 1.0, { rect: A.r.pod, side: [1.25, 1.22, 0.7], face: [1.55, 1.38, 0.72], dome: 0.12, wfn });
    // stamens stand INSIDE the petal cup around the receptacle (open: splayed to ~45 deg, half-open: upright, hidden)
    lotusStamens(g, A, r, top.clone().addScaledVector(n, 0.004), n, stage === 'open' ? 96 : 46, { r0: Rr * 0.6, len: stage === 'open' ? 0.026 : 0.02, elev: stage === 'open' ? [0.55, 1.12] : [1.0, 1.3], fil: [1.1, 1.08, 1.12], anth: [1.1, 0.93, 0.48], wfn });
  }
}

function lilyFlower(g, r, A, c, pink, wfn) {
  const n = V(0, 1, 0);
  const rects = pink ? [A.r.lilyPetal[2], A.r.lilyPetal[3]] : [A.r.lilyPetal[0], A.r.lilyPetal[1]];
  const sc = 0.85 + r() * 0.35, open = r();
  // r3: 4 olive sepals almost flat on the pad, then three petal rings, each steeper (a cup ~5 cm deep)
  for (let k = 0; k < 4; k++) {
    const out = V(1, 0, 0); rotAxis(out, n, (k / 4) * 6.28 + r() * 0.2);
    const d = out.clone().multiplyScalar(Math.cos(0.18)).addScaledVector(n, Math.sin(0.18)).normalize();
    leafStrip(g, { base: c.clone().add(V(0, 0.003, 0)), dir: d, up: n.clone().addScaledVector(out, -0.4).normalize(), len: 0.058 * sc, wid: 0.026 * sc, segs: 2, cols: 3, fold: 0.25, bend: -0.1, rect: A.r.stalk, tint: [0.75, 0.68, 0.55], wfn });
  }
  const layers = [[12, 0.068, 0.5 - 0.2 * open], [10, 0.06, 0.88 - 0.2 * open], [8, 0.046, 1.2 - 0.15 * open]];
  layers.forEach(([cnt, len, el], li) => {
    for (let k = 0; k < cnt; k++) {
      const out = V(1, 0, 0); rotAxis(out, n, (k / cnt) * 6.28 + li * 0.33 + r() * 0.12);
      const e = el + (r() - 0.5) * 0.12;
      const d = out.clone().multiplyScalar(Math.cos(e)).addScaledVector(n, Math.sin(e)).normalize();
      leafStrip(g, { base: c.clone().add(V(0, 0.005 + li * 0.006, 0)).addScaledVector(out, 0.006 * (2 - li)), dir: d, up: n.clone().addScaledVector(out, -0.6).normalize(), len: len * sc * (0.9 + r() * 0.2), wid: len * sc * 0.4, segs: 3, cols: 3, fold: 0.45, bend: 0.12 + 0.1 * li, bendPow: 1.6, rect: rects[Math.floor(r() * 2)], tint: [1, 1, 1], wfn });
    }
  });
  tube(g, { pts: [c.clone().add(V(0, 0.006, 0)), c.clone().add(V(0, 0.03, 0))], radii: [0.013, 0.01], sides: 8, rect: A.r.recept, wfn });
  for (let q = 0; q < 3; q++) {
    const out = V(1, 0, 0); rotAxis(out, n, q * 2.09 + r());
    leafStrip(g, { base: c.clone().add(V(0, 0.018, 0)), dir: n.clone().addScaledVector(out, 0.35).normalize(), up: out, len: 0.022, wid: 0.034, segs: 1, cols: 2, rect: A.r.stamens, tint: [1, 1, 1], wfn });
  }
}

function reedClump(r, A, o) {
  const g = new Geo(); const H = o.h;
  for (let i = 0; i < o.n; i++) {
    const a = r() * 6.28, d = Math.sqrt(r()) * o.r;
    const hh = H * (0.6 + r() * 0.5), lean = (r() - 0.3) * 0.12;
    const b = V(Math.cos(a) * d, -0.35, Math.sin(a) * d);
    const top = V(b.x + Math.cos(a) * hh * lean, hh, b.z + Math.sin(a) * hh * lean);
    const mid = b.clone().lerp(top, 0.5).add(V(Math.cos(a) * 0.03, 0, Math.sin(a) * 0.03));
    const rr = A.r.reed[0], culmRect = [rr[0] + (rr[2] - rr[0]) * 0.45, rr[1] + (rr[3] - rr[1]) * 0.1, rr[0] + (rr[2] - rr[0]) * 0.55, rr[1] + (rr[3] - rr[1]) * 0.7];
    tube(g, { pts: [b, mid, top], radii: [0.006, 0.005, 0.0025], sides: 3, rect: culmRect, tint: [0.9, 0.95, 0.75], wfn: (p) => Math.pow(clamp(p.y / H, 0, 1.2), 2) * 0.35 });
    const nl = 6 + Math.floor(r() * 4); let az = r() * 6.28;
    for (let k = 0; k < nl; k++) {
      const t = 0.15 + 0.85 * (k / nl), p = t < 0.5 ? b.clone().lerp(mid, t * 2) : mid.clone().lerp(top, (t - 0.5) * 2);
      if (p.y < 0.02) continue;
      az += Math.PI + (r() - 0.5) * 0.5;
      const len = 0.25 + r() * 0.18;
      leafStrip(g, { base: p, dir: dirYawElev(az, 0.5 + r() * 0.5), up: V(0, 1, 0), len, wid: len * 0.1, segs: 3, cols: 2, bend: 1.0 + r() * 0.8, bendPow: 1.4, twist: (r() - 0.5) * 0.8, rect: A.r.reed[Math.floor(r() * 4)], tint: [0.95, 0.95, 0.9], bentDir: V(0, 1, 0), bent: 0.4, wfn: (q) => Math.pow(clamp(q.y / H, 0, 1.3), 2) * 0.35 + 0.02 });
    }
  }
  return g;
}
function swordClump(r, A, o) {
  const g = new Geo(); const H = o.h;
  for (let f = 0; f < o.fans; f++) {
    const fa = r() * 6.28, fd = r() * o.r, fyaw = r() * 3.14;
    const n = 5 + Math.floor(r() * 4);
    for (let k = 0; k < n; k++) {
      const off = (k - (n - 1) / 2) / n;
      const el = 1.45 - Math.abs(off) * 0.9 + (r() - 0.5) * 0.1;
      const yaw = fyaw + (off < 0 ? Math.PI : 0);
      const len = H * (1 - Math.abs(off) * 0.6) * (0.85 + r() * 0.3);
      const base = V(Math.cos(fa) * fd + Math.cos(fyaw) * off * 0.03, -0.15, Math.sin(fa) * fd + Math.sin(fyaw) * off * 0.03);
      leafStrip(g, { base, dir: dirYawElev(yaw, el), up: V(-Math.sin(fyaw + 1.57), 0, Math.cos(fyaw + 1.57)), len, wid: 0.022, segs: 3, cols: 3, fold: 0.25, bend: 0.25 + r() * 0.5 * Math.abs(off) * 2, rect: A.r.sword[Math.floor(r() * 2)], tint: [0.95, 0.95, 0.9], wfn: (q) => Math.pow(clamp(q.y / H, 0, 1.3), 2) * 0.2 });
    }
  }
  return g;
}

// ============================================================================ build
export async function buildAquatic(ctx, root, S) {
  const { layout } = ctx;
  const r = S.rand('aquatic');
  const A = paintAquaticAtlas(ctx.renderer, S.rand('paintAquaticAtlas'));
  await (S.yield ? S.yield() : null);
  S.atlases = S.atlases || {}; S.atlases.aquatic = A;
  const WY = layout.WATER_Y;
  const mat = plantMaterial(ctx, {
    name: 'aquatic', map: A.map, normalMap: A.normalMap, normalScale: 0.4, roughness: 0.6, specular: 0.45, wet: 0.3,
    bent: 0, under: [1.08, 1.02, 0.92], transl: 0.5, translTint: [1.05, 1.1, 0.75], clearcoat: 0.14, ccRough: 0.3, alphaTest: 0.42,
    // r3: glaucous (waxy blue-grey bloom) lotus leaves: a cool sheen lobe at grazing angles
    sheen: 0.55, sheenColor: [0.5, 0.6, 0.68], sheenRoughness: 0.38,
    wind: { amp: 0.05, flutter: 0.006, freq: 0.7 },
  });
  // floating pads: wet waxy film, purple-red undersides where a rim curls up
  const floatMat = plantMaterial(ctx, {
    name: 'aquaticFloat', map: A.map, normalMap: A.normalMap, normalScale: 0.5, roughness: 0.42, specular: 0.55, wet: 0.5,
    bent: 0, under: [1, 1, 1], underCol: [0.2, 0.05, 0.1], underMix: 0.85, transl: 0.12, clearcoat: 0.42, ccRough: 0.2, ccNormalScale: 1.0, alphaTest: 0.42,
    roughMin: 0.38,
  });
  floatMat.polygonOffset = true; floatMat.polygonOffsetFactor = -2; floatMat.polygonOffsetUnits = -4;
  const reedMat = plantMaterial(ctx, {
    name: 'reeds', map: A.map, normalMap: A.normalMap, normalScale: 0.35, roughness: 0.55, specular: 0.45, wet: 0.5,
    bent: 1, under: [1.05, 1.08, 0.98], transl: 0.4, translTint: [1.0, 1.05, 0.7], clearcoat: 0.25, ccRough: 0.25, alphaTest: 0.42,
    wind: { amp: 0.35, flutter: 0.02, freq: 1.05 },
  });
  const beadOpts = {
    name: 'waterBead', map: A.map, roughMin: 0, specOcc: 0, roughness: 0.04, specular: 1.0, ior: 1.33, wet: 0, bent: 0, transl: 0.0, clearcoat: 1.0, ccRough: 0.02,
    envMapIntensity: 1.6, alphaTest: 0.42,
    cull: 16,   // fix2 (H1 perf): beads shrink away at 14.5-16 m (sub-pixel there; ~1.1 M triangles drawn everywhere before)
  };
  const beadMat = plantMaterial(ctx, { ...beadOpts, wind: { amp: 0.05, flutter: 0.006, freq: 0.7 } });
  // r6: lotus petals / stamens: no glaucous sheen, pink-white back-light. Same material NAME as the leaves ('aquatic':
  // photomode classifies it as a translucent leaf sheet), same wind as the stalks they ride on.
  const petalMat = plantMaterial(ctx, {
    name: 'aquatic', map: A.map, normalMap: A.normalMap, normalScale: 0.3, roughness: 0.55, specular: 0.4, wet: 0.35,
    bent: 0, under: [1.0, 0.98, 0.98], transl: 0.55, translTint: [1.1, 0.95, 1.0], clearcoat: 0.12, ccRough: 0.3, alphaTest: 0.42,
    sss: { color: 0xffe2ec }, wind: { amp: 0.05, flutter: 0.006, freq: 0.7, leaf: 0.05 },
  });
  const emerg = new Geo(), flo = new Geo(), reedG = new Geo(), beadG = new Geo();
  const bloomG = new Geo(), dayG = new Geo(), nightG = new Geo();
  S.bakes.push({ name: 'lotus', geo: emerg, mat, opts: {} });
  // r6 (a5-art#15): flower heads that close at night: day heads and night (closed) heads in two meshes, one visible
  const heads = { day: null, night: null };
  S.bakes.push({ name: 'lotusBloom', geo: bloomG, mat: petalMat, opts: {} });
  S.bakes.push({ name: 'lotusBloomDay', geo: dayG, mat: petalMat, opts: {}, onMesh: (m) => { heads.day = m; } });
  S.bakes.push({ name: 'lotusBloomNight', geo: nightG, mat: petalMat, opts: {}, onMesh: (m) => { heads.night = m; m.visible = false; } });
  {
    const force = ctx.params?.get?.('lotus');     // A/B: ?lotus=open | closed
    let open = true;
    ctx.onUpdate((dt, t, env) => {
      const d = env.day ?? 1;
      const want = force === 'open' ? true : force === 'closed' ? false : (open ? d > 0.7 : d > 0.8);
      if (want !== open || (heads.day && heads.day.visible !== open)) {
        open = want;
        if (heads.day) heads.day.visible = open;
        if (heads.night) heads.night.visible = !open;
      }
    });
  }
  S.bakes.push({ name: 'floatingPads', geo: flo, mat: floatMat, opts: { castShadow: false, pointShadow: false } });
  S.bakes.push({ name: 'reeds', geo: reedG, mat: reedMat, opts: {} });
  S.bakes.push({ name: 'beads', geo: beadG, mat: beadMat, opts: { castShadow: false, prepass: false, reflect: false } });

  // ---------------------------------------------------------------- lotus bed
  // r6: the bed draws from its own random stream (edits here no longer reshuffle the lilies, duckweed and reeds)
  const rL = S.rand('aquatic:lotus');
  const beads = [];
  const poly = layout.AQUATIC.lotus, b = polyBounds(poly);
  const wE = (p) => Math.pow(clamp((p.y - WY) / 1.2, 0, 1.2), 2) * 0.8;
  const sdLotus = (x, z) => (pointInPolygon(x, z, poly) ? -1 : 1) * distToPolygonEdge(x, z, poly);
  const inWater = (x, z, m) => layout.shoreDistance(x, z) < -m && S.clear(x, z, 0, { water: true });
  const placed = [];
  const free = (x, z, rr) => placed.every((q) => Math.hypot(q[0] - x, q[1] - z) > (q[2] + rr) * 0.72);
  // r6 (a5-detail#13 "no focal point"): a hero group at the south edge of the bed, in front of the shore path and the
  // d10 / n10 views - an open flower, a half-open one, buds, a green pod and a nodding old pod, 0.4-0.85 m above the
  // water. Their spots are reserved before the blades are scattered. [kind, x, z, height above the water]
  const HERO = [
    ['open', 7.85, 7.35, 0.62], ['half', 7.15, 6.95, 0.78], ['bud', 8.45, 7.05, 0.66], ['bud', 6.75, 7.6, 0.5],
    ['pod', 7.45, 6.35, 0.86], ['oldPod', 8.75, 7.85, 0.5], ['bud', 7.6, 7.9, 0.42],
  ];
  for (const [, x, z] of HERO) placed.push([x, z, 0.13]);
  const leafTops = [];   // [x, z, R, y] of the emergent blades (flowers are lifted clear of them)
  let nLeaf = 0, collapsedN = 0, torn = 0, pooled = 0, yellowed = 0;
  for (let t = 0; t < 2400 && nLeaf < 175; t++) {
    const x = lerp(b[0] - 0.8, b[1] + 0.8, rL()), z = lerp(b[2] - 0.8, b[3] + 0.8, rL());
    const sd = sdLotus(x, z);
    if (sd > 0.7 || (sd > 0 && rL() > 0.35)) continue;
    if (!inWater(x, z, 0.3)) continue;
    const core = smoothstep(0, 1.5, -sd);
    const emergent = rL() < 0.62 + 0.3 * core;
    const R = emergent ? 0.15 + rL() * 0.2 : 0.1 + rL() * 0.12;
    if (!free(x, z, R)) continue;
    placed.push([x, z, R]); nLeaf++;
    if (emergent) {
      emerg.setPhase(x, z);
      const hgt = WY + 0.28 + rL() * (0.5 + 0.55 * core);
      const c = V(x, hgt, z);
      const n = V((rL() - 0.5) * 0.7, 1, (rL() - 0.5) * 0.7).normalize();
      const old = rL() < 0.15;
      const collapsed = !old && rL() < 0.07;      // r3 (canhe): snapped stalk, the browned blade hangs folded toward the water
      const sb = V(x + (rL() - 0.5) * 0.3, WY - 0.4, z + (rL() - 0.5) * 0.3);
      const sm = sb.clone().lerp(c, 0.55).add(V((rL() - 0.5) * 0.22, 0, (rL() - 0.5) * 0.22));
      if (!collapsed) tube(emerg, { pts: spline3([sb, sm, c.clone().addScaledVector(n, -0.01)], 3), radii: [0.009, 0.008, 0.008, 0.008, 0.007, 0.007, 0.007], sides: 5, rect: A.r.stalk, wfn: wE });
      else tube(emerg, { pts: [sb, sm, sm.clone().lerp(c, 0.6)], radii: [0.009, 0.008, 0.007], sides: 5, rect: A.r.stalk, tint: [0.75, 0.66, 0.5], wfn: wE });
      const droop = old ? -0.18 : 0;
      if (collapsed) {
        const kink = sm.clone().lerp(c, 0.6), dn = V((rL() - 0.5) * 1.6, -1, (rL() - 0.5) * 1.6).normalize();
        const cc = kink.clone().addScaledVector(dn, R * 0.8); cc.y = Math.max(cc.y, WY + R * 0.5);
        tube(emerg, { pts: [kink, kink.clone().lerp(cc, 0.5).add(V(0, 0.03, 0)), cc], radii: [0.007, 0.006, 0.005], sides: 5, rect: A.r.stalk, tint: [0.7, 0.6, 0.42], wfn: wE });
        disc(emerg, rL, cc, dn.clone().negate().add(V(0, 0.3, 0)).normalize(), R * 0.85, A.r.lotusOld, {
          rings: 6, segs: 24, cup: -0.5 - rL() * 0.3, wave: 0.14, edge: -0.2, tilt: 0.3, tint: [0.62, 0.5, 0.36], shade: (rho) => 0.8 + 0.2 * rho,
          tear: { rho0: 0.25, gap: 0.2, drop: 0.12 },
        }, wE);
        collapsedN++;
        continue;
      }
      // r6 (a5-detail#13 "clean uniform plastic-green discs"): every blade its own colour - glaucous blue-green to
      // warmer yellow-green - plus a per-pad yellowing / scorch band along parts of the margin (none on ~50 %),
      // wind tears on ~1 in 5 (radial splits, the flaps parted and sagging), a second irregular margin wave.
      // r6b: rarer and softer (early 梅雨 season); the rL() draw count per pad is unchanged (1 or 3) -> same composition
      const yel = old ? 0.35 + 0.4 * rL() : (() => { const r1 = rL(); if (r1 < 0.4) return 0; const r2 = rL(), r3 = rL();
        return r1 < 0.5 ? 0 : r2 < 0.85 ? 0.15 + 0.3 * r3 : 0.45 + 0.35 * r3; })();
      if (yel > 0.15) yellowed++;
      const yk = 2 + Math.floor(rL() * 3), yp = rL() * 6.28, yp2 = rL() * 6.28;
      const col = (rho, a) => {
        if (yel <= 0) return null;
        const patch = 0.5 + 0.5 * Math.sin(a * yk + yp) * Math.cos(a * (yk + 1) + yp2);
        const band = yel * smoothstep(0.8 - 0.35 * yel * patch, 1.0, rho) * (0.3 + 0.7 * patch);
        const yc = mix3([1, 1, 1], [2.0, 1.45, 0.7], Math.min(1, band * 1.2));   // r6b: softer than the r6 saffron band
        return mix3(yc, [1.45, 1.15, 0.8], smoothstep(0.5, 0.9, band) * 0.75);       // dry grey-brown at the very edge
      };
      const glauc = rL() < 0.55;
      const tintL = glauc ? [0.86 + rL() * 0.08, 0.95 + rL() * 0.06, 1.0 + rL() * 0.1] : [0.98 + rL() * 0.1, 0.97 + rL() * 0.06, 0.8 + rL() * 0.1];
      const tear = rL() < (old ? 0.5 : 0.2) ? { rho0: 0.25 + rL() * 0.4, gap: 0.06 + rL() * 0.14, drop: 0.04 + rL() * 0.12 } : null;
      if (tear) torn++;
      const surfAt = disc(emerg, rL, c, n, R, old ? A.r.lotusOld : A.r.lotus, {
        rings: 7, segs: 28, cup: (old ? 0.08 : 0.36) + rL() * 0.16, wave: 0.07 + rL() * 0.09, wave2: 0.02 + rL() * 0.04,
        edge: droop + (rL() < 0.3 ? 0.08 : -0.04 * rL()), navel: true, tilt: (rL() - 0.5) * 0.28,
        tint: tintL, shade: (rho) => 0.85 + 0.15 * rho, col, tear,
      }, wE);
      leafTops.push([x, z, R, hgt]);
      // drip from the lowest point of the rim (water rolls off a tilted cup)
      let low = null; for (let k = 0; k < 16; k++) { const p = surfAt(1, (k / 16) * 6.283); if (!low || p.y < low.y) low = p; }
      if (low && (old || n.y < 0.97) && rL() < 0.7) S.drips.lotus.push([low.x, low.y - 0.005, low.z]);
      // r6: rain pooled in the cup - one big mercury-like lens at the lowest point of the bowl (lotus is superhydrophobic)
      const pool = !old && rL() < 0.4;
      if (pool) {
        let lo = null;
        for (let i = 0; i <= 4; i++) for (let k = 0; k < 10; k++) { const p = surfAt(i * 0.08, (k / 10) * 6.283); if (!lo || p.y < lo.y) lo = p; }
        const pr = R * (0.09 + rL() * 0.08);
        beads.push({ pos: [lo.x, lo.y + pr * 0.1, lo.z], scale: [pr, pr * 0.34, pr * (0.85 + rL() * 0.3)], w: wE(lo), ph: x * 0.13 + z * 0.17, silver: true });
        pooled++;
      }
      if (!old && rL() < 0.85) {
        const nb = 2 + Math.floor(rL() * 4);
        for (let k = pool ? 1 : 0; k < nb; k++) {
          const br = k === 0 ? 0.012 + rL() * 0.01 : 0.004 + rL() * 0.005;
          const rho = k === 0 ? 0.06 + rL() * 0.08 : 0.15 + rL() * 0.4, a = rL() * 6.28;
          const p = surfAt(rho, a).addScaledVector(n, br * 0.72);
          beads.push({ pos: [p.x, p.y, p.z], scale: [br, br * 0.82, br], w: wE(p), ph: x * 0.13 + z * 0.17, silver: true });
        }
      }
    } else {
      const c = V(x, WY + 0.012 + rL() * 0.004, z);
      flo.setPhase(x, z);
      const g0 = rL();
      disc(flo, rL, c, V(0, 1, 0), R, A.r.lotus, { rings: 3, segs: 18, cup: 0.0, wave: 0.03, edge: 0.06 + rL() * 0.08, tint: [0.6 + g0 * 0.14, 0.7 + rL() * 0.08, 0.62 + (1 - g0) * 0.1], lobes: 6 }, () => 0);
    }
  }
  // ---------------------------------------------------------------- flowers, buds, pods (r6 composition)
  // a5-art#15: early lotus season (plum rains) = mostly buds, a few half-open and open flowers, two green pods and the
  // nodding dry heads of last year's canhe; the open / half-open heads close at dusk and night (lotusBloomNight).
  const leafTopAt = (x, z, rr) => { let hi = -1; for (const q of leafTops) if (Math.hypot(q[0] - x, q[1] - z) < q[2] + rr) hi = Math.max(hi, q[3]); return hi; };
  const jobs = HERO.map(([kind, x, z, h]) => ({ kind, x, z, h, hero: true }));
  for (const kind of ['bud', 'bud', 'bud', 'bud', 'bud', 'bud', 'bud', 'bud', 'bud', 'half', 'bud', 'half', 'open', 'pod', 'oldPod', 'oldPod']) {
    let x, z, tries = 0;
    do { x = lerp(b[0], b[1], rL()); z = lerp(b[2], b[3], rL()); } while ((sdLotus(x, z) > -0.25 || !inWater(x, z, 0.4) || jobs.some((j) => Math.hypot(j.x - x, j.z - z) < 0.5)) && tries++ < 60);
    if (tries >= 60) continue;
    const h = kind === 'oldPod' ? 0.45 + rL() * 0.35 : kind === 'bud' ? 0.5 + rL() * 0.6 : 0.6 + rL() * 0.5;
    jobs.push({ kind, x, z, h });
  }
  const tops = {};
  let fallen = 0;
  for (const j of jobs) {
    const { kind, x, z } = j;
    if (!inWater(x, z, 0.2)) continue;
    let h = WY + j.h;
    if (!j.hero) { const lt = leafTopAt(x, z, 0.12); if (lt > h - 0.22 && lt < h + 0.3) h = lt + 0.22; }   // held just above the blades
    for (const g of [emerg, bloomG, dayG, nightG]) g.setPhase(x, z);
    const top = V(x, h, z);
    const sb = V(x + (rL() - 0.5) * 0.3, WY - 0.4, z + (rL() - 0.5) * 0.3);
    let n = V((rL() - 0.5) * 0.22, 1, (rL() - 0.5) * 0.22).normalize();
    if (kind === 'oldPod') {
      // canhe head: the dry stalk arches over at the top, the brown pod nods sideways / down
      const hd = V(rL() - 0.5, 0, rL() - 0.5).normalize();
      const tip = top.clone().addScaledVector(hd, 0.06).add(V(0, -0.045, 0));
      n = hd.clone().multiplyScalar(0.8).add(V(0, -0.5 - rL() * 0.5, 0)).normalize();
      const pts = spline3([sb, sb.clone().lerp(top, 0.55), top, tip], 3);
      tube(emerg, { pts, radii: pts.map((_, i) => Math.max(0.0045, 0.0068 - i * 0.00025)), sides: 5, rect: A.r.stalk, tint: [0.55, 0.44, 0.3], wfn: wE });
      const R = 0.034 + rL() * 0.012;
      podHead(emerg, A, tip, n, R, R * 1.05, { rect: A.r.podDry, side: [0.5, 0.4, 0.28], face: [0.72, 0.62, 0.5], dome: 0.04, wfn: wE });
    } else {
      const pts = spline3([sb, sb.clone().lerp(top, 0.6).add(V((rL() - 0.5) * 0.06, 0, (rL() - 0.5) * 0.06)), top], 3);
      tube(emerg, { pts, radii: pts.map((_, i) => Math.max(0.0055, 0.0075 - i * 0.0002)), sides: 6, rect: A.r.stalk, wfn: wE });
      const az = rL() * 6.28, pink = rL();
      if (kind === 'bud') lotusHead(bloomG, rL, A, top, n, 'bud', 0.075 + rL() * 0.04, { wfn: wE, az, pink });
      else if (kind === 'pod') {
        const R = 0.03 + rL() * 0.01;
        podHead(emerg, A, top, n, R, R * 0.95, { rect: A.r.pod, side: [1, 1, 1], face: [1.05, 1.05, 1.0], dome: 0.1, wfn: wE });
        // the withered stamens still hang under the young pod
        lotusStamens(emerg, A, rL, top, n, 26, { r0: R * 0.35, len: 0.02, elev: [-0.5, 0.15], droop: 1, fil: [0.62, 0.5, 0.36], anth: [0.5, 0.38, 0.24], wfn: wE });
      } else {
        const sz = 0.095 + rL() * 0.025;
        lotusHead(dayG, rL, A, top, n, kind, sz, { wfn: wE, az, pink });
        lotusHead(nightG, rL, A, top, n, 'closed', sz, { wfn: wE, az, pink });
        // fallen petals float on the water below the older flowers
        const nf = kind === 'open' ? 2 + Math.floor(rL() * 2) : (rL() < 0.5 ? 1 : 0);
        for (let q = 0; q < nf; q++) {
          const a = rL() * 6.28, d = 0.12 + rL() * 0.4, px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d;
          if (!inWater(px, pz, 0.1)) continue;
          const b0 = bloomG.count, ya = rL() * 6.28, len = sz * (0.85 + rL() * 0.2);
          trueLeaf(bloomG, { base: V(px, WY + 0.012, pz), dir: V(Math.cos(ya), 0, Math.sin(ya)), up: V(0, 1, 0), len, wid: len * 0.6, rect: A.r.petal[q % 2], shape: PETAL_SHAPE, segs: 4, cols: 5, fold: 0.5, curl: 0.4, bend: -0.15, tint: [1, 0.96, 0.98], wfn: () => 0, phase: 0 });
          for (let v = b0; v < bloomG.count; v++) { bloomG.lf[v * 2] = 0; bloomG.lf[v * 2 + 1] = 0; }
          fallen++;
        }
      }
    }
    tops[kind] = (tops[kind] || 0) + 1;
  }
  // ---------------------------------------------------------------- water lilies: a few clustered drifts, open water between
  const lpoly = layout.AQUATIC.waterLily, lb = polyBounds(lpoly);
  const drifts = [];
  for (let t = 0; t < 400 && drifts.length < 4; t++) {
    const x = lerp(lb[0], lb[1], r()), z = lerp(lb[2], lb[3], r());
    if (!pointInPolygon(x, z, lpoly) || !inWater(x, z, 0.5)) continue;
    if (drifts.some((d) => Math.hypot(d[0] - x, d[1] - z) < 1.5)) continue;
    drifts.push([x, z, 0.5 + r() * 0.45, 5 + Math.floor(r() * 4)]);
  }
  const pads = [];       // [x, z, R]
  let lily = 0, upturned = 0;
  const lognD = () => clamp(Math.exp(Math.log(0.2) + 0.32 * r.gauss()), 0.12, 0.35);
  for (const [dx, dz, dr, nPl] of drifts) {
    for (let p = 0; p < nPl; p++) {
      const px = dx + r.gauss() * dr * 0.6, pz = dz + r.gauss() * dr * 0.6;
      if (!inWater(px, pz, 0.3)) continue;
      const np = 6 + Math.floor(r() * 6);
      for (let k = 0; k < np; k++) {
        const D = lognD(), R = D / 2;
        const a = r() * 6.28, d = 0.06 + Math.sqrt(r()) * (0.18 + D * 0.9);
        const x = px + Math.cos(a) * d, z = pz + Math.sin(a) * d;
        if (!inWater(x, z, 0.12)) continue;
        if (pads.some((q) => Math.hypot(q[0] - x, q[1] - z) < (q[2] + R) * 0.8)) continue;     // slight overlap allowed
        pads.push([x, z, R]);
        const q = r();
        const rect = q < 0.52 ? A.r.lily[0] : q < 0.6 ? A.r.lily[1] : q < 0.7 ? A.r.lily[2] : q < 0.88 ? A.r.lily[3] : A.r.lily[4];
        const up = r() < 0.12;
        if (up) upturned++;
        flo.setPhase(x, z);
        disc(flo, r, V(x, WY + 0.008 + (lily % 5) * 0.0016, z), V(0, 1, 0), R, rect, {
          rings: up ? 4 : 3, segs: 18, cup: 0, wave: up ? 0.03 : 0.012, edge: up ? (0.012 + r() * 0.012) / R : r() * 0.006 / R, lobes: 4 + Math.floor(r() * 3),
          tint: [0.9 + r() * 0.12, 0.92 + r() * 0.1, 0.92], tilt: up ? 0.04 : 0,
        }, () => 0);
        lily++;
        // a few beads of rain on the pads
        if (r() < 0.45) for (let j = 0; j < 1 + Math.floor(r() * 3); j++) {
          const br = 0.003 + r() * 0.005, aa = r() * 6.28, dd = Math.sqrt(r()) * R * 0.7;
          beads.push({ pos: [x + Math.cos(aa) * dd, WY + 0.012 + br * 0.6, z + Math.sin(aa) * dd], scale: [br, br * 0.7, br], w: 0, ph: 0 });
        }
      }
      if (r() < 0.5) lilyFlower(flo, r, A, V(px + (r() - 0.5) * 0.1, WY + 0.014, pz + (r() - 0.5) * 0.1), r() < 0.3, () => 0);
    }
  }
  // ---------------------------------------------------------------- duckweed mats (r3)
  // drifted by the wind into the lee shore and the quiet bays: cards hug the shoreline (0.1-0.9 m out), patchy along it
  let duckCards = 0;
  const duckCard = (x, z, R) => {
    leafStrip(flo, { base: V(x - R, WY + 0.006, z), dir: V(1, 0, 0), up: V(0, 1, 0), len: R * 2, wid: R * 2, segs: 1, cols: 2, rect: A.r.duck[Math.floor(r() * 2)], tint: [0.9, 0.9, 0.9], wfn: () => 0, twist: 0 });
    const ang = r() * 6.28, cs = Math.cos(ang), sn = Math.sin(ang);
    for (let v = flo.count - 4; v < flo.count; v++) { const ox = flo.p[v * 3] - x, oz = flo.p[v * 3 + 2] - z; flo.p[v * 3] = x + ox * cs - oz * sn; flo.p[v * 3 + 2] = z + ox * sn + oz * cs; }
    duckCards++;
  };
  {
    const wd = ctx.env.uniforms.uWind?.value; const wx = wd ? wd.x : 1, wz = wd ? wd.y : 0.3;   // lee = shore the wind blows toward
    const P = layout.POND;
    for (let i = 0; i < P.length; i++) {
      const [ax, az] = P[i], [bx, bz] = P[(i + 1) % P.length], L = Math.hypot(bx - ax, bz - az);
      const nx = (bz - az) / L, nz = -(bx - ax) / L;       // segment normal (sign unknown: test which side is water)
      for (let t = 0; t < L; t += 0.45) {
        const px = lerp(ax, bx, t / L), pz = lerp(az, bz, t / L);
        const side = layout.shoreDistance(px + nx * 0.5, pz + nz * 0.5) < 0 ? 1 : -1;     // +1: normal points into the water
        const lee = clamp(0.5 + 0.5 * (-(nx * side) * wx - (nz * side) * wz), 0, 1);
        const patch = noise.noise2(px * 0.35 + 7.7, pz * 0.35 - 2.2) + 0.5 * lee - 0.35;
        if (patch < 0.12 || r() < 0.35) continue;
        const off = 0.12 + r() * 0.5 * (0.6 + patch);
        const x = px + nx * side * off, z = pz + nz * side * off;
        if (!inWater(x, z, 0.05)) continue;
        duckCard(x, z, 0.28 + r() * 0.32);
      }
    }
    // the layout's duckweed spots: a cluster of overlapping mat cards
    for (const [[cx, cz], rad] of layout.AQUATIC.duckweed) {
      const n = Math.round(rad * rad * 7) + 2;
      for (let k = 0; k < n; k++) {
        const a = r() * 6.28, d = Math.sqrt(r()) * rad * 0.75, x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
        if (!inWater(x, z, 0.02)) continue;
        duckCard(x, z, 0.3 + r() * 0.35);
      }
    }
  }
  // ---------------------------------------------------------------- reeds & sweet flag (merged, per-clump wind phase)
  const reedT = [reedClump(r, A, { n: 12, r: 0.3, h: 1.9 }), reedClump(r, A, { n: 8, r: 0.22, h: 1.5 })];
  const swordT = [swordClump(r, A, { fans: 3, r: 0.15, h: 0.8 }), swordClump(r, A, { fans: 2, r: 0.1, h: 0.65 })];
  let nReed = 0, nFlag = 0;
  const putClump = (T, x, y, z, s) => {
    reedG.setPhase(x, z);
    reedG.append(T, placeMatrix(x, y, z, r() * 6.28, [s, s * (0.85 + r() * 0.3), s], [(r() - 0.5) * 0.1, (r() - 0.5) * 0.1]), [0.88 + r() * 0.12, 0.9 + r() * 0.1, 0.86]);
  };
  for (const line of layout.AQUATIC.reeds) {
    for (const [x0, z0] of alongPolyline(line, 0.24, r, 0.4)) {
      const x = x0 + (r() - 0.5) * 0.7, z = z0 + (r() - 0.5) * 0.7;
      const sd = layout.shoreDistance(x, z);
      if (sd > 0.35 || sd < -1.3) continue;
      if (!S.clear(x, z, 0.15, { water: true })) continue;
      const y = Math.max(WY - 0.02, S.ground(x, z));
      if (r() < 0.55) { putClump(reedT[Math.floor(r() * 2)], x, y, z, 0.8 + r() * 0.45); nReed++; }
      else { putClump(swordT[Math.floor(r() * 2)], x, y, z, 0.8 + r() * 0.45); nFlag++; }
    }
  }
  for (let t = 0; t < 420; t++) {
    const i = Math.floor(r() * layout.POND.length), [px, pz] = layout.POND[i];
    const x = px + (r() - 0.5) * 0.8, z = pz + (r() - 0.5) * 0.8;
    const sd = layout.shoreDistance(x, z);
    if (sd > 0.1 || sd < -0.6 || r() > 0.12) continue;
    if (!S.clear(x, z, 0.2, { water: true })) continue;
    if (S.rockTop(x, z) > 0.15) continue;
    putClump(swordT[Math.floor(r() * 2)], x, Math.max(WY - 0.02, S.ground(x, z)), z, 0.75 + r() * 0.4); nFlag++;
  }
  // ---------------------------------------------------------------- water beads (ride their leaves: same wind weight & phase)
  if (S.extraBeads && S.extraBeads.length) for (const q of S.extraBeads) beads.push(q);   // r3: banana leaf beads
  if (beads.length && (ctx.quality?.trueLeaves ?? true)) {
    const sph = new THREE.SphereGeometry(1, 12, 8);
    const Pp = sph.attributes.position, Nn = sph.attributes.normal, I = sph.index.array;
    const uv = A.r.bead, u = (uv[0] + uv[2]) / 2, v = (uv[1] + uv[3]) / 2;
    // r6: lotus beads sample the white petal base (silvery mercury drops on the air cushion of the leaf wax)
    const pw = A.r.petal[0], uS = (pw[0] + pw[2]) / 2, vS = pw[1] + (pw[3] - pw[1]) * 0.2;
    // r3b: pendant drops on shrub / bamboo leaf tips (q.low: small, 8x6 sphere) ride their leaf's flutter (q.lf)
    const sphL = new THREE.SphereGeometry(1, 6, 4);   // r6: 2-4 mm drops (x2.3 more of them): 35 v (was 48)
    const PL = sphL.attributes.position, NL = sphL.attributes.normal, IL = sphL.index.array;
    // r6 (a5-detail#22): pendant drops are clear LENSES: dark body (the refracted dark foliage behind), the read comes from
    // the clearcoat sky highlight; the grey 0.55-0.6 body read as plastic beads. Surface beads keep their silvery body.
    const LENS = [0.11, 0.135, 0.12], GREY = [0.55, 0.6, 0.58], LEAFLENS = [0.16, 0.22, 0.14];
    // fix1 resume (verifier I10: banana drops seen as dark discs from BELOW): every bead was built with the bead material's
    // own wind (amp 0.05, freq 0.7) while the leaf it sits on sways with ITS wind (banana amp 0.16 / freq 0.85, bamboo
    // 0.5 / 0.72, shrubs 0.12 / 0.9), so in any breeze the beads drifted off their leaves: through the blade (discs on the
    // underside), into the air (pendant tip drops). Beads riding another plant's leaf (q.src = that leaf's material) now
    // go to one bead mesh per source with an exact copy of the source's wind uniforms (same program, +1 draw per source).
    const riders = new Map();
    const geoOf = (q) => { if (!q.src) return beadG; let gg = riders.get(q.src); if (!gg) { gg = new Geo(); riders.set(q.src, gg); } return gg; };
    for (const q of beads) {
      const beadG = geoOf(q);
      const base = beadG.count; beadG.phase = q.ph;
      beadG.piv = [0, 0, { x: q.pos[0], y: q.pos[1], z: q.pos[2] }, 0.01, 0];   // fix2: LOD pivot = bead centre (mat.js plCull)
      const [P_, N_, I_] = q.low ? [PL, NL, IL] : [Pp, Nn, I];
      const l0 = q.lf ? q.lf[0] : 0, l1 = q.lf ? q.lf[1] : 0;
      for (let i = 0; i < P_.count; i++) {
        // pendant drops are pear-shaped: narrower top (where the film joins the leaf tip), round bottom
        const py = P_.getY(i), pinch = q.low && py > 0 ? 1 - 0.35 * py : 1;
        if (q.lens) {           // fix1: banana leaf beads = clear lenses over the green leaf (were dark-green 'black holes')
          // fix1 resume: a real dome (normals only slightly bent to the leaf: the clearcoat puts one sky highlight on it)
          // with the leaf seen THROUGH it: a brighter, saturated green core (the lens focuses the lit leaf) that darkens
          // to a thin rim (total internal reflection), instead of a flat pale disc
          const L = q.lens, nx0 = N_.getX(i), ny0 = N_.getY(i), nz0 = N_.getZ(i);
          let bx = nx0 + 0.35 * L[0], by = ny0 + 0.35 * L[1], bz = nz0 + 0.35 * L[2];
          const ck = nx0 * L[0] + ny0 * L[1] + nz0 * L[2], kk = 0.5 + 0.5 * smoothstep(-0.35, 0.45, ck);   // dim only at the contact
          let px = q.pos[0] + P_.getX(i) * q.scale[0], pyy = q.pos[1] + py * q.scale[1], pz = q.pos[2] + P_.getZ(i) * q.scale[2];
          if (q.at) {           // sessile drop: the part below the contact plane is flattened onto it (flat base on the leaf)
            const d = (px - q.at[0]) * L[0] + (pyy - q.at[1]) * L[1] + (pz - q.at[2]) * L[2];
            if (d < 0) { px -= L[0] * d; pyy -= L[1] * d; pz -= L[2] * d; bx = bx * 0.3 - L[0]; by = by * 0.3 - L[1]; bz = bz * 0.3 - L[2]; }
          }
          const bl = Math.hypot(bx, by, bz) || 1;
          beadG.vert(px, pyy, pz, bx / bl, by / bl, bz / bl, uS, vS, LEAFLENS[0] * kk, LEAFLENS[1] * kk, LEAFLENS[2] * kk, q.w, l0, l1);
        } else if (q.silver) beadG.vert(q.pos[0] + P_.getX(i) * q.scale[0], q.pos[1] + py * q.scale[1], q.pos[2] + P_.getZ(i) * q.scale[2], N_.getX(i), N_.getY(i), N_.getZ(i), uS, vS, 0.26, 0.28, 0.29, q.w, l0, l1);
        else beadG.vert(q.pos[0] + P_.getX(i) * q.scale[0] * pinch, q.pos[1] + py * q.scale[1], q.pos[2] + P_.getZ(i) * q.scale[2] * pinch, N_.getX(i), N_.getY(i), N_.getZ(i), u, v, ...(q.low ? LENS : GREY), q.w, l0, l1);
      }
      for (let i = 0; i < I_.length; i++) beadG.idx.push(I_[i] + base);
      beadG.piv = null;
    }
    for (const [src, gg] of riders) {
      const P = src.userData.plUniforms.plWindP.value, Lp = src.userData.plUniforms.plLeafP.value;
      // fix2 (client 10-28: no odd white glints): the banana's sessile beads mirror the sky less (they read as a sprinkle of
      // white dots at 1.5-3 m); same program (uniform / property values only)
      const tame = src.name === 'banana' ? { envMapIntensity: 0.95, specular: 0.7 } : { cull: 12 };   // 2-4 mm leaf drops: gone by 12 m
      const m = plantMaterial(ctx, { ...beadOpts, ...tame, wind: { branch: P.x, amp: P.y, flutter: P.z, freq: P.w, leaf: Lp.x, leafFreq: Lp.y, gust: Lp.z } });
      S.bakes.push({ name: 'beads_' + (src.name || 'leaf'), geo: gg, mat: m, opts: { castShadow: false, prepass: false, reflect: false } });
    }
    S.stats.pendantDrops = beads.filter((q) => q.low).length;
  }
  S.stats.aquatic = { leaves: nLeaf, collapsed: collapsedN, torn, pooled, yellowed, tops, fallen, lily, upturned, drifts: drifts.length, duckCards, reeds: nReed, flags: nFlag, beads: beads.length };
}
