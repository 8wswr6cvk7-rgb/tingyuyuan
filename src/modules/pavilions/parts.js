// Reusable architectural parts for 亭 / 榭 / 廊: columns on 鼓磴, friezes (枋·夹堂板·连机),
// 挂落 lattice valances, 吴王靠 bench backs, 方砖 floors, 阶沿石 curbs, lattice leaves (长窗/半窗),
// hanging 纱灯 lanterns and 匾额 plaques.
import * as THREE from 'three';
import {
  MB, add, sub, mul, dot, cross, len, norm, lerp3, madd, lerp, clamp, smooth, UP,
  makeFrames, sweep, rectProfile, circleProfile, member, roundMember, lathe, flatPoly, slab,
  clipPoly, insetPoly, polyArea, polyCentroid, profiledBlock,
} from './kit.js';
import { plaqueTextures, silkTexture } from './textures.js';

export const P3 = (p, y) => [p[0], y, p[1]];
/** deterministic 0..1 hash (does not consume the structure's random sequence) */
export const hash01 = (a, b = 0) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };
export const squarePoly = (x, z, s, ang = 0) => {
  const c = Math.cos(ang), sn = Math.sin(ang), h = s / 2;
  return [[-h, -h], [h, -h], [h, h], [-h, h]].map(([a, b]) => [x + a * c - b * sn, z + a * sn + b * c]);
};

// ------------------------------------------------------------------ column on 磉石 + 鼓磴
export function column(B, x, z, y0, H, rnd, o = {}) {
  const r0 = o.r0 ?? 0.1, r1 = o.r1 ?? r0 * 0.9;
  const g = B.get('granite');
  // 古镜 plinth: low round stone disc just proud of the paving
  if (o.plinth !== false) { g.setTint(0.95 + rnd() * 0.08); const pr = (o.plinthSize ?? r0 * 4.6) * 0.5; lathe(g, [x, y0 - 0.03, z], [[pr, 0], [pr, 0.03], [pr * 0.93, 0.038], [0, 0.039]], o.plinthSeg ?? 48, { a0: rnd() * 6, uv: 'world' }); }
  const dh = o.drumH ?? 0.15, dr = o.drumR ?? r0 * 1.62;
  g.setTint(0.9 + rnd() * 0.1);
  lathe(g, [x, y0, z], [[dr * 0.93, 0], [dr, dh * 0.3], [dr * 0.96, dh * 0.72], [dr * 0.8, dh * 0.96], [r0 * 1.04, dh], [0, dh + 0.001]], o.drumSeg ?? 48, { a0: rnd() * 6, uv: 'world' });   // r5: metre UVs (no polar swirl on the granite)   // 48: no faceted drums at 1 m
  const f = B.get(o.key || 'frame');
  const tone = 0.92 + rnd() * 0.14;
  f.setTint(tone, tone * 0.98, tone * 0.95);
  const yb = y0 + dh;
  f.colorFn = (p) => { const k = 0.66 + 0.34 * smooth(yb, yb + 0.85, p[1]); return [k, k * 0.97, k * 0.94]; };
  // r4: a post is never quite plumb - the head stands up to ~6 mm off the foot (hidden in the joints above)
  const lx = (hash01(x * 3.1, z * 1.7) - 0.5) * 0.012, lz = (hash01(z * 2.3, x * 4.1) - 0.5) * 0.012;
  roundMember(f, [x, yb - 0.01, z], [x + lx, y0 + H, z + lz], r0, r1, { segs: 3, seg: o.seg ?? 24, u0: rnd() * 4, up: [1, 0, 0] });
  f.colorFn = null;
}

// ------------------------------------------------------------------ frieze between two columns
/** 檐枋 + 夹堂板 (with 蜀柱 studs) + 连机 under the purlin. p0/p1 plan column centres. */
export function frieze(B, p0, p1, rnd, o) {
  const f = B.get('frame'), pn = B.get('panel');
  const a = P3(p0, 0), b = P3(p1, 0), d = norm(sub(b, a)), L = len(sub(b, a));
  const tr = o.trim ?? 0.06;
  const A = madd(a, d, tr), Bp = madd(b, d, -tr);
  const at = (P, y) => [P[0], y, P[2]];
  const mid = (r) => (r[0] + r[1]) / 2;
  // r5 arch#8: o.sag(x) = settled drop (m) at distance x from p0 along the span (the SAME curve as the purlin above
  // and the roof skin), so 枋, 夹堂板, 连机 and 桁 deflect together
  const sg = o.sag ? (t) => o.sag(lerp(tr, L - tr, t)) : null;
  const tone = 0.92 + rnd() * 0.12;
  f.setTint(tone, tone * 0.97, tone * 0.95);
  member(f, at(A, mid(o.fang)), at(Bp, mid(o.fang)), o.fangW ?? 0.1, o.fang[1] - o.fang[0], { u0: rnd() * 4, chamfer: 0.012, sag: sg });
  if (o.board) {
    pn.setTint(0.95 + rnd() * 0.08);
    member(pn, at(A, mid(o.board)), at(Bp, mid(o.board)), 0.025, o.board[1] - o.board[0], { chamfer: 0.003, u0: rnd() * 2, sag: sg });
    const n = Math.max(1, Math.round((L - 2 * tr) / 0.55));
    for (let i = 1; i < n; i++) {
      const p = lerp3(A, Bp, i / n), dy = sg ? sg(i / n) : 0;
      member(f, at(p, o.board[0] - dy), at(p, o.board[1] - dy), 0.045, 0.04, { up: [d[0], 0, d[2]], chamfer: 0.005 });
    }
  }
  if (o.lianji) member(f, at(A, mid(o.lianji)), at(Bp, mid(o.lianji)), o.lianjiW ?? 0.055, o.lianji[1] - o.lianji[0], { u0: rnd() * 4, chamfer: 0.008, sag: sg });
}

// ------------------------------------------------------------------ 挂落 hanging lattice valance (万川)
/**
 * p0/p1 plan column centres, yTop = underside of the 枋. o: { colR, dMid, dFoot, cell }
 * 万川 (stepped meander) 挂落: a top rail, two interlocking square-wave meanders whose LOWER edge steps up and
 * down (no straight bottom rail), connected by short verticals, and 挂落脚 feet hanging lower at the columns.
 */
