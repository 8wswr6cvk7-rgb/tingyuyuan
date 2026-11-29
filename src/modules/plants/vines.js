// plants/vines.js — 爬山虎 Boston ivy fanning up the white walls (woody stems branching upward, shingled glossy
// leaves held off the wall on petioles, cover thinning toward the coping, lattice windows left open),
// an old 紫藤 wisteria with rope-twisted trunk strands draped over the inlet rock, hanging pinnate sprays,
// trailing whips and velvety pods; 薜荔 creeping fig mats on the pond-side cliff faces.
import * as THREE from 'three';
import { Geo, V, leafStrip, trueLeaf, tube, clamp, lerp, smoothstep, rotAxis, dirYawElev, perp, noise, spline3, distToPolyline } from './lib.js';
import { makeAtlas, paintLeaf, SHAPES, twig, rgb, jit, mixc, leafPath } from './tex.js';
import { plantMaterial } from './mat.js';

function inRect(c, h, x, y, w, hh, fn) {
  for (const g of [c, h]) { g.save(); g.beginPath(); g.rect(x, y, w, hh); g.clip(); }
  fn(); c.restore(); h.restore();
}
const dirAng = (dx, dy) => Math.atan2(-dx, dy);

// ============================================================================ painters
function paintIvy(c, h, x0, y0, S, r, o) {
  // 3-lobed Parthenocissus leaf, petiole insertion at the tile top-centre
  const cx = x0 + S / 2, top = y0 + S * 0.06, R = S * 0.46;
  const p = new Path2D(); const N = 200;
  for (let i = 0; i <= N; i++) {
    const a = -Math.PI + (i / N) * Math.PI * 2;   // around the base point
    const t = (a + Math.PI) / (Math.PI * 2);
    // three lobes centred at angles -0.75, 0, 0.75 (from +y), sinuses between; serrate
    const lob = (q) => Math.exp(-Math.pow((a - q) / 0.42, 2));
    let rr = R * (0.35 + 0.7 * Math.max(lob(0) * 1.0, lob(0.85) * 0.82, lob(-0.85) * 0.82));
    if (o.tri) rr = R * (0.3 + 0.72 * Math.max(Math.exp(-Math.pow(a / 0.3, 2)), Math.exp(-Math.pow((a - 1.0) / 0.3, 2)) * 0.8, Math.exp(-Math.pow((a + 1.0) / 0.3, 2)) * 0.8));
    rr *= 1 - 0.05 * (0.5 + 0.5 * Math.sin(t * 90));
    if (Math.abs(a) > 2.3) rr *= 0.25;                         // narrow at the base
    const x = cx + Math.sin(a) * rr, y = top + Math.cos(a) * rr * 0.95 + R * 0.08;
    if (i) p.lineTo(x, y); else p.moveTo(x, y);
  }
  p.closePath();
  const g = c.createRadialGradient(cx, top + R * 0.2, 0, cx, top + R * 0.4, R * 1.1);
  g.addColorStop(0, rgb(...mixc(o.c0, [200, 210, 140], 0.15))); g.addColorStop(0.5, rgb(...o.c0)); g.addColorStop(1, rgb(...o.c1));
  c.fillStyle = g; c.fill(p); h.fillStyle = 'rgb(150,150,150)'; h.fill(p);
  c.save(); c.clip(p); h.save(); h.clip(p);
  const veinAngles = o.tri ? [0, 1.0, -1.0] : [0, 0.85, -0.85];
  for (const va of veinAngles) {
    const ex = cx + Math.sin(va) * R, ey = top + R * 0.1 + Math.cos(va) * R;
    c.strokeStyle = rgb(...mixc(o.c0, [210, 220, 160], 0.4), 0.6); c.lineWidth = S * 0.012; c.beginPath(); c.moveTo(cx, top + R * 0.08); c.lineTo(ex, ey); c.stroke();
    h.strokeStyle = 'rgb(185,185,185)'; h.lineWidth = S * 0.014; h.beginPath(); h.moveTo(cx, top + R * 0.08); h.lineTo(ex, ey); h.stroke();
    for (let k = 1; k < 6; k++) {
      const t = k / 6, px = cx + Math.sin(va) * R * t, py = top + R * 0.1 + Math.cos(va) * R * t;
      for (const s of [-1, 1]) {
        const b = va + s * 0.8, l = R * 0.28 * (1 - t * 0.5);
        c.lineWidth = S * 0.005; c.beginPath(); c.moveTo(px, py); c.lineTo(px + Math.sin(b) * l, py + Math.cos(b) * l); c.stroke();
        h.lineWidth = S * 0.006; h.strokeStyle = 'rgba(128,128,128,1)'; h.beginPath(); h.moveTo(px, py); h.lineTo(px + Math.sin(b) * l, py + Math.cos(b) * l); h.stroke();
      }
    }
  }
  for (let i = 0; i < 25; i++) { const mx = cx + (r() - 0.5) * 2 * R, my = top + r() * R * 1.4, rr = S * (0.04 + r() * 0.1); const gg = c.createRadialGradient(mx, my, 0, mx, my, rr); gg.addColorStop(0, rgb(...(r() < 0.5 ? o.c1 : mixc(o.c0, [220, 220, 150], 0.3)), 0.15)); gg.addColorStop(1, rgb(0, 0, 0, 0)); c.fillStyle = gg; c.fillRect(mx - rr, my - rr, rr * 2, rr * 2); }
  if (o.blush) { const gg = c.createLinearGradient(0, top + R * 1.2, 0, top); gg.addColorStop(0, rgb(...o.blush, 0.65)); gg.addColorStop(1, rgb(...o.blush, 0)); c.fillStyle = gg; c.fillRect(x0, y0, S, S); }
  for (let i = 0; i < 14; i++) { const dx = cx + (r() - 0.5) * 1.4 * R, dy = top + R * (0.3 + r() * 0.9), dr = S * (0.01 + r() * 0.015); const gg = h.createRadialGradient(dx, dy, 0, dx, dy, dr); gg.addColorStop(0, 'rgb(255,255,255)'); gg.addColorStop(1, 'rgba(150,150,150,0)'); h.fillStyle = gg; h.beginPath(); h.arc(dx, dy, dr, 0, 6.3); h.fill(); }
  c.restore(); h.restore();
  c.strokeStyle = rgb(...o.c1, 0.6); c.lineWidth = 1.5; c.stroke(p);
  // petiole stub
  c.strokeStyle = rgb(...(o.pet || [110, 80, 50])); c.lineWidth = S * 0.02; c.beginPath(); c.moveTo(cx, y0); c.lineTo(cx, top + R * 0.1); c.stroke();
}

