// Leaf atlas v2 — painter. Runs inside a Worker (OffscreenCanvas) or, as a fallback, on the main thread.
// 4096² atlas in 512-px units, painted as 4 horizontal strips (one worker each). Every cell is a leaf
// CLUSTER at true botanical scale (a 0.6 m card carries 60-180 leaves of 4-10 cm, several overlapping
// twigs, back twigs darker = baked in-card depth), plus a second texture with per-leaf tilt normals
// (R,G = tangent-space normal xy, B = translucency). Output per strip: full mip chains with
// push-pull dilated colour (no dark halos) and coverage-preserving alpha (alpha-to-coverage stays
// lacy at distance instead of turning into blobs or vanishing).
import { rng, clamp, lerp } from '../../core/util.js';

export const ATLAS_SIZE = 4096, UNIT = 512, STRIP_H = 1024, N_STRIPS = 4;

// x, y, w, h in units; m = card height in metres (true scale); tile = vertical tiling strip (willow whips)
export const CELLS = {
  hackberry: { x: 0, y: 0, w: 2, h: 2, m: 0.62 },
  zelkova: { x: 2, y: 0, w: 2, h: 2, m: 0.58 },
  camphor: { x: 4, y: 0, w: 2, h: 2, m: 0.62 },
  ginkgo: { x: 6, y: 0, w: 2, h: 2, m: 0.56 },
  wingnut: { x: 0, y: 2, w: 2, h: 2, m: 0.8 },
  magnolia: { x: 2, y: 2, w: 2, h: 2, m: 0.6 },
  loquat: { x: 4, y: 2, w: 2, h: 2, m: 0.95 },
  willowA: { x: 6, y: 2, w: 0.5, h: 2, m: 0.64, tile: true },
  willowB: { x: 6.5, y: 2, w: 0.5, h: 2, m: 0.64, tile: true },
  willowC: { x: 7, y: 2, w: 0.5, h: 2, m: 0.64, tile: true },
  willowD: { x: 7.5, y: 2, w: 0.5, h: 2, m: 0.64, tile: true },
  pineTop: { x: 0, y: 4, w: 2, h: 2, m: 0.44 },
  osmanthus: { x: 2, y: 4, w: 2, h: 2, m: 0.5 },
  mapleRed: { x: 4, y: 4, w: 1, h: 1, m: 0.38 },
  mapleGreen: { x: 5, y: 4, w: 1, h: 1, m: 0.38 },
  mapleOrange: { x: 4, y: 5, w: 1, h: 1, m: 0.38 },
  willowSpray: { x: 5, y: 5, w: 1, h: 1, m: 0.5 },
  podocarpus: { x: 6, y: 4, w: 1, h: 1, m: 0.34 },
  pineSide: { x: 7, y: 4, w: 1, h: 1, m: 0.42 },
  plum: { x: 6, y: 5, w: 1, h: 1, m: 0.38 },
  crape: { x: 7, y: 5, w: 1, h: 1, m: 0.4 },
  camphor2: { x: 0, y: 6, w: 2, h: 2, m: 0.62 },
  crabapple: { x: 2, y: 6, w: 1, h: 1, m: 0.44 },
  pomegranateA: { x: 3, y: 6, w: 1, h: 1, m: 0.42 },
  pomegranateB: { x: 2, y: 7, w: 1, h: 1, m: 0.42 },
  wintersweet: { x: 3, y: 7, w: 1, h: 1, m: 0.5 },
  background: { x: 4, y: 6, w: 1, h: 1, m: 2.4 },
  background2: { x: 4, y: 7, w: 1, h: 1, m: 2.4 },
  crapeFlower: { x: 5, y: 6, w: 0.5, h: 1, m: 0.42 },
  wingnutFruit: { x: 5.5, y: 6, w: 0.5, h: 1, m: 0.45 },
  mapleRed2: { x: 5, y: 7, w: 1, h: 1, m: 0.38 },
  hackberry2: { x: 6, y: 6, w: 2, h: 2, m: 0.62 },
};

/** UV rect of a cell: {u0,u1,vb (twig base / bottom),vt (tip / top), m (card metres), aspect (w/h)} */
export function cellUV(name) {
  const k = CELLS[name];
  const S = ATLAS_SIZE, padX = (k.tile ? 3 : 8) / S, padY = (k.tile ? 0.5 : 8) / S;
  return { u0: k.x * UNIT / S + padX, u1: (k.x + k.w) * UNIT / S - padX, vt: k.y * UNIT / S + padY, vb: (k.y + k.h) * UNIT / S - padY, m: k.m, aspect: k.w / k.h, tile: !!k.tile };
}

// ------------------------------------------------------------------ colour / normal helpers
const hsl = (h, s, l, a = 1) => `hsla(${h.toFixed(1)},${clamp(s, 0, 100).toFixed(1)}%,${clamp(l, 0, 100).toFixed(1)}%,${a})`;
/** normal-texture colour: tangent xy in [-1,1] -> R,G ; translucency -> B */
const encN = (nx, ny, tr) => `rgb(${Math.round(clamp(nx * 0.5 + 0.5, 0, 1) * 255)},${Math.round(clamp(ny * 0.5 + 0.5, 0, 1) * 255)},${Math.round(clamp(tr, 0, 1) * 255)})`;

class Dual { // mirrors transforms onto the colour and normal contexts
  constructor(c, n) { this.c = c; this.n = n; }
  save() { this.c.save(); this.n.save(); }
  restore() { this.c.restore(); this.n.restore(); }
  translate(x, y) { this.c.translate(x, y); this.n.translate(x, y); }
  rotate(a) { this.c.rotate(a); this.n.rotate(a); }
  scale(x, y) { this.c.scale(x, y); this.n.scale(x, y); }
  clipRect(x, y, w, h) { for (const g of [this.c, this.n]) { g.beginPath(); g.rect(x, y, w, h); g.clip(); } }
}
/** canvas-space unit axes of the current transform (leaf local x / y) */
function axes(g) {
  const m = g.getTransform();
  const lx = Math.hypot(m.a, m.b) || 1, ly = Math.hypot(m.c, m.d) || 1;
  return [m.a / lx, m.b / lx, m.c / ly, m.d / ly];
}
/** tilt (across, along-tip) in leaf space -> canvas normal xy */
function tiltN(ax, across, alongTip) {
  // leaf tip is local -y
  return [across * ax[0] - alongTip * ax[2], across * ax[1] - alongTip * ax[3]];
}

// ------------------------------------------------------------------ leaf outlines (local: petiole at 0,0, tip at 0,-L)
function halfWidth(shape, t) {
  switch (shape) {
    case 'lance': return Math.pow(Math.sin(Math.PI * Math.pow(t, 0.72)), 0.85) * (1 - 0.12 * t);
    case 'ovate': return Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62)), 0.95) * (1 - 0.18 * t * t * t);
    case 'acuminate': { const b = Math.pow(Math.sin(Math.PI * Math.pow(t, 0.58)), 0.9); return b * (1 - 0.55 * Math.pow(t, 3)); }
    case 'obovate': return Math.pow(Math.sin(Math.PI * Math.pow(t, 1.3)), 0.75);
    case 'elliptic': return Math.pow(Math.sin(Math.PI * t), 0.72);
    case 'linear': return Math.min(1, t * 7) * Math.pow(Math.max(0, 1 - Math.pow(t, 5)), 0.6);
    case 'oblong': return Math.pow(Math.sin(Math.PI * Math.pow(t, 0.85)), 0.55);
    case 'oblanceolate': return Math.pow(Math.sin(Math.PI * Math.pow(t, 1.45)), 0.7) * (1 - 0.1 * t);
    default: return Math.sin(Math.PI * t);
  }
}
function leafOutline(shape, L, W, o, rnd) {
  const n = L > 60 ? 36 : 20, right = [], left = [];
  const asym = o.asym || 0, serr = o.serr || 0, teeth = o.teeth || 14, serrFrom = o.serrFrom ?? 0.08;
  const bend = (rnd() - 0.5) * (o.curl ?? 0.12) * L;
  const wave = o.wave || 0;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    let hw = halfWidth(shape, t) * W * 0.5;
    if (serr) { const s = (t * teeth) % 1; hw *= 1 - serr * (1 - s) * (t > serrFrom && t < 0.97 ? 1 : 0); }
    if (wave) hw *= 1 + wave * Math.sin(t * 19 + L);
    const cx = bend * Math.sin(Math.PI * t) * t;
    right.push([cx + hw * (1 + asym * (1 - t)), -t * L]);
    left.push([cx - hw * (1 - asym * (1 - t) * 0.6), -t * L]);
  }
  const p = new Path2D();
  p.moveTo(0, 0);
  for (const q of right) p.lineTo(q[0], q[1]);
  for (let i = left.length - 1; i >= 0; i--) p.lineTo(left[i][0], left[i][1]);
  p.closePath();
  return { path: p, mid: (t) => [bend * Math.sin(Math.PI * t) * t, -t * L] };
}
function palmateOutline(R, lobes, o, rnd) { // Acer palmatum: 5-7 deep, doubly serrate, lanceolate lobes
  const p = new Path2D();
  const span = o.span ?? 2.75, sin = o.sinus ?? 0.28;
  const angs = [], lens = [];
  for (let k = 0; k < lobes; k++) {
    const u = lobes === 1 ? 0 : k / (lobes - 1) - 0.5;
    angs.push(u * span + (rnd() - 0.5) * 0.08);
    lens.push(R * (1 - 0.55 * Math.pow(Math.abs(u) * 2, 2.2)) * (0.92 + rnd() * 0.12));
  }
  const pt = (a, r) => [Math.sin(a) * r, -Math.cos(a) * r];
  let first = true; const tips = [];
  const steps = R > 30 ? 12 : 7;
  for (let k = 0; k < lobes; k++) {
    const a = angs[k], L = lens[k];
    const aPrev = k === 0 ? a - 0.5 : (angs[k - 1] + a) / 2, aNext = k === lobes - 1 ? a + 0.5 : (angs[k + 1] + a) / 2;
    const rs0 = k === 0 ? R * 0.12 : R * sin, rs1 = k === lobes - 1 ? R * 0.12 : R * sin;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps; const ang = lerp(aPrev, a, Math.pow(u, 1.7));
      let r = lerp(rs0, L, Math.pow(u, 0.7));
      if (i > 1 && i < steps) r *= 1 + 0.06 * ((i % 2) ? 1 : -0.4);
      const q = pt(ang, r);
      if (first) { p.moveTo(q[0], q[1]); first = false; } else p.lineTo(q[0], q[1]);
    }
    tips.push(pt(a, L));
    for (let i = 1; i <= steps; i++) {
      const u = 1 - i / steps; const ang = lerp(aNext, a, Math.pow(u, 1.7));
      let r = lerp(rs1, L, Math.pow(u, 0.7));
      if (i < steps - 1) r *= 1 + 0.06 * ((i % 2) ? 1 : -0.4);
      const q = pt(ang, r); p.lineTo(q[0], q[1]);
    }
  }
  p.closePath();
  return { path: p, tips };
}
function fanOutline(R, rnd) { // Ginkgo biloba: fan with wavy rim and a central notch
  const p = new Path2D();
  const half = 0.95 + rnd() * 0.25, n = R > 40 ? 30 : 16;
  p.moveTo(0, 0);
  for (let i = 0; i <= n; i++) {
    const u = i / n, a = lerp(-half, half, u);
    let r = R * (0.92 + 0.05 * Math.sin(u * 23 + rnd() * 2) + 0.03 * rnd());
    r *= 1 - Math.exp(-Math.pow((u - 0.5) / 0.035, 2)) * (0.18 + rnd() * 0.2);
    p.lineTo(Math.sin(a) * r, -Math.cos(a) * r);
  }
  p.closePath();
  return { path: p, half };
}

