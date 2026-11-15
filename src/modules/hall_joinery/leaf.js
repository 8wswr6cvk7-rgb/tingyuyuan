// 隔扇 / 半窗 / 纱槅 / sash builder. A leaf is authored in its own frame:
//   x: 0..w (across), y: 0..h (up), z: -t/2..t/2 with +z = exterior (façade) or hall side (partitions).
// Composition from bottom to top is given as segments:
//   { k:'rail', h }  抹头      { k:'panel', h, style:'qun'|'jia'|'plain' }  裙板 / 夹堂板
//   { k:'lattice', h:'auto'|number, pattern:(W,H)=>{bars,cells}, key }  心仔 (with paper or gauze)
import * as THREE from 'three';
import { noise } from '../../core/util.js';

const ZB = 0.016;        // 仔边 inner border width
const hh = (a, b, c) => { const v = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return v - Math.floor(v); };
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * r3b de-perfection: a leaf is never flat or square. Hinged leaves keep their hinge stile true (held by the pivots)
 * while the free stile winds (top and bottom out of plane in opposite senses), the whole leaf bows a little along its
 * height and the free stile drops (sag). Fixed sashes bow and rack slightly. Returns fn(v local).
 */
function leafWarp(w, h, hinge, sd) {
  const big = h > 1.5;
  const r1 = hh(sd * 91, 1, 2) * 2 - 1, r2 = hh(sd * 37, 3, 4) * 2 - 1, r3 = hh(sd * 53, 5, 6), r4 = hh(sd * 13, 7, 8) * 2 - 1;
  const tw = (big ? 0.005 : 0.0015) * (0.35 + 0.65 * Math.abs(r1)) * (r1 < 0 ? -1 : 1);
  const bow = (big ? 0.0026 : 0.0009) * r2;
  if (hinge) {
    const sag = big ? 0.001 + 0.0025 * r3 : 0.0004 + 0.0008 * r3;
    return (v) => {
      const u = Math.min(1, Math.max(0, v.x / w)), t = Math.min(1, Math.max(0, v.y / h));
      const uf = hinge === 'L' ? u : 1 - u;
      v.z += tw * uf * (2 * t - 1) + bow * Math.sin(Math.PI * t);
      v.y -= sag * uf;
    };
  }
  const rack = 0.0008 * r4;
  return (v) => {
    const u = Math.min(1, Math.max(0, v.x / w)), t = Math.min(1, Math.max(0, v.y / h));
    v.z += 0.5 * tw * (2 * u - 1) * (2 * t - 1) + bow * Math.sin(Math.PI * t) * Math.sin(Math.PI * u);
    v.x += rack * (2 * t - 1);
  };
}
const panelCache = new Map();