function paintWisteria(c, h, x0, y0, W, Hh, r) {
  const cx = x0 + W / 2, L = Hh * 0.95;
  const sway = (t) => Math.sin(t * 2.5) * W * 0.05;
  const rach = []; for (let i = 0; i <= 12; i++) { const t = i / 12; rach.push([cx + sway(t), y0 + 2 + L * t]); }
  twig(c, h, rach, 4, 1.6, [96, 100, 52]);
  const pairs = 5;
  for (let k = 0; k < pairs; k++) {
    const t = 0.16 + 0.76 * (k / (pairs - 0.5)), px = cx + sway(t), py = y0 + 2 + L * t;
    for (const s of [-1, 1]) {
      const a = Math.PI / 2 - s * (0.9 + r() * 0.25);
      paintLeaf(c, h, px, py, dirAng(Math.cos(a), Math.sin(a)), 1, {
        L: W * 0.38 * (1 - 0.15 * t), hw: SHAPES.ovate(W * 0.09), c0: jit([50, 82, 32], r, 8), c1: [58, 90, 36],
        mid: { w: 2, col: [140, 165, 100], a: 0.5, h: 165 }, veins: { n: 6, ang: 55, curve: 0.5, col: [120, 150, 80], w: 1, a: 0.3, h: 124 },
        mottle: { n: 4, a: 0.1 }, drops: { n: 1, r: 4 }, hgt: 150,
      }, r);
    }
  }
  paintLeaf(c, h, cx + sway(1), y0 + 2 + L, 0, 1, { L: W * 0.34, hw: SHAPES.ovate(W * 0.08), c0: [64, 98, 40], c1: [72, 106, 44], mid: { w: 2, col: [140, 165, 100], a: 0.5, h: 165 }, hgt: 150 }, r);
}

function paintPod(c, h, x0, y0, W, Hh, r) {
  const cx = x0 + W / 2;
  twig(c, h, [[cx, y0 + 2], [cx, y0 + Hh * 0.12]], 3, 3, [90, 90, 50]);
  paintLeaf(c, h, cx, y0 + Hh * 0.1, 0, 1, { L: Hh * 0.86, hw: (t) => W * 0.26 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.7)), 0.5) * (1 + 0.15 * Math.sin(t * 22)), c0: [112, 128, 76], c1: [100, 118, 66], edgeCol: [80, 92, 50], edgeW: 0.1, mottle: { n: 10, a: 0.15 }, hgt: 165 }, r);
  for (let i = 0; i < 400; i++) { c.fillStyle = rgb(190, 200, 170, 0.2); c.fillRect(cx + (r() - 0.5) * W * 0.4, y0 + Hh * (0.12 + r() * 0.8), 1, 1); }
}

function paintFig(c, h, x0, y0, S, r) {
  // creeping-fig mat: a few wiry stems and ~70 small cordate leaves overlapping in an irregular patch
  const cx = x0 + S / 2, cy = y0 + S / 2;
  for (let k = 0; k < 5; k++) {
    const a = r() * 6.28, l = S * (0.25 + r() * 0.2);
    twig(c, h, [[cx, cy], [cx + Math.cos(a) * l * 0.5 + (r() - 0.5) * 20, cy + Math.sin(a) * l * 0.5], [cx + Math.cos(a) * l, cy + Math.sin(a) * l]], 2.2, 1.2, [96, 76, 50]);
  }
  for (let i = 0; i < 72; i++) {
    const a = r() * 6.28, d = Math.pow(r(), 0.75) * S * 0.4;
    const px = cx + Math.cos(a) * d, py = cy + Math.sin(a) * d * 0.9;
    const ang = r() * 6.28, L = 26 + r() * 16;
    paintLeaf(c, h, px, py, ang, 1, { L, hw: (tt) => L * 0.42 * Math.pow(Math.sin(Math.PI * Math.pow(tt, 0.55)), 0.7), c0: jit([40, 66, 28], r, 7), c1: [48, 76, 32], mid: { w: 1.4, col: [100, 130, 72], a: 0.5, h: 162 }, hgt: 150, sheen: 0.05, steps: 16 }, r);
  }
}

function paintBark(c, h, x0, y0, W, Hh, r, base) {
  c.fillStyle = rgb(...base); c.fillRect(x0, y0, W, Hh);
  for (let i = 0; i < 700; i++) { // twisted fissures
    const x = x0 + r() * W, y = y0 + r() * Hh, l = 20 + r() * 120, k = (r() * 2 - 1) * 28;
    c.save(); c.translate(x, y); c.rotate(0.35); c.fillStyle = rgb(base[0] + k, base[1] + k, base[2] + k * 0.8, 0.4); c.fillRect(0, 0, 1.5 + r() * 2.5, l); c.restore();
    h.save(); h.translate(x, y); h.rotate(0.35); h.fillStyle = k > 0 ? 'rgba(175,175,175,0.6)' : 'rgba(80,80,80,0.6)'; h.fillRect(0, 0, 2.5, l); h.restore();
  }
  for (let i = 0; i < 70; i++) { c.fillStyle = rgb(170 + r() * 30, 175 + r() * 25, 150, 0.35); c.beginPath(); c.ellipse(x0 + r() * W, y0 + r() * Hh, 4 + r() * 12, 3 + r() * 8, r() * 3, 0, 6.3); c.fill(); }
  for (let i = 0; i < 40; i++) { c.fillStyle = rgb(60, 90, 40, 0.35); c.beginPath(); c.arc(x0 + r() * W, y0 + r() * Hh, 2 + r() * 6, 0, 6.3); c.fill(); }
}

