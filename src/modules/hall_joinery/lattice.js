// Lattice (心仔) pattern generators. Each returns { bars, cells } in field coordinates
// (x: 0..W across, y: 0..H up). bars: {x0,y0,x1,y1,w,h} where h=1 marks "horizontal family"
// (set back a hair in depth so half-lapped crossings never z-fight). cells: open panes [x0,y0,x1,y1]
// (used to paint occasional re-papered panes in the paper texture).
import { rng } from '../../core/util.js';

const BW = 0.017; // default bar width (看面)

function gridCells(xs, ys) {
  const cells = [];
  for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < ys.length - 1; j++) cells.push([xs[i], ys[j], xs[i + 1], ys[j + 1]]);
  return cells;
}
const even = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);

/** 柳条式 (Ming "willow strip"): dense verticals, sparse horizontals.  园冶: 时遵柳条式 */
export function liutiao(W, H, o = {}) {
  const vs = o.vSpacing ?? 0.072, hs = o.hSpacing ?? 0.30, w = o.w ?? BW;
  const nv = Math.max(1, Math.round(W / vs)), nh = Math.max(1, Math.round(H / hs));
  const xs = even(0, W, nv), ys = even(0, H, nh);
  const bars = [];
  for (let i = 1; i < nv; i++) bars.push({ x0: xs[i], y0: 0, x1: xs[i], y1: H, w, h: 0 });
  for (let j = 1; j < nh; j++) bars.push({ x0: 0, y0: ys[j], x1: W, y1: ys[j], w, h: 1 });
  return { bars, cells: gridCells(xs, ys) };
}

/** 变柳条: verticals + horizontals where alternate rows are staggered half-bays (brick rhythm). */
export function liutiaoStagger(W, H, o = {}) {
  const vs = o.vSpacing ?? 0.085, hs = o.hSpacing ?? 0.16, w = o.w ?? BW;
  const nv = Math.max(2, Math.round(W / vs)), nh = Math.max(2, Math.round(H / hs));
  const xs = even(0, W, nv), ys = even(0, H, nh);
  const bars = [], cells = [];
  for (let j = 1; j < nh; j++) bars.push({ x0: 0, y0: ys[j], x1: W, y1: ys[j], w, h: 1 });
  for (let j = 0; j < nh; j++) {
    const off = (j % 2) ? 0.5 : 0;
    const xx = [0];
    for (let i = 1; i < nv + (off ? 1 : 0); i++) { const x = xs[0] + (i - off) * (W / nv); if (x > 0.02 && x < W - 0.02) xx.push(x); }
    xx.push(W);
    for (let i = 1; i < xx.length - 1; i++) bars.push({ x0: xx[i], y0: ys[j], x1: xx[i], y1: ys[j + 1], w, h: 0 });
    for (let i = 0; i < xx.length - 1; i++) cells.push([xx[i], ys[j], xx[i + 1], ys[j + 1]]);
  }
  return { bars, cells };
}

/** 方格眼 square grid. */
export function fangge(W, H, o = {}) {
  const s = o.cell ?? 0.075, w = o.w ?? BW;
  const nv = Math.max(1, Math.round(W / s)), nh = Math.max(1, Math.round(H / s));
  const xs = even(0, W, nv), ys = even(0, H, nh);
  const bars = [];
  for (let i = 1; i < nv; i++) bars.push({ x0: xs[i], y0: 0, x1: xs[i], y1: H, w, h: 0 });
  for (let j = 1; j < nh; j++) bars.push({ x0: 0, y0: ys[j], x1: W, y1: ys[j], w, h: 1 });
  return { bars, cells: gridCells(xs, ys) };
}

/**
 * 灯笼框 / 宫式 lantern frame: an inner rectangle inset by `band`, tied to the outer border by short
 * bars; the big clear centre shows the paper / painted gauze. Corners get a small square knot.
 */
