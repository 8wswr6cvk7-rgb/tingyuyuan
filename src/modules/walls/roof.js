// Generic tiled roof surface: 蝴蝶瓦 pan channels + cover courses on any parametric slope S(u,t),
// with 滴水 drip tiles & 花边 cover-end tiles at the eave and a 望砖 underside sheet.
import { rng } from '../../core/util.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/**
 * S(u,t) -> [x,y,z]; u across the slope (m), t down-slope parameter (0 = top).
 * tRange(u) -> [t0, t1] (or a number t1 with t0 = 0).
 * opts: pitch, nt (samples along), keyPan/keyCover (soup keys; vertex-coloured 'tileV' recommended),
 *       keyUnder (underside sheet), underOff, eave: true (eave tiles at t1), seed
 */
export function buildTileSurface(B, S, uMin, uMax, tRange, opts = {}) {
  const p = opts.pitch ?? 0.24, nt = opts.nt ?? 6, dip = opts.dip ?? 0.016;
  const r = rng(opts.seed ?? 9);
  const tile = B.soup(opts.keyTile || 'tileV', true);
  const range = (u) => { const q = tRange(u); return Array.isArray(q) ? q : [0, q]; };
  const N = (u, t) => {
    const e = 0.01;
    const du = sub(S(u + e, t), S(u - e, t)), dt = sub(S(u, t + e), S(u, t - e));
    let n = norm(cross(dt, du)); if (n[1] < 0) n = [-n[0], -n[1], -n[2]];
    return n;
  };
  const nL = Math.max(1, Math.round((uMax - uMin) / p));
  const pp = (uMax - uMin) / nL;
  const mossK = opts.moss ?? 1;
  const tint = (moss) => { const k = 0.84 + 0.28 * r(); const w = (r() - 0.5) * 0.05; tile.col = [k * (1 + w), k, Math.min(1, moss * mossK * (0.7 + 0.6 * r()))]; };
  // ---------------- pans
  for (let k = 0; k < nL; k++) {
    const uc = uMin + pp * (k + 0.5);
    const [t0, t1] = range(uc);
    if (t1 - t0 < 0.02) continue;
    tint(0.55);
    const NJ = 4; const rows = [];
    let acc = 0, prevC = null;
    for (let i = 0; i <= nt; i++) {
      const t = t0 + (t1 - t0) * i / nt;
      const c = S(uc, t); if (prevC) acc += Math.hypot(...sub(c, prevC)); prevC = c;
      const row = [];
      for (let j = 0; j <= NJ; j++) {
        const u = uc - pp / 2 + pp * j / NJ;
        const n = N(u, t);
        const off = -dip * Math.cos(Math.PI * (u - uc) / pp);
        row.push({ p: add(S(u, t), n, off), n, uv: [u - uc, acc] });
      }
      rows.push(row);
    }
    for (let i = 0; i < nt; i++) for (let j = 0; j < NJ; j++) tile.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]);
    if (opts.eave !== false) {
      // pan front edge + drip lip
      const last = rows[nt]; const th = 0.013;
      const tE = t1, cE = S(uc, tE), nE = N(uc, tE);
      const fwd = norm(sub(S(uc, tE + 0.02), S(uc, tE - 0.02)));
      for (let j = 0; j < NJ; j++) {
        const a = last[j], b = last[j + 1];
        tile.quad({ p: a.p, n: fwd, uv: [a.uv[0], acc] }, { p: b.p, n: fwd, uv: [b.uv[0], acc] }, { p: add(b.p, nE, -th), n: fwd, uv: [b.uv[0], acc + th] }, { p: add(a.p, nE, -th), n: fwd, uv: [a.uv[0], acc + th] });
      }
      const ax = norm(sub(S(uc + 0.05, tE), S(uc - 0.05, tE)));
      const base = add(add(cE, nE, -dip - th + 0.004), fwd, 0.004);
      const down = norm(add([0, -1, 0], fwd, 0.35));
      const drop = opts.eaveDrop ?? 0.052;
      const lp = [add(base, ax, -0.085), add(base, ax, 0.085), add(add(base, ax, 0.07), down, drop * 0.5), add(base, down, drop), add(add(base, ax, -0.07), down, drop * 0.5)];
      const nl = norm(add(fwd, [0, -0.5, 0]));
      for (const [a, b, c] of [[0, 1, 2], [0, 2, 3], [0, 3, 4]]) {
        tile.quad({ p: lp[a], n: nl, uv: [0, acc] }, { p: lp[b], n: nl, uv: [0.17, acc] }, { p: lp[c], n: nl, uv: [0.1, acc + 0.05] }, { p: lp[c], n: nl, uv: [0.1, acc + 0.05] });
        const bk = (q) => add(q, fwd, -0.01); const nb = [-nl[0], -nl[1], -nl[2]];
        tile.quad({ p: bk(lp[a]), n: nb, uv: [0, 0] }, { p: bk(lp[c]), n: nb, uv: [0.1, 0.05] }, { p: bk(lp[b]), n: nb, uv: [0.17, 0] }, { p: bk(lp[b]), n: nb, uv: [0.17, 0] });
      }
    }
  }
  // ---------------- cover courses (at lane boundaries incl. verges)
  const hw = Math.min(0.08, pp * 0.36), rc = 0.028, RR = (hw * hw + rc * rc) / (2 * rc), NA = 4;
  for (let k = 0; k <= nL; k++) {
    const ub = uMin + pp * k;
    const ra = range(Math.min(uMax - 1e-3, Math.max(uMin + 1e-3, ub)));
    const t0 = ra[0], t1 = ra[1] + 0.008;
    if (t1 - t0 < 0.02) continue;
    tint(0.13);
    const rings = []; let acc = 0, prevC = null;
    for (let i = 0; i <= nt; i++) {
      const t = t0 + (t1 - t0) * i / nt;
      const c = S(ub, t); if (prevC) acc += Math.hypot(...sub(c, prevC)); prevC = c;
      const n = N(ub, t), ax = norm(sub(S(ub + 0.05, t), S(ub - 0.05, t)));
      const ring = [];
      for (let a = 0; a <= NA; a++) {
        const du = -hw + 2 * hw * a / NA;
        const o = 0.003 + Math.sqrt(RR * RR - du * du) - (RR - rc);
        const pos = add(add(c, ax, du), n, o);
        const nn = norm(add(add([0, 0, 0], ax, du / RR), n, Math.sqrt(Math.max(0, RR * RR - du * du)) / RR));
        ring.push({ p: pos, n: nn, uv: [du, acc] });
      }
      // cut edges (tile thickness)
      const eL0 = add(add(c, ax, -hw), n, 0.003), eL1 = add(eL0, n, -0.013), eR0 = add(add(c, ax, hw), n, 0.003), eR1 = add(eR0, n, -0.013);
      const nL2 = [-ax[0], -ax[1], -ax[2]];
      rings.push({ ring, c, n, ax, acc, eL: [{ p: eL0, n: nL2, uv: [0, acc] }, { p: eL1, n: nL2, uv: [0.013, acc] }], eR: [{ p: eR0, n: ax, uv: [0, acc] }, { p: eR1, n: ax, uv: [0.013, acc] }] });
    }
    for (let i = 0; i < nt; i++) {
      for (let a = 0; a < NA; a++) tile.quad(rings[i].ring[a], rings[i].ring[a + 1], rings[i + 1].ring[a + 1], rings[i + 1].ring[a]);
      tile.quad(rings[i].eL[0], rings[i + 1].eL[0], rings[i + 1].eL[1], rings[i].eL[1]);
      tile.quad(rings[i].eR[0], rings[i].eR[1], rings[i + 1].eR[1], rings[i + 1].eR[0]);
    }
    if (opts.eave !== false) {
      const R = rings[nt]; const fwd = norm(sub(S(ub, t1 + 0.02), S(ub, t1 - 0.02)));
      const fc = add(add(R.c, R.n, -0.016), fwd, 0.004);
      const front = []; for (let a = 0; a <= 6; a++) { const du = -hw - 0.006 + (2 * hw + 0.012) * a / 6; const o = 0.006 + Math.sqrt(Math.max(0, RR * RR - Math.min(hw, Math.abs(du)) ** 2)) - (RR - rc); front.push(add(add(add(R.c, R.ax, du), R.n, o), fwd, 0.004)); }
      tile.col = [tile.col[0] * 0.9, tile.col[1] * 0.9, 0.3];
      for (let a = 0; a < 6; a++) tile.quad({ p: fc, n: fwd, uv: [0.08, R.acc] }, { p: front[a], n: fwd, uv: [a * 0.03, R.acc + 0.05] }, { p: front[a + 1], n: fwd, uv: [(a + 1) * 0.03, R.acc + 0.05] }, { p: front[a + 1], n: fwd, uv: [(a + 1) * 0.03, R.acc + 0.05] });
    }
  }
  // ---------------- underside sheet (望砖 / soffit) offset below the tiles
  if (opts.keyUnder) {
    const us = B.soup(opts.keyUnder);
    const off = opts.underOff ?? 0.06, NU = Math.max(2, Math.round((uMax - uMin) / 0.25));
    const grid = [];
    for (let j = 0; j <= NU; j++) {
      const u = uMin + (uMax - uMin) * j / NU; const [t0, t1] = range(Math.min(uMax - 1e-3, Math.max(uMin + 1e-3, u)));
      const col = [];
      for (let i = 0; i <= nt; i++) { const t = t0 + (t1 - t0) * i / nt; const n = N(u, t); const pt = add(S(u, t), n, -off); col.push({ p: pt, n: [-n[0], -n[1], -n[2]], uv: [u, t] }); }
      grid.push(col);
    }
    for (let j = 0; j < NU; j++) for (let i = 0; i < nt; i++) us.quad(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]);
    // eave fascia between tiles and underside
    if (opts.eave !== false) for (let j = 0; j < NU; j++) {
      const a = grid[j][nt], b = grid[j + 1][nt];
      const ua = uMin + (uMax - uMin) * j / NU, ub2 = uMin + (uMax - uMin) * (j + 1) / NU;
      const ta = range(ua)[1], tb = range(ub2)[1];
      const A2 = add(S(ua, ta), N(ua, ta), -dip - 0.012), B2 = add(S(ub2, tb), N(ub2, tb), -dip - 0.012);
      const f = norm(sub(S(ua, ta + 0.02), S(ua, ta - 0.02)));
      us.quad({ p: a.p, n: f, uv: [ua, 0] }, { p: b.p, n: f, uv: [ub2, 0] }, { p: B2, n: f, uv: [ub2, off] }, { p: A2, n: f, uv: [ua, off] });
    }
  }
  return { pitch: pp, nL };
}