function paintVineAtlas(renderer, r) {
  const A = makeAtlas(renderer, 2048, 1024, (c, h) => {
    const IV = [
      { c0: [44, 80, 32], c1: [32, 62, 24] }, { c0: [52, 88, 34], c1: [36, 66, 26] }, { c0: [88, 74, 42], c1: [66, 52, 32], blush: [118, 64, 36], pet: [120, 64, 40] },
      { c0: [48, 84, 32], c1: [34, 64, 24], tri: true }, { c0: [60, 92, 36], c1: [44, 72, 28], blush: [170, 140, 50] }, { c0: [112, 58, 36], c1: [86, 42, 28], pet: [116, 52, 32] },
    ];
    IV.forEach((o, i) => { const x = (i % 3) * 256, y = Math.floor(i / 3) * 256; inRect(c, h, x, y, 256, 256, () => paintIvy(c, h, x, y, 256, r, o)); });
    for (let k = 0; k < 2; k++) inRect(c, h, 768 + k * 256, 0, 256, 512, () => paintWisteria(c, h, 768 + k * 256, 0, 256, 512, r));
    for (let k = 0; k < 2; k++) inRect(c, h, 1280 + k * 128, 0, 128, 512, () => paintPod(c, h, 1280 + k * 128, 0, 128, 512, r));
    for (let k = 0; k < 2; k++) inRect(c, h, 1536 + k * 256, 0, 256, 256, () => paintFig(c, h, 1536 + k * 256, 0, 256, r));
    inRect(c, h, 0, 512, 512, 512, () => paintBark(c, h, 0, 512, 512, 512, r, [86, 76, 64]));
    inRect(c, h, 512, 512, 256, 512, () => paintBark(c, h, 512, 512, 256, 512, r, [92, 72, 56]));
    // r5 (detail#24): single 薜荔 leaves (juvenile, ovate-cordate, slightly asymmetric): young bronze-green, two mature
    // dark glossy greens, one old with a yellowing patch; painted last so every older tile keeps its pixels
    const FIG = [{ c0: [60, 78, 38], c1: [72, 76, 40] }, { c0: [34, 60, 26], c1: [40, 68, 30] }, { c0: [40, 66, 28], c1: [46, 72, 30] }, { c0: [62, 72, 34], c1: [104, 98, 50] }];
    FIG.forEach((o, k) => {
      const x = 1536 + k * 128, y = 256;
      inRect(c, h, x, y, 128, 128, () => paintLeaf(c, h, x + 64, y + 6, 0, 1, {
        L: 112, asym: 0.06, hw: (t) => 46 * Math.pow(Math.sin(Math.PI * Math.pow(clamp(t, 0.001, 1), 0.62)), 0.62) * (t < 0.12 ? 0.75 + t * 2 : 1),
        c0: o.c0, c1: o.c1, mid: { w: 2.4, col: mixc(o.c0, [150, 160, 110], 0.45), a: 0.6, h: 166 },
        veins: { n: 5, ang: 50, curve: 0.5, col: mixc(o.c0, [150, 160, 110], 0.35), w: 1.2, a: 0.35, h: 124 },
        mottle: { n: 6, a: 0.1 }, sheen: 0.08, hgt: 150, steps: 40,
      }, r));
    });
    // r6 (client: real leaves): single 紫藤 leaflets for the modelled odd-pinnate leaves (ovate-lanceolate, acuminate,
    // entire margin, thin): 2 mature greens, 1 young bronze-green, 1 old yellowing; 128 x 256 tiles at x 768-1280, y 512
    const WL = [{ c0: [46, 76, 30], c1: [54, 84, 34] }, { c0: [40, 70, 28], c1: [50, 80, 32] }, { c0: [84, 98, 46], c1: [104, 108, 50] }, { c0: [92, 104, 46], c1: [128, 120, 56] }];
    WL.forEach((o, k) => {
      const x = 768 + k * 128, y = 512;
      inRect(c, h, x, y, 128, 256, () => paintLeaf(c, h, x + 64, y + 6, 0, 1, {
        L: 240, hw: (t) => 44 * Math.pow(Math.sin(Math.PI * Math.pow(clamp(t, 0.001, 1), 0.72)), 0.75) * (t > 0.85 ? 1 - (t - 0.85) * 2.4 : 1),
        c0: o.c0, c1: o.c1, mid: { w: 2.6, col: mixc(o.c0, [150, 165, 110], 0.45), a: 0.6, h: 166 },
        veins: { n: 7, ang: 52, curve: 0.55, col: mixc(o.c0, [150, 160, 110], 0.3), w: 1.1, a: 0.3, h: 126 },
        mottle: { n: 5, a: 0.08 }, sheen: 0.06, hgt: 150, steps: 40, drops: { n: k < 2 ? 1 : 0, r: 4 },
      }, r));
    });
  }, { bg: [44, 72, 30], normal: 2.2, name: 'vines' });
  const s = (x, y, w, hh) => A.uv(x + 1, y + 1, x + w - 1, y + hh - 1);
  A.r = {
    ivy: [0, 1, 2, 3, 4, 5].map((i) => s((i % 3) * 256, Math.floor(i / 3) * 256, 256, 256)),
    wist: [s(768, 0, 256, 512), s(1024, 0, 256, 512)], pod: [s(1280, 0, 128, 512), s(1408, 0, 128, 512)],
    fig: [s(1536, 0, 256, 256), s(1792, 0, 256, 256)],
    figLeaf: [0, 1, 2, 3].map((k) => s(1536 + k * 128, 256, 128, 128)),
    wistLeaf: [0, 1, 2, 3].map((k) => s(768 + k * 128, 512, 128, 256)),
    bark: s(4, 516, 504, 504), stem: s(516, 516, 248, 504),
  };
  return A;
}

// ============================================================================ Boston ivy on a wall
/**
 * wall: { a:[x,z], b:[x,z] along the face, n:[nx,nz] face normal (into the garden), top (y), base (y),
 *         holes: [{c:[s,y], w, h}] openings (s = distance along the face) }
 */
