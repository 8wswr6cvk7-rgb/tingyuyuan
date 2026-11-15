// 嫩戗发戗 corner assembly (营造法原): the straight 老戗 runs along the hip from its foot (on the 金桁 / 步桁
// corner) over the 檐桁 crossing and cantilevers out; the 嫩戗 stands on its tip at a steep angle, pinned by the
// 千斤销. The V-shaped crotch between them is filled by 菱角木 (bottom), 箴木 and 扁担木 (top), whose upper face
// is the soft fillet the tiles and 卷戗板 follow. Above: the 戗脊 with its 水戗 curl.
import { add, sub, mul, norm, cross, lerp, lerp3, madd, clamp, UP, makeFrames, sweep, rectProfile, member, roundMember } from './kit.js';
import { tileRidge, bez3 } from './roof.js';
import { TILE_TOP } from './tiles.js';

/** solid strip in the vertical hip plane: bottom/top curves sampled along rho, extruded ±w/2 sideways */
function hipSolid(mb, at, side, rhos, yb, yt, w, rnd) {
  const n = rhos.length;
  const P = (i, y, s) => { const p = at(rhos[i]); return [p[0] + side[0] * s, y, p[2] + side[2] * s]; };
  const ids = [];
  for (let i = 0; i < n; i++) {
    const r = rhos[i];
    ids.push({
      tl: mb.vert(P(i, yt(r), w / 2), side, r, yt(r)), bl: mb.vert(P(i, yb(r), w / 2), side, r, yb(r)),
      tr: mb.vert(P(i, yt(r), -w / 2), mul(side, -1), r, yt(r)), br: mb.vert(P(i, yb(r), -w / 2), mul(side, -1), r, yb(r)),
    });
  }
  for (let i = 0; i < n - 1; i++) {
    const a = ids[i], b = ids[i + 1];
    mb.quad(a.tl, b.tl, b.bl, a.bl); mb.quad(a.tr, a.br, b.br, b.tr);
    // top / bottom faces
    const ra = rhos[i], rb = rhos[i + 1];
    const dT = norm(sub(P(i + 1, yt(rb), 0), P(i, yt(ra), 0))), dB = norm(sub(P(i + 1, yb(rb), 0), P(i, yb(ra), 0)));
    let nT = norm(cross(dT, side)); if (nT[1] < 0) nT = mul(nT, -1);
    let nB = norm(cross(dB, side)); if (nB[1] > 0) nB = mul(nB, -1);
    mb.quad(mb.vert(P(i, yt(ra), w / 2), nT, ra, 0), mb.vert(P(i + 1, yt(rb), w / 2), nT, rb, 0), mb.vert(P(i + 1, yt(rb), -w / 2), nT, rb, w), mb.vert(P(i, yt(ra), -w / 2), nT, ra, w));
    mb.quad(mb.vert(P(i, yb(ra), w / 2), nB, ra, 0), mb.vert(P(i, yb(ra), -w / 2), nB, ra, w), mb.vert(P(i + 1, yb(rb), -w / 2), nB, rb, w), mb.vert(P(i + 1, yb(rb), w / 2), nB, rb, 0));
  }
  for (const [i, sg] of [[0, -1], [n - 1, 1]]) {
    const r = rhos[i], dn = norm(sub(at(rhos[Math.min(n - 1, i + 1)]), at(rhos[Math.max(0, i - 1)])));
    const nn = mul([dn[0], 0, dn[2]], sg);
    mb.quad(mb.vert(P(i, yb(r), w / 2), nn, 0, yb(r)), mb.vert(P(i, yt(r), w / 2), nn, 0, yt(r)), mb.vert(P(i, yt(r), -w / 2), nn, w, yt(r)), mb.vert(P(i, yb(r), -w / 2), nn, w, yb(r)));
  }
}

/**
 * o: { R (Roof), C (corner record from Roof.addCorner), F (a facet touching the hip, for heights),
 *      rhoFoot (<0, 老戗 foot), rhoTip, BU (under-roof batch), B (outdoor batch), ts (TileSet), rnd,
 *      ridgeFrom (rho where the 戗脊 starts), ridgeStartPts (optional extra points before), oldW/oldH, curl }
 * Returns { oldTop(rho), tipTop, J } for callers that attach more members.
 */
