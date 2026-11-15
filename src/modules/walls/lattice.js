// 漏窗 lattice patterns as polylines in window-local metres (centre 0,0; +x along wall, +y up),
// plus clipping to the window outline. Patterns: 冰裂纹, 葵花, 万字, 海棠, 鱼鳞, 套方, 套钱.
import { rng, pointInPolygon } from '../../core/util.js';

const arc = (cx, cy, r, a0, a1, n) => { const o = []; for (let k = 0; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; o.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return o; };
const circle = (cx, cy, r, n = 56) => arc(cx, cy, r, 0, Math.PI * 2, n);

function polyAreaAbs(p) { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]); return Math.abs(a / 2); }

/** 冰裂纹: recursive cuts through each cell's centroid at angles that avoid the parent's (cracked ice). */
function icecrack(seed = 11) {
  const r = rng(seed); const lines = [];
  const cut = (poly, ang, off) => { // cut convex poly by line through centroid+off at angle -> [a, b, seg]
    const n = poly.length;
    let cx = 0, cy = 0; for (const p of poly) { cx += p[0] / n; cy += p[1] / n; }
    const dx = Math.cos(ang), dy = Math.sin(ang), nx = -dy, ny = dx;
    cx += nx * off; cy += ny * off;
    const side = poly.map((p) => (p[0] - cx) * nx + (p[1] - cy) * ny);
    const A = [], B = [], X = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, p = poly[i], q = poly[j];
      (side[i] >= 0 ? A : B).push(p);
      if ((side[i] >= 0) !== (side[j] >= 0)) { const t = side[i] / (side[i] - side[j]); const x = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; A.push(x); B.push(x); X.push(x); }
    }
    return X.length === 2 && A.length >= 3 && B.length >= 3 ? [A, B, X] : null;
  };
  const split = (poly, parentAng, depth) => {
    const area = polyAreaAbs(poly);
    if (area < 0.03 + r() * 0.035 || depth > 10) return;
    // cut across the cell's long axis (keeps cells equant, like real cracked ice)
    let cx = 0, cy = 0; for (const p of poly) { cx += p[0] / poly.length; cy += p[1] / poly.length; }
    let sxx = 0, syy = 0, sxy = 0; for (const p of poly) { const dx = p[0] - cx, dy = p[1] - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const major = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let best = null;
    for (let tries = 0; tries < 6; tries++) {
      const ang = major + Math.PI / 2 + (r() - 0.5) * 1.2;
      let d = Math.abs(((ang - parentAng) % Math.PI + Math.PI) % Math.PI); d = Math.min(d, Math.PI - d);
      const res = cut(poly, ang, (r() - 0.5) * Math.sqrt(area) * 0.3);
      if (!res) continue;
      const ra = polyAreaAbs(res[0]) / area;
      const score = Math.abs(ra - 0.5) + (d < 0.35 ? 0.5 : 0);
      if (!best || score < best.score) best = { res, ang, score };
    }
    if (!best) return;
    lines.push(best.res[2]);
    split(best.res[0], best.ang, depth + 1); split(best.res[1], best.ang, depth + 1);
  };
  split([[-0.62, -0.62], [0.62, -0.62], [0.62, 0.62], [-0.62, 0.62]], 0.3, 0);
  return lines;
}