function ivyWall(g, r, A, wall) {
  const ax = wall.a[0], az = wall.a[1], bx = wall.b[0], bz = wall.b[1];
  const len = Math.hypot(bx - ax, bz - az), tx = (bx - ax) / len, tz = (bz - az) / len;
  const nx = wall.n[0], nz = wall.n[1];
  const P = (s, y, off) => V(ax + tx * s + nx * off, y, az + tz * s + nz * off);
  const inHole = (s, y, m = 0) => wall.holes.some((o) => Math.abs(s - o.c[0]) < o.w / 2 + m && Math.abs(y - o.c[1]) < o.h / 2 + m);
  const H = wall.top - wall.base;
  const nodes = [];  // leaf attachment points {s, y, size, tip}
  const roots = wall.roots;
  // grow stems: random walk upward with branching (L-system-ish), flattened against the wall
  const grow = (s, y, dir, thick, depth, budget) => {
    const pts = [P(s, y, 0.012)], radii = [thick];
    let ang = dir; let steps = 0;
    while (budget > 0 && y < wall.top - 0.08 && steps < 60) {
      steps++;
      const step = 0.07 + r() * 0.04;
      ang += (r() - 0.5) * 0.5 + (0 - ang) * 0.06;              // upward bias
      let ns = s + Math.sin(ang) * step, ny = y + Math.cos(ang) * step;
      if (ns < 0.05 || ns > len - 0.05) { ang = -ang * 0.8; continue; }
      if (inHole(ns, ny, 0.03)) { ang += (ns > s ? 1 : -1) * 0.9; continue; }   // grow around window frames
      s = ns; y = ny; budget -= step;
      thick *= 0.985;
      pts.push(P(s, y, 0.012 + r() * 0.006)); radii.push(Math.max(0.0025, thick));
      // leaves along the shoot; denser low, sparse near the coping
      const hRel = (y - wall.base) / H;
      if (r() < 1.0 - 0.4 * hRel * hRel) nodes.push({ s, y, size: lerp(1.25, 0.8, hRel) * (0.8 + r() * 0.4), tip: budget < 0.35 });
      if (depth < 4 && r() < 0.2 - depth * 0.03) grow(s, y, ang + (r() < 0.5 ? -1 : 1) * (0.5 + r() * 0.5), thick * 0.7, depth + 1, budget * (0.5 + r() * 0.4));
    }
    if (pts.length > 1) tube(g, { pts, radii, sides: 3, flatten: 0.55, normal0: V(nx, 0, nz), rect: A.r.stem, tint: [0.9, 0.85, 0.8], wfn: () => 0.01 });
  };
  for (const s0 of roots) {
    const nb = 3 + Math.floor(r() * 3);
    for (let k = 0; k < nb; k++) grow(s0 + (r() - 0.5) * 0.3, wall.base - 0.02, (r() - 0.5) * 1.4, 0.009 + r() * 0.005, 0, H * (0.55 + r() * 0.6));
  }
  // leaves: held out on petioles, blades facing out & down, shingled
  const wn = V(nx, 0, nz), side = V(tx, 0, tz);
  let n = 0;
  for (const nd of nodes) {
    const cnt = nd.tip ? 1 : 2 + (r() < 0.45 ? 1 : 0);
    for (let k = 0; k < cnt; k++) {
      const ss = nd.s + (r() - 0.5) * 0.26, yy = nd.y + (r() - 0.5) * 0.16;
      if (inHole(ss, yy, 0.02)) continue;
      const off = 0.05 + r() * 0.13;
      const base = P(ss, yy + 0.02, off);
      g.setPhase(base.x * 2.3, base.z * 2.3 + base.y * 1.7);
      { const st = P(nd.s, nd.y, 0.016), mid = st.clone().lerp(base, 0.5).add(V(0, 0.025, 0));
        tube(g, { pts: [st, mid, base], radii: [0.0022, 0.0018, 0.0014], sides: 3, rect: A.r.stem, tint: [0.75, 0.62, 0.5], wfn: () => 0.02 }); }
      const L = 0.145 * nd.size * (0.8 + r() * 0.45);
      // blade hangs from the petiole tip: dir mostly down, normal mostly out of the wall, tilted
      const dir = V(0, -1, 0).addScaledVector(side, (r() - 0.5) * 0.9).addScaledVector(wn, 0.25 + r() * 0.3).normalize();
      const up = wn.clone().addScaledVector(V(0, 1, 0), 0.35 + r() * 0.3).addScaledVector(side, (r() - 0.5) * 0.4);
      const young = nd.tip && r() < 0.3, old = !young && r() < 0.012;
      const rect = young ? A.r.ivy[r() < 0.35 ? 2 : 4] : old ? A.r.ivy[5] : A.r.ivy[r() < 0.25 ? 3 : Math.floor(r() * 2)];
      const sh = 0.82 + r() * 0.25;
      leafStrip(g, { base, dir, up, len: L * 1.05, wid: L, segs: 2, cols: 2, bend: -0.3 + r() * 0.5, twist: (r() - 0.5) * 0.4, rect, tint: [sh, sh, sh], bentDir: wn, bent: 0.35, wfn: () => 0.03 + r() * 0.03 });
      n++;
    }
  }
  return n;
}

// ============================================================================ wisteria
/** r6: one modelled odd-pinnate 紫藤 leaf (replaces the painted spray card): a sagging rachis ribbon, `pairs` opposite
 *  leaflet pairs + a terminal leaflet, each leaflet a true leaf (own petiolule, fold, droop, twist), the leaflets
 *  turning their faces up to the light; length L (m). */