export function guaLuo(B, p0, p1, yTop, rnd, o = {}) {
  // Suzhou 万川 挂落 at the hall-porch grain (hall_joinery's pattern, ported): top frame + side frames against the
  // columns running down into the 挂落脚, no bottom rail — the lower edge is the stepped meander itself, with 回
  // spirals hanging from the frame. Strips 2 cm 看面 x 3 cm deep on a 6 x 4.8 cm grid, half-lapped at crossings.
  const mb = B.get(o.key || 'lattice');
  const a = P3(p0, 0), b = P3(p1, 0), d = norm(sub(b, a));
  const colR = o.colR ?? 0.1;
  const s0 = colR - 0.012, Wt = len(sub(b, a)) - 2 * s0;
  const A = madd(a, d, s0);
  // r5 detail#7: finer grain - 1.7 cm 看面 strips, 2.8 cm deep, 3.5 x 3.2 cm grid, 回 hooks of 3-4 cells (10-14 cm)
  const FT = 0.03, FD = 0.044, BW = o.bar ?? 0.017, BD = 0.028;
  const up = [d[0], 0, d[2]];
  const P = (s, y) => [A[0] + d[0] * s, yTop - y, A[2] + d[2] * s];
  const tone = 0.9 + rnd() * 0.12;
  mb.setTint(tone);
  const W = Wt - 2 * FT;
  const r1 = o.r1 ?? 6, r2 = o.r2 ?? 5;
  const pat = wanchuanPattern(W, { w: BW, cell: o.cell ?? 0.035, row: o.row ?? 0.032, r1, r2, rf: o.rf ?? 10, motif: o.motif ?? [{ m: 4, r: r2 }, { m: 3, r: r1 }] });
  const yF = FT;                                  // underside of the top frame = pattern y 0
  const footBot = yF + pat.footDepth + BW / 2;
  // frames: top rail and the two stiles against the columns
  member(mb, P(0, FT / 2), P(Wt, FT / 2), FD, FT, { chamfer: 0.004, u0: rnd() * 3 });
  for (const sx of [FT / 2, Wt - FT / 2]) member(mb, P(sx, FT), P(sx, footBot), FD - 0.004, FT, { up, chamfer: 0.004, u0: rnd() * 3 });
  mb.setTint(tone * 1.02);
  for (const bb of pat.bars) {
    const x0 = FT + bb.x0, x1 = FT + bb.x1, y0 = yF + bb.y0, y1 = yF + bb.y1;
    const dep = BD - (bb.h ? 0.0036 : 0);        // half-lapped: horizontals sit a hair back at crossings
    if (bb.h) member(mb, P(x0 - BW / 2, y0), P(x1 + BW / 2, y1), dep, BW, { chamfer: 0.0028, u0: rnd() * 3 });
    else member(mb, P(x0, y0 - BW / 2), P(x1, y1 + BW / 2), dep, BW, { up, chamfer: 0.0028, u0: rnd() * 3 });
  }
  // little turned drops (垂珠) under the two 挂落脚
  for (const sx of [FT + pat.cw, Wt - FT - pat.cw]) {
    const q = P(sx, footBot);
    lathe(mb, [q[0], q[1] - 0.042, q[2]], [[0, 0], [0.006, 0.004], [0.007, 0.012], [0.011, 0.02], [0.011, 0.03], [0.008, 0.038], [0.006, 0.042], [0, 0.043]], 8);
  }
  return { footDepth: footBot, midDepth: yF + Math.min(...pat.profile.map((p) => p.d)) };
}

/** 万川 挂落 bar pattern (ported from hall_joinery/lattice.js gualuoWanchuan, same grammar): x along the span from the
 *  left frame, y DOWN from the top frame, in metres. bars: { x0, y0, x1, y1, h (1 = horizontal) } */
export function wanchuanPattern(W, o = {}) {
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
  const spiral = (xs, xe, r) => {                 // 回 spiral: hangs from the top frame at xs, winds toward xe and inward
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
    H(a, b, r);
    const nx = segs[i + 1];
    if (nx && sg.kind !== 'foot' && nx.kind !== 'foot') V(b, Math.min(r, nx.r), Math.max(r, nx.r));
    const L = (c) => (sg.mirror ? a + b - c : c);
    if (sg.kind === 'foot') {
      V(L(b), 0, r);
      poly([[L(a), 2], [L(a + 1.3), 2], [L(a + 1.3), 5], [L(a + 0.6), 5], [L(a + 0.6), 7.5], [L(b), 7.5]]);
      V(L(a + 1), 7.5, r);
    } else if (sg.kind === 'hook' && sg.m >= 3) {
      spiral(L(a + 1), L(b - 1), r);
      V(L(b - 0.0), r - 1.0, r);
    } else if (sg.kind === 'centre') {
      const mid = (a + b) / 2;
      if (sg.m >= 6) { spiral(a + 1, Math.floor(mid) - 0.5, r); spiral(b - 1, Math.ceil(mid) + 0.5, r); }
      V(mid, 1, r);
      H(mid - 0.5, mid + 0.5, 1);
    }
    a = b;
  });
  return { bars, footDepth: Y(RF), profile, cw, rh };
}

// ------------------------------------------------------------------ column-head joinery: 梁垫 + 蒲鞋头, 销 heads
const ogee = (t) => { const x = clamp(t, 0, 1), k = x * x * (3 - 2 * x); return k + 0.08 * Math.sin(Math.PI * 2 * k) * (1 - k); };
/**
 * 梁垫 under a beam end where it enters a post, carried by a 蒲鞋头 (half bracket: 斗 on the post face, 栱 arm with
 * 卷杀 underside, 升 under the pad). post [x,z] centre, dirIn plan unit vector along the beam into the span,
 * yBot = beam underside. o: { colR, w (pad width), len, h }
 */