// ------------------------------------------------------------------ painters
function makeNoiseCanvas(mk, seed, size = 128) {
  const cv = mk(size, size); const g = cv.getContext('2d');
  const img = g.createImageData(size, size); const r = rng(seed);
  for (let i = 0; i < size * size; i++) { const v = 128 + (r() - 0.5) * 100; img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
  return cv;
}

/**
 * Paint one leaf at the current origin (petiole joint), pointing along local -y.
 * lf: { shape, L, W (px), col:[h,s,l], o:{}, roll, pitch (rad), under (bool) }
 */
function paintLeaf(D, lf, rnd, pat) {
  const { shape, L, W, o = {} } = lf;
  const c = D.c, n = D.n;
  let outline;
  if (shape === 'palmate') outline = palmateOutline(L, o.lobes || 7, o, rnd);
  else if (shape === 'fan') outline = fanOutline(L, rnd);
  else outline = leafOutline(shape, L, W, o, rnd);
  const round = shape === 'palmate' || shape === 'fan';
  const path = new Path2D();
  path.addPath(outline.path);
  const holes = rnd() < (o.holes ?? 0.14) ? 1 + Math.floor(rnd() * 2) : 0;
  for (let i = 0; i < holes; i++) {
    const t = 0.25 + rnd() * 0.6, rr = (0.025 + rnd() * 0.05) * L;
    const x = (rnd() - 0.5) * (round ? L * 0.6 : W * 0.5), y = -t * L * (round ? 0.7 : 1);
    path.moveTo(x + rr, y);
    for (let k = 1; k <= 7; k++) { const a = k / 7 * Math.PI * 2; const q = rr * (0.7 + 0.5 * rnd()); path.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); }
    path.closePath();
  }
  // ---- normal + translucency pass
  const ax = axes(n);
  const fold = round ? 0 : (o.fold ?? 0.28), roll = lf.roll || 0, pitch = lf.pitch || 0, tr = o.transl ?? 1;
  const sa = Math.sin(pitch);
  let q = tiltN(ax, Math.sin(roll - fold), sa);
  n.fillStyle = encN(q[0], q[1], tr); n.fill(path, 'evenodd');
  if (fold) {
    n.save(); n.clip(path, 'evenodd');
    q = tiltN(ax, Math.sin(roll + fold), sa); n.fillStyle = encN(q[0], q[1], tr);
    n.fillRect(0, -L * 1.2, W * 1.5 + 2, L * 1.4);
    n.restore();
  } else if (shape === 'palmate') { // lobes radiate: each lobe tilts outward a little
    n.save(); n.clip(path, 'evenodd');
    for (const tp of outline.tips) {
      const a = Math.atan2(tp[0], -tp[1]);
      q = tiltN(ax, Math.sin(roll) + Math.sin(a) * 0.25, sa + Math.cos(a) * 0.2);
      n.fillStyle = encN(q[0], q[1], tr);
      n.beginPath(); n.moveTo(0, 0); n.lineTo(Math.sin(a - 0.3) * L * 1.3, -Math.cos(a - 0.3) * L * 1.3); n.lineTo(Math.sin(a + 0.3) * L * 1.3, -Math.cos(a + 0.3) * L * 1.3); n.closePath(); n.fill();
    }
    n.restore();
  }
  // ---- colour pass
  let [h, s, l] = lf.col;
  if (lf.under) { h += 10; s *= 0.5; l = l * 1.12 + 9; }
  const gr = c.createLinearGradient(0, 0, 0, -L);
  gr.addColorStop(0, hsl(h + 5, s - 5, l + 5));
  gr.addColorStop(0.55, hsl(h, s, l));
  gr.addColorStop(1, hsl(h - 3, s + 3, l - 3));
  c.fillStyle = gr; c.fill(path, 'evenodd');
  const big = round ? L : Math.max(L, W);
  if (L > 22) {
    c.save(); c.clip(path, 'evenodd');
    if (L > 44) { c.globalAlpha = 0.17; c.globalCompositeOperation = 'overlay'; c.fillStyle = pat; c.fill(path, 'evenodd'); c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1; }
    const nbl = L > 70 ? 2 : 1;
    for (let i = 0; i < nbl; i++) { // soft blotches (sun-bleached / darker patches)
      const x = (rnd() - 0.5) * big * 0.8, y = -rnd() * L, rr = big * (0.18 + rnd() * 0.3), dl = (rnd() - 0.5) * 9;
      const rg = c.createRadialGradient(x, y, 0, x, y, rr);
      rg.addColorStop(0, hsl(h + (rnd() - 0.5) * 10, s, l + dl, 0.32)); rg.addColorStop(1, hsl(h, s, l + dl, 0));
      c.fillStyle = rg; c.fillRect(x - rr, y - rr, rr * 2, rr * 2);
    }
    if (!round && shape !== 'linear') { // midrib fold: one half catches more light
      c.fillStyle = lf.under ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,230,0.07)'; c.fillRect(-W, -L * 1.1, W, L * 1.2);
      c.fillStyle = 'rgba(0,12,0,0.09)'; c.fillRect(0, -L * 1.1, W, L * 1.2);
    }
    // veins
    const vein = (o.vein ?? 0.2) * (lf.under ? 1.6 : 1);
    if (vein > 0) {
      c.lineCap = 'round';
      if (shape === 'palmate') {
        c.strokeStyle = hsl(h + 8, s - 10, l + 13, vein + 0.1); c.lineWidth = Math.max(0.7, L * 0.022);
        for (const tp of outline.tips) { c.beginPath(); c.moveTo(0, 0); c.lineTo(tp[0] * 0.92, tp[1] * 0.92); c.stroke(); }
      } else if (shape === 'fan') {
        c.strokeStyle = hsl(h + 10, s - 10, l + 11, 0.15); c.lineWidth = Math.max(0.5, L * 0.008);
        const nv = L > 50 ? 22 : 12;
        for (let i = 0; i < nv; i++) { const a = lerp(-outline.half, outline.half, i / (nv - 1)); c.beginPath(); c.moveTo(0, 0); c.lineTo(Math.sin(a) * L * 0.95, -Math.cos(a) * L * 0.95); c.stroke(); }
      } else {
        const mid = outline.mid;
        c.strokeStyle = hsl(h + 9, s - 12, l + 15, vein + 0.14); c.lineWidth = Math.max(0.7, W * 0.055);
        c.beginPath(); c.moveTo(0, 0); for (let i = 1; i <= 10; i++) { const m = mid(i / 10 * 0.96); c.lineTo(m[0], m[1]); } c.stroke();
        if (shape !== 'linear' && L > 30) {
          c.strokeStyle = hsl(h + 7, s - 10, l + 11, vein); c.lineWidth = Math.max(0.5, W * 0.022);
          const nv = o.veins || 6;
          if (o.tripleVein) { // 3-veined base (hackberry, camphor)
            for (const sg of [-1, 1]) { c.beginPath(); c.moveTo(0, -L * 0.04); c.quadraticCurveTo(sg * W * 0.32, -L * 0.3, sg * W * 0.16, -L * 0.68); c.stroke(); }
          }
          for (let i = o.tripleVein ? 3 : 1; i <= nv; i++) {
            const t = i / (nv + 1); const m = mid(t); const hw = halfWidth(shape, t) * W * 0.46;
            for (const sg of [-1, 1]) { c.beginPath(); c.moveTo(m[0], m[1]); c.quadraticCurveTo(m[0] + sg * hw * 0.5, m[1] - L * 0.04, m[0] + sg * hw, m[1] - L * (o.veinRake ?? 0.12)); c.stroke(); }
          }
        }
      }
    }
    // blemishes, rust dots
    const nb = Math.floor(rnd() * (o.spots ?? 3));
    for (let i = 0; i < nb; i++) {
      const x = (rnd() - 0.5) * big * 0.7, y = -(0.15 + rnd() * 0.75) * L, rr = big * (0.008 + rnd() * 0.028);
      c.fillStyle = rnd() < 0.6 ? hsl(30 + rnd() * 15, 40, 16 + rnd() * 10, 0.7) : hsl(50, 35, 36, 0.45);
      c.beginPath(); c.arc(x, y, Math.max(0.6, rr), 0, 6.283); c.fill();
    }
    if (rnd() < (o.yellow ?? 0.1)) { // edge yellowing / necrosis
      const x = (rnd() - 0.5) * big, y = -(0.4 + rnd() * 0.6) * L, rr = big * (0.2 + rnd() * 0.25);
      const rg = c.createRadialGradient(x, y, 0, x, y, rr);
      rg.addColorStop(0, hsl(42, 55, 42, 0.75)); rg.addColorStop(0.6, hsl(48, 50, 40, 0.35)); rg.addColorStop(1, hsl(48, 50, 40, 0));
      c.fillStyle = rg; c.fillRect(x - rr, y - rr, rr * 2, rr * 2);
    }
    c.restore();
    c.strokeStyle = hsl(h, s, l - 8, 0.3); c.lineWidth = 0.7; c.stroke(outline.path);
  }
}

/** tapered twig polygon along canvas points, widths w0 -> w1 (both passes) */
function twig(D, pts, w0, w1, col, shade = 1) {
  const n = pts.length; const L = [], R = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1]; const d = Math.hypot(dx, dy) || 1; dx /= d; dy /= d;
    const w = Math.max(0.6, lerp(w0, w1, i / (n - 1))) * 0.5;
    L.push([pts[i][0] - dy * w, pts[i][1] + dx * w]); R.push([pts[i][0] + dy * w, pts[i][1] - dx * w]);
  }
  const path = new Path2D(); path.moveTo(L[0][0], L[0][1]);
  for (const q of L) path.lineTo(q[0], q[1]);
  for (let i = n - 1; i >= 0; i--) path.lineTo(R[i][0], R[i][1]);
  path.closePath();
  D.c.fillStyle = shadeCol(col, shade); D.c.fill(path);
  if (w0 > 2.5) { D.c.strokeStyle = 'rgba(255,240,220,0.12)'; D.c.lineWidth = Math.max(0.5, w0 * 0.22); D.c.beginPath(); D.c.moveTo(pts[0][0], pts[0][1]); for (const q of pts) D.c.lineTo(q[0], q[1]); D.c.stroke(); }
  D.n.fillStyle = encN(0, 0, 0.05); D.n.fill(path);
}
const shadeCol = (col, k) => hsl(col[0], col[1], col[2] * k);
function twigPts(x0, y0, a, len, k, n = 14, rnd = null) {
  const pts = [[x0, y0]]; let x = x0, y = y0, ang = a;
  for (let i = 1; i <= n; i++) {
    ang += k / n + (rnd ? (rnd() - 0.5) * 0.07 : 0);
    x += Math.sin(ang) * len / n; y -= Math.cos(ang) * len / n; pts.push([x, y]);
  }
  return pts;
}
function at(pts, t) {
  const f = clamp(t, 0, 1) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f)), u = f - i;
  const a = pts[i], b = pts[i + 1];
  return { x: lerp(a[0], b[0], u), y: lerp(a[1], b[1], u), ang: Math.atan2(b[0] - a[0], -(b[1] - a[1])) };
}
function plen(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; }
function petiole(D, x, y, ang, len, w, col) {
  if (len < 0.5) return [x, y];
  const ex = x + Math.sin(ang) * len, ey = y - Math.cos(ang) * len;
  D.c.strokeStyle = col; D.c.lineWidth = w; D.c.lineCap = 'round';
  D.c.beginPath(); D.c.moveTo(x, y); D.c.lineTo(ex, ey); D.c.stroke();
  D.n.strokeStyle = encN(0, 0, 0.3); D.n.lineWidth = w; D.n.lineCap = 'round';
  D.n.beginPath(); D.n.moveTo(x, y); D.n.lineTo(ex, ey); D.n.stroke();
  return [ex, ey];
}
function leafAt(D, x, y, ang, lf, rnd, pat) { D.save(); D.translate(x, y); D.rotate(ang); if (lf.fw || lf.fl) D.scale(lf.fw ?? 1, lf.fl ?? 1); paintLeaf(D, lf, rnd, pat); D.restore(); }

/** random leaf orientation: in-card foreshortening + matching normal tilt */
function orient(rnd, P) {
  const roll = (rnd() - 0.5) * 2 * (P.roll ?? 0.7), pitch = (rnd() - 0.5) * 2 * (P.pitch ?? 0.5);
  return { roll, pitch, fw: Math.max(0.35, Math.cos(roll) * (0.9 + rnd() * 0.1)), fl: Math.max(0.55, Math.cos(pitch)) };
}

/**
 * Leaves along one shoot. sh: { pts, scale, t0 }  P: species params, ppm px/m, shade (layer value)
 */
function leavesAlong(D, sh, P, ppm, rnd, pat, shade, hueOff) {
  const pts = sh.pts, len = plen(pts);
  const sp = P.spacing * ppm * (0.85 + rnd() * 0.3);
  const nN = Math.max(1, Math.floor(len * (1 - sh.t0) / sp));
  let side = rnd() < 0.5 ? 1 : -1;
  for (let i = 0; i < nN; i++) {
    const t = sh.t0 + (1 - sh.t0) * ((i + 0.5 + (rnd() - 0.5) * 0.3) / nN);
    const q = at(pts, t);
    const pair = P.phyllo === 'opposite' ? [-1, 1] : [side];
    side = -side;
    for (const sg of pair) {
      if (rnd() > (P.fill ?? 0.96)) continue;
      const taper = t > 0.82 ? lerp(1, P.tipScale ?? 0.6, (t - 0.82) / 0.18) : t < 0.25 ? lerp(P.baseScale ?? 0.8, 1, t / 0.25) : 1;
      const Lm = lerp(P.L[0], P.L[1], rnd()) * sh.scale * taper;
      const or = orient(rnd, P);
      const L = Lm * ppm, W = Lm * ppm * P.ar * (0.88 + rnd() * 0.24);
      const a = q.ang + sg * lerp(P.ang[0], P.ang[1], rnd()) + (rnd() - 0.5) * 0.15;
      if (!inShape(P._R, q.x + Math.sin(a) * L * 0.9, q.y - Math.cos(a) * L * 0.9) && rnd() < 0.85) continue;
      const e = petiole(D, q.x, q.y, a, P.pet * ppm * (0.7 + rnd() * 0.6), Math.max(0.8, P.twigW * ppm * 0.45), shadeCol(P.petCol || P.twigCol, shade));
      const col = P.col(rnd, t);
      leafAt(D, e[0], e[1], a + sg * 0.05, { shape: P.shape, L, W, fw: or.fw, fl: or.fl, col: [col[0] + hueOff, col[1], col[2] * shade], o: P.leaf, roll: or.roll, pitch: or.pitch, under: rnd() < (P.under ?? 0.14) }, rnd, pat);
    }
  }
  if (P.terminal !== false) { // small terminal leaf / bud
    const q = at(pts, 1); const Lm = P.L[0] * 0.65 * sh.scale; const or = orient(rnd, P); const col = P.col(rnd, 1);
    leafAt(D, q.x, q.y, q.ang + (rnd() - 0.5) * 0.3, { shape: P.shape, L: Lm * ppm, W: Lm * ppm * P.ar, fw: or.fw, fl: or.fl, col: [col[0] + hueOff, col[1], col[2] * shade * 1.05], o: P.leaf, roll: or.roll, pitch: or.pitch }, rnd, pat);
  }
}

/** inside the card's rounded silhouette? (superellipse inset in the cell, ragged by angle) */
function inShape(R, x, y, k = 1) {
  if (!R) return true;
  const u = (x - (R.x + R.w / 2)) / (R.w * 0.5), v = (y - (R.y + R.h * 0.5)) / (R.h * 0.5);
  const a = Math.atan2(v, u);
  const lim = (0.93 + 0.05 * Math.sin(a * 5 + R.x * 0.01) + 0.03 * Math.sin(a * 11 + R.y * 0.02)) * k;
  return Math.pow(Math.abs(u), 2.6) + Math.pow(Math.abs(v), 2.6) < Math.pow(lim, 2.6);
}
function clipPts(R, pts) { const out = []; for (const q of pts) { if (out.length > 1 && !inShape(R, q[0], q[1], 0.97)) break; out.push(q); } return out.length > 1 ? out : pts.slice(0, 2); }

