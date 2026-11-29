// plants/shrubs.js — 南天竹 nandina, 杜鹃 azalea, 十大功劳 mahonia, 八角金盘 fatsia, 绣球 hydrangea (blue mopheads,
// June 梅雨), 栀子 gardenia (white flowers), 桃叶珊瑚 aucuba, 玉簪 hosta, 箬竹 dwarf bamboo thickets.
// One shared atlas/material; every species is a few instanced templates; placement is composed as
// natural drifts (beds, foundation planting, planters, hill) using the shared occupancy map.
import * as THREE from 'three';
import {
  Geo, GeoBig, V, leafStrip, trueLeaf, leafLow, tube, placeMatrix, spline3, scatter, polyBounds, polyArea, pointInPolygon, distToPolygonEdge,
  clamp, lerp, smoothstep, rotAxis, dirYawElev, perp, noise, distToPolyline,
} from './lib.js';
import { makeAtlas, paintLeaf, SHAPES, twig, rgb, jit, mixc, leafPath } from './tex.js';
import { plantMaterial } from './mat.js';

const T = 512;
const tile = (i) => [(i % 4) * T, Math.floor(i / 4) * T];
function inRect(c, h, x, y, w, hh, fn) {
  for (const g of [c, h]) { g.save(); g.beginPath(); g.rect(x, y, w, hh); g.clip(); }
  fn(); c.restore(); h.restore();
}
const dirAng = (dx, dy) => Math.atan2(-dx, dy);

// ============================================================================ painters
function leaflet(c, h, x, y, ang, L, W, col, r, o = {}) {
  paintLeaf(c, h, x, y, ang, 1, {
    L, hw: o.hw ? o.hw(W) : SHAPES.lanceolate(W), c0: col, c1: mixc(col, o.tipCol || col, 0.8), serr: o.serr,
    mid: { w: Math.max(1, W * 0.14), col: mixc(col, [200, 210, 140], 0.45), a: 0.6, h: 165 },
    veins: o.veins ?? (L > 60 ? { n: Math.round(L / 14), ang: 52, curve: 0.45, col: mixc(col, [200, 210, 140], 0.35), w: 0.8, a: 0.28, h: 124 } : null),
    mottle: { n: 3, a: 0.1 }, edgeCol: o.edgeCol, edgeW: 0.1,
    spots: o.spots, brown: o.brown, tipBrown: o.tipBrown,
    drops: { n: o.drops ?? (L > 50 ? 2 : 0), r: Math.max(2, W * 0.22) }, petiole: o.petiole, hgt: 150, sheen: o.sheen,
  }, r);
}

function paintNandina(c, h, x0, y0, r, red) {
  const cx = x0 + T / 2, L = T * 0.9;
  const pts = []; const drift = (r() - 0.5) * 50;
  for (let i = 0; i <= 10; i++) { const t = i / 10; pts.push([cx + drift * t * t, y0 + 4 + L * t]); }
  twig(c, h, pts, 4, 1.5, red ? [120, 70, 40] : [100, 105, 50]);
  const at = (t) => [cx + drift * t * t, y0 + 4 + L * t];
  const greens = [[58, 92, 38], [50, 84, 34], [66, 98, 40]];
  const leafCol = () => red ? mixc([128, 52, 34], [92, 88, 40], r() * 0.5) : (r() < 0.12 ? [118, 70, 40] : jit(greens[Math.floor(r() * 3)], r, 6));
  const pinna = (sx, sy, ang, len, nl) => {
    const ex = sx + Math.cos(ang) * len, ey = sy + Math.sin(ang) * len;
    twig(c, h, [[sx, sy], [(sx + ex) / 2, (sy + ey) / 2 + 4], [ex, ey]], 2.2, 1, red ? [120, 70, 40] : [100, 105, 50]);
    for (let k = 0; k < nl; k++) {
      const t = (k + 1) / (nl + 0.5), px = sx + (ex - sx) * t, py = sy + (ey - sy) * t;
      for (const s of [-1, 1]) {
        const a = ang + s * (0.75 + r() * 0.3);
        leaflet(c, h, px, py, dirAng(Math.cos(a), Math.sin(a)), 70 + r() * 30, 11 + r() * 4, leafCol(), r, { tipCol: red ? [150, 50, 30] : [80, 90, 40] });
      }
    }
    leaflet(c, h, ex, ey, dirAng(Math.cos(ang), Math.sin(ang)), 78 + r() * 26, 12 + r() * 4, leafCol(), r);
  };
  for (let k = 0; k < 3; k++) {
    const t = 0.16 + k * 0.25 + r() * 0.04; const [px, py] = at(t);
    const len = T * (0.3 - k * 0.06);
    for (const s of [-1, 1]) pinna(px, py, Math.PI / 2 - s * (1.05 + r() * 0.25), len, 3 - (k > 1 ? 1 : 0));
  }
  const [tx, ty] = at(0.94);
  pinna(...at(0.8), Math.PI / 2 + (r() - 0.5) * 0.3, T * 0.12, 1);
  leaflet(c, h, tx, ty, 0, 80, 13, leafCol(), r);
}

function paintBerries(c, h, x0, y0, r) {
  const cx = x0 + T / 2;
  const main = []; for (let i = 0; i <= 8; i++) main.push([cx + Math.sin(i * 0.4) * 10, y0 + 4 + i * 50]);
  twig(c, h, main, 4, 2, [110, 90, 50]);
  const berry = (x, y, rr) => {
    const g = c.createRadialGradient(x - rr * 0.35, y - rr * 0.35, rr * 0.1, x, y, rr);
    const ripe = r() < 0.9;
    g.addColorStop(0, ripe ? rgb(235, 90, 70) : rgb(200, 180, 90)); g.addColorStop(0.5, ripe ? rgb(185, 28, 24) : rgb(170, 150, 70)); g.addColorStop(1, ripe ? rgb(110, 12, 12) : rgb(110, 100, 40));
    c.fillStyle = g; c.beginPath(); c.arc(x, y, rr, 0, Math.PI * 2); c.fill();
    const hg = h.createRadialGradient(x, y, 0, x, y, rr); hg.addColorStop(0, 'rgb(255,255,255)'); hg.addColorStop(1, 'rgba(160,160,160,0.6)');
    h.fillStyle = hg; h.beginPath(); h.arc(x, y, rr, 0, Math.PI * 2); h.fill();
  };
  for (let i = 1; i < 9; i++) {
    const [mx, my] = main[Math.min(8, i)];
    for (const s of [-1, 1]) {
      if (r() < 0.25) continue;
      const len = 40 + r() * 60 * (1 - i / 12), a = Math.PI / 2 - s * (0.8 + r() * 0.5);
      const ex = mx + Math.cos(a) * len, ey = my + Math.sin(a) * len;
      twig(c, h, [[mx, my], [ex, ey]], 2, 1, [110, 90, 50]);
      for (let k = 0; k < 4; k++) berry(ex + (r() - 0.5) * 34, ey + (r() - 0.5) * 30, 8 + r() * 3);
    }
  }
  for (let k = 0; k < 5; k++) berry(main[8][0] + (r() - 0.5) * 30, main[8][1] + (r() - 0.5) * 24, 8 + r() * 3);
}

function paintRosette(c, h, x0, y0, S, r, o) {
  // twig tip with a whorl of leaves, seen from above; twig enters at the top edge (card base)
  const cx = x0 + S / 2 + (r() - 0.5) * S * 0.1, cy = y0 + S * 0.42;
  twig(c, h, [[x0 + S / 2, y0 + 2], [cx, cy]], o.tw || 3, 2, o.twc || [90, 80, 50]);
  const n = o.n + Math.floor(r() * 3);
  const a0 = r() * 6.28;
  const order = []; for (let k = 0; k < n; k++) order.push(k);
  for (const k of order) {
    const a = a0 + (k / n) * Math.PI * 2 + (r() - 0.5) * 0.4;
    const L = o.L * (0.75 + r() * 0.4);
    leaflet(c, h, cx, cy, dirAng(Math.cos(a), Math.sin(a)), L, o.W * (0.8 + r() * 0.35), jit(o.col, r, 8), r, { hw: o.hw, edgeCol: o.edgeCol, sheen: o.sheen, veins: o.veins, petiole: o.petiole, drops: o.drops, brown: r() < (o.brownP || 0) ? { a: 0.5, w: 2, col: [140, 110, 60] } : null, spots: o.spots });
  }
  if (o.bud) { // central bud / new growth
    c.fillStyle = rgb(...o.bud); c.beginPath(); c.ellipse(cx, cy, 6, 9, 0, 0, Math.PI * 2); c.fill();
  }
}

function paintPinnate(c, h, x0, y0, W, Hh, r, o) {
  const cx = x0 + W / 2, L = Hh * 0.92;
  twig(c, h, [[cx, y0 + 2], [cx + 3, y0 + L * 0.5], [cx, y0 + L]], 4, 2, o.rach || [80, 90, 45]);
  const n = o.pairs;
  for (let k = 0; k < n; k++) {
    const t = 0.2 + 0.72 * (k / Math.max(1, n - 1));
    for (const s of [-1, 1]) {
      const a = Math.PI / 2 - s * (o.ang + r() * 0.15);
      leaflet(c, h, cx, y0 + L * t, dirAng(Math.cos(a), Math.sin(a)), o.L * (0.85 + r() * 0.25) * (1 - 0.15 * t), o.W, jit(o.col, r, 6), r, { serr: o.serr, sheen: o.sheen, edgeCol: o.edgeCol });
    }
  }
  leaflet(c, h, cx, y0 + L * 0.96, 0, o.L * 0.9, o.W, jit(o.col, r, 6), r, { serr: o.serr, sheen: o.sheen });
}

function paintFatsia(c, h, x0, y0, S, r) {
  const cx = x0 + S / 2, cy = y0 + S / 2, R = S * 0.48;
  const lobes = 7 + (r() < 0.5 ? 2 : 0);
  const col = [36, 72, 30];
  const path = new Path2D();
  const gap = 0.55; // basal sinus (radians) where the petiole meets
  const N = 360;
  for (let i = 0; i <= N; i++) {
    const a = gap / 2 + (i / N) * (Math.PI * 2 - gap);
    const lp = ((a - gap / 2) / (Math.PI * 2 - gap)) * lobes;      // lobe phase
    const f = lp - Math.floor(lp);
    const lobeShape = Math.pow(Math.sin(Math.PI * f), 0.55);
    const tooth = 1 - 0.035 * (0.5 + 0.5 * Math.sin(lp * 40));
    const rr = R * (0.38 + 0.62 * lobeShape) * tooth * (1 - 0.12 * Math.abs(Math.cos(a / 2)));
    const x = cx + Math.sin(a) * rr, y = cy - Math.cos(a) * rr;  // a=0 points to tile top (petiole side)
    if (i === 0) path.moveTo(cx, cy); path.lineTo(x, y);
  }
  path.closePath();
  const g = c.createRadialGradient(cx, cy, 0, cx, cy, R);
  g.addColorStop(0, rgb(70, 100, 45)); g.addColorStop(0.3, rgb(...col)); g.addColorStop(1, rgb(30, 60, 26));
  c.fillStyle = g; c.fill(path);
  h.fillStyle = 'rgb(150,150,150)'; h.fill(path);
  c.save(); c.clip(path); h.save(); h.clip(path);
  for (let k = 0; k < lobes; k++) { // main veins along lobes
    const a = gap / 2 + ((k + 0.5) / lobes) * (Math.PI * 2 - gap);
    const ex = cx + Math.sin(a) * R, ey = cy - Math.cos(a) * R;
    c.strokeStyle = rgb(150, 170, 100, 0.55); c.lineWidth = 4; c.beginPath(); c.moveTo(cx, cy); c.lineTo(ex, ey); c.stroke();
    h.strokeStyle = 'rgb(190,190,190)'; h.lineWidth = 5; h.beginPath(); h.moveTo(cx, cy); h.lineTo(ex, ey); h.stroke();
    for (let j = 1; j < 7; j++) { // secondary veins
      const t = j / 7, px = cx + (ex - cx) * t, py = cy + (ey - cy) * t;
      for (const s of [-1, 1]) {
        const b = a + s * 0.9; const l = R * 0.16 * (1 - t * 0.5);
        c.strokeStyle = rgb(120, 150, 80, 0.3); c.lineWidth = 1.2; c.beginPath(); c.moveTo(px, py); c.lineTo(px + Math.sin(b) * l, py - Math.cos(b) * l); c.stroke();
        h.strokeStyle = 'rgba(128,128,128,0.8)'; h.lineWidth = 1.5; h.beginPath(); h.moveTo(px, py); h.lineTo(px + Math.sin(b) * l, py - Math.cos(b) * l); h.stroke();
      }
    }
  }
  for (let i = 0; i < 30; i++) { const mx = cx + (r() - 0.5) * 2 * R, my = cy + (r() - 0.5) * 2 * R, rr = 20 + r() * 60; const gg = c.createRadialGradient(mx, my, 0, mx, my, rr); gg.addColorStop(0, rgb(r() < 0.5 ? 90 : 20, r() < 0.5 ? 120 : 45, 40, 0.1)); gg.addColorStop(1, rgb(0, 0, 0, 0)); c.fillStyle = gg; c.fillRect(mx - rr, my - rr, rr * 2, rr * 2); }
  for (let i = 0; i < 40; i++) { const dx = cx + (r() - 0.5) * 1.6 * R, dy = cy + (r() - 0.5) * 1.6 * R, dr = 3 + r() * 5; const gg = h.createRadialGradient(dx, dy, 0, dx, dy, dr); gg.addColorStop(0, 'rgb(255,255,255)'); gg.addColorStop(1, 'rgba(150,150,150,0)'); h.fillStyle = gg; h.beginPath(); h.arc(dx, dy, dr, 0, 6.3); h.fill(); }
  c.strokeStyle = rgb(110, 100, 50, 0.5); c.lineWidth = 3; c.stroke(path);
  c.restore(); h.restore();
}

function paintFlorets(c, h, x0, y0, S, r, palette) {
  const n = 10 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const a = r() * 6.28, d = Math.sqrt(r()) * S * 0.33;
    const fx = x0 + S / 2 + Math.cos(a) * d, fy = y0 + S / 2 + Math.sin(a) * d;
    const R = S * (0.16 + r() * 0.06), rot = r() * 6.28;
    const col = jit(palette[Math.floor(r() * palette.length)], r, 10);
    for (let p = 0; p < 4; p++) {
      const pa = rot + p * Math.PI / 2 + (r() - 0.5) * 0.25;
      const px = fx + Math.cos(pa) * R * 0.52, py = fy + Math.sin(pa) * R * 0.52;
      const g = c.createRadialGradient(fx, fy, R * 0.1, px, py, R * 0.7);
      g.addColorStop(0, rgb(...mixc(col, [240, 240, 235], 0.25))); g.addColorStop(0.7, rgb(...col)); g.addColorStop(1, rgb(...mixc(col, [30, 40, 70], 0.35)));
      c.fillStyle = g;
      c.beginPath(); c.ellipse(px, py, R * 0.56, R * 0.46, pa, 0, Math.PI * 2); c.fill();
      c.strokeStyle = rgb(...mixc(col, [20, 30, 60], 0.4), 0.5); c.lineWidth = 1; c.stroke();
      h.fillStyle = 'rgba(175,175,175,1)'; h.beginPath(); h.ellipse(px, py, R * 0.56, R * 0.46, pa, 0, Math.PI * 2); h.fill();
      h.strokeStyle = 'rgba(110,110,110,1)'; h.lineWidth = 1.5; h.stroke();
    }
    c.fillStyle = rgb(220, 220, 240); c.beginPath(); c.arc(fx, fy, 2.5, 0, 6.3); c.fill();
  }
}

