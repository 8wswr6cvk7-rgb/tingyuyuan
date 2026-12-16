// plants/banana.js — 芭蕉 Musa basjoo clumps: sheathed pseudostems, huge paddle leaves with pale midribs,
// dense pleated lateral veins and wind-torn splits (real geometric strips that droop apart), browned
// margins on old leaves, rolled "cigar" new leaves, dead leaves hanging against the stem. 雨打芭蕉.
// r5: (art#7 / detail#12)
//  * leaves: darker, slightly bluish green (young leaves lighter, only at the top of the clump), low-contrast veins;
//    a surface channel (normalMap.a, plants/mat.js plRoughTex) carries wet-film streaks that run along the lateral
//    veins + a wet groove beside the midrib (glossier, more clearcoat, darker when wet) and drier vein ridges, so the
//    sheen is broken by the veins instead of a uniform waxy coat. Four variants (young / mature x2 / old).
//  * tears: every variant tile has a fixed list of tear lines (TEARS), painted with fresh-green (young) or browned,
//    frayed lips (older leaves); the geometry splits each blade into many narrow strips exactly along a random subset
//    of those lines, from the margin to the midrib, so the brown lips sit on the real tears.
//  * pseudostem: own opaque material 'bananaStem' + atlas: 4 overlapping sheath columns (watery green -> purple-brown
//    base, fine longitudinal striation, irregular brown-black streaks clustered into blotches, papery sheath margin),
//    a dry fibrous sheath skirt (partial outer sheaths with torn tops) and peeling dry strips; no dot decals.
//  * dead leaves: grey-brown, paler veins, matte; spiral-twisted, crumpled along the midrib, the lamina shredded into
//    many narrow strips that hang down from the midrib.
import * as THREE from 'three';
import { Geo, V, tube, clamp, lerp, smoothstep, rotAxis, dirYawElev, noise, perp } from './lib.js';
import { makeAtlas, rgb, leafPath } from './tex.js';
import { plantMaterial } from './mat.js';

const LW = 512, LH = 2048;           // leaf tile
const NV = 4;                        // leaf variants: 0 young, 1 / 2 mature, 3 old
const MARGIN = 0.94;                 // leaf margin as fraction of tile half width
const S_MID = 0.055;                 // midrib half width (fraction of the half tile)
const COT = Math.cos(74 * Math.PI / 180) / Math.sin(74 * Math.PI / 180);   // lateral vein slope (dy/dx)
const SLOPE_T = (LW / 2) * COT / (LH - 8);                                 // vein slope in (s, t) tile units
const bladeHW = (t) => {
  const s = Math.pow(Math.sin(Math.PI * clamp(t * 0.985 + 0.012, 0, 1)), 0.26);
  return s * (t < 0.05 ? 0.72 + t * 5.6 : 1);
};
const mixArr = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const grey = (v, a = 1) => `rgba(${v | 0},${v | 0},${v | 0},${a})`;

/** Tear lines of one tile: per side, stratified positions t (at the midrib) in [0.05, 0.96]. */
function makeTears(r, n = 34) {
  const out = {};
  for (const side of [-1, 1]) {
    const L = [], w = 0.91 / n;
    for (let i = 0; i < n; i++) L.push(0.05 + w * (i + 0.5 + (r() - 0.5) * 0.6));
    out[side] = L;
  }
  return out;
}
/** a wobbly longitudinal streak (canvas y = along the fibres), tapered by a short core over a wider faint halo */
function streak(g, x, y, len, wid, col, a, r, vertical = true, slope = 0) {
  const n = Math.max(2, Math.round(len / 14)), pts = [];
  let xx = x;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    pts.push(vertical ? [xx, y + len * f] : [x + len * f, y + len * f * slope + (xx - x)]);
    xx += (r() - 0.5) * 2.4;
  }
  g.lineCap = 'round'; g.lineJoin = 'round';
  const draw = (lw, aa, i0, i1) => {
    g.strokeStyle = typeof col === 'string' ? col.replace('A', aa) : rgb(...col, aa); g.lineWidth = lw;
    g.beginPath(); for (let i = i0; i <= i1; i++) (i === i0 ? g.moveTo(...pts[i]) : g.lineTo(...pts[i])); g.stroke();
  };
  draw(wid * 2.4, a * 0.22, 0, n);
  draw(wid, a, Math.floor(n * 0.15), Math.ceil(n * 0.85));
}