/** 委角 rectangle (concave quarter-round corners) as THREE.Shape centred at origin. */
function weijiaoShape(w, h, r) {
  const s = new THREE.Shape();
  const x0 = -w / 2, x1 = w / 2, y0 = -h / 2, y1 = h / 2;
  s.moveTo(x0 + r, y0);
  s.lineTo(x1 - r, y0); s.absarc(x1, y0, r, Math.PI, Math.PI / 2, true);
  s.lineTo(x1, y1 - r); s.absarc(x1, y1, r, -Math.PI / 2, -Math.PI, true);
  s.lineTo(x0 + r, y1); s.absarc(x0, y1, r, 0, -Math.PI / 2, true);
  s.lineTo(x0, y0 + r); s.absarc(x0, y0, r, Math.PI / 2, 0, true);
  return s;
}
/** 海棠 (begonia, 4-lobed) medallion. */
function haitangShape(w, h) {
  const s = new THREE.Shape();
  const rx = w / 2, ry = h / 2, lr = Math.min(rx, ry) * 0.52;
  const N = 28;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const lobe = 1 - 0.16 * Math.abs(Math.sin(2 * a)) ** 0.6; // pinched between 4 lobes
    const x = Math.cos(a) * rx * lobe, y = Math.sin(a) * ry * lobe;
    if (i === 0) s.moveTo(x, y); else s.lineTo(x, y);
  }
  void lr;
  return s;
}
/** closed shape from a polar radius function r(theta) (unit -> scaled by rx, ry). */
function polarShape(fn, rx, ry, N = 40, rot = 0) {
  const s = new THREE.Shape();
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const r = fn(a);
    const x = Math.cos(a + rot) * rx * r, y = Math.sin(a + rot) * ry * r;
    if (i === 0) s.moveTo(x, y); else s.lineTo(x, y);
  }
  return s;
}
/** 委角 ring (bead line 起线): outer 委角 rect minus an inset one. */
function weijiaoRing(w, h, r, t) {
  const s = weijiaoShape(w, h, r);
  const hole = weijiaoShape(w - 2 * t, h - 2 * t, Math.max(0.003, r - t * 0.6));
  s.holes.push(new THREE.Path(hole.getPoints(4).reverse()));
  return s;
}
/** 海棠 rim: lobed medallion minus a smaller one. */
function haitangRing(w, h, k) {
  const s = haitangShape(w, h);
  const hole = haitangShape(w * k, h * k);
  s.holes.push(new THREE.Path(hole.getPoints(1).reverse()));
  return s;
}
const quatrefoil = (a) => 0.42 + 0.58 * Math.pow(Math.abs(Math.cos(2 * a)), 0.75);
const ruyi = (a) => 0.62 + 0.38 * Math.cos(3 * a);
/** vertex colour by local normal: polished tops lighter, bevels/sides darker (dirt, less polish). */
const relief = (t, top, side) => (nx, ny, nz) => { const k = Math.abs(nz) > 0.92 ? top : side + (top - side) * Math.max(0, ny) * 0.5; return [t[0] * k, t[1] * k, t[2] * k]; };
function extruded(key, mk, depth, bevel) {
  let g = panelCache.get(key);
  if (!g) {
    const ex = new THREE.ExtrudeGeometry(mk(), { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments: 3 });
    // drop the back cap + back bevel (they sit on the board and are never seen)
    const gg = ex.index ? ex.toNonIndexed() : ex; const P = gg.attributes.position, Nn = gg.attributes.normal, U = gg.attributes.uv;
    const keep = [];
    for (let i = 0; i < P.count; i += 3) {
      let zmax = -Infinity; for (let k = 0; k < 3; k++) zmax = Math.max(zmax, P.getZ(i + k));
      if (zmax > depth * 0.5 || Nn.getZ(i) > -0.2) keep.push(i);
    }
    const cp = (attr, n) => { const a = new Float32Array(keep.length * 3 * n); keep.forEach((i, j) => { for (let k = 0; k < 3; k++) for (let c = 0; c < n; c++) a[(j * 3 + k) * n + c] = attr.array[(i + k) * n + c]; }); return new THREE.BufferAttribute(a, n); };
    g = new THREE.BufferGeometry();
    g.setAttribute('position', cp(P, 3)); g.setAttribute('normal', cp(Nn, 3)); g.setAttribute('uv', cp(U, 2));
    panelCache.set(key, g);
  }
  return g;
}

/**
 * Build one leaf. K: buckets { lat, pan, paperOut, paperIn, gauze } (any may be Split routers).
 * L: { w, h, t=0.055, s=0.058 stile, segs, latZ=[-0.004,0.022], double=false, tint=[r,g,b],
 *      field:(info)=>{paper?, gauzeF?, gauzeB?}  // registers atlas fields; returns uv mappers
 *      carve=true }
 */