/** r3: ONE hydrangea floret (four sepals, slight cup, tiny eye) per S x S cell; col = base sRGB */
function paintFloret(c, h, x0, y0, S, r, col) {
  const fx = x0 + S / 2, fy = y0 + S / 2, rot = r() * 6.28;
  const R = S * 0.46;
  for (let p = 0; p < 4; p++) {
    const pa = rot + p * Math.PI / 2 + (r() - 0.5) * 0.3;
    const sz = 0.82 + r() * 0.3;
    const px = fx + Math.cos(pa) * R * 0.5 * sz, py = fy + Math.sin(pa) * R * 0.5 * sz;
    const cc = jit(col, r, 7);
    const g = c.createRadialGradient(fx, fy, R * 0.05, px, py, R * 0.62 * sz);
    g.addColorStop(0, rgb(...mixc(cc, [228, 230, 226], 0.22))); g.addColorStop(0.55, rgb(...cc)); g.addColorStop(1, rgb(...mixc(cc, [40, 46, 60], 0.3)));
    c.fillStyle = g;
    // sepal: broad rounded rhomb (obovate), narrow at the eye
    c.save(); c.translate(fx, fy); c.rotate(pa);
    c.beginPath(); c.moveTo(R * 0.04, 0);
    c.bezierCurveTo(R * 0.25, -R * 0.36 * sz, R * 0.9 * sz, -R * 0.4 * sz, R * 0.98 * sz, 0);
    c.bezierCurveTo(R * 0.9 * sz, R * 0.4 * sz, R * 0.25, R * 0.36 * sz, R * 0.04, 0);
    c.fill();
    c.strokeStyle = rgb(...mixc(cc, [24, 30, 44], 0.45), 0.55); c.lineWidth = 1.2; c.stroke();
    c.strokeStyle = rgb(...mixc(cc, [230, 230, 235], 0.25), 0.35); c.lineWidth = 0.8;
    for (const v of [-0.15, 0, 0.15]) { c.beginPath(); c.moveTo(R * 0.1, 0); c.quadraticCurveTo(R * 0.5, v * R, R * 0.85 * sz, v * R * 1.6); c.stroke(); }
    c.restore();
    h.save(); h.translate(fx, fy); h.rotate(pa);
    h.fillStyle = 'rgba(165,165,165,1)';
    h.beginPath(); h.moveTo(R * 0.04, 0);
    h.bezierCurveTo(R * 0.25, -R * 0.36 * sz, R * 0.9 * sz, -R * 0.4 * sz, R * 0.98 * sz, 0);
    h.bezierCurveTo(R * 0.9 * sz, R * 0.4 * sz, R * 0.25, R * 0.36 * sz, R * 0.04, 0); h.fill();
    h.strokeStyle = 'rgba(120,120,120,1)'; h.lineWidth = 1.5; h.stroke();
    h.restore();
  }
  c.fillStyle = rgb(...mixc(col, [200, 200, 170], 0.5)); c.beginPath(); c.arc(fx, fy, S * 0.035, 0, 6.3); c.fill();
}
function paintGardeniaFlower(c, h, x0, y0, S, r, age) {
  const cx = x0 + S / 2, cy = y0 + S / 2, n = 6;
  const base = age ? [232, 214, 160] : [246, 243, 230];
  const a0 = r() * 6.28;
  for (let k = 0; k < n; k++) {
    const a = a0 + (k / n) * Math.PI * 2;
    paintLeaf(c, h, cx, cy, dirAng(Math.cos(a), Math.sin(a)), 1, {
      L: S * 0.46, hw: SHAPES.obovate(S * 0.16), asym: 0.25, c0: mixc(base, [215, 220, 170], 0.3), c1: base,
      edgeCol: age ? [190, 160, 90] : [220, 215, 195], edgeW: 0.12, mottle: { n: 3, a: 0.08 },
      parallel: { n: 6, w: 0.8, col: [215, 210, 190], a: 0.25, h: 132 }, hgt: 165,
    }, r);
  }
  c.fillStyle = rgb(225, 205, 120); c.beginPath(); c.arc(cx, cy, S * 0.04, 0, 6.3); c.fill();
}

function paintPetal(c, h, x0, y0, W, Hh, r, col) {
  paintLeaf(c, h, x0 + W / 2, y0 + 2, 0, 1, {
    L: Hh - 6, hw: SHAPES.obovate(W * 0.44), c0: mixc(col, [210, 220, 160], 0.35), c1: col, edgeCol: mixc(col, [200, 190, 160], 0.4), edgeW: 0.1,
    parallel: { n: 7, w: 1, col: mixc(col, [200, 195, 175], 0.5), a: 0.25, h: 132 }, mottle: { n: 4, a: 0.06 }, hgt: 160,
  }, r);
}

function paintBark(c, h, x0, y0, W, Hh, r, base) {
  c.fillStyle = rgb(...base); c.fillRect(x0, y0, W, Hh);
  for (let i = 0; i < 500; i++) {
    const x = x0 + r() * W, y = y0 + r() * Hh, l = 10 + r() * 80, k = (r() * 2 - 1) * 26;
    c.fillStyle = rgb(base[0] + k, base[1] + k, base[2] + k * 0.8, 0.35); c.fillRect(x, y, 1 + r() * 2, l);
    h.fillStyle = k > 0 ? 'rgba(170,170,170,0.5)' : 'rgba(100,100,100,0.5)'; h.fillRect(x, y, 1.5, l);
  }
  for (let i = 0; i < 60; i++) { c.fillStyle = rgb(170, 175, 150, 0.25); c.beginPath(); c.ellipse(x0 + r() * W, y0 + r() * Hh, 3 + r() * 8, 2 + r() * 5, 0, 0, 6.3); c.fill(); }
}

function paintShrubAtlas(renderer, r) {
  const A = makeAtlas(renderer, 2048, 2048, (c, h) => {
    let [x, y] = tile(0); inRect(c, h, x, y, T, T, () => paintNandina(c, h, x, y, r, false));
    [x, y] = tile(1); inRect(c, h, x, y, T, T, () => paintNandina(c, h, x, y, r, true));
    [x, y] = tile(2); inRect(c, h, x, y, T, T, () => paintBerries(c, h, x, y, r));
    [x, y] = tile(3); // azalea rosettes 4x(256)
    for (let k = 0; k < 4; k++) {
      const sx = x + (k % 2) * 256, sy = y + Math.floor(k / 2) * 256;
      inRect(c, h, sx, sy, 256, 256, () => paintRosette(c, h, sx, sy, 256, r, { n: 6, L: 96, W: 22, col: k === 3 ? [70, 96, 38] : [44, 70, 28], hw: SHAPES.elliptic, sheen: 0.04, brownP: 0.1, tw: 3, twc: [90, 70, 50], bud: [90, 100, 50] }));
    }
    [x, y] = tile(4); inRect(c, h, x, y, T, T, () => paintPinnate(c, h, x, y, T, T, r, { pairs: 5, L: 190, W: 15, ang: 0.95, col: [38, 66, 30], serr: { n: 9, d: 0.18, sharp: true }, sheen: 0.05, rach: [70, 80, 40] }));
    [x, y] = tile(5); inRect(c, h, x, y, T, T, () => paintFatsia(c, h, x, y, T, r));
    [x, y] = tile(6); // hydrangea leaves 2x(256x512)
    for (let k = 0; k < 2; k++) inRect(c, h, x + k * 256, y, 256, T, () => paintLeaf(c, h, x + k * 256 + 128, y + 4, 0, 1, {
      L: T - 12, hw: SHAPES.ovate(108), serr: { n: 26, d: 0.06, sharp: true }, c0: jit([60, 94, 36], r, 6), c1: [66, 100, 40],
      mid: { w: 7, col: [150, 175, 100], a: 0.7, h: 170 }, veins: { n: 9, ang: 48, curve: 0.5, col: [140, 170, 90], w: 2, a: 0.4, h: 118 },
      mottle: { n: 10, a: 0.1 }, edgeCol: [60, 96, 36], edgeW: 0.08, drops: { n: 8, r: 6 }, holes: { n: k ? 3 : 0, r: 5 }, hgt: 150,
    }, r));
    [x, y] = tile(7); // r3: single florets, 4 palettes (rows) x 4 variants (128 px): muted overcast-June colours
    // blue-violet, pale blue, fading blue-green, browned old heads (linear ~0.18,0.24,0.42 for the blue)
    const pals = [[[112, 122, 170], [122, 124, 178], [100, 112, 160], [116, 118, 168]], [[148, 162, 192], [138, 156, 188], [158, 170, 198], [144, 160, 186]],
      [[146, 166, 150], [128, 150, 142], [160, 176, 156], [138, 158, 150]], [[150, 128, 102], [128, 112, 94], [158, 140, 116], [138, 116, 90]]];
    for (let k = 0; k < 16; k++) { const sx = x + (k % 4) * 128, sy = y + Math.floor(k / 4) * 128; inRect(c, h, sx, sy, 128, 128, () => paintFloret(c, h, sx, sy, 128, r, pals[k >> 2][k & 3])); }
    [x, y] = tile(8); // gardenia leaf sprays 2x(256x512)
    for (let k = 0; k < 2; k++) {
      const sx = x + k * 256;
      inRect(c, h, sx, y, 256, T, () => {
        const cx = sx + 128; twig(c, h, [[cx, y + 2], [cx + 6, y + 250], [cx, y + 420]], 4, 2.5, [100, 95, 60]);
        for (let j = 0; j < 7; j++) {
          const t = 0.18 + j * 0.12, a = Math.PI / 2 + (j % 2 ? 1 : -1) * (0.55 + r() * 0.35) * (j === 6 ? 0 : 1);
          leaflet(c, h, cx + 3, y + 2 + 420 * t, dirAng(Math.cos(a), Math.sin(a)), 120 + r() * 50, 30 + r() * 8, jit([34, 64, 26], r, 6), r, { hw: SHAPES.elliptic, sheen: 0.08, edgeCol: [28, 52, 22] });
        }
      });
    }
    [x, y] = tile(9); // gardenia flowers & petals & bud
    inRect(c, h, x, y, 256, 256, () => paintGardeniaFlower(c, h, x, y, 256, r, false));
    inRect(c, h, x + 256, y, 256, 256, () => paintGardeniaFlower(c, h, x + 256, y, 256, r, true));
    inRect(c, h, x, y + 256, 128, 256, () => paintPetal(c, h, x, y + 256, 128, 256, r, [246, 243, 230]));
    inRect(c, h, x + 128, y + 256, 128, 256, () => paintPetal(c, h, x + 128, y + 256, 128, 256, r, [236, 220, 170]));
    inRect(c, h, x + 256, y + 256, 128, 256, () => paintPetal(c, h, x + 256, y + 256, 128, 256, r, [226, 160, 176]));    // azalea late flower
    inRect(c, h, x + 384, y + 256, 128, 256, () => paintPetal(c, h, x + 384, y + 256, 128, 256, r, [214, 224, 196]));    // bud green-white
    [x, y] = tile(10); // aucuba 2x
    for (let k = 0; k < 2; k++) inRect(c, h, x + k * 256, y, 256, T, () => paintLeaf(c, h, x + k * 256 + 128, y + 4, 0, 1, {
      L: T - 12, hw: SHAPES.elliptic(92), serr: { n: 10, d: 0.05, sharp: true, from: 0.45 }, c0: [40, 76, 30], c1: [44, 80, 32],
      mid: { w: 6, col: [120, 150, 80], a: 0.6, h: 168 }, veins: { n: 7, ang: 55, curve: 0.5, col: [90, 120, 60], w: 1.5, a: 0.3, h: 122 },
      spots: { n: k ? 180 : 90, r: 4, col: [200, 180, 70] }, sheen: 0.07, drops: { n: 6, r: 6 }, hgt: 150,
    }, r));
    [x, y] = tile(11); // hosta 2x
    for (let k = 0; k < 2; k++) inRect(c, h, x + k * 256, y, 256, T, () => paintLeaf(c, h, x + k * 256 + 128, y + 4, 0, 1, {
      L: T - 12, hw: (t) => 112 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.55)), 0.6) * (t < 0.08 ? 0.6 + t * 5 : 1), c0: k ? [70, 104, 52] : [64, 100, 54], c1: k ? [78, 112, 56] : [72, 108, 58],
      mid: { w: 7, col: [130, 150, 98], a: 0.6, h: 165 }, veins: { n: 8, ang: 22, curve: 0.85, tipward: 1.6, col: [96, 124, 76], w: 2.2, a: 0.3, h: 118, from: 0.02, to: 0.5 },
      mottle: { n: 14, a: 0.1 }, edgeCol: null, edgeW: 0.06, drops: { n: 10, r: 6 }, holes: { n: 4, r: 4 }, hgt: 150,
    }, r));
    [x, y] = tile(13); // 蜡梅 leaves 2x (rough, ovate-lanceolate, opposite)
    for (let k = 0; k < 2; k++) inRect(c, h, x + k * 256, y, 256, T, () => paintLeaf(c, h, x + k * 256 + 128, y + 4, 0, 1, {
      L: T - 12, hw: SHAPES.ovate(78), c0: jit(k ? [70, 100, 42] : [58, 90, 36], r, 5), c1: k ? [80, 108, 46] : [66, 96, 40],
      mid: { w: 5, col: [130, 150, 90], a: 0.6, h: 168 }, veins: { n: 7, ang: 50, curve: 0.55, col: [110, 135, 75], w: 1.6, a: 0.35, h: 120 },
      mottle: { n: 14, a: 0.12 }, edgeCol: [50, 76, 32], edgeW: 0.06, drops: { n: 5, r: 5 }, holes: { n: k ? 2 : 0, r: 4 }, hgt: 150,
      brown: k ? { a: 0.35, w: 3, col: [130, 110, 60] } : null,
    }, r));
    // r3b: SINGLE leaves for the true-leaf geometry (base at the tile top, tip down), 8 slots of 128x256 per tile.
    // tile 14 = azalea (Rhododendron simsii): dull dark / mid green, young yellow-green, fungal spots, yellowing and
    // red-orange old leaves (summer leaf drop), insect holes + dry tip, scorched margin
    [x, y] = tile(14);
    {
      const az = [
        { c0: [40, 64, 28], c1: [46, 70, 30] }, { c0: [52, 78, 33], c1: [58, 84, 36] }, { c0: [84, 110, 44], c1: [98, 120, 50] },
        { c0: [44, 68, 30], c1: [50, 74, 32], spots: { n: 14, r: 4.5, col: [92, 62, 30] } },
        { c0: [128, 120, 54], c1: [140, 128, 58], mid: [168, 160, 96] }, { c0: [128, 74, 44], c1: [140, 88, 48], mid: [170, 128, 88] },
        { c0: [46, 72, 31], c1: [52, 78, 33], holes: 4, tip: true }, { c0: [48, 74, 32], c1: [54, 78, 34], brown: true },
      ];
      az.forEach((v, k) => {
        const sx = x + (k % 4) * 128, sy = y + Math.floor(k / 4) * 256;
        inRect(c, h, sx, sy, 128, 256, () => paintLeaf(c, h, sx + 64, sy + 5, 0, 1, {
          L: 244, hw: SHAPES.elliptic(46), asym: 0.04, c0: jit(v.c0, r, 4), c1: v.c1,
          mid: { w: 4.5, col: v.mid || mixc(v.c0, [170, 186, 110], 0.5), a: 0.7, h: 168 },
          veins: { n: 7, ang: 52, curve: 0.5, col: v.mid || mixc(v.c0, [160, 180, 100], 0.4), w: 1.4, a: 0.3, h: 124 },
          mottle: { n: 8, a: 0.12 }, edgeCol: mixc(v.c0, [20, 30, 10], 0.3), edgeW: 0.1,
          spots: v.spots, holes: v.holes ? { n: v.holes, r: 5 } : null,
          tipBrown: v.tip ? { len: 0.18, col: [120, 92, 50], a: 0.95 } : null,
          brown: v.brown ? { a: 0.75, w: 5, col: [118, 88, 44] } : null, drops: { n: 2, r: 6 }, hgt: 150, sheen: 0.02,
        }, r));
      });
    }
    // tile 15 = gardenia (glossy, prominent veins; normal / chlorotic yellow-veined / holed), 南天竹 leaflets (green,
    // red-tinged, bronze young), 十大功劳 spiny leaflet
    [x, y] = tile(15);
    {
      const gl = (k, o) => { const sx = x + (k % 4) * 128, sy = y + Math.floor(k / 4) * 256; inRect(c, h, sx, sy, 128, 256, () => paintLeaf(c, h, sx + 64, sy + 5, 0, 1, o, r)); };
      for (const [k, c0, c1, vc, holes] of [[0, [30, 58, 24], [36, 64, 26], [96, 130, 70], 0], [1, [140, 150, 60], [156, 160, 66], [56, 96, 36], 0], [2, [34, 62, 25], [40, 68, 27], [100, 132, 72], 3]]) {
        gl(k, { L: 244, hw: SHAPES.obovate(52), c0: jit(c0, r, 4), c1, mid: { w: 5, col: vc, a: 0.75, h: 172 },
          veins: { n: 9, ang: 58, curve: 0.55, col: vc, w: 1.8, a: 0.45, h: 116 }, mottle: { n: 6, a: 0.08 }, edgeCol: mixc(c0, [10, 20, 8], 0.4), edgeW: 0.07,
          holes: holes ? { n: holes, r: 6 } : null, drops: { n: 3, r: 7 }, hgt: 150, sheen: 0.09 });
      }
      for (const [k, c0, c1] of [[3, [40, 70, 30], [46, 76, 32]], [4, [108, 62, 44], [128, 72, 46]], [5, [88, 78, 42], [104, 88, 46]]]) {
        gl(k, { L: 244, hw: SHAPES.lanceolate(34), c0: jit(c0, r, 4), c1, mid: { w: 3.5, col: mixc(c0, [180, 190, 120], 0.45), a: 0.7, h: 168 },
          veins: { n: 6, ang: 40, curve: 0.5, col: mixc(c0, [170, 180, 110], 0.35), w: 1.0, a: 0.25, h: 122 }, mottle: { n: 5, a: 0.1 },
          edgeCol: mixc(c0, [20, 26, 10], 0.35), edgeW: 0.08, drops: { n: 1, r: 6 }, hgt: 150, sheen: 0.05 });
      }
      gl(6, { L: 244, hw: SHAPES.ovate(50), serr: { n: 6, d: 0.22, sharp: true, from: 0.12 }, c0: jit([34, 62, 30], r, 4), c1: [40, 68, 32],
        mid: { w: 4, col: [130, 150, 90], a: 0.6, h: 168 }, veins: { n: 5, ang: 50, curve: 0.5, col: [110, 140, 80], w: 1.2, a: 0.3, h: 120 },
        mottle: { n: 5, a: 0.1 }, edgeCol: [24, 44, 20], edgeW: 0.1, drops: { n: 1, r: 6 }, hgt: 150, sheen: 0.08 });
      gl(7, { L: 244, hw: SHAPES.ovate(50), serr: { n: 6, d: 0.22, sharp: true, from: 0.12 }, c0: jit([118, 70, 40], r, 4), c1: [136, 80, 44],
        mid: { w: 4, col: [170, 130, 90], a: 0.6, h: 168 }, veins: { n: 5, ang: 50, curve: 0.5, col: [160, 120, 80], w: 1.2, a: 0.3, h: 120 },
        mottle: { n: 5, a: 0.1 }, edgeCol: [70, 40, 24], edgeW: 0.1, brown: { a: 0.4, w: 3, col: [110, 80, 40] }, hgt: 150, sheen: 0.06 });
    }
    [x, y] = tile(12); inRect(c, h, x, y, 256, T, () => paintBark(c, h, x, y, 256, T, r, [92, 80, 62]));
    inRect(c, h, x + 256, y, 256, T, () => paintBark(c, h, x + 256, y, 256, T, r, [80, 96, 52]));
  }, { bg: [48, 76, 32], normal: 2.2, name: 'shrubs' });
  const sub = (i, sx, sy, w, hh) => { const [x, y] = tile(i); return A.uv(x + sx + 1, y + sy + 1, x + sx + w - 1, y + sy + hh - 1); };
  A.r = {
    nandina: sub(0, 0, 0, T, T), nandinaRed: sub(1, 0, 0, T, T), berries: sub(2, 0, 0, T, T),
    azalea: [0, 1, 2, 3].map((k) => sub(3, (k % 2) * 256, Math.floor(k / 2) * 256, 256, 256)),
    mahonia: sub(4, 0, 0, T, T), fatsia: sub(5, 0, 0, T, T),
    hydLeaf: [sub(6, 0, 0, 256, T), sub(6, 256, 0, 256, T)],
    florets: [0, 1, 2, 3].map((p) => [0, 1, 2, 3].map((k) => sub(7, k * 128, p * 128, 128, 128))),
    gardSpray: [sub(8, 0, 0, 256, T), sub(8, 256, 0, 256, T)],
    gardFlower: [sub(9, 0, 0, 256, 256), sub(9, 256, 0, 256, 256)],
    petal: sub(9, 0, 256, 128, 256), petalOld: sub(9, 128, 256, 128, 256), petalPink: sub(9, 256, 256, 128, 256), bud: sub(9, 384, 256, 128, 256),
    aucuba: [sub(10, 0, 0, 256, T), sub(10, 256, 0, 256, T)],
    hosta: [sub(11, 0, 0, 256, T), sub(11, 256, 0, 256, T)],
    bark: sub(12, 0, 0, 256, T), stemGreen: sub(12, 256, 0, 256, T),
    lamei: [sub(13, 0, 0, 256, T), sub(13, 256, 0, 256, T)],
    // r3b single leaves (true-leaf geometry): azalea [dark, mid, young, spotted, yellow, red-old, holed, scorched]
    azLeaf: [0, 1, 2, 3, 4, 5, 6, 7].map((k) => sub(14, (k % 4) * 128, Math.floor(k / 4) * 256, 128, 256)),
    gardLeaf: [0, 1, 2].map((k) => sub(15, k * 128, 0, 128, 256)),              // normal, chlorotic, holed
    nanLeaflet: [3, 4, 5].map((k) => sub(15, (k % 4) * 128, Math.floor(k / 4) * 256, 128, 256)),   // green, red, bronze
    mahLeaflet: [6, 7].map((k) => sub(15, (k % 4) * 128, 256, 128, 256)),        // green, old
  };
  return A;
}