/** Leaf cluster: several overlapping twigs fanning up from the card base, back twigs darker. */
function cluster(D, R, rnd, pat, P) {
  P = { ...P, _R: R };
  const ppm = R.h / P.m;
  const cx = R.x + R.w / 2, by = R.y + R.h - 2;
  const tw = [];
  const nT = P.twigs;
  for (let k = 0; k < nT; k++) {
    const u = nT === 1 ? 0 : k / (nT - 1) - 0.5;
    const bx = cx + u * R.w * (P.baseSpread ?? 0.42) + (rnd() - 0.5) * R.w * 0.08;
    const lift = Math.abs(u) * 2 * R.h * (P.baseLift ?? 0.22) * (0.6 + 0.8 * rnd());
    tw.push({ a: u * 2 * P.spread + (rnd() - 0.5) * P.spread * 0.4, depth: rnd(), u, lift,
      len: (R.h - lift) * lerp(P.len[0], P.len[1], rnd()) * (1 - (P.sideShort ?? 0.25) * Math.abs(u) * 2), bx });
  }
  tw.sort((a, b) => a.depth - b.depth);
  for (const t of tw) {
    const shade = lerp(P.back ?? 0.66, 1.05, t.depth);
    const hueOff = (rnd() - 0.5) * (P.hueVar ?? 6);
    const main = clipPts(R, twigPts(t.bx, by - t.lift + rnd() * 6, t.a, t.len, (rnd() - 0.5) * (P.curve ?? 0.5) - t.a * 0.2, 14, rnd));
    twig(D, main, P.twigW * ppm * 1.5, P.twigW * ppm * 0.55, P.twigCol, shade);
    const shoots = [{ pts: main, scale: 1, t0: P.t0 ?? 0.14 }];
    const ns = rnd.int(P.side[0], P.side[1]);
    for (let s = 0; s < ns; s++) {
      const tt = lerp(0.18, 0.72, (s + rnd()) / ns); const q = at(main, tt);
      const sg = (s % 2 ? 1 : -1) * (t.u < 0 ? -1 : 1) * (rnd() < 0.25 ? -1 : 1);
      const sp = clipPts(R, twigPts(q.x, q.y, q.ang + sg * lerp(P.sideAng?.[0] ?? 0.45, P.sideAng?.[1] ?? 0.95, rnd()), t.len * (1 - tt) * lerp(0.5, 0.85, rnd()), sg * 0.25 * rnd(), 10, rnd));
      twig(D, sp, P.twigW * ppm * 0.9, P.twigW * ppm * 0.45, P.twigCol, shade);
      shoots.push({ pts: sp, scale: P.sideScale ?? 0.9, t0: 0.08 });
    }
    // paint side shoots first so the main shoot's leaves overlap them
    for (let i = shoots.length - 1; i >= 0; i--) {
      if (P.custom) P.custom(D, shoots[i], P, ppm, rnd, pat, shade, hueOff); else leavesAlong(D, shoots[i], P, ppm, rnd, pat, shade, hueOff);
    }
    if (P.extra) P.extra(D, main, P, ppm, rnd, pat, shade);
  }
}

// ------------------------------------------------------------------ species definitions
const G = (h0, h1, s0, s1, l0, l1) => (r) => [lerp(h0, h1, r()), lerp(s0, s1, r()), lerp(l0, l1, r())];
const mixCol = (base, list) => (r, t) => { const x = r(); let acc = 0; for (const [p, f] of list) { acc += p; if (x < acc) return f(r, t); } return base(r, t); };

const SP = {
  hackberry: { m: 0.62, twigs: 12, spread: 0.68, len: [0.7, 1.0], side: [2, 4], spacing: 0.03, phyllo: 'alternate', L: [0.05, 0.085], ar: 0.56, ang: [0.7, 1.15],
    pet: 0.006, twigW: 0.0032, twigCol: [28, 18, 28], shape: 'ovate', back: 0.62, under: 0.14,
    col: mixCol(G(84, 98, 38, 50, 23, 31), [[0.025, G(56, 64, 40, 48, 34, 39)], [0.1, G(96, 106, 32, 42, 19, 25)]]),
    leaf: { serr: 0.08, teeth: 14, serrFrom: 0.45, asym: 0.28, veins: 5, tripleVein: true, vein: 0.2, holes: 0.2, spots: 4, yellow: 0.04, transl: 0.95 } },
  zelkova: { m: 0.58, twigs: 12, spread: 0.68, len: [0.7, 1.0], side: [2, 4], spacing: 0.023, phyllo: 'alternate', L: [0.035, 0.07], ar: 0.42, ang: [0.65, 1.05],
    pet: 0.003, twigW: 0.0026, twigCol: [24, 20, 26], shape: 'acuminate', back: 0.62, under: 0.15,
    col: mixCol(G(90, 104, 36, 48, 22, 30), [[0.02, G(54, 62, 40, 48, 34, 39)], [0.1, G(100, 110, 30, 40, 18, 24)]]),
    leaf: { serr: 0.13, teeth: 11, serrFrom: 0.1, veins: 9, veinRake: 0.09, vein: 0.22, holes: 0.16, spots: 3, yellow: 0.03, transl: 0.95 } },
  camphor: { m: 0.62, twigs: 10, spread: 0.68, len: [0.7, 1.0], side: [2, 3], spacing: 0.027, phyllo: 'alternate', L: [0.06, 0.1], ar: 0.44, ang: [0.55, 0.95],
    pet: 0.018, twigW: 0.003, twigCol: [92, 24, 26], petCol: [80, 30, 30], shape: 'elliptic', back: 0.58, under: 0.12, hueVar: 8,
    col: mixCol(G(96, 110, 40, 52, 19, 27), [[0.1, G(72, 82, 42, 52, 31, 38)], [0.015, G(10, 22, 36, 44, 28, 33)], [0.015, G(46, 54, 48, 56, 40, 45)]]),
    leaf: { veins: 4, tripleVein: true, vein: 0.24, holes: 0.06, spots: 2, yellow: 0.05, wave: 0.03, transl: 0.6 } },
  ginkgo: { m: 0.56, twigs: 8, spread: 0.68, len: [0.7, 1.0], side: [1, 2], spacing: 0.06, phyllo: 'alternate', L: [0.028, 0.042], ar: 1, ang: [0.3, 1.2],
    pet: 0.032, twigW: 0.004, twigCol: [30, 14, 32], petCol: [70, 30, 38], shape: 'fan', back: 0.66, under: 0.1,
    col: mixCol(G(80, 92, 40, 50, 27, 34), [[0.03, G(60, 68, 44, 52, 38, 43)]]), leaf: { holes: 0.06, spots: 2, yellow: 0.04, transl: 0.95 },
    custom: ginkgoSpurs },
  wingnut: { m: 0.8, twigs: 11, spread: 0.7, len: [0.55, 0.85], side: [0, 0], spacing: 0.032, phyllo: 'opposite', L: [0.05, 0.09], ar: 0.3, ang: [1.05, 1.35],
    pet: 0, twigW: 0.0022, twigCol: [75, 30, 34], shape: 'oblong', back: 0.62, under: 0.12, terminal: false, t0: 0.12, tipScale: 0.55,
    col: mixCol(G(86, 100, 38, 48, 22, 30), [[0.04, G(55, 62, 45, 55, 36, 42)]]),
    leaf: { serr: 0.08, teeth: 16, veins: 7, vein: 0.13, holes: 0.12, spots: 2, transl: 0.95, fold: 0.35 } },
  magnolia: { m: 0.6, twigs: 6, spread: 0.7, len: [0.3, 0.55], side: [0, 1], spacing: 0.04, phyllo: 'alternate', L: [0.1, 0.15], ar: 0.52, ang: [0.4, 1.3],
    pet: 0.015, twigW: 0.006, twigCol: [30, 16, 32], shape: 'obovate', back: 0.64, under: 0.08, t0: 0.4,
    col: mixCol(G(88, 102, 32, 42, 24, 31), [[0.025, G(60, 70, 40, 50, 34, 40)]]),
    leaf: { veins: 9, vein: 0.2, holes: 0.16, spots: 4, yellow: 0.05, transl: 0.75 }, custom: tipRosette, rosette: [4, 6] },
  loquat: { m: 0.95, twigs: 5, spread: 0.7, len: [0.25, 0.45], side: [0, 1], spacing: 0.05, phyllo: 'alternate', L: [0.16, 0.27], ar: 0.3, ang: [0.25, 1.25],
    pet: 0.01, twigW: 0.011, twigCol: [28, 30, 30], shape: 'oblanceolate', back: 0.62, under: 0.1, t0: 0.55, rosetteSpan: 1.7,
    col: G(96, 110, 30, 42, 22, 30),
    leaf: { serr: 0.07, teeth: 22, serrFrom: 0.35, veins: 16, veinRake: 0.06, vein: 0.26, holes: 0.05, spots: 2, yellow: 0.06, transl: 0.32, fold: 0.38 },
    custom: tipRosette, rosette: [6, 9], underCol: [30, 30, 33], fruit: 0.16 },
  osmanthus: { m: 0.5, twigs: 12, spread: 0.68, len: [0.7, 1.0], side: [2, 3], spacing: 0.022, phyllo: 'opposite', L: [0.06, 0.1], ar: 0.36, ang: [0.45, 0.85],
    pet: 0.008, twigW: 0.003, twigCol: [62, 11, 26], shape: 'elliptic', back: 0.56, under: 0.12,
    col: mixCol(G(100, 112, 34, 44, 17, 24), [[0.08, G(80, 92, 40, 50, 28, 34)]]),
    leaf: { serr: 0.05, teeth: 12, veins: 6, vein: 0.14, holes: 0.08, spots: 3, yellow: 0.05, transl: 0.5 },
    tl: { fold: 0.42, cup: 0.16, twist: 0.3, curl: 1.2 } },   // r5 true leaves: leathery, V-folded, recurved margins
  mapleRed: { m: 0.38, twigs: 8, spread: 0.68, len: [0.7, 1.0], side: [1, 3], spacing: 0.032, phyllo: 'opposite', L: [0.032, 0.05], ar: 1, ang: [0.6, 1.2],
    pet: 0.022, twigW: 0.0022, twigCol: [355, 40, 24], petCol: [355, 50, 28], shape: 'palmate', back: 0.62, under: 0.08, roll: 0.6,
    // r6: burgundy (紅楓 'Atropurpureum' in early summer: deep wine red with purple shade leaves), was scarlet
    col: mixCol(G(345, 357, 46, 56, 19, 26), [[0.3, G(334, 346, 36, 46, 14, 19)]]),
    leaf: { lobes: 7, sinus: 0.3, vein: 0.2, holes: 0.08, spots: 2, yellow: 0.04, transl: 1 },
    tl: { dens: 1.8, scale: 1.12 } },   // r5 hero crowns: denser 3-D sprays (as full as the painted card)
  mapleGreen: { m: 0.38, twigs: 8, spread: 0.68, len: [0.7, 1.0], side: [1, 3], spacing: 0.032, phyllo: 'opposite', L: [0.032, 0.05], ar: 1, ang: [0.6, 1.2],
    pet: 0.022, twigW: 0.0022, twigCol: [15, 30, 26], petCol: [10, 45, 32], shape: 'palmate', back: 0.62, under: 0.08, roll: 0.6,
    col: mixCol(G(78, 92, 46, 56, 30, 37), [[0.1, G(12, 20, 45, 52, 30, 34)]]),
    leaf: { lobes: 7, sinus: 0.3, vein: 0.2, holes: 0.08, spots: 2, yellow: 0.05, transl: 1 },
    tl: { dens: 1.8, scale: 1.12 } },
  mapleOrange: { m: 0.38, twigs: 8, spread: 0.68, len: [0.7, 1.0], side: [1, 3], spacing: 0.032, phyllo: 'opposite', L: [0.032, 0.05], ar: 1, ang: [0.6, 1.2],
    pet: 0.022, twigW: 0.0022, twigCol: [8, 34, 26], petCol: [358, 48, 30], shape: 'palmate', back: 0.62, under: 0.08, roll: 0.6,
    // r5 (梅雨, early summer): the former orange maples are summer green; only the new growth at the shoot tips is red
    col: (r, t) => (t > 0.88 && r() < 0.45 ? G(356, 372, 34, 46, 25, 32)(r) : mixCol(G(78, 94, 42, 54, 26, 34), [[0.1, G(48, 62, 40, 50, 29, 35)], [0.06, G(10, 24, 36, 46, 27, 33)]])(r, t)),
    youngCell: 'mapleRed',
    leaf: { lobes: 7, sinus: 0.3, vein: 0.2, holes: 0.08, spots: 2, yellow: 0.05, transl: 1 },
    tl: { dens: 1.8, scale: 1.12 } },
  plum: { m: 0.38, twigs: 8, spread: 0.68, len: [0.65, 0.95], side: [0, 2], spacing: 0.028, phyllo: 'alternate', L: [0.045, 0.075], ar: 0.55, ang: [0.6, 1.0],
    pet: 0.008, twigW: 0.0028, twigCol: [84, 24, 22], shape: 'acuminate', back: 0.64, under: 0.12,
    col: mixCol(G(80, 94, 34, 44, 26, 33), [[0.06, G(50, 60, 45, 55, 38, 44)]]),
    leaf: { serr: 0.08, teeth: 22, veins: 6, vein: 0.17, holes: 0.25, spots: 5, yellow: 0.14, transl: 0.95 }, fruitPlum: 0.5,
    tl: { fold: 0.36, cup: 0.14, twist: 0.32, curl: 1.4 } },   // r5 true leaves: folded, long acuminate tip curling down
  crape: { m: 0.4, twigs: 9, spread: 0.68, len: [0.62, 0.95], side: [1, 2], spacing: 0.022, phyllo: 'opposite', L: [0.03, 0.055], ar: 0.6, ang: [0.85, 1.2],
    pet: 0.002, twigW: 0.0024, twigCol: [20, 35, 34], shape: 'elliptic', back: 0.64, under: 0.12,
    col: mixCol(G(92, 104, 34, 44, 24, 32), [[0.05, G(15, 30, 40, 50, 30, 36)]]), leaf: { veins: 5, vein: 0.15, holes: 0.1, spots: 2, transl: 0.9 } },
  crabapple: { m: 0.44, twigs: 9, spread: 0.68, len: [0.62, 0.95], side: [1, 2], spacing: 0.03, phyllo: 'alternate', L: [0.045, 0.08], ar: 0.5, ang: [0.45, 0.85],
    pet: 0.018, twigW: 0.003, twigCol: [18, 30, 28], petCol: [60, 30, 34], shape: 'elliptic', back: 0.64, under: 0.15,
    col: mixCol(G(88, 100, 36, 46, 24, 32), [[0.05, G(55, 62, 45, 55, 38, 44)]]),
    leaf: { serr: 0.07, teeth: 22, veins: 6, vein: 0.17, holes: 0.18, spots: 4, yellow: 0.1, transl: 0.9 }, fruitCrab: 0.6 },
  pomegranateA: { m: 0.42, twigs: 9, spread: 0.68, len: [0.62, 0.95], side: [1, 2], spacing: 0.016, phyllo: 'opposite', L: [0.032, 0.058], ar: 0.3, ang: [0.45, 0.85],
    pet: 0.002, twigW: 0.0026, twigCol: [25, 30, 30], shape: 'oblanceolate', back: 0.64, under: 0.08,
    col: mixCol(G(84, 96, 46, 56, 27, 34), [[0.06, G(20, 32, 40, 50, 30, 36)]]), leaf: { veins: 5, vein: 0.1, holes: 0.05, spots: 1, transl: 0.8 }, flowers: 0.32 },
  pomegranateB: { m: 0.42, twigs: 9, spread: 0.68, len: [0.62, 0.95], side: [1, 2], spacing: 0.016, phyllo: 'opposite', L: [0.032, 0.058], ar: 0.3, ang: [0.45, 0.85],
    pet: 0.002, twigW: 0.0026, twigCol: [25, 30, 30], shape: 'oblanceolate', back: 0.64, under: 0.08,
    col: mixCol(G(84, 96, 46, 56, 27, 34), [[0.06, G(20, 32, 40, 50, 30, 36)]]), leaf: { veins: 5, vein: 0.1, holes: 0.05, spots: 1, transl: 0.8 }, flowers: 0.0 },
  wintersweet: { m: 0.5, twigs: 8, spread: 0.68, len: [0.6, 0.95], side: [1, 2], spacing: 0.04, phyllo: 'opposite', L: [0.06, 0.12], ar: 0.48, ang: [0.6, 1.0],
    pet: 0.006, twigW: 0.0032, twigCol: [32, 22, 32], shape: 'acuminate', back: 0.64, under: 0.07,
    col: mixCol(G(86, 98, 34, 44, 24, 31), [[0.025, G(52, 62, 42, 52, 36, 42)]]), leaf: { veins: 6, vein: 0.18, holes: 0.14, spots: 3, yellow: 0.04, transl: 0.9 }, pods: 0.35 },
  willowSpray: { m: 0.5, twigs: 9, spread: 0.68, len: [0.7, 1.0], side: [0, 1], spacing: 0.012, phyllo: 'alternate', L: [0.08, 0.13], ar: 0.12, ang: [0.25, 0.6],
    pet: 0.002, twigW: 0.0022, twigCol: [55, 30, 34], shape: 'lance', back: 0.66, under: 0.2, curve: 1.2,
    col: G(74, 86, 40, 52, 32, 41), leaf: { serr: 0.06, teeth: 30, vein: 0.16, holes: 0.04, spots: 2, curl: 0.3, transl: 1 } },
  // r5 黑松 true needles (blade atlas only: one cell = a fan of paired needles from one short shoot, 8-11 cm)
  pineNeedle: { m: 0.44, twigs: 5, spread: 0.6, len: [0.6, 1.0], side: [0, 0], spacing: 0.012, phyllo: 'alternate', L: [0.085, 0.115], ar: 0.6, ang: [0.5, 0.9],
    pet: 0, twigW: 0.004, twigCol: [24, 30, 30], shape: 'needles', back: 0.6, under: 0.04,
    col: G(98, 112, 30, 42, 14, 22), leaf: { transl: 0.35 } },
  podocarpus: { m: 0.34, twigs: 8, spread: 0.68, len: [0.7, 0.95], tlLen: [0.42, 0.62], side: [1, 2], spacing: 0.006, phyllo: 'alternate', L: [0.045, 0.075], ar: 0.1, ang: [0.35, 0.75],
    pet: 0, twigW: 0.003, twigCol: [25, 25, 30], shape: 'linear', back: 0.6, under: 0.06, roll: 0.9,
    spiral: true, youngTint: [1.16, 1.22, 0.74],   // r6 true leaves: spiral phyllotaxy, yellow-green new-growth rim
    // r6 h8: clipped cloud pads are DENSE and stiff: ~2.6x the per-card leaf cap (linear leaves cover little area), leaves
    // held up / outward along the shoots (not drooping like a bamboo spray)
    tl: { dens: 2.2, capK: 3.2, lift: 0.32 },
    col: G(102, 114, 34, 44, 15, 23), leaf: { vein: 0.25, holes: 0.02, spots: 1, curl: 0.1, transl: 0.4 } },
};