export function denglong(W, H, o = {}) {
  const band = o.band ?? 0.075, w = o.w ?? BW, tie = o.tie ?? 0.16;
  const bars = [];
  const x0 = band, x1 = W - band, y0 = band, y1 = H - band;
  bars.push({ x0, y0, x1, y1: y0, w, h: 1 }, { x0, y0: y1, x1, y1, w, h: 1 });
  bars.push({ x0, y0, x1: x0, y1, w, h: 0 }, { x0: x1, y0, x1, y1, w, h: 0 });
  // ties along long sides (verticals tie horizontally) and short sides
  const nY = Math.max(1, Math.round((y1 - y0) / tie));
  for (let j = 1; j < nY; j++) {
    const y = y0 + (y1 - y0) * j / nY;
    bars.push({ x0: 0, y0: y, x1: x0, y1: y, w, h: 1 }, { x0: x1, y0: y, x1: W, y1: y, w, h: 1 });
  }
  const nX = Math.max(1, Math.round((x1 - x0) / tie));
  for (let i = 1; i < nX; i++) {
    const x = x0 + (x1 - x0) * i / nX;
    bars.push({ x0: x, y0: 0, x1: x, y1: y0, w, h: 0 }, { x0: x, y0: y1, x1: x, y1: H, w, h: 0 });
  }
  // corner knots: small squares at each corner of the band
  const k = band * 0.5;
  for (const [cx, cy] of [[0, 0], [x1, 0], [0, y1], [x1, y1]]) {
    bars.push({ x0: cx + k, y0: cy, x1: cx + k, y1: cy + band, w, h: 0 });
    bars.push({ x0: cx, y0: cy + k, x1: cx + band, y1: cy + k, w, h: 1 });
  }
  const cells = [[x0, y0, x1, y1]];
  return { bars, cells, clear: [x0, y0, x1, y1] };
}

/**
 * 宫式 (palace style): a grid of floating rectangles, each tied to its neighbours (and to the border)
 * by short bars at the side midpoints. Reads as the classic Suzhou 宫式 / 回字 lattice.
 */
export function gongshi(W, H, o = {}) {
  const w = o.w ?? BW;
  const C = o.cols ?? Math.max(1, Math.round(W / (o.cell ?? 0.27)));
  const Rr = o.rows ?? Math.max(1, Math.round(H / (o.cellH ?? 0.30)));
  const cw = W / C, ch = H / Rr;
  const ix = cw * (o.inset ?? 0.21), iy = ch * (o.insetY ?? o.inset ?? 0.19);
  const bars = [], cells = [];
  for (let i = 0; i < C; i++) for (let j = 0; j < Rr; j++) {
    const x0 = i * cw + ix, x1 = (i + 1) * cw - ix, y0 = j * ch + iy, y1 = (j + 1) * ch - iy;
    const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
    bars.push({ x0, y0, x1, y1: y0, w, h: 1 }, { x0, y0: y1, x1, y1, w, h: 1 });
    bars.push({ x0, y0, x1: x0, y1, w, h: 0 }, { x0: x1, y0, x1, y1, w, h: 0 });
    // ties: left/right to the cell edge, down/up to the cell edge (continuous with neighbours)
    bars.push({ x0: i * cw, y0: ym, x1: x0, y1: ym, w, h: 1 }, { x0: x1, y0: ym, x1: (i + 1) * cw, y1: ym, w, h: 1 });
    bars.push({ x0: xm, y0: j * ch, x1: xm, y1: y0, w, h: 0 }, { x0: xm, y0: y1, x1: xm, y1: (j + 1) * ch, w, h: 0 });
    cells.push([x0, y0, x1, y1]);
    cells.push([i * cw, j * ch, x0, ym], [x1, j * ch, (i + 1) * cw, ym], [i * cw, ym, x0, (j + 1) * ch], [x1, ym, (i + 1) * cw, (j + 1) * ch]);
  }
  return { bars, cells };
}

/**
 * r5 步步锦 (detail #16): the field is a stack of square-ish units; in every unit rectangular "rings" step inward, and
 * each ring is two long + two short strips that alternate orientation ring by ring (odd rings: long horizontals that
 * butt into the next ring out, short verticals between them; even rings the other way round), so the strips "step"
 * towards the small centre pane. 工字 / 卧蚕 ties at the middle of every side lock each ring to the next one out (and
 * split the slots between units). Thin flush strips on a ~6-7 cm step: 7 openings across a 0.52 m 心仔.
 * o: { rings = 3, core (half-width of the centre pane, m) = 0.055, units (stacked, default ~square), w }.
 */