// ============================================================================ templates
const up = V(0, 1, 0);
/** points on a lumpy ellipsoid crown (upper part), returning {p, n} */
function crownPoint(r, rx, ry, rz, cy, lump, seed, low = 1.15) {
  const u = r() * Math.PI * 2, v = Math.acos(1 - r() * low);   // low=1.15: upper hemisphere; 1.7: mound to the soil
  const n = V(Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u));
  const k = 1 + lump * noise.noise3(n.x * 2.1 + seed, n.y * 2.1, n.z * 2.1 - seed);
  const p = V(n.x * rx * k, cy + n.y * ry * k, n.z * rz * k);
  if (p.y < 0.03) p.y = 0.03 + r() * 0.05;
  return { p, n: V(n.x / rx, n.y / ry, n.z / rz).normalize() };
}
const wfnH = (H, k = 1) => (p) => Math.pow(clamp(p.y / H, 0, 1.2), 1.5) * k;

function cardOnCrown(g, r, p, n, rect, len, wid, ao, tint, H, o = {}) {
  // spray oriented along the crown surface, facing outward
  let d = n.clone().cross(up); if (d.lengthSq() < 1e-3) d = V(1, 0, 0); d.normalize();
  rotAxis(d, n, r() * Math.PI * 2);
  d.addScaledVector(n, o.outward ?? 0.35).addScaledVector(up, o.lift ?? 0.1).normalize();
  const base = p.clone().addScaledVector(d, -len * 0.45);
  const t = tint.map((v) => v * ao);
  leafStrip(g, { base, dir: d, up: n, len, wid, segs: 2, cols: 2, bend: o.bend ?? 0.4, bendPow: 1.3, twist: (r() - 0.5) * 0.4, rect, tint: t, bentDir: n, bent: o.bent ?? 0.6, wfn: wfnH(H, o.wk ?? 0.25) });
}

/** irregular crown made of several overlapping lobes; pick() -> {p, n} on its surface (volume-weighted lobe) */
function lobedCrown(r, w, h, lobes, low = 1.7, lump = 0.22) {
  const L = [];
  for (let i = 0; i < lobes; i++) {
    const main = i === 0;
    const a = r() * 6.28, d = main ? 0 : w * (0.35 + r() * 0.45);
    const lw = w * (main ? 0.85 : 0.45 + r() * 0.35), lh = h * (main ? 0.72 : 0.4 + r() * 0.4);
    L.push({ cx: Math.cos(a) * d, cz: Math.sin(a) * d, rx: lw, rz: lw * (0.75 + r() * 0.4), ry: lh, cy: lh * 0.45 + (main ? 0 : r() * h * 0.15), seed: r() * 10, vol: lw * lw * lh });
  }
  const tot = L.reduce((a, l) => a + l.vol, 0);
  return (deep = 1) => {
    let q = r() * tot, l = L[0]; for (const it of L) { q -= it.vol; if (q <= 0) { l = it; break; } }
    const c = crownPoint(r, l.rx * deep, l.ry * deep, l.rz * deep, l.cy, lump, l.seed, low);
    c.p.x += l.cx; c.p.z += l.cz;
    return c;
  };
}

function azaleaTpl(r, A, P) {
  const g = new Geo();
  const rx = P.w, ry = P.h * 0.7, cy = P.h * 0.32, H = P.h;
  const crown = lobedCrown(r, P.w, P.h, P.lobes || 3);
  // a few visible stems at the base
  for (let i = 0; i < 6; i++) {
    const a = r() * 6.28, d = rx * 0.5;
    tube(g, { pts: [V(0, -0.02, 0), V(Math.cos(a) * d * 0.4, H * 0.3, Math.sin(a) * d * 0.4), V(Math.cos(a) * d, H * 0.55, Math.sin(a) * d)], radii: [0.012, 0.008, 0.004], sides: 3, rect: A.r.bark, wfn: wfnH(H) });
  }
  const n = Math.round(P.cards);
  for (let i = 0; i < n; i++) {
    const deep = r() < 0.25;
    const { p, n: nn } = crown(deep ? 0.72 : 1);
    const ao = (deep ? 0.52 : 0.6 + 0.4 * clamp(p.y / H, 0, 1)) * (0.88 + r() * 0.18);
    const k = Math.floor(r() * 3) + (P.light ? 1 : 0);
    cardOnCrown(g, r, p, nn, A.r.azalea[Math.min(3, k)], 0.15 + r() * 0.09, 0.15 + r() * 0.09, ao, [1, 1, 1], H);
  }
  // wayward shoots poking out of the mound (breaks the silhouette)
  for (let i = 0; i < 5 + Math.floor(r() * 5); i++) {
    const { p, n: nn } = crown(1);
    const tip = p.clone().addScaledVector(nn, 0.08 + r() * 0.16).add(V(0, 0.05 + r() * 0.08, 0));
    tube(g, { pts: [p.clone().addScaledVector(nn, -0.06), tip], radii: [0.004, 0.002], sides: 3, rect: A.r.bark, wfn: wfnH(H, 0.35) });
    for (let k = 0; k < 2; k++) cardOnCrown(g, r, tip, nn.clone().add(V(0, 0.5, 0)).normalize(), A.r.azalea[Math.floor(r() * 3)], 0.12 + r() * 0.05, 0.12 + r() * 0.05, 0.95, [1, 1, 1], H, { wk: 0.4 });
  }
  // a few late blooms (mostly finished by June)
  for (let i = 0; i < (P.blooms || 0); i++) {
    const { p, n: nn } = crown(1.02);
    flower(g, r, p, nn, A.r.petalPink, 5, 0.035, [1, 0.95, 0.95], H, 0.7);
  }
  return g;
}

// ============================================================================ r3b TRUE-LEAF templates (near the paths)
/** deterministic per-leaf flutter phase from the leaf base + direction (no rng draw: template sequences stay stable) */
const hp = (p, d) => { const v = Math.sin(p.x * 127.1 + p.y * 311.7 + p.z * 74.7 + (d ? d.x * 19.3 + d.y * 7.1 + d.z * 13.7 : 0)) * 43758.5453; return v - Math.floor(v); };
/** leaf-tip water drop candidates of a template (template space): { p, lever, phase, w } */
function tipDrop(g, r, info, base, phase, w, p = 0.14) {
  if (!g.drops) g.drops = [];
  // r5 (detail#24): water gathers at the LOWEST point of the blade — the drip tip when it hangs, otherwise the low
  // margin point (trueLeaf info.low) — so up-pointing whorls (azalea) carry drops too
  const at = info.tip.y < base.y - 0.004 ? info.tip : info.low && info.low.y < base.y - 0.004 ? info.low : null;
  if (at && r() < p) g.drops.push({ p: at.clone(), lever: at.distanceTo(base), phase, w });
}
/** per-leaf age / health variant for azalea: inner + low leaves older (yellow / red, spotted), tips young.
 *  Kept rare: a cared-for June azalea shows a few old leaves, not autumn colour. */
function azVariant(r, deep, tipLeaf, low) {
  const q = r();
  if (deep || low) { if (q < 0.045) return 4; if (q < 0.075) return 5; if (q < 0.13) return 3; if (q < 0.16) return 7; if (q < 0.19) return 6; return q < 0.7 ? 0 : 1; }
  if (tipLeaf && q < 0.22) return 2;
  if (q < 0.025) return 3; if (q < 0.06) return 6; if (q < 0.075) return 7; if (q < 0.085) return 4;
  return q < 0.62 ? 0 : 1;
}
const leafTint = (r, ao, k = 0.12) => { const v = ao * (1 - k / 2 + r() * k); return [v * (0.96 + r() * 0.08), v, v * (0.92 + r() * 0.1)]; };

/** 杜鹃 azalea with TRUE leaves: short twig ends standing out of the mound surface, each ending in a pseudo-whorl of
 *  5-8 leaves (+ 0-2 along the twig); the dark inner mass is a sparse layer of the old rosette CARDS deep inside the
 *  crown (g.cards, drawn with the card material), so gaps between the true leaves read as shaded foliage, not as a
 *  hollow broom. Leaf age by position (rare yellow / red old leaves low and inside, young leaves at the tips). */