export function buildLeaf(B, K, L) {
  const w = L.w, h = L.h, t = L.t ?? 0.055, s = L.s ?? 0.058;
  const tint = L.tint || [1, 1, 1];
  const ht = t / 2;
  const c = 0.0045;
  const rnd = L.rnd || Math.random;
  const uo = () => rnd() * 3;
  // r3b: per-leaf seed from the leaf's placement (no draws from the shared rng: the rest of the build stays as it was)
  const M0 = B.M.clone(), Mi = M0.clone().invert(), e = M0.elements;
  const sd = hh(e[12] * 3.1 + e[0] * 0.7, e[13] * 5.7 + e[14] * 1.3, w * 7.7 + h * 3.3);
  // r3b: warp (twist / bow / sag) everything of this leaf incl. the pivots + pulls the caller adds before its pop()
  const wf = L.warp === false ? null : leafWarp(w, h, L.hinge || null, sd);
  L.warpFn = wf;
  if (wf) B.beginWarp(wf);
  // r3b: lived-in shading in leaf-local space: dust on tops, grime under, duller lattice sides, lacquer worn through
  // around the free stile where hands push and pull, patchy worn arrises, scuffed kick zone at the foot.
  const prevShade = B.shade;
  const free = L.hinge === 'L' ? w : L.hinge === 'R' ? 0 : null;
  const gripY = (L.pull ?? 0.8) + 0.22;
  const pl = new THREE.Vector3(), nl = new THREE.Vector3();
  const st = { kind: 'frame' };
  B.shade = (p, n, c0) => {
    const col = prevShade ? prevShade(p, n, c0) : c0;
    pl.copy(p).applyMatrix4(Mi); nl.copy(n).transformDirection(Mi);
    const ax = Math.abs(nl.x), ay = Math.abs(nl.y), az = Math.abs(nl.z);
    const N1 = noise.noise3(pl.x * 9 + sd * 50, pl.y * 9, pl.z * 9 + 3.7);
    const N2 = noise.noise3(pl.x * 33 + 7.1, pl.y * 33 + sd * 40, pl.z * 33);
    let r = 1, g = 1, b = 1;
    if (st.kind === 'lat' && az < 0.5) { r *= 0.52; g *= 0.6; b *= 0.8; }                     // bar sides: unpolished, in shade, greyed
    if (nl.y > 0.6) { const k = 0.85 + 0.15 * N1; r *= 1 + 0.04 * k; g *= 1 + 0.12 * k; b *= 1 + 0.3 * k; }   // dust settles on tops (greys the lacquer)
    else if (nl.y < -0.6) { r *= 0.8; g *= 0.8; b *= 0.82; }
    const edge = (ax > 0.3) + (ay > 0.3) + (az > 0.3) >= 2;
    if (edge) { const kw = Math.max(0, N1 * 1.5 - 0.15); r *= 1 + 0.7 * kw; g *= 1 + 0.55 * kw; b *= 1 + 0.4 * kw; }   // patchy worn arrises
    if (free !== null && st.kind === 'frame') {   // hand zone on the free stile: lacquer worn through to warmer, lighter wood
      const dx = Math.abs(pl.x - free) / 0.15, dy = (pl.y - gripY) / 0.5;
      const e2 = dx * dx + dy * dy;
      if (e2 < 1) { const kh = Math.min(1, 1.4 * (1 - e2)) * (0.55 + 0.45 * (0.5 + 0.5 * N2)) * (0.7 + 0.3 * sstep(-0.2, 0.6, N1)); r *= 1 + 1.3 * kh; g *= 1 + 1.0 * kh; b *= 1 + 0.7 * kh; }
    }
    if (pl.y < 0.26) { const kk = (1 - pl.y / 0.26) * (0.55 + 0.45 * (0.5 + 0.5 * N2)); r *= 1 - 0.24 * kk; g *= 1 - 0.23 * kk; b *= 1 - 0.2 * kk; }   // scuffed foot
    return [col[0] * r, col[1] * g, col[2] * b];
  };
  // resolve segment heights
  let fixed = 0, autos = 0;
  for (const g of L.segs) { if (g.h === 'auto') autos++; else fixed += g.h; }
  const autoH = autos ? (h - fixed) / autos : 0;
  // stiles 边梃 (r3b: subdivided along the grain so wear / dirt can vary along them)
  B.box(K.lat, 0, 0, -ht, s, h, ht, { grain: 'y', c, col: tint, uOff: uo(), vOff: uo(), seg: 0.05 });
  B.box(K.lat, w - s, 0, -ht, w, h, ht, { grain: 'y', c, col: tint, uOff: uo(), vOff: uo(), seg: 0.05 });
  let y = 0;
  for (const g of L.segs) {
    const gh = g.h === 'auto' ? autoH : g.h;
    const y0 = y, y1 = y + gh;
    if (g.k === 'rail') {
      B.box(K.lat, s, y0, -ht, w - s, y1, ht, { grain: 'x', c, col: tint, uOff: uo(), vOff: uo(), skip: 'nx,px', seg: 0.05 });
    } else if (g.k === 'panel') {
      st.kind = 'panel';
      panel(B, K, s, y0, w - s, y1, g.style, tint, L, uo);
    } else if (g.k === 'lattice') {
      st.kind = 'lat';
      lattice(B, K, s, y0, w - s, y1, g, L, tint, sd);
    }
    st.kind = 'frame';
    y = y1;
  }
  B.shade = prevShade;
}