function wistLeaf(g, r, A, base, dir, L, tint, wfn) {
  const d = dir.clone().normalize(), side = d.clone().cross(V(0, 1, 0)); if (side.lengthSq() < 1e-4) side.set(1, 0, 0); side.normalize();
  const R = []; for (let q = 0; q <= 4; q++) { const f = q / 4; R.push(base.clone().addScaledVector(d, L * f).add(V(0, -L * 0.22 * f * f, 0))); }
  const up = side.clone().cross(d).normalize(); if (up.y < 0) up.negate();
  { const b0 = g.count; const st = A.r.stem;
    for (let i = 0; i <= 4; i++) { const t = i / 4, w = lerp(0.0028, 0.0012, t), p = R[i];
      g.vert(p.x - side.x * w, p.y - side.y * w, p.z - side.z * w, up.x, up.y, up.z, st[0], st[1] + (st[3] - st[1]) * t, 0.8 * tint[0], 0.85 * tint[1], 0.6 * tint[2], wfn(p));
      g.vert(p.x + side.x * w, p.y + side.y * w, p.z + side.z * w, up.x, up.y, up.z, st[2], st[1] + (st[3] - st[1]) * t, 0.8 * tint[0], 0.85 * tint[1], 0.6 * tint[2], wfn(p)); }
    for (let i = 0; i < 4; i++) g.quad(b0 + i * 2, b0 + i * 2 + 1, b0 + i * 2 + 3, b0 + i * 2 + 2); }
  const pairs = 4 + Math.floor(r() * 3);
  for (let q = 0; q <= pairs; q++) {
    const terminal = q === pairs, f = terminal ? 1 : 0.12 + 0.82 * (q / pairs);
    const fi = Math.min(3, Math.floor(f * 4)), fr = f * 4 - fi;
    const node = R[fi].clone().lerp(R[Math.min(4, fi + 1)], fr), along = R[Math.min(4, fi + 1)].clone().sub(R[fi]).normalize();
    for (const sg of terminal ? [0] : [-1, 1]) {
      const ld = terminal ? along.clone() : along.clone().multiplyScalar(0.45).addScaledVector(side, sg * 0.9).add(V(0, -0.15, 0)).normalize();
      const len = (0.05 + r() * 0.025) * (terminal ? 1.1 : 0.75 + 0.35 * Math.sin(Math.PI * Math.min(1, f + 0.1)));
      const q2 = r(), vk = q2 < 0.45 ? 0 : q2 < 0.88 ? 1 : q2 < 0.96 ? 2 : 3;
      const k = 0.9 + r() * 0.18;
      trueLeaf(g, { base: node, dir: ld, up: V(0, 1, 0).addScaledVector(side, sg * 0.2).normalize(), len, wid: len * 0.4, rect: A.r.wistLeaf[vk],
        shape: (t) => Math.max(0.12, Math.pow(Math.sin(Math.PI * Math.pow(clamp(t, 0.01, 0.99), 0.72)), 0.75)), segs: 3, cols: 3,
        fold: 0.15 + r() * 0.15, bend: 0.25 + r() * 0.4, twist: (r() - 0.5) * 0.6, petLen: 0.003, petW: 0.0012, petSegs: 1, petRect: A.r.stem,
        tint: [tint[0] * k, tint[1] * k, tint[2] * k], wfn, phase: r() });
    }
  }
}