export function bubujin(W, H, o = {}) {
  const w = o.w ?? 0.015, n = o.rings ?? 3;
  const nU = o.units ?? Math.max(1, Math.round(H / (W * (o.aspect ?? 0.95))));
  const Hu = H / nU, A = W / 2, core = o.core ?? 0.055;
  const sx = (A - core) / n;
  const bars = [], cells = [];
  const Hb = (y, xa, xb) => bars.push({ x0: xa, y0: y, x1: xb, y1: y, w, h: 1 });
  const Vb = (x, ya, yb) => bars.push({ x0: x, y0: ya, x1: x, y1: yb, w, h: 0 });
  for (let u = 1; u < nU; u++) Hb(u * Hu, 0, W);   // unit boundaries
  for (let u = 0; u < nU; u++) {
    const cx = A, cy = (u + 0.5) * Hu, B = Hu / 2;
    const sy = Math.min(sx, (B - (o.coreY ?? core)) / n);
    const ax = [A], ay = [B];
    for (let k = 1; k <= n; k++) { ax.push(A - k * sx); ay.push(B - k * sy); }
    for (let k = 1; k <= n; k++) {
      if (k % 2) {   // long horizontals into ring k-1's verticals (or the border), short verticals between them
        for (const s of [-1, 1]) Hb(cy + s * ay[k], cx - ax[k - 1], cx + ax[k - 1]);
        for (const s of [-1, 1]) Vb(cx + s * ax[k], cy - ay[k], cy + ay[k]);
        for (const s of [-1, 1]) Hb(cy, cx + Math.min(s * ax[k], s * ax[k - 1]), cx + Math.max(s * ax[k], s * ax[k - 1]));   // side ties
        for (const s of [-1, 1]) Vb(cx, Math.min(cy + s * ay[k], cy + s * ay[k - 1]), Math.max(cy + s * ay[k], cy + s * ay[k - 1]));   // end ties
      } else {       // long verticals into ring k-1's horizontals, short horizontals between them
        for (const s of [-1, 1]) Vb(cx + s * ax[k], cy - ay[k - 1], cy + ay[k - 1]);
        for (const s of [-1, 1]) Hb(cy + s * ay[k], cx - ax[k], cx + ax[k]);
        for (const s of [-1, 1]) Vb(cx, Math.min(cy + s * ay[k], cy + s * ay[k - 1]), Math.max(cy + s * ay[k], cy + s * ay[k - 1]));
        for (const s of [-1, 1]) Hb(cy, cx + Math.min(s * ax[k], s * ax[k - 1]), cx + Math.max(s * ax[k], s * ax[k - 1]));
      }
    }
    cells.push([cx - ax[n], cy - ay[n], cx + ax[n], cy + ay[n]]);   // the centre pane (re-papered panes are picked from cells)
    if (n >= 2) for (const s of [-1, 1]) cells.push([cx - ax[1], Math.min(cy, cy + s * ay[1]), cx - ax[2], Math.max(cy, cy + s * ay[1])]);   // a side slot (ring 1 -> 2)
  }
  return { bars, cells };
}

/** 书条 / horizontal strips with a central vertical (for transoms). */
export function shutiao(W, H, o = {}) {
  const hs = o.hSpacing ?? 0.075, w = o.w ?? BW;
  const nh = Math.max(2, Math.round(H / hs));
  const ys = even(0, H, nh);
  const nv = Math.max(2, Math.round(W / (o.vSpacing ?? 0.42)));
  const xs = even(0, W, nv);
  const bars = [];
  for (let j = 1; j < nh; j++) bars.push({ x0: 0, y0: ys[j], x1: W, y1: ys[j], w, h: 1 });
  for (let i = 1; i < nv; i++) bars.push({ x0: xs[i], y0: 0, x1: xs[i], y1: H, w, h: 0 });
  return { bars, cells: gridCells(xs, ys) };
}