// ============================================================================ leaf atlas
function paintBananaLeaf(c0, h, rc, x0, y0, r, v, tears) {
  // colour is painted unclipped into an offscreen tile and cut to the outline once (clipping thousands of
  // strokes against a complex path is very slow on the CPU rasteriser); height / surface need no clip at all.
  const L = LH - 8, W = (LW / 2) * MARGIN, HALF = LW / 2;
  const hw = (t) => W * bladeHW(t) * (1 + 0.03 * Math.sin(t * 17 + v));
  const path = leafPath(L, hw, { steps: 120, asym: 0.04 });
  const lc = document.createElement('canvas'); lc.width = LW; lc.height = LH;
  const c = lc.getContext('2d', { willReadFrequently: true });
  const cx = LW / 2, cy = 4;
  c.save(); c.translate(cx, cy);
  h.save(); h.translate(x0 + cx, y0 + cy);
  rc.save(); rc.translate(x0 + cx, y0 + cy);
  // ---- blade base colour: deep, slightly bluish green; young lighter / yellower, old yellowing
  const base = [[80, 114, 70], [56, 90, 64], [60, 92, 60], [82, 94, 56]][v];
  const edge = mixArr(base, [40, 64, 44], 0.45), midc = mixArr(base, [104, 128, 86], 0.4);
  const gr = c.createLinearGradient(-W, 0, W, 0);
  gr.addColorStop(0, rgb(...edge)); gr.addColorStop(0.4, rgb(...base)); gr.addColorStop(0.5, rgb(...midc)); gr.addColorStop(0.6, rgb(...base)); gr.addColorStop(1, rgb(...edge));
  c.fillStyle = gr; c.fillRect(-LW / 2, -cy, LW, LH);
  h.fillStyle = 'rgb(150,150,150)'; h.fill(path);
  rc.fillStyle = grey(140); rc.fillRect(-HALF, -cy, LW, LH);      // dry leaf surface: slightly matte
  // length-wise value drift + soft mottling (sun-faded / darker patches)
  const lg = c.createLinearGradient(0, 0, 0, L);
  lg.addColorStop(0, rgb(30, 50, 34, 0.18)); lg.addColorStop(0.35, rgb(30, 50, 34, 0)); lg.addColorStop(0.8, rgb(120, 136, 90, 0.06)); lg.addColorStop(1, rgb(30, 50, 34, 0.1));
  c.fillStyle = lg; c.fillRect(-LW / 2, -cy, LW, LH);
  for (let i = 0; i < 70; i++) {
    const mx = (r() * 2 - 1) * W, my = r() * L, rr = 20 + r() * 110;
    const gg = c.createRadialGradient(mx, my, 0, mx, my, rr);
    const cc = r() < 0.45 ? [120, 140, 96] : [28, 50, 32];
    gg.addColorStop(0, rgb(...cc, 0.05 + r() * 0.07)); gg.addColorStop(1, rgb(...cc, 0));
    c.fillStyle = gg; c.fillRect(mx - rr, my - rr, rr * 2, rr * 2);
  }
  // ---- pleated lateral veins: dense, near-parallel, low contrast; the ridges are drier (rougher), the grooves hold water
  const bucket = [new Path2D(), new Path2D(), new Path2D()];
  for (let side = -1; side <= 1; side += 2) {
    let y = 6;
    while (y < L) {
      const step = 5 + r() * 3.5;
      const b = bucket[r() < 0.18 ? 0 : r() < 0.5 ? 1 : 2];
      b.moveTo(side * 10, y); b.lineTo(side * W * 1.02, y + W * COT * 1.02);
      y += step;
    }
  }
  c.lineWidth = 1.5; c.strokeStyle = rgb(126, 150, 104, 0.12); c.stroke(bucket[0]);
  c.lineWidth = 1; c.strokeStyle = rgb(112, 138, 96, 0.07); c.stroke(bucket[1]);
  c.strokeStyle = rgb(26, 46, 30, 0.1); c.stroke(bucket[2]);
  h.lineWidth = 2.2; h.strokeStyle = 'rgba(175,175,175,0.6)'; h.stroke(bucket[0]);
  h.lineWidth = 1.6; h.strokeStyle = 'rgba(118,118,118,0.55)'; h.stroke(bucket[1]); h.stroke(bucket[2]);
  rc.lineWidth = 1.8; rc.strokeStyle = grey(176, 0.7); rc.stroke(bucket[0]);
  // ---- wet film: streaks that run along the lateral veins (water draining from the midrib to the margin), beads at
  //      their ends; a wet groove either side of the midrib. Surface channel dark = film (glossy, darker when wet).
  for (const side of [-1, 1]) {
    const nS = v === 0 ? 34 : 52;
    for (let k = 0; k < nS; k++) {
      const s0 = 0.07 + Math.pow(r(), 1.4) * 0.7, len = 0.05 + r() * 0.42, t0 = 0.03 + r() * 0.93;
      const s1 = Math.min(0.98, s0 + len);
      const xA = side * HALF * s0, yA = t0 * L, xB = side * HALF * s1, yB = yA + (s1 - s0) * HALF * COT;
      const wd = 2 + r() * 6;
      rc.lineCap = 'round';
      rc.strokeStyle = grey(70, 0.35); rc.lineWidth = wd * 2.2; rc.beginPath(); rc.moveTo(xA, yA); rc.lineTo(xB, yB); rc.stroke();
      rc.strokeStyle = grey(34, 0.75); rc.lineWidth = wd; rc.beginPath(); rc.moveTo(xA, yA); rc.lineTo(xB, yB); rc.stroke();
      // fix1 resume: no film streak in the COLOUR layer (it is two-sided: the transmitted back light showed it as dark
      // dashes on the underside); the top still darkens / glosses along the streaks through the surface channel (plS)
      // fix1 resume (verifier I10 'black dots that read as holes'): the painted beads (a darkened glossy film disc + a
      // height dome, on BOTH faces of the two-sided blade) are gone; the drops are the geometric lens beads on the upper
      // face only (bananaLeaf o.beads -> aquatic.js). The r() draws are kept so the rest of the atlas is unchanged.
      if (r() < 0.6) r();
    }
    // groove beside the midrib
    const gx = side * HALF * (S_MID + 0.045);
    rc.strokeStyle = grey(52, 0.55); rc.lineWidth = 12; rc.beginPath(); rc.moveTo(gx * 0.8, 0); rc.lineTo(gx, L * 0.96); rc.stroke();
  }
  // scattered beads (height + film)
  for (let i = 0; i < 80; i++) { r(); r(); r(); }      // fix1 resume: painted beads removed (see above), draws kept
  // ---- midrib (pale green, raised; slightly drier crest)
  c.fillStyle = rgb(118, 138, 94, 0.92); h.fillStyle = 'rgb(205,205,205)';
  for (const g of [c, h]) { g.beginPath(); g.moveTo(-17, 0); g.lineTo(-4, L); g.lineTo(4, L); g.lineTo(17, 0); g.closePath(); g.fill(); }
  c.strokeStyle = rgb(70, 96, 58, 0.6); c.lineWidth = 1.2;
  for (const s of [-1, 1]) { c.beginPath(); c.moveTo(s * 17, 0); c.lineTo(s * 4, L); c.stroke(); }
  rc.fillStyle = grey(150, 0.8); rc.fillRect(-6, 0, 12, L);
  // ---- age: yellowing toward the margins, necrotic margin spots, speckles
  if (v >= 1) {
    for (let i = 0; i < (v === 3 ? 30 : 7); i++) {
      const side = r() < 0.5 ? -1 : 1, my = r() * L, rr = 40 + r() * 130;
      const gg = c.createRadialGradient(side * W, my, 0, side * W, my, rr);
      gg.addColorStop(0, rgb(138, 134, 86, v === 3 ? 0.45 : 0.28)); gg.addColorStop(1, rgb(138, 134, 86, 0));
      c.fillStyle = gg; c.fillRect(side * W - rr, my - rr, rr * 2, rr * 2);
    }
  }
  const nb = v === 3 ? 30 : v >= 1 ? 8 : 1;
  for (let i = 0; i < nb; i++) {
    const t = r(), side = r() < 0.5 ? -1 : 1, ex = side * hw(t), ey = t * L;
    const rr = (v === 3 ? 6 + r() * 18 : 3 + r() * 9) * (0.5 + r());
    const ox = ex + (r() - 0.5) * rr * 0.6, oy = ey + (r() - 0.5) * rr * 1.5;
    const gg = c.createRadialGradient(ox, oy, 0, ox, oy, rr);
    const q = r(), bc = q < 0.45 ? [120, 112, 94] : q < 0.8 ? [98, 90, 76] : [74, 66, 56];
    gg.addColorStop(0, rgb(...bc, 0.92)); gg.addColorStop(0.55 + r() * 0.2, rgb(...bc, 0.75)); gg.addColorStop(1, rgb(...bc, 0));
    c.fillStyle = gg; c.save(); c.translate(ox, oy); c.scale(0.7 + r() * 0.6, 1.2 + r() * 1.4); c.translate(-ox, -oy); c.fillRect(ox - rr, oy - rr, rr * 2, rr * 2); c.restore();
    rc.fillStyle = grey(200, 0.7); rc.beginPath(); rc.arc(ox, oy, rr * 0.8, 0, Math.PI * 2); rc.fill();
  }
  for (let i = 0; i < (v === 3 ? 200 : 50); i++) {
    c.fillStyle = rgb(60 + r() * 30, 52, 28, 0.2 + r() * 0.35);
    c.beginPath(); c.arc((r() * 2 - 1) * W * 0.9, r() * L, 0.7 + r() * 1.8, 0, Math.PI * 2); c.fill();
  }
  // fix2 (verifier I10: "almost no blemish or tatter" from below): mature / old blades get a PATCHY dry margin (irregular
  // grey-brown runs along the edge, 1-1.2 cm wide) and a few dead streaks running in from the margin along the lateral
  // veins (where a strip dried after a tear). Painted in the colour layer, so the back light shows them as brown too.
  if (v >= 1) {
    c.save(); c.clip(path);
    const dash = []; let acc = 0; while (acc < 2.2 * L) { const on = 30 + r() * 240, off = 40 + r() * (v === 3 ? 160 : 420); dash.push(on, off); acc += on + off; }
    c.setLineDash(dash); c.lineDashOffset = r() * 600;
    c.strokeStyle = rgb(100, 88, 62, 0.55); c.lineWidth = 18 + r() * 8; c.stroke(path);    // darker than r6 old-leaf band: no pale rim
    c.strokeStyle = rgb(80, 70, 50, 0.7); c.lineWidth = 7; c.stroke(path);
    c.setLineDash([]);
    for (let i = 0; i < (v === 3 ? 16 : 6); i++) {
      const side = r() < 0.5 ? -1 : 1, t0 = 0.12 + r() * 0.82, x0m = side * hw(t0) * 1.02, ln = (0.08 + r() * 0.3) * W;
      const yA = t0 * L, xB = x0m - side * ln, yB = yA - ln * COT;
      const gs = c.createLinearGradient(x0m, yA, xB, yB);
      gs.addColorStop(0, rgb(104, 94, 70, 0.7)); gs.addColorStop(0.6, rgb(112, 108, 78, 0.35)); gs.addColorStop(1, rgb(112, 108, 78, 0));
      c.strokeStyle = gs; c.lineWidth = 3 + r() * 7; c.lineCap = 'round';
      c.beginPath(); c.moveTo(x0m, yA); c.lineTo(xB, yB); c.stroke();
    }
    c.restore();
  }
  // old leaves: a dry brown margin band all round
  if (v === 3) {
    c.save(); c.clip(path);
    c.strokeStyle = rgb(110, 106, 92, 0.32); c.lineWidth = 46; c.stroke(path);     // r6: grey-brown, desaturated
    c.strokeStyle = rgb(98, 94, 82, 0.7); c.lineWidth = 20; c.stroke(path);
    c.restore();
    rc.strokeStyle = grey(205, 0.8); rc.lineWidth = 26; rc.stroke(path);
  }
  // r7 (R1b, verifier I10 ban_d04: the young blade seen from 0.6 m below is a clean, evenly saturated lime sheet): the
  // young tile gets a few small grey-brown dry flecks / short dry margin runs and a soft value mottle on the OUTER part
  // of both halves (blade t 0.45-0.92, outer 40 % of the half width, |x| >= 140 px; the rolled cigar only samples the
  // inner 45 % (|x| < 115 px) and
  // the half-unrolled leaf hides its -x half in the scroll, so +x gets fewer). Own PRNG: the shared atlas stream (and so
  // every other tile) is unchanged. Colour layer = visible from both faces (the back light shows them brown too).
  if (v === 0 && TATTER) {
    let sd = 0x7a3c91d5;
    const q = () => { sd = (sd + 0x6d2b79f5) | 0; let x = Math.imul(sd ^ (sd >>> 15), 1 | sd); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    c.save(); c.clip(path);
    const sd2 = () => (q() < 0.62 ? -1 : 1);
    for (let i = 0; i < 18; i++) {                       // soft value mottle (sun-faded / darker patches)
      const t = 0.42 + q() * 0.5, rr = 30 + q() * 60, mx = sd2() * Math.max(140 + rr * 0.5, hw(t) * (0.35 + q() * 0.6)), my = t * L;
      const gg = c.createRadialGradient(mx, my, 0, mx, my, rr), cc = q() < 0.5 ? [128, 136, 88] : [44, 66, 40];
      gg.addColorStop(0, rgb(...cc, 0.13 + q() * 0.1)); gg.addColorStop(1, rgb(...cc, 0));
      c.fillStyle = gg; c.fillRect(mx - rr, my - rr, rr * 2, rr * 2);
    }
    c.setLineDash([]);
    for (let i = 0; i < 6; i++) {                        // short dry margin runs (2-9 cm on a ~1.6 m blade)
      const t0 = 0.5 + q() * 0.38, t1 = Math.min(0.92, t0 + 0.012 + q() * 0.04), sg = sd2();
      c.beginPath();
      for (let k = 0; k <= 8; k++) { const t = t0 + (t1 - t0) * k / 8; (k ? c.lineTo : c.moveTo).call(c, sg * hw(t) * 1.01, t * L); }
      c.strokeStyle = rgb(112, 98, 66, 0.6); c.lineWidth = 12 + q() * 12; c.lineCap = 'round'; c.stroke();
      c.strokeStyle = rgb(86, 74, 50, 0.7); c.lineWidth = 5; c.stroke();
    }
    for (let i = 0; i < 14; i++) {                       // dry flecks, mostly within the outer third of the half width
      const t = 0.45 + q() * 0.45, ox = sd2() * Math.max(140, hw(t) * (0.62 + q() * 0.36)), oy = t * L, rr = 3 + q() * 8;
      const gg = c.createRadialGradient(ox, oy, 0, ox, oy, rr), bc = q() < 0.5 ? [116, 106, 80] : [92, 82, 62];
      gg.addColorStop(0, rgb(...bc, 0.85)); gg.addColorStop(0.6, rgb(...bc, 0.6)); gg.addColorStop(1, rgb(...bc, 0));
      c.fillStyle = gg; c.save(); c.translate(ox, oy); c.scale(0.8 + q() * 0.5, 1.2 + q() * 1.2); c.translate(-ox, -oy); c.fillRect(ox - rr, oy - rr, rr * 2, rr * 2); c.restore();
    }
    c.restore();
    // r7 fix1 (verifier r7v_rt R1b: ban_d04's upper blade, seen from 0.6 m below at blade t 0.11-0.62, was still a clean
    // lime sheet with 3-4 faint flecks): 4 legible grey-brown DRY PATCHES (3-7 cm, elongated along the lateral veins as
    // banana necrosis is) on the outer third of both halves: an organic outline with a few satellite spots, a ragged dark
    // brown border, a mottled grey-brown core no lighter than the leaf (also on the paler back face: neutral, not ochre),
    // the veins running on through it, a faint olive chlorotic halo; drier surface (matte). The -u half (hidden in the
    // half-unrolled leaf's scroll) at t 0.30 / 0.43, the +u half at t 0.45 / 0.54. Own PRNG: the shared atlas stream and
    // every other tile are unchanged.
    let sp = 0x51ed27a3;
    const p2 = () => { sp = (sp + 0x6d2b79f5) | 0; let x = Math.imul(sp ^ (sp >>> 15), 1 | sp); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const vx = 1 / Math.hypot(1, COT), vy = COT / Math.hypot(1, COT);     // lateral vein direction (outward, toward the tip)
    const PATCH = [[-1, 0.30, 0.76, 30], [-1, 0.43, 0.88, 38], [1, 0.45, 0.85, 32], [1, 0.54, 0.74, 24]];   // side, t, x / hw, half length px
    c.save(); c.clip(path);
    for (const [sg, t, kx, hl] of PATCH) {
      const tt = t + (p2() - 0.5) * 0.02, px = sg * hw(tt) * kx, py = tt * L, ang = Math.atan2(vy, sg * vx);
      const rx = hl * (0.85 + p2() * 0.3), ry = rx * (0.3 + p2() * 0.12);
      const ex = sg * vx, ey = vy;                                     // unit along the lesion (vein direction)
      const comps = [];
      for (let k = 0, n = 4 + Math.floor(p2() * 3); k < n; k++) {
        const f = (p2() - 0.5) * 1.3, o = (p2() - 0.5) * 0.9;
        comps.push([px + ex * rx * f - ey * ry * o, py + ey * rx * f + ex * ry * o, rx * (0.32 + p2() * 0.34), ry * (0.5 + p2() * 0.45), ang + (p2() - 0.5) * 0.3]);
      }
      const uni = (grow) => { const P = new Path2D(); for (const [x, y, a, b, an] of comps) { P.moveTo(x + Math.cos(an) * Math.max(1, a + grow), y + Math.sin(an) * Math.max(1, a + grow)); P.ellipse(x, y, Math.max(1, a + grow), Math.max(1, b + grow), an, 0, Math.PI * 2); } return P; };
      const fillU = (grow, col, blur) => { c.filter = blur ? `blur(${blur}px)` : 'none'; c.fillStyle = col; c.fill(uni(grow)); c.filter = 'none'; };
      fillU(6, rgb(88, 94, 52, 0.16), 5);                              // faint olive chlorotic halo (no lighter than the leaf)
      fillU(0, rgb(62, 50, 36, 0.86), 0.8);                            // dark brown margin of the lesion
      fillU(-2.6, rgb(94, 86, 74, 0.92), 1);                           // grey-brown dry core
      fillU(-5.5, rgb(104, 98, 88, 0.3), 2);                           // paler (still darker than the leaf) dead centre
      const body = uni(0);
      c.save(); c.clip(body);
      for (let k = 0; k < 8; k++) {                                     // mottled dry tissue
        const ox = px + (p2() - 0.5) * rx * 1.5, oy = py + (p2() - 0.5) * ry * 1.5, rr = 2 + p2() * 5;
        c.fillStyle = rgb(66, 56, 44, 0.35); c.beginPath(); c.ellipse(ox, oy, rr * 1.8, rr, ang, 0, Math.PI * 2); c.fill();
      }
      c.strokeStyle = rgb(60, 50, 38, 0.38); c.lineWidth = 1;          // the lateral veins run on through it
      for (let k = -7; k <= 7; k++) { const ox = px - ey * k * 4.4, oy = py + ex * k * 4.4; c.beginPath(); c.moveTo(ox - ex * rx * 1.3, oy - ey * rx * 1.3); c.lineTo(ox + ex * rx * 1.3, oy + ey * rx * 1.3); c.stroke(); }
      c.restore();
      for (let k = 0, n = 1 + Math.floor(p2() * 3); k < n; k++) {      // a few dark satellite specks off the ends
        const f = (p2() < 0.5 ? -1 : 1) * (0.75 + p2() * 0.45), o = (p2() - 0.5) * 1.4, rr = 1.6 + p2() * 2.4;
        c.filter = 'blur(0.6px)'; c.fillStyle = rgb(64, 52, 38, 0.8); c.beginPath(); c.ellipse(px + ex * rx * f - ey * ry * o, py + ey * rx * f + ex * ry * o, rr * 1.7, rr, ang, 0, Math.PI * 2); c.fill(); c.filter = 'none';
      }
      rc.fillStyle = grey(208, 0.85); rc.fill(body);                     // dry = matte surface
    }
    c.restore();
  }
  // ---- cut to the outline + dark margin line
  c.fillStyle = '#000';
  c.globalCompositeOperation = 'destination-in'; c.fill(path); c.globalCompositeOperation = 'source-over';
  c.strokeStyle = rgb(92, 76, 44, 0.75); c.lineWidth = 2.2; c.stroke(path);
  c.globalCompositeOperation = 'destination-in'; c.fill(path); c.globalCompositeOperation = 'source-over';
  // (r5) tear lips are NOT painted: the geometry browns the edges of the real tears per vertex (bananaLeaf)
  // fix1 (verifier I10): NO painted alpha notches any more. The r5 micro-tears (10-26 per tile) and the old-leaf
  // frayed margin (40-160 small triangles) cut a regular row of short white slits along every margin (a sawtooth
  // comb at 0.6-1.5 m). The only splits are now the 2-4 deep geometric ones per half blade (deepSplits).
  // r7 fix1 (verifier r7v_rt R1b: the one geometric margin tear of ban_d04's young blade read as a straight scissor-cut
  // wedge): the young tile carries 5 FRAYED margin tears instead (2.5-6 cm, along the lateral veins as banana blades tear,
  // stepping to a neighbouring vein now and then): a ragged split that opens to 7-14 mm at the margin, narrows over its
  // outer 60-85 % and runs on as a closed brown crack (no hairline see-through slit), frayed lips with small notches, an
  // irregular bite out of the margin at most mouths, neutral grey-brown dried lips (darker than the leaf on both faces, no
  // pale edge, not orange in the back light). Cut in the alpha; own PRNG.
  if (v === 0 && TATTER) {
    let sp = 0x2c1b3d57;
    const p3 = () => { sp = (sp + 0x6d2b79f5) | 0; let x = Math.imul(sp ^ (sp >>> 15), 1 | sp); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const TEAR = [[-1, 0.27, 46], [-1, 0.37, 30], [-1, 0.49, 62], [1, 0.46, 52], [1, 0.58, 30]];   // side, t, depth px (~11 px / cm)
    const LIP = rgb(74, 64, 52, 0.8), cuts = [];
    c.save(); c.clip(path); c.lineCap = 'round'; c.lineJoin = 'round';
    for (const [sg, t0, dep] of TEAR) {
      const t = t0 + (p3() - 0.5) * 0.015, xm = sg * hw(t), ym = t * L;
      const l = Math.hypot(1, COT), ux = -sg / l, uy = -COT / l, nx = -uy, ny = ux;      // inward along the vein / across it
      const depth = dep * (0.9 + p3() * 0.2), open = depth * (0.6 + p3() * 0.25), g0 = 8 + p3() * 7, N = Math.ceil((depth + 8) / 2);
      const A = [], B = [], M = [];
      let wob = 0, wv = 0;
      for (let k = 0; k <= N; k++) {
        const d = -8 + (k / N) * (depth + 8), fo = clamp((d + 8) / (open + 8), 0, 1);
        wv = 0.6 * wv + (p3() - 0.5) * 1.2; wob += wv;
        if (k > 2 && p3() < 0.1) wob += (p3() < 0.5 ? -1 : 1) * (1.5 + p3() * 2.5);   // steps to the next vein
        const cxp = xm + ux * d + nx * wob, cyp = ym + uy * d + ny * wob;
        M.push([cxp, cyp]);
        if (fo < 1) {
          const half = 0.5 * g0 * Math.pow(1 - fo, 1.2) + 0.5, fr = 0.5 + 1.6 * (1 - fo);
          const ja = (p3() - 0.5) * fr, jb = (p3() - 0.5) * fr;
          A.push([cxp + nx * (half + ja), cyp + ny * (half + ja)]); B.push([cxp - nx * (half + jb), cyp - ny * (half + jb)]);
        }
      }
      const gap = new Path2D();
      A.forEach(([x, y], k) => (k ? gap.lineTo(x, y) : gap.moveTo(x, y)));
      for (let k = B.length - 1; k >= 0; k--) gap.lineTo(B[k][0], B[k][1]);
      gap.closePath();
      cuts.push(gap);
      for (const P of [A, B]) for (let k = 2; k < P.length - 2; k++) if (p3() < 0.18) {   // small notches torn out of a lip
        const [qx, qy] = P[k], o = P === A ? 1 : -1, w = 1.2 + p3() * 1.8, dd = 1.5 + p3() * 2.5;
        const nt = new Path2D(); nt.moveTo(qx - ux * w, qy - uy * w); nt.lineTo(qx + nx * o * dd, qy + ny * o * dd); nt.lineTo(qx + ux * w, qy + uy * w); nt.closePath(); cuts.push(nt);
      }
      if (p3() < 0.75) cuts.push(blobPath(p3, xm + ux * 2, ym + uy * 2 + (p3() - 0.5) * 6, 6 + p3() * 7, 4 + p3() * 4, Math.atan2(uy, ux), 14, 0.3));   // a bite out of the margin
      // dried lips: a soft darker halo, then a brown band of uneven width either side of the split, then the closed crack
      c.strokeStyle = rgb(80, 74, 62, 0.2);
      for (const P of [A, B]) { c.lineWidth = 12; c.beginPath(); P.forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke(); }
      c.strokeStyle = LIP;
      for (const P of [A, B]) for (let k = 0; k < P.length - 1; k++) {
        c.lineWidth = (4 + p3() * 5) * (1 - 0.5 * k / P.length);
        c.beginPath(); c.moveTo(P[k][0], P[k][1]); c.lineTo(P[k + 1][0], P[k + 1][1]); c.stroke();
      }
      const crack = M.slice(Math.max(0, A.length - 3));
      c.strokeStyle = rgb(80, 74, 62, 0.28); c.lineWidth = 5; c.beginPath(); crack.forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke();
      c.strokeStyle = rgb(62, 54, 44, 0.85); c.lineWidth = 1.6; c.beginPath(); crack.forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke();
      rc.save(); rc.strokeStyle = grey(205, 0.8); rc.lineWidth = 10; rc.lineCap = 'round'; rc.beginPath(); M.forEach(([x, y], k) => (k ? rc.lineTo(x, y) : rc.moveTo(x, y))); rc.stroke(); rc.restore();
    }
    c.strokeStyle = LIP; c.lineWidth = 5; for (const P of cuts) c.stroke(P);       // the bites / notches get a brown rim too
    c.restore();
    c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000';          // then every split / bite / notch is cut out
    for (const P of cuts) c.fill(P);
    c.globalCompositeOperation = 'source-over';
  }
  c.restore(); h.restore(); rc.restore();
  c0.drawImage(lc, x0, y0);
}

/** r7 fix1: an organic blob at (x, y), radii rx / ry, rotated by ang: harmonics 2..6 of the outline + jitter j */
function blobPath(q, x, y, rx, ry, ang, n = 18, j = 0.2) {
  const p = new Path2D(), ca = Math.cos(ang), sa = Math.sin(ang), H = [];
  for (let k = 2; k <= 6; k++) H.push([k, (0.32 / k) * (0.4 + q()), q() * 6.28]);
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    let rr = 1 + j * (q() - 0.5);
    for (const [f, am, ph] of H) rr += am * Math.sin(a * f + ph);
    const lx = Math.cos(a) * rx * rr, ly = Math.sin(a) * ry * rr;
    if (k) p.lineTo(x + lx * ca - ly * sa, y + lx * sa + ly * ca); else p.moveTo(x + lx * ca - ly * sa, y + lx * sa + ly * ca);
  }
  p.closePath();
  return p;
}

function paintLeafAtlas(renderer, r, tears) {
  const A = makeAtlas(renderer, 2048, 2048, (c, h, W, Hh, rc) => {
    for (let v = 0; v < NV; v++) {
      for (const g of [c, h, rc]) { g.save(); g.beginPath(); g.rect(v * LW, 0, LW, LH); g.clip(); }
      paintBananaLeaf(c, h, rc, v * LW, 0, r, v, tears[v]);
      c.restore(); h.restore(); rc.restore();
    }
  }, { bg: [58, 88, 56], normal: 2.2, rough: true, name: 'banana' });
  A.leaf = [0, 1, 2, 3].map((v) => A.uv(v * LW + 1, 1, v * LW + LW - 1, LH - 1));
  return A;
}

// ============================================================================ stem / dead-leaf atlas
const SH_W = 384, SH_H = 1536;        // 4 sheath columns (x 0..1536, y 0..1536); v = 0 (top) = base of the stem
const SK = 512;                       // 3 dry-skirt tiles (x 0..1536, y 1536..2048); v = 0 (top) attached, bottom torn
function paintSheath(c, h, rc, x0, y0, W, Hh, r, k) {
  const outer = k / 3;                // 0 innermost (greenest) .. 1 outermost (browner, more streaked)
  const g = c.createLinearGradient(0, y0, 0, y0 + Hh);
  // r5 t3: darker, greyer watery green (glaucous), purple-brown toward the corm, browner on the outer sheaths
  g.addColorStop(0, rgb(...mixArr([74, 56, 56], [70, 52, 48], outer)));
  g.addColorStop(0.03, rgb(...mixArr([76, 66, 58], [74, 62, 54], outer)));
  // r6 (resume 3): outer sheaths stay GREEN (were khaki: the stems read as wooden trunks); only the corm zone is purple-brown
  g.addColorStop(0.07, rgb(...mixArr([80, 78, 64], [80, 74, 60], outer)));
  g.addColorStop(0.14, rgb(...mixArr([80, 98, 76], [80, 96, 70], outer)));
  g.addColorStop(0.6, rgb(...mixArr([88, 112, 86], [86, 108, 78], outer)));
  g.addColorStop(1, rgb(...mixArr([98, 122, 92], [94, 118, 84], outer)));
  c.fillStyle = g; c.fillRect(x0, y0, W, Hh);
  rc.fillStyle = grey(100); rc.fillRect(x0, y0, W, Hh);       // r6: wet, waxy sheath (glossier film)
  // purple-brown flushes in long vertical bands (basjoo sheaths), soft-edged
  for (let i = 0; i < 9 + outer * 6; i++) {
    const bx = x0 + r() * W, bw = 8 + r() * 40, by0 = y0 + Math.pow(r(), 2.2) * Hh * 0.7, bh = 120 + r() * 600;
    const gg = c.createLinearGradient(bx - bw, 0, bx + bw, 0);
    const cc = r() < 0.6 ? [88, 50, 56] : [78, 62, 46];
    const aa = 0.1 + r() * 0.18 + outer * 0.05;
    gg.addColorStop(0, rgb(...cc, 0)); gg.addColorStop(0.5, rgb(...cc, aa)); gg.addColorStop(1, rgb(...cc, 0));
    // long soft-ended band (fades at both ends: no hard rectangle ends)
    c.fillStyle = gg;
    for (let q = 0; q < 6; q++) { const f0 = q / 6; c.globalAlpha = Math.sin(Math.PI * (q + 0.5) / 6); c.fillRect(bx - bw, by0 + bh * f0, bw * 2, bh / 6 + 1); }
    c.globalAlpha = 1;
  }
  // glaucous bloom (pale waxy patches, slightly glossier)
  for (let i = 0; i < 18; i++) {
    const bx = x0 + r() * W, by0 = y0 + Hh * (0.2 + r() * 0.8), rr = 20 + r() * 60;
    const gg = c.createRadialGradient(bx, by0, 0, bx, by0, rr);
    gg.addColorStop(0, rgb(170, 186, 160, 0.08)); gg.addColorStop(1, rgb(170, 186, 160, 0));
    c.save(); c.translate(bx, by0); c.scale(0.5, 2.2); c.translate(-bx, -by0); c.fillStyle = gg; c.fillRect(bx - rr, by0 - rr, rr * 2, rr * 2); c.restore();
  }
  // fine longitudinal striation (fibre bundles under the epidermis)
  for (let x = x0; x < x0 + W; x += 1.4 + r() * 2.6) {
    const a = 0.035 + r() * 0.07, light = r() < 0.5;
    c.fillStyle = light ? rgb(156, 174, 136, a) : rgb(34, 50, 32, a); c.fillRect(x, y0, 0.7 + r() * 0.9, Hh);
    h.fillStyle = light ? 'rgba(150,150,150,0.3)' : 'rgba(100,100,100,0.3)'; h.fillRect(x, y0, 1, Hh);
  }
  // r6 (a5-detail#6): LONG dark-brown longitudinal streaks (no dashes / dot clusters): thin fibre-following lines
  // fading at both ends, in loose bundles, denser low and on the outer sheaths, plus a few diffuse brown smudges
  const cols = [[52, 34, 28], [40, 30, 24], [64, 44, 34], [46, 34, 34]];
  const nB = Math.round(6 + outer * 8);
  for (let q = 0; q < nB; q++) {
    const bx = x0 + r() * W, col = cols[Math.floor(r() * cols.length)], ns = 2 + Math.floor(r() * 5);
    const by0 = y0 + Math.pow(r(), 1.4) * Hh * 0.75;
    for (let i = 0; i < ns; i++) {
      const len = Hh * (0.18 + r() * 0.5), x = bx + (r() - 0.5) * 30, y = by0 + (r() - 0.5) * 120;
      streak(c, x, y, len, 0.7 + r() * 1.6, col, 0.3 + r() * 0.4, r);
      h.fillStyle = 'rgba(116,116,116,0.3)'; h.fillRect(x - 0.8, y, 1.6, len);
    }
  }
  for (let i = 0; i < 6 + outer * 6; i++) {
    const bx = x0 + r() * W, by0 = y0 + Math.pow(r(), 1.8) * Hh * 0.85, rr = 14 + r() * 40;
    const gg = c.createRadialGradient(bx, by0, 0, bx, by0, rr);
    gg.addColorStop(0, rgb(58, 40, 32, 0.16 + r() * 0.16)); gg.addColorStop(1, rgb(58, 40, 32, 0));
    c.save(); c.translate(bx, by0); c.scale(0.35, 3.2); c.translate(-bx, -by0); c.fillStyle = gg; c.fillRect(bx - rr, by0 - rr, rr * 2, rr * 2); c.restore();
  }
  // dry base zone on outer sheaths
  if (outer > 0.6) {
    const dh = Hh * (0.03 + 0.07 * outer);
    const dg = c.createLinearGradient(0, y0, 0, y0 + dh);
    dg.addColorStop(0, rgb(104, 86, 66, 0.9)); dg.addColorStop(0.7, rgb(110, 92, 70, 0.5)); dg.addColorStop(1, rgb(110, 92, 70, 0));
    c.fillStyle = dg; c.fillRect(x0, y0, W, dh);
    rc.fillStyle = grey(196, 0.8); rc.fillRect(x0, y0, W, dh * 0.8);
    for (let i = 0; i < 60; i++) { const x = x0 + r() * W; c.fillStyle = rgb(70 + r() * 50, 58 + r() * 30, 44, 0.3); c.fillRect(x, y0, 1 + r() * 2, dh * (0.4 + r() * 0.8)); }
  }
  // papery sheath margin along the right edge (the overlapping edge of the sheet) + its shadow line
  const mx = x0 + W - 13;
  const mg = c.createLinearGradient(mx, 0, mx + 12, 0);
  // r6 (resume 3): a subtle, uneven margin (was a bright straight seam line down the stem)
  mg.addColorStop(0, rgb(110, 124, 92, 0.3)); mg.addColorStop(0.5, rgb(124, 128, 98, 0.45)); mg.addColorStop(1, rgb(110, 100, 80, 0.55));
  c.fillStyle = mg; c.fillRect(mx, y0, 13, Hh);
  for (let y = y0; y < y0 + Hh; y += 30 + r() * 90) { c.fillStyle = rgb(96, 84, 64, 0.2 + r() * 0.3); c.fillRect(mx + 2, y, 10, 20 + r() * 120); }
  c.fillStyle = rgb(30, 40, 26, 0.3); c.fillRect(mx - 3, y0, 2.5, Hh);
  h.fillStyle = 'rgb(176,176,176)'; h.fillRect(mx, y0, 13, Hh); h.fillStyle = 'rgb(84,84,84)'; h.fillRect(mx - 3, y0, 3, Hh);
  rc.fillStyle = grey(186); rc.fillRect(mx, y0, 13, Hh);
}

function paintSkirt(c, h, rc, x0, y0, W, Hh, r) {
  // dry, papery, fibrous outer sheath; v = 0 (tile top) at the soil, tile bottom = torn free top edge
  const g = c.createLinearGradient(0, y0, 0, y0 + Hh);
  g.addColorStop(0, rgb(62, 54, 46)); g.addColorStop(0.25, rgb(88, 78, 64)); g.addColorStop(1, rgb(112, 102, 84));   // r6: greyer, less tan
  c.fillStyle = g; c.fillRect(x0, y0, W, Hh);
  rc.fillStyle = grey(214); rc.fillRect(x0, y0, W, Hh);
  for (let x = x0; x < x0 + W; x += 1 + r() * 3) {
    const light = r() < 0.5, y1 = y0 + r() * Hh * 0.5, len = Hh * (0.2 + r() * 0.8);
    c.fillStyle = light ? rgb(170, 150, 120, 0.03 + r() * 0.06) : rgb(50, 40, 30, 0.03 + r() * 0.06); c.fillRect(x, y1, 0.8 + r(), len);
    h.fillStyle = light ? 'rgba(150,150,150,0.3)' : 'rgba(106,106,106,0.3)'; h.fillRect(x, y1, 1.2, len);
  }
  // crumpled papery tissue: soft light / dark folds at random angles
  for (let i = 0; i < 70; i++) {
    const x = x0 + r() * W, y = y0 + r() * Hh, rr = 8 + r() * 40, a = r() * Math.PI;
    const gg = c.createRadialGradient(x, y, 0, x, y, rr), lt = r() < 0.5;
    gg.addColorStop(0, lt ? rgb(160, 142, 114, 0.18) : rgb(54, 44, 34, 0.2)); gg.addColorStop(1, lt ? rgb(160, 142, 114, 0) : rgb(54, 44, 34, 0));
    c.save(); c.translate(x, y); c.rotate(a); c.scale(1, 0.35); c.translate(-x, -y); c.fillStyle = gg; c.fillRect(x - rr, y - rr, rr * 2, rr * 2); c.restore();
    h.save(); h.translate(x, y); h.rotate(a); h.scale(1, 0.3); h.fillStyle = lt ? 'rgba(170,170,170,0.35)' : 'rgba(86,86,86,0.35)'; h.beginPath(); h.arc(0, 0, rr * 0.7, 0, Math.PI * 2); h.fill(); h.restore();
  }
  for (let i = 0; i < 40; i++) streak(c, x0 + r() * W, y0 + r() * Hh, 30 + r() * 220, 2 + r() * 8, [62, 50, 40], 0.15 + r() * 0.25, r);
  for (let i = 0; i < 26; i++) streak(c, x0 + r() * W, y0 + r() * Hh, 20 + r() * 160, 2 + r() * 6, [150, 132, 104], 0.12 + r() * 0.2, r);
  // splits and the ragged top edge (alpha), dark lips
  // fix1 resume: the cut fill was the last crumple RADIAL GRADIENT (alpha 0 away from its centre), so destination-out
  // removed nothing: the skirt tile was fully opaque (probe: 0 transparent texels) and the skirt top was only the
  // geometric zigzag of its top row. Cut with an opaque fill.
  c.save(); c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000';
  for (let i = 0; i < 12; i++) {
    const x = x0 + 10 + r() * (W - 20), dep = 30 + r() * 300, w2 = 0.8 + r() * 3;
    c.beginPath(); c.moveTo(x - w2, y0 + Hh); c.lineTo(x + (r() - 0.5) * 8, y0 + Hh - dep); c.lineTo(x + w2, y0 + Hh); c.closePath(); c.fill();
  }
  // fix1 resume (verifier I10 'stack of flat pointed triangle shards', seen again on the base skirt at ban_d03): the gaps
  // were V-notches between pointed tongues and the top edge a random sawtooth (a spike every 4-14 px, up to 98 px deep)
  // -> a crown of paper teeth. The sheath tears ALONG its fibres: parallel-sided slots with a blunt, rounded inner end
  // leave ribbons with ragged flat-ish tops, and the free edge is a low, smoothed fray. Same r() draws as before.
  for (let x = x0; x < x0 + W; x += 18 + r() * 40) {   // fibre-parallel tears between ribbons
    const dep = 40 + r() * 160, w2 = (6 + r() * 16) * 0.42, o1 = (r() - 0.5) * 6, o2 = (r() - 0.5) * 6, o3 = (r() - 0.5) * 6, B0 = y0 + Hh;
    c.beginPath(); c.moveTo(x - w2, B0); c.lineTo(x - w2 * 0.8 + o1, B0 - dep * 0.88); c.quadraticCurveTo(x + o2, B0 - dep * 1.02, x + w2 * 0.8 + o3, B0 - dep * 0.86); c.lineTo(x + w2, B0); c.closePath(); c.fill();
  }
  c.beginPath(); c.moveTo(x0, y0 + Hh);
  let fray = 10;
  for (let x = x0; x <= x0 + W; x += 4 + r() * 10) { fray = 0.65 * fray + 0.35 * (6 + Math.pow(r(), 3) * 46); c.lineTo(x, y0 + Hh - fray); }
  c.lineTo(x0 + W, y0 + Hh); c.closePath(); c.fill();
  for (const side of [0, 1]) {   // frayed vertical edges of the partial sheet
    for (let y = y0 + 20; y < y0 + Hh; y += 6 + r() * 18) {
      const dep = 2 + Math.pow(r(), 2) * 22, xx = side ? x0 + W : x0;
      c.beginPath(); c.moveTo(xx, y); c.lineTo(xx + (side ? -dep : dep), y + 3 + r() * 10); c.lineTo(xx, y + 6 + r() * 6); c.closePath(); c.fill();
    }
  }
  for (let i = 0; i < 6; i++) { const x = x0 + r() * W, y = y0 + Hh * (0.3 + r() * 0.6); c.beginPath(); c.ellipse(x, y, 1.5 + r() * 4, 6 + r() * 24, 0, 0, Math.PI * 2); c.fill(); }
  c.restore();
}

function paintDeadLeaf(c0, h, rc, x0, y0, r) {
  // grey-brown, paler veins, matte; frayed margin; drawn like the live leaf tile (same layout) for bananaLeaf()
  const L = LH - 8, W = (LW / 2) * MARGIN, HALF = LW / 2;
  const hw = (t) => W * bladeHW(t) * (0.9 + 0.1 * Math.sin(t * 9));
  const path = leafPath(L, hw, { steps: 100 });
  const lc = document.createElement('canvas'); lc.width = LW; lc.height = LH;
  const c = lc.getContext('2d', { willReadFrequently: true });
  c.save(); c.translate(LW / 2, 4); h.save(); h.translate(x0 + LW / 2, y0 + 4); rc.save(); rc.translate(x0 + LW / 2, y0 + 4);
  const gr = c.createLinearGradient(-W, 0, W, 0);
  // r5 t3: dull grey-brown (dry banana leaves go buff-grey, not warm brown), darker toward the margins
  gr.addColorStop(0, rgb(84, 76, 66)); gr.addColorStop(0.45, rgb(112, 104, 90)); gr.addColorStop(0.5, rgb(122, 114, 98)); gr.addColorStop(0.55, rgb(112, 104, 90)); gr.addColorStop(1, rgb(84, 76, 66));
  c.fillStyle = gr; c.fillRect(-HALF, -4, LW, LH);
  h.fillStyle = 'rgb(140,140,140)'; h.fill(path);
  rc.fillStyle = grey(222); rc.fillRect(-HALF, -4, LW, LH);
  for (let i = 0; i < 90; i++) {
    const mx = (r() * 2 - 1) * W, my = r() * L, rr = 20 + r() * 90;
    const gg = c.createRadialGradient(mx, my, 0, mx, my, rr);
    const cc = r() < 0.4 ? [138, 128, 110] : r() < 0.6 ? [100, 96, 90] : [64, 54, 44];
    gg.addColorStop(0, rgb(...cc, 0.1 + r() * 0.18)); gg.addColorStop(1, rgb(...cc, 0));
    c.save(); c.translate(mx, my); c.rotate(Math.atan(COT) * (mx > 0 ? 1 : -1)); c.scale(1.8, 0.5); c.translate(-mx, -my);
    c.fillStyle = gg; c.fillRect(mx - rr, my - rr, rr * 2, rr * 2); c.restore();
  }
  // paler lateral veins (dense, parallel) and darker interveinal creases
  for (const side of [-1, 1]) {
    for (let y = 4; y < L; y += 4 + r() * 5) {
      const pale = r() < 0.55;
      c.strokeStyle = pale ? rgb(164, 150, 124, 0.12 + r() * 0.18) : rgb(60, 50, 40, 0.1 + r() * 0.12); c.lineWidth = pale ? 1.2 : 0.9;
      c.beginPath(); c.moveTo(side * 9, y); c.lineTo(side * W * 1.02, y + W * COT * 1.02); c.stroke();
      h.strokeStyle = pale ? 'rgba(180,180,180,0.5)' : 'rgba(96,96,96,0.5)'; h.lineWidth = 1.4;
      h.beginPath(); h.moveTo(side * 9, y); h.lineTo(side * W * 1.02, y + W * COT * 1.02); h.stroke();
    }
  }
  // crumple creases (short random dark/light lines)
  for (let i = 0; i < 260; i++) {
    const x = (r() * 2 - 1) * W, y = r() * L, a = r() * Math.PI, l = 6 + r() * 40;
    c.strokeStyle = r() < 0.5 ? rgb(56, 46, 36, 0.18) : rgb(170, 156, 128, 0.14); c.lineWidth = 1 + r();
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); c.stroke();
    h.strokeStyle = 'rgba(100,100,100,0.4)'; h.beginPath(); h.moveTo(x, y); h.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); h.stroke();
  }
  // pale midrib
  c.fillStyle = rgb(130, 120, 102, 0.9); h.fillStyle = 'rgb(200,200,200)';
  for (const g of [c, h]) { g.beginPath(); g.moveTo(-15, 0); g.lineTo(-4, L); g.lineTo(4, L); g.lineTo(15, 0); g.closePath(); g.fill(); }
  // fix1: a darker, curled dry rim along the margin (reads as the thin rolled edge of a dead leaf)
  c.save(); c.clip(path); c.strokeStyle = rgb(62, 54, 44, 0.55); c.lineWidth = 9; c.stroke(path); c.restore();
  // cut to the outline; frayed margin and a few holes
  c.fillStyle = '#000'; c.globalCompositeOperation = 'destination-in'; c.fill(path);
  c.globalCompositeOperation = 'destination-out';
  // fix1 (verifier I10): no sawtooth (was 220 small triangles = a zigzag outline); irregular rounded bites of every size
  // where the dry margin crumbled, and a few long fibre splits along the veins
  for (let i = 0; i < 34; i++) {
    const t = 0.03 + r() * 0.95, side = r() < 0.5 ? -1 : 1, ex = side * hw(t) * 1.02, ey = t * L;
    const dep = 4 + Math.pow(r(), 1.8) * 46, w2 = dep * (0.5 + r() * 1.4);
    c.beginPath(); c.moveTo(ex, ey - w2);
    c.bezierCurveTo(ex - side * dep * (0.3 + r() * 0.5), ey - w2 * (0.6 + r() * 0.4), ex - side * dep * (0.8 + r() * 0.4), ey - w2 * 0.3 + (r() - 0.5) * w2 * 0.4, ex - side * dep, ey + (r() - 0.5) * w2 * 0.3);
    c.bezierCurveTo(ex - side * dep * (0.8 + r() * 0.3), ey + w2 * 0.4, ex - side * dep * (0.2 + r() * 0.4), ey + w2 * (0.6 + r() * 0.4), ex, ey + w2);
    c.closePath(); c.fill();
  }
  for (let i = 0; i < 9; i++) {
    const t = 0.05 + r() * 0.9, side = r() < 0.5 ? -1 : 1, ex = side * hw(t) * 1.02, ey = t * L + hw(t) * COT;
    const dep = (0.15 + r() * 0.4) * hw(t), w2 = 0.6 + r() * 1.2;
    c.beginPath(); c.moveTo(ex, ey - w2); c.lineTo(ex - side * dep, ey - dep * COT); c.lineTo(ex, ey + w2); c.closePath(); c.fill();
  }
  for (let i = 0; i < 14; i++) { const x = (r() * 2 - 1) * W * 0.8, y = r() * L; c.beginPath(); c.ellipse(x, y, 2 + r() * 7, 1 + r() * 3, Math.atan(COT), 0, Math.PI * 2); c.fill(); }
  c.globalCompositeOperation = 'source-over';
  c.restore(); h.restore(); rc.restore();
  c0.drawImage(lc, x0, y0);
}