export function beamPad(mb, post, dirIn, yBot, rnd, o = {}) {
  const colR = o.colR ?? 0.08, w = o.w ?? 0.075, Lp = o.len ?? 0.26, h = o.h ?? 0.06;
  const s0 = colR * 0.55;                               // starts inside the post (tenoned)
  const lin = (a, b, n) => { const r = []; for (let i = 0; i <= n; i++) r.push(lerp(a, b, i / n)); return r; };
  const tone = 0.86 + rnd() * 0.1;
  // 梁垫: flat soffit, then the 蜂头 — the underside sweeps up in an ogee to a small nose under the beam
  const sE = colR + Lp, sH = colR + Lp * 0.58;
  mb.setTint(tone);
  profiledBlock(mb, post, dirIn, [s0, ...lin(sH, sE, 12)], (s) => (s <= sH ? yBot - h : yBot - h + h * 0.82 * ogee((s - sH) / (sE - sH))), () => yBot + 0.004, w);
  // carved 起线 bead along both faces of the pad
  const bead = [];
  for (const sv of lin(colR, sH, 4)) bead.push(sv);
  // 蒲鞋头: arm under the pad with a 升 at its end, a half 斗 on the post face
  const armTop = yBot - h - 0.04, armH = 0.07, armE = colR + Lp * 0.62;
  mb.setTint(tone * 0.97);
  profiledBlock(mb, post, dirIn, [s0, ...lin(armE - 0.08, armE, 8)], (s) => (s <= armE - 0.08 ? armTop - armH : armTop - armH + armH * 0.55 * ogee((s - armE + 0.08) / 0.08)), () => armTop, w * 0.86);
  // 升 on the arm end, its lower part tapered (斗欹)
  const sw = 0.075;
  profiledBlock(mb, post, dirIn, lin(armE - sw - 0.005, armE - 0.005, 1), () => armTop, () => yBot - h, w * 0.9);
  profiledBlock(mb, post, dirIn, lin(armE - sw + 0.008, armE - 0.018, 1), () => armTop - 0.012, () => armTop + 0.001, w * 0.72);
  // half 斗 on the post face under the arm
  profiledBlock(mb, post, dirIn, lin(s0, colR + 0.055, 1), () => armTop - armH - 0.045, () => armTop - armH + 0.001, w * 1.05);
  profiledBlock(mb, post, dirIn, lin(s0, colR + 0.035, 1), () => armTop - armH - 0.07, () => armTop - armH - 0.044, w * 0.8);
  void bead;
}
/** round 销 peg heads (slightly domed) on both faces of a member: at plan point p [x,z], height y, face normal n [x,z] */
export function pegHeads(mb, p, y, n, half, rnd, o = {}) {
  const r = o.r ?? 0.016, proud = o.proud ?? 0.008;
  mb.setTint(0.78 + rnd() * 0.08);
  for (const sg of [1, -1]) {
    const c = [p[0] + n[0] * half * sg, y, p[1] + n[1] * half * sg];
    const ax = [n[0] * sg, 0, n[1] * sg];
    roundMember(mb, madd(c, ax, -0.004), madd(c, ax, proud), r, r * 0.86, { seg: 8, up: [0, 1, 0], caps: [false, true] });
  }
}
// ------------------------------------------------------------------ 吴王靠 (bench with goose-neck back)
const NECK = [[0.13, 0], [0.142, 0.12], [0.18, 0.25], [0.24, 0.36], [0.31, 0.44], [0.37, 0.48]];
/**
 * p0/p1 plan column centres; outN plan unit pointing outward (where the back leans).
 * o: { colR, seatY (top, abs), base:'brick'|'plaster'|'lattice'|'none', floorY, back:true }
 * returns collision proxy description.
 */