/** 葵花: concentric scalloped rings with spokes. */
function sunflower() {
  const L = [];
  L.push(circle(0, 0, 0.065, 40));
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; L.push([[0.065 * Math.cos(a), 0.065 * Math.sin(a)], [0.2 * Math.cos(a), 0.2 * Math.sin(a)]]); }
  // inner petal ring (8 lobes) between r=0.2 and bulge to 0.29
  const petals = (n, r0, bulge, rot) => {
    const ring = [];
    for (let k = 0; k < n; k++) {
      const a0 = rot + k * 2 * Math.PI / n, a1 = rot + (k + 1) * 2 * Math.PI / n, am = (a0 + a1) / 2;
      const p0 = [r0 * Math.cos(a0), r0 * Math.sin(a0)], p1 = [r0 * Math.cos(a1), r0 * Math.sin(a1)], pm = [bulge * Math.cos(am), bulge * Math.sin(am)];
      // circle through p0, pm, p1
      const ax = p0[0], ay = p0[1], bx = pm[0], by = pm[1], cx = p1[0], cy = p1[1];
      const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
      const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
      const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
      const rr = Math.hypot(ax - ux, ay - uy);
      let s0 = Math.atan2(ay - uy, ax - ux), s1 = Math.atan2(cy - uy, cx - ux), sm = Math.atan2(by - uy, bx - ux);
      // choose direction through pm
      const norm = (x) => { while (x < 0) x += Math.PI * 2; while (x >= Math.PI * 2) x -= Math.PI * 2; return x; };
      let e = norm(s1 - s0), m = norm(sm - s0);
      if (m > e) e = e - Math.PI * 2;
      const seg = arc(ux, uy, rr, s0, s0 + e, 24);
      ring.push(...(ring.length ? seg.slice(1) : seg));
    }
    // one closed scalloped ring: the cusps become mitred vertices instead of two capped bar ends
    ring[ring.length - 1] = ring[0].slice();
    L.push(ring);
  };
  petals(8, 0.2, 0.29, 0);
  // r5 (detail#15 / arch#1): each outer spoke starts exactly on the inner petal ring's centreline (it used to stop a
  // few mm short of or past the ring, leaving capped stubs that read as loose blocks)
  const ring8 = L[L.length - 1];
  const hitR = (a) => {
    const dx = Math.cos(a), dy = Math.sin(a); let best = 0.25;
    for (let i = 0; i < ring8.length - 1; i++) {
      const p = ring8[i], q = ring8[i + 1], ex = q[0] - p[0], ey = q[1] - p[1];
      const den = dx * ey - dy * ex; if (Math.abs(den) < 1e-12) continue;
      const t = (p[0] * ey - p[1] * ex) / den, u = (p[0] * dy - p[1] * dx) / den;
      if (t > 0 && u >= 0 && u <= 1) { best = t; break; }
    }
    return best;
  };
  for (let k = 0; k < 16; k++) { const a = k * Math.PI / 8 + Math.PI / 16; const r0 = hitR(a); L.push([[r0 * Math.cos(a), r0 * Math.sin(a)], [0.41 * Math.cos(a), 0.41 * Math.sin(a)]]); }
  petals(16, 0.41, 0.47, Math.PI / 16);
  L.push(circle(0, 0, 0.41, 128));
  return L;
}

/** 万字: 卍 units joined by small knot squares. */
function wanzi() {
  const c = 0.072, P = 5 * c, L = [];
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
    const x = i * P, y = j * P;
    L.push([[x - 2 * c, y], [x + 2 * c, y]], [[x, y - 2 * c], [x, y + 2 * c]]);
    L.push([[x, y + 2 * c], [x + 2 * c, y + 2 * c], [x + 3 * c, y + 2 * c]]);   // top hook -> link right
    L.push([[x + 2 * c, y], [x + 2 * c, y - 2 * c], [x + 3 * c, y - 2 * c]]);   // right hook -> link right
    L.push([[x, y - 2 * c], [x - 2 * c, y - 2 * c]]);                           // bottom hook
    L.push([[x - 2 * c, y], [x - 2 * c, y + 2 * c], [x - 2 * c, y + 3 * c]]);   // left hook -> link up
    L.push([[x + 2 * c, y + 2 * c], [x + 2 * c, y + 3 * c]]);                   // top-right corner link up
  }
  return L;
}

/** 海棠: four-lobed begonia flowers on a grid joined by bars, small squares in the cells. */
function haitang() {
  const P = 0.33, a = 0.062, L = [];
  for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) {
    const x = i * P, y = j * P;
    const fl = [];
    fl.push(...arc(x + a, y, a, -Math.PI / 2, Math.PI / 2, 16));
    fl.push(...arc(x, y + a, a, 0, Math.PI, 16).slice(1));
    fl.push(...arc(x - a, y, a, Math.PI / 2, Math.PI * 1.5, 16).slice(1));
    fl.push(...arc(x, y - a, a, Math.PI, Math.PI * 2, 16).slice(1));
    L.push(fl);
    L.push([[x + 2 * a, y], [x + P - 2 * a, y]], [[x, y + 2 * a], [x, y + P - 2 * a]]);
    const cx = x + P / 2, cy = y + P / 2, h = 0.032;
    L.push([[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h], [cx - h, cy - h]]);
    L.push([[x + a, y + a], [cx - h, cy - h]], [[x + P - a, y + a], [cx + h, cy - h]], [[x + a, y + P - a], [cx - h, cy + h]], [[x + P - a, y + P - a], [cx + h, cy + h]]);
  }
  return L;
}

/** 鱼鳞: overlapping semicircles in offset rows (built from curved tiles). */
function fishscale() {
  const R = 0.115, L = [];
  for (let j = -7; j <= 7; j++) for (let i = -4; i <= 4; i++) {
    const cx = i * 2 * R + (j & 1 ? R : 0), cy = j * R;
    L.push(arc(cx, cy, R, Math.PI, Math.PI * 2, 22));
  }
  return L;
}

/** 套方: nested squares — a square grid, a diamond inscribed in every cell (corners on the cell-edge midpoints)
 *  and a small square inside each diamond (its corners on the diamond edges): square / diamond / square. */