function paintStemAtlas(renderer, r) {
  const B = makeAtlas(renderer, 2048, 2048, (c, h, W, Hh, rc) => {
    const clip = (x, y, w, hh, fn) => { for (const g of [c, h, rc]) { g.save(); g.beginPath(); g.rect(x, y, w, hh); g.clip(); } fn(); c.restore(); h.restore(); rc.restore(); };
    for (let k = 0; k < 4; k++) clip(k * SH_W, 0, SH_W, SH_H, () => paintSheath(c, h, rc, k * SH_W, 0, SH_W, SH_H, r, k));
    for (let q = 0; q < 3; q++) clip(q * SK, SH_H, SK, SK, () => paintSkirt(c, h, rc, q * SK, SH_H, SK, SK, r));
    clip(1536, 0, 512, 2048, () => paintDeadLeaf(c, h, rc, 1536, 0, r));
  }, { bg: [96, 92, 72], normal: 2.0, rough: true, name: 'bananaStem' });
  B.sheath = [0, 1, 2, 3].map((k) => B.uv(k * SH_W + 2, 2, k * SH_W + SH_W - 2, SH_H - 2));
  B.skirt = [0, 1, 2].map((q) => B.uv(q * SK + 1, SH_H + 1, q * SK + SK - 1, SH_H + SK - 1));
  B.dead = B.uv(1536 + 1, 1, 2047, 2047);
  B.petiole = B.uv(2, SH_H * 0.55, SH_W - 16, SH_H * 0.95);
  return B;
}