function azaleaTrueTpl(r, A, P) {
  const g = new Geo();
  const H = P.h;
  const crown = lobedCrown(r, P.w, P.h, P.lobes || 3);
  const W = wfnH(H);
  for (let i = 0; i < 7; i++) {
    const a = r() * 6.28, d = P.w * (0.3 + r() * 0.25);
    const pts = spline3([V(0, -0.02, 0), V(Math.cos(a) * d * 0.3, H * 0.22, Math.sin(a) * d * 0.3), V(Math.cos(a) * d * 0.75, H * 0.42, Math.sin(a) * d * 0.75)], 2);
    tube(g, { pts, radii: pts.map((_, k) => lerp(0.012, 0.005, k / (pts.length - 1))), sides: 4, rect: A.r.bark, tint: [0.75, 0.72, 0.7], wfn: W });
  }
  // inner shaded mass: r6 — modelled old leaves on short inner twigs (was a layer of painted rosette CARDS)
  const nC = Math.round(P.tips * 0.34);
  for (let i = 0; i < nC; i++) {
    const { p, n } = crown(0.62 + r() * 0.14);
    const ao = (0.3 + 0.16 * clamp(p.y / H, 0, 1)) * (0.9 + r() * 0.15);
    const tw = n.clone().add(V(0, 0.4, 0)).normalize(), sd = perp(tw), a0 = r() * 6.28, nl = 4 + Math.floor(r() * 2);
    for (let k = 0; k < nl; k++) {
      const d = sd.clone(); rotAxis(d, tw, a0 + (k / nl) * 6.283);
      const dir = tw.clone().multiplyScalar(0.35).addScaledVector(d, 0.95).normalize(), L = 0.04 + r() * 0.02;
      leafLow(g, { base: p, dir, up: V(0, 1, 0).addScaledVector(n, 0.5).normalize(), len: L, wid: L * 0.62, rect: A.r.azLeaf[azVariant(r, true, false, true)],
        fold: 0.3, bend: 0.3 + r() * 0.3, tint: leafTint(r, ao), wfn: W, phase: r(), sh: 0.45, wk: 1.08, uw: 1 });
    }
  }
  const nT = Math.round(P.tips);
  for (let i = 0; i < nT; i++) {
    const deep = r() < 0.18;
    const { p, n } = crown(deep ? 0.86 : 0.98 + r() * 0.06);
    const tw = n.clone().multiplyScalar(0.8).add(V((r() - 0.5) * 0.5, 0.25 + r() * 0.3, (r() - 0.5) * 0.5)).normalize();
    const tl = 0.05 + r() * 0.07;
    const inner = p.clone().addScaledVector(tw, -tl);
    const mid = inner.clone().lerp(p, 0.5).add(V((r() - 0.5) * 0.01, 0, (r() - 0.5) * 0.01));
    tube(g, { pts: P.lod ? [inner, p] : [inner, mid, p], radii: P.lod ? [0.0026, 0.0014] : [0.0026, 0.002, 0.0014], sides: 3, rect: A.r.bark, tint: [0.72, 0.66, 0.6], wfn: W });
    const ao = (deep ? 0.58 : 0.7 + 0.3 * clamp(p.y / H, 0, 1)) * (0.92 + r() * 0.12);
    const low = p.y < H * 0.28;
    const nl = 5 + Math.floor(r() * 4), a0 = r() * 6.28, sd = perp(tw);
    const upv = V(0, 1, 0).multiplyScalar(0.75).addScaledVector(n, 0.6).normalize();
    for (let k = 0; k < nl; k++) {
      const d = sd.clone(); rotAxis(d, tw, a0 + (k / nl) * 6.283 + (r() - 0.5) * 0.6);
      const spread = 0.8 + r() * 0.55 + (k < 2 ? -0.4 : 0);
      const dir = tw.clone().multiplyScalar(Math.cos(spread)).addScaledVector(d, Math.sin(spread)).normalize();
      const L = (0.042 + r() * 0.022) * (k < 2 ? 0.75 : 1) * (P.leafScale || 1);
      const vk = azVariant(r, deep, k < 2, low);
      const ph = r();
      const lo = { base: p, dir, up: upv.clone().addScaledVector(d, 0.3).normalize(), len: L, wid: L * 0.62, rect: A.r.azLeaf[vk],
        segs: 2, cols: 3, fold: 0.28 + r() * 0.2, bend: 0.2 + r() * 0.35, twist: (r() - 0.5) * 0.5, petLen: 0,
        tint: leafTint(r, ao * (vk === 2 ? 1.06 : 1)), wfn: W, phase: ph, bentDir: n, bent: 0.2 };
      if (P.lod) { leafLow(g, { ...lo, sh: 0.45, wk: 1.08, uw: 1 }); continue; }   // r6 far LOD: 5-vertex leaf
      const info = trueLeaf(g, lo);
      tipDrop(g, r, info, p, ph, W(info.tip), deep ? 0.05 : 0.3);   // r6 (a5-detail#22): hero share near the paths
    }
    for (let k = 0, nb = Math.floor(r() * 3); k < nb; k++) {
      const q = inner.clone().lerp(p, 0.25 + r() * 0.5);
      const d = sd.clone(); rotAxis(d, tw, r() * 6.28);
      const dir = tw.clone().multiplyScalar(0.4).addScaledVector(d, 0.9).add(V(0, -0.1, 0)).normalize();
      const L = 0.038 + r() * 0.018, vk = azVariant(r, true, false, low), ph = r();
      const lo = { base: q, dir, up: V(0, 1, 0).addScaledVector(n, 0.4).normalize(), len: L, wid: L * 0.62, rect: A.r.azLeaf[vk], segs: 2, cols: 3, fold: 0.25, bend: 0.35 + r() * 0.4,
        twist: (r() - 0.5) * 0.6, petLen: 0, tint: leafTint(r, ao * 0.88), wfn: W, phase: ph, bentDir: n, bent: 0.15 };
      if (P.lod) leafLow(g, { ...lo, sh: 0.45, wk: 1.08, uw: 1 }); else trueLeaf(g, lo);
    }
  }
  for (let i = 0; i < (P.blooms || 0); i++) {
    const { p, n: nn } = crown(1.04);
    flower(g, r, p, nn, A.r.petalPink, 5, 0.035, [1, 0.95, 0.95], H, 0.7);
  }
  return g;
}

/** 栀子 gardenia with TRUE leaves: twigs with opposite / 3-whorled glossy leaves along the last 15-20 cm, flowers & buds at
 *  the tips; some chlorotic (yellow, green-veined) lower leaves, a few holed. */
function gardeniaTrueTpl(r, A, P) {
  const g = new Geo(); const H = P.h;
  const W = wfnH(H);
  const rx = P.w;
  for (let i = 0; i < 6; i++) { const a = r() * 6.28; tube(g, { pts: [V(0, -0.02, 0), V(Math.cos(a) * rx * 0.25, H * 0.3, Math.sin(a) * rx * 0.25), V(Math.cos(a) * rx * 0.6, H * 0.55, Math.sin(a) * rx * 0.6)], radii: [0.013, 0.009, 0.005], sides: 4, rect: A.r.bark, wfn: W }); }
  const crown = lobedCrown(r, P.w, H * 0.85, P.lobes || 2, 1.5, 0.18);
  const tips = [];
  for (let i = 0; i < P.tips; i++) {
    const deep = r() < 0.2;
    const { p, n } = crown(deep ? 0.78 : 1);
    const inner = V(p.x * 0.45, Math.max(0.08, p.y * 0.6), p.z * 0.45);
    const tw = p.clone().sub(inner).normalize();
    const pts = [inner, inner.clone().lerp(p, 0.5).add(V((r() - 0.5) * 0.03, 0.01, (r() - 0.5) * 0.03)), p];
    tube(g, { pts, radii: [0.0045, 0.0034, 0.0022], sides: 3, rect: A.r.stemGreen, tint: [0.75, 0.75, 0.62], wfn: W });
    const ao = (deep ? 0.58 : 0.7 + 0.3 * clamp(p.y / H, 0, 1)) * (0.92 + r() * 0.12);
    const nodes = 3 + Math.floor(r() * 2);
    let az = r() * 6.28;
    for (let k = 0; k < nodes; k++) {
      const f = 0.35 + 0.65 * (k / Math.max(1, nodes - 1));
      const q = inner.clone().lerp(p, f);
      const sd = perp(tw); az += 1.5708 + (r() - 0.5) * 0.3;
      const whorl = r() < 0.35 ? 3 : 2;
      for (let m = 0; m < whorl; m++) {
        const d = sd.clone(); rotAxis(d, tw, az + (m / whorl) * 6.283);
        const dir = tw.clone().multiplyScalar(0.5 + 0.2 * f).addScaledVector(d, 0.85).normalize();
        const L = (0.065 + r() * 0.04) * (0.75 + 0.35 * f);
        const lowLeaf = f < 0.5;
        const vk = lowLeaf && r() < 0.22 ? 1 : r() < 0.06 ? 2 : 0;
        const ph = r();
        const info = trueLeaf(g, { base: q, dir, up: V(0, 1, 0).addScaledVector(n, 0.4).normalize(), len: L, wid: L * 0.62, rect: A.r.gardLeaf[vk],
          shape: (t) => Math.max(0.16, Math.pow(Math.sin(Math.PI * Math.pow(clamp(t, 0.02, 0.98), 1.25)), 0.66)),
          segs: P.lod ? 2 : 4, cols: P.lod ? 3 : 5, fold: 0.22 + r() * 0.15, curl: -0.25 + r() * 0.2, bend: 0.25 + r() * 0.35, twist: (r() - 0.5) * 0.4, wave: P.lod ? 0 : 0.0015,
          petLen: P.lod ? 0 : 0.006, petW: 0.0024, tint: leafTint(r, ao * (0.92 + 0.12 * f)), wfn: W, phase: ph, bentDir: n, bent: 0.15 });
        if (!P.lod) tipDrop(g, r, info, q, ph, W(info.tip), 0.26);
      }
    }
    tips.push({ p, n, tw });
  }
  for (let i = 0; i < P.flowers; i++) {
    const t = tips[Math.floor(r() * tips.length)]; if (!t) break;
    const old = r() < 0.25;
    if (r() < 0.25) {
      const d = t.tw.clone().add(V(0, 0.6, 0)).normalize();
      leafStrip(g, { base: t.p, dir: d, up: perp(d), len: 0.045, wid: 0.018, segs: 2, cols: 3, fold: 1.2, twist: 1.2, rect: A.r.bud, tint: [1, 1, 1], wfn: W });
      continue;
    }
    const fn = t.n.clone().add(V(0, 0.6, 0)).normalize();
    flower(g, r, t.p, fn, old ? A.r.petalOld : A.r.petal, 6, 0.04 + r() * 0.012, [1.05, 1.05, 1.05], H, 0.35);
    flower(g, r, t.p.clone().addScaledVector(fn, 0.006), fn, old ? A.r.petalOld : A.r.petal, 5, 0.026, [1.05, 1.05, 1.05], H, 0.8);
  }
  return g;
}

/** thin flat 2-sided ribbon along a polyline (rachis / petiole of compound leaves): 2 tris per segment */
function ribbon(g, pts, w0, w1, up, rect, tint, W) {
  const b0 = g.count, n = pts.length;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), T = pts[Math.min(n - 1, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize();
    const S = T.clone().cross(up).normalize(), hw = lerp(w0, w1, t) / 2, nn = S.clone().cross(T).normalize();
    const p = pts[i];
    g.vert(p.x - S.x * hw, p.y - S.y * hw, p.z - S.z * hw, nn.x, nn.y, nn.z, rect[0], rect[1] + (rect[3] - rect[1]) * t, tint[0], tint[1], tint[2], W(p));
    g.vert(p.x + S.x * hw, p.y + S.y * hw, p.z + S.z * hw, nn.x, nn.y, nn.z, rect[2], rect[1] + (rect[3] - rect[1]) * t, tint[0], tint[1], tint[2], W(p));
  }
  for (let i = 0; i < n - 1; i++) g.quad(b0 + i * 2, b0 + i * 2 + 1, b0 + i * 2 + 3, b0 + i * 2 + 2);
}

/** 南天竹 nandina with TRUE compound leaves: canes with tiers of 2-3-pinnate leaves; each leaf = a sheathing petiole +
 *  rachis ribbon with opposite pinnae, each pinna a short rachis with 3-7 sessile lanceolate leaflets (true geometry);
 *  red / bronze young leaves at the cane tops, a few reddened old leaves low down; berry panicles (cards) kept. */