export function bench(B, p0, p1, outN, rnd, o) {
  const ext = B.get(o.extKey || 'ext');
  const a = P3(p0, 0), b = P3(p1, 0), d = norm(sub(b, a)), L = len(sub(b, a));
  const colR = o.colR ?? 0.1;
  const on = [outN[0], 0, outN[1]];
  const fy = o.floorY, sy = o.seatY ?? fy + 0.47;
  const at = (s, off, y) => [a[0] + d[0] * s + on[0] * off, y, a[2] + d[2] * s + on[2] * off];
  const s0 = colR - 0.02, s1 = L - colR + 0.02;
  const seatOff = o.seatOff ?? 0.03, seatW = o.seatW ?? 0.3, seatT = 0.055;
  // seat plank
  ext.setTint(0.94 + rnd() * 0.1);
  ext.colorFn = (p, n) => (n[1] > 0.7 ? [1.06, 1.05, 1.03] : [0.95, 0.94, 0.93]);
  member(ext, at(s0, seatOff, sy - seatT / 2), at(s1, seatOff, sy - seatT / 2), seatW, seatT, { chamfer: 0.012, u0: rnd() * 3 });
  ext.colorFn = null;
  // under-seat
  const wt = o.wallT ?? 0.24;
  if (o.base === 'brick' || o.base === 'plaster') {
    const mb = B.get(o.base === 'brick' ? 'brick' : 'plaster');
    mb.setTint(0.95 + rnd() * 0.06);
    member(mb, at(colR - 0.02, seatOff, (fy + sy - seatT) / 2), at(L - colR + 0.02, seatOff, (fy + sy - seatT) / 2), wt, sy - seatT - fy, { chamfer: 0.006, u0: rnd() * 2, caps: [true, true] });
    if (o.base === 'plaster') { // grey brick plinth course
      const br = B.get('brick');
      member(br, at(colR - 0.02, seatOff, fy + 0.06), at(L - colR + 0.02, seatOff, fy + 0.06), wt + 0.03, 0.12, { chamfer: 0.006, u0: rnd() * 2 });
    }
  } else if (o.base === 'lattice') {
    const lt = B.get('lattice');
    lt.setTint(0.9 + rnd() * 0.1);
    const yb = fy + 0.07, yt = sy - seatT;
    member(lt, at(s0, seatOff, yb), at(s1, seatOff, yb), 0.06, 0.06, { chamfer: 0.008 });
    member(lt, at(s0, seatOff, yt - 0.03), at(s1, seatOff, yt - 0.03), 0.05, 0.05, { chamfer: 0.006 });
    const n = Math.max(2, Math.round((s1 - s0) / 0.11));
    for (let i = 1; i < n; i++) {
      const s = lerp(s0, s1, i / n);
      member(lt, at(s, seatOff, yb), at(s, seatOff, yt - 0.03), 0.022, 0.028, { up: [d[0], 0, d[2]], chamfer: 0.004 });
    }
    member(lt, at(s0, seatOff, (yb + yt) / 2), at(s1, seatOff, (yb + yt) / 2), 0.025, 0.022, { chamfer: 0.004 });
  }
  if (o.back === false) return { a, b, d, on, s0, s1, y0: fy, y1: sy + 0.05, o0: seatOff - seatW / 2, o1: seatOff + seatW / 2 };
  // back: bottom rail, balusters, mid rail, top rail, end stiles
  const neckPts = (s, scaleO = 1) => NECK.map(([oo, h]) => at(s, oo * scaleO + 0.0, sy + 0.012 + h));
  ext.setTint(0.9 + rnd() * 0.12);
  member(ext, at(s0, 0.13, sy + 0.018), at(s1, 0.13, sy + 0.018), 0.045, 0.036, { chamfer: 0.008, u0: rnd() * 3 });
  const top = NECK[NECK.length - 1];
  ext.colorFn = (p, n) => (n[1] > 0.6 ? [1.08, 1.06, 1.03] : [1, 1, 1]);
  member(ext, at(s0 - 0.02, top[0], sy + 0.012 + top[1] + 0.02), at(s1 + 0.02, top[0], sy + 0.012 + top[1] + 0.02), 0.06, 0.05, { chamfer: 0.016, u0: rnd() * 3 });
  ext.colorFn = null;
  const mid = [0.205, 0.3];
  member(ext, at(s0, mid[0], sy + 0.012 + mid[1]), at(s1, mid[0], sy + 0.012 + mid[1]), 0.03, 0.026, { chamfer: 0.005 });
  const upL = (pts) => (i) => { const t = norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)])); return norm(cross(cross(t, on), t)); };
  const span = s1 - s0;
  const n = Math.max(3, Math.round(span / (o.balusterGap ?? 0.09)));
  for (let i = 0; i <= n; i++) {
    const end = i === 0 || i === n;
    // r4: hand-cut 鹅颈 balusters - spacing off by a few mm, each leaning / bowed a little differently
    const s = lerp(s0 + 0.015, s1 - 0.015, i / n) + (end ? 0 : (hash01(i * 1.7 + a[0], a[2]) - 0.5) * 0.008);
    const lean = end ? 0 : (hash01(i * 2.9 + a[2], a[0]) - 0.5) * 0.016;
    const pts = neckPts(s).map((p, k, arr) => { const t = k / Math.max(1, arr.length - 1); return [p[0] + d[0] * lean * t, p[1], p[2] + d[2] * lean * t]; });
    const fr = makeFrames(pts, (k, p, t) => [d[0], 0, d[2]]);
    ext.setTint(0.88 + rnd() * 0.14);
    sweep(ext, fr, rectProfile(end ? 0.05 : 0.034, end ? 0.042 : 0.024, end ? 0.006 : 0), { u0: rnd() * 2, caps: [false, false] });
  }
  return { a, b, d, on, s0, s1, y0: fy, y1: sy + 0.55, o0: seatOff - seatW / 2, o1: 0.4 };
}

/** register an oriented-box obstacle for a bench/rail record */
export function benchObstacle(ctx, rec) {
  const { THREE } = ctx;
  const L = rec.s1 - rec.s0, W = rec.o1 - rec.o0, Hh = rec.y1 - rec.y0;
  const g = new THREE.BoxGeometry(L, Hh, W);
  const m = new THREE.Mesh(g);
  const sm = (rec.s0 + rec.s1) / 2, om = (rec.o0 + rec.o1) / 2;
  m.position.set(rec.a[0] + rec.d[0] * sm + rec.on[0] * om, (rec.y0 + rec.y1) / 2, rec.a[2] + rec.d[2] * sm + rec.on[2] * om);
  m.rotation.y = -Math.atan2(rec.d[2], rec.d[0]);
  m.updateMatrixWorld(true);
  ctx.collision.addObstacle(m);
}
export function boxObstacle(ctx, c, dirPlan, L, W, y0, y1) {
  const g = new ctx.THREE.BoxGeometry(L, y1 - y0, W);
  const m = new ctx.THREE.Mesh(g);
  m.position.set(c[0], (y0 + y1) / 2, c[1]);
  m.rotation.y = -Math.atan2(dirPlan[1], dirPlan[0]);
  m.updateMatrixWorld(true);
  ctx.collision.addObstacle(m);
}

// ------------------------------------------------------------------ 方砖 floor
/**
 * Square tiles (size) rotated by ang, clipped to convex poly, top at y. Small gaps, tilt, tone.
 * o: { gap, bevel, joint: tint for mortar bed }
 */
export function tileFloor(B, key, poly, y, size, ang, rnd, o = {}) {
  const mb = B.get(key);
  const c = Math.cos(ang), s = Math.sin(ang);
  const toL = (p) => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c];
  const toW = (p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
  const lp = poly.map(toL);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of lp) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  const gap = o.gap ?? 0.005, bev = o.bevel ?? 0.005;
  const i0 = Math.floor(x0 / size), i1 = Math.ceil(x1 / size), j0 = Math.floor(z0 / size), j1 = Math.ceil(z1 / size);
  const uvIn = o.uvInset ?? 0.016;
  for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) {
    const sq = [[i * size + gap, j * size + gap], [(i + 1) * size - gap, j * size + gap], [(i + 1) * size - gap, (j + 1) * size - gap], [i * size + gap, (j + 1) * size - gap]].map(toW);
    const cl = clipPoly(sq, poly);
    if (cl.length < 3 || Math.abs(polyArea(cl)) < 0.002) continue;
    const t = 0.88 + rnd() * 0.2, stain = rnd() < 0.08 ? 0.82 : 1;
    mb.setTint(t * stain, t * stain, t * stain * (0.98 + rnd() * 0.04));
    const dy = (rnd() - 0.5) * 0.003;
    mb.setSlab(hash01(i * 7.13 + y * 3.1, j * 5.71 + ang));    // r4: per-tile value / polish / drying (library slabVar)
    // uv: map this tile onto one texture tile, inset so texture joints fall outside
    const base = mb.n;
    slab(mb, cl, y - 0.04, y + dy, bev, { sides: true });
    const sc = (size - 2 * uvIn) / size;
    for (let k = base; k < mb.n; k++) {
      const px = mb.P[k * 3], pz = mb.P[k * 3 + 2], ny = mb.N[k * 3 + 1];
      if (ny > 0.5) {
        const L = toL([px, pz]);
        mb.U[k * 2] = i * size + uvIn + (L[0] - i * size) * sc;
        mb.U[k * 2 + 1] = j * size + uvIn + (L[1] - j * size) * sc;
      }
    }
  }
  // mortar bed under the joints
  if (o.bed !== false) {
    const bed = B.get(o.bedKey || key);
    bed.setTint(o.bedTint ?? 0.32);
    flatPoly(bed, poly, y - 0.012, 1);
  }
}