// --- custom placements
function ginkgoSpurs(D, sh, P, ppm, rnd, pat, shade, hueOff) { // short shoots (spurs) each bearing 3-5 fans
  const pts = sh.pts, len = plen(pts);
  const n = Math.max(1, Math.floor(len / (P.spacing * ppm)));
  for (let i = 0; i < n; i++) {
    const t = 0.15 + 0.85 * (i + 0.5) / n; const q = at(pts, t); const sg = i % 2 ? 1 : -1;
    const sx = q.x + Math.sin(q.ang + sg * 1.2) * 0.008 * ppm, sy = q.y - Math.cos(q.ang + sg * 1.2) * 0.008 * ppm;
    D.c.fillStyle = shadeCol(P.twigCol, shade); D.c.beginPath(); D.c.ellipse(sx, sy, 0.004 * ppm, 0.006 * ppm, q.ang, 0, 6.28); D.c.fill();
    const k = 3 + Math.floor(rnd() * 3);
    for (let j = 0; j < k; j++) {
      const a = q.ang + sg * 0.35 + (j / (k - 1) - 0.5) * 2.3 + (rnd() - 0.5) * 0.35;
      const e = petiole(D, sx, sy, a, P.pet * ppm * (0.7 + rnd() * 0.5), Math.max(0.8, 0.0012 * ppm), shadeCol(P.petCol, shade));
      if (!inShape(P._R, e[0] + Math.sin(a) * P.L[1] * ppm, e[1] - Math.cos(a) * P.L[1] * ppm)) continue;
      const or = orient(rnd, P); const col = P.col(rnd, t);
      leafAt(D, e[0], e[1], a, { shape: 'fan', L: lerp(P.L[0], P.L[1], rnd()) * ppm * sh.scale, W: 0, fw: or.fw, fl: or.fl, col: [col[0] + hueOff, col[1], col[2] * shade], o: P.leaf, roll: or.roll, pitch: or.pitch, under: rnd() < P.under }, rnd, pat);
    }
  }
}
function tipRosette(D, sh, P, ppm, rnd, pat, shade, hueOff) { // magnolia / loquat: leaves crowded at the shoot tip
  const pts = sh.pts;
  leavesAlong(D, { ...sh, t0: Math.max(sh.t0, 0.35) }, { ...P, fill: 0.5, terminal: false }, ppm, rnd, pat, shade * 0.92, hueOff);
  const q = at(pts, 1);
  const k = rnd.int(P.rosette[0], P.rosette[1]);
  const order = [];
  for (let j = 0; j < k; j++) order.push({ j, d: rnd() });
  order.sort((a, b) => a.d - b.d);
  for (const { j } of order) {
    const a = q.ang + (j / Math.max(1, k - 1) - 0.5) * (P.rosetteSpan ?? 2.7) + (rnd() - 0.5) * 0.45;
    const e = petiole(D, q.x, q.y, a, P.pet * ppm * (0.6 + rnd() * 0.6), Math.max(1, P.twigW * ppm * 0.4), shadeCol(P.twigCol, shade));
    const or = orient(rnd, P); let Lm = lerp(P.L[0], P.L[1], rnd()) * sh.scale * (Math.abs(j / Math.max(1, k - 1) - 0.5) > 0.4 ? 0.8 : 1);
    for (let tries = 0; tries < 4 && !inShape(P._R, e[0] + Math.sin(a) * Lm * ppm * 0.95, e[1] - Math.cos(a) * Lm * ppm * 0.95); tries++) Lm *= 0.8;
    const under = rnd() < P.under;
    const col = under && P.underCol ? P.underCol : P.col(rnd, 1);
    leafAt(D, e[0], e[1], a, { shape: P.shape, L: Lm * ppm, W: Lm * ppm * P.ar, fw: or.fw, fl: or.fl, col: [col[0] + hueOff, col[1], col[2] * shade], o: P.leaf, roll: or.roll, pitch: or.pitch, under: under && !P.underCol }, rnd, pat);
  }
  if (P.fruit && rnd() < P.fruit) fruitCluster(D, q.x, q.y + 0.02 * ppm, ppm, rnd, shade, { n: [3, 7], r: [0.015, 0.02], col: [34, 78, 46], stalk: 0.03, blush: [24, 70, 38] });
  else { D.c.fillStyle = hsl(36, 40, 40 * shade); D.c.beginPath(); D.c.ellipse(q.x, q.y - 0.01 * ppm, 0.006 * ppm, 0.014 * ppm, q.ang, 0, 6.28); D.c.fill(); }
}
function fruitCluster(D, x, y, ppm, rnd, shade, o) {
  const n = rnd.int(o.n[0], o.n[1]);
  for (let i = 0; i < n; i++) {
    const a = (rnd() - 0.5) * 2.2, sl = o.stalk * ppm * (0.5 + rnd());
    const fx = x + Math.sin(a) * sl, fy = y + Math.abs(Math.cos(a)) * sl * 0.6 + rnd() * o.stalk * ppm * 0.4;
    petiole(D, x, y, Math.atan2(fx - x, -(fy - y)), Math.hypot(fx - x, fy - y), Math.max(0.8, 0.0015 * ppm), hsl(50, 25, 30 * shade));
    fruit(D, fx, fy, lerp(o.r[0], o.r[1], rnd()) * ppm, o.col, rnd, shade, o.blush);
  }
}
function fruit(D, fx, fy, r, col, rnd, shade, blush) {
  const [h, s, l] = col;
  const rg = D.c.createRadialGradient(fx - r * 0.35, fy - r * 0.35, r * 0.05, fx, fy, r);
  rg.addColorStop(0, hsl(h + 6, s, Math.min(85, l * shade + 18))); rg.addColorStop(0.65, hsl(h, s, l * shade)); rg.addColorStop(1, hsl(h - 6, s - 10, l * shade * 0.6));
  D.c.fillStyle = rg; D.c.beginPath(); D.c.arc(fx, fy, r, 0, 6.283); D.c.fill();
  if (blush) { const bg = D.c.createRadialGradient(fx + r * 0.3, fy - r * 0.1, 0, fx + r * 0.3, fy - r * 0.1, r * 0.9); bg.addColorStop(0, hsl(blush[0], blush[1], blush[2] * shade, 0.75)); bg.addColorStop(1, hsl(blush[0], blush[1], blush[2] * shade, 0)); D.c.fillStyle = bg; D.c.beginPath(); D.c.arc(fx, fy, r, 0, 6.283); D.c.fill(); }
  D.c.fillStyle = hsl(30, 30, 18, 0.8); D.c.beginPath(); D.c.arc(fx, fy + r * 0.82, Math.max(0.6, r * 0.12), 0, 6.283); D.c.fill();
  for (const [qx, qy] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) { // spherical normals in four quadrants
    D.n.fillStyle = encN(qx * 0.7, qy * 0.7, 0.08);
    D.n.beginPath(); D.n.moveTo(fx, fy); D.n.arc(fx, fy, r, Math.atan2(qy, qx) - 0.79, Math.atan2(qy, qx) + 0.79); D.n.closePath(); D.n.fill();
  }
}
function pomFlower(D, x, y, ang, ppm, rnd, shade, open) { // 石榴花: fleshy red calyx tube + crumpled orange-red petals
  D.save(); D.translate(x, y); D.rotate(ang);
  const s = ppm * (open ? 0.017 : 0.013);
  D.n.fillStyle = encN((rnd() - 0.5) * 0.4, (rnd() - 0.5) * 0.4, 0.55);
  D.n.beginPath(); D.n.ellipse(0, -s * 0.9, s * 1.3, s * 1.2, 0, 0, 6.283); D.n.fill();
  // calyx tube
  const cg = D.c.createLinearGradient(0, 0, 0, -s * 1.6);
  cg.addColorStop(0, hsl(2, 70, 26 * shade)); cg.addColorStop(1, hsl(6, 78, 40 * shade));
  D.c.fillStyle = cg; D.c.beginPath(); D.c.moveTo(-s * 0.3, 0); D.c.quadraticCurveTo(-s * 0.55, -s * 0.8, -s * 0.5, -s * 1.3); D.c.lineTo(s * 0.5, -s * 1.3); D.c.quadraticCurveTo(s * 0.55, -s * 0.8, s * 0.3, 0); D.c.closePath(); D.c.fill();
  if (open) {
    for (let p = 0; p < 6; p++) {   // crumpled petals in a cup above the calyx (side view)
      const a = (p / 5 - 0.5) * 1.5 + (rnd() - 0.5) * 0.3;
      D.c.fillStyle = hsl(6 + rnd() * 8, 74, (40 + rnd() * 10) * shade);
      D.c.beginPath(); D.c.ellipse(Math.sin(a) * s * 0.55, -s * 1.55 - Math.cos(a) * s * 0.35, s * 0.42, s * 0.5, a * 0.6, 0, 6.283); D.c.fill();
      D.c.strokeStyle = hsl(4, 70, 32 * shade, 0.5); D.c.lineWidth = 0.7; D.c.stroke();
    }
    D.c.fillStyle = hsl(48, 80, 58 * shade); for (let i = 0; i < 6; i++) { D.c.beginPath(); D.c.arc((rnd() - 0.5) * s * 0.6, -s * 1.45 + (rnd() - 0.5) * s * 0.3, Math.max(0.6, s * 0.06), 0, 6.283); D.c.fill(); }
  }
  for (let k = 0; k < 6; k++) { const a = (k / 5 - 0.5) * 1.6; D.c.fillStyle = hsl(4, 72, 34 * shade); D.c.beginPath(); D.c.moveTo(Math.sin(a) * s * 0.45, -s * 1.25); D.c.lineTo(Math.sin(a) * s * 0.75, -s * 1.7); D.c.lineTo(Math.sin(a) * s * 0.3, -s * 1.3); D.c.fill(); }
  D.restore();
}