function taofang() {
  const P = 0.235, h = P / 2, q = P / 4, L = [];
  for (let k = -5; k <= 5; k++) { L.push([[k * P + h, -1.2], [k * P + h, 1.2]]); L.push([[-1.2, k * P + h], [1.2, k * P + h]]); }
  for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
    const x = i * P, y = j * P;
    L.push([[x + h, y], [x, y + h], [x - h, y], [x, y - h], [x + h, y]]);
    L.push([[x - q, y - q], [x + q, y - q], [x + q, y + q], [x - q, y + q], [x - q, y - q]]);
  }
  return L;
}

/** 套钱: interlocking circles (coins). */
function taoqian() {
  const R = 0.13, P = R * Math.SQRT2, L = [];
  for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) L.push(circle(i * P, j * P, R, 48));
  return L;
}

export const PATTERNS = { icecrack, sunflower, wanzi, haitang, fishscale, taofang, taoqian };

/** Clip polylines to a closed outline polygon (window-local). Returns list of polylines inside. */
export function clipPolylines(lines, outline) {
  const out = [];
  const segHits = (p, q) => {
    const ts = [];
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const a = outline[j], b = outline[i];
      const d1x = q[0] - p[0], d1y = q[1] - p[1], d2x = b[0] - a[0], d2y = b[1] - a[1];
      const den = d1x * d2y - d1y * d2x; if (Math.abs(den) < 1e-12) continue;
      const t = ((a[0] - p[0]) * d2y - (a[1] - p[1]) * d2x) / den, u = ((a[0] - p[0]) * d1y - (a[1] - p[1]) * d1x) / den;
      if (t > 1e-9 && t < 1 - 1e-9 && u >= 0 && u <= 1) ts.push(t);
    }
    return ts.sort((x, y) => x - y);
  };
  for (const line of lines) {
    let cur = null;
    for (let k = 0; k < line.length - 1; k++) {
      const p = line[k], q = line[k + 1];
      const ts = [0, ...segHits(p, q), 1];
      for (let m = 0; m < ts.length - 1; m++) {
        const ta = ts[m], tb = ts[m + 1], tm = (ta + tb) / 2;
        const pm = [p[0] + (q[0] - p[0]) * tm, p[1] + (q[1] - p[1]) * tm];
        const A = [p[0] + (q[0] - p[0]) * ta, p[1] + (q[1] - p[1]) * ta], B = [p[0] + (q[0] - p[0]) * tb, p[1] + (q[1] - p[1]) * tb];
        if (pointInPolygon(pm[0], pm[1], outline)) {
          if (!cur) { cur = [A]; }
          cur.push(B);
        } else if (cur) { if (cur.length > 1) out.push(cur); cur = null; }
      }
    }
    if (cur && cur.length > 1) out.push(cur);
  }
  // drop tiny bits and short stubs cut off by the outline (they read as loose blocks)
  return out.filter((pl) => { let L = 0; for (let i = 1; i < pl.length; i++) L += Math.hypot(pl[i][0] - pl[i - 1][0], pl[i][1] - pl[i - 1][1]); return L > 0.075; });
}

/** extend polyline ends by e along their end tangents (so strips bury into the frame) */
export function extendEnds(pl, e, outline) {
  const o = pl.map((p) => p.slice()); const n = o.length;
  const onEdge = (p) => { if (!outline) return true; let d = Infinity; for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) { const a = outline[j], b = outline[i]; const dx = b[0] - a[0], dy = b[1] - a[1]; const l2 = dx * dx + dy * dy; let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2; t = Math.max(0, Math.min(1, t)); d = Math.min(d, Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1])); } return d < 0.004; };
  const e0 = onEdge(o[0]) ? e : 0, e1 = onEdge(o[n - 1]) ? e : 0;
  const d0 = [o[0][0] - o[1][0], o[0][1] - o[1][1]], l0 = Math.hypot(...d0) || 1;
  const d1 = [o[n - 1][0] - o[n - 2][0], o[n - 1][1] - o[n - 2][1]], l1 = Math.hypot(...d1) || 1;
  o[0] = [o[0][0] + d0[0] / l0 * e0, o[0][1] + d0[1] / l0 * e0];
  o[n - 1] = [o[n - 1][0] + d1[0] / l1 * e1, o[n - 1][1] + d1[1] / l1 * e1];
  return o;
}

/** offset a closed outline outward (centroid-based radial for convex shapes) */
export function grow(outline, e) {
  const cx = outline.reduce((a, p) => a + p[0], 0) / outline.length, cy = outline.reduce((a, p) => a + p[1], 0) / outline.length;
  return outline.map(([x, y]) => { const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1; return [x + dx / l * e, y + dy / l * e]; });
}