// ------------------------------------------------------------------ 阶沿石 curb ring / edge stones
/** poly convex; stones along each edge, width inward, from yTop down to yBot */
export function curbRing(B, key, poly, yTop, yBot, width, rnd, o = {}) {
  const mb = B.get(key);
  const P = polyArea(poly) > 0 ? poly : poly.slice().reverse();
  const inner = insetPoly(P, width);
  const n = P.length;
  const skip = o.skipEdges || [];
  // weathering: darker, greener towards the ground / water, a few stained stones
  const yG = o.groundY ?? yBot;
  mb.colorFn = (p) => { const k = lerp(0.62, 1, smooth(yG, yTop - 0.02, p[1])); return [k * 0.97, k, k * 0.95]; };
  for (let i = 0; i < n; i++) {
    if (skip.includes(i)) continue;
    const A = P[i], B2 = P[(i + 1) % n], Ai = inner[i], Bi = inner[(i + 1) % n];
    const L = Math.hypot(B2[0] - A[0], B2[1] - A[1]);
    const cnt = Math.max(1, Math.round(L / (o.stoneLen ?? 1.15)));
    const cuts = [0]; for (let k = 1; k < cnt; k++) cuts.push((k + (rnd() - 0.5) * 0.3) / cnt); cuts.push(1);
    for (let k = 0; k < cnt; k++) {
      const t0 = cuts[k] + (k ? 0.003 / L : 0), t1 = cuts[k + 1] - (k < cnt - 1 ? 0.003 / L : 0);
      const q = [lerp2(A, B2, t0), lerp2(A, B2, t1), lerp2(Ai, Bi, t1), lerp2(Ai, Bi, t0)];
      const stain = rnd() < 0.15 ? 0.8 : 1;
      mb.setTint((0.84 + rnd() * 0.16) * stain);
      mb.setSlab(hash01(q[0][0] * 3.7 + k, q[0][1] * 2.3 + i));
      slab(mb, q, yBot, yTop + (rnd() - 0.5) * 0.004, o.bevel ?? 0.014);
    }
  }
  mb.colorFn = null;
  return inner;
}
export const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// ------------------------------------------------------------------ lattice leaf (长窗 / 半窗 / 短窗)
/**
 * Leaf in a vertical plane. fr: { o:[x,y,z] bottom-left (outer face), ex: along width, ez: outward normal }
 * w,h size. o.kind 'door' (长窗: 裙板 + 夹堂 + 内心仔) | 'window' (半窗: lattice only + small 夹堂)
 * o.pattern 'liutiao' | 'fangge'. paper: builder key for paper (optional).
 */
export function leaf(B, fr, w, h, rnd, o = {}) {
  const lt = B.get('lattice'), pn = B.get('panel');
  const ey = [0, 1, 0], ex = fr.ex, ez = fr.ez;
  const P = (s, y, dz = 0) => add(add(add(fr.o, mul(ex, s)), mul(ey, y)), mul(ez, dz));
  const dep = 0.055, st = 0.055;
  const upV = ex;
  const Hm = (s1, s2, y, hh, dd = dep, dz = 0, mbb = lt) => member(mbb, P(s1, y, dz - dd / 2), P(s2, y, dz - dd / 2), dd, hh, { chamfer: hh > 0.02 ? 0.006 : 0, u0: rnd() * 2, caps: hh > 0.02 });
  const Vm = (s, y1, y2, ww, dd = dep, dz = 0, mbb = lt) => member(mbb, P(s, y1, dz - dd / 2), P(s, y2, dz - dd / 2), dd, ww, { up: upV, chamfer: ww > 0.02 ? 0.006 : 0, u0: rnd() * 2, caps: ww > 0.02 });
  lt.setTint(0.9 + rnd() * 0.12);
  // stiles & outer rails
  Vm(st / 2, 0, h, st); Vm(w - st / 2, 0, h, st);
  Hm(st, w - st, st / 2, st); Hm(st, w - st, h - st / 2, st);
  const rails = [];
  let core;
  if (o.kind === 'door') {
    const yK0 = 0.16, yK1 = h * 0.36, yJ0 = yK1 + 0.045, yJ1 = yJ0 + 0.13;
    rails.push(yK0, yK1, yJ0, yJ1, h - 0.2);
    for (const y of rails) Hm(st, w - st, y, 0.042);
    // panels: 下夹堂 [st, yK0], 裙板 [yK0, yK1], 中夹堂 [yJ0? ] etc.
    const panel = (y0, y1, raised) => {
      pn.setTint(0.94 + rnd() * 0.08);
      Hm(st - 0.01, w - st + 0.01, (y0 + y1) / 2, y1 - y0, 0.022, 0, pn);
      if (raised) { // raised field on both faces
        const m = 0.045;
        Hm(st + m, w - st - m, (y0 + y1) / 2, y1 - y0 - 2 * m, 0.034, 0, pn);
      }
    };
    panel(st, yK0, false); panel(yK0 + 0.021, yK1 - 0.021, true); panel(yK1 + 0.021, yJ0 + 0.021, false); panel(yJ1, yJ1 + 0.001, false);
    panel(h - 0.2 + 0.021, h - st, false);
    core = [st, yJ1 + 0.021, w - st, h - 0.2 - 0.021];
  } else {
    const yT = h - 0.16;
    Hm(st, w - st, yT, 0.04);
    pn.setTint(0.94 + rnd() * 0.08);
    Hm(st - 0.01, w - st + 0.01, (yT + h - st) / 2, h - st - yT, 0.022, 0, pn);
    core = [st, st, w - st, yT - 0.02];
  }
  // lattice core
  const [cx0, cy0, cx1, cy1] = core;
  const bw = 0.013, bd = 0.026;
  if ((o.pattern || 'liutiao') === 'liutiao') {
    const nv = Math.max(3, Math.round((cx1 - cx0) / 0.034));
    for (let i = 1; i < nv; i++) Vm(lerp(cx0, cx1, i / nv), cy0, cy1, bw, bd, -0.012);
    const nh = Math.max(2, Math.round((cy1 - cy0) / 0.32));
    for (let i = 1; i < nh; i++) Hm(cx0, cx1, lerp(cy0, cy1, i / nh), bw * 1.3, bd, -0.012);
  } else {
    const cs = 0.078;
    const nv = Math.max(2, Math.round((cx1 - cx0) / cs)), nh = Math.max(2, Math.round((cy1 - cy0) / cs));
    for (let i = 1; i < nv; i++) Vm(lerp(cx0, cx1, i / nv), cy0, cy1, bw, bd, -0.012);
    for (let i = 1; i < nh; i++) Hm(cx0, cx1, lerp(cy0, cy1, i / nh), bw, bd, -0.012);
  }
  // paper on the inner face
  if (o.paperKey) {
    const pp = B.get(o.paperKey);
    const a = P(cx0, cy0, -0.04), b = P(cx1, cy0, -0.04), c = P(cx1, cy1, -0.04), d = P(cx0, cy1, -0.04);
    const nn = mul(ez, -1);
    const ids = [pp.vert(a, nn, 0, 0), pp.vert(b, nn, cx1 - cx0, 0), pp.vert(c, nn, cx1 - cx0, cy1 - cy0), pp.vert(d, nn, 0, cy1 - cy0)];
    pp.quad(ids[0], ids[1], ids[2], ids[3]);
  }
}