export function buildCorner(o) {
  const { R, C, F, rnd } = o;
  const fr = o.BU.get('frame');
  const h = [C.dir[0], 0, C.dir[1]];
  const side = norm([-h[2], 0, h[0]]);
  const at = (r) => [C.root[0] + h[0] * r, 0, C.root[1] + h[2] * r];
  const Hs = (r) => { const p = at(r); return R.Pw(F, p[0], p[2])[1]; };   // rafter-top surface on the hip (with rise)
  const rJ = C.rhoJ, rTip = o.rhoTip;
  const oldW = o.oldW ?? 0.13, oldH = o.oldH ?? 0.19, nenW = o.nenW ?? 0.11, nenH = o.nenH ?? 0.14;
  const L2 = (r) => C.L1(rJ) + C.s2 * (r - rJ);
  // 老戗 top: the surface inside the column, then the straight cantilever (chord) beyond it
  const oldTop = (r) => (r <= 0 ? Hs(r) : C.L1(r)) - 0.004;
  // ---- 老戗: vertical-sided timber under the hip line; its tip is a shaped 戗头 (the underside sweeps up in an
  // ogee to about half depth, end cut plumb with a small bead), not a square block
  {
    const r0 = o.rhoFoot - 0.04, r1 = rJ + 0.1, rH = r1 - 0.3;
    const rs = []; const nS = 14;
    for (let i = 0; i <= nS; i++) rs.push(lerp(r0, rH, i / nS));
    for (let i = 1; i <= 10; i++) rs.push(lerp(rH, r1, i / 10));
    const shape = (r) => { const t = clamp((r - rH) / (r1 - rH), 0, 1); const s = t * t * (3 - 2 * t); return 1 - 0.5 * s - 0.06 * Math.sin(Math.PI * s); };
    fr.setTint(0.88 + rnd() * 0.1);
    hipSolid(fr, at, side, rs, (r) => oldTop(r) - oldH * shape(r), (r) => oldTop(r), oldW, rnd);
    // side bead (起线) along the lower arris of the 戗头, and the 千斤销 hole boss
    const bl = []; for (let i = 0; i <= 8; i++) { const r = lerp(rH - 0.1, r1 - 0.01, i / 8); const p = at(r); bl.push([p[0], oldTop(r) - oldH * shape(r) + 0.012, p[2]]); }
    for (const sg of [-1, 1]) sweep(fr, makeFrames(bl.map((p) => madd(p, side, sg * oldW * 0.5)), UP), rectProfile(0.012, 0.012, 0.003), { u0: rnd() * 2 });
  }
  // ---- 嫩戗: straight, rising from the 老戗 tip to the corner tip
  const nA = rJ - 0.06, nB = rTip - 0.03;
  {
    const a = at(nA), b = at(nB);
    const ta = [a[0], L2(nA) - 0.004 - nenH / 2, a[2]], tb = [b[0], L2(nB) - 0.004 - nenH / 2, b[2]];
    fr.setTint(0.86 + rnd() * 0.1);
    member(fr, ta, tb, nenW, nenH, { chamfer: 0.014, u0: rnd() * 4, segs: 2 });
    // 千斤销 peg through 嫩戗 foot and 老戗 (head shows under the 老戗)
    const pp = at(rJ - 0.02);
    const yb = oldTop(rJ - 0.02) - oldH;
    roundMember(fr, [pp[0], yb - 0.035, pp[2]], [pp[0], yb + 0.05, pp[2]], 0.02, 0.018, { seg: 8, up: [1, 0, 0] });
  }
  // ---- 菱角木 / 箴木 / 扁担木 stacked in the crotch, top = surface fillet
  {
    const lo = (r) => Math.max(C.L1(r), L2(r)) - 0.004;
    const topS = (r) => Hs(r) - 0.006;
    const gapAt = (r) => Math.max(0, topS(r) - lo(r));
    const pieces = [
      { a: rJ - 0.24, b: rJ + 0.2, f0: 0.0, f1: 0.42, w: 0.1, tint: 0.84 },     // 菱角木
      { a: rJ - 0.36, b: rJ + 0.3, f0: 0.45, f1: 0.7, w: 0.095, tint: 0.9 },    // 箴木
      { a: rJ - 0.5, b: rJ + 0.42, f0: 0.73, f1: 1.0, w: 0.09, tint: 0.86 },    // 扁担木
    ];
    for (const pc of pieces) {
      const rs = []; for (let i = 0; i <= 10; i++) rs.push(lerp(pc.a, pc.b, i / 10));
      const yb = (r) => lo(r) + gapAt(r) * pc.f0 + (pc.f0 > 0 ? 0.003 : 0);
      const yt = (r) => lo(r) + Math.max(gapAt(r) * pc.f1, gapAt(r) * pc.f0 + 0.012) - (pc.f1 < 1 ? 0.003 : 0);
      fr.setTint(pc.tint);
      hipSolid(fr, at, side, rs, yb, yt, pc.w, rnd);
    }
  }
  // ---- 戗脊 + 水戗 curl along the hip (outdoor batch), on the tile tops
  if (o.ridge !== false) {
    const rA = o.ridgeFrom, rB = rTip + 0.06;
    const n = o.ridgeN ?? 16;
    const pts = (o.ridgeStartPts || []).slice();
    let tilesTo = pts.length;
    for (let i = 0; i <= n; i++) {
      const r = lerp(rA, rB, Math.pow(i / n, 0.85));
      const p = at(r);
      pts.push([p[0], Hs(r) + TILE_TOP + 0.01, p[2]]);
      if (r <= rJ - 0.24) tilesTo = pts.length - 1;          // cover tiles stop where the 嫩戗 lifts into the 水戗
    }
    const pe = pts[pts.length - 1], pd = norm(sub(pe, pts[pts.length - 2]));
    const cv = o.curl ?? { reach: 0.3, rise: 0.38 };
    const curl = bez3(pe, madd(pe, pd, 0.13), add(pe, [h[0] * cv.reach, cv.rise * 0.45, h[2] * cv.reach]), add(pe, [h[0] * (cv.reach + 0.02), cv.rise, h[2] * (cv.reach + 0.02)]), 8).slice(1);
    tileRidge(o.B, o.ts, pts, { side, w: o.ridgeW ?? 0.13, h: o.ridgeH ?? 0.11, curl, rnd, capStart: o.ridgeCapStart ?? false, tipScale: 0.18, tilesTo, scroll: o.scroll });
  }
  return { oldTop, L2, at, Hs };
}