function panel(B, K, x0, y0, x1, y1, style, tint, L, uo) {
  const bt = 0.0085; // half board thickness
  const pw = x1 - x0, ph = y1 - y0;
  const tw = [tint[0] * 0.84, tint[1] * 0.84, tint[2] * 0.84];   // the 地 (ground) of carved panels: duller
  B.box(K.pan, x0 - 0.008, y0 - 0.008, -bt, x1 + 0.008, y1 + 0.008, bt, { grain: 'x', c: 0.001, col: tw, uOff: uo(), vOff: uo(), skip: 'nx,px,ny,py' });
  if (style === 'plain' || L.carve === false) return;
  const m = style === 'qun' ? Math.min(0.034, pw * 0.08) : Math.min(0.02, ph * 0.18);
  const fw = pw - 2 * m, fh = ph - 2 * m;
  if (fw < 0.04 || fh < 0.03) return;
  const r = Math.min(fw, fh) * (style === 'qun' ? 0.09 : 0.16);
  const fieldKey = `wj${fw.toFixed(3)}x${fh.toFixed(3)}`;
  const gField = style === 'qun' ? extruded(fieldKey, () => weijiaoShape(fw - 0.008, fh - 0.008, r), 0.0015, 0.0035) : null;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const faces = L.double || L.carveBack ? [1, -1] : [1];
  for (const sd of faces) {
    // board seams of wood_panel run every 0.25 m in V: keep them off the carved medallion
    const uvO = [uo(), 0.125];
    const place = (geo, z, col) => {
      const mm = new THREE.Matrix4().makeTranslation(cx, cy, sd * z);
      if (sd < 0) mm.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
      B.push(mm); B.geom(K.pan, geo, col, uvO); B.pop();
    };
    const placeAt = (geo, x, y, z, col, rot = 0) => {
      const mm = new THREE.Matrix4().makeTranslation(cx + (sd < 0 ? -x : x), cy + y, sd * z);
      if (sd < 0) mm.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
      if (rot) mm.multiply(new THREE.Matrix4().makeRotationZ(rot));   // (after the Y flip: reads the same from the back)
      B.push(mm); B.geom(K.pan, geo, col, [uvO[0] + x, uvO[1] + y]); B.pop();
    };
    if (!gField) { // 夹堂: raised field with a bevelled edge ...
      const za = sd > 0 ? bt - 0.001 : -bt - 0.0055, zb = sd > 0 ? bt + 0.0055 : -bt + 0.001;
      B.box(K.pan, x0 + m, y0 + m, za, x1 - m, y1 - m, zb, { grain: 'x', c: 0.0042, col: tint, edgeK: 0.8, skip: sd > 0 ? 'nz' : 'pz', uOff: uo(), vOff: uo() });
      // ... r3: carved in low relief (浅浮雕) — a scalloped 如意 cartouche with a 四瓣 flower, 卷草 stems running
      // out to 如意 heads at both ends (the 夹堂 of a principal hall are never blank boards)
      const fwJ = fw - 0.01, fhJ = fh - 0.008;
      if (fwJ > 0.16 && fhJ > 0.045) {
        const zt = bt + 0.0055 - 0.0004;
        const crx = Math.min(0.075, fwJ * 0.16), cry = Math.min(fhJ * 0.36, crx * 0.75);
        place(extruded(`jc${crx.toFixed(3)}x${cry.toFixed(3)}`, () => polarShape((a) => 0.88 + 0.12 * Math.cos(6 * a), crx, cry, 48), 0.0013, 0.0016), zt, relief(tint, 1.2, 0.66));
        place(extruded(`jf${cry.toFixed(3)}`, () => polarShape(quatrefoil, cry * 0.55, cry * 0.55, 40, Math.PI / 4), 0.0012, 0.0015), zt + 0.0024, relief(tint, 1.32, 0.7));
        const hr = Math.min(cry * 0.62, 0.02);
        const gH = extruded(`jr${hr.toFixed(3)}`, () => polarShape(ruyi, hr, hr, 36), 0.0012, 0.0015);
        const ex = fwJ * 0.5 - hr * 1.6;
        for (const sx of [-1, 1]) {
          placeAt(gH, sx * ex, 0, zt, relief(tint, 1.2, 0.66), sx > 0 ? 0 : Math.PI);
          // 卷草 stem: a slim raised strip with a gentle S (two short segments) from the cartouche to the head
          const xa = sx * (crx * 0.98), xb = sx * (ex - hr * 0.7), xm = (xa + xb) / 2;
          const yo = cry * 0.18;
          for (const [p, q] of [[[xa, 0], [xm, yo]], [[xm, yo], [xb, 0]]]) {
            const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
            const mm = new THREE.Matrix4().makeTranslation(cx + (sd < 0 ? -1 : 1) * (p[0] + q[0]) / 2, cy + (p[1] + q[1]) / 2, sd * (zt + 0.0006))
              .multiply(new THREE.Matrix4().makeRotationZ((sd < 0 ? -1 : 1) * Math.atan2(q[1] - p[1], q[0] - p[0])));
            B.push(mm); B.box(K.pan, -L / 2 - 0.002, -0.0022, -0.0012, L / 2 + 0.002, 0.0022, 0.0012, { grain: 'x', c: 0.0008, col: tint.map((v) => v * 1.12), edgeK: 0.85, uOff: uo(), vOff: uo() }); B.pop();
          }
        }
      }
      continue;
    }
    place(gField, bt, relief(tint, 1.0, 0.66));
    if (style === 'qun' && fh > 0.16) {
      const zf = bt + 0.0015 + 0.0035;                   // top of the raised field
      // 起线: a bead line following the 委角 outline, inset from the field edge
      const bw = fw - 0.008 - 0.05, bh = fh - 0.008 - 0.05;
      place(extruded(`bead${bw.toFixed(3)}x${bh.toFixed(3)}`, () => weijiaoRing(bw, bh, r * 0.8, 0.0065), 0.0012, 0.0016), zf - 0.0005, relief(tint, 1.18, 0.7));
      // 如意 sprigs in the four 委角 corners
      const gR = extruded('ruyi', () => polarShape(ruyi, 0.017, 0.017, 36, Math.PI / 2), 0.0014, 0.0018);
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        placeAt(gR, sx * (bw / 2 - 0.03), sy * (bh / 2 - 0.03), zf - 0.0005, relief(tint, 1.2, 0.68), Math.atan2(sy, sx) - Math.PI / 4 + Math.PI);
      }
      // 海棠 medallion: raised rim, sunk ground, a carved 四瓣 flower with a boss in the centre (浅浮雕)
      const mw = Math.min(bw * 0.56, bh * 0.92), mh = Math.min(bh * 0.7, mw * 0.82);
      place(extruded(`htr${mw.toFixed(3)}x${mh.toFixed(3)}`, () => haitangRing(mw, mh, 0.8), 0.0022, 0.0026), zf - 0.0005, relief(tint, 1.24, 0.62));
      place(extruded(`htf${mw.toFixed(3)}`, () => polarShape(quatrefoil, mw * 0.27, mh * 0.27, 48, Math.PI / 4), 0.0016, 0.0022), zf - 0.0008, relief(tint, 1.3, 0.66));
      place(extruded('boss', () => polarShape(() => 1, 0.012, 0.012, 16), 0.0014, 0.0022), zf + 0.0028, relief(tint, 1.38, 0.72));
    }
  }
}