// ------------------------------------------------------------------ 纱灯 lantern
// 2200 K candle-in-silk. Only the bright core of each silk panel glows (emissive map with a soft vertical
// falloff) so bloom catches the cores, not the whole body. Frame parts are matte (no specular sparkle from the
// light source a few centimetres away).
export const LANTERN_2200K = 0xff932c;
export function lantern(ctx, M, hook, drop, rnd, o = {}) {
  const { THREE } = ctx;
  const g = new THREE.Group();
  g.position.set(hook[0], hook[1], hook[2]);
  const frameB = new MB(), silkB = new MB();
  const wood = frameB, red = frameB, iron = frameB;
  // tints over the wood_frame texture (albedo ~0.3 brown): dark lacquered wood, cinnabar silk tassels, black iron
  const WOOD = [0.55, 0.36, 0.3], RED = [0.95, 0.13, 0.1], IRON = [0.16, 0.17, 0.19];
  const R = o.radius ?? 0.17, Hh = o.height ?? 0.4;
  const yT = -drop, yB = yT - Hh;
  iron.setTint(...IRON);
  roundMember(iron, [0, 0.02, 0], [0, yT + 0.035, 0], 0.005, 0.005, { seg: 6 });
  lathe(iron, [0, yT + 0.035, 0], [[0.0, 0], [0.018, 0.0], [0.02, 0.012], [0.006, 0.03], [0, 0.031]], 8);
  const hex = (r) => [...Array(6)].map((_, k) => { const a = k * Math.PI / 3; return [Math.cos(a) * r, Math.sin(a) * r]; });
  wood.setTint(...WOOD);
  slab(wood, hex(R * 1.1), yT - 0.035, yT, 0.008, { bottom: true });
  slab(wood, hex(R * 0.7), yT, yT + 0.03, 0.006);
  // bottom: an open frame ring (not a solid plate) with a silk bottom panel inside it, so from below the lantern
  // reads as a lit sheet (day: light through the silk; night: the glow), not as a black hexagon
  {
    const ho = hex(R * 0.995), hi = hex(R * 0.8);
    for (let k = 0; k < 6; k++) slab(wood, [ho[k], ho[(k + 1) % 6], hi[(k + 1) % 6], hi[k]], yB - 0.006, yB + 0.028, 0.006, { bottom: true });
    lathe(wood, [0, yB - 0.045, 0], [[0, 0], [0.022, 0.004], [0.034, 0.016], [0.03, 0.03], [0.018, 0.036], [0.012, 0.05], [0, 0.051]], 12);   // pendant boss
  }
  // ribs; small silk tassels hang from the bottom-plate corners (the old upturned corner hooks sat 15 cm from the
  // candle and lit up as orange specks)
  for (let k = 0; k < 6; k++) {
    const a = k * Math.PI / 3, c = [Math.cos(a), Math.sin(a)];
    wood.setTint(...WOOD);
    member(wood, [c[0] * R, yB + 0.02, c[1] * R], [c[0] * R, yT - 0.03, c[1] * R], 0.016, 0.016, { up: [-c[1], 0, c[0]], chamfer: 0.003 });
    red.setTint(...RED);
    const tp = [c[0] * R * 0.98, yB - 0.006, c[1] * R * 0.98];
    roundMember(red, tp, [tp[0], tp[1] - 0.012, tp[2]], 0.006, 0.006, { seg: 6 });
    for (let q = 0; q < 3; q++) {
      const ang = q * 2.1 + k, off = 0.004;
      roundMember(red, [tp[0] + Math.cos(ang) * off, tp[1] - 0.012, tp[2] + Math.sin(ang) * off], [tp[0] + Math.cos(ang) * off * 2.2, tp[1] - 0.075 - q * 0.008, tp[2] + Math.sin(ang) * off * 2.2], 0.0025, 0.0015, { seg: 4 });
    }
  }
  const pts = hex(R * 0.985);
  for (let k = 0; k < 6; k++) {
    const A = pts[k], Bq = pts[(k + 1) % 6];
    const nOut = norm([(A[0] + Bq[0]) / 2, 0, (A[1] + Bq[1]) / 2]);
    const rows = 4, cols = 3, ids = [];
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) {
      const t = j / cols, yy = lerp(yB + 0.025, yT - 0.03, i / rows);
      const bow = Math.sin(Math.PI * t) * Math.sin(Math.PI * i / rows) * 0.012;
      const p = [lerp(A[0], Bq[0], t) + nOut[0] * bow, yy, lerp(A[1], Bq[1], t) + nOut[2] * bow];
      ids.push(silkB.vert(p, nOut, (k % 2 ? 1 - t : t), (i / rows)));
    }
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      const a = i * (cols + 1) + j;
      silkB.quad(ids[a], ids[a + 1], ids[a + cols + 2], ids[a + cols + 1]);
    }
  }
  // silk bottom panel (faces down), a little above the ring's lower face
  {
    const hp = hex(R * 0.81), yb = yB + 0.004;
    const c = silkB.vert([0, yb - 0.006, 0], [0, -1, 0], 0.5, 0.5);
    const ids = hp.map((q) => silkB.vert([q[0], yb, q[1]], [0, -1, 0], 0.5 + q[0] / (R * 2.2), 0.5 + q[1] / (R * 2.2)));
    for (let k = 0; k < 6; k++) silkB.tri(c, ids[(k + 1) % 6], ids[k]);
  }
  red.setTint(...RED);
  const tl = o.tassel ?? 0.17;
  const yk = yB - 0.045;
  lathe(red, [0, yk - 0.05, 0], [[0, 0], [0.012, 0.004], [0.016, 0.02], [0.011, 0.04], [0.006, 0.05], [0, 0.051]], 8);   // knot
  for (let q = 0; q < 14; q++) {                                                                                       // silk strands
    const ang = (q / 14) * Math.PI * 2, r0 = 0.009, r1 = 0.012 + (q % 3) * 0.003;
    roundMember(red, [Math.cos(ang) * r0, yk - 0.048, Math.sin(ang) * r0], [Math.cos(ang) * r1, yk - 0.05 - tl * (0.85 + (q % 4) * 0.05), Math.sin(ang) * r1], 0.0022, 0.0016, { seg: 4 });
  }
  const silkMat = M.silkProto.clone();                     // Material.clone() drops shader patches: carry them over
  silkMat.onBeforeCompile = M.silkProto.onBeforeCompile; silkMat.customProgramCacheKey = M.silkProto.customProgramCacheKey;
  silkMat.name = 'pav_lantern_silk';
  const frameMesh = new THREE.Mesh(frameB.geometry(), M.lanternFrame);
  const silkGeo = silkB.geometry(); silkGeo.deleteAttribute('color');
  const silkMesh = new THREE.Mesh(silkGeo, silkMat);
  frameMesh.name = 'lantern-frame'; silkMesh.name = 'lantern-silk';
  g.add(frameMesh, silkMesh);
  ctx.tag(g, { noCastShadow: true, noAO: true, noPointShadow: true });
  // FX duties (CONTRACT 11.2-11.4): the shells are hidden from the prepass by noAO, so they carry their own normal
  // material (AO / contact shadows / volumetric depth / SSR stop at the shell); the silk is the lamp housing, its glow
  // flickers (transient layer), and photo mode / gi get explicit translucency hints
  for (const m of [frameMesh, silkMesh]) m.userData.prepassMaterial = M.prepassNormal;
  silkMesh.userData.lampShell = true;
  silkMesh.userData.taaLayer = true;                        // flickering glow
  frameMesh.userData.taaLayer = true;                       // the whole lantern sways on its cord
  silkMat.userData.translucency = 0.5;
  ctx.lights.addEmissive(silkMat, { color: o.glow ?? 0xff8a30, intensity: o.glowI ?? 0.6, flicker: 0.18 });
  const lamp = ctx.lights.addLamp({ position: [0, (yT + yB) / 2 - 0.03, 0], parent: g, color: o.color ?? LANTERN_2200K, intensity: o.intensity ?? 4.0, distance: o.distance ?? 7, decay: 2, flicker: o.flicker ?? 0.16, name: o.name || 'pav-lantern', castShadow: false, priority: o.priority ?? 0,
    housing: [silkMesh, frameMesh], sourceRadius: +Math.max(0.13, R * 0.85).toFixed(3), kind: 'lantern' });   // r5 art#18: >= 13 cm, soft falloff on the 挂落 bars
  const seed = rnd() * 10, len0 = drop + Hh / 2;
  const w0 = Math.sqrt(9.81 / Math.max(0.3, len0));
  ctx.onUpdate((dt, t, env) => {
    const Wd = env.uniforms.uWind.value;
    const sp = Wd.z * (0.5 + 0.5 * Wd.w);
    const ax = (Math.sin(t * w0 * 0.98 + seed) * 0.6 + Math.sin(t * 0.37 + seed * 2) * 0.4) * (0.01 + 0.025 * sp);
    const az = (Math.sin(t * w0 * 1.03 + seed * 1.7) * 0.5 + Math.sin(t * 0.29 + seed) * 0.5) * (0.007 + 0.017 * sp);
    g.rotation.x = az * Wd.y + ax * 0.3; g.rotation.z = -ax * Wd.x - az * 0.3;
    g.rotation.y = Math.sin(t * 0.21 + seed) * 0.08;
  });
  return { group: g, silk: silkMat, lamp };
}