function wisteria(g, r, A, S, layout, at) {
  const [rx, rz] = at;
  const surf = (x, z) => S.gFast(x, z) + S.rockAbove(x, z);
  const over = (x, z, lift, minY = -9) => V(x, Math.max(surf(x, z), layout.WATER_Y, minY) + lift, z);
  const gn = (p, k, amp) => p.add(V(noise.noise2(k * 1.3, 0.7) * amp, noise.noise2(k * 1.1, 4.1) * amp * 0.5, noise.noise2(k * 0.9, 9.3) * amp));
  // highest solid surface along a segment (to keep the woody arms clear of the rocks)
  const maxSurf = (x0, z0, x1, z1) => { let m = -9; for (let i = 0; i <= 12; i++) { const t = i / 12; m = Math.max(m, surf(lerp(x0, x1, t), lerp(z0, z1, t))); } return m; };
  // trunk: rooted at the east foot of the rock, three rope-twisted strands rising in a gnarled S to a crown
  const root = V(rx + 0.95, S.ground(rx + 0.95, rz + 0.45) - 0.06, rz + 0.45);
  const crownH = Math.max(root.y + 1.75, maxSurf(rx - 0.4, rz - 0.3, rx + 0.9, rz + 0.5) + 0.55);
  const trunkCtrl = [root, root.clone().add(V(-0.06, 0.45, 0.04)), V(rx + 0.72, lerp(root.y, crownH, 0.5), rz + 0.38), V(rx + 0.62, lerp(root.y, crownH, 0.78), rz + 0.24), V(rx + 0.42, crownH, rz + 0.12)];
  const trunk = spline3(trunkCtrl, 10).map((p, i) => (i > 1 ? gn(p, i * 0.12, 0.05) : p));   // smooth gnarl (no zig-zag)
  const rope = (path, r0, r1, strands, twist, sides = 7) => {
    let Np = perp(path[1].clone().sub(path[0]).normalize());
    const lines = Array.from({ length: strands }, () => ({ pts: [], radii: [] }));
    path.forEach((p, i) => {
      const t = i / (path.length - 1);
      const T = path[Math.min(path.length - 1, i + 1)].clone().sub(path[Math.max(0, i - 1)]).normalize();
      Np.addScaledVector(T, -Np.dot(T)).normalize();
      const B = T.clone().cross(Np);
      const rr = lerp(r0, r1, t);
      lines.forEach((L, k) => {
        const a = k * (6.283 / strands) + t * twist;
        L.pts.push(p.clone().addScaledVector(Np, Math.cos(a) * rr * 0.9).addScaledVector(B, Math.sin(a) * rr * 0.9));
        L.radii.push(rr * (0.6 + 0.12 * Math.sin(t * 17 + k * 2) + 0.06 * Math.sin(t * 43 + k * 5)));
      });
    });
    for (const L of lines) tube(g, { pts: L.pts, radii: L.radii, sides, rect: A.r.bark, tint: [0.8, 0.76, 0.72], wfn: (q) => 0.01 + 0.04 * smoothstep(1.2, 2.8, q.y) });
  };
  rope(trunk, 0.085, 0.058, 3, 16, 12);            // r3: three intertwined helical strands, 12 sides, ~2.5 turns
  const crown = trunk[trunk.length - 1];
  // keep head-room over the inlet bridge (eye at deck + 1.58 m)
  const bridge = layout.BRIDGES.inlet, overBridge = (p) => distToPolyline(p.x, p.z, bridge.path) < bridge.width / 2 + 0.6;
  const headY = bridge.deckY + 2.05;
  // arms: near-horizontal, gently arching; west one toward the bridge (walkable beneath), north over the inlet
  const arm = (dx, dz, len, rise, droop) => {
    const pts = [crown.clone()];
    const ex = crown.x + dx * len, ez = crown.z + dz * len;
    const clear = maxSurf(crown.x, crown.z, ex, ez);
    for (let i = 1; i <= 5; i++) {
      const t = i / 5, x = crown.x + dx * len * t, z = crown.z + dz * len * t;
      let y = crown.y + rise * Math.sin(Math.PI * t * 0.8) - droop * t * t;
      y = Math.max(y, surf(x, z) + 0.45, clear + 0.25 * (1 - t));
      if (distToPolyline(x, z, bridge.path) < bridge.width / 2 + 1.2) y = Math.max(y, headY + 0.45);
      pts.push(V(x + (r() - 0.5) * 0.12, y, z + (r() - 0.5) * 0.12));
    }
    return pts;
  };
  const armDefs = [arm(-0.97, -0.2, 2.5, 0.75, 0.25), arm(0.25, -0.97, 2.1, 0.3, 0.5), arm(-0.55, 0.83, 1.6, 0.35, 0.35), arm(0.85, -0.3, 1.2, 0.25, 0.45)];
  let sprays = 0;
  armDefs.forEach((ctrl, ai) => {
    const armP = spline3(ctrl, 5).map((p, i) => gn(p, i * 0.25 + ai * 50, 0.03));
    rope(armP, 0.05, 0.016, 2, 9, 9);
    for (let i = 3; i < armP.length - 1; i++) {
      const p = armP[i], t = i / armP.length;
      const nb = 1 + (r() < 0.6 ? 1 : 0);
      for (let k = 0; k < nb; k++) {
        const az = r() * 6.28, bl = 0.25 + r() * 0.45;
        const q = p.clone().add(V(Math.cos(az) * bl, -0.08 - r() * 0.12, Math.sin(az) * bl));
        if (overBridge(q)) q.y = Math.max(q.y, headY + 0.3);
        const m = p.clone().lerp(q, 0.5).add(V(0, 0.06, 0));
        tube(g, { pts: [p.clone(), m, q], radii: [0.011 * (1 - t * 0.4), 0.007, 0.0035], sides: 4, rect: A.r.stem, tint: [0.9, 0.85, 0.8], wfn: () => 0.08 });
        // hanging pinnate sprays along the branch (dense curtain)
        const ns = 4 + Math.floor(r() * 3);
        for (let j = 0; j < ns; j++) {
          const tt = 0.15 + 0.85 * (j / ns), sp = j / ns < 0.5 ? p.clone().lerp(m, tt * 2) : m.clone().lerp(q, (tt - 0.5) * 2);
          if (overBridge(sp) && sp.y - 0.4 < headY) continue;
          const d = V(Math.cos(az + (r() - 0.5) * 2) * 0.55, -1, Math.sin(az + (r() - 0.5) * 2) * 0.55).normalize();
          const sh = 0.8 + r() * 0.25;
          if (g.leavesT) { const ww = 0.14 + r() * 0.06; wistLeaf(g.leavesT, r, A, sp, d, 0.26 + r() * 0.1, [sh, sh, sh], () => ww); }   // r6: modelled leaf
          else leafStrip(g, { base: sp, dir: d, up: perp(d), len: 0.3 + r() * 0.12, wid: 0.16 + r() * 0.05, segs: 2, cols: 3, fold: 0.22, bend: 0.25 + r() * 0.35, twist: (r() - 0.5) * 1.6, rect: A.r.wist[Math.floor(r() * 2)], tint: [sh, sh, sh], bentDir: V(0, 1, 0), bent: 0.3, wfn: () => 0.14 + r() * 0.06 });
          sprays++;
        }
        if (r() < 0.4 && !overBridge(q)) { // trailing whip shoot dangling toward the water
          const w0 = q.clone(); const wl = 0.5 + r() * 0.9;
          const w1 = w0.clone().add(V((r() - 0.5) * 0.25, -wl, (r() - 0.5) * 0.25));
          w1.y = Math.max(w1.y, layout.WATER_Y + 0.3, surf(w1.x, w1.z) + 0.15);
          tube(g, { pts: [w0, w0.clone().lerp(w1, 0.5).add(V(0.04, 0, 0.02)), w1], radii: [0.0035, 0.0028, 0.0015], sides: 3, rect: A.r.stem, tint: [1.15, 1.2, 0.9], wfn: (pp) => 0.18 + 0.3 * Math.max(0, w0.y - pp.y) });
          for (let j = 0; j < 4; j++) {
            const sp = w0.clone().lerp(w1, 0.15 + j * 0.24);
            if (g.leavesT) wistLeaf(g.leavesT, r, A, sp, V((r() - 0.5), -0.5, (r() - 0.5)).normalize(), 0.18 + r() * 0.04, [1.08, 1.1, 0.95], () => 0.3);   // young whip leaves
            else leafStrip(g, { base: sp, dir: V((r() - 0.5), -0.5, (r() - 0.5)).normalize(), up: V(r() - 0.5, 0.4, r() - 0.5).normalize(), len: 0.22, wid: 0.13, segs: 2, cols: 3, fold: 0.2, bend: 0.4, rect: A.r.wist[Math.floor(r() * 2)], tint: [1.08, 1.1, 0.95], bentDir: V(0, 1, 0), bent: 0.3, wfn: () => 0.3 });
          }
        }
        if (r() < 0.2 && !(overBridge(q) && q.y - 0.2 < headY)) { // velvety pods hang straight down
          for (let q2 = 0; q2 < 2; q2++) leafStrip(g, { base: q.clone(), dir: V(0, -1, 0), up: V(Math.cos(q2 * 1.57 + az), 0, Math.sin(q2 * 1.57 + az)), len: 0.14 + r() * 0.04, wid: 0.035, segs: 2, cols: 3, fold: 0.6, rect: A.r.pod[Math.floor(r() * 2)], tint: [1, 1, 1], wfn: () => 0.12 });
        }
      }
    }
  });
  return { sprays, base: root };
}