function lattice(B, K, x0, y0, x1, y1, g, L, tint, sd = 0.5) {
  const W = x1 - x0, H = y1 - y0;
  const Wi = W - 2 * ZB, Hi = H - 2 * ZB;
  const pat = g.pattern(Wi, Hi);
  const layers = L.double ? [[0.0035, 0.0215], [-0.0215, -0.0035]] : [L.latZ || [-0.004, 0.022]];
  const lt = [tint[0] * 1.02, tint[1] * 1.02, tint[2] * 1.02];
  const backless = !L.double && !!K.paperOut;     // the back of a papered lattice is hidden by the paper
  const sk = backless ? ',nz' : '';
  for (const [za, zb] of layers) {
    // 仔边 border (slightly deeper than the pattern)
    B.box(K.lat, x0, y0, za - 0.001, x0 + ZB, y1, zb + 0.001, { grain: 'y', c: 0.0025, col: lt, skip: 'nx' + sk });
    B.box(K.lat, x1 - ZB, y0, za - 0.001, x1, y1, zb + 0.001, { grain: 'y', c: 0.0025, col: lt, skip: 'px' + sk });
    B.box(K.lat, x0 + ZB, y0, za - 0.001, x1 - ZB, y0 + ZB, zb + 0.001, { grain: 'x', c: 0.0025, col: lt, skip: 'ny,nx,px' + sk });
    B.box(K.lat, x0 + ZB, y1 - ZB, za - 0.001, x1 - ZB, y1, zb + 0.001, { grain: 'x', c: 0.0025, col: lt, skip: 'py,nx,px' + sk });
    const ox = x0 + ZB, oy = y0 + ZB;
    // r3b: hand-cut strips are never ruled lines: each end wanders +-0.7 mm across the strip, widths +-5 %, faces
    // +-0.4 mm proud / sunk (the paper atlas keeps the nominal pattern: sub-mm, invisible through the paper)
    const J = pat.bars.map((b, i) => {
      const r = (k) => hh(ox * 13.1 + b.x0 * 7.3 + b.y0 * 3.1 + k * 0.37, oy * 5.3 + b.x1 * 2.9 + b.y1 * 11.7 + i * 0.013, sd * 17 + za * 31 + k);
      const dx = b.x1 - b.x0, dy = b.y1 - b.y0, Lb = Math.hypot(dx, dy) || 1;
      const px = -dy / Lb, py = dx / Lb;
      const e0 = (r(1) - 0.5) * 0.0022, e1 = (r(2) - 0.5) * 0.0022, zj = (r(4) - 0.5) * 0.001;
      const inset = b.h ? 0.0026 : 0;      // half-lapped: the rounded horizontals run a little behind the verticals
      const tk = 0.9 + 0.2 * r(5), th = (r(6) - 0.5) * 0.06;   // every strip is its own piece of wood: value / hue +-
      return { x0: b.x0 + px * e0, y0: b.y0 + py * e0, x1: b.x1 + px * e1, y1: b.y1 + py * e1, w: b.w * (1 + (r(3) - 0.5) * 0.1), za: za + inset + zj, zb: zb - inset + zj,
        col: [lt[0] * tk * (1 + th), lt[1] * tk, lt[2] * tk * (1 - th)] };
    });
    J.forEach((j, i) => {
      const b = pat.bars[i];
      // r5 detail#16: L.flatBars = thin flush strips (平面 看面, hair chamfer), no rounded / bevel-highlighted picture frames
      B.bar(K.lat, ox + j.x0, oy + j.y0, ox + j.x1, oy + j.y1, j.w, j.za, j.zb,
        { c: L.flatBars ? 0.0008 : 0.0022, ext: 0.003, col: j.col, uOff: (b.x0 * 7.3 + b.y0 * 3.1) % 1, edgeK: L.flatBars ? 1.0 : 1.12, backless, round: !L.flatBars });
    });
    if (K.dust) dustFillets(B, K.dust, pat, J, ox, oy, Wi, Hi, backless, sd + za);
  }
  const info = L.field ? L.field({ key: g.key, W, H, bw: ZB, pat, double: !!L.double }) : {};
  const e = 0.004; // tuck under the frame
  // fine grid (lamp glow is baked per vertex, incl. soft shadows) + an edge factor: paper next to the frame
  // and in the corners receives less light from the room (shadowed by the 仔边 / rails, glued double)
  const GS = L.double ? 0.055 : 0.042;
  const nxG = Math.max(2, Math.ceil((W + 2 * e) / GS)), nyG = Math.max(2, Math.ceil((H + 2 * e) / GS));
  const edge = (x, y) => {
    const d = Math.max(0, Math.min(x - x0, x1 - x, y - y0, y1 - y));
    const t = Math.min(1, d / 0.085);
    return 0.5 + 0.5 * t * t * (3 - 2 * t);
  };
  if (!L.double && K.paperOut) {
    const z = layers[0][0] - 0.0008;
    const uv1 = info.paper ? (x, y) => info.paper(x - x0, y - y0) : null;
    const uvf = (x, y) => [x * 1.0, y * 1.0];
    B.plane(K.paperOut, x0 - e, y0 - e, x1 + e, y1 + e, z, { nx: nxG, ny: nyG, uvf, uv1f: uv1, glowf: (x, y) => [edge(x, y), 0] });
    B.plane(K.paperIn, x0 - e, y0 - e, x1 + e, y1 + e, z - 0.0011, { back: true, nx: 1, ny: 1, uvf, uv1f: uv1, glowf: () => [0, 1] });
  } else if (L.double && K.gauze) {
    const fF = info.gauzeF ? (x, y) => info.gauzeF(x - x0, y - y0) : null;
    const fB = info.gauzeB ? (x, y) => info.gauzeB(W - (x - x0), y - y0) : null;
    const gl = (x, y) => { const k = edge(x, y); return [k, k]; };
    B.plane(K.gauze, x0 - e, y0 - e, x1 + e, y1 + e, 0.0006, { uvf: fF || ((x, y) => [x, y]), nx: nxG, ny: nyG, glowf: gl });
    B.plane(K.gauze, x0 - e, y0 - e, x1 + e, y1 + e, -0.0006, { back: true, uvf: fB || ((x, y) => [x, y]), nx: nxG, ny: nyG, glowf: gl });
  }
}