function nandinaTrueTpl(r, A, P) {
  const g = new Geo(); const H = P.h; const W = wfnH(H, 0.3);
  const rach = A.r.stemGreen;
  const leaflet = (base, dir, upv, L, vk, ao) => {
    const ph = r();
    const lo = { base, dir, up: upv, len: L, wid: L * 0.56, rect: A.r.nanLeaflet[vk], segs: 2, cols: 3, fold: 0.22 + r() * 0.15,
      bend: 0.15 + r() * 0.3, twist: (r() - 0.5) * 0.4, petLen: 0, tint: leafTint(r, ao), wfn: W, phase: ph,
      shape: (t) => Math.max(0.14, Math.pow(Math.sin(Math.PI * Math.pow(clamp(t, 0.02, 0.98), 0.8)), 0.85)) };
    if (P.lod) { leafLow(g, { ...lo, sh: 0.4, wk: 1.08, uw: 1 }); return; }   // r6 far LOD
    const info = trueLeaf(g, lo);
    tipDrop(g, r, info, base, ph, W(info.tip), 0.07);
  };
  for (let i = 0; i < P.canes; i++) {
    const a = r() * 6.28, d = r() * 0.12;
    const hh = H * (0.6 + r() * 0.45), lean = 0.05 + r() * 0.12;
    const b = V(Math.cos(a) * d, -0.03, Math.sin(a) * d);
    const top = V(b.x + Math.cos(a) * hh * lean, hh, b.z + Math.sin(a) * hh * lean);
    const mid = b.clone().lerp(top, 0.5).add(V((r() - 0.5) * 0.04, 0, (r() - 0.5) * 0.04));
    tube(g, { pts: [b, mid, top], radii: [0.009, 0.007, 0.004], sides: 4, rect: A.r.bark, tint: [1.05, 0.95, 0.85], wfn: W });
    const nl = 7 + Math.floor(r() * 4);
    let az = r() * 6.28;
    for (let k = 0; k < nl; k++) {
      const t = 0.32 + 0.68 * (k / Math.max(1, nl - 1));
      const p = b.clone().lerp(top, t);
      az += 2.4 + (r() - 0.5) * 0.5;
      const topLeaf = k >= nl - 2;
      const redP = (P.redP ?? 0.15) * (topLeaf ? 2.4 : t < 0.55 ? 0.8 : 0.3);
      const vkLeaf = r() < redP ? (topLeaf ? 2 : 1) : 0;
      const ao = (0.66 + 0.34 * t) * (0.92 + r() * 0.12);
      const el = 0.35 + r() * 0.35 + (topLeaf ? 0.45 : 0);
      const dir0 = dirYawElev(az, el);
      const Lr = (0.32 + r() * 0.14) * (topLeaf ? 0.8 : 1);
      // rachis: arches out and down (a polyline with sag)
      const side = V(-Math.sin(az), 0, Math.cos(az));
      const R = [];
      for (let q = 0; q <= 4; q++) { const f = q / 4; R.push(p.clone().addScaledVector(dir0, Lr * f).add(V(0, -Lr * 0.35 * f * f, 0))); }
      ribbon(g, R, 0.004, 0.0018, V(0, 1, 0), rach, [0.85, 0.82, 0.62], W);
      const upv = V(0, 1, 0).addScaledVector(dir0, -0.3).normalize();
      // pinnae: 2-3 opposite pairs along the rachis + a terminal pinna
      const pairs = 3 + Math.floor(r() * 2);
      for (let q = 0; q <= pairs; q++) {
        const terminal = q === pairs;
        const f = terminal ? 1 : 0.32 + 0.6 * (q / pairs);
        const fi = Math.min(3, Math.floor(f * 4)), fr = f * 4 - fi;
        const node = R[fi].clone().lerp(R[Math.min(4, fi + 1)], fr);
        const along = R[Math.min(4, fi + 1)].clone().sub(R[fi]).normalize();
        for (const sg of terminal ? [0] : [-1, 1]) {
          const pd = terminal ? along.clone() : along.clone().multiplyScalar(0.55).addScaledVector(side, sg * 0.85).normalize();
          pd.y -= 0.12; pd.normalize();
          const pl = (terminal ? 0.13 : 0.11 + r() * 0.06) * (1 - 0.3 * f);
          const pe = node.clone().addScaledVector(pd, pl);
          ribbon(g, [node, node.clone().lerp(pe, 0.5).add(V(0, -pl * 0.06, 0)), pe], 0.0022, 0.0012, V(0, 1, 0), rach, [0.85, 0.82, 0.62], W);
          const pside = pd.clone().cross(V(0, 1, 0)).normalize();
          const nlf = 2 + Math.floor(r() * 2);
          for (let m = 0; m < nlf; m++) {   // leaflet pairs along the pinna
            const g2 = 0.35 + 0.5 * (m / Math.max(1, nlf));
            const lp = node.clone().lerp(pe, g2);
            for (const s2 of [-1, 1]) {
              const ld = pd.clone().multiplyScalar(0.45).addScaledVector(pside, s2 * 0.9).normalize();
              leaflet(lp, ld, upv, 0.05 + r() * 0.03, vkLeaf, ao * (0.95 + r() * 0.1));
            }
          }
          leaflet(pe, pd, upv, 0.06 + r() * 0.03, vkLeaf, ao);   // terminal leaflet
        }
      }
    }
    if (r() < (P.berryP ?? 0.35)) { // hanging berry panicle (two crossed cards)
      const az2 = r() * 6.28;
      for (let q = 0; q < 2; q++) {
        const dd = dirYawElev(az2, -0.9); const upv = V(Math.cos(az2 + Math.PI / 2 + q * Math.PI / 2), 0, Math.sin(az2 + Math.PI / 2 + q * Math.PI / 2));
        leafStrip(g, { base: top.clone().add(V(0, 0.02, 0)), dir: dd, up: upv, len: 0.2, wid: 0.18, segs: 2, cols: 2, bend: 0.3, rect: A.r.berries, tint: [1, 1, 1], bentDir: V(0, 1, 0), bent: 0.4, wfn: W });
      }
    }
  }
  return g;
}

/** 十大功劳 mahonia with TRUE pinnate leaves: stiff stems, leaves crowded toward the stem tops, each a ribbon rachis with
 *  4-6 opposite pairs of spiny, slightly cupped leaflets + a terminal one; a few bronzed old leaflets low down. */
function mahoniaTrueTpl(r, A, P) {
  const g = new Geo(); const H = P.h; const W = wfnH(H, 0.3);
  const rach = A.r.stemGreen;
  for (let i = 0; i < P.stems; i++) {
    const a = r() * 6.28, d = r() * 0.1, hh = H * (0.65 + r() * 0.4);
    const b = V(Math.cos(a) * d, -0.03, Math.sin(a) * d), top = V(b.x + Math.cos(a) * 0.08, hh, b.z + Math.sin(a) * 0.08);
    tube(g, { pts: [b, b.clone().lerp(top, 0.5), top], radii: [0.013, 0.01, 0.007], sides: 4, rect: A.r.bark, wfn: W });
    const nl = 6 + Math.floor(r() * 5); let az = r() * 6.28;
    for (let k = 0; k < nl; k++) {
      const t = 0.45 + 0.55 * Math.pow(k / Math.max(1, nl - 1), 0.7);
      const p = b.clone().lerp(top, t); az += 2.3 + (r() - 0.5) * 0.6;
      const el = 0.12 + r() * 0.4 + (t > 0.9 ? 0.4 : 0);
      const dir0 = dirYawElev(az, el), Lr = 0.28 + r() * 0.14;
      const R = []; for (let q = 0; q <= 4; q++) { const f = q / 4; R.push(p.clone().addScaledVector(dir0, Lr * f).add(V(0, -Lr * 0.18 * f * f, 0))); }
      ribbon(g, R, 0.005, 0.0025, V(0, 1, 0), rach, [0.75, 0.75, 0.6], W);
      const side = V(-Math.sin(az), 0, Math.cos(az));
      const ao = (0.66 + 0.34 * t) * (0.92 + r() * 0.12);
      const old = t < 0.6 && r() < 0.18;
      const pairs = 4 + Math.floor(r() * 3);
      for (let q = 0; q <= pairs; q++) {
        const terminal = q === pairs, f = terminal ? 1 : 0.18 + 0.78 * (q / pairs);
        const fi = Math.min(3, Math.floor(f * 4)), fr = f * 4 - fi;
        const node = R[fi].clone().lerp(R[Math.min(4, fi + 1)], fr);
        const along = R[Math.min(4, fi + 1)].clone().sub(R[fi]).normalize();
        for (const sg of terminal ? [0] : [-1, 1]) {
          const ld = terminal ? along.clone() : along.clone().multiplyScalar(0.35).addScaledVector(side, sg).normalize();
          const L = (0.065 + r() * 0.03) * (terminal ? 1.1 : 0.85 + 0.3 * f);
          const ph = r();
          const vk = old && r() < 0.6 ? 1 : 0;
          const info = trueLeaf(g, { base: node, dir: ld, up: V(0, 1, 0).addScaledVector(dir0, -0.2).normalize(), len: L, wid: L * 0.62, rect: A.r.mahLeaflet[vk],
            shape: (tt) => Math.max(0.14, 0.9 * Math.pow(Math.sin(Math.PI * Math.pow(clamp(tt, 0.01, 0.99), 0.62)), 0.8)),
            segs: P.lod ? 2 : 3, cols: P.lod ? 3 : 5, fold: 0.18 + r() * 0.12, curl: -0.15 + r() * 0.15, bend: 0.08 + r() * 0.15, twist: (r() - 0.5) * 0.3, wave: P.lod ? 0 : 0.002, petLen: 0,
            tint: leafTint(r, ao), wfn: W, phase: ph });
          if (!P.lod) tipDrop(g, r, info, node, ph, W(info.tip), 0.08);
        }
      }
    }
  }
  return g;
}

function flower(g, r, p, n, rect, petals, size, tint, H, cup = 0.6) {
  let s = perp(n); const a0 = r() * 6.28;
  for (let k = 0; k < petals; k++) {
    const d = s.clone(); rotAxis(d, n, a0 + (k / petals) * Math.PI * 2);
    d.addScaledVector(n, cup * 0.6).normalize();
    leafStrip(g, { base: p, dir: d, up: n, len: size, wid: size * 0.62, segs: 2, cols: 2, bend: -cup * 0.6, rect, tint, bentDir: n, bent: 0.5, wfn: wfnH(H, 0.25) });
  }
}

function nandinaTpl(r, A, P) {
  const g = new Geo(); const H = P.h;
  const canes = P.canes;
  for (let i = 0; i < canes; i++) {
    const a = r() * 6.28, d = r() * 0.12;
    const hh = H * (0.6 + r() * 0.45), lean = 0.05 + r() * 0.12;
    const b = V(Math.cos(a) * d, -0.03, Math.sin(a) * d);
    const top = V(b.x + Math.cos(a) * hh * lean, hh, b.z + Math.sin(a) * hh * lean);
    const mid = b.clone().lerp(top, 0.5).add(V((r() - 0.5) * 0.04, 0, (r() - 0.5) * 0.04));
    tube(g, { pts: [b, mid, top], radii: [0.009, 0.007, 0.004], sides: 4, rect: A.r.bark, tint: [1.05, 0.95, 0.85], wfn: wfnH(H) });
    // tiers of compound leaves
    const nl = 6 + Math.floor(r() * 4);
    let az = r() * 6.28;
    for (let k = 0; k < nl; k++) {
      const t = 0.4 + 0.6 * (k / Math.max(1, nl - 1));
      const p = b.clone().lerp(top, t);
      az += 2.4 + (r() - 0.5) * 0.5;
      const red = r() < (P.redP ?? 0.2) * (0.5 + t);
      const dir = dirYawElev(az, 0.25 + r() * 0.35 + (k === nl - 1 ? 0.5 : 0));
      const len = 0.38 + r() * 0.18;
      leafStrip(g, { base: p, dir, up: V(0, 1, 0).addScaledVector(dir, -0.2).normalize(), len, wid: len * 0.95, segs: 2, cols: 3, fold: 0.18, bend: 0.5 + r() * 0.4, twist: (r() - 0.5) * 0.5, rect: red ? A.r.nandinaRed : A.r.nandina, tint: [0.95 + r() * 0.1, 0.95 + r() * 0.1, 0.95], bentDir: V(Math.cos(az), 1.2, Math.sin(az)).normalize(), bent: 0.5, wfn: wfnH(H, 0.3) });
    }
    if (r() < (P.berryP ?? 0.35)) { // hanging berry panicle (two crossed cards)
      const az2 = r() * 6.28;
      for (let q = 0; q < 2; q++) {
        const dd = dirYawElev(az2, -0.9); const upv = V(Math.cos(az2 + Math.PI / 2 + q * Math.PI / 2), 0, Math.sin(az2 + Math.PI / 2 + q * Math.PI / 2));
        leafStrip(g, { base: top.clone().add(V(0, 0.02, 0)), dir: dd, up: upv, len: 0.2, wid: 0.18, segs: 2, cols: 2, bend: 0.3, rect: A.r.berries, tint: [1, 1, 1], bentDir: V(0, 1, 0), bent: 0.4, wfn: wfnH(H, 0.3) });
      }
    }
  }
  return g;
}

function mahoniaTpl(r, A, P) {
  const g = new Geo(); const H = P.h;
  for (let i = 0; i < P.stems; i++) {
    const a = r() * 6.28, d = r() * 0.1, hh = H * (0.65 + r() * 0.4);
    const b = V(Math.cos(a) * d, -0.03, Math.sin(a) * d), top = V(b.x + Math.cos(a) * 0.08, hh, b.z + Math.sin(a) * 0.08);
    tube(g, { pts: [b, b.clone().lerp(top, 0.5), top], radii: [0.012, 0.01, 0.007], sides: 4, rect: A.r.bark, wfn: wfnH(H) });
    const nl = 6 + Math.floor(r() * 5); let az = r() * 6.28;
    for (let k = 0; k < nl; k++) {
      const t = 0.4 + 0.6 * Math.pow(k / Math.max(1, nl - 1), 0.7);
      const p = b.clone().lerp(top, t); az += 2.3 + (r() - 0.5) * 0.6;
      const dir = dirYawElev(az, 0.15 + r() * 0.5 + (t > 0.9 ? 0.4 : 0)); const len = 0.3 + r() * 0.12;
      leafStrip(g, { base: p, dir, up: V(0, 1, 0), len, wid: len * 0.9, segs: 2, cols: 3, fold: 0.25, bend: 0.5 + r() * 0.5, rect: A.r.mahonia, tint: [0.95 + r() * 0.1, 0.95 + r() * 0.1, 0.95], bentDir: V(Math.cos(az), 1.2, Math.sin(az)).normalize(), bent: 0.5, wfn: wfnH(H, 0.3) });
    }
  }
  return g;
}