// --- extras (flowers / fruit / pods) attached after a twig is painted
function speciesExtra(name) {
  if (name.startsWith('pomegranate')) return (D, main, P, ppm, rnd, pat, shade) => {
    if (rnd() < P.flowers) { const q = at(main, 1); pomFlower(D, q.x, q.y, q.ang + (rnd() - 0.5) * 0.4, ppm, rnd, shade, rnd() < 0.7); }
    if (rnd() < P.flowers * 0.3) { const q = at(main, 0.55 + rnd() * 0.2); pomFlower(D, q.x, q.y, q.ang + (rnd() < 0.5 ? -1 : 1) * 0.8, ppm, rnd, shade, false); }
  };
  if (name === 'crabapple') return (D, main, P, ppm, rnd, pat, shade) => {
    if (rnd() < P.fruitCrab) { const q = at(main, 0.4 + rnd() * 0.4); fruitCluster(D, q.x, q.y, ppm, rnd, shade, { n: [2, 5], r: [0.007, 0.01], col: [62, 55, 46], blush: [5, 60, 40], stalk: 0.035 }); }
  };
  if (name === 'plum') return (D, main, P, ppm, rnd, pat, shade) => {
    if (rnd() < P.fruitPlum) { const q = at(main, 0.3 + rnd() * 0.5); fruit(D, q.x + (rnd() - 0.5) * 0.02 * ppm, q.y + 0.012 * ppm, ppm * lerp(0.011, 0.015, rnd()), rnd() < 0.5 ? [62, 50, 48] : [80, 45, 40], rnd, shade, rnd() < 0.4 ? [20, 55, 45] : null); }
  };
  if (name === 'wintersweet') return (D, main, P, ppm, rnd, pat, shade) => {
    if (rnd() < P.pods) { // urn-shaped receptacle (seed pod)
      const q = at(main, 0.3 + rnd() * 0.4), s = 0.012 * ppm;
      D.save(); D.translate(q.x, q.y); D.rotate(q.ang + (rnd() - 0.5) * 2);
      const g2 = D.c.createLinearGradient(-s, 0, s, 0); g2.addColorStop(0, hsl(70, 25, 22 * shade)); g2.addColorStop(0.5, hsl(60, 30, 36 * shade)); g2.addColorStop(1, hsl(40, 25, 24 * shade));
      D.c.fillStyle = g2; D.c.beginPath(); D.c.moveTo(-s * 0.3, 0); D.c.quadraticCurveTo(-s * 1.1, -s * 1.6, -s * 0.35, -s * 3); D.c.lineTo(s * 0.35, -s * 3); D.c.quadraticCurveTo(s * 1.1, -s * 1.6, s * 0.3, 0); D.c.closePath(); D.c.fill();
      D.n.fillStyle = encN(0, 0, 0.1); D.n.fill(new Path2D(`M${-s} 0 L${-s} ${-3 * s} L${s} ${-3 * s} L${s} 0 Z`));
      D.restore();
    }
  };
  return null;
}

// ------------------------------------------------------------------ special cells
function paintWillowStrip(D, R, rnd, pat, variant) { // hanging whip: twig down the centre, lance leaves pointing down, tiles vertically
  const ppm = R.h / 0.64, cx = R.x + R.w / 2;
  const H = R.h;
  const amp = R.w * 0.04, ph = rnd() * 6.28;
  const xAt = (y) => cx + amp * Math.sin(ph + (y - R.y) / H * Math.PI * 2);
  const pts = []; for (let i = 0; i <= 24; i++) { const y = R.y + i / 24 * H; pts.push([xAt(y), y]); }
  const leaves = [];
  const nL = 46 + Math.floor(rnd() * 8);
  for (let i = 0; i < nL; i++) {
    const y = R.y + (i + rnd() * 0.8) / nL * H;
    const sg = (i % 2 ? 1 : -1) * (rnd() < 0.15 ? -1 : 1);
    const depth = rnd();
    leaves.push({ y, sg, depth, L: lerp(0.08, 0.135, rnd()) * ppm, a: Math.PI + sg * lerp(0.22, 0.62, rnd()) });
  }
  leaves.sort((a, b) => a.depth - b.depth);
  const half = Math.floor(leaves.length * 0.45);
  for (const lf of leaves) lf.seed = rnd.int(1, 1e9);
  const drawL = (lf, dy) => {
    const r = rng(lf.seed);            // identical leaf for every tiled copy
    const shade = lerp(0.7, 1.05, lf.depth);
    const or = orient(r, { roll: 0.75, pitch: 0.35 });
    const col = r() < 0.06 ? G(52, 62, 40, 50, 36, 42)(r) : variant % 2 ? G(74, 86, 34, 46, 30, 38)(r) : G(78, 92, 30, 42, 27, 35)(r);
    leafAt(D, xAt(lf.y), lf.y + dy, lf.a, { shape: 'lance', L: lf.L, W: lf.L * lerp(0.1, 0.14, r()), fw: or.fw, fl: or.fl, col: [col[0], col[1], col[2] * shade], o: { serr: 0.05, teeth: 30, vein: 0.14, holes: 0.03, spots: 1, curl: 0.35, transl: 1, fold: 0.3 }, roll: or.roll, pitch: or.pitch, under: r() < 0.22 }, r, pat);
  };
  const copies = (lf) => { const c = [0]; if (lf.y + lf.L * 1.05 > R.y + H) c.push(-H); if (lf.y - lf.L * 0.2 < R.y) c.push(H); return c; };
  // back leaves, then the whip, then front leaves; leaves crossing an edge are repeated one period away (seamless tiling)
  for (let i = 0; i < half; i++) for (const dy of copies(leaves[i])) drawL(leaves[i], dy);
  twig(D, pts, 0.0035 * ppm, 0.0035 * ppm, variant % 2 ? [55, 35, 34] : [40, 30, 30], 0.95);
  for (let i = half; i < leaves.length; i++) for (const dy of copies(leaves[i])) drawL(leaves[i], dy);
}
function paintPineTop(D, R, rnd) { // dense cushion of paired needles seen from above
  const cx = R.x + R.w / 2, cy = R.y + R.h * 0.52, Rr = Math.min(R.w, R.h) * 0.47;
  const tufts = [];
  for (let i = 0; i < 46; i++) { const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * Rr * 0.66; tufts.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.92, Rr * (0.2 + rnd() * 0.12)]); }
  tufts.sort((p, q) => Math.hypot(q[0] - cx, q[1] - cy) - Math.hypot(p[0] - cx, p[1] - cy));
  const needle = (tx, ty, a, len, w, hh, ss, ll, tipL) => {
    const ex = tx + Math.cos(a) * len, ey = ty + Math.sin(a) * len, bend = (rnd() - 0.5) * 0.3;
    const mx = tx + Math.cos(a + bend) * len * 0.55, my = ty + Math.sin(a + bend) * len * 0.55;
    const gr = D.c.createLinearGradient(tx, ty, ex, ey);
    gr.addColorStop(0, hsl(hh, ss, ll * 0.6)); gr.addColorStop(0.7, hsl(hh, ss, ll)); gr.addColorStop(1, hsl(hh - 14, ss + 6, tipL));
    D.c.strokeStyle = gr; D.c.lineWidth = w; D.c.lineCap = 'round';
    D.c.beginPath(); D.c.moveTo(tx, ty); D.c.quadraticCurveTo(mx, my, ex, ey); D.c.stroke();
    const t = (rnd() - 0.5) * 1.4;   // needle cylinder: random sideways facet
    D.n.strokeStyle = encN(-Math.sin(a) * t * 0.6, Math.cos(a) * t * 0.6 + 0.15, 0.35); D.n.lineWidth = w; D.n.lineCap = 'round';
    D.n.beginPath(); D.n.moveTo(tx, ty); D.n.quadraticCurveTo(mx, my, ex, ey); D.n.stroke();
  };
  for (const [tx, ty, r0] of tufts) for (let i = 0; i < 70; i++) { const a = rnd() * 6.283; needle(tx, ty, a, r0 * (0.5 + rnd() * 0.55), 2.4 + rnd() * 1.2, 100 + rnd() * 16, 28 + rnd() * 10, 8 + rnd() * 6, 12); }
  for (const [tx, ty, r0] of tufts) {
    for (let i = 0; i < 110; i++) { const a = rnd() * 6.283; needle(tx, ty, a, r0 * (0.55 + rnd() * 0.55), 1.8 + rnd() * 1.1, 96 + rnd() * 16, 30 + rnd() * 12, 13 + rnd() * 9, 24 + rnd() * 8); }
    D.c.fillStyle = hsl(28, 30, 24, 0.9); D.c.beginPath(); D.c.ellipse(tx, ty, r0 * 0.07, r0 * 0.07, 0, 0, 6.28); D.c.fill();
    if (rnd() < 0.5) { D.c.fillStyle = hsl(40, 25, 55, 0.9); D.c.beginPath(); D.c.ellipse(tx, ty - r0 * 0.05, r0 * 0.05, r0 * 0.12, 0, 0, 6.28); D.c.fill(); }   // pale candle bud
  }
}
function paintPineSide(D, R, rnd, pat) {
  const sprays = [[-0.38, 0.75, -0.07], [0.36, 0.75, 0.07], [0.0, 0.92, 0]];
  const cx = R.x + R.w / 2, base = R.y + R.h;
  for (const [ang, sc, dx] of sprays) {
    D.save(); D.translate(cx + dx * R.w, base); D.rotate(ang + (rnd() - 0.5) * 0.12); D.scale(sc, sc);
    const h = R.h;
    const pts = twigPts(0, -4, (rnd() - 0.5) * 0.2, h * 0.8, (rnd() - 0.5) * 0.3, 14);
    twig(D, pts, 7, 3, [22, 30, 22]);
    for (let i = 0; i < 420; i++) {
      const t = 0.1 + rnd() * 0.9; const q = at(pts, t); const sg = rnd() < 0.5 ? -1 : 1;
      const a = q.ang + sg * (0.35 + rnd() * 0.6); const len = h * (0.12 + rnd() * 0.1) * (0.6 + 0.4 * t);
      D.c.strokeStyle = hsl(96 + rnd() * 16, 30 + rnd() * 10, 11 + rnd() * 11); D.c.lineWidth = 1.5 + rnd(); D.c.lineCap = 'round';
      D.c.beginPath(); D.c.moveTo(q.x, q.y); D.c.lineTo(q.x + Math.sin(a) * len, q.y - Math.cos(a) * len); D.c.stroke();
      D.n.strokeStyle = encN(sg * 0.35 * Math.cos(a), sg * 0.35 * Math.sin(a), 0.35); D.n.lineWidth = 1.5; D.n.beginPath(); D.n.moveTo(q.x, q.y); D.n.lineTo(q.x + Math.sin(a) * len, q.y - Math.cos(a) * len); D.n.stroke();
    }
    D.restore();
  }
}
function paintBackground(D, R, rnd, dark) { // distant canopy clump: thousands of tiny leaf dabs, darker underneath
  const cx = R.x + R.w / 2, cy = R.y + R.h * 0.5;
  const lobes = [];
  for (let i = 0; i < 9; i++) { const a = rnd() * 6.283, d = Math.sqrt(rnd()) * R.w * 0.22; lobes.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.8 - R.h * 0.04, R.w * (0.16 + rnd() * 0.1)]); }
  const N = 5200;
  for (let i = 0; i < N; i++) {
    const lb = lobes[i % lobes.length];
    const a = rnd() * 6.283, d = Math.pow(rnd(), 0.6) * lb[2];
    const x = lb[0] + Math.cos(a) * d, y = lb[1] + Math.sin(a) * d * 0.85;
    const v = (y - (cy - R.h * 0.3)) / (R.h * 0.6);      // 0 top .. 1 bottom
    const edge = d / lb[2];
    const l = (dark ? 25 : 31) * lerp(1.15, 0.6, clamp(v, 0, 1)) * lerp(0.8, 1.05, edge) * (0.85 + rnd() * 0.3);
    const s = 3 + rnd() * 3.5;
    D.c.fillStyle = hsl((dark ? 104 : 88) + (rnd() - 0.5) * 14, (dark ? 30 : 36) + rnd() * 10, l);
    D.c.beginPath(); D.c.ellipse(x, y, s, s * 0.55, rnd() * 3.14, 0, 6.283); D.c.fill();
    D.n.fillStyle = encN(Math.cos(a) * edge * 0.6 + (rnd() - 0.5) * 0.5, Math.sin(a) * edge * 0.6 + (rnd() - 0.5) * 0.5, 0.6);
    D.n.beginPath(); D.n.ellipse(x, y, s, s * 0.55, 0, 0, 6.283); D.n.fill();
  }
  // a few dark twig gaps
}
function paintCrapeFlower(D, R, rnd, pat) { // conical panicle of crinkled mauve-pink flowers
  const cx = R.x + R.w / 2, base = R.y + R.h - 4, w = R.w, h = R.h;
  const pts = twigPts(cx, base, 0, h * 0.9, (rnd() - 0.5) * 0.2, 12);
  twig(D, pts, 3, 1.2, [80, 25, 32]);
  for (const sg of [-1, 1]) { const q = at(pts, 0.12); leafAt(D, q.x, q.y, q.ang + sg * 0.9, { shape: 'elliptic', L: h * 0.14, W: h * 0.08, col: [94, 40, 28], o: { transl: 0.9 }, roll: 0.2 * sg }, rnd, pat); }
  for (let i = 0; i < 90; i++) {
    const t = 0.25 + Math.pow(rnd(), 0.8) * 0.75; const q = at(pts, t);
    const spread = (1 - t) * w * 0.42 + 6;
    const fx = q.x + (rnd() - 0.5) * 2 * spread, fy = q.y + (rnd() - 0.5) * 12, fr = 5 + rnd() * 7;
    const hh = 300 + rnd() * 22, ll = 56 + rnd() * 16;
    D.n.fillStyle = encN((rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6, 0.75); D.n.beginPath(); D.n.arc(fx, fy, fr * 1.05, 0, 6.283); D.n.fill();
    for (let p = 0; p < 6; p++) {
      const a = p / 6 * 6.28 + rnd();
      D.c.fillStyle = hsl(hh, 30 + rnd() * 16, ll - rnd() * 8, 0.95);
      D.c.beginPath(); D.c.ellipse(fx + Math.cos(a) * fr * 0.55, fy + Math.sin(a) * fr * 0.55, fr * 0.5, fr * 0.36, a, 0, 6.28); D.c.fill();
    }
    D.c.fillStyle = hsl(50, 70, 55); D.c.beginPath(); D.c.arc(fx, fy, 1.6, 0, 6.28); D.c.fill();
  }
}
function paintWingnutFruit(D, R, rnd) { // hanging string of winged nutlets (枫杨果序)
  const cx = R.x + R.w / 2, base = R.y + R.h - 4, w = R.w, h = R.h;
  const pts = twigPts(cx, base, 0, h - 12, (rnd() - 0.5) * 0.15, 16);
  twig(D, pts, 2.4, 1.2, [75, 25, 30]);
  for (let i = 0; i < 18; i++) {
    const t = 0.1 + i / 18 * 0.88; const q = at(pts, t); const sg = i % 2 ? 1 : -1;
    const nx = q.x + sg * 5, ny = q.y, ww = w * 0.2 * (0.8 + rnd() * 0.3);
    for (const s2 of [-1, 1]) {
      D.c.fillStyle = hsl(72 + rnd() * 10, 38, 40 + rnd() * 8, 0.95);
      D.c.beginPath(); D.c.ellipse(nx + s2 * ww * 0.55, ny - ww * 0.35, ww * 0.62, ww * 0.2, s2 * 0.75, 0, 6.28); D.c.fill();
      D.n.fillStyle = encN(s2 * 0.3, -0.2, 0.9); D.n.beginPath(); D.n.ellipse(nx + s2 * ww * 0.55, ny - ww * 0.35, ww * 0.62, ww * 0.2, s2 * 0.75, 0, 6.28); D.n.fill();
    }
    D.c.fillStyle = hsl(60, 25, 32); D.c.beginPath(); D.c.ellipse(nx, ny, 3.5, 4.5, 0, 0, 6.28); D.c.fill();
  }
}
// r6: the borrowed-scenery clump cells are RENDERED from 3-D leaf geometry (no 2-D brush spray): blades of the species
// outline sit on twigs radiating through a lumpy 3-D clump (5-8 sub-lobes, leaves crowded toward each lobe's shell),
// projected orthographically and painted back to front; each leaf's foreshortening, underside and normal-atlas tilt
// come from its real 3-D frame (normal out of its lobe + up, random spread) and its value from an overcast sky term x
// the depth inside the clump (lit shell, dark core, gaps showing the inner twigs).
function clump3D(D, R, rnd, pat, P, o = {}) {
  const ppm = R.h / P.m, rad = P.m * 0.4;   // r6 h8: 0.47 -> 0.4 (room for the shoots / lumps inside the cell)
  const cx = R.x + R.w / 2, cy = R.y + R.h / 2;
  const nrm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const rdir = () => { const z = rnd() * 2 - 1, a = rnd() * 6.2832, s = Math.sqrt(1 - z * z); return [Math.cos(a) * s, z, Math.sin(a) * s]; };
  const lobes = [];
  const nL = 5 + Math.floor(rnd() * 4);
  for (let i = 0; i < nL; i++) {
    const d = rdir(); d[1] = Math.abs(d[1]) * 0.8 - 0.1;
    const dn = nrm(d), off = rad * lerp(0.38, 0.55, rnd());
    lobes.push({ c: [dn[0] * off, dn[1] * off * 0.8 + rad * 0.02, dn[2] * off * 0.6], r: rad * lerp(0.4, 0.55, rnd()) });
  }
  lobes.push({ c: [0, rad * 0.12, 0], r: rad * 0.62 });
  // inner twigs (painted first: they show through the gaps)
  for (const lb of lobes) {
    const n = 2 + Math.floor(rnd() * 3);
    for (let k = 0; k < n; k++) {
      const e = [lb.c[0] + (rnd() - 0.5) * lb.r, lb.c[1] + (rnd() - 0.3) * lb.r, 0];
      const x0 = cx + (rnd() - 0.5) * rad * 0.4 * ppm, y0 = cy + rad * lerp(0.15, 0.4, rnd()) * ppm;   // limbs inside the clump (no stem bundle)
      const x1 = cx + e[0] * ppm, y1 = cy - e[1] * ppm;
      const pts = []; for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push([lerp(x0, x1, t) + Math.sin(t * 3.1) * (rnd() - 0.5) * 6, lerp(y0, y1, t)]); }
      twig(D, pts, P.twigW * ppm * 5, P.twigW * ppm * 1.4, P.twigCol, 0.5);
    }
  }
  // r6 h8: ragged silhouettes. Spherical lobe shells drew round discs against the sky (pavilion / neCorner views):
  // each lobe now has a lumpy radius (a few random bulges), holes in its shell and outward SHOOTS with leaves along
  // them (35 % of the leaves), so the clump outline is broken by protruding sprays and gaps like a real crown part
  for (const lb of lobes) {
    lb.lump = Array.from({ length: 4 }, () => ({ d: rdir(), k: lerp(0.18, 0.45, rnd()), p: lerp(2, 6, rnd()) }));
    lb.holes = Array.from({ length: 2 + Math.floor(rnd() * 2) }, () => rdir());
    const out = nrm([lb.c[0] + 1e-3, lb.c[1], lb.c[2]]);
    lb.shoots = Array.from({ length: 6 + Math.floor(rnd() * 4) }, () => { const q = rdir(); return { d: nrm([q[0] + out[0] * 0.8, q[1] + out[1] * 0.8 + 0.15, q[2] + out[2] * 0.8]), len: lb.r * lerp(1.05, 1.4, rnd()) }; });
    for (const sh of lb.shoots) {   // the shoot's bare twig (painted under the leaves; shows between them at the tip)
      const pts = []; for (let i = 0; i <= 6; i++) { const t = lerp(0.35, 1.0, i / 6); pts.push([cx + (lb.c[0] + sh.d[0] * sh.len * t) * ppm, cy - (lb.c[1] + sh.d[1] * sh.len * t) * ppm]); }
      if (pts.every(([x, y]) => inShape(R, x, y, 0.96))) twig(D, pts, P.twigW * ppm * 2.2, P.twigW * ppm * 0.9, P.twigCol, 0.5);
    }
  }
  const lumpR = (lb, d) => { let k = 0.8; for (const q of lb.lump) k += q.k * Math.pow(Math.max(0, d[0] * q.d[0] + d[1] * q.d[1] + d[2] * q.d[2]), q.p); return k; };
  const sky = nrm([0.25, 1, 0.45]);
  const leaves = [];
  const N = o.n ?? 2400;
  for (let i = 0; i < N; i++) {
    const lb = lobes[i % lobes.length];
    let d = rdir(), depth = Math.pow(rnd(), 0.3), p;   // crowded toward the lobe shell
    if (rnd() < 0.35) {   // along an outward shoot
      const sh = lb.shoots[Math.floor(rnd() * lb.shoots.length)], t = lerp(0.4, 1.0, Math.pow(rnd(), 0.7)), j = lb.r * 0.14 * (1.15 - t);
      p = [lb.c[0] + sh.d[0] * sh.len * t + (rnd() - 0.5) * j, lb.c[1] + sh.d[1] * sh.len * t + (rnd() - 0.5) * j, lb.c[2] + sh.d[2] * sh.len * t + (rnd() - 0.5) * j];
      d = nrm([sh.d[0] + (rnd() - 0.5) * 0.6, sh.d[1] + (rnd() - 0.5) * 0.6, sh.d[2] + (rnd() - 0.5) * 0.6]); depth = 1;
    } else {
      if (depth > 0.62 && lb.holes.some((h) => d[0] * h[0] + d[1] * h[1] + d[2] * h[2] > 0.86) && rnd() < 0.85) continue;   // gaps in the shell
      const rr = lb.r * depth * lumpR(lb, d);
      p = [lb.c[0] + d[0] * rr, lb.c[1] + d[1] * rr * 0.85, lb.c[2] + d[2] * rr];
    }
    const sx = cx + p[0] * ppm, sy = cy - p[1] * ppm;
    if (!inShape(R, sx, sy, 0.98)) continue;
    // inside the whole clump? (leaves buried in another lobe stay dark)
    let cover = 0;
    for (const q of lobes) { const dd = Math.hypot(p[0] - q.c[0], (p[1] - q.c[1]) / 0.85, p[2] - q.c[2]) / q.r; cover = Math.max(cover, 1 - dd); }
    const n = nrm([d[0] * 0.8 + (rnd() - 0.5) * 0.9, d[1] * 0.8 + 0.45 + (rnd() - 0.5) * 0.6, d[2] * 0.8 + (rnd() - 0.5) * 0.9]);
    const ref = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let ax = nrm(cross(n, ref)); const a2 = rnd() * 6.2832, bx = cross(n, ax);
    ax = nrm([ax[0] * Math.cos(a2) + bx[0] * Math.sin(a2), ax[1] * Math.cos(a2) + bx[1] * Math.sin(a2) - 0.25, ax[2] * Math.cos(a2) + bx[2] * Math.sin(a2)]);
    const light = clamp(0.3 + 0.7 * Math.max(0, n[0] * sky[0] + n[1] * sky[1] + n[2] * sky[2]), 0, 1) * lerp(1, 0.38, clamp(cover * 1.6, 0, 1));
    leaves.push({ p, n, ax, sx, sy, light });
  }
  leaves.sort((a, b) => a.p[2] - b.p[2]);   // back to front (+z toward the viewer)
  for (const lf of leaves) {
    const { n, ax } = lf;
    const sl = Math.hypot(ax[0], ax[1]);   // tip foreshortening on screen
    const ang = Math.atan2(ax[0], ax[1]);  // canvas angle of the tip (leaf tip is local -y)
    const wv = cross(ax, n), sw = Math.hypot(wv[0], wv[1]);
    const Lm = lerp(P.L[0], P.L[1], rnd());
    const ca = Math.cos(ang), sa = Math.sin(ang);
    // the visible side's real normal as tangent tilt in the leaf's local frame (canvas: x right, y down; paintLeaf
    // encodes across * xdir + alongTip * tipdir, xdir = (cos, sin), tipdir = (sin, -cos))
    const vs = n[2] < 0 ? -1 : 1, ncx = n[0] * vs, ncy = -n[1] * vs;
    const across = clamp(ncx * ca + ncy * sa, -0.95, 0.95), alongTip = clamp(ncx * sa - ncy * ca, -0.95, 0.95);
    const col = P.col(rnd, rnd());
    const shade = lerp(P.back ?? 0.55, 1.08, lf.light);
    leafAt(D, lf.sx, lf.sy, ang, { shape: P.shape, L: Lm * ppm, W: Lm * ppm * (P.ar ?? 0.5) * (0.9 + rnd() * 0.2), fw: Math.max(0.22, sw), fl: Math.max(0.3, sl),
      col: [col[0] + (rnd() - 0.5) * (P.hueVar ?? 6), col[1], col[2] * shade], o: { ...P.leaf, fold: 0, holes: 0.02, spots: 0, yellow: 0.02 }, roll: Math.asin(across), pitch: Math.asin(alongTip), under: n[2] < 0 }, rnd, pat);
  }
}
function paintMaple2(D, R, rnd, pat) { // second red-maple cluster: fewer, more layered horizontal tiers
  cluster(D, R, rnd, pat, { ...SP.mapleRed, twigs: 6, spread: 0.7, len: [0.55, 0.9], col: mixCol(G(350, 362, 48, 58, 21, 28), [[0.3, G(10, 20, 50, 60, 28, 34)]]) });
}