// ------------------------------------------------------------------ 匾额 plaque
/** fr: { c:[x,y,z] centre, ex (along width), ez (outward face normal) }, tilt forward (rad).
 *  The face uses a wood_panel clone with the calligraphy as its map (same shader program as the timber). */
export function plaque(ctx, B, parent, M, fr, w, h, rnd, o) {
  const { THREE } = ctx;
  const ey0 = [0, 1, 0];
  const tilt = o.tilt ?? 0.14;
  const ey = norm(add(mul(ey0, Math.cos(tilt)), mul(fr.ez, Math.sin(tilt))));
  const ez = norm(cross(fr.ex, ey));
  const ezF = dot(ez, fr.ez) < 0 ? mul(ez, -1) : ez;
  const P = (s, y, z) => add(add(add(fr.c, mul(fr.ex, s)), mul(ey, y)), mul(ezF, z));
  const th = 0.04;
  const f = B.get('frame');
  f.setTint(0.7);
  member(f, P(-w / 2, 0, -th / 2), P(w / 2, 0, -th / 2), th, h, { chamfer: 0.004, up: ey });
  const bw = 0.045;
  f.setTint(0.62);
  member(f, P(-w / 2 - 0.02, h / 2 - bw / 2 + 0.01, 0.0), P(w / 2 + 0.02, h / 2 - bw / 2 + 0.01, 0.0), 0.03, bw, { chamfer: 0.01, up: ey });
  member(f, P(-w / 2 - 0.02, -h / 2 + bw / 2 - 0.01, 0.0), P(w / 2 + 0.02, -h / 2 + bw / 2 - 0.01, 0.0), 0.03, bw, { chamfer: 0.01, up: ey });
  member(f, P(-w / 2 - 0.02 + bw / 2, -h / 2, 0.0), P(-w / 2 - 0.02 + bw / 2, h / 2, 0.0), 0.03, bw, { chamfer: 0.01, up: fr.ex });
  member(f, P(w / 2 + 0.02 - bw / 2, -h / 2, 0.0), P(w / 2 + 0.02 - bw / 2, h / 2, 0.0), 0.03, bw, { chamfer: 0.01, up: fr.ex });
  const tx = plaqueTextures({ text: o.text, sub: o.sub, w, h, seed: o.seed, ink: o.ink, ground: o.ground });
  const mat = M._mk('wood_panel', { map: tx.map, color: new THREE.Color(1, 1, 1) });
  mat.name = 'pav_plaque';
  const mb = new MB();
  const nn = ezF;
  const iw = w - 0.03, ih = h - 0.03;
  const a = mb.vert(P(-iw / 2, -ih / 2, 0.002), nn, 0, 0), b = mb.vert(P(iw / 2, -ih / 2, 0.002), nn, 1, 0);
  const c = mb.vert(P(iw / 2, ih / 2, 0.002), nn, 1, 1), d = mb.vert(P(-iw / 2, ih / 2, 0.002), nn, 0, 1);
  mb.quad(a, b, c, d);
  const mesh = new THREE.Mesh(mb.geometry(), mat);
  parent.add(mesh);
  const ir = B.get('frame'); ir.setTint(0.16, 0.17, 0.19);
  member(ir, P(-w * 0.32, h / 2 - 0.02, -th), add(P(-w * 0.32, h / 2 + 0.06, -th), mul(fr.ez, -0.06)), 0.01, 0.01);
  member(ir, P(w * 0.32, h / 2 - 0.02, -th), add(P(w * 0.32, h / 2 + 0.06, -th), mul(fr.ez, -0.06)), 0.01, 0.01);
  return mesh;
}