// ------------------------------------------------------------------ 冰裂纹 ice-crack
/**
 * 冰裂纹 ice-crack inside rect [0,W]x[0,H] minus `holes` (rects), r3 rewrite: real ice-crack lattice is made of
 * STRAIGHT strips that run from strip to strip (T-junctions), with sharp acute angles and very uneven cells — not
 * the rounded, equal Voronoi cells of r2. Built by cracking: the field (minus holes, split into rectangles) is
 * cut recursively by straight chords through each too-large cell; a chord's angle is random but cuts that leave
 * slivers or needle corners are rejected, and cells stop splitting at a randomised target size (uneven sizes).
 * o: { seed, minD (typical cell size, m), w (bar width) }. Returns { bars, cells } (cells = final polygons' bboxes).
 */
export function iceCrack(W, H, holes, o = {}) {
  const r = rng(o.seed ?? 7);
  const D0 = o.minD ?? 0.085, w = o.w ?? 0.015;
  // start polygons: field minus holes as rectangles
  let rects = [[0, 0, W, H]];
  for (const h of holes) {
    const nx = [];
    for (const a of rects) {
      if (h[0] >= a[2] || h[2] <= a[0] || h[1] >= a[3] || h[3] <= a[1]) { nx.push(a); continue; }
      if (h[1] > a[1]) nx.push([a[0], a[1], a[2], h[1]]);
      if (h[3] < a[3]) nx.push([a[0], h[3], a[2], a[3]]);
      const y0 = Math.max(a[1], h[1]), y1 = Math.min(a[3], h[3]);
      if (h[0] > a[0]) nx.push([a[0], y0, h[0], y1]);
      if (h[2] < a[2]) nx.push([h[2], y0, a[2], y1]);
    }
    rects = nx.filter((q) => q[2] - q[0] > 0.01 && q[3] - q[1] > 0.01);
  }
  const area = (P) => { let s = 0; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; s += a[0] * b[1] - b[0] * a[1]; } return Math.abs(s) / 2; };
  const width = (P, nx, ny) => { let lo = Infinity, hi = -Infinity; for (const p of P) { const d = p[0] * nx + p[1] * ny; lo = Math.min(lo, d); hi = Math.max(hi, d); } return hi - lo; };
  const minWidth = (P) => { let m = Infinity; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1e-6) continue; m = Math.min(m, width(P, -(b[1] - a[1]) / L, (b[0] - a[0]) / L)); } return m; };
  const minAngle = (P) => {
    let m = Math.PI; const n = P.length;
    for (let i = 0; i < n; i++) {
      const a = P[(i + n - 1) % n], b = P[i], c = P[(i + 1) % n];
      const v1x = a[0] - b[0], v1y = a[1] - b[1], v2x = c[0] - b[0], v2y = c[1] - b[1];
      const L1 = Math.hypot(v1x, v1y), L2 = Math.hypot(v2x, v2y);
      if (L1 < 1e-6 || L2 < 1e-6) continue;
      m = Math.min(m, Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (L1 * L2)))));
    }
    return m;
  };
  /** split convex polygon P by the line through (px,py) with normal (nx,ny) -> [A, B, chord] or null */
  const cut = (P, px, py, nx, ny) => {
    const d = px * nx + py * ny;
    const A = [], B = [], X = [];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length];
      const da = a[0] * nx + a[1] * ny - d, db = b[0] * nx + b[1] * ny - d;
      if (da <= 0) A.push(a);
      if (da >= 0) B.push(a);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) { const t = da / (da - db); const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; A.push(q); B.push(q); X.push(q); }
    }
    if (X.length !== 2 || A.length < 3 || B.length < 3) return null;
    return [A, B, X];
  };
  const stop = () => D0 * D0 * (0.5 + r() * 1.3);
  const polys = rects.map((q) => ({ P: [[q[0], q[1]], [q[2], q[1]], [q[2], q[3]], [q[0], q[3]]], stop: stop() }));
  const done = [], chords = [];
  let guard = 0;
  while (polys.length && guard++ < 5000) {
    let bi = 0, ba = -1;
    for (let i = 0; i < polys.length; i++) { const a = area(polys[i].P); if (a > ba) { ba = a; bi = i; } }
    const cell = polys.splice(bi, 1)[0];
    const A0 = ba;
    if (A0 < cell.stop) { done.push(cell.P); continue; }
    let cx = 0, cy = 0; for (const p of cell.P) { cx += p[0]; cy += p[1]; } cx /= cell.P.length; cy /= cell.P.length;
    let best = null, bestS = -Infinity;
    const sz = Math.sqrt(A0);
    for (let k = 0; k < 16; k++) {
      const ang = r() * Math.PI;
      const nx = Math.cos(ang), ny = Math.sin(ang);
      const res = cut(cell.P, cx + (r() - 0.5) * 0.5 * sz, cy + (r() - 0.5) * 0.5 * sz, nx, ny);
      if (!res) continue;
      const a1 = area(res[0]), a2 = area(res[1]);
      const bal = Math.min(a1, a2) / A0;
      const thin = Math.min(minWidth(res[0]), minWidth(res[1]));
      const acute = Math.min(minAngle(res[0]), minAngle(res[1]));
      if (bal < 0.16 || thin < 0.4 * D0 || acute < 0.38) continue;   // no slivers, no needle corners (< ~22 deg)
      // ice cracks run obliquely: prefer cuts that are not parallel / perpendicular to the frame
      const obl = Math.abs(Math.sin(2 * ang));
      const s = bal + 0.3 * obl + 0.15 * Math.min(1, thin / D0) + r() * 0.2;
      if (s > bestS) { bestS = s; best = res; }
    }
    if (!best) { done.push(cell.P); continue; }
    chords.push(best[2]);
    polys.push({ P: best[0], stop: stop() }, { P: best[1], stop: stop() });
  }
  const bars = chords.map(([a, b], i) => ({ x0: a[0], y0: a[1], x1: b[0], y1: b[1], w, h: i % 2 }));
  const cells = done.map((P) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of P) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    return [x0, y0, x1, y1];
  });
  return { bars, cells, polys: done };
}