// ============================================================================ geometry
const LCOLS = 12;                     // r6: columns across a half blade (tears stop at a column); fix2 8 -> 12 (smooth droop / lips)
const WIND_FROM = V(1, 0, 0.5).normalize();   // prevailing wind (from the east-south-east): the windward halves tear more

/**
 * fix1 (verifier I10, live leaves): 0-4 DEEP splits per half blade instead of many short / partial ones. The splits
 * sit in one group on the outer half of the blade (centre t 0.55-0.8), 6-13 % of the blade length apart (strips stay
 * 10-20 cm wide: no narrow shards at the tapering tip, none beyond t 0.9), more on the windward half; every split
 * runs to the midrib (jk 0) or stops one column short of it (jk 1). Returns [{ t, jk, lip }] sorted by t.
 */
function deepSplits(r, nLo, nHi, windK, lipP, lipR) {
  const n = Math.min(nHi, nLo + Math.floor(Math.pow(r(), 1 / windK) * (nHi - nLo + 1)));
  const out = [];
  if (n <= 0) return out;
  const gaps = []; for (let i = 0; i < n - 1; i++) gaps.push(0.06 + r() * 0.07);
  const span = gaps.reduce((a, b) => a + b, 0);
  let t = clamp(0.55 + r() * 0.25 - span / 2, 0.24, 0.9 - span);
  for (let i = 0; i < n; i++) {
    out.push({ t: clamp(t + (r() - 0.5) * 0.02, 0.22, 0.9), jk: r() < 0.72 ? 0 : 1, lip: r() < lipP ? lipR[0] + r() * lipR[1] : 0 });
    if (i < n - 1) t += gaps[i];
  }
  return out;
}

/** fix1: dead blade tears, stratified over the whole length (the dry blade shreds everywhere), mostly to the midrib */
function deadTears(r, n) {
  const out = [], w = 0.84 / n;
  for (let i = 0; i < n; i++) out.push({ t: 0.1 + w * (i + 0.5 + (r() - 0.5) * 0.7), jk: r() < 0.8 ? 0 : 2, lip: 0 });
  return out;
}

/** hash of a number -> [0, 1) (r7: per-leaf choices without rng draws) */
const hash1 = (x) => { const q = Math.sin(x * 12.9898 + 78.233) * 43758.5453; return q - Math.floor(q); };

/** emit the quads of a (rows x cols) vertex grid with the winding that agrees with the stored normals */
function gridQuads(g, base, rows, cols) {
  const P3 = (vi) => V(g.p[vi * 3], g.p[vi * 3 + 1], g.p[vi * 3 + 2]);
  let fwd = true;
  for (let q = 0; q < Math.min(rows - 1, 4); q++) {          // first non-degenerate quad decides
    const a = base + q * cols, e1 = P3(a + 1).sub(P3(a)), e2 = P3(a + cols).sub(P3(a));
    const cr = e1.cross(e2);
    if (cr.lengthSq() < 1e-14) continue;
    fwd = cr.dot(V(g.n[a * 3], g.n[a * 3 + 1], g.n[a * 3 + 2])) > 0; break;
  }
  for (let i = 0; i < rows - 1; i++) for (let j = 0; j < cols - 1; j++) {
    const q = base + i * cols + j;
    if (fwd) g.quad(q, q + 1, q + cols + 1, q + cols); else g.quad(q, q + cols, q + cols + 1, q + 1);
  }
}

/** live leaf midrib frames: arching petiole-to-tip curve with roll / curl / spiral (r5 maths) */
function liveFrames(o, n) {
  const P = [], Ts = [], Ns = [], Ss = [];
  const p = o.start.clone(), T = o.dir0.clone().normalize(), up = V(0, 1, 0);
  const roll = o.roll || 0, curl = o.curl || 0, spiral = o.spiral || 0;
  // fix1 resume (verifier I10 'stack of pointed triangle shards'): the r5 bend profile (0.15 + 2.55 t^2) hooked the tip of
  // old leaves (bend up to 3 rad) on a midrib radius of ~0.18 m, smaller than the drooping half blade hanging on the
  // concave side (w sin(theta) up to ~0.2 m) -> the rows folded over each other into a zigzag of shards at every tip.
  // Cap the curvature (radius >= 1.15 x half width, so no theta can fold a row back) and give the excess to the
  // uncapped segments (same total bend: the leaf still reaches the same place, the arch is just more even).
  const step = o.len / n, aMax = step / (1.15 * (o.wid / 2) / MARGIN);
  const ang = []; for (let i = 0; i < n; i++) { const t = i / n; ang.push(o.bend / n * (0.15 + 2.55 * t * t)); }
  for (let it = 0; it < 6; it++) {
    let ex = 0, free = 0;
    for (let i = 0; i < n; i++) { if (ang[i] > aMax) { ex += ang[i] - aMax; ang[i] = aMax; } else if (ang[i] < aMax) free += ang[i]; }
    if (ex < 1e-6 || free < 1e-6) break;
    const k = 1 + ex / free;
    for (let i = 0; i < n; i++) if (ang[i] < aMax) ang[i] *= k;
  }
  // fix1 resume (ROOT CAUSE of the 'stack of pointed triangle shards', verifier I10): the side axis was re-derived every
  // row as T x up. Where an arched leaf's midrib passes through vertical (old leaves bend up to 3 rad, the tip hangs
  // straight down) T x up degenerates and swings / flips from row to row, so each row of the hanging tip pointed its
  // half blades in a different direction: a pine-cone stack of horizontal shards below every hooked leaf. The side
  // axis is now parallel-transported (rotated with T by the same bend rotation), so it stays continuous through
  // vertical; roll / curl / spiral are applied on top of it as before.
  const Sb = T.clone().cross(up); if (Sb.lengthSq() < 1e-4) Sb.set(1, 0, 0); Sb.normalize();
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const S = Sb.clone();
    rotAxis(S, T, roll * t + curl * 1.6 * t * t + spiral * t);
    const N = S.clone().cross(T).normalize();
    P.push(p.clone()); Ts.push(T.clone()); Ns.push(N); Ss.push(S);
    if (i < n) {
      p.addScaledVector(T, step);
      rotAxis(T, S, -ang[i]); rotAxis(Sb, S, -ang[i]);
      Sb.addScaledVector(T, -Sb.dot(T)).normalize();
    }
  }
  return { P, Ts, Ns, Ss };
}

/**
 * Dead leaf frames (r6, a5-detail#6): the petiole snapped at the crown and the dry blade hangs DOWN the pseudostem,
 * folded shut along its midrib (both halves on the +N side, upper faces together) and lying tangent to the stem, so
 * the dead leaves form a hanging skirt instead of shredded planes. A kinked midrib that gravity pulls down and a
 * gentle twist; the fold faces along the stem's tangent (o.foldSign).
 */
function deadFrames(o, r, n) {
  const P = [], Ts = [], Ns = [], Ss = [];
  const p = o.start.clone(), T = o.dir0.clone().normalize(), down = V(0, -1, 0);
  for (let i = 0; i <= n; i++) {
    const R = V(p.x - o.stem.x, 0, p.z - o.stem.z);
    const dist = R.length(); if (dist < 1e-4) R.set(1, 0, 0); else R.multiplyScalar(1 / dist);
    const Tg = V(-R.z, 0, R.x).multiplyScalar(o.foldSign);
    const N = Tg.addScaledVector(T, -Tg.dot(T)).normalize();
    rotAxis(N, T, (o.twist || 0) * i / n);
    const S = T.clone().cross(N).normalize();
    P.push(p.clone()); Ts.push(T.clone()); Ns.push(N); Ss.push(S);
    if (i < n) {
      p.addScaledVector(T, o.len / n);
      rotAxis(T, S, (r() - 0.5) * 0.2);                       // kinks of a dry, crumpled midrib
      T.lerp(down, 0.12).normalize();
      const want = o.stemR + 0.035;                            // hangs against the stem
      if (dist > want) T.addScaledVector(R, -0.2 * Math.min(1, (dist - want) / 0.08)).normalize();
      else if (dist < want - 0.02) T.addScaledVector(R, 0.12).normalize();
    }
  }
  return { P, Ts, Ns, Ss };
}