// ------------------------------------------------------------------ strip painting + post
const PAINT = (name) => {
  if (name.startsWith('willow') && name.length === 7) return (D, R, rnd, pat) => paintWillowStrip(D, R, rnd, pat, name.charCodeAt(6) - 65);
  if (name === 'pineTop') return (D, R, rnd) => paintPineTop(D, R, rnd);
  if (name === 'pineSide') return paintPineSide;
  if (name === 'background') return (D, R, rnd, pat) => clump3D(D, R, rnd, pat, { ...SP.hackberry, m: 2.4, L: [0.06, 0.1], back: 0.42 }, { n: 3800 });
  if (name === 'background2') return (D, R, rnd, pat) => clump3D(D, R, rnd, pat, { ...SP.camphor, m: 2.4, L: [0.07, 0.11], back: 0.4 }, { n: 3400 });
  if (name === 'crapeFlower') return paintCrapeFlower;
  if (name === 'wingnutFruit') return (D, R, rnd) => paintWingnutFruit(D, R, rnd);
  if (name === 'mapleRed2') return paintMaple2;
  const key = name === 'camphor2' ? 'camphor' : name === 'hackberry2' ? 'hackberry' : name;
  const P0 = SP[key];
  if (!P0) return null;
  const P = { ...P0, extra: speciesExtra(name) };
  if (name === 'camphor2') { P.twigs = 7; P.spread = 0.7; P.len = [0.55, 0.92]; }
  if (name === 'hackberry2') { P.twigs = 8; P.spread = 0.7; P.len = [0.55, 0.9]; P.back = 0.58; }
  return (D, R, rnd, pat) => cluster(D, R, rnd, pat, P);
};

const SEEDS = {};
Object.keys(CELLS).forEach((k, i) => { SEEDS[k] = 1000 + i * 7919; });

/** sRGB byte -> linear float LUT and back */
const S2L = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; S2L[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
const L2S = (v) => { v = v <= 0 ? 0 : v >= 1 ? 1 : v; return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255); };
const L2S_LUT = new Uint8Array(4097); for (let i = 0; i <= 4096; i++) L2S_LUT[i] = L2S(i / 4096);
const l2s = (v) => L2S_LUT[(v <= 0 ? 0 : v >= 1 ? 4096 : (v * 4096) | 0)];

/** push-pull fill of unknown (alpha<=thr) texels inside a rect, for RGB planes of an RGBA8 buffer */
function pushPull(buf, W, x0, y0, w, h, alphaBuf, thr, linear) {
  // level 0 premultiplied by known mask
  const levels = [];
  let lw = w, lh = h;
  let cr = new Float32Array(lw * lh), cg = new Float32Array(lw * lh), cb = new Float32Array(lw * lh), cw = new Float32Array(lw * lh);
  for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
    const i = ((y0 + y) * W + x0 + x) * 4, j = y * lw + x;
    if (alphaBuf[i + 3] > thr) { const r = linear ? S2L[buf[i]] : buf[i] / 255, g = linear ? S2L[buf[i + 1]] : buf[i + 1] / 255, b = linear ? S2L[buf[i + 2]] : buf[i + 2] / 255; cr[j] = r; cg[j] = g; cb[j] = b; cw[j] = 1; }
  }
  levels.push({ w: lw, h: lh, cr, cg, cb, cw });
  while (lw > 1 || lh > 1) {
    const nw = Math.max(1, lw >> 1), nh = Math.max(1, lh >> 1);
    const nr = new Float32Array(nw * nh), ng = new Float32Array(nw * nh), nb = new Float32Array(nw * nh), nwt = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const xx = Math.min(lw - 1, x * 2 + dx), yy = Math.min(lh - 1, y * 2 + dy), j = yy * lw + xx;
        const wt = cw[j]; sr += cr[j] * wt; sg += cg[j] * wt; sb += cb[j] * wt; sw += wt;
      }
      const j = y * nw + x;
      if (sw > 0) { nr[j] = sr / sw; ng[j] = sg / sw; nb[j] = sb / sw; nwt[j] = Math.min(1, sw); }
    }
    lw = nw; lh = nh; cr = nr; cg = ng; cb = nb; cw = nwt;
    levels.push({ w: lw, h: lh, cr, cg, cb, cw });
  }
  // pull: fill unknowns from the coarser level (bilinear)
  for (let k = levels.length - 2; k >= 0; k--) {
    const L = levels[k], C = levels[k + 1];
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
      const j = y * L.w + x; const wt = L.cw[j];
      if (wt >= 1) continue;
      const fx = clamp((x + 0.5) / 2 - 0.5, 0, C.w - 1), fy = clamp((y + 0.5) / 2 - 0.5, 0, C.h - 1);
      const x0c = Math.floor(fx), y0c = Math.floor(fy), x1c = Math.min(C.w - 1, x0c + 1), y1c = Math.min(C.h - 1, y0c + 1), tx = fx - x0c, ty = fy - y0c;
      const s = (arr) => (arr[y0c * C.w + x0c] * (1 - tx) + arr[y0c * C.w + x1c] * tx) * (1 - ty) + (arr[y1c * C.w + x0c] * (1 - tx) + arr[y1c * C.w + x1c] * tx) * ty;
      L.cr[j] = L.cr[j] * wt + s(C.cr) * (1 - wt); L.cg[j] = L.cg[j] * wt + s(C.cg) * (1 - wt); L.cb[j] = L.cb[j] * wt + s(C.cb) * (1 - wt); L.cw[j] = 1;
    }
  }
  const L0 = levels[0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((y0 + y) * W + x0 + x) * 4, j = y * w + x;
    if (alphaBuf[i + 3] > thr) continue;
    if (linear) { buf[i] = l2s(L0.cr[j]); buf[i + 1] = l2s(L0.cg[j]); buf[i + 2] = l2s(L0.cb[j]); }
    else { buf[i] = Math.round(L0.cr[j] * 255); buf[i + 1] = Math.round(L0.cg[j] * 255); buf[i + 2] = Math.round(L0.cb[j] * 255); }
  }
}