// ------------------------------------------------------------------ 万川 meander (挂落)
/**
 * 万川挂落: interlocking stepped hooks between a top rail (y=H) and a bottom rail (y=0).
 * Teeth alternate: one hangs from the top and turns right at yA, the next rises from the bottom
 * and turns right at yB, each hook ending in a T against the next tooth -> continuous stepped fret.
 */
export function wanchuan(W, H, o = {}) {
  const w = o.w ?? 0.018;
  let n = Math.max(4, Math.round(W / (o.s ?? 0.085)));
  if (n % 2) n++;
  const s = W / n;
  const yA = H * (o.yA ?? 0.36), yB = H * (o.yB ?? 0.64);
  const bars = [];
  for (let k = 0; k < n / 2; k++) {
    const xa = 2 * k * s, xb = xa + s, xc = xa + 2 * s;
    if (xa > 1e-4) bars.push({ x0: xa, y0: H, x1: xa, y1: yA, w, h: 0 });
    bars.push({ x0: xa, y0: yA, x1: xb, y1: yA, w, h: 1 });
    bars.push({ x0: xb, y0: 0, x1: xb, y1: yB, w, h: 0 });
    bars.push({ x0: xb, y0: yB, x1: Math.min(xc, W), y1: yB, w, h: 1 });
  }
  return { bars, cells: [] };
}

// ------------------------------------------------------------------ 万川挂落 (Suzhou porch valance)
/**
 * True Suzhou 万川 挂落 field hanging from a top frame (no bottom rail). Coordinates: x 0..W across,
 * y measured DOWN from the underside of the top frame. The lower edge is the meander's own strips and
 * steps between levels (segment depths alternate), with deep 挂落脚 drops at both ends (column sides).
 * Inside every segment a 回-spiral strip hangs from the top frame and winds inward; neighbouring spirals
 * are mirrored and linked through the stepped lower-edge strip -> one continuous 万川 fret, symmetric
 * about the bay centre.
 * Returns { bars, footDepth, profile:[{x0,x1,d}], cw, rh } (bars: {x0,y0,x1,y1,w,h}).
 */