/**
 * One banana blade (live or dead), r6:
 *  * cross-section: each half bends DOWN from the midrib (V of 10-20 deg, o.fold) and droops toward the margin, with
 *    a lengthwise undulation of the margin (low + high frequency); dead leaves: halves folded shut along the midrib.
 *  * a raised midrib (channel between two shoulders on top) and a pale rounded KEEL underneath (live leaves).
 *  * tears (o.tears = { -1: [...], 1: [...] } from deepSplits / deadTears): each half is a run of strips separated by tear rows;
 *    a partial tear only opens beyond its column jk: there the two strips share coincident vertices (normals
 *    averaged), beyond it a gap opens and each strip droops / twists / hangs on its own; strip displacements are
 *    blended to the shared value along closed tear rows, so the blade never cracks.
 *  * browned (grey-brown) tear lips on older leaves only where the tear is open.
 * o: start, dir0, len, wid, bend, roll, rect, variant (0 young .. 3 old), droop, fold, tears, tint, wfn, flipU,
 *    dead, frames (dead: deadFrames), crumple (m), hang (m), ragged (0..1, free strips lose their outer part), beads
 */
function bananaLeaf(g, r, o) {
  // fix2 (verifier I10 'margins are polyline segments' at 0.6 m): 44 -> 84 rows (4-5 cm -> ~2 cm per row on a 1.6-2 m blade)
  // r7: o.cols (the half-unrolled youngest leaf needs ~28 columns to round its scroll)
  const n = o.segs ?? 84, rect = o.rect, C = o.cols ?? LCOLS;
  const { P, Ts, Ns, Ss } = o.frames || liveFrames(o, n);
  const nF = P.length - 1;
  const lerpFrame = (t) => {
    const f = clamp(t, 0, 1) * nF, i = Math.min(nF - 1, Math.floor(f)), k = f - i;
    return [P[i].clone().lerp(P[i + 1], k), Ns[i].clone().lerp(Ns[i + 1], k).normalize(), Ss[i].clone().lerp(Ss[i + 1], k).normalize()];
  };
  const W2 = (o.wid / 2) / MARGIN;
  const uMid = (rect[0] + rect[2]) / 2, uHalf = (rect[2] - rect[0]) / 2, fu = o.flipU ? -1 : 1;
  const tint = o.tint || [1, 1, 1];
  const ph = r() * 6.28, sc = o.wid / 0.5, curl = o.curl || 0, dead = !!o.dead;
  const fold = o.fold ?? 0;
  // base cross-section angle of a half blade at (t, s) (+ = up from the blade plane)
  const theta0 = dead
    ? (t, s) => (o.fold0 ?? 1.0) + 0.4 * s
    : (t, s) => -fold * Math.sqrt(Math.sin(Math.PI * clamp(t * 0.9 + 0.05, 0, 1))) - o.droop * Math.pow(s, 1.6) - curl * 1.9 * s * s;
  // fix2 (verifier I10 underside 'one uniform sheet'): per-vertex lamina THICKNESS 0..1 in plLeaf.y (plLeaf.x stays 0 = no
  // true-leaf flutter): thick at the midrib, thin mid-lamina with a slow per-leaf patchiness, a firmer / drier margin band,
  // thicker toward the base; old leaves thicker. mat.js (plThickK, banana only) scales the back-lit transmission with it.
  const thick = (t, side, s) => clamp(0.2 + 0.2 * noise.noise2(t * 5.3 + ph, s * 2.7 + side * 3.1) + 0.08 * noise.noise2(t * 17 + ph * 2, s * 7 + side)
    + 0.8 * (1 - smoothstep(S_MID, S_MID + 0.22, s)) + 0.45 * smoothstep(0.8, 1.0, s) + 0.18 * Math.pow(1 - clamp(t, 0, 1), 3)
    + (o.variant >= 3 ? 0.16 : o.variant === 0 ? -0.05 : 0), 0, 1);
  // r7 (R1a, verifier I10 'the young upright leaf is a flat rectangular board'): o.unroll = { side, t0, t1 } = the youngest
  // open leaf, HALF UNROLLED: its `side` half is still rolled into a scroll beside the midrib (upper face inside, like the
  // cigar it came from) up to t0 and opens out over t0..t1 (fully open toward the tip); the cross-section of the rolled
  // half is an Euler spiral (curvature K0 at the midrib growing to K1 at the margin, so the turns nest without crossing),
  // scaled by the roll amount: at 0 it is exactly the open blade. The other half stands in a V fold (o.fold < 0).
  const un = dead ? null : o.unroll || null;
  const W0 = S_MID * W2, K0 = 1 / 0.034, KG = (1 / 0.011 - K0) / Math.max(0.05, W2 * (1 - S_MID));
  const rollAt = (t) => (un ? 1 - smoothstep(un.t0, un.t1, t) : 0);
  // r7 fix1: kk (the base taper factor) scales the whole spiral with the narrowed blade (curvature / kk, its gradient
  // / kk^2): toward the base the scroll tightens into a thin roll that hugs the midrib instead of ending as a wide tube
  const scroll = (w, th, rho, kk = 1) => {   // -> [across (side x S), up (N), surface angle] of the rolled half at width w
    if (w <= W0 || rho < 1e-3) return [Math.cos(th) * w, Math.sin(th) * w, th];
    const L = w - W0, ns = Math.max(2, Math.ceil(L / 0.002)), du = L / ns, k0 = K0 / kk, kg = KG / (kk * kk);
    let x = Math.cos(th) * W0, y = Math.sin(th) * W0;
    for (let k = 0; k < ns; k++) { const u = (k + 0.5) * du, a = th + rho * (k0 * u + 0.5 * kg * u * u); x += Math.cos(a) * du; y += Math.sin(a) * du; }
    return [x, y, th + rho * (k0 * L + 0.5 * kg * L * L)];
  };
  // r7 fix1 (verifier r7v_rt R1: the scroll's open tube end and the abrupt blade base floated beside the cigar): over the
  // bottom 15 % of the half-unrolled blade both halves narrow (beyond the midrib band) to 16 % of their width, so the
  // scroll and the funnel of the open half close down onto the stalk like a sheath: no tube end, no free bottom edge.
  const tk = (t) => (!un || !TAPER ? 1 : lerp(0.16, 1, smoothstep(0, 0.15, t)));
  const tap = (t, w) => (w <= S_MID * W2 ? w : S_MID * W2 + (w - S_MID * W2) * tk(t));
  const vert = (t, side, s, theta, hang, cm = null, lift = 0) => {
    const [pp, N, S] = lerpFrame(t);
    const w = tap(t, s * W2);
    // fix2: a fuller lengthwise undulation of the margin (the r6 waves read as a flat plank with straight edges from below)
    const wave = dead ? 0 : (0.026 * Math.sin(t * 9 + side * 1.3 + ph) * Math.pow(s, 1.5) + 0.013 * Math.sin(t * 23 + side * 0.6 + ph * 2) * s * s + 0.005 * Math.sin(t * 61 + side * 2.1 + ph * 3) * s * s * s) * sc
      * (s > S_MID ? tk(t) : 1);    // r7 fix1: the margin wave narrows with the base taper
    let cx = Math.cos(theta) * w, cy = Math.sin(theta) * w, ang = theta, rl = 0;
    if (un && side === un.side) { rl = rollAt(t); if (rl > 1e-3) [cx, cy, ang] = scroll(w, theta, rl, tk(t)); }
    else if (un && un.open) {   // the open half keeps a curled margin and is still loosely rolled near the base (a funnel)
      [cx, cy, ang] = scroll(w, theta, un.open * (1 - 0.6 * smoothstep(0.6, 1, t)) + (un.side ? 0.32 : 0.16) * (1 - smoothstep(0.1, 0.5, t)), tk(t));
      rl = -0.6;                // r7: a fuller margin undulation on the young open half (x1.6)
    }
    const pos = pp.clone().addScaledVector(S, side * cx).addScaledVector(N, cy + wave * (1 - rl) + lift);
    if (o.crumple) pos.addScaledVector(N, o.crumple * s * (noise.noise2(t * 11 + side * 7.3 + ph, s * 3.3) + 0.6 * noise.noise2(t * 31, s * 9 + ph + side) + 0.35 * noise.noise2(t * 67 + ph, s * 17 + side)));
    pos.y -= hang;
    const nrm = N.clone().multiplyScalar(Math.cos(ang)).addScaledVector(S, -side * Math.sin(ang)).normalize();
    const ao = (0.8 + 0.2 * s) * (0.9 + 0.1 * clamp(t * 3, 0, 1));
    const k0 = cm ? cm[0] : 1, k1 = cm ? cm[1] : 1, k2 = cm ? cm[2] : 1;
    return g.vert(pos.x, pos.y, pos.z, nrm.x, nrm.y, nrm.z, uMid + side * fu * uHalf * s, rect[1] + (rect[3] - rect[1]) * clamp(t, 0, 1), tint[0] * ao * k0, tint[1] * ao * k1, tint[2] * ao * k2, o.wfn(pos), 0, thick(t, side, s));
  };
  // fix1 resume (verifier I10 'stack of pointed triangle shards'): the free strips of a split sag about the midrib
  // (theta) and drop in world y (hang) - right for a horizontal blade, but on the hanging tip of an arched leaf (midrib
  // pointing down) gravity acts ALONG the blade: the y drop sheared every strip down onto the next one and the sag
  // fanned them round the vertical midrib -> a stack of teeth. Both now scale with how horizontal the midrib is.
  const gHz = Ts.map((T) => smoothstep(0.2, 0.8, Math.sqrt(Math.max(0, 1 - T.y * T.y))));
  const gAt = (t) => { const f = clamp(t, 0, 1) * nF, i = Math.min(nF - 1, Math.floor(f)); return lerp(gHz[i], gHz[i + 1], f - i); };
  const tipInfo = { tip: P[nF].clone(), low: null };
  // ---- midrib band: edges continue the lamina, two raised shoulders and a shallow channel on top
  {
    const base = g.count, MS = [-1, -0.55, 0, 0.55, 1];
    for (let i = 0; i <= nF; i++) {
      const t = i / nF;
      for (const q of MS) {
        const side = q < 0 ? -1 : 1, aq = Math.abs(q);
        const lift = dead ? 0 : aq === 0.55 ? 0.0035 * sc * (1 - 0.6 * t) : aq === 0 ? 0.0012 * sc * (1 - 0.6 * t) : 0;
        vert(t, side, aq * S_MID, theta0(t, S_MID), 0, null, lift);
      }
    }
    gridNormalsOf(g, base, nF + 1, 5);
    gridQuads(g, base, nF + 1, 5);
  }
  // ---- keel: the pale, rounded underside of the midrib (thick at the base, tapering out toward the tip)
  // fix1 (verifier I10: "smooth pale tube"): a flattened, FIBROUS keel - 6-8 longitudinal ridges (geometry + darker
  // grooves / paler crests in the vertex colour, a few brownish fibre streaks), slightly squared bottom, yellower
  if (!dead) {
    const base = g.count, KS = o.keelSegs ?? 24, rows = Math.ceil(nF / 2);
    const nR = 6 + Math.floor(r() * 3), rph = r() * 6.28;
    const fib = []; for (let k = 0; k <= KS; k++) fib.push(r() < 0.18 ? 0.8 + r() * 0.1 : 1);
    for (let ii = 0; ii <= rows; ii++) {
      const t = Math.min(1, (ii * 2) / nF);
      const [pp, N, S] = lerpFrame(t);
      // fix2 (verifier I10 'keel ends as a hexagonal prism stump'): the keel starts narrower (inside the petiole, which now
      // runs on into the keel and ends buried in it: buildBanana), no open ridge profile in the air
      const rho = S_MID * W2 * (0.95 - 0.72 * t) * (0.7 + 0.3 * smoothstep(0, 0.06, t));
      for (let k = 0; k <= KS; k++) {
        const a = (Math.PI * k) / KS, ca = Math.cos(a), sa = Math.sin(a);
        const rid = Math.cos(a * nR * 2 + rph + 0.4 * Math.sin(t * 7 + k));          // +1 crest, -1 groove
        const rr = rho * (1 + 0.045 * rid * sa);
        const dep = Math.pow(sa, 0.75) * rho * 0.95 * (1 + 0.045 * rid);
        const pos = pp.clone().addScaledVector(S, ca * rr).addScaledVector(N, -(dep + 0.0008));
        const nrm = S.clone().multiplyScalar(ca).addScaledVector(N, -sa);
        const sh = (0.84 + 0.12 * sa) * (0.9 + 0.1 * rid) * fib[k];
        g.vert(pos.x, pos.y, pos.z, nrm.x, nrm.y, nrm.z, uMid + fu * uHalf * S_MID * 0.7 * ca, rect[1] + (rect[3] - rect[1]) * t, tint[0] * 1.08 * sh, tint[1] * 1.05 * sh * (fib[k] < 1 ? 0.95 : 1), tint[2] * 0.84 * sh * (fib[k] < 1 ? 0.88 : 1), o.wfn(pos), 0, 1);
      }
    }
    gridNormalsOf(g, base, rows + 1, KS + 1);
    gridQuads(g, base, rows + 1, KS + 1);
    // fix2: where the petiole ends: a circle inscribed in the keel's half disc at t = 0.07 (buildBanana runs the petiole on
    // along the blade into it, so neither the petiole end nor the keel start is ever seen)
    const tJ = 0.07, [jp, jN] = lerpFrame(tJ), rJ = S_MID * W2 * (0.95 - 0.72 * tJ);
    tipInfo.join = { p: jp.clone().addScaledVector(jN, -0.52 * rJ), r: 0.42 * rJ, p0: P[0].clone(), n0: Ns[0].clone() };
  }
  // ---- the two half blades
  const GAP = 0.0035 / Math.max(0.4, o.len) * 1.6;      // ~3-6 mm opening at an open tear
  const sOf = (j, smax = 1) => S_MID + (smax - S_MID) * j / C;
  const pairs = [];
  const old = o.variant >= 3 ? 1 : 0;
  const BR = old ? [1.42, 0.96, 0.9] : [1.32, 0.97, 0.92];   // r6: dull grey-brown lips (no rust / salmon)
  for (const side of [-1, 1]) {
    const tears = (o.tears && o.tears[side]) || [];
    const E = [{ t: -SLOPE_T, jk: -1, lip: 0 }, ...tears, { t: 1 + SLOPE_T * 2, jk: -1, lip: 0 }];
    const K = E.length - 1;
    const prm = [];
    for (let k = 0; k < K; k++) {
      const A = E[k], B = E[k + 1];
      const narrow = clamp(0.1 / Math.max(0.01, B.t - A.t), 0.4, 2.4);
      const sFree = Math.min(A.jk >= 0 ? sOf(A.jk) : 1, B.jk >= 0 ? sOf(B.jk) : 1);
      prm.push({
        sFree,
        // fix1: the free strips of a deep split droop / sag more than the intact blade (live); dead strips go limp
        sd: ((o.variant === 0 ? 0.05 : 0.24) + old * 0.22 + (dead ? 0.25 : 0)) * r() * narrow,
        // fix1 resume: live strips barely twist (a twisted strip seen edge-on is a fan / triangle shard); they sag
        tw: (r() - 0.5) * (dead ? 0.56 + 0.9 : o.variant === 0 ? 0.06 : 0.14 + old * 0.08) * narrow,
        hk: dead ? Math.min(0.3, (o.hang || 0) * (0.5 + r() * 0.8) * Math.min(1.6, narrow))
          : Math.min(0.25, (old ? 0.05 : o.variant >= 1 ? 0.03 : 0.006) * sc * r() * narrow),
        smax: o.ragged && A.jk <= 0 && B.jk <= 0 && r() < o.ragged ? 0.45 + r() * 0.5 : 1,
        // fix1 (dead): each dry strip rolls into a U across its width and its free end is torn irregularly (no straight cut)
        cu: dead ? (r() < 0.5 ? -1 : 1) * (0.2 + r() * 0.25) * Math.max(0.02, (B.t - A.t) * o.len) : 0,
        rgA: dead ? 0.08 + r() * 0.22 : 0, rgF: dead ? 1 + r() * 2.5 : 1, rgP: dead ? r() * 6.28 : 0,
      });
    }
    const fs = (p, s) => (p.sFree >= 0.99 ? 0 : smoothstep(p.sFree, 1, s));
    const dTh = (k, tl, s) => { const p = prm[k], f = fs(p, s); return -p.sd * f + p.tw * (tl - 0.5) * f; };
    const dHg = dead ? (k, tl, s) => prm[k].hk * fs(prm[k], s) * Math.pow(s, 1.6) : (k, tl, s) => prm[k].hk * fs(prm[k], s) * s;
    const jOf = (e, s) => (e.jk < 0 ? 0 : 1 - smoothstep(sOf(e.jk), sOf(e.jk) + 0.2, s));   // 1 = closed (shared row)
    // fix2 (verifier I10: deep splits = thin black slits in an unbroken shell; hanging tip strips = flat slats with dead-
    // straight cuts). LIVE leaves: (a) a split OPENS toward the margin (V gap, 0.6-5 cm at the margin, per-tear width);
    // (b) the torn line wanders (low-frequency wave + a fine fray, the same offset on both lips: they still match);
    // (c) both lips curl away from the blade plane (mostly down, some up) over ~3 cm, more where the split is open, so
    // each strip cups and the two lips separate. Hashes of the tear position: no rng draws (composition unchanged).
    const hsh = (x) => { const q = Math.sin(x * 127.1 + 311.7) * 43758.5453; return q - Math.floor(q); };
    const opn = (e, s) => (e.jk < 0 ? 0 : smoothstep(sOf(e.jk), 1, s));
    const gapOf = (e, s) => (dead || e.jk < 0 ? GAP : (0.003 + 0.02 * (0.3 + 1.1 * hsh(e.t * 7.3 + side)) * Math.pow(opn(e, s), 1.2)) / Math.max(0.4, o.len));
    const waveOf = (e, s) => (dead || e.jk < 0 ? 0 : (0.007 * Math.sin(s * 6.1 + hsh(e.t * 3.1) * 6.28) + 0.0022 * Math.sin(s * 29 + hsh(e.t * 5.7) * 6.28)
      + 0.0012 * Math.sin(s * 71 + hsh(e.t * 9.1) * 6.28)) * smoothstep(sOf(e.jk) - 0.05, sOf(e.jk) + 0.25, s) / Math.max(0.4, o.len));
    const curlOf = (e, lip) => (hsh(e.t * 11.3 + side * 0.7 + lip * 5.1) < 0.7 ? -1 : 1) * (0.012 + 0.016 * hsh(e.t * 13.9 + lip)) * (old ? 1.35 : 1);
    let prevLast = null;
    for (let k = 0; k < K; k++) {
      const A = E[k], B = E[k + 1], p = prm[k];
      const a = A.t, b = B.t;
      const m = Math.max(2, Math.round((b - a) * n * 1.1));
      const lipA = k > 0 ? A.lip : 0, lipB = k < K - 1 ? B.lip : 0;
      const dm = clamp(0.011 / Math.max(1e-3, (b - a) * o.len), 0.03, 0.3);
      const tls = [];
      if (lipA || lipB) { tls.push(0, dm); for (let i = 1; i < m; i++) { const x = i / m; if (x > dm * 1.6 && x < 1 - dm * 1.6) tls.push(x); } tls.push(1 - dm, 1); }
      else for (let i = 0; i <= m; i++) tls.push(i / m);
      const rows = tls.length, base = g.count;
      const first = [], last = [];
      for (let i = 0; i < rows; i++) for (let j = 0; j <= C; j++) {
        const tl = tls[i];
        const s = sOf(j, dead ? Math.max(0.3, p.smax * (1 - p.rgA * Math.abs(Math.sin(Math.PI * tl * p.rgF + p.rgP)))) : p.smax);
        const jA = k > 0 ? jOf(A, s) : 0, jB = k < K - 1 ? jOf(B, s) : 0;
        const ta = a + (k > 0 ? gapOf(A, s) * (1 - jA) : 0), tb = b - (k < K - 1 ? gapOf(B, s) * (1 - jB) : 0);
        let t = lerp(ta, tb, tl) + SLOPE_T * (s - S_MID);         // rows (and tears) run along the lateral veins
        // fix2: the torn line wanders (both lips get the same offset; it fades out over the strip: 1 at the lip)
        if (!dead) t += (k > 0 ? waveOf(A, s) * (1 - tl) * (1 - tl) : 0) + (k < K - 1 ? waveOf(B, s) * tl * tl : 0);
        let th = dTh(k, tl, s), hg = dHg(k, tl, s);
        const gK = dead ? 1 : gAt(t);
        if (jA > 0) {
          const t0 = dTh(k, 0, s), h0 = dHg(k, 0, s);
          th += jA * (1 - tl) * (0.5 * (dTh(k - 1, 1, s) + t0) - t0); hg += jA * (1 - tl) * (0.5 * (dHg(k - 1, 1, s) + h0) - h0);
        }
        if (jB > 0) {
          const t1 = dTh(k, 1, s), h1 = dHg(k, 1, s);
          th += jB * tl * (0.5 * (dTh(k + 1, 0, s) + t1) - t1); hg += jB * tl * (0.5 * (dHg(k + 1, 0, s) + h1) - h1);
        }
        let cm = null;
        if (lipA || lipB) {
          const eA = i === 0 ? 1 : i === 1 ? 0.42 : 0, eB = i === rows - 1 ? 1 : i === rows - 2 ? 0.42 : 0;
          const wB = Math.max(lipA ? eA * (1 - jA) * smoothstep(1 - lipA, 1 - lipA + 0.15, s) : 0, lipB ? eB * (1 - jB) * smoothstep(1 - lipB, 1 - lipB + 0.15, s) : 0);
          if (wB > 0) cm = [1 + (BR[0] - 1) * wB, 1 + (BR[1] - 1) * wB, 1 + (BR[2] - 1) * wB];
        }
        let lift = dead ? p.cu * ((2 * tl - 1) * (2 * tl - 1) - 0.4) * fs(p, s) : 0;
        if (!dead) {   // fix2: lips curl away from the blade plane near an open split (cupped strips, separated lips)
          const Lm = Math.max(0.02, (b - a) * o.len);
          if (k > 0 && A.jk >= 0) lift += curlOf(A, 1) * opn(A, s) * (1 - jA) * Math.exp(-tl * Lm / 0.03);
          if (k < K - 1 && B.jk >= 0) lift += curlOf(B, 0) * opn(B, s) * (1 - jB) * Math.exp(-(1 - tl) * Lm / 0.03);
        }
        const vi = vert(Math.min(t, 1), side, s, theta0(Math.min(t, 1), s) + th * gK, hg * gK, cm, lift);
        if (i === 0) first.push(vi);
        if (i === rows - 1) last.push(vi);
        if (j === C && i === rows - 1) { const py = g.p[vi * 3 + 1]; if (!tipInfo.low || py < tipInfo.low.y) tipInfo.low = V(g.p[vi * 3], py, g.p[vi * 3 + 2]); }
        // rain beads on the upper (adaxial) face of living leaves: they collect along the midrib and in the folds
        // fix2: 12 columns x 84 rows (was 8 x 44) -> per-vertex chance 0.045 -> 0.009 (about 0.55 x the old bead count:
        // the client finds the sprinkle of white glints odd)
        // r7: x LCOLS / C (same bead density on a leaf with more columns); none on the still-rolled half
        if (o.beads && !dead && o.variant < 3 && j > 0 && j < C && i > 1 && i < rows - 2 && r() < 0.009 * (1.2 - j / C) * (LCOLS / C) && !(un && side === un.side && rollAt(t) > 0.05)) {
          const ni = vi * 3; const nx = g.n[ni], ny = g.n[ni + 1], nz = g.n[ni + 2];
          // fix1 (verifier I10: drops read as black holes): flatter lens beads, shaded as clear water over the leaf
          // (aquatic.js: light leaf-tinted body, normals bent toward the leaf normal -> they mirror the sky like the film)
          // fix1 resume: a SESSILE drop that sits ON the face: centre lifted 0.6 x its support distance along the leaf
          // normal, and aquatic.js flattens everything below the contact plane (at + 0.8 mm) onto it. It was lifted 0.3 r
          // only, so its lower cap poked through the blade: every bead showed as a dark disc on the UNDERSIDE (ban_06 /
          // ban_back). The 0.8 mm keeps the flat base above the blade under the residual wind difference.
          if (ny > 0.55) {
            const br = 0.0022 + r() * 0.0028, hS = br * Math.sqrt(nx * nx + nz * nz + 0.3025 * ny * ny), lf = 0.6 * hS + 0.0008;
            o.beads.push({ pos: [g.p[ni] + nx * lf, g.p[ni + 1] + ny * lf, g.p[ni + 2] + nz * lf], scale: [br, br * 0.55, br], w: g.w[vi], ph: g.phase, lens: [nx, ny, nz],
              at: [g.p[ni] + nx * 0.0008, g.p[ni + 1] + ny * 0.0008, g.p[ni + 2] + nz * 0.0008] });
          }
        }
      }
      gridNormalsOf(g, base, rows, C + 1);
      for (let i = 0; i < rows - 1; i++) for (let j = 0; j < C; j++) {
        const q = base + i * (C + 1) + j;
        if (side > 0) g.quad(q, q + 1, q + C + 2, q + C + 1); else g.quad(q, q + C + 1, q + C + 2, q + 1);
      }
      // closed part of the tear row between the previous strip and this one: coincident vertices
      if (prevLast && A.jk >= 0) for (let j = 0; j <= C && sOf(j) <= sOf(A.jk) + 1e-6; j++) pairs.push([prevLast[j], first[j]]);
      prevLast = last;
    }
  }
  for (const [u, v] of pairs) {                     // one shading normal across a closed (partial) tear
    const a = u * 3, b = v * 3;
    const x = g.n[a] + g.n[b], y = g.n[a + 1] + g.n[b + 1], z = g.n[a + 2] + g.n[b + 2], l = Math.hypot(x, y, z) || 1;
    g.n[a] = g.n[b] = x / l; g.n[a + 1] = g.n[b + 1] = y / l; g.n[a + 2] = g.n[b + 2] = z / l;
  }
  return tipInfo;
}