/**
 * Paint one horizontal strip (0..3). mk(w,h) -> canvas (OffscreenCanvas). Returns
 * { strip, levels: [{ w, h, color: Uint8Array, normal: Uint8Array }], coverage: {cell: c0}, ms }
 */
export function paintStrip(strip, mk) {
  const t0 = performance.now();
  const W = ATLAS_SIZE, H = STRIP_H, yOff = strip * STRIP_H;
  const cvC = mk(W, H), cvN = mk(W, H);
  const gc = cvC.getContext('2d', { willReadFrequently: true }), gn = cvN.getContext('2d', { willReadFrequently: true });
  const D = new Dual(gc, gn);
  const pat = gc.createPattern(makeNoiseCanvas(mk, 91), 'repeat');
  gn.fillStyle = encN(0, 0, 0.6); gn.fillRect(0, 0, W, H);   // neutral normal + mid translucency where nothing is painted
  const cells = Object.entries(CELLS).filter(([, k]) => k.y * UNIT >= yOff && k.y * UNIT < yOff + H);
  const cellMs = {};
  for (const [name, k] of cells) {
    const fn = PAINT(name); if (!fn) continue;
    const x0 = k.x * UNIT, y0 = k.y * UNIT - yOff, w = k.w * UNIT, h = k.h * UNIT;
    const rnd = rng(SEEDS[name]);
    const tc = performance.now();
    D.save();
    if (k.tile) { D.clipRect(x0 + 3, y0, w - 6, h); fn(D, { x: x0 + 4, y: y0, w: w - 8, h }, rnd, pat); }
    else { D.clipRect(x0 + 9, y0 + 9, w - 18, h - 18); fn(D, { x: x0 + 14, y: y0 + 14, w: w - 28, h: h - 28 }, rnd, pat); }
    D.restore();
    cellMs[name] = Math.round(performance.now() - tc);
  }
  const tPaint = performance.now() - t0;
  const color = new Uint8Array(gc.getImageData(0, 0, W, H).data.buffer);
  const normal = new Uint8Array(gn.getImageData(0, 0, W, H).data.buffer);
  // dilation per cell (colour in linear light, normals raw); normal alpha := colour alpha
  for (const [, k] of cells) {
    const x0 = k.x * UNIT, y0 = k.y * UNIT - yOff, w = k.w * UNIT, h = k.h * UNIT;
    pushPull(color, W, x0, y0, w, h, color, 24, true);
  }
  for (let i = 3; i < normal.length; i += 4) normal[i] = 255;
  // coverage targets (alpha >= 0.5 at level 0)
  const cov = {};
  for (const [name, k] of cells) {
    const x0 = k.x * UNIT, y0 = k.y * UNIT - yOff, w = k.w * UNIT, h = k.h * UNIT;
    let c = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (color[((y0 + y) * W + x0 + x) * 4 + 3] >= 128) c++;
    cov[name] = c / (w * h);
  }
  // mip chain
  const levels = [{ w: W, h: H, color, normal }];
  let pw = W, ph = H, pc = color, pn = normal;
  let pa = new Float32Array(W * H); for (let i = 0; i < W * H; i++) pa[i] = color[i * 4 + 3] / 255;   // unscaled alpha pyramid
  let lvl = 0;
  while (ph > 1) {
    lvl++;
    const nw = pw >> 1, nh = ph >> 1;
    const nc = new Uint8Array(nw * nh * 4), nn = new Uint8Array(nw * nh * 4), na = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const i00 = ((y * 2) * pw + x * 2), i01 = i00 + 1, i10 = i00 + pw, i11 = i10 + 1, o = (y * nw + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        nc[o + ch] = l2s((S2L[pc[i00 * 4 + ch]] + S2L[pc[i01 * 4 + ch]] + S2L[pc[i10 * 4 + ch]] + S2L[pc[i11 * 4 + ch]]) * 0.25);
        nn[o + ch] = (pn[i00 * 4 + ch] + pn[i01 * 4 + ch] + pn[i10 * 4 + ch] + pn[i11 * 4 + ch] + 2) >> 2;
      }
      nn[o + 3] = 255;
      na[y * nw + x] = (pa[i00] + pa[i01] + pa[i10] + pa[i11]) * 0.25;
    }
    // coverage-preserving alpha scale per cell
    const hist = new Uint32Array(256);
    for (const [name, k] of cells) {
      const s = 1 << lvl;
      const x0 = (k.x * UNIT) / s, y0 = (k.y * UNIT - yOff) / s, w = Math.max(1, (k.w * UNIT) / s), h = Math.max(1, (k.h * UNIT) / s);
      const X0 = Math.floor(x0), Y0 = Math.floor(y0), X1 = Math.min(nw, Math.ceil(x0 + w)), Y1 = Math.min(nh, Math.ceil(y0 + h));
      hist.fill(0); let n = 0;
      for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) { hist[Math.min(255, Math.round(na[y * nw + x] * 255))]++; n++; }
      const target = cov[name] * n;
      let acc = 0, thr = 128;
      for (let t = 255; t >= 1; t--) { acc += hist[t]; if (acc >= target) { thr = t; break; } }
      const scale = cov[name] > 0.002 ? clamp(127.5 / Math.max(thr, 1), 0.5, 4) : 1;
      for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) nc[(y * nw + x) * 4 + 3] = Math.min(255, Math.round(na[y * nw + x] * 255 * scale));
    }
    levels.push({ w: nw, h: nh, color: nc, normal: nn });
    pw = nw; ph = nh; pc = nc; pn = nn; pa = na;
  }
  return { strip, levels, coverage: cov, ms: Math.round(performance.now() - t0), paintMs: Math.round(tPaint), cellMs };
}

// ================================================================== r3b: single-leaf BLADE atlas (true leaf geometry)
// One leaf per 256-px cell, petiole joint at the cell's origin point, tip toward -y (canvas up). Per species 4 variants:
// 0 / 1 healthy (two seeds, the second a little younger and yellower), 2 aged (necrosis patch, more insect holes and rust
// spots), 3 dead / dry (ochre-brown, for dead leaves in crowns and the litter). Cell 72 = twig / petiole bark (opaque,
// neutral: tinted per species by the instance colour). Normals: flat blade (the geometry folds and curls) + vein relief
// from a high-passed luminance (veins are painted lighter), translucency in B. Coverage-preserving alpha mips per cell.
export const BLADE = { W: 2048, H: 2560, CELL: 256, COLS: 8, VARIANTS: 4, TWIG: 79, SPRIG0: 76 };   // fix1: 76-78 background-grove sprigs
export const BG_SPRIG = ['camphor', 'hackberry', 'zelkova'];   // r5: twig moved to the last cell (pine needles at 72-75)
export const BLADE_SPECIES = ['hackberry', 'zelkova', 'camphor', 'ginkgo', 'wingnut', 'magnolia', 'loquat', 'osmanthus', 'mapleRed', 'mapleGreen',
  'mapleOrange', 'plum', 'crape', 'crabapple', 'pomegranateA', 'wintersweet', 'willowSpray', 'podocarpus', 'pineNeedle'];

function paintNeedleFan(D, x0, y0, variant, rnd) {
  // a fascicle fan: ~26 paired needles from a 1-2 cm stretch of shoot, splayed +-20 deg, stiff, slightly twisted and
  // curved, dark glossy green with a paler ridge line; older fans have yellow-brown tips, variant 3 is a dead brown fan
  const C = BLADE.CELL, ox = x0 + C / 2, oy = y0 + C - 10, L = C - 24;
  const c = D.c, n = D.n;
  const N = 24 + Math.floor(rnd() * 6);
  const ns = [];
  for (let i = 0; i < N; i++) ns.push({ a: (rnd() - 0.5) * 0.7 + (rnd() - 0.5) * 0.12, y0: -rnd() * L * 0.07, len: L * (0.78 + rnd() * 0.2), d: rnd() });
  ns.sort((p, q) => p.d - q.d);   // back needles first (darker)
  for (const nd of ns) {
    const bx = ox + (rnd() - 0.5) * 6, by = oy + nd.y0;
    const ex = bx + Math.sin(nd.a) * nd.len, ey = by - Math.cos(nd.a) * nd.len;
    const bend = (rnd() - 0.5) * 0.18;
    const mx = bx + Math.sin(nd.a + bend) * nd.len * 0.55, my = by - Math.cos(nd.a + bend) * nd.len * 0.55;
    const dead = variant === 3 || (variant === 2 && rnd() < 0.12);
    const hh = dead ? 30 + rnd() * 8 : 98 + rnd() * 14, ss = dead ? 38 + rnd() * 10 : 30 + rnd() * 12;
    const ll = (dead ? 26 + rnd() * 8 : 13 + rnd() * 8) * (0.75 + 0.35 * nd.d);
    const tipY = variant >= 2 ? 0.3 + rnd() * 0.25 : rnd() < 0.3 ? 0.08 : 0.03;   // brown tip fraction
    const gr = c.createLinearGradient(bx, by, ex, ey);
    gr.addColorStop(0, hsl(hh, ss, ll * 0.7)); gr.addColorStop(Math.max(0.05, 1 - tipY - 0.05), hsl(hh, ss, ll));
    gr.addColorStop(1 - tipY, hsl(dead ? hh : 42, dead ? ss : 34, dead ? ll : ll * 1.5)); gr.addColorStop(1, hsl(34, 30, dead ? ll * 0.8 : 22));
    const w = 3.2 + rnd() * 1.4;
    c.lineCap = 'round'; c.strokeStyle = gr; c.lineWidth = w;
    c.beginPath(); c.moveTo(bx, by); c.quadraticCurveTo(mx, my, ex, ey); c.stroke();
    c.strokeStyle = hsl(hh - 4, ss - 6, ll * 1.5, 0.55); c.lineWidth = Math.max(1, w * 0.3);   // ridge highlight
    c.beginPath(); c.moveTo(bx + 0.6, by); c.quadraticCurveTo(mx + 0.6, my, ex, ey); c.stroke();
    // cylinder: sideways facet normals (left / right half), low translucency (thick waxy needles)
    const sx = Math.cos(nd.a), sy = Math.sin(nd.a);
    for (const sg of [-1, 1]) {
      n.strokeStyle = encN(sg * 0.5 * sx, -sg * 0.5 * sy + 0.1, 0.3);   // canvas y down -> tangent v up n.lineWidth = w * 0.55; n.lineCap = 'round';
      n.beginPath(); n.moveTo(bx + sg * w * 0.22 * sx, by + sg * w * 0.22 * sy); n.quadraticCurveTo(mx + sg * w * 0.22 * sx, my + sg * w * 0.22 * sy, ex, ey); n.stroke();
    }
  }
  // the papery sheath at the base of the fascicles
  c.fillStyle = hsl(30, 22, 30, 0.95); c.beginPath(); c.ellipse(ox, oy - L * 0.03, 4, L * 0.05, 0, 0, 6.283); c.fill();
  return { ox: ox - x0, oy: oy - y0 };
}
function paintBladeCell(D, x0, y0, key, variant, rnd, pat) {
  const P = SP[key]; const C = BLADE.CELL;
  const shape = P.shape;
  if (shape === 'needles') return paintNeedleFan(D, x0, y0, variant, rnd);
  const round = shape === 'palmate' || shape === 'fan';
  let ox = x0 + C / 2, oy = y0 + C - 10, L, W;
  if (shape === 'palmate') { L = C * 0.46; oy = y0 + C * 0.66; W = 0; }
  else if (shape === 'fan') { L = C * 0.5; oy = y0 + C * 0.74; W = 0; }
  else { L = Math.min(C - 22, (C - 24) / Math.max(0.2, P.ar * 1.08)); W = L * P.ar * (0.94 + rnd() * 0.1); }
  const o = { ...P.leaf, fold: 0, curl: (P.leaf?.curl ?? 0.12) * 0.6 };
  if (variant <= 1) { o.spots = 0; o.holes = 0; o.yellow = 0; }   // r5: healthy blades are clean (no stamped dot on every leaf)
  let col = P.col(rnd, 0.5);
  // r6 h8: a HEALTHY cell takes the palette's dominant colour (median hue of 5 draws from its own stream; rnd keeps its
  // sequence). One draw could land on a 6-10 % accent (red on the green maple) and then tint ~45 % of the tree's leaves
  if (variant <= 1) { const rr = rng(key + ':' + variant), smp = [col]; for (let k = 0; k < 4; k++) smp.push(P.col(rr, 0.5)); smp.sort((a, b) => a[0] - b[0]); col = smp[2]; }
  if (variant === 1) col = [col[0] - 5, col[1] + 3, col[2] + 4];
  if (variant === 2) { o.holes = 0.85; o.spots = (P.leaf?.spots ?? 3) * 3 + 2; o.yellow = 1; col = [col[0] - 8, col[1] - 6, col[2] + 2]; }
  if (variant === 3) {
    const red = key.startsWith('maple') && key !== 'mapleGreen';
    col = red ? [10 + rnd() * 14, 40 + rnd() * 10, 24 + rnd() * 6] : [28 + rnd() * 12, 34 + rnd() * 14, 25 + rnd() * 9];
    o.holes = 0.3; o.spots = 2; o.yellow = 0; o.transl = 0.25; o.vein = (P.leaf?.vein ?? 0.2) * 1.4;
  }
  D.save(); D.translate(ox, oy);
  paintLeaf(D, { shape, L, W, col, o, roll: 0, pitch: 0, under: false }, rnd, pat);
  if (variant === 3) { // dry leaf: darker mottling + paler patches
    const c = D.c; c.save(); c.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < 9; i++) {
      const x = (rnd() - 0.5) * (round ? L * 1.4 : W), y = -rnd() * L, rr = L * (0.05 + rnd() * 0.16);
      const g = c.createRadialGradient(x, y, 0, x, y, rr);
      const dk = rnd() < 0.6;
      g.addColorStop(0, dk ? hsl(24, 30, 14, 0.5) : hsl(40, 35, 46, 0.35)); g.addColorStop(1, hsl(30, 30, 30, 0));
      c.fillStyle = g; c.fillRect(x - rr, y - rr, rr * 2, rr * 2);
    }
    c.restore();
  }
  D.restore();
  return { ox: ox - x0, oy: oy - y0 };
}
// fix1 (V3b): a SPRIG of real leaf silhouettes (7 alternate leaves + a terminal one on a thin shoot, painted with the same
// leaf painter as the true-leaf blades) for the background groves beyond the walls: seen from 25-110 m one sprig is
// 8-20 px, so the groves get leaf-silhouette edges and depth from thousands of small crossed sprigs (leaves3d.js bgCrown)
// at a sixth of the instance count of single leaves. Origin = shoot base at the bottom centre (like a blade cell).
function paintSprigCell(D, x0, y0, key, rnd, pat) {
  const P = SP[key], C = BLADE.CELL;
  const ox = x0 + C / 2, oy = y0 + C - 8, len = C * 0.84, curve = (rnd() - 0.5) * 0.5;
  const pt = (t) => ({ x: ox + Math.sin(curve * t * 1.6) * len * 0.22 * t, y: oy - len * t });
  const angAt = (t) => { const a = pt(Math.max(0, t - 0.02)), b = pt(Math.min(1, t + 0.02)); return Math.atan2(b.x - a.x, a.y - b.y); };
  const c = D.c;
  c.save(); c.strokeStyle = 'rgb(86,76,64)'; c.lineCap = 'round'; c.lineWidth = 3;
  c.beginPath(); for (let i = 0; i <= 12; i++) { const q = pt(i / 12 * 0.97); if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); } c.stroke(); c.restore();
  const Lmax = C * 0.33, nL = 7, items = [];
  let side = rnd() < 0.5 ? 1 : -1;
  for (let i = 0; i < nL; i++) {
    const t = 0.2 + 0.72 * (i + (rnd() - 0.5) * 0.3) / (nL - 1), q = pt(t);
    const a = angAt(t) + side * lerp(0.55, 0.95, rnd()); side = -side;
    const size = Lmax * (t > 0.8 ? lerp(1, 0.72, (t - 0.8) / 0.2) : t < 0.32 ? 0.84 : 1) * lerp(0.86, 1.08, rnd());
    items.push({ q, a, size, t, under: rnd() < 0.22 });
  }
  { const q = pt(0.97); items.push({ q, a: angAt(0.97) + (rnd() - 0.5) * 0.3, size: Lmax * 0.78, t: 1, under: false }); }
  items.sort((p, q) => (q.under ? 1 : 0) - (p.under ? 1 : 0));   // undersides (paler, behind) first
  for (const it of items) {
    const or = orient(rnd, P);
    let col = P.col(rnd, 0.5);
    { const rr = rng(key + ':sprig'), smp = [col]; for (let k = 0; k < 4; k++) smp.push(P.col(rr, 0.5)); smp.sort((p, q) => p[0] - q[0]); col = smp[2]; }   // dominant colour (no accent leaves)
    const shade = lerp(0.84, 1.06, it.t) * lerp(0.94, 1.04, rnd());
    leafAt(D, it.q.x, it.q.y, it.a, { shape: P.shape, L: it.size, W: it.size * P.ar * (0.9 + rnd() * 0.2), fw: or.fw, fl: or.fl, col: [col[0] + (rnd() - 0.5) * 4, col[1], col[2] * shade], o: { ...P.leaf, fold: 0, holes: 0, spots: 0, yellow: 0 }, roll: or.roll, pitch: or.pitch, under: it.under }, rnd, pat);
  }
  return { ox: ox - x0, oy: oy - y0 };
}
function paintTwigCell(D, x0, y0, rnd) { // neutral bark of thin twigs / petioles: lengthwise striation + lenticels
  const C = BLADE.CELL, c = D.c;
  c.fillStyle = 'rgb(122,112,100)'; c.fillRect(x0, y0, C, C);
  for (let i = 0; i < 70; i++) {
    const x = x0 + rnd() * C; c.strokeStyle = rnd() < 0.5 ? 'rgba(60,52,44,0.25)' : 'rgba(170,160,145,0.18)';
    c.lineWidth = 1 + rnd() * 3; c.beginPath(); c.moveTo(x, y0); c.lineTo(x + (rnd() - 0.5) * 6, y0 + C); c.stroke();
  }
  for (let i = 0; i < 40; i++) { c.fillStyle = 'rgba(190,180,160,0.5)'; c.beginPath(); c.ellipse(x0 + rnd() * C, y0 + rnd() * C, 2 + rnd() * 2, 1, 0, 0, 6.283); c.fill(); }
  D.n.fillStyle = encN(0, 0, 0.04); D.n.fillRect(x0, y0, C, C);
}