export function gualuoWanchuan(W, o = {}) {
  const w = o.w ?? 0.02;
  const n = Math.max(16, Math.round(W / (o.cell ?? 0.06)));
  const cw = W / n, rh = o.row ?? 0.048;
  const R1 = o.r1 ?? 6, R2 = o.r2 ?? 5, RF = o.rf ?? 10;
  const halfN = Math.floor(n / 2);
  const left = [{ m: 2, r: RF, kind: 'foot' }, { m: 1, r: RF - 2, kind: 'step' }];
  const motif = o.motif || [{ m: 5, r: R2 }, { m: 4, r: R1 }];
  let used = 3, k = 0;
  while (used < halfN) { const sg = motif[k++ % motif.length]; left.push({ ...sg, kind: 'hook' }); used += sg.m; }
  const last = left[left.length - 1];
  last.m -= used - halfN;
  if (last.m < 2 && left.length > 3) { left.pop(); left[left.length - 1].m += last.m; }
  const centre = left.pop();
  const segs = [...left, { ...centre, m: centre.m * 2 + (n % 2), kind: 'centre' }, ...left.slice().reverse().map((sg) => ({ ...sg, mirror: true }))];
  const bars = [];
  const X = (c) => c * cw, Y = (r) => r * rh;
  const H = (c0, c1, r) => { if (Math.abs(c1 - c0) > 1e-6) bars.push({ x0: X(Math.min(c0, c1)), y0: Y(r), x1: X(Math.max(c0, c1)), y1: Y(r), w, h: 1 }); };
  const V = (c, r0, r1) => { if (Math.abs(r1 - r0) > 1e-6) bars.push({ x0: X(c), y0: Y(Math.min(r0, r1)), x1: X(c), y1: Y(Math.max(r0, r1)), w, h: 0 }); };
  const poly = (pts) => { for (let i = 0; i < pts.length - 1; i++) { const [x0, y0] = pts[i], [x1, y1] = pts[i + 1]; if (x0 === x1) V(x0, y0, y1); else H(x0, x1, y0); } };
  /** 回 spiral: hangs from the top frame at xs, winds toward xe (direction sign) and inward. */
  const spiral = (xs, xe, r) => {
    const dir = Math.sign(xe - xs);
    const pts = [[xs, 0]];
    let xa = xs, xb = xe, ya = 1, yb = r - 1, turn = 0;
    pts.push([xa, yb]);
    while (true) {
      if (turn % 4 === 0) { if (dir * (xb - xa) < 1) break; pts.push([xb, yb]); yb -= 1; }
      else if (turn % 4 === 1) { if (yb - ya < 1) break; pts.push([xb, ya]); xb -= dir; }
      else if (turn % 4 === 2) { if (dir * (xb - xa) < 2) break; xa += dir; pts.push([xa, ya]); ya += 1; }
      else { if (yb - ya < 1) break; pts.push([xa, yb]); }
      turn++;
      if (pts.length > 12) break;
    }
    poly(pts);
  };
  let a = 0;
  const profile = [];
  segs.forEach((sg, i) => {
    const b = a + sg.m, r = sg.r;
    profile.push({ x0: X(a), x1: X(b), d: Y(r) });
    H(a, b, r);                                                       // lower-edge strip of this segment
    const nx = segs[i + 1];
    if (nx && sg.kind !== 'foot' && nx.kind !== 'foot') V(b, Math.min(r, nx.r), Math.max(r, nx.r));
    const L = (c) => (sg.mirror ? a + b - c : c);
    if (sg.kind === 'foot') {
      V(L(b), 0, r);                                                  // stile closing the 挂落脚 towards the band
      poly([[L(a), 2], [L(a + 1.3), 2], [L(a + 1.3), 5], [L(a + 0.6), 5], [L(a + 0.6), 7.5], [L(b), 7.5]]);
      V(L(a + 1), 7.5, r);
    } else if (sg.kind === 'hook' && sg.m >= 3) {
      spiral(L(a + 1), L(b - 1), r);
      V(L(b - 0.0), r - 1.0, r);                                      // tie the spiral end to the lower edge
    } else if (sg.kind === 'centre') {
      const mid = (a + b) / 2;
      if (sg.m >= 6) { spiral(a + 1, Math.floor(mid) - 0.5 + 0.5 * (sg.m % 2 ? 0 : 0), r); spiral(b - 1, Math.ceil(mid) + 0.5 - 0.5 * (sg.m % 2 ? 0 : 0), r); }
      V(mid, 1, r);
      H(mid - 0.5, mid + 0.5, 1);
    }
    a = b;
  });
  return { bars, footDepth: Y(RF), profile, cw, rh };
}