/** recompute normals of a (rows x cols) vertex grid of Geo g from the surface, keeping the stored orientation */
function gridNormalsOf(g, base, rows, cols) {
  const at = (i, j) => (base + clamp(i, 0, rows - 1) * cols + clamp(j, 0, cols - 1)) * 3;
  const Pp = g.p, Nn = g.n;
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const a = at(i + 1, j), b = at(i - 1, j), c = at(i, j + 1), d = at(i, j - 1);
    const tx = Pp[a] - Pp[b], ty = Pp[a + 1] - Pp[b + 1], tz = Pp[a + 2] - Pp[b + 2];
    const sx = Pp[c] - Pp[d], sy = Pp[c + 1] - Pp[d + 1], sz = Pp[c + 2] - Pp[d + 2];
    const nx = sy * tz - sz * ty, ny = sz * tx - sx * tz, nz = sx * ty - sy * tx;
    const l = Math.hypot(nx, ny, nz); if (l < 1e-9) continue;
    const k = at(i, j);
    const sg = nx * Nn[k] + ny * Nn[k + 1] + nz * Nn[k + 2] < 0 ? -1 / l : 1 / l;
    Nn[k] = nx * sg; Nn[k + 1] = ny * sg; Nn[k + 2] = nz * sg;
  }
}

/**
 * Young leaf (r6, a5-detail#6: was a smooth cone): the blade rolled into a tight scroll of ~1.7 turns whose outer
 * margin is a visible spiral edge; in the top part the outer turn loosens and peels open into a flap.
 * o: base (Vector3), dir (unit), len, R0, rect (young leaf tile), tint, wfn
 */
function rolledLeaf(g, r, o) {
  const ROWS = 18, COLS = 22, base = g.count;
  const turns = 1.6 + r() * 0.3, unf = 0.25 + r() * 0.4, phi0 = r() * 6.28;
  const T = o.dir.clone().normalize();
  const X = perp(T).normalize(), Y = T.clone().cross(X).normalize();
  const bendD = X.clone().multiplyScalar(Math.cos(phi0)).addScaledVector(Y, Math.sin(phi0));
  const uMid = (o.rect[0] + o.rect[2]) / 2, uHalf = (o.rect[2] - o.rect[0]) / 2;
  for (let i = 0; i <= ROWS; i++) {
    const t = i / ROWS;
    const c = o.base.clone().addScaledVector(T, o.len * t).addScaledVector(bendD, o.len * 0.07 * t * t);
    const R = o.R0 * (1 - 0.82 * Math.pow(t, 1.5)) + 0.0015;
    const open = unf * smoothstep(0.55, 1, t);
    for (let j = 0; j <= COLS; j++) {
      const u = j / COLS;                                      // 0 = outer margin .. 1 = the core of the scroll
      const peel = open * clamp(1 - u / 0.5, 0, 1);
      const phi = phi0 + u * turns * Math.PI * 2 - peel * 0.9;
      const rho = R * (1 - 0.3 * u) * (1 + peel * 2.4);
      const ca = Math.cos(phi), sa = Math.sin(phi);
      const px = c.x + (X.x * ca + Y.x * sa) * rho, py = c.y + (X.y * ca + Y.y * sa) * rho, pz = c.z + (X.z * ca + Y.z * sa) * rho;
      const sh = (0.74 + 0.26 * (1 - u)) * (0.9 + 0.1 * t);
      g.vert(px, py, pz, X.x * ca + Y.x * sa, X.y * ca + Y.y * sa, X.z * ca + Y.z * sa,
        uMid + uHalf * (TATTER ? 0.45 : 0.82) * (1 - 2 * u), o.rect[1] + (o.rect[3] - o.rect[1]) * (0.2 + 0.72 * t),   // r7: inner 45 % (no dry flecks)
        o.tint[0] * sh, o.tint[1] * sh, o.tint[2] * sh, o.wfn(V(px, py, pz)));
    }
  }
  // stored radial normals point outward; the surface normals keep that orientation
  gridNormalsOf(g, base, ROWS + 1, COLS + 1);
  gridQuads(g, base, ROWS + 1, COLS + 1);
}

/**
 * Pseudostem (r6, a5-detail#6): 6-10 overlapping leaf-sheath shells (3 on suckers), each wrapping a little more than
 * a full turn so its thin margin lies ON the shell below (no open seam). Tops are staggered: each shell's top edge is
 * a rounded arch rising to its leaf base (offset round the stem by the 2.4 rad phyllotaxy), where it flares out; the
 * older outer shells end lower and some carry a broken, dried petiole stub. Swollen corm base, taper.
 * Returns the crown point (top of the axis).
 */