/** Palmate disc leaf (fatsia): centre = petiole insertion, rect planar. */
function discLeaf(g, r, c, n, side, R, rect, tint, cup, droop, wfn) {
  const rings = 3, segs = 14;
  const s = side.clone().normalize(), t = n.clone().cross(s).normalize();
  const base = g.count;
  const uc = (rect[0] + rect[2]) / 2, vc = (rect[1] + rect[3]) / 2, uh = (rect[2] - rect[0]) / 2, vh = (rect[3] - rect[1]) / 2;
  for (let i = 0; i <= rings; i++) {
    const rho = i / rings;
    for (let j = 0; j <= segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      const x = Math.sin(a) * rho, y = -Math.cos(a) * rho;         // y<0 toward petiole (tile top)
      const z = cup * rho * rho - droop * Math.max(0, -y * 0.2 + rho * 0.8) * rho * rho + 0.015 * Math.sin(a * 7) * rho;
      const p = c.clone().addScaledVector(s, x * R).addScaledVector(t, -y * R).addScaledVector(n, z * R);
      const dz = 2 * (cup - droop * 0.8) * rho;
      const nn = n.clone().addScaledVector(s, -x * dz * 0.6).addScaledVector(t, y * dz * 0.6).normalize();
      g.vert(p.x, p.y, p.z, nn.x, nn.y, nn.z, uc + x * uh, vc + y * vh, tint[0], tint[1], tint[2], wfn(p));
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) {
    const a = base + i * (segs + 1) + j, b = a + 1, cc = a + segs + 2, d = a + segs + 1;
    g.quad(a, b, cc, d);   // CCW seen from +n
  }
}

function fatsiaTpl(r, A, P) {
  const g = new Geo(); const H = P.h;
  for (let i = 0; i < P.stems; i++) {
    const a = r() * 6.28, d = 0.05 + r() * 0.12, hh = H * (0.55 + r() * 0.45);
    const b = V(Math.cos(a) * d * 0.3, -0.03, Math.sin(a) * d * 0.3), top = V(Math.cos(a) * d * 1.6, hh, Math.sin(a) * d * 1.6);
    tube(g, { pts: [b, b.clone().lerp(top, 0.5).add(V(0.02, 0, 0)), top], radii: [0.022, 0.017, 0.012], sides: 5, rect: A.r.stemGreen, tint: [0.85, 0.85, 0.8], wfn: wfnH(H) });
    const nl = 9 + Math.floor(r() * 5); let az = r() * 6.28;
    for (let k = 0; k < nl; k++) {
      az += 2.39 + (r() - 0.5) * 0.4;
      const tier = k / nl;                                         // 0 = crown .. 1 = low on the stem
      const node = top.clone().lerp(b, Math.min(0.75, tier * 0.85));
      const el = lerp(0.3 + r() * 0.7, -0.1 + r() * 0.35, tier), pl = (0.22 + r() * 0.18) * (1 + tier * 0.5);
      const pd = dirYawElev(az, el); const pe = node.clone().addScaledVector(pd, pl);
      tube(g, { pts: [node, node.clone().lerp(pe, 0.5).add(V(0, 0.02, 0)), pe], radii: [0.007, 0.006, 0.005], sides: 3, rect: A.r.stemGreen, wfn: wfnH(H, 0.3) });
      // blade roughly horizontal, tilted toward its petiole direction
      const n = V(0, 1, 0).addScaledVector(V(Math.cos(az), 0, Math.sin(az)), 0.35 + r() * 0.3).normalize();
      const side = V(-Math.sin(az), 0, Math.cos(az));
      const R = 0.15 + r() * 0.07;
      const c = pe.clone().addScaledVector(V(Math.cos(az), 0, Math.sin(az)), R * 0.15);
      g.leaf = [1 + hp(c, n) * 0.999, 0, pe.clone()];   // r3b: the whole palmate blade flutters about its petiole
      discLeaf(g, r, c, n, side, R, A.r.fatsia, [0.95 + r() * 0.1, 0.95 + r() * 0.1, 0.95], 0.05, 0.25 + r() * 0.25, wfnH(H, 0.3));
      g.leaf = null;
    }
  }
  return g;
}

function hydrangeaTpl(r, A, P) {
  const g = new Geo(); const H = P.h;
  const stems = P.stems;
  for (let i = 0; i < stems; i++) {
    // arching cane from the crown base out to the mound surface; bloom sits on the foliage
    const a = (i / stems) * 6.28 + r() * 0.5, out = Math.pow(r(), 0.7);
    const spread = P.w * (0.25 + 0.75 * out), hh = H * (1 - 0.45 * out * out) * (0.85 + r() * 0.2);
    const b = V(Math.cos(a) * 0.06, -0.03, Math.sin(a) * 0.06);
    const top = V(Math.cos(a) * spread, hh, Math.sin(a) * spread);
    const mid = V(Math.cos(a) * spread * 0.55, hh * 0.72, Math.sin(a) * spread * 0.55);
    tube(g, { pts: [b, mid, top], radii: [0.009, 0.007, 0.005], sides: 3, rect: A.r.stemGreen, tint: [0.9, 0.85, 0.75], wfn: wfnH(H) });
    const np = 5 + Math.floor(r() * 3);
    for (let k = 0; k < np; k++) {
      const t = 0.3 + 0.68 * (k / np);
      const p = t < 0.5 ? b.clone().lerp(mid, t * 2) : mid.clone().lerp(top, (t - 0.5) * 2);
      const az = a + (k % 2) * Math.PI / 2;
      for (const s of [-1, 1]) {
        const dir = dirYawElev(az + s * Math.PI / 2 + (r() - 0.5) * 0.7, -0.1 + r() * 0.45);
        const len = 0.14 + r() * 0.07;
        const ao = 0.7 + 0.3 * t;
        const tipP = leafStrip(g, { base: p, dir, up: V(0, 1, 0), len, wid: len * 0.64, segs: 2, cols: 3, fold: 0.28, bend: 0.5 + r() * 0.5, rect: A.r.hydLeaf[Math.floor(r() * 2)], tint: [ao * (0.78 + r() * 0.08), ao * (0.8 + r() * 0.08), ao * 0.8],   /* r5: wet-dark, not lime */ bentDir: V(Math.cos(a) * out, 1.2, Math.sin(a) * out).normalize(), bent: 0.35, wfn: wfnH(H, 0.3), leaf: hp(p, dir) });
        // r6 (a5-detail#22): pendant drops on ~30 % of the hanging leaf tips (hash, no rng draw: placement unchanged);
        // pushDrops thins them to ~10 % away from the paths (g.dropsNear)
        if (tipP && tipP.y < p.y - 0.01 && hp(tipP, null) < 0.3) { (g.drops || (g.drops = [])).push({ p: tipP.clone(), lever: tipP.distanceTo(p), phase: Math.min(0.999, Math.max(0, hp(p, dir))), w: wfnH(H, 0.3)(tipP) }); g.dropsNear = true; }
      }
    }
    if (r() < P.bloomP) {
      // r3 mophead: 25-50 single-floret cards on a flattened dome (height ~0.6 x width) with an irregular outline;
      // heads per plant mix blue-violet / pale blue / fading green and a few browned old heads
      const R = 0.07 + r() * 0.045;
      const c = top.clone().add(V(Math.cos(a) * R * 0.15, R * 0.1, Math.sin(a) * R * 0.15));
      const q = r();
      const pal = q < 0.14 ? 3 : q < 0.34 ? 2 : P.palette[Math.floor(r() * P.palette.length)];
      const ph1 = r() * 6.28, ph2 = r() * 6.28, lean = (r() - 0.5) * 0.3;
      const outline = (u) => 1 + 0.13 * Math.sin(2 * u + ph1) + 0.09 * Math.sin(3 * u + ph2);
      // r5 (art#22): the head is built of 5-8 floret CLUSTERS (cymes) — lumpy outline with dark gaps between them —
      // plus a dark inner filler layer, and a value gradient: lit pale crown -> deep shaded underside; a browned head
      // (pal 3) also has a few fresh / a fading-green head a few green florets
      const nc = 5 + Math.floor(r() * 4);
      const floret = (p, n, L, shade, pl) => {
        const d = perp(n); rotAxis(d, n, r() * 6.28);
        const rect = A.r.florets[pl][Math.floor(r() * 4)];
        leafStrip(g, { base: p.clone().addScaledVector(d, -L * 0.5), dir: d, up: n, len: L, wid: L, segs: 1, cols: 3, rect, tint: [shade, shade, shade * (pl === 3 ? 0.95 : 1)], bentDir: n, bent: 0.7, fold: -0.15, wfn: wfnH(H, 0.3) });
      };
      for (let k = 0; k < 7; k++) {   // inner filler: darker, smaller, sits inside the gaps
        const u = r() * 6.28, v = Math.acos(1 - r() * 1.1);
        const n = V(Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u));
        floret(c.clone().add(V(n.x * R * 0.62, n.y * R * 0.45, n.z * R * 0.62)), n, R * 0.42, 0.42 + 0.12 * r(), pal);
      }
      for (let q = 0; q < nc; q++) {
        // cluster centres stratified over the dome (golden angle), top to just below the equator
        const t = (q + 0.5) / nc, u = q * 2.39996 + r() * 0.5, v = Math.acos(1 - t * 1.2);
        const ro = outline(u) * (0.9 + r() * 0.15);
        const cn = V(Math.sin(v) * Math.cos(u) * ro, Math.cos(v) * 0.72, Math.sin(v) * Math.sin(u) * ro);
        const cc = c.clone().add(V(cn.x * R, (cn.y + lean * cn.x) * R, cn.z * R));
        const cr = R * (0.36 + r() * 0.14), nf = 7 + Math.floor(r() * 6);
        const clK = 0.88 + r() * 0.2;                                    // cluster-to-cluster value variation
        const pl = pal === 3 && r() < 0.2 ? P.palette[0] : pal !== 3 && r() < 0.06 ? 3 : pal;
        for (let k = 0; k < nf; k++) {
          const tt = (k + 0.5) / nf, uu = k * 2.39996 + r() * 0.5, vv = Math.acos(1 - tt * 1.3);
          // local frame on the cluster: its own small dome around the cluster normal
          const cnn = V(cn.x, cn.y / 0.72 * 0.85 + 0.15, cn.z).normalize();
          const t1 = perp(cnn), t2 = cnn.clone().cross(t1);
          const ln = cnn.clone().multiplyScalar(Math.cos(vv)).addScaledVector(t1, Math.sin(vv) * Math.cos(uu)).addScaledVector(t2, Math.sin(vv) * Math.sin(uu)).normalize();
          const p = cc.clone().addScaledVector(ln, cr * 0.75);
          const n = ln.clone().lerp(cnn, 0.4).normalize();
          const L = R * (0.42 + r() * 0.14);
          // value gradient: up-facing lit crown, shaded flanks / underside, cluster centres slightly paler
          const shade = (0.5 + 0.5 * smoothstep(-0.4, 0.9, n.y)) * clK * (0.92 + 0.12 * (1 - tt)) * (0.92 + r() * 0.1);
          floret(p, n, L, shade, pl);
        }
      }
    }
  }
  return g;
}

function gardeniaTpl(r, A, P) {
  const g = new Geo(); const H = P.h;
  const rx = P.w, rz = P.w * (0.85 + r() * 0.3), ry = H * 0.6, cy = H * 0.42;
  for (let i = 0; i < 5; i++) { const a = r() * 6.28; tube(g, { pts: [V(0, -0.02, 0), V(Math.cos(a) * rx * 0.25, H * 0.3, Math.sin(a) * rx * 0.25), V(Math.cos(a) * rx * 0.6, H * 0.55, Math.sin(a) * rx * 0.6)], radii: [0.012, 0.008, 0.005], sides: 3, rect: A.r.bark, wfn: wfnH(H) }); }
  const n = P.cards; const crown = lobedCrown(r, P.w, H * 0.85, P.lobes || 2, 1.5, 0.18);
  for (let i = 0; i < n; i++) {
    const deep = r() < 0.25;
    const { p, n: nn } = crown(deep ? 0.72 : 1);
    const ao = (deep ? 0.55 : 0.66 + 0.34 * clamp(p.y / H, 0, 1)) * (0.9 + r() * 0.15);
    cardOnCrown(g, r, p, nn, A.r.gardSpray[Math.floor(r() * 2)], 0.2 + r() * 0.08, 0.1 + r() * 0.04, ao, [1, 1, 1], H, { outward: 0.5, bend: 0.5 });
  }
  const nfl = P.flowers;
  for (let i = 0; i < nfl; i++) {
    const { p, n: nn } = crown(0.98);
    const old = r() < 0.25;
    if (r() < 0.25) { // bud: small twisted cone
      const d = nn.clone().add(V(0, 0.6, 0)).normalize();
      leafStrip(g, { base: p, dir: d, up: perp(d), len: 0.045, wid: 0.018, segs: 2, cols: 3, fold: 1.2, twist: 1.2, rect: A.r.bud, tint: [1, 1, 1], wfn: wfnH(H, 0.25) });
      continue;
    }
    flower(g, r, p, nn.clone().add(V(0, 0.5, 0)).normalize(), old ? A.r.petalOld : A.r.petal, 6, 0.04 + r() * 0.012, [1.05, 1.05, 1.05], H, 0.35);
    flower(g, r, p.clone().addScaledVector(nn, 0.006), nn.clone().add(V(0, 0.5, 0)).normalize(), old ? A.r.petalOld : A.r.petal, 5, 0.026, [1.05, 1.05, 1.05], H, 0.8);
  }
  return g;
}

function aucubaTpl(r, A, P) {
  const g = new Geo(); const H = P.h;
  for (let i = 0; i < P.stems; i++) {
    const a = r() * 6.28, sp = 0.1 + r() * 0.25, hh = H * (0.6 + r() * 0.45);
    const b = V(0, -0.03, 0), top = V(Math.cos(a) * sp, hh, Math.sin(a) * sp);
    tube(g, { pts: [b, b.clone().lerp(top, 0.5), top], radii: [0.014, 0.011, 0.008], sides: 4, rect: A.r.stemGreen, wfn: wfnH(H) });
    for (let tier = 0; tier < 3; tier++) {
      const p = b.clone().lerp(top, 0.55 + tier * 0.22); const nl = 5 + Math.floor(r() * 3); const a0 = r() * 6.28;
      for (let k = 0; k < nl; k++) {
        const az = a0 + (k / nl) * 6.28, dir = dirYawElev(az, 0.35 + r() * 0.4 - tier * 0.05), len = 0.14 + r() * 0.06;
        leafStrip(g, { base: p, dir, up: V(0, 1, 0), len, wid: len * 0.48, segs: 2, cols: 3, fold: 0.25, bend: 0.4 + r() * 0.4, rect: A.r.aucuba[Math.floor(r() * 2)], tint: [0.95 + r() * 0.1, 0.95 + r() * 0.1, 0.95], bentDir: V(Math.cos(az), 1.4, Math.sin(az)).normalize(), bent: 0.2, wfn: wfnH(H, 0.3), leaf: hp(p, dir) });
      }
    }
  }
  return g;
}

function hostaTpl(r, A, P) {
  const g = new Geo(); const H = 0.45;
  const nl = 9 + Math.floor(r() * 6); const a0 = r() * 6.28;
  for (let k = 0; k < nl; k++) {
    const az = a0 + (k / nl) * 6.28 + (r() - 0.5) * 0.4;
    const el = 0.55 + r() * 0.5, pl = 0.12 + r() * 0.1;
    const pd = dirYawElev(az, el), pe = V(0, 0, 0).addScaledVector(pd, pl);
    tube(g, { pts: [V(0, -0.02, 0), pe], radii: [0.006, 0.005], sides: 3, rect: A.r.stemGreen, tint: [1.2, 1.25, 1.0], wfn: wfnH(H, 0.2) });
    const len = 0.18 + r() * 0.08;
    // r3b: true blade (5 columns: midrib fold + rolled, rippled margin); same rng draws as the old strip (bend, rect, tint)
    const hb = 0.8 + r() * 0.5, hr = A.r.hosta[Math.floor(r() * 2)], ht = [0.52 + r() * 0.08, 0.57 + r() * 0.08, 0.54], hq = hp(pe);   // r5: wet-dark, not lime
    const info = trueLeaf(g, { base: pe, dir: dirYawElev(az, el * 0.4), up: V(0, 1, 0), len, wid: len * 0.75, rect: hr, segs: 5, cols: 5,
      shape: (t) => Math.max(0.15, 0.97 * Math.pow(Math.sin(Math.PI * Math.pow(clamp(t, 0.01, 0.99), 0.55)), 0.6)),
      fold: 0.22 + 0.1 * hq, curl: 0.15 + 0.2 * hq, wave: 0.004, bend: hb, bendPow: 1.3, twist: (hq - 0.5) * 0.4, petLen: 0,
      tint: ht, wfn: wfnH(H, 0.2), phase: hq, bentDir: V(Math.cos(az), 1.4, Math.sin(az)).normalize(), bent: 0.12 });
    // r5 (detail#14): rain drops hanging from the drip tips of the arching blades
    if (info && P.rd) tipDrop(g, P.rd, info, pe, hq, wfnH(H, 0.2)(info.tip), 0.45);   // own stream: placement unchanged
  }
  return g;
}

/** 箬竹 thicket patch (bamboo atlas): thin canes each with 2-4 broad arching leaves. */
function ruoPatchTpl(r, B, P) {
  const g = new Geo(); const H = P.h;
  const n = P.canes; const R = P.r;
  const ruo = B.ruo; const caneRect = [ruo[0][0] + (ruo[0][2] - ruo[0][0]) * 0.45, ruo[0][1] + 0.1 * (ruo[0][3] - ruo[0][1]), ruo[0][0] + (ruo[0][2] - ruo[0][0]) * 0.55, ruo[0][1] + 0.6 * (ruo[0][3] - ruo[0][1])];
  for (let i = 0; i < n; i++) {
    const a = r() * 6.28, d = Math.sqrt(r()) * R;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    const edge = d / R;
    const hh = H * (1 - 0.45 * edge * edge) * (0.7 + r() * 0.4);
    const lean = 0.08 + 0.25 * edge;
    const top = V(x + Math.cos(a) * hh * lean, hh, z + Math.sin(a) * hh * lean);
    tube(g, { pts: [V(x, -0.03, z), V(x, 0, z).lerp(top, 0.5), top], radii: [0.004, 0.0035, 0.002], sides: 3, rect: caneRect, tint: [0.8, 0.85, 0.7], wfn: (p) => 0.12 * Math.pow(clamp(p.y / H, 0, 1), 2) });
    const nl = 4 + Math.floor(r() * 4); const az0 = r() * 6.28;
    for (let k = 0; k < nl; k++) {
      const az = az0 + k * 2.4 + (r() - 0.5) * 0.6;
      const t = 1 - (k / nl) * 0.6, lp = V(x, 0, z).lerp(top, t);
      const len = 0.24 + r() * 0.14, el = -0.05 + r() * 0.45;
      const ao = (0.62 + 0.38 * (lp.y / H)) * (0.9 + 0.1 * t);
      leafStrip(g, { base: lp, dir: dirYawElev(az, el), up: V(0, 1, 0), len, wid: len * 0.25, segs: 2, cols: 3, fold: 0.28, bend: 0.8 + r() * 0.7, bendPow: 1.3, twist: (r() - 0.5) * 0.5, rect: ruo[Math.floor(r() * 3)], tint: [ao * (0.95 + r() * 0.1), ao * (0.95 + r() * 0.1), ao * 0.95], bentDir: V(0, 1, 0), bent: 0.3, wfn: (p) => 0.14 * Math.pow(clamp(p.y / H, 0, 1.3), 2) + 0.02, leaf: hp(lp, V(az, el, k)) });
    }
  }
  return g;
}