// ------------------------------------------------------------------ moss cushions
/**
 * Velvety moss cushions hugging a base line (where a plinth / curb meets the ground or water).
 * pts: plan polyline, yFn(x,z): ground height, out: plan direction away from the masonry, o: { width, density }
 */
export function mossBand(B, pts, yFn, out, rnd, o = {}) {
  const mb = B.get('moss');
  const width = o.width ?? 0.14, dens = o.density ?? 0.6;
  // clumps of overlapping cushions along the base line, thicker tight against the masonry, thinning outward;
  // colour from dark olive in the shade to a few brighter yellow-green tips
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const nClumps = Math.floor(L * 4.5 * dens + rnd());
    for (let c = 0; c < nClumps; c++) {
      const t0 = rnd(), len0 = 0.08 + rnd() * 0.32;
      const ox = o.outFn ? o.outFn(i, t0) : out;
      const n = 3 + Math.floor(rnd() * 7 * (len0 / 0.25));
      const hue = rnd();
      for (let k = 0; k < n; k++) {
        const t = t0 + (rnd() - 0.5) * len0 / Math.max(L, 0.1);
        if (t < 0 || t > 1) continue;
        const off = Math.pow(rnd(), 2.2) * width;
        const x = a[0] + (b[0] - a[0]) * t + ox[0] * off, z = a[1] + (b[1] - a[1]) * t + ox[1] * off;
        const r = (0.028 + rnd() * 0.045) * (1 - 0.45 * off / width), hh = r * (0.22 + rnd() * 0.24);
        // r4: darker olive, flatter, lobed outlines (no glossy green buns with polygon silhouettes)
        const g = 0.36 + rnd() * 0.17 + (rnd() < 0.08 ? 0.16 : 0);
        mb.setTint(g * (0.82 + 0.25 * hue), g * (0.9 + 0.08 * hue), g * (0.5 + 0.18 * hue));
        const y = yFn(x, z) - hh * 0.3;
        const v0 = mb.n, ph = rnd() * 6.28, ph2 = rnd() * 6.28;
        lathe(mb, [x, y, z], [[r * 1.08, 0], [r, hh * 0.4], [r * 0.75, hh * 0.82], [r * 0.32, hh * 1.0], [0, hh * 1.04]], 11, { a0: rnd() * 6 });
        for (let q = v0; q < mb.n; q++) {
          const dx = mb.P[q * 3] - x, dz = mb.P[q * 3 + 2] - z, an = Math.atan2(dz, dx);
          const k = 1 + 0.13 * Math.sin(3 * an + ph) + 0.07 * Math.sin(5 * an + ph2);
          mb.P[q * 3] = x + dx * k; mb.P[q * 3 + 2] = z + dz * k;
          mb.U[q * 2] = mb.P[q * 3] * 1.3; mb.U[q * 2 + 1] = mb.P[q * 3 + 2] * 1.3;   // planar: no radial streaks
        }
      }
    }
    acc += L;
  }
  void acc;
}