function pseudostem(g, r, B, st, by, cx, cz) {
  const hs = st.hs, R0 = st.rad;
  const lean = V((st.x - cx) * 0.25, 0, (st.z - cz) * 0.25);
  const axis = (t) => V(st.x + lean.x * t * t, by - 0.05 + hs * t, st.z + lean.z * t * t);
  const radAt = (t) => R0 * (1.1 - 0.44 * t) * (1 + 0.3 * Math.exp(-t * 14));      // corm bulge + taper
  const NS = st.sucker ? 3 : R0 > 0.08 ? 8 + Math.floor(r() * 3) : 6 + Math.floor(r() * 2);
  const RINGS = 16, SEG = 28;
  let acc = r() * 6.28, cum = 0;
  for (let k = 0; k < NS; k++) {                               // k = 0 innermost (reaches the crown)
    const outer = k, of = NS > 1 ? k / (NS - 1) : 0;
    if (k > 0) cum += (0.6 / NS) * (0.6 + r() * 0.8);
    const topT = clamp(1.0 - cum, 0.16, 1.0);
    const ac = acc; acc += 2.4 + (r() - 0.5) * 0.6;
    const span = 6.28 * (1.04 + r() * 0.04), a0 = ac - span / 2;
    const archT = Math.min(topT * 0.5, (0.08 + r() * 0.14) / hs);
    const rk = 1 + 0.028 * outer;
    const sr = B.sheath[Math.min(3, Math.floor(of * 3.999))];
    const tintK = mixArr([1, 1, 1], [0.95, 0.9, 0.86], of);
    const base = g.count;
    for (let i = 0; i <= RINGS; i++) {
      const f = i / RINGS;
      for (let j = 0; j <= SEG; j++) {
        const u = j / SEG, ang = a0 + span * u;
        const d = Math.abs(u - 0.5) * 2;                       // 0 at the arch peak (leaf base), 1 at the margins
        const tt = (topT - archT * Math.pow(d, 1.5)) * f;
        const flare = 1 + (k === 0 ? 0.04 : 0.15 * (1 - d)) * smoothstep(0.72, 1, f);
        const thin = (1 + 0.03 * u) * (1 - 0.022 * smoothstep(0.86, 1, u));
        const rr = radAt(tt) * rk * flare * thin * (1 + 0.01 * Math.sin(u * 40 + k) + 0.005 * Math.sin(u * 97 + f * 13 + k));
        const c = axis(tt);
        const nx = Math.cos(ang), nz = Math.sin(ang);
        const sh = 0.86 + 0.14 * f;
        g.vert(c.x + nx * rr, c.y, c.z + nz * rr, nx, 0.06, nz, sr[0] + (sr[2] - sr[0]) * u, sr[1] + (sr[3] - sr[1]) * tt, tintK[0] * sh, tintK[1] * sh, tintK[2] * sh, 0.04 * tt * tt);
      }
    }
    for (let i = 0; i < RINGS; i++) for (let j = 0; j < SEG; j++) {
      const a = base + i * (SEG + 1) + j;
      g.quad(a, a + SEG + 1, a + SEG + 2, a + 1);          // CCW seen from outside (angle runs +x -> +z)
    }
    // a broken, dried petiole stub on some of the older shells (rounded, leaning out from the arch peak)
    if (!st.sucker && k > 0 && topT < 0.9 && r() < 0.55) {
      const cpk = axis(topT), rp = radAt(topT) * rk * 1.12;
      const dx = Math.cos(ac), dz = Math.sin(ac);
      const p0 = V(cpk.x + dx * rp * 0.75, cpk.y - 0.02, cpk.z + dz * rp * 0.75);
      const L = 0.03 + r() * 0.07, out = 0.5 + r() * 0.5;
      const dir = V(dx * out, 1, dz * out).normalize();
      const p1 = p0.clone().addScaledVector(dir, L * 0.6), p2 = p0.clone().addScaledVector(dir, L).add(V(dx * 0.01, -0.01, dz * 0.01));
      const rs = Math.max(0.012, R0 * 0.32);
      const sk = of > 0.5 ? B.skirt[Math.floor(r() * 3)] : B.petiole;
      tube(g, { pts: [p0, p1, p2, p2.clone().addScaledVector(dir, rs * 0.5)], radii: [rs, rs * 0.92, rs * 0.7, rs * 0.12], sides: 7, rect: [sk[0], sk[1], sk[0] + (sk[2] - sk[0]) * 0.4, sk[1] + (sk[3] - sk[1]) * 0.3], tint: of > 0.5 ? [0.9, 0.86, 0.8] : [0.95, 0.95, 0.9], wfn: () => 0.02 });
    }
  }
  // dry sheath skirt: partial outer sheaths at the base whose torn tops peel outward
  const rkOut = 1 + 0.028 * NS;
  if (!st.sucker && (st.rad > 0.08 || r() < 0.5)) {
    const nk = st.rad > 0.08 ? 1 + (r() < 0.4 ? 1 : 0) : 1;
    for (let q = 0; q < nk; q++) {
      const sk = B.skirt[Math.floor(r() * 3)];
      const a0 = r() * 6.28, span = 1.8 + r() * 2.0, hk = (0.12 + r() * 0.24) * Math.min(1.2, hs / 1.3), flare = 0.02 + r() * 0.06;
      const ROW = 7, COL = 16, base = g.count, rr0 = rkOut + 0.03 + 0.05 * q;
      for (let i = 0; i <= ROW; i++) {
        for (let j = 0; j <= COL; j++) {
          const u = j / COL, ang = a0 + span * u;
          // r6 (resume 3): torn top edge in the GEOMETRY too (the collar had a straight, label-like top)
          // fix1 resume: a gentle, low-frequency undulation (u*6.5 = a spike every 2-3 columns: a crown of paper teeth);
          // the ragged ribbons / fray of the torn top come from the skirt tile's alpha now
          const ej = 0.62 + 0.38 * clamp(0.5 + 0.7 * noise.noise2(u * 2.4 + q * 3.1 + st.x * 7, st.z * 5 + q), 0, 1);
          const f = i / ROW, tt = (hk * f * ej) / hs, c = axis(tt);
          const peel = flare * f * f * (0.6 + 0.4 * Math.sin(u * 7 + q * 2)) + 0.009 * noise.noise2(u * 9 + q * 5 + st.x, f * 3 + st.z) * (0.4 + f);
          const rr = radAt(tt) * rr0 + peel;
          const nx = Math.cos(ang), nz = Math.sin(ang), sh = 0.8 + 0.2 * f;
          g.vert(c.x + nx * rr, c.y - flare * 0.3 * f * f, c.z + nz * rr, nx, 0.12, nz, sk[0] + (sk[2] - sk[0]) * u, sk[1] + (sk[3] - sk[1]) * f, sh, sh, sh, 0.004);
        }
      }
      for (let i = 0; i < ROW; i++) for (let j = 0; j < COL; j++) { const a = base + i * (COL + 1) + j; g.quad(a, a + COL + 1, a + COL + 2, a + 1); }
    }
  }
  // dry strips peeling away (fibrous ribbons): most rise from the base and curl out; one may hang from higher up
  const nP = st.sucker ? 1 : 2 + Math.floor(r() * 3);
  for (let q = 0; q < nP; q++) {
    const sk = B.skirt[Math.floor(r() * 3)], u0 = sk[0] + (sk[2] - sk[0]) * r() * 0.7, u1 = u0 + (sk[2] - sk[0]) * (0.15 + r() * 0.15);
    const hangs = q === 0 && !st.sucker && hs > 1.2 && r() < 0.7;
    const ang = r() * 6.28, wdt = hangs ? 0.022 + r() * 0.03 : 0.04 + r() * 0.07;
    const NSg = 9, base = g.count, curlOut = (hangs ? 0.1 : 0.06) + r() * 0.16, twist = (r() - 0.5) * (hangs ? 2.4 : 1.0);
    const yA = hangs ? 0.45 + r() * 0.5 : 0.02 + r() * 0.2, L = hangs ? 0.35 + r() * 0.35 : (0.25 + r() * 0.5) * Math.min(1.4, hs / 1.4);
    for (let i = 0; i <= NSg; i++) {
      const f = i / NSg;
      const tt = hangs ? (yA - L * 0.6 * f) / hs : (yA + L * f) / hs;
      const c = axis(clamp(tt, 0, 1)), rr = radAt(clamp(tt, 0, 1)) * (rkOut + 0.04) + curlOut * f * f;
      const a = ang + twist * f;
      const nx = Math.cos(a), nz = Math.sin(a), sx = -nz, sz = nx;
      const hw = wdt * (1 - 0.3 * f) * 0.5;
      const yy = c.y - (hangs ? L * 0.3 * f * f : curlOut * 0.4 * f * f);
      const sh = 0.82 + 0.18 * f, vv = sk[1] + (sk[3] - sk[1]) * (hangs ? 0.15 + 0.8 * f : 0.1 + 0.85 * f);
      g.vert(c.x + nx * rr - sx * hw, yy, c.z + nz * rr - sz * hw, nx, 0.2, nz, u0, vv, sh, sh, sh, 0.01);
      g.vert(c.x + nx * rr + sx * hw, yy, c.z + nz * rr + sz * hw, nx, 0.2, nz, u1, vv, sh, sh, sh, 0.01);
    }
    for (let i = 0; i < NSg; i++) { const a = base + i * 2; if (hangs) g.quad(a, a + 1, a + 3, a + 2); else g.quad(a, a + 2, a + 3, a + 1); }
  }
  return axis(1);
}

/**
 * fix2 (verifier I10: from below every blade glowed alike, "vinyl"): per-vertex SKY VISIBILITY of the plant's live blades,
 * written to plLeaf.x (x 0.45: stays < 0.5, so the wind keeps treating the blade as a card). A top-down cell grid (6 cm)
 * holds every blade vertex (height + blade id); a vertex counts the OTHER blades above it in its 3 x 3 cells (its own
 * blade only when > 25 cm above: a hooked tip under its own arch) -> vis = 0.26 + 0.74 x 0.5^count. mat.js (plThickK)
 * scales the transmitted sky light with it: blades under other blades are darker, the outer crown glows.
 */
function skyVis(g, blades) {
  const CS = 0.06, cells = new Map();
  const key = (ix, iz) => ix * 73856093 ^ iz * 19349663;
  // per cell: [blade, top y] pairs (one entry per blade: its highest vertex in the cell)
  for (let b = 0; b < blades.length; b++) {
    const [v0, v1] = blades[b];
    for (let v = v0; v < v1; v++) {
      const k = key(Math.floor(g.p[v * 3] / CS), Math.floor(g.p[v * 3 + 2] / CS)), y = g.p[v * 3 + 1];
      let a = cells.get(k); if (!a) cells.set(k, a = []);
      let i = a.length - 2; while (i >= 0 && a[i] !== b) i -= 2;
      if (i < 0) a.push(b, y); else if (y > a[i + 1]) a[i + 1] = y;
    }
  }
  for (let b = 0; b < blades.length; b++) {
    const [v0, v1] = blades[b];
    for (let v = v0; v < v1; v++) {
      const x = g.p[v * 3], y = g.p[v * 3 + 1], z = g.p[v * 3 + 2];
      const ix = Math.floor(x / CS), iz = Math.floor(z / CS);
      let acc = 0, wsum = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const a = cells.get(key(ix + dx, iz + dz)), w = dx === 0 && dz === 0 ? 2 : 1;
        wsum += w;
        let c = 0;
        if (a) for (let i = 0; i < a.length; i += 2) if (a[i + 1] > y + (a[i] === b ? 0.25 : 0.05)) c++;
        acc += w * Math.pow(0.5, c);
      }
      g.lf[v * 2] = 0.45 * (0.26 + 0.74 * acc / wsum);
    }
  }
}