// ============================================================================ 蜡梅 wintersweet (summer foliage)
function wintersweetTpl(r, A, P) {
  const g = new Geo(); const H = P.h;
  const stems = P.stems;
  for (let i = 0; i < stems; i++) {
    const a = (i / stems) * 6.28 + (r() - 0.5) * 0.8, out = 0.15 + r() * 0.85;
    const hh = H * (0.6 + 0.45 * r()) * (1 - 0.25 * out);
    const b = V(Math.cos(a) * 0.05, -0.03, Math.sin(a) * 0.05);
    const top = V(Math.cos(a) * (0.25 + out * 0.6) * H * 0.35, hh, Math.sin(a) * (0.25 + out * 0.6) * H * 0.35);
    const mid = b.clone().lerp(top, 0.5).add(V(Math.cos(a) * 0.08, 0.05, Math.sin(a) * 0.08));
    const tipDroop = top.clone().add(V(Math.cos(a) * 0.18, -0.12 * out, Math.sin(a) * 0.18));
    const pts = spline3([b, mid, top, tipDroop], 3);
    tube(g, { pts, radii: pts.map((_, k) => lerp(0.016, 0.003, k / (pts.length - 1))), sides: 5, rect: A.r.bark, tint: [0.85, 0.82, 0.78], wfn: wfnH(H, 0.9) });
    // opposite leaf pairs on short side twigs along the upper 2/3
    for (let k = Math.floor(pts.length * 0.35); k < pts.length; k++) {
      const p = pts[k], t = k / (pts.length - 1);
      const T = pts[Math.min(pts.length - 1, k + 1)].clone().sub(pts[Math.max(0, k - 1)]).normalize();
      const side = perp(T); rotAxis(side, T, k * 1.5708 + r() * 0.3);    // decussate
      for (const sgn of [-1, 1]) {
        const dir = side.clone().multiplyScalar(sgn).addScaledVector(T, 0.45).add(V(0, -0.15, 0)).normalize();
        const len = (0.1 + r() * 0.06) * (1.1 - 0.3 * t);
        const ao = 0.7 + 0.3 * t;
        leafStrip(g, { base: p, dir, up: V(0, 1, 0).addScaledVector(dir, -0.3).normalize(), len, wid: len * 0.45, segs: 2, cols: 3, fold: 0.22, bend: 0.4 + r() * 0.4, twist: (r() - 0.5) * 0.5, rect: A.r.lamei[Math.floor(r() * 2)], tint: [ao * (0.95 + r() * 0.1), ao * (0.95 + r() * 0.1), ao * 0.92], bentDir: V(0, 1, 0).add(dir).normalize(), bent: 0.2, wfn: wfnH(H, 0.35), leaf: hp(p, dir) });
      }
    }
  }
  return g;
}