// ============================================================================ creeping fig on the cliffs
function creepingFig(g, r, A, S, layout, line) {
  // r5 (detail#24): built from REAL stems and single leaves (no repeated mat sprites). Each stem climbs the stone face
  // from the waterline, meandering sideways and branching; the juvenile leaves lie flat against the stone in two ranks
  // (distichous), large and dark on the old lower stems, small and bronze-green at the growing tips (size gradient);
  // short aerial-root tufts grip the stone at the nodes; old stems spill a few larger adult leaves over the top edge.
  let n = 0;
  const WY = layout.WATER_Y;
  const surf = (x, z) => S.gFast(x, z) + S.rockAbove(x, z);
  const [p0, p1] = line;
  const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  // face position at a given height: first column (scanning from the pond side) whose top rises above y
  const faceAt = (x0, z, y) => { for (let x = x0; x < x0 + 4.5; x += 0.02) if (S.rockAbove(x, z) > 0.2 && surf(x, z) > y + 0.03) return x; return null; };
  const FL = A.r.figLeaf;
  const leaf = (base, nrm, side, size, prog, tip) => {
    // lies on the stone: normal ~ face normal, blade pointing sideways and a little up, cupped, slightly lifted at the tip
    const up = V(0, 1, 0), lat = V(0, 0, side);
    const dir = lat.clone().multiplyScalar(0.75).addScaledVector(up, 0.45 + (r() - 0.5) * 0.5).addScaledVector(nrm, 0.12);
    dir.addScaledVector(nrm, -dir.dot(nrm) * 0.85).normalize();
    const q = r();
    const rect = tip && q < 0.35 ? FL[0] : q < 0.03 ? FL[3] : FL[1 + (q < 0.55 ? 0 : 1)];
    const sh = (0.78 + r() * 0.26) * (0.86 + 0.14 * prog);
    leafStrip(g, { base: base.clone().addScaledVector(nrm, 0.003 + r() * 0.004), dir, up: nrm, len: size, wid: size * 0.82, segs: 1, cols: 3, fold: 0.18, bend: 0.25 + r() * 0.3, rect, tint: [sh, sh, sh * 0.96], bentDir: nrm.clone().add(V(0, 0.3, 0)).normalize(), bent: 0.25, wfn: () => 0.006 });
    n++;
  };
  const climb = (lx, z0, y0, yMax, budget, depth, lean) => {
    const pts = [], radii = [];
    let z = z0, y = y0, k = 0, drift = lean;
    const total = budget;
    while (budget > 0 && y < yMax) {
      const fx = faceAt(lx, z, y); if (fx === null) break;
      const nrm = V(-1, (r() - 0.5) * 0.2, (r() - 0.5) * 0.3).normalize();
      const p = V(fx - 0.005, y, z);
      pts.push(p); radii.push(Math.max(0.001, 0.0026 * (1 - 0.6 * (1 - budget / total)) * (depth ? 0.7 : 1)));
      const prog = 1 - budget / total;                       // 0 old base .. 1 growing tip
      const tip = budget < 0.18;
      const size = lerp(0.042, 0.02, prog) * (0.82 + r() * 0.36) * (depth ? 0.88 : 1);
      // two ranks + an extra leaf on most nodes: a dense, shingled mat (the stem mostly hidden)
      leaf(p, nrm, k % 2 ? 1 : -1, size, prog, tip);
      if (r() < 0.45) leaf(p.clone().add(V(0, 0.008, (r() - 0.5) * 0.02)), nrm, k % 2 ? -1 : 1, size * (0.8 + r() * 0.3), prog, tip);
      if (r() < 0.12) leaf(p.clone().add(V(0, 0.014, (r() - 0.5) * 0.03)), nrm, r() < 0.5 ? -1 : 1, size * (0.75 + r() * 0.3), prog, tip);
      if (r() < 0.32 && !tip) {                               // aerial roots (thin pale tufts gripping the stone)
        for (let q = 0; q < 2; q++) tube(g, { pts: [p.clone().add(V(0.002, -0.002, 0)), p.clone().add(V(0.004, -0.008 - r() * 0.01, (r() - 0.5) * 0.012))], radii: [0.0007, 0.0003], sides: 3, rect: A.r.stem, tint: [0.78, 0.7, 0.6], wfn: () => 0.004 });
      }
      if (depth < 3 && r() < 0.16 - depth * 0.04) climb(lx, z + (r() - 0.5) * 0.04, y + 0.01, yMax, budget * (0.4 + r() * 0.4), depth + 1, (r() < 0.5 ? -1 : 1) * (0.5 + r() * 0.6));
      const step = 0.022 + r() * 0.01;
      drift += (r() - 0.5) * 0.5 - drift * 0.15;
      z += Math.sin(drift) * step; y += Math.max(0.25, Math.cos(drift)) * step;
      budget -= step; k++;
    }
    if (pts.length > 1) tube(g, { pts, radii, sides: 3, rect: A.r.stem, tint: [0.44, 0.39, 0.33], wfn: () => 0.005 });
    return pts.length;
  };
  for (let s = 0; s < L; s += 0.13 + r() * 0.1) {
    const t = s / L, lz = lerp(p0[1], p1[1], t) + (r() - 0.5) * 0.1, lx = lerp(p0[0], p1[0], t) - 2.5;
    const fTop = faceAt(lx, lz, WY + 0.1); if (fTop === null) continue;
    const topY = surf(fTop + 0.25, lz);
    const y0 = WY + 0.06, y1 = topY - 0.03;
    if (y1 - y0 < 0.2) continue;
    if (noise.noise2(lz * 1.3, 3.3) < -0.2) continue;                      // bare stretches: patches, not a blanket
    const reach = 0.2 + 0.8 * Math.pow(0.5 + 0.5 * noise.noise2(lz * 0.9, 7.7), 1.4);   // how high the mat has climbed here
    const yMax = lerp(y0, y1, reach);
    climb(lx, lz, y0 + r() * 0.05, yMax, (yMax - y0) * (1.15 + r() * 0.3), 0, (r() - 0.5) * 0.6);
    if (reach > 0.85 && r() < 0.6) { // spilling over the top edge: an older shoot with larger adult leaves
      const base = V(fTop + 0.02, topY + 0.008, lz);
      for (let q = 0; q < 4; q++) {
        const d = V(-1, -0.35 - q * 0.12, (r() - 0.5) * 0.6).normalize();
        leafStrip(g, { base: base.clone().addScaledVector(d, 0.03 * q), dir: d, up: V(0, 1, 0), len: 0.05 + r() * 0.025, wid: 0.035, segs: 2, cols: 3, fold: 0.25, bend: 0.5, rect: FL[1 + (q % 2)], tint: [0.9, 0.9, 0.88], bentDir: V(-0.3, 1, 0).normalize(), bent: 0.3, wfn: () => 0.01 });
        n++;
      }
    }
  }
  return n;
}