// r7 switches (URL): ?banUnroll=0 (round-6 flat young leaf), ?banTatter=0 (no young-leaf tears / dry flecks),
// ?banMatte=0 (round-6 glossy wet-film streaks / clear coat), ?banDbg=1 (window.__banDbg: per-leaf vertex ranges)
let UNROLL = true, TATTER = true, TAPER = true, DBG = null;
export async function buildBanana(ctx, root, S) {
  const { layout } = ctx;
  const prm = (k) => ctx.params?.get?.(k);
  UNROLL = prm('banUnroll') !== '0'; TATTER = prm('banTatter') !== '0'; TAPER = prm('banTaper') !== '0';
  const MATTE = prm('banMatte') !== '0';
  DBG = prm('banDbg') ? [] : null;
  if (DBG && typeof window !== 'undefined') window.__banDbg = DBG;
  const r = S.rand('banana');
  const rp = S.rand('paintBananaAtlas');
  const tears = [0, 1, 2, 3].map(() => makeTears(rp));
  const A = paintLeafAtlas(ctx.renderer, rp, tears);
  await (S.yield ? S.yield() : null);
  const B = paintStemAtlas(ctx.renderer, S.rand('paintBananaStem'));
  await (S.yield ? S.yield() : null);
  const wind = { amp: 0.16, flutter: 0.035, freq: 0.85 };
  // leaves: soft, no plastic gloss; a thin film everywhere, the wet sheen in the vein streaks (surface channel)
  const mat = plantMaterial(ctx, {
    name: 'banana', map: A.map, normalMap: A.normalMap, normalScale: 0.5, roughness: 0.62, specular: 0.32, wet: 0.5,
    bent: 0, under: [1.34, 1.27, 1.02], transl: 0.48, translTint: [1.03, 1.06, 0.74], clearcoat: 0.22, ccRough: 0.3, ccNormalScale: 0.6, alphaTest: 0.4,
    roughMin: 0.38, specOcc: 0.7, roughTex: 1, wetDark: 0.18, wind, backDry: 0.85,   // r6: no film streaks on the underside
    // fix1 (verifier I10, underside from below read as uniform saturated plastic green): paler, yellower back albedo and a
    // warmer transmission (sky-lit lamina glows yellow-green), darker veins in the back light (backK.x), satin back face
    // (rougher, little clearcoat: backK.y) with a soft waxy bloom (sheen on the back face only: backK.z)
    // fix1 resume: a touch less yellow / saturated (the f1 back read olive-lime at hue 68-85, sat 0.6-0.8; target ~88 / 0.55)
    sss: { color: 0xdcefaa, strength: 1.15 }, backK: [0.32, 1, 1],
    // fix2 (verifier I10 'underside one uniform lime sheet'): transmission x per-vertex lamina thickness x vein mask (mat.js
    // plThickK). No whitish bloom added (client, 10-28: no white sheen); the back-face sheen stays as it was.
    thickK: 1,
    sheen: 0.5, sheenColor: [0.56, 0.62, 0.5], sheenRoughness: 0.45,
    // r7 (R1a, verifier I10 ban_corr: horizontal WHITE glint dashes along the veins = scratched vinyl; client: no odd white
    // sheen, matte): the wet-film streaks of the surface channel (lateral-vein dashes: x0.27 roughness, x5 clear coat)
    // no longer add gloss (film 0: they only darken the wet blade), a thin, rough, nearly flat clear coat (the vein
    // normal map hardly reaches it), a higher wet roughness floor and a little less specular. ?banMatte=0 = round 6.
    ...(MATTE ? { film: 0, clearcoat: 0.1, ccRough: 0.5, ccNormalScale: 0.15, roughMin: 0.54, specular: 0.26 } : {}),
    // r7 fix1 (verifier r7v_rt R1: pale grey-green 1-2 px rim down the half-unrolled leaf's scroll = the back-face sheen
    // lobe peaking edge-on): the sheen fades out toward grazing view (mat.js plSheenFade). ?banRim=0 = a3 (rim).
    sheenFade: prm('banRim') !== '0' ? 1 : 0,
  });
  // pseudostems, petioles, dry sheaths and dead leaves: opaque (no leaf transmission), satin sheaths, matte dry tissue
  const smat = plantMaterial(ctx, {
    name: 'bananaStem', map: B.map, normalMap: B.normalMap, normalScale: 0.8, roughness: 0.44, specular: 0.45, wet: 0.6,
    bent: 0, under: [0.96, 0.93, 0.88], transl: 0.13, translTint: [1, 1, 1], clearcoat: 0.38, ccRough: 0.2, ccNormalScale: 0.6, alphaTest: 0.4,
    roughMin: 0.3, specOcc: 0.6, roughTex: 1, wetDark: 0.22, wind,
    sss: { color: 0xc8d49a },       // r6: papery dead leaves glow warm when backlit; sheaths stay nearly opaque (low strength)
  });
  S.atlases = S.atlases || {}; S.atlases.banana = A; S.atlases.bananaStem = B;
  const g = new Geo(), g2 = new Geo();
  S.bakes.push({ name: 'banana', geo: g, mat, opts: {} });
  S.bakes.push({ name: 'bananaStem', geo: g2, mat: smat, opts: {} });
  const bSeg = ctx.quality?.bananaSegs ?? 56;
  const bScale = bSeg < 56 ? bSeg / 56 : 1;
  const bLiveSegs = bScale < 1 ? Math.max(22, Math.round(84 * bScale)) : 84;
  const bLiveCols = bScale < 1 ? Math.max(5, Math.round(12 * bScale)) : undefined;
  const bUnrollCols = bScale < 1 ? Math.max(12, Math.round(28 * bScale)) : 28;
  const bKeelSegs = bScale < 1 ? Math.max(8, Math.round(24 * bScale)) : 24;
  const specs = layout.SPECIMENS.filter((s) => s.sp === 'banana');
  S.extraBeads = S.extraBeads || [];   // water beads on the leaves -> built by aquatic.js with its bead material
  let leaves = 0, dead = 0, nRq = 0;
  const bead0 = S.extraBeads.length;
  for (const sp of specs) {
    const [cx, cz] = sp.pos;
    const by = sp.baseY ?? S.ground(cx, cz);
    const H = sp.height;
    const blades = [];        // fix2: vertex ranges of this plant's live blades (sky visibility below)
    const ok = (x, z) => S.clear(x, z, 0.05, { paths: true }) && !(cz < -17 && z > -17.15);
    const stems = [];
    const nst = 3 + Math.floor(r() * 2);
    for (let k = 0; k < nst; k++) {
      const main = k === 0, sucker = k >= 3;
      const a = r() * Math.PI * 2, d = main ? 0.05 : 0.22 + r() * 0.25;
      const hs = main ? H * 0.58 : sucker ? H * (0.15 + r() * 0.12) : H * (0.35 + r() * 0.18);
      stems.push({ x: cx + Math.cos(a) * d, z: cz + Math.sin(a) * d, hs, rad: main ? 0.095 : sucker ? 0.04 : 0.06 + r() * 0.025, sucker });
    }
    for (const st of stems) {
      const ph = r() * 2;
      g.setPhase(st.x, st.z, ph); g2.setPhase(st.x, st.z, ph);
      const top = pseudostem(g2, r, B, st, by, cx, cz);
      if (st.rad > 0.05) S.blockers.push([st.x, st.z, st.rad + 0.04, by - 0.05, by + Math.min(2.2, st.hs)]);
      const nl = st.sucker ? 3 : 6 + Math.floor(r() * 3);
      let az = r() * Math.PI * 2;
      for (let i = 0; i < nl; i++) {
        const age = i / Math.max(1, nl - 1);
        az += 2.4 + (r() - 0.5) * 0.6;
        let dirAz = az, tries = 0;
        const sizeK = st.sucker ? 0.45 : (st.hs / (H * 0.58)) * (0.85 + r() * 0.2);
        const len = (1.25 + r() * 0.55) * sizeK * (H / 3.2), wid = len * (0.32 + r() * 0.06);
        const pet = (0.16 + r() * 0.14) * sizeK;
        const el0 = lerp(1.15, 0.3, age) + (r() - 0.5) * 0.2;
        while (tries++ < 12) {
          const dx = Math.cos(dirAz), dz = Math.sin(dirAz);
          const reach = (pet + len * 0.75) * Math.cos(el0 * 0.5);
          if (ok(st.x + dx * reach * 0.5, st.z + dz * reach * 0.5) && ok(st.x + dx * reach, st.z + dz * reach)) break;
          dirAz = r() * Math.PI * 2;
        }
        if (tries >= 12) continue;
        // r7: the half-unrolled youngest leaf stands nearly upright from a steep stalk (no main-stream draw)
        const pdir = dirYawElev(dirAz, UNROLL && st === stems[0] && i === 0 ? Math.max(el0, 1.25) : el0);
        const pstart = top.clone().add(V(0, -0.05 - age * 0.12, 0));
        const pend = pstart.clone().addScaledVector(pdir, pet);
        // young leaves only at the top (first, most upright); old leaves low and outermost
        const variant = st.sucker ? (r() < 0.5 ? 0 : 1) : age > 0.72 ? 3 : age > 0.3 ? (r() < 0.5 ? 1 : 2) : (i === 0 || r() < 0.4 ? 0 : 1);
        // r6 (a5-art#5): clustered partial tears, more on the windward half and toward the tip; none / one on young leaves
        const d0 = dirYawElev(dirAz, el0 * 0.75), wk = (side) => (side * (-d0.z * WIND_FROM.x + d0.x * WIND_FROM.z) > 0 ? 1.7 : 0.7);
        // fix1 (verifier I10): 2-4 deep splits (windward / old), 0-2 leeward, none on young leaves; no short notches
        const lipP = variant === 0 ? 0 : variant >= 3 ? 0.75 : 0.5;
        const lipR = variant >= 3 ? [0.3, 0.5] : [0.1, 0.3];
        const nr = (side) => (variant === 0 ? [0, 0] : variant >= 3 ? (wk(side) > 1 ? [2, 4] : [1, 3]) : (wk(side) > 1 ? [1, 4] : [0, 2]));
        // fix1: tears + blade detail on the leaf's own rng stream (the main stream only places the plants / leaves)
        const rq = S.rand('bananaLeaf:' + (nRq++));
        const lt = {};
        for (const side of [-1, 1]) { const [lo, hi] = nr(side); lt[side] = deepSplits(rq, lo, hi, wk(side), lipP, lipR); }
        // r7 (R1a): the youngest open leaf of the main pseudostem is HALF UNROLLED (bananaLeaf o.unroll); r7 (R1b): the
        // older young open leaves get a few short margin tears. ?banUnroll=0 / ?banTatter=0 = round-6 leaves.
        const key = pend.x * 3.17 + pend.z * 5.91 + pend.y;
        // The MAIN pseudostem's newest leaf is the half-unrolled one (it rises from the crown centre). The side stems' newest
        // leaves keep their round-6 shape: they grow 0.2-0.5 m off-centre, right beside close viewpoints (ban_06 / ban_d04
        // sit inside the clump), where any change of their cross-section repaints a third of the frame.
        const youngest = !st.sucker && i === 0 && variant === 0;
        const unroll = UNROLL && youngest && st === stems[0]
          ? { side: hash1(key) < 0.5 ? -1 : 1, t0: 0.3 + 0.16 * hash1(key + 1.3), t1: 0.84 + 0.1 * hash1(key + 2.9), open: 0.05 + 0.03 * hash1(key + 6.7) } : null;
        // r7 fix1: the geometric young-blade margin tears (a3) read as straight scissor-cut wedges; the young atlas tile
        // now carries frayed tears instead (paintBananaLeaf), so young blades get no geometric tear.
        const leafW = (p) => 0.12 + 0.88 * smoothstep(0.1, 2.0, p.distanceTo(top));
        const bv0 = g.count;
        // the main-stream draws in their old order (bend, roll, droop, fold, flipU, tint): every other leaf is unchanged
        const bendR = lerp(1.35, 2.5, age) + r() * 0.5, rollR = (r() - 0.5) * 0.7, droopR = lerp(0.08, 0.36, age) + r() * 0.1;
        const foldR = variant === 0 ? -0.05 : 0.17 + r() * 0.18, flipR = r() < 0.5;
        const tintR = [0.88 + r() * 0.08, 0.92 + r() * 0.06, 0.9 + r() * 0.08];
        const bdir = unroll ? dirYawElev(dirAz, 1.26 + 0.1 * hash1(key + 4.1)) : d0;   // the blade's start direction
        const info = bananaLeaf(g, rq, unroll ? {
          // steep (72-78 deg), a gentle arch whose tip droops back over the lower face, V fold up from the midrib; the
          // rolled half maps to the tile's -u half (its outer turn hides the r7 dry flecks there: flipU)
          start: pend, dir0: bdir, len: len * 0.92, wid, segs: bLiveSegs, cols: bUnrollCols, keelSegs: bKeelSegs,
          bend: 0.45 + (bendR - lerp(1.35, 2.5, age)) * 0.5, roll: rollR * 0.3, spiral: (hash1(key + 5.3) - 0.5) * 0.5,
          rect: A.leaf[variant], variant, droop: droopR * 0.5, tears: { [-1]: [], [1]: [] }, unroll,
          fold: -0.4, flipU: unroll.side > 0, tint: tintR, beads: S.extraBeads, wfn: leafW,
        } : {
          start: pend, dir0: d0, len, wid, segs: bLiveSegs, cols: bLiveCols, keelSegs: bKeelSegs,
          bend: bendR, roll: rollR,
          rect: A.leaf[variant], variant, droop: droopR, tears: lt,
          fold: foldR, flipU: flipR,
          tint: tintR, beads: S.extraBeads,
          wfn: leafW,
        });
        if (DBG) DBG.push({ plant: [cx, cz], stem: stems.indexOf(st), i, variant, unroll: !!unroll, v0: bv0, v1: g.count, len: +len.toFixed(2), wid: +wid.toFixed(2), start: [pend.x, pend.y, pend.z].map((v) => +v.toFixed(2)), tears: [lt[-1].length, lt[1].length] });
        // petiole (fix2, verifier I10 'keel ends under the blade as a hexagonal prism stump with a flat cut face'): a rounder
        // 10-sided stalk that bends into the blade direction and runs on INTO the keel, ending inside it (a circle inscribed
        // in the keel's half disc at t 0.07, bananaLeaf info.join); its last two rings sway with the blade (same wind weight)
        const J = info && info.join, rE = 0.016 * sizeK + 0.004;
        // fix2: the stalk also starts 0.3 m down INSIDE the pseudostem (the start ring showed as a cut stump at the crown,
        // where the innermost sheaths end in arched tops: ban_06)
        const pts = [pstart.clone().add(V(0, -0.3, 0)), pstart, pstart.clone().lerp(pend, 0.5).add(V(0, pet * 0.05, 0)), pend];
        const radii = [Math.min(0.03 * sizeK + 0.01, st.rad * 0.55), 0.03 * sizeK + 0.01, 0.022 * sizeK + 0.006, rE];
        if (J) {
          const into = J.p.clone().sub(pend);
          pts.push(pend.clone().addScaledVector(into, 0.5).addScaledVector(J.n0, -0.25 * rE), J.p); radii.push(lerp(rE, J.r, 0.55), J.r);
        }
        tube(g2, { pts, radii, sides: 10, rect: B.petiole, tint: [1.0, 1.02, 0.96], wfn: (p, t) => (J && t > 0.75 ? leafW(p) : 0.08 + 0.3 * smoothstep(0, 1.5, p.distanceTo(top))) });
        leaves++;
        blades.push([bv0, g.count]);
        if (info) {
          S.drips.banana.push([info.tip.x, info.tip.y - 0.01, info.tip.z]);
          if (info.low && info.low.distanceTo(info.tip) > 0.25) S.drips.banana.push([info.low.x, info.low.y - 0.01, info.low.z]);
        }
      }
      if (!st.sucker) {
        // rolled young leaf (cigar)
        const rl = 0.45 + r() * 0.35;
        rolledLeaf(g, r, { base: top.clone().add(V(0, -0.1, 0)), dir: V(0.06 + (r() - 0.5) * 0.1, 1, 0.03 + (r() - 0.5) * 0.1), len: rl + 0.1, R0: 0.03 + st.rad * 0.08,
          rect: A.leaf[0], tint: [1.06, 1.1, 0.94], wfn: (p) => 0.15 + 0.3 * Math.max(0, p.y - top.y) });
        // 1-2 dead leaves: petiole snapped near the crown, the dry blade hanging down the pseudostem, spiral-twisted,
        // crumpled along the midrib and shredded into narrow hanging strips
        const nd = 1 + (r() < 0.6 ? 1 : 0);
        const dm = B.dead, dmu = (dm[0] + dm[2]) / 2, dmw = (dm[2] - dm[0]) * 0.03;
        for (let k = 0; k < nd; k++) {
          const a = r() * Math.PI * 2, rr2 = st.rad * 1.05;
          const hTop = by + st.hs * (0.82 + r() * 0.14);
          const s0 = V(st.x + Math.cos(a) * rr2, hTop, st.z + Math.sin(a) * rr2);
          const kink = s0.clone().add(V(Math.cos(a) * 0.12, 0.04, Math.sin(a) * 0.12));
          tube(g2, { pts: [s0.clone().add(V(-Math.cos(a) * 0.04, -0.06, -Math.sin(a) * 0.04)), kink, kink.clone().add(V(Math.cos(a) * 0.03, -0.08, Math.sin(a) * 0.03))], radii: [0.022, 0.018, 0.014], sides: 6, rect: [dmu - dmw, dm[1], dmu + dmw, dm[1] + (dm[3] - dm[1]) * 0.08], tint: [0.9, 0.86, 0.8], wfn: () => 0.04 });
          const dl = Math.min(0.9 + r() * 0.7, hTop - by - 0.1);
          // r6 (a5-detail#6): the dry blade hangs down the stem folded shut along its midrib (a skirt of folded
          // tongues), torn into a few long ribbons, crumpled; papery and translucent (stem material transmission)
          const len2 = dl, n2 = bSeg;      // fix1: rows for the curled strips (was 26)
          const rq = S.rand('bananaDead:' + (nRq++));
          const fr2 = deadFrames({ start: kink.clone().add(V(Math.cos(a) * 0.03, -0.08, Math.sin(a) * 0.03)), dir0: V(Math.cos(a) * 0.25, -1, Math.sin(a) * 0.25),
            len: len2, stem: V(st.x, 0, st.z), stemR: st.rad * 1.12, foldSign: r() < 0.5 ? -1 : 1, twist: (r() - 0.5) * 2.6 }, r, n2);
          // fix1 (verifier I10): shredded along its whole length into 5-8 ribbons per side that curl and hang limp
          bananaLeaf(g2, rq, {
            frames: fr2, segs: n2, cols: bLiveCols, dead: true, len: len2, wid: 0.22 + rq() * 0.12, rect: dm, variant: 3,
            fold0: 1.2 + rq() * 0.25, droop: 0, tears: { [-1]: deadTears(rq, 5 + Math.floor(rq() * 4)), [1]: deadTears(rq, 5 + Math.floor(rq() * 4)) },
            crumple: 0.022 + rq() * 0.014, hang: 0.14, ragged: 0.6, flipU: rq() < 0.5,
            tint: [0.92 + rq() * 0.1, 0.9 + rq() * 0.08, 0.86 + rq() * 0.06], wfn: (p) => 0.05 + 0.1 * smoothstep(0, 1.2, s0.y - p.y),
          });
          dead++;
        }
      }
    }
    skyVis(g, blades);
    S.occ.add(cx, cz, 0.8, 'banana');
    await (S.yield ? S.yield() : null);     // fix2: one plant per task (denser blades: keep main-thread stretches short)
  }
  // fix1 resume: the leaf beads must move with THEIR leaf: aquatic.js builds them with the banana wind (src)
  for (let i = bead0; i < S.extraBeads.length; i++) S.extraBeads[i].src = mat;
  S.stats.banana = { leaves, dead };
}