// ============================================================================ placement
export async function buildShrubs(ctx, root, S) {
  const { layout } = ctx;
  const r = S.rand('shrubs');
  const A = paintShrubAtlas(ctx.renderer, S.rand('paintShrubAtlas'));
  await (S.yield ? S.yield() : null);
  S.atlases = S.atlases || {}; S.atlases.shrubs = A;
  const mat = plantMaterial(ctx, {
    name: 'shrubs', map: A.map, normalMap: A.normalMap, normalScale: 0.35, roughness: 0.58, specular: 0.5, wet: 0.6,
    bent: 1, under: [1.04, 1.08, 0.96], transl: 0.38, translTint: [1.0, 1.06, 0.72], clearcoat: 0.3, ccRough: 0.22, ccNormalScale: 0.6, alphaTest: 0.42,
    wind: { amp: 0.12, flutter: 0.018, freq: 0.9 },
  });
  const G0 = new Geo();
  S.bakes.push({ name: 'shrubs', geo: G0, mat, opts: {} });
  // r3b: TRUE-LEAF shrubs near the visitor paths (LOD by placement: card crowns stay on the hill / far beds).
  // Same atlas + program as the cards; real sheet normals (no bent volume normals) so the SSS sheet path and the
  // under-side tint act per leaf. Stronger per-leaf flutter, slightly glossier wet film.
  const leafMat = plantMaterial(ctx, {
    name: 'shrubLeaves', map: A.map, normalMap: A.normalMap, normalScale: 0.4, roughness: 0.6, specular: 0.4, wet: 0.65,
    bent: 0, under: [1.08, 1.1, 0.98], transl: 0.36, translTint: [1.0, 1.06, 0.72], clearcoat: 0.34, ccRough: 0.27, ccNormalScale: 0.6, alphaTest: 0.42,
    roughMin: 0.4, specOcc: 0.85, wetDark: 0.2,     // r5 (detail#24): a visible wet film in rain (clearcoat follows wetness); ccRough 0.27: no hot sky spots on cupped fatsia
    wind: { amp: 0.12, flutter: 0.018, freq: 0.9, branch: 0.03, leaf: 0.3, leafFreq: 8.0 },
  });
  // r6: every leafy crown is modelled leaves now (millions of vertices): typed-array bakes, one per garden quadrant
  // (frustum / shadow culling; the photo-mode diet scores them separately)
  const G1q = [0, 1, 2, 3].map(() => new GeoBig(1 << 18));
  for (const g of G1q) S.bakes.push({ name: 'shrubLeaves', geo: g, mat: leafMat, opts: { pointShadow: false } });   // fix2 (H1): no lamp cube shadows
  let G1 = G1q[0];
  const quad = (x, z) => { G1 = G1q[(x < 0 ? 0 : 1) + (z < 0 ? 0 : 2)]; return G1; };
  const nearPath = (x, z) => {
    for (const p of layout.PATHS) if (distToPolyline(x, z, p.pts) < 3.2 + p.width / 2) return true;
    for (const s of S.standpoints) if (Math.hypot(x - s[0], z - s[1]) < 3.5) return true;
    return false;
  };
  S.extraBeads = S.extraBeads || [];
  const _dv = new THREE.Vector3(), rd = S.rand('shrubDrops');
  /** carry a template's leaf-tip drops into the shared bead list (pendant riders: flutter with their leaf) */
  const pushDrops = (tplG, M, x, z) => {
    if (!tplG.drops) return;
    const sc = Math.cbrt(Math.abs(M.determinant()));
    const thin = tplG.dropsNear && !nearPath(x, z);   // r6: shared (near + far) templates keep ~10 % away from the paths
    for (const d of tplG.drops) {
      if (thin && rd() > 0.33) continue;
      _dv.copy(d.p).applyMatrix4(M);
      // r6 (a5-detail#22): 2-4 mm drops (radius 1.1-1.9 mm; was 3.6-6.4 mm across)
      const br = (0.0011 + rd() * 0.0008) * Math.min(1.15, sc);
      S.extraBeads.push({ pos: [_dv.x, _dv.y - br * 0.95, _dv.z], scale: [br, br * 1.3, br], w: d.w, ph: G1.phase, lf: [2 + d.phase, d.lever * sc], low: true, src: leafMat });   // fix1: src = wind of the leaf it rides
    }
  };
  const B = S.bamboo?.atlas, BG = S.bamboo?.leafG;
  const T = {
    azalea: [azaleaTpl(r, A, { w: 0.55, h: 0.7, cards: 320, lobes: 3 }), azaleaTpl(r, A, { w: 0.4, h: 0.5, cards: 190, light: true, blooms: 3, lobes: 2 }), azaleaTpl(r, A, { w: 0.75, h: 0.85, cards: 460, blooms: 2, lobes: 4 }), azaleaTpl(r, A, { w: 0.6, h: 0.6, cards: 330, lobes: 3, light: true })],
    nandina: [nandinaTpl(r, A, { h: 1.3, canes: 9, redP: 0.08, berryP: 0.4 }), nandinaTpl(r, A, { h: 0.95, canes: 6, redP: 0.15, berryP: 0.5 }), nandinaTpl(r, A, { h: 1.6, canes: 12, redP: 0.1, berryP: 0.35 })],
    mahonia: [mahoniaTpl(r, A, { h: 1.1, stems: 6 }), mahoniaTpl(r, A, { h: 1.4, stems: 8 })],
    fatsia: [fatsiaTpl(r, A, { h: 1.4, stems: 3 }), fatsiaTpl(r, A, { h: 1.0, stems: 2 }), fatsiaTpl(r, A, { h: 1.7, stems: 4 })],
    hydrangea: [hydrangeaTpl(r, A, { h: 1.0, w: 0.65, stems: 22, bloomP: 0.32, palette: [0, 1, 1] }), hydrangeaTpl(r, A, { h: 0.85, w: 0.55, stems: 16, bloomP: 0.28, palette: [1, 1, 2] }), hydrangeaTpl(r, A, { h: 1.15, w: 0.75, stems: 26, bloomP: 0.22, palette: [0, 0, 1] })],
    gardenia: [gardeniaTpl(r, A, { h: 0.95, w: 0.5, flowers: 14, cards: 170, lobes: 2 }), gardeniaTpl(r, A, { h: 0.7, w: 0.4, flowers: 8, cards: 110, lobes: 2 })],
    aucuba: [aucubaTpl(r, A, { h: 1.25, stems: 6 }), aucubaTpl(r, A, { h: 1.0, stems: 5 })],
    hosta: [hostaTpl(r, A, { rd: S.rand('hostaDrops') }), hostaTpl(r, A, { rd: S.rand('hostaDrops2') })],
    lamei: [wintersweetTpl(r, A, { h: 2.1, stems: 7 }), wintersweetTpl(r, A, { h: 1.6, stems: 6 }), wintersweetTpl(r, A, { h: 2.5, stems: 9 })],
  };
  // r3b true-leaf twins of the card templates (same mound sizes) -> used within ~3 m of the paths / standpoints
  await (S.yield ? S.yield() : null);
  const rt = S.rand('shrubsTrue');   // own stream: the stage-A placement sequence (r) stays unchanged
  const TT = {
    azalea: [azaleaTrueTpl(rt, A, { w: 0.55, h: 0.7, tips: 430, lobes: 3 }), azaleaTrueTpl(rt, A, { w: 0.4, h: 0.5, tips: 250, blooms: 3, lobes: 2 }), azaleaTrueTpl(rt, A, { w: 0.75, h: 0.85, tips: 620, blooms: 2, lobes: 4 }), azaleaTrueTpl(rt, A, { w: 0.6, h: 0.6, tips: 450, lobes: 3 })],
    nandina: [nandinaTrueTpl(rt, A, { h: 1.3, canes: 9, redP: 0.08, berryP: 0.4 }), nandinaTrueTpl(rt, A, { h: 0.95, canes: 6, redP: 0.15, berryP: 0.5 }), nandinaTrueTpl(rt, A, { h: 1.6, canes: 12, redP: 0.1, berryP: 0.35 })],
    mahonia: [mahoniaTrueTpl(rt, A, { h: 1.1, stems: 6 }), mahoniaTrueTpl(rt, A, { h: 1.4, stems: 8 })],
    gardenia: [gardeniaTrueTpl(rt, A, { h: 0.95, w: 0.5, flowers: 14, tips: 140, lobes: 2 }), gardeniaTrueTpl(rt, A, { h: 0.7, w: 0.4, flowers: 8, tips: 95, lobes: 2 })],
  };
  const trueN = {}, farN = {};
  const jobs = [];   // r6: [template, matrix, tint, x, z, leaves] appended after placement, in yielded batches (11.9)
  await (S.yield ? S.yield() : null);
  // r6 far-LOD twins (own rng stream): same mound sizes, 5-vertex / 9-vertex leaves, no drops. ?plcards=1 = old cards
  const rf = S.rand('shrubsFar');
  const _plCards = ctx.params?.has?.('plcards') ? ctx.params.get('plcards') === '1' : !(ctx.quality?.trueLeaves ?? true);
  const TF = _plCards ? null : {
    azalea: [azaleaTrueTpl(rf, A, { w: 0.55, h: 0.7, tips: 430, lobes: 3, lod: 1 }), azaleaTrueTpl(rf, A, { w: 0.4, h: 0.5, tips: 250, blooms: 3, lobes: 2, lod: 1 }), azaleaTrueTpl(rf, A, { w: 0.75, h: 0.85, tips: 620, blooms: 2, lobes: 4, lod: 1 }), azaleaTrueTpl(rf, A, { w: 0.6, h: 0.6, tips: 450, lobes: 3, lod: 1 })],
    nandina: [nandinaTrueTpl(rf, A, { h: 1.3, canes: 9, redP: 0.08, berryP: 0.4, lod: 1 }), nandinaTrueTpl(rf, A, { h: 0.95, canes: 6, redP: 0.15, berryP: 0.5, lod: 1 }), nandinaTrueTpl(rf, A, { h: 1.6, canes: 12, redP: 0.1, berryP: 0.35, lod: 1 })],
    mahonia: [mahoniaTrueTpl(rf, A, { h: 1.1, stems: 6, lod: 1 }), mahoniaTrueTpl(rf, A, { h: 1.4, stems: 8, lod: 1 })],
    gardenia: [gardeniaTrueTpl(rf, A, { h: 0.95, w: 0.5, flowers: 14, tips: 140, lobes: 2, lod: 1 }), gardeniaTrueTpl(rf, A, { h: 0.7, w: 0.4, flowers: 8, tips: 95, lobes: 2, lod: 1 })],
  };
  // r3b: species built of single true leaves already (leafStrip / disc blades): sheet normals + per-leaf flutter
  const SHEET = new Set(['aucuba', 'hosta', 'lamei', 'fatsia']);
  const RT = B ? [ruoPatchTpl(r, B, { h: 0.9, canes: 46, r: 0.6 }), ruoPatchTpl(r, B, { h: 0.65, canes: 34, r: 0.5 })] : [];
  const RAD = { azalea: 0.6, nandina: 0.45, mahonia: 0.45, fatsia: 0.65, hydrangea: 0.6, gardenia: 0.5, aucuba: 0.55, hosta: 0.32, ruo: 0.6, lamei: 0.9 };
  const planters = layout.ROCKS.planters;
  const inPlanter = (x, z) => planters.find((p) => Math.hypot(x - p.pos[0], z - p.pos[1]) < p.radius - 0.15);
  await (S.yield ? S.yield() : null);
  const counts = {};
  /** try to plant one shrub; returns true on success. o.y: explicit base height (rock pocket), o.allow: overlap */
  const place = (sp, x, z, scale = 1, o = {}) => {
    const rad = RAD[sp] * scale;
    const pl = inPlanter(x, z);
    let y;
    if (o.y !== undefined) y = o.y;
    else if (pl) {
      if (Math.hypot(x - pl.pos[0], z - pl.pos[1]) > pl.radius - 0.2 - rad * 0.4) return false;
      y = pl.soilY - 0.02;
    } else {
      if (!S.clear(x, z, rad * 0.55)) return false;
      if (!S.soilFree(x, z, 0.12)) return false;
      for (let k = 0; k < 4; k++) { const a = k * 1.57 + 0.4; if (!S.soilFree(x + Math.cos(a) * rad * 0.45, z + Math.sin(a) * rad * 0.45, 0.2)) return false; }
      y = S.ground(x, z) - 0.03;
    }
    if (!S.occ.free(x, z, rad * 0.75, o.allow ?? 0.25)) return false;
    for (const s of S.standpoints) if (Math.hypot(x - s[0], z - s[1]) < rad + 0.3) return false;
    const tint = [0.9 + r() * 0.16, 0.9 + r() * 0.16, 0.88 + r() * 0.14];
    const M = placeMatrix(x, y, z, r() * 6.28, [scale * (0.85 + r() * 0.3), scale * (0.8 + r() * 0.4), scale * (0.85 + r() * 0.3)], [(r() - 0.5) * 0.1, (r() - 0.5) * 0.1]);
    const ti = sp === 'ruo' ? 0 : Math.floor(r() * T[sp].length);
    if (sp === 'ruo') { if (!RT.length || !BG) return false; BG.setPhase(x, z); BG.append(RT[Math.floor(r() * RT.length)], M, tint); }
    else if (SHEET.has(sp)) jobs.push([T[sp][ti], M.clone(), tint, x, z, true]);
    else if (TT[sp] && nearPath(x, z) && (ctx.params?.has?.('pltrue') ? ctx.params.get('pltrue') !== '0' : (ctx.quality?.trueLeaves ?? true))) {
      jobs.push([TT[sp][Math.min(ti, TT[sp].length - 1)], M.clone(), tint, x, z, true]);
      trueN[sp] = (trueN[sp] || 0) + 1;
    } else if (TF && TF[sp]) {          // r6: far crowns = the same modelled shrubs at the far leaf LOD (no cards)
      jobs.push([TF[sp][Math.min(ti, TF[sp].length - 1)], M.clone(), tint, x, z, true]);
      farN[sp] = (farN[sp] || 0) + 1;
    } else { G0.setPhase(x, z); G0.append(T[sp][ti], M, tint); }
    S.occ.add(x, z, rad * 0.85, sp);
    (S.shrubBases || (S.shrubBases = [])).push([x, z, rad, sp, y + 0.03]);   // r3b: litter / fallen leaves under the canopy (ground.js)
    counts[sp] = (counts[sp] || 0) + 1;
    return true;
  };
  const drift = (sp, cx, cz, R, n, scale = 1, o = {}) => {
    let placed = 0;
    for (let t = 0; t < n * 12 && placed < n; t++) {
      const a = r() * 6.28, d = Math.sqrt(r()) * R;
      if (place(sp, cx + Math.cos(a) * d, cz + Math.sin(a) * d, scale * (0.8 + r() * 0.4), o)) placed++;
    }
    return placed;
  };
  S.shrubDrift = drift;

  // ---------------------------------------------------------------- composed drifts (art-directed)
  drift('azalea', -11.0, -5.1, 0.6, 2, 0.6); drift('nandina', -11.9, -6.2, 0.4, 1, 0.75);
  drift('hydrangea', -0.9, -11.2, 0.7, 2, 1.0); drift('fatsia', -0.8, -14.2, 0.6, 1, 1.0); drift('aucuba', -0.6, -16.4, 0.5, 1, 0.9);
  drift('hosta', -1.0, -12.8, 0.6, 3, 1.0);
  drift('fatsia', -10.6, -18.8, 0.5, 1, 1.1); drift('aucuba', -12.8, -18.9, 0.5, 1, 1.0); drift('fatsia', -6.6, -18.7, 0.4, 1, 0.9);
  drift('hosta', -9.5, -18.6, 0.6, 2); drift('hydrangea', -1.8, -18.9, 0.5, 1, 0.9);
  drift('nandina', -15.4, -14.6, 0.8, 3, 1.0); drift('gardenia', -15.3, -10.8, 0.5, 1, 0.9); drift('aucuba', -16.8, -16.5, 0.6, 1, 1.0);
  drift('ruo', -18.6, -15.8, 1.6, 3);
  drift('nandina', -19.6, -2.6, 0.6, 2, 0.9); drift('gardenia', -19.4, 0.9, 0.6, 1, 1.0); drift('hydrangea', -19.6, 4.4, 0.6, 1, 0.9);
  drift('azalea', -16.4, -1.8, 0.8, 2, 0.8);
  drift('nandina', 6.4, -20.6, 0.6, 2, 1.0); drift('gardenia', 11.3, -20.5, 0.5, 1, 1.0); drift('mahonia', 4.2, -20.9, 0.5, 1);
  drift('azalea', 3.6, -8.6, 0.8, 2, 0.8); drift('nandina', 2.6, -6.4, 0.5, 1, 0.9);
  // hill: 杜鹃 on the 假山 slopes, nandina by the pavilion stair, ruo on the north slope
  drift('azalea', 19.6, 3.2, 1.6, 5, 0.9); drift('azalea', 21.4, 9.5, 1.5, 5, 0.85); drift('azalea', 16.3, 12.0, 1.2, 4, 0.8);
  drift('nandina', 16.8, 5.2, 0.7, 2, 0.9); drift('ruo', 21.2, 5.6, 1.4, 4); drift('mahonia', 20.8, 11.8, 0.8, 2);
  drift('ruo', 22.8, 2.0, 1.4, 3); drift('azalea', 13.8, 9.6, 1.0, 3, 0.75); drift('lamei', 22.5, 12.6, 0.8, 1, 0.9);
  // r3: 留云亭 plinth — azalea / 南天竹 clumps tucked against the platform (stairs N and SW stay open),
  //     箬竹 thickets on the flanks and the cool north face, so the summit is 土石相间, not a bald mound
  { const P = layout.PAVILION, pc = P.center, pr = P.columnRadius + 1.05;
    for (const [a, sp, sc] of [[0.15, 'azalea', 0.75], [0.75, 'nandina', 0.8], [-0.5, 'azalea', 0.65], [1.5, 'azalea', 0.7], [-1.05, 'nandina', 0.75], [3.3, 'azalea', 0.6]]) {
      drift(sp, pc[0] + Math.cos(a) * pr, pc[1] + Math.sin(a) * pr, 0.35, 1, sc, { allow: 0.4 });
    }
    drift('ruo', 23.0, 7.2, 1.5, 5); drift('ruo', 21.6, 12.4, 1.3, 4); drift('ruo', 19.4, 2.6, 1.3, 4); drift('ruo', 13.3, 8.7, 0.8, 2);
    drift('azalea', 22.2, 4.6, 1.0, 3, 0.7); drift('nandina', 23.4, 10.2, 0.8, 2, 0.85); drift('mahonia', 15.0, 5.0, 0.6, 1, 0.9);
  }
  drift('nandina', 12.4, 20.9, 0.4, 1); drift('aucuba', 15.8, 20.8, 0.4, 1);
  // r3: 箬竹 understorey against the wall base inside the wall-backed bamboo groves (fills the blank wall foot)
  for (const [x, z, R, n] of [[-12.8, -20.95, 0.7, 2], [-9.6, -20.95, 0.7, 2], [-6.2, -20.95, 0.7, 2], [-3.0, -20.95, 0.6, 2],
    [-26.4, -20.9, 0.9, 2], [-23.4, -20.9, 0.8, 2], [-27.0, -18.0, 0.7, 1], [21.0, -20.9, 0.9, 2], [24.6, -20.9, 0.9, 2], [27.0, -16.0, 0.8, 2],
    [12.8, -20.9, 0.7, 2], [15.6, -20.9, 0.6, 1], [-27.0, 8.4, 0.8, 2]]) drift('ruo', x, z, R, n, 0.85, { allow: 0.65 });
  drift('ruo', -16.5, 20.6, 3.0, 6); drift('ruo', 26.6, 9.0, 3.0, 5); drift('ruo', -26.6, 15.5, 2.0, 4);
  drift('fatsia', -12.0, 18.4, 1.2, 2); drift('hosta', -11.0, 16.6, 1.0, 4);
  drift('hydrangea', 8.6, 15.6, 1.0, 2, 0.9); drift('ruo', 7.5, 19.8, 1.6, 3);
  // willow / inlet bank & the north-shore strip (was bare): low azalea + nandina, hydrangea under the willow
  drift('azalea', 10.4, -6.8, 1.0, 3, 0.75); drift('hydrangea', 8.2, -7.4, 0.8, 2, 0.9); drift('nandina', 11.8, -8.0, 0.6, 2, 0.9);
  drift('azalea', 6.6, -7.2, 0.9, 2, 0.7); drift('mahonia', 13.6, -10.0, 0.6, 1, 1.0);
  // NE open ground between the beds: evergreen understorey under the loquat / pomegranate, 箬竹 thickets
  drift('fatsia', 16.0, -12.0, 1.2, 3, 1.0); drift('aucuba', 17.4, -14.2, 1.0, 2, 1.0); drift('ruo', 15.2, -15.6, 1.6, 4);
  drift('azalea', 14.6, -9.6, 1.2, 4, 0.8); drift('nandina', 17.6, -10.2, 1.0, 3, 1.0); drift('hydrangea', 15.0, -13.4, 0.9, 2, 1.0);
  drift('ruo', 18.0, -7.4, 1.4, 3); drift('mahonia', 16.6, -16.4, 0.8, 2, 1.0); drift('lamei', 13.8, -16.8, 0.8, 1, 0.9);

  // ---------------------------------------------------------------- shrub beds: layered species drifts
  // per bed: [tall interior species], [low front species]; drifts from a per-bed noise field, tall to the interior
  const BEDS = [
    [['nandina', 'mahonia', 'nandina'], ['azalea', 'azalea', 'hosta']],
    [['hydrangea', 'fatsia', 'aucuba'], ['gardenia', 'hosta', 'ruo']],
    [['mahonia', 'nandina'], ['azalea', 'ruo']],
    [['fatsia', 'aucuba', 'hydrangea'], ['hosta', 'ruo']],
    [['lamei', 'nandina', 'mahonia'], ['azalea', 'azalea']],
    [['lamei', 'fatsia', 'mahonia', 'nandina'], ['azalea', 'ruo', 'azalea']],
    [['lamei', 'nandina', 'fatsia'], ['azalea', 'hydrangea']],
    [['mahonia', 'fatsia', 'nandina'], ['azalea', 'hosta']],
    [['hydrangea', 'gardenia'], ['azalea']],
  ];
  layout.PLANT_ZONES.shrubBeds.forEach((poly, bi) => {
    const [tall, low] = BEDS[bi % BEDS.length];
    const b = polyBounds(poly);
    const seed = bi * 7.31;
    const pts = scatter(r, [b[0] - 0.3, b[1] + 0.3, b[2] - 0.3, b[3] + 0.3], Math.round(polyArea(poly) * 1.6), (x, z) => {
      const inside = pointInPolygon(x, z, poly), de = distToPolygonEdge(x, z, poly);
      if (!inside && de > 0.35) return 0;
      return 0.55;
    }, 0.4);
    for (const [x, z] of pts) {
      const de = pointInPolygon(x, z, poly) ? distToPolygonEdge(x, z, poly) : -distToPolygonEdge(x, z, poly);
      const n = noise.noise2(x * 0.38 + seed, z * 0.38 - seed);
      const gap = noise.noise2(x * 0.6 - seed, z * 0.6 + 3.3);
      if (gap < -0.45) continue;                                   // glades of groundcover inside the bed
      const interior = de > 0.9 + 0.4 * n;
      const list = interior ? tall : low;
      const sp = list[Math.floor(clamp((n * 0.5 + 0.5) * list.length, 0, list.length - 0.001))];
      const sc = (interior ? 0.9 : 0.75) + r() * 0.35;
      place(sp, x + (r() - 0.5) * 0.2, z + (r() - 0.5) * 0.2, sc, { allow: 0.35 });
    }
  });

  // ---------------------------------------------------------------- planting around rock groups and in rockery crevices
  for (const [gx, gz] of layout.ROCKS.accentGroups) {
    let rk = 0;
    for (let t = 0; t < 80 && rk < 6; t++) {
      const a = r() * 6.28, d = 0.6 + r() * 1.6, x = gx + Math.cos(a) * d, z = gz + Math.sin(a) * d;
      if (S.rockTop(x, z) > 0.05) continue;
      // nestle against the stone: needs rock within 0.7 m
      let near = false; for (let q = 0; q < 6; q++) { const b2 = q * 1.047; if (S.rockTop(x + Math.cos(b2) * 0.6, z + Math.sin(b2) * 0.6) > 0.15) { near = true; break; } }
      if (!near && d > 1.0) continue;
      const q = r();
      if (place(q < 0.5 ? 'azalea' : q < 0.75 ? 'nandina' : q < 0.9 ? 'ruo' : 'mahonia', x, z, 0.6 + r() * 0.35, { allow: 0.35 })) rk++;
    }
  }
  // rockery crevices / ledges (hill, cliffs, inlet grotto): small azaleas & nandina rooted in rock pockets
  let crev = 0;
  if (S.rockHeightAt) {
    const zones = [[layout.HILL.center, 7.5], [layout.HILL.spur.center, 4.0], [[15.6, -6.5], 3.0], [[12.0, 4.0], 4.5]];
    for (const [[zx, zz], zr] of zones) {
      for (let t = 0; t < 260; t++) {
        const a = r() * 6.28, d = Math.sqrt(r()) * zr, x = zx + Math.cos(a) * d, z = zz + Math.sin(a) * d;
        const rk = S.rockTop(x, z); if (rk < 0.25 || S.structure(x, z)) continue;
        if (!S.clear(x, z, 0.2, { water: true })) continue;
        let higher = 0; for (let q = 0; q < 8; q++) { const b2 = q * 0.785; if (S.rockTop(x + Math.cos(b2) * 0.5, z + Math.sin(b2) * 0.5) > rk + 0.15) higher++; }
        const e = 0.08, sl = Math.hypot(S.rockTop(x + e, z) - S.rockTop(x - e, z), S.rockTop(x, z + e) - S.rockTop(x, z - e)) / (2 * e);
        if (higher < 3 || sl > 0.7) continue;
        if (place(r() < 0.7 ? 'azalea' : 'nandina', x, z, 0.45 + r() * 0.3, { y: S.gFast(x, z) + rk - 0.05, allow: 0.2 })) crev++;
      }
    }
  }
  let acc = 0;
  for (const [tg, M, tint, x, z] of jobs) {
    quad(x, z).setPhase(x, z); G1.append(tg, M, tint); pushDrops(tg, M, x, z);
    acc += tg.count; if (acc > 400000) { acc = 0; await (S.yield ? S.yield() : null); }
  }
  S.stats.shrubs = { ...counts, crevice: crev, trueLeaf: trueN, farLeaf: farN, leafVerts: G1q.map((g) => g.count) };
}