// ============================================================================ build
export async function buildVines(ctx, root, S) {
  const { layout } = ctx;
  const r = S.rand('vines');
  const A = paintVineAtlas(ctx.renderer, S.rand('paintVineAtlas'));
  await (S.yield ? S.yield() : null);
  S.atlases = S.atlases || {}; S.atlases.vines = A;
  const mat = plantMaterial(ctx, {
    name: 'vines', map: A.map, normalMap: A.normalMap, normalScale: 0.4, roughness: 0.55, specular: 0.5, wet: 0.7,
    bent: 1, under: [0.94, 0.98, 0.9], transl: 0.35, clearcoat: 0.26, ccRough: 0.3, ccNormalScale: 0.6, alphaTest: 0.42,
    wind: { amp: 0.12, flutter: 0.02, freq: 0.9 },
  });
  const W = layout.WALLS, G = layout.GARDEN, t2 = W.thickness / 2;
  const stats = {};
  // north boundary wall (inner face), either side of the half-pavilion
  const ivy = new Geo();
  S.bakes.push({ name: 'vines', geo: ivy, mat, opts: {} });
  const rI = S.rand('ivy'), rW = S.rand('wisteria'), rF = S.rand('fig');
  for (const v of layout.PLANT_ZONES.vines) {
    if (v.kind !== 'boston_ivy') continue;
    const [[x0, z0], [x1, z1]] = v.pts;
    if (Math.abs(z0 - z1) < 0.01 && z0 < -20) { // north wall
      const face = G.minZ + t2 + 0.005;
      const WP = layout.WALL_PAVILION;
      const segs = [[Math.min(x0, x1), WP.minX - 0.25], [WP.maxX + 0.25, Math.max(x0, x1)]].filter(([a, b]) => b - a > 0.6);
      for (const [a, b] of segs) {
        const L = b - a;
        stats.ivyN = (stats.ivyN || 0) + ivyWall(ivy, rI, A, { a: [a, face], b: [b, face], n: [0, 1], base: S.gFast((a + b) / 2, face + 0.3), top: W.height - 0.15, holes: [], roots: Array.from({ length: Math.max(1, Math.round(L / 1.5)) }, (_, i) => (i + 0.5) * L / Math.max(1, Math.round(L / 1.5)) + (r() - 0.5) * 0.5) });
      }
    } else { // inner (cloud) wall, east face; leave the lattice windows open
      const face = W.inner.path[0][0] + t2 + 0.005;
      const za = Math.min(z0, z1), zb = Math.max(z0, z1), L = zb - za;
      const holes = W.inner.latticeWindows.filter(([wx, wz]) => wz > za - 0.6 && wz < zb + 0.6).map(([wx, wz]) => ({ c: [wz - za, 1.7], w: 1.25, h: 1.25 }));
      stats.ivyW = ivyWall(ivy, rI, A, { a: [face, za], b: [face, zb], n: [1, 0], base: S.gFast(face + 0.3, (za + zb) / 2), top: W.inner.height - 0.12, holes, roots: [0.6 + r() * 0.4, L * 0.32 + (r() - 0.5) * 0.4, L * 0.62 + (r() - 0.5) * 0.4, L - 0.6 - r() * 0.3] });
    }
  }
  // wisteria + creeping fig (same merged mesh); r6: the wisteria's modelled leaflets go to a sheet-normal twin of the
  // material (same program, same name 'vines': bent 0 so leaflets seen from below are lit as real two-sided sheets)
  const wg = ivy;
  if (ctx.params?.has?.('plcards') ? ctx.params.get('plcards') !== '1' : (ctx.quality?.trueLeaves ?? true)) {
    const matT = plantMaterial(ctx, {
      name: 'vines', map: A.map, normalMap: A.normalMap, normalScale: 0.4, roughness: 0.58, specular: 0.45, wet: 0.7,
      bent: 0, under: [1.06, 1.1, 0.98], transl: 0.38, translTint: [1.0, 1.05, 0.75], clearcoat: 0.26, ccRough: 0.3, ccNormalScale: 0.6, alphaTest: 0.42,
      roughMin: 0.4, specOcc: 0.85, wetDark: 0.18,
      wind: { amp: 0.12, flutter: 0.02, freq: 0.9, branch: 0.04, leaf: 0.32, leafFreq: 8.0 },
    });
    wg.leavesT = new Geo();
    S.bakes.push({ name: 'vinesLeaves', geo: wg.leavesT, mat: matT, opts: { pointShadow: false } });   // fix2 (H1): no lamp cube shadows
  }
  for (const v of layout.PLANT_ZONES.vines) {
    if (v.kind === 'wisteria') {
      wg.setPhase(v.pts[0][0], v.pts[0][1]); if (wg.leavesT) wg.leavesT.setPhase(v.pts[0][0], v.pts[0][1]);
      const w = wisteria(wg, rW, A, S, layout, v.pts[0]); stats.wisteria = w.sprays;
      S.blockers.push([w.base.x - 0.03, w.base.z + 0.02, 0.13, w.base.y - 0.1, w.base.y + 1.7]);
    }
    if (v.kind === 'creeping_fig' && S.hasOcc) stats.fig = (stats.fig || 0) + creepingFig(wg, rF, A, S, layout, v.pts);
  }
  S.stats.vines = stats;
}