/**
 * r3b: dust packed into the inner corners of a lattice: a small wedge on the top face of every horizontal strip
 * against each vertical it meets (and against the 仔边 border), plus along the bottom border at the foot of each
 * vertical. Axis-aligned bars only (ice-crack fields get the dusty tops from the leaf shading alone).
 */
function dustFillets(B, Kd, pat, J, ox, oy, Wi, Hi, backless, seed) {
  const tol = 0.004, cIn = 0.0024;
  const bars = pat.bars.map((b, i) => ({ b, j: J[i] }));
  const H = bars.filter((q) => Math.abs(q.b.y1 - q.b.y0) < 1e-5 && Math.abs(q.b.x1 - q.b.x0) > 1e-5);
  const V = bars.filter((q) => Math.abs(q.b.x1 - q.b.x0) < 1e-5 && Math.abs(q.b.y1 - q.b.y0) > 1e-5);
  if (!H.length && !V.length) return;
  void Hi;
  let n = 0;
  const wedge = (cx, cy, dir, z0, z1) => {   // corner (cx, cy) on a top face; wedge runs along dir (+-x) and up the wall
    const r = hh(cx * 91.3 + n * 0.11, cy * 47.9, seed * 13 + dir);
    n++;
    if (r < 0.42) return;   // not every corner holds dust
    const a = 0.0022 + 0.0068 * (r - 0.42) / 0.58, bh = 0.001 + 0.0026 * hh(cy * 19.1, cx * 7.7 + n, seed);
    const k = 0.7 + 0.55 * hh(cx * 5.1, cy * 3.3 + n * 0.7, seed * 3);
    const col = [0.13 * k, 0.122 * k, 0.11 * k];   // x plaster ~0.65 -> grey-brown dust ~0.1 linear, a little above the lacquer
    const P0 = [cx, cy], P1 = [cx + dir * a, cy], P2 = [cx, cy + bh];
    const L = Math.hypot(a, bh);
    const nH = [dir * bh / L, a / L, 0];
    const q = [[P1[0], P1[1], z0], [P2[0], P2[1], z0], [P2[0], P2[1], z1], [P1[0], P1[1], z1]];
    B.face(Kd, q, nH, q.map((p) => [p[0] * 4 + p[2] * 4, p[1] * 4]), col);
    const tri = (z, nz) => { const t = [[P0[0], P0[1], z], [P1[0], P1[1], z], [P2[0], P2[1], z]]; B.face(Kd, t, [0, 0, nz], t.map((p) => [p[0] * 4, p[1] * 4]), col); };
    tri(z1, 1);
    if (!backless) tri(z0, -1);
  };
  const topAt = (q, x) => { const j = q.j; const f = Math.abs(j.x1 - j.x0) > 1e-6 ? (x - j.x0) / (j.x1 - j.x0) : 0; return j.y0 + (j.y1 - j.y0) * f + j.w / 2; };
  const sideAt = (q, y, sgn) => { const j = q.j; const f = Math.abs(j.y1 - j.y0) > 1e-6 ? (y - j.y0) / (j.y1 - j.y0) : 0; return j.x0 + (j.x1 - j.x0) * f + sgn * j.w / 2; };
  for (const h of H) {
    const yh = h.b.y0, a = Math.min(h.b.x0, h.b.x1), b = Math.max(h.b.x0, h.b.x1);
    const z0 = h.j.za + cIn, z1 = h.j.zb - cIn;
    if (z1 <= z0) continue;
    for (const v of V) {
      const xv = v.b.x0, c = Math.min(v.b.y0, v.b.y1), d = Math.max(v.b.y0, v.b.y1);
      if (xv < a - tol || xv > b + tol || c > yh + tol || d < yh + h.b.w / 2 + 0.006) continue;
      const yt = topAt(h, xv);
      if (b > xv + v.b.w / 2 + 0.006) wedge(ox + sideAt(v, yt, 1), oy + yt, 1, z0, z1);
      if (a < xv - v.b.w / 2 - 0.006) wedge(ox + sideAt(v, yt, -1), oy + yt, -1, z0, z1);
    }
    if (a < tol) wedge(ox, oy + topAt(h, 0), 1, z0, z1);
    if (b > Wi - tol) wedge(ox + Wi, oy + topAt(h, Wi), -1, z0, z1);
  }
  // along the bottom border: the corners of the field and both sides of every vertical standing on it
  const ref = V[0] || H[0];
  const zB0 = ref.j.za + cIn, zB1 = ref.j.zb - cIn;
  for (const v of V) {
    if (Math.min(v.b.y0, v.b.y1) > tol) continue;
    wedge(ox + sideAt(v, 0, 1), oy, 1, zB0, zB1);
    wedge(ox + sideAt(v, 0, -1), oy, -1, zB0, zB1);
  }
  wedge(ox, oy, 1, zB0, zB1);
  wedge(ox + Wi, oy, -1, zB0, zB1);
}

/** Framed fixed sash (transoms, 横披, 和合窗 panels): frame of width fw around a lattice field. */
export function buildSash(B, K, o) {
  const { w, h } = o; const fw = o.fw ?? 0.04; const t = o.t ?? 0.045;
  return buildLeaf(B, K, {
    ...o, w, h, t, s: fw,
    segs: [{ k: 'rail', h: fw }, { k: 'lattice', h: 'auto', pattern: o.pattern, key: o.key }, { k: 'rail', h: fw }],
  });
}