/** Paint the blade atlas. mk(w,h) -> canvas. Returns { W, H, levels:[{w,h,color,normal}], cells:[{key,variant,x0,y0,ox,oy,Lpx,hw:[4]}], ms } */
export function paintBlades(mk) {
  const t0 = performance.now();
  const { W, H, CELL: C, COLS } = BLADE;
  const cvC = mk(W, H), cvN = mk(W, H);
  const gc = cvC.getContext('2d', { willReadFrequently: true }), gn = cvN.getContext('2d', { willReadFrequently: true });
  const D = new Dual(gc, gn);
  const pat = gc.createPattern(makeNoiseCanvas(mk, 97), 'repeat');
  gn.fillStyle = encN(0, 0, 0.6); gn.fillRect(0, 0, W, H);
  const cells = [];
  BLADE_SPECIES.forEach((key, si) => {
    for (let v = 0; v < BLADE.VARIANTS; v++) {
      const idx = si * BLADE.VARIANTS + v, x0 = (idx % COLS) * C, y0 = Math.floor(idx / COLS) * C;
      const rnd = rng(5000 + si * 131 + v * 17);
      D.save(); D.clipRect(x0 + 2, y0 + 2, C - 4, C - 4);
      const o = paintBladeCell(D, x0, y0, key, v, rnd, pat);
      D.restore();
      cells.push({ key, variant: v, idx, x0, y0, ox: o.ox, oy: o.oy });
    }
  });
  // fix1: background-grove sprigs (cells 76-78 = key 'bgSprig' variants 0 camphor-like, 1 hackberry-like, 2 zelkova-like)
  BG_SPRIG.forEach((sk, v) => {
    const idx = BLADE.SPRIG0 + v, x0 = (idx % COLS) * C, y0 = Math.floor(idx / COLS) * C;
    D.save(); D.clipRect(x0 + 2, y0 + 2, C - 4, C - 4);
    const o = paintSprigCell(D, x0, y0, sk, rng(9100 + v * 37), pat);
    D.restore();
    cells.push({ key: 'bgSprig', variant: v, idx, x0, y0, ox: o.ox, oy: o.oy });
  });
  { const idx = BLADE.TWIG, x0 = (idx % COLS) * C, y0 = Math.floor(idx / COLS) * C; paintTwigCell(D, x0, y0, rng(777)); cells.push({ key: '_twig', variant: 0, idx, x0, y0, ox: C / 2, oy: C, twig: true }); }
  const color = new Uint8Array(gc.getImageData(0, 0, W, H).data.buffer);
  const normal = new Uint8Array(gn.getImageData(0, 0, W, H).data.buffer);
  // envelope per cell (alpha >= 0.4): leaf length (origin -> highest texel) and half widths at v = 0, 1/3, 2/3, 1
  for (const k of cells) {
    if (k.twig) { k.Lpx = C; k.hw = [C / 2, C / 2, C / 2, C / 2]; continue; }
    const OX = k.x0 + k.ox, OY = k.y0 + k.oy;
    let top = OY;
    for (let y = k.y0; y < OY && top === OY; y++) for (let x = k.x0; x < k.x0 + C; x++) if (color[(y * W + x) * 4 + 3] >= 100) { top = y; break; }
    const Lpx = Math.max(8, OY - top + 2);
    const band = new Float32Array(13);   // max |x| per twelfth of the length
    for (let y = Math.max(k.y0, top - 1); y <= Math.min(k.y0 + C - 1, OY + 2); y++) {
      const v = (OY - y) / Lpx, b = clamp(Math.floor(v * 12), 0, 12);
      for (let x = k.x0; x < k.x0 + C; x++) if (color[(y * W + x) * 4 + 3] >= 100) band[b] = Math.max(band[b], Math.abs(x + 0.5 - OX));
    }
    const hw = [];
    for (let r = 0; r < 4; r++) { let m = 0; for (let b = Math.max(0, r * 4 - 4); b <= Math.min(12, r * 4 + 4); b++) m = Math.max(m, band[b]); hw.push(m * 1.04 + 2); }
    k.Lpx = Lpx; k.hw = hw;
  }
  // dilate colour per cell (no dark fringes under alpha-to-coverage)
  for (const k of cells) if (!k.twig) pushPull(color, W, k.x0, k.y0, C, C, color, 24, true);
  // vein relief: high-passed luminance -> tangent normal xy (veins are painted lighter = raised on the top side)
  {
    const lum = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) lum[i] = color[i * 4 + 3] > 60 ? (S2L[color[i * 4]] * 0.3 + S2L[color[i * 4 + 1]] * 0.59 + S2L[color[i * 4 + 2]] * 0.11) : 0;
    const blur = new Float32Array(W * H), tmpb = new Float32Array(W * H), R = 5;
    for (let y = 0; y < H; y++) { let s = 0; for (let x = -R; x <= R; x++) s += lum[y * W + clamp(x, 0, W - 1)]; for (let x = 0; x < W; x++) { tmpb[y * W + x] = s / (2 * R + 1); s += lum[y * W + Math.min(W - 1, x + R + 1)] - lum[y * W + Math.max(0, x - R)]; } }
    for (let x = 0; x < W; x++) { let s = 0; for (let y = -R; y <= R; y++) s += tmpb[clamp(y, 0, H - 1) * W + x]; for (let y = 0; y < H; y++) { blur[y * W + x] = s / (2 * R + 1); s += tmpb[Math.min(H - 1, y + R + 1) * W + x] - tmpb[Math.max(0, y - R) * W + x]; } }
    const hp = (j) => Math.sqrt(Math.max(0, lum[j])) - Math.sqrt(Math.max(0, blur[j]));
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x; if (color[i * 4 + 3] < 60) continue;
      const dx = hp(i + 1) - hp(i - 1), dy = hp(i + W) - hp(i - W);
      const nx = clamp(-dx * 9, -0.55, 0.55), ny = clamp(dy * 9, -0.55, 0.55);   // canvas y down -> tangent v up
      normal[i * 4] = Math.round(clamp((normal[i * 4] / 255 * 2 - 1) + nx, -1, 1) * 127.5 + 127.5);
      normal[i * 4 + 1] = Math.round(clamp((normal[i * 4 + 1] / 255 * 2 - 1) + ny, -1, 1) * 127.5 + 127.5);
    }
  }
  for (let i = 3; i < normal.length; i += 4) normal[i] = 255;
  const cov = cells.map((k) => { let c = 0; for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) if (color[((k.y0 + y) * W + k.x0 + x) * 4 + 3] >= 128) c++; return c / (C * C); });
  // mip chain (NPOT height is fine in WebGL2), coverage-preserving alpha per cell
  const levels = [{ w: W, h: H, color, normal }];
  let pw = W, ph = H, pc = color, pn = normal, lvl = 0;
  let pa = new Float32Array(W * H); for (let i = 0; i < W * H; i++) pa[i] = color[i * 4 + 3] / 255;
  while (pw > 1 || ph > 1) {
    lvl++;
    const nw = Math.max(1, pw >> 1), nh = Math.max(1, ph >> 1);
    const nc = new Uint8Array(nw * nh * 4), nn = new Uint8Array(nw * nh * 4), na = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const xa = Math.min(pw - 1, x * 2), xb = Math.min(pw - 1, x * 2 + 1), ya = Math.min(ph - 1, y * 2), yb = Math.min(ph - 1, y * 2 + 1);
      const i00 = ya * pw + xa, i01 = ya * pw + xb, i10 = yb * pw + xa, i11 = yb * pw + xb, o = (y * nw + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        nc[o + ch] = l2s((S2L[pc[i00 * 4 + ch]] + S2L[pc[i01 * 4 + ch]] + S2L[pc[i10 * 4 + ch]] + S2L[pc[i11 * 4 + ch]]) * 0.25);
        nn[o + ch] = (pn[i00 * 4 + ch] + pn[i01 * 4 + ch] + pn[i10 * 4 + ch] + pn[i11 * 4 + ch] + 2) >> 2;
      }
      nn[o + 3] = 255;
      na[y * nw + x] = (pa[i00] + pa[i01] + pa[i10] + pa[i11]) * 0.25;
      nc[o + 3] = Math.min(255, Math.round(na[y * nw + x] * 255));
    }
    const s = 1 << lvl, hist = new Uint32Array(256);
    cells.forEach((k, ci) => {
      if (k.twig || cov[ci] < 0.002) return;
      const X0 = Math.floor(k.x0 / s), Y0 = Math.floor(k.y0 / s), X1 = Math.min(nw, Math.ceil((k.x0 + C) / s)), Y1 = Math.min(nh, Math.ceil((k.y0 + C) / s));
      hist.fill(0); let n = 0;
      for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) { hist[Math.min(255, Math.round(na[y * nw + x] * 255))]++; n++; }
      const target = cov[ci] * n; let acc = 0, thr = 128;
      for (let t = 255; t >= 1; t--) { acc += hist[t]; if (acc >= target) { thr = t; break; } }
      const sc = clamp(127.5 / Math.max(thr, 1), 0.5, 4);
      for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) nc[(y * nw + x) * 4 + 3] = Math.min(255, Math.round(na[y * nw + x] * 255 * sc));
    });
    levels.push({ w: nw, h: nh, color: nc, normal: nn });
    pw = nw; ph = nh; pc = nc; pn = nn; pa = na;
  }
  return { W, H, levels, cells, ms: Math.round(performance.now() - t0) };
}
export { SP as LEAF_SP };
