// Generic Chinese roof engine working on "facets" (one sloping roof plane each, possibly curved).
//
// Facet (plan coordinates, metres):
//   C:[x,z] reference point on the ridge / crown line, n:[nx,nz] outward horizontal normal (down-slope),
//   t:[tx,tz] tangent along the eave, so plan(u,v) = C + t*u + n*v.
//   f(v)       height of the RAFTER TOP (= underside of 望砖) at distance v from the ridge line
//   ve(u)      eave line (v of the 连檐 face at lateral u; bulges at corners = 出翘)
//   clip(u, M) -> [vA, vB] part of the line at u inside the facet; boundary lines moved inward by the
//              margins M = { hip, valley, end } (ridge half-width, member half-width ...)
//   lines      boundary lines in world plan [{ p0:[x,z], nI:[x,z] inward unit normal, kind }] (hips, mitres,
//              ends) — used for convex clipping, mitred cuts of rafters / boards and tile margins
//   region     { top(s), bot(s) } s∈[0,1] -> [u,v]: a ruled parametrisation of the facet whose left/right
//              edges ARE the boundary lines (gap-free 望砖 and bedding meshes, watertight with neighbours)
//   eave       { u0, u1, anchor } lateral extent of the drip edge, lane anchor (a pan lane is centred there)
//   laneFans   [{ side, uFan0, uTip, phiMax }]  tile lanes rotate toward the hip near corners (翼角)
//   fans       [{ side, uFan0, focus:[u,v] }]   摔网椽 radiate from a focus on the 老戗 (rafters)
// The Roof holds facets plus a world-space rise(x,z) field (起翘) shared by all facets so neighbouring facets
// stay watertight along hips. Corner rise follows the hip members: straight 老戗, then the 嫩戗 rising at a
// steep angle, joined by a soft fillet (the 菱角木/箴木/扁担木 stack fills the crotch).
import {
  add, sub, mul, dot, cross, len, norm, lerp3, madd, lerp, clamp, smooth,
  makeFrames, sweep, rectProfile, circleProfile, ridgeProfile, member,
} from './kit.js';
import { TILE, TILE_TOP, tileBasis } from './tiles.js';

export const TILE_PITCH = TILE.pitch;
export const TILE_COURSE = TILE.course;

export function planOf(F, u, v) { return [F.C[0] + F.t[0] * u + F.n[0] * v, F.C[1] + F.t[1] * u + F.n[1] * v]; }
export function localOf(F, x, z) { const dx = x - F.C[0], dz = z - F.C[1]; return [dx * F.t[0] + dz * F.t[1], dx * F.n[0] + dz * F.n[1]]; }
const softplus = (x, b) => (x / b > 30 ? x : b * Math.log1p(Math.exp(x / b)));

const NOSAG = typeof location !== 'undefined' && /[?&]pavnosag/.test(location.search);   // A/B: ?pavnosag
/** parabolic span sag 4t(1-t) (t clamped), for F.sag */
export const spanSag = (t) => { const c = t < 0 ? 0 : t > 1 ? 1 : t; return 4 * c * (1 - c); };
/** settled span: parabola amp (m) over length L (m) + a low uneven wave (purlin joints, packing) that also vanishes at
 *  the supports; u in metres from the first support */
export const settle = (u, L, amp, ph = 0) => { const s = spanSag(u / L); return amp * s + 0.004 * Math.sqrt(s) * (Math.sin(u * 3.7 + ph) * 0.65 + Math.sin(u * 8.3 + ph * 2.1) * 0.35); };
export class Roof {
  constructor(o = {}) {
    this.facets = [];
    this.corners = [];
    this.T = o.thickness ?? TILE_TOP;   // rafter top -> tile top
    this.seed = o.seed ?? 1;
  }
  addFacet(F) { this.facets.push(F); return F; }
  /**
   * Corner rise (嫩戗发戗). c: { root:[x,z] corner column, dir:[x,z] unit plan hip direction (outward),
   *   Hh0(rho) hip height of the un-raised surface at plan distance rho from root along dir,
   *   rhoJ (老戗/嫩戗 junction), angN (嫩戗 rise angle above horizontal, rad), b (fillet radius),
   *   dMax (lateral spread), q (lateral falloff power), rho0 (start of the ramp, default -0.35) }
   */
  addCorner(c) {
    const C = { rho0: -0.35, b: 0.16, q: 1.7, dMax: 1.2, ...c };
    const h0 = C.Hh0(0), hJ = C.Hh0(C.rhoJ);
    C.s1 = (hJ - h0) / C.rhoJ;               // 老戗 slope (chord of the un-raised hip line)
    C.s2 = Math.tan(C.angN);                // 嫩戗 slope
    C.L1 = (r) => h0 + C.s1 * r;
    C.T = (r) => C.L1(r) + (C.s2 - C.s1) * softplus(r - C.rhoJ, C.b);
    C.riseHip = (r) => {
      if (r <= C.rho0) return 0;
      const w = smooth(C.rho0, 0.05, r);
      return Math.max(0, w * (C.T(r) - C.Hh0(r)));
    };
    this.corners.push(C);
    return C;
  }
  rise(x, z) {
    let r = 0;
    for (const c of this.corners) {
      const dx = x - c.root[0], dz = z - c.root[1];
      const rho = dx * c.dir[0] + dz * c.dir[1];
      if (rho <= c.rho0) continue;
      const del = Math.abs(dx * c.dir[1] - dz * c.dir[0]);
      const dm = c.dMax * (0.55 + 0.45 * clamp(rho / Math.max(0.3, c.rhoTip ?? 1.2), 0, 1.4));
      if (del >= dm) continue;
      const k = Math.pow(1 - del / dm, c.q);
      r += c.riseHip(rho) * k;
    }
    return r;
  }
  /** r4 de-perfection: the roof's settled sag (m, >= 0) at facet coords - purlins / ridge purlin deflected between
   *  their supports over the centuries; F.sag(u, v) is set by each structure (0 at hips, bends and gables). */
  sagAt(F, u, v) { return F.sag && !NOSAG ? F.sag(u, v) : 0; }
  H(F, u, v) { const p = planOf(F, u, v); return F.f(v) + this.rise(p[0], p[1]) - this.sagAt(F, u, v); }
  P(F, u, v, dy = 0) { const p = planOf(F, u, v); return [p[0], F.f(v) + this.rise(p[0], p[1]) - this.sagAt(F, u, v) + dy, p[1]]; }
  /** world point of plan [x,z] on facet F */
  Pw(F, x, z, dy = 0) { const [u, v] = localOf(F, x, z); return [x, F.f(v) + this.rise(x, z) - this.sagAt(F, u, v) + dy, z]; }
  /** surface normal (up-facing) of the rafter-top surface */
  normal(F, u, v) {
    const e = 0.015;
    const a = this.P(F, u - e, v), b = this.P(F, u + e, v), c = this.P(F, u, v - e), d = this.P(F, u, v + e);
    let n = norm(cross(sub(b, a), sub(d, c)));
    if (n[1] < 0) n = mul(n, -1);
    return n;
  }
}

// ------------------------------------------------------------------ facet helpers
/** convert world boundary lines to local half-planes and build clip(u, M) for a convex facet */
export function convexClip(F, vMin = 0) {
  F.cons = (F.lines || []).map((L) => {
    const a = -(F.t[0] * L.nI[0] + F.t[1] * L.nI[1]), b = -(F.n[0] * L.nI[0] + F.n[1] * L.nI[1]);
    const c = (F.C[0] - L.p0[0]) * L.nI[0] + (F.C[1] - L.p0[1]) * L.nI[1];
    return { a, b, c, kind: L.kind };
  });
  F.clip = (u, M = {}) => {
    let vA = vMin, vB = F.ve(u);
    for (const k of F.cons) {
      const m = M[k.kind] || 0;
      const rhs = k.c - m - k.a * u;
      if (Math.abs(k.b) < 1e-9) { if (rhs < 0) return null; continue; }
      const lim = rhs / k.b;
      if (k.b > 0) vB = Math.min(vB, lim); else vA = Math.max(vA, lim);
    }
    return vA < vB - 0.002 ? [vA, vB] : null;
  };
  return F;
}
/** inside test for a plan point (local u,v) with margins */
export function inside(F, u, v, M) { const c = F.clip(u, M); return !!c && v >= c[0] - 1e-6 && v <= c[1] + 1e-6; }
/** nearest boundary line of F to a world plan point */
export function nearestLine(F, x, z) {
  let best = null, bd = Infinity;
  for (const L of F.lines || []) {
    const d = Math.abs((x - L.p0[0]) * L.nI[0] + (z - L.p0[1]) * L.nI[1]);
    if (d < bd) { bd = d; best = L; }
  }
  return best ? { line: best, d: bd } : null;
}
/** vertical cut plane along boundary line L moved inward by m */
export function linePlane(L, m = 0) { return { p: [L.p0[0] + L.nI[0] * m, 0, L.p0[1] + L.nI[1] * m], n: [L.nI[0], 0, L.nI[1]] }; }

// ------------------------------------------------------------------ underside (望砖) and tile bedding
/**
 * Ruled grid over F.region: gap-free, edges exactly on the boundary lines.
 * o: { dy, up (bedding, faces up), rows, rowStep, colStep, crownDense }
 */
export function buildSurface(mb, R, F, o = {}) {
  if (F.regions && !o._one) { for (const r of F.regions) buildSurface(mb, R, { ...F, region: r, regions: null }, { ...o, _one: true }); return; }
  const reg = F.region;
  if (!reg) return;
  const dy = o.dy ?? 0, up = !!o.up;
  // column count from the eave length
  const N0 = 24; let Lb = 0, Lt = 0;
  for (let i = 0; i < N0; i++) {
    const a = reg.bot(i / N0), b = reg.bot((i + 1) / N0); Lb += Math.hypot(b[0] - a[0], b[1] - a[1]);
    const c = reg.top(i / N0), d = reg.top((i + 1) / N0); Lt += Math.hypot(d[0] - c[0], d[1] - c[1]);
  }
  const ns = Math.max(2, Math.ceil(Math.max(Lb, Lt) / (o.colStep ?? 0.24)));
  let maxV = 0; for (let i = 0; i <= 8; i++) { const t = reg.top(i / 8), b = reg.bot(i / 8); maxV = Math.max(maxV, Math.hypot(b[0] - t[0], b[1] - t[1])); }
  const nr = o.rows ?? Math.max(3, Math.ceil(maxV / (o.rowStep ?? 0.14)));
  const rr = []; for (let j = 0; j <= nr; j++) { const x = j / nr; rr.push(o.crownDense ? Math.pow(x, 1.25) : x); }
  const grid = [];
  for (let i = 0; i <= ns; i++) {
    const s = i / ns, T = reg.top(s), Bt = reg.bot(s);
    const col = []; let arc = 0, prev = null;
    for (const r of rr) {
      const u = lerp(T[0], Bt[0], r), v = lerp(T[1], Bt[1], r);
      const p = R.P(F, u, v, dy);
      if (prev) arc += len(sub(p, prev)); prev = p;
      col.push({ p, u, arc });
    }
    grid.push(col);
  }
  const ids = grid.map(() => []);
  for (let i = 0; i <= ns; i++) for (let j = 0; j <= nr; j++) {
    const g = grid[i];
    const pa = g[Math.max(0, j - 1)].p, pb = g[Math.min(nr, j + 1)].p;
    const ql = (grid[i - 1] || g)[j].p, qr = (grid[i + 1] || g)[j].p;
    let n = norm(cross(sub(qr, ql), sub(pb, pa)));
    if (!isFinite(n[0]) || len(n) < 0.5) n = [0, 1, 0];
    if ((n[1] > 0) !== up) n = mul(n, -1);
    ids[i][j] = mb.vert(g[j].p, n, g[j].u, g[j].arc);
  }
  for (let i = 0; i < ns; i++) for (let j = 0; j < nr; j++) mb.quad(ids[i][j], ids[i + 1][j], ids[i + 1][j + 1], ids[i][j + 1]);
}
export function buildUnderside(mb, R, F, o = {}) { buildSurface(mb, R, F, { ...o, up: false, dy: o.dy ?? 0 }); }
export function buildBedding(mb, R, F, o = {}) { buildSurface(mb, R, F, { rowStep: 0.3, colStep: 0.48, ...o, up: true, dy: o.dy ?? TILE.base - 0.008 }); }

// ------------------------------------------------------------------ eave sampling
/** sample the eave 3D curve: returns { us, arcs, at(arc) -> u } */
function eaveTable(R, F) {
  const E = F.eave; const n = Math.max(8, Math.ceil((E.u1 - E.u0) / 0.02));
  const us = [], arcs = []; let arc = 0, prev = null;
  for (let i = 0; i <= n; i++) {
    const u = lerp(E.u0, E.u1, i / n);
    const p = R.P(F, u, F.ve(u));
    if (prev) arc += len(sub(p, prev)); prev = p;
    us.push(u); arcs.push(arc);
  }
  const at = (a) => {
    if (a <= 0) return us[0]; if (a >= arc) return us[n];
    let lo = 0, hi = n; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arcs[m] < a) lo = m; else hi = m; }
    const t = (a - arcs[lo]) / Math.max(1e-9, arcs[hi] - arcs[lo]);
    return lerp(us[lo], us[hi], t);
  };
  const arcOf = (u) => {
    const t = (u - E.u0) / (E.u1 - E.u0) * n;
    if (t <= 0) return t * (arcs[1] - arcs[0]);                       // extrapolate (anchor outside the eave)
    if (t >= n) return arc + (t - n) * (arcs[n] - arcs[n - 1]);
    const i = Math.min(n - 1, Math.floor(t)); return lerp(arcs[i], arcs[i + 1], t - i);
  };
  return { us, arcs, total: arc, at, arcOf };
}
export function laneDir(F, u) {
  for (const L of F.laneFans || []) {
    const su = u * L.side;
    if (su <= L.uFan0) continue;
    const t = clamp((su - L.uFan0) / (L.uTip - L.uFan0), 0, 1);
    const phi = L.phiMax * Math.pow(t * t * (3 - 2 * t), L.pow ?? 0.9);
    return [-L.side * Math.sin(phi), -Math.cos(phi)];
  }
  return [0, -1];
}

// ------------------------------------------------------------------ tile lanes (蝴蝶瓦 as instanced shells)
/**
 * Lay real tiles on facet F. ts: TileSet. Pan lanes alternate with cover lanes every pitch/2 along the eave
 * (3D arc length, so fanned / raised corners keep their spacing); each lane runs up-slope along laneDir
 * until it leaves the facet (with ridge / valley margins) or reaches o.vTop (crown).
 * o: { M (margins), vTop, eaveEnds (default !F.noEave), tone, green, crown: { R, type } }
 * Returns drip points (滴水 tips, world) ordered along the eave.
 */
export function buildLanes(ts, R, F, rnd, T, o = {}) {
  const M = o.M || { hip: 0.12, valley: 0.07, end: 0.09 };
  // cut lines: tiles are trimmed on these planes (hip: just under the ridge, valley: at the 斜沟 channel edge,
  // end: inside the gable edge roll). Lanes run until a tile's lower end passes the cut.
  const CUT = { hip: -0.012, valley: 0.075, end: 0.055, ...(o.cut || {}) };
  const cutPlanes = (x, z) => {
    const out = [];
    for (const Ln of F.lines || []) {
      const dd = (x - Ln.p0[0]) * Ln.nI[0] + (z - Ln.p0[1]) * Ln.nI[1];
      if (dd < (CUT[Ln.kind] ?? 0) + 0.32) out.push({ p: [Ln.p0[0] + Ln.nI[0] * (CUT[Ln.kind] ?? 0), 0, Ln.p0[1] + Ln.nI[1] * (CUT[Ln.kind] ?? 0)], n: [Ln.nI[0], 0, Ln.nI[1]], ax: Ln.kind === 'end' ? undefined : 'zpref' });
    }
    return out;
  };
  const MC = {}; for (const k of Object.keys(CUT)) MC[k] = CUT[k] + 0.012;   // lower end must be inside this
  const useCut = !!(F.lines && F.lines.length && !o.noCut);
  const MS = useCut ? { ...MC, end: Math.max(MC.end, M.end ?? 0.09) } : M;     // lane start validity
  const E = F.eave; if (!E) return [];
  const tab = eaveTable(R, F);
  const half = TILE.pitch / 2;
  const aAnchor = tab.arcOf(E.anchor ?? 0);
  const kMin = Math.ceil((0.02 - aAnchor) / half), kMax = Math.floor((tab.total - 0.02 - aAnchor) / half);
  const drips = [];
  const vTop = o.vTop ?? 0;
  const eaveEndsAll = o.eaveEnds ?? !F.noEave;
  const greenK = o.green ?? 0.15;
  const mossK = o.moss ?? greenK * 0.22, leafK = o.leaves ?? 0.022;
  const tipLocal = T.dripTip;
  const done = new Set();
  // r5 arch#2: the boundary lines an eave-end tile must stay clear of (plan distance, + = inside the facet). End tiles
  // are never clipped (a clipped 滴水 lip slid onto the cut plane = the flat "flaps"); one whose footprint would cross a
  // hip / valley / verge line is left out instead, and the corner is closed by ONE 花边 under the 戗 (o.cornerTiles).
  const edgeLines = (F.lines || []).filter((Ln) => Ln.kind === 'hip' || Ln.kind === 'valley' || Ln.kind === 'end');
  const lineD = (Ln, x, z) => (x - Ln.p0[0]) * Ln.nI[0] + (z - Ln.p0[1]) * Ln.nI[1];
  const edgeDist = (x, z) => { let m = Infinity; for (const Ln of edgeLines) m = Math.min(m, lineD(Ln, x, z)); return m; };
  const END_IN = { hip: 0.004, valley: 0.04, end: CUT.end - 0.025, ...(o.endIn || {}) };
  const endFits = (P, bs, w, L) => {
    for (const [a, b] of [[-0.5, 0.03], [0.5, 0.03], [-0.5, -L], [0.5, -L]]) {
      const q = madd(madd(P, bs.X, a * w), bs.Z, b);
      for (const Ln of edgeLines) if (lineD(Ln, q[0], q[2]) < (END_IN[Ln.kind] ?? 0)) return false;
    }
    return true;
  };
  const eaveTan = (u) => { const e = 0.025; return norm(sub(R.P(F, u + e, F.ve(u + e)), R.P(F, u - e, F.ve(u - e)))); };
  // one lane: pan (k even) or cover (k odd), starting at plan (ue, vS), running along d (inward) until it leaves
  // the facet (ridge / valley margins) or reaches vTop. ovh: start this far outward (eave overhang / valley lap)
  const runLane = (k, ue, vS, d, eaveEnd, ovh, aSort) => {
    const pan = ((k % 2) + 2) % 2 === 0;
    const L = pan ? TILE.panL : TILE.covL;
    const lift = TILE.base + (pan ? 0 : TILE.coverLift);
    const laneTone = 0.8 + rnd() * 0.24;
    const vBase = TILE.course * (220 + Math.floor(rnd() * 32));
    const U = half + k * half;
    const sway = (rnd() - 0.5) * 0.006, swayF = 1.5 + rnd() * 2;   // lanes are laid by hand: slight wander
    const P2 = (s) => [ue + d[0] * s, vS + d[1] * s];
    const W3 = (s, dy) => { const q = P2(s); return R.P(F, q[0], q[1], dy); };
    let s = -ovh, arc = 0, prev = W3(s, 0);
    const ds = 0.012;
    // r5 arch#2: the eave-end tile turns to the local 3D eave tangent (at a 戗角 the lanes fan toward the hip while the
    // eave bulges out and rises: lane-square lips stood ~45 deg off the eave and piled up like a staircase); the next two
    // courses take part of the turn, so the lane bends into the eave instead of kinking
    let rot = null;
    for (let c = 0; c < 400; c++) {
      const target = c * TILE.course;
      while (arc < target) { const p = W3(s + ds, 0); arc += len(sub(p, prev)); prev = p; s += ds; }
      const q = P2(s), qc = P2(s + L * 0.55), qu = P2(s + L * 0.9);
      if (c > 0 || !eaveEnd) {
        if (useCut) {
          // first tile of a valley jack lane: its centre must be inside; afterwards the lower end (the rest is cut)
          if (c === 0 ? !inside(F, qc[0], qc[1], MC) : !inside(F, q[0], q[1], MC)) break;
        } else if (!inside(F, qc[0], qc[1], M)) break;
        if (qu[1] < vTop) break;
      }
      const Ny = R.normal(F, q[0], q[1]);
      const pA = R.P(F, q[0], q[1]), pB = W3(s + 0.03, 0);
      const Zs = norm(sub(pA, pB));
      const isEnd = c === 0 && eaveEnd;
      // r5 arch#2: no hand-laid jitter, slips or broken corners within ~0.6 m of a hip / valley / verge (de-perfection
      // there pushed tiles through each other and read as damage)
      const pq = planOf(F, q[0], q[1]);
      const calm = smooth(0.35, 0.6, edgeDist(pq[0], pq[1]));
      const tilt = (isEnd ? TILE.stack * 0.5 / L : TILE.stack / L) + (rnd() - 0.5) * 0.012 * calm;
      let bs = tileBasis(Ny, Zs, tilt);
      if (rot === null) {
        rot = 0;
        if (eaveEnd) {
          const Te = eaveTan(ue);
          let Xe = norm(sub(Te, mul(bs.Y, dot(Te, bs.Y))));
          if (dot(Xe, bs.X) < 0) Xe = mul(Xe, -1);
          const full = clamp(Math.atan2(dot(cross(bs.X, Xe), bs.Y), dot(bs.X, Xe)), -0.75, 0.75);
          // beside a hip the full turn would swing the tile's upper end across the hip line: turn less (the tile
          // then still fits), and only drop it if even the lane-square tile does not fit
          rot = full;
          if (useCut && edgeLines.length) {
            const P0 = madd(pA, bs.Y, lift + 0.004), w = pan ? TILE.panW : TILE.covW * 1.04;
            for (const fr of [1, 0.7, 0.45, 0.2, 0]) {
              const a = full * fr, ca = Math.cos(a), sa = Math.sin(a);
              const t = { X: norm(add(mul(bs.X, ca), mul(bs.Z, -sa))), Y: bs.Y, Z: norm(add(mul(bs.Z, ca), mul(bs.X, sa))) };
              rot = a;
              if (endFits(P0, t, w, L)) break;
            }
          }
        }
      }
      // hand-laid irregularity: small yaw, lateral wander, lift (+ the eave turn of the first courses)
      const yaw = (rnd() - 0.5) * 0.035 * calm + rot * (c === 0 ? 1 : c === 1 ? 0.55 : c === 2 ? 0.2 : 0), cy = Math.cos(yaw), sy = Math.sin(yaw);
      const X = norm(add(mul(bs.X, cy), mul(bs.Z, -sy))), Z = norm(add(mul(bs.Z, cy), mul(bs.X, sy)));
      bs = { X, Y: bs.Y, Z };
      const lat = (sway * Math.sin(arc * swayF + k) + (rnd() - 0.5) * 0.004) * calm;
      const P = madd(madd(pA, bs.Y, lift + (isEnd ? 0.004 : TILE.stack) + (rnd() - 0.5) * 0.003 * calm), bs.X, lat);
      const j = 0.93 + rnd() * 0.12;
      let tone = [laneTone * j, laneTone * j, laneTone * j];
      const rr = rnd();
      if (rr < 0.035) tone = [1.12, 1.12, 1.16];                  // replaced, newer tile
      else if (rr < 0.07) tone = [0.66, 0.65, 0.64];              // sooty / broken
      else if (rnd() < greenK * (c < 4 ? 2.2 : 1)) tone = [tone[0] * 0.86, tone[1] * 0.95, tone[2] * 0.76];  // moss / algae film
      const type = isEnd ? (pan ? 'drip' : 'flower') : (pan ? 'pan' : 'cover');
      const pw = planOf(F, qc[0], qc[1]);
      let cp = o.noCut || isEnd ? null : cutPlanes(pw[0], pw[1]);
      if (isEnd && useCut && !endFits(P, bs, pan ? TILE.panW : TILE.covW * 1.04, L)) { rnd(); continue; }   // would cross the hip
      if (o.dbg) tone = aSort > 1e8 ? [0.2, 1.4, 0.2] : cp && cp.length ? [0.2, 0.3, 1.6] : isEnd && Math.abs(rot) > 0.05 ? [1.5, 0.6, 0.1] : tone;
      // weathering: ~1.2 % slipped tiles (slid 1.5-3.5 cm down-slope, skewed), ~2 % with a broken corner
      let Pt = P, Xt = bs.X, Zt = bs.Z;
      const rw = calm < 1 ? 1 : rnd();
      if (!isEnd && c > 1 && rw < 0.012) {
        const a = (rnd() - 0.5) * 0.12, ca = Math.cos(a), sa = Math.sin(a);
        Xt = norm(add(mul(bs.X, ca), mul(bs.Z, -sa))); Zt = norm(add(mul(bs.Z, ca), mul(bs.X, sa)));
        Pt = madd(madd(P, bs.Z, 0.015 + rnd() * 0.02), bs.Y, 0.004);
      } else if (!isEnd && rw < 0.032) {
        const sx = rnd() < 0.5 ? -1 : 1, cw = (pan ? TILE.panW : TILE.covW) / 2;
        const q = madd(madd(P, bs.X, sx * (cw - 0.02 - rnd() * 0.025)), bs.Z, -0.004);
        const nC = norm(add(mul(bs.X, -sx), mul(bs.Z, -(0.6 + rnd() * 0.8))));
        cp = (cp || []).concat([{ p: q, n: nC }]);
        tone = mul(tone, 0.9);
      }
      ts.add(type, Pt, Xt, bs.Y, Zt, tone, [U, vBase - c * TILE.course], 1, cp);
      // 苔 cushions in the pan channels (more on shaded slopes and the lower, wetter courses); fallen leaves
      if (!isEnd && pan && rnd() < mossK * (c < 7 ? 1.6 : 1)) {
        const m = madd(madd(P, bs.Y, TILE.panT - 0.002), bs.Z, -0.02 - rnd() * 0.035);
        const a = rnd() * 6.28, ca = Math.cos(a), sa = Math.sin(a), sc = 0.7 + rnd() * 0.6;
        const g = 0.85 + rnd() * 0.4;
        ts.add('moss', m, norm(add(mul(bs.X, ca), mul(bs.Z, sa))), bs.Y, norm(add(mul(bs.Z, ca), mul(bs.X, -sa))), [0.95 * g, 1.45 * g, 0.55 * g], [U * 3.1, c * 0.7], sc);
      }
      if (!isEnd && rnd() < leafK) {
        const m = madd(madd(P, bs.Y, pan ? TILE.panT : TILE.coverLift + TILE.covS + TILE.covT - 0.004), bs.Z, -0.01 - rnd() * 0.04);
        const a = rnd() * 6.28, ca = Math.cos(a), sa = Math.sin(a);
        const lt = rnd() < 0.5 ? [1.7, 0.75, 0.3] : rnd() < 0.5 ? [1.25, 0.95, 0.45] : [0.85, 0.55, 0.32];
        ts.add('leaf', m, norm(add(mul(bs.X, ca), mul(bs.Z, sa))), bs.Y, norm(add(mul(bs.Z, ca), mul(bs.X, -sa))), lt, [U * 2.3, c * 0.9], 0.8 + rnd() * 0.5);
      }
      if (isEnd && pan) {
        const tip = add(add(add(P, mul(bs.X, tipLocal[0])), mul(bs.Y, tipLocal[1])), mul(bs.Z, tipLocal[2]));
        drips.push({ a: aSort, p: tip });
      }
    }
  };
  for (let k = kMin; k <= kMax; k++) {
    const a = aAnchor + k * half;
    const ue = tab.at(a), vEave = F.ve(ue);
    const pan = ((k % 2) + 2) % 2 === 0;
    const cE = F.clip(ue, { ...MS, end: (MS.end ?? 0.09) * (pan ? 1 : 0.6) });
    if (!cE || vEave > cE[1] + 1e-3) continue;           // eave point outside (end margins)
    done.add(k);
    runLane(k, ue, vEave, laneDir(F, ue), eaveEndsAll, pan ? 0.045 : 0.035, a);
  }
  // valley jack lanes: grid positions whose eave point lies beyond the valley start at the 斜沟 channel
  // (lapping into it) and run up to the crown
  if ((F.lines || []).some((Ln) => Ln.kind === 'valley')) {
    const anchor = E.anchor ?? 0;
    for (let k = Math.ceil((F.uMin - anchor) / half); k <= Math.floor((F.uMax - anchor) / half); k++) {
      if (done.has(k)) continue;
      const u = anchor + k * half;
      const pan = ((k % 2) + 2) % 2 === 0;
      const c = F.clip(u, useCut ? MC : M);
      if (!c || c[1] - c[0] < 0.12 || c[1] > F.ve(u) - 0.02) continue;
      runLane(k, u, c[1], [0, -1], false, useCut ? 0.06 : (pan ? 0.05 : 0.03), 1e9);
    }
  }
  // r5 arch#2: ONE 花边 (勾头) closes each listed hip corner, centred on the hip line under the 嫩戗 / 水戗 tip, its
  // convex shell straddling the crease (Y = the bisector of the two slopes), lip square to the hip
  for (const li of o.cornerTiles || []) {
    const Ln = F.lines && F.lines[li];
    if (!Ln || Ln.kind !== 'hip') continue;
    const ends = [E.u0, E.u1].map((u) => { const p = planOf(F, u, F.ve(u)); return { u, p, d: Math.abs(lineD(Ln, p[0], p[1])) }; });
    const ce = ends[0].d < ends[1].d ? ends[0] : ends[1];
    let hd = [-Ln.nI[1], Ln.nI[0]]; if (hd[0] * F.n[0] + hd[1] * F.n[1] < 0) hd = [-hd[0], -hd[1]];
    const dd = lineD(Ln, ce.p[0], ce.p[1]), pc = [ce.p[0] - Ln.nI[0] * dd, ce.p[1] - Ln.nI[1] * dd];
    const pA = R.Pw(F, pc[0], pc[1]), pB = R.Pw(F, pc[0] - hd[0] * 0.06, pc[1] - hd[1] * 0.06);
    const [uu, vv] = localOf(F, pc[0], pc[1]);
    let N = R.normal(F, uu, vv); const nI3 = [Ln.nI[0], 0, Ln.nI[1]];
    N = norm(sub(N, mul(nI3, dot(N, nI3))));
    const bs = tileBasis(N, norm(sub(pA, pB)), TILE.stack * 0.5 / TILE.covL);
    const sc = o.cornerScale ?? 1.12;
    const P = madd(madd(pA, bs.Y, TILE.base + TILE.coverLift * 0.6), bs.Z, 0.03);
    const t = 0.86 + rnd() * 0.12;
    ts.add('flower', P, bs.X, bs.Y, bs.Z, o.dbg ? [1.6, 0.2, 1.4] : [t, t, t], [li * 0.37 + ce.u, 3.1], sc);
  }
  drips.sort((x, y) => x.a - y.a);
  return drips.map((x) => x.p);
}

/** 黄瓜环 rolled-crown tiles over a 卷棚 crown shared by facets FA (side +1) and FB, lanes at FA's eave u's */
export function buildCrown(ts, R, FA, rnd, kind, o = {}) {
  const E = FA.eave; if (!E) return;
  const half = TILE.pitch / 2;
  const uA = o.u0 ?? E.u0, uB = o.u1 ?? E.u1;
  const anchor = E.anchor ?? 0;
  const k0 = Math.ceil((uA + 0.1 - anchor) / half), k1 = Math.floor((uB - 0.1 - anchor) / half);
  for (let k = k0; k <= k1; k++) {
    const u = anchor + k * half;
    if (o.ok && !o.ok(u)) continue;
    const pan = ((k % 2) + 2) % 2 === 0;
    const p = R.P(FA, u, 0);
    const Z = norm([FA.n[0], 0, FA.n[1]]), Y = [0, 1, 0], X = norm(cross(Y, Z));
    const lift = TILE.base + (pan ? 0.004 : TILE.coverLift + 0.008) + TILE.stack;
    const t = 0.82 + rnd() * 0.22;
    const clips = o.clips ? o.clips(u) : null;
    ts.add(pan ? 'crownPan' + kind : 'crownCov' + kind, madd(p, Y, lift), X, Y, Z, o.dbg ? [1.6, 0.15, 0.15] : [t, t, t], [half + k * half, 7.0 + rnd() * 2], 1, clips);
  }
}

// ------------------------------------------------------------------ rafters (椽 + 飞椽, 摔网椽 fans)
function rafterProfile(w, h) { const x = w / 2, y = h / 2; return { pts: [[x, y], [-x, y], [-x, -y * 0.15], [-x * 0.45, -y], [x * 0.45, -y], [x, -y * 0.15]], closed: true }; }
/**
 * o: { pitch, w, h, flyLen, back, flyH, round, M (margins for rafter ends), anchor, fans (override) }
 * Rafter tips are spaced along the eave (3D arc); in a corner fan they radiate toward F.fans[].focus and stop
 * against the 老戗 side (mitred) or against their neighbour.
 */
export function buildRafters(mb, R, F, rnd, o = {}) {
  const pitch = o.pitch ?? 0.24, w = o.w ?? 0.06, h = o.h ?? 0.055;
  const M = o.M || { hip: 0.07, valley: 0.045, end: 0.0 };
  const lines = [];
  if (F.eave && !F.noEave) {
    const tab = eaveTable(R, F);
    const a0 = tab.arcOf(o.anchor ?? F.eave.rafterAnchor ?? (F.eave.anchor ?? 0));
    const k0 = Math.ceil((0.03 - a0) / pitch), k1 = Math.floor((tab.total - 0.03 - a0) / pitch);
    for (let k = k0; k <= k1; k++) {
      // r4: hand-set rafters - spacing off by up to +-7 mm, the straight ones a hair out of square (+-0.5 deg)
      const hj = (s) => { const x = Math.sin((k + F.eave.u0 * 7.1) * 12.9898 + s * 78.233) * 43758.5453; return x - Math.floor(x) - 0.5; };
      const u = tab.at(a0 + k * pitch + hj(1) * 0.014);
      let d = [hj(2) * 0.018, -1], fan = null;
      d = [d[0] / Math.hypot(d[0], 1), -1 / Math.hypot(d[0], 1)];
      for (const fn of F.fans || []) {
        if (u * fn.side > fn.uFan0) { const dv = [fn.focus[0] - u, fn.focus[1] - F.ve(u)]; const l = Math.hypot(dv[0], dv[1]); d = [dv[0] / l, dv[1] / l]; fan = fn; }
      }
      lines.push({ E: [u, F.ve(u)], d, fan, eave: true });
    }
    // 摔网椽: every fan rafter aims at its OWN point on the hip line, spread from near the 老戗 foot (innermost
    // rafter) out toward the corner (hip-most rafter), so the tails land side by side on the 老戗's side face and
    // are cut on it, instead of converging on one focus and stopping against each other in mid-air.
    for (const fn of F.fans || []) {
      const fl = lines.filter((l) => l.fan === fn).sort((a, b) => (b.E[0] - a.E[0]) * fn.side);   // hip-most first
      const uT = fn.side > 0 ? F.eave.u1 : F.eave.u0;
      const tip = fn.tip || [uT, F.ve(uT)];
      const Hd = [tip[0] - fn.focus[0], tip[1] - fn.focus[1]];
      const kHi = o.fanHi ?? 0.6, kLo = o.fanLo ?? 0.05;
      for (let i = 0; i < fl.length; i++) {
        const k = fl.length > 1 ? lerp(kHi, kLo, i / (fl.length - 1)) : kLo;
        const Tg = [fn.focus[0] + Hd[0] * k, fn.focus[1] + Hd[1] * k];
        const dv = [Tg[0] - fl[i].E[0], Tg[1] - fl[i].E[1]], l = Math.hypot(dv[0], dv[1]) || 1;
        fl[i].d = [dv[0] / l, dv[1] / l];
      }
    }
  } else {
    // no eave (overhang strips, crown-only parts): rafters on a u grid from the lower boundary up
    const a0 = o.anchor ?? (F.eave?.anchor ?? 0);
    for (let u = a0 + Math.ceil((F.uMin - a0) / pitch) * pitch; u <= F.uMax + 1e-6; u += pitch) {
      const c = F.clip(u, {}); if (!c) continue;
      lines.push({ E: [u, c[1]], d: [0, -1], eave: false });
    }
  }
  // valley jack rafters: grid positions whose line never reaches the eave (inside corner of a bend) run from the
  // 斜沟梁 up to the crown
  if (F.eave && !F.noEave && o.valleyJacks !== false && (F.lines || []).some((L) => L.kind === 'valley')) {
    const a0 = o.anchor ?? F.eave.rafterAnchor ?? (F.eave.anchor ?? 0);
    for (let u = a0 + Math.ceil((F.uMin - a0) / pitch) * pitch; u <= F.uMax + 1e-6; u += pitch) {
      const c = F.clip(u, M);
      if (!c || c[1] > F.ve(u) - 0.06 || c[1] - c[0] < 0.1) continue;
      if (lines.some((l) => Math.abs(l.E[0] - u) < pitch * 0.4)) continue;
      lines.push({ E: [u, c[1] - 0.002], d: [0, -1], eave: false, jack: true });
    }
  }
  // march each line inward to its end
  for (const Ln of lines) {
    let s = 0; const step = 0.02;
    const at = (ss) => [Ln.E[0] + Ln.d[0] * ss, Ln.E[1] + Ln.d[1] * ss];
    for (let i = 0; i < 600; i++) {
      const q = at(s + step);
      if (q[1] < (F.vMin ?? 0) - 1e-6 || !inside(F, q[0], q[1], M)) break;
      s += step;
    }
    // refine
    let lo = s, hi = s + step;
    for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2, q = at(m); if (q[1] >= (F.vMin ?? 0) - 1e-6 && inside(F, q[0], q[1], M)) lo = m; else hi = m; }
    Ln.s1 = lo;
    const qe = at(lo);
    Ln.atCrown = qe[1] <= (F.vMin ?? 0) + 0.01;
  }
  // (摔网椽 tails land on the 老戗 side: see the fan targets above; no rafter stops against its neighbour)
  const out = [];
  for (const Ln of lines) {
    if (Ln.s1 < 0.08) continue;
    const Q = [Ln.E[0] + Ln.d[0] * Ln.s1, Ln.E[1] + Ln.d[1] * Ln.s1];
    let cut = null;
    if (!Ln.atCrown && !Ln.byNeighbour) {
      const pw = planOf(F, Q[0], Q[1]);
      const nl = nearestLine(F, pw[0], pw[1]);
      if (nl && nl.d < 0.25) cut = linePlane(nl.line, M[nl.line.kind] || 0);
    }
    let cutS = null;
    if (Ln.jack) { const pw = planOf(F, Ln.E[0], Ln.E[1]); const nl = nearestLine(F, pw[0], pw[1]); if (nl && nl.d < 0.25) cutS = linePlane(nl.line, M[nl.line.kind] || 0); }
    rafterAlong(mb, R, F, Ln.E, Q, Ln.eave, rnd, { w, h, flyLen: o.flyLen ?? 0.6, back: o.back ?? 0.2, fh: o.flyH ?? 0.05, wzT: o.wzT ?? 0.014, rampEnd: o.rampEnd, round: o.round, step: o.step, flySegs: o.flySegs, cut, cutS, fanK: Ln.fan ? 1 : 0 });
    out.push({ E: Ln.E, Q, eave: Ln.eave, fan: !!Ln.fan });
  }
  return out;
}

/** r5: share of the 飞椽 + lower-望砖 drop at distance s from the eave: 1 up to the 出檐椽 tip (s <= back), then linear
 *  to 0 at rampEnd (default flyLen + 0.05). Used by the eave rafters AND the lower 望砖 band, so they stay in contact. */
export function eaveRamp(o) {
  const back = o.back ?? 0.2, end = Math.max(back + 0.1, o.rampEnd ?? ((o.flyLen ?? 0.6) + 0.05));
  return (s) => 1 - clamp((s - back) / (end - back), 0, 1);
}
function rafterAlong(mb, R, F, E, Q, atEave, rnd, o) {
  const L = Math.hypot(Q[0] - E[0], Q[1] - E[1]);
  if (L < 0.05) return;
  const ts = new Set([0, 1]);
  const nU = Math.max(1, Math.ceil(L / (o.step ?? 0.3)));
  for (let i = 1; i < nU; i++) ts.add(i / nU);
  for (const s of [0.06, 0.14, 0.24, 0.36, 0.5, 0.7]) if (s < L * 0.9) ts.add(s / L);
  if (Math.min(E[1], Q[1]) < 0.4 && Math.abs(Q[1] - E[1]) > 1e-3) for (const v of [0.36, 0.28, 0.2, 0.13, 0.07, 0.03]) { const t = (E[1] - v) / (E[1] - Q[1]); if (t > 0 && t < 1) ts.add(t); }
  const tList = [...ts].sort((x, y) => x - y);
  const n = tList.length - 1;
  const tone = 0.86 + rnd() * 0.22;
  const pts = [], ups = [], sArr = [];
  for (let i = 0; i <= n; i++) {
    const t = tList[i], u = lerp(E[0], Q[0], t), v = lerp(E[1], Q[1], t);
    sArr.push(t * L); pts.push([u, v]); ups.push(R.normal(F, u, v));
  }
  // r5 detail#8: the 出檐椽 drop under the 飞椽 + lower 望砖 now ramps LINEARLY from the rafter tip (s = back) to rampEnd
  // (just short of the eave purlin): a straight member. The old 17 cm smoothstep put a visible kink in every eave
  // rafter (the "bent planks" seen from below).
  const ramp = (s) => (atEave ? eaveRamp(o)(s) : 0);
  const sStart = atEave ? o.back : 0;
  const main = [], mainUp = [];
  if (atEave) {
    const t = o.back / L, u = lerp(E[0], Q[0], t), v = lerp(E[1], Q[1], t), nn = R.normal(F, u, v);
    const top = madd(R.P(F, u, v), nn, -0.003 - (o.fh + o.wzT) * ramp(o.back));
    main.push(madd(top, nn, -o.h / 2)); mainUp.push(nn);
  }
  for (let i = 0; i <= n; i++) {
    if (sArr[i] <= sStart + 1e-4) continue;
    const [u, v] = pts[i], nn = ups[i];
    const top = madd(R.P(F, u, v), nn, -0.003 - (o.fh + o.wzT) * ramp(sArr[i]));
    main.push(madd(top, nn, -o.h / 2)); mainUp.push(nn);
  }
  mb.setTint(tone * 0.97, tone * 0.95, tone * 0.93);
  if (main.length >= 2) {
    const fr = makeFrames(main, (i) => mainUp[i]);
    sweep(mb, fr, o.round ? rafterProfile(o.w, o.h) : rectProfile(o.w, o.h, 0.004), { u0: rnd() * 3, caps: [true, true], cut0: o.cutS || undefined, cut1: o.cut || undefined });
  }
  if (!atEave) return;
  // 飞椽: square flying rafter on top near the eave, tapering tail
  const fl = [], flUp = [], scl = [];
  const m = o.flySegs ?? 4;
  const fLen = Math.min(o.flyLen, L * 0.9);
  for (let i = 0; i <= m; i++) {
    const s = (i / m) * fLen;
    const t = s / L, u = lerp(E[0], Q[0], t), v = lerp(E[1], Q[1], t);
    const nn = R.normal(F, u, v);
    // the tail never pokes through the lower 望砖: its depth is capped by the gap between the two layers
    const gap = 0.003 + (o.fh + o.wzT) * ramp(s) - 0.004;
    const taper = Math.max(0.08, Math.min(1 - smooth(fLen * 0.5, fLen, s) * 0.85, gap / o.fh));
    const top = madd(R.P(F, u, v), nn, -0.002);
    fl.push(madd(top, nn, -o.fh * taper / 2)); flUp.push(nn); scl.push(taper);
  }
  mb.setTint(tone * 0.92, tone * 0.9, tone * 0.88);
  sweep(mb, makeFrames(fl, (i) => flUp[i]), rectProfile(o.w * 0.92, o.fh, 0.003), { u0: rnd() * 3, scale: (i) => [1, scl[i]], caps: [true, false] });
}

// ------------------------------------------------------------------ eave fascia (连檐 + 瓦口板)
/** o: { height, th, mbTop (瓦口 band builder), cut0, cut1 (planes), step } */
export function buildFascia(mb, R, F, o = {}) {
  const E = F.eave; if (!E || F.noEave) return;
  const n = Math.max(2, Math.ceil((E.u1 - E.u0) / (o.step ?? 0.1)));
  const hgt = o.height ?? 0.075, th = o.th ?? 0.04;
  const pts = [], ups = [], topPts = [];
  for (let i = 0; i <= n; i++) {
    const u = lerp(E.u0, E.u1, i / n), v = F.ve(u);
    const nn = R.normal(F, u, v);
    // board hangs from the rafter-top line at the eave, centred th/2 inside
    const base = R.P(F, u, v, 0);
    const out = norm([F.n[0], 0, F.n[1]]);
    // 连檐 nailed across the 飞椽 ends (fully outside them), 瓦口板 on top flush with its face up to the pan bottoms
    pts.push(add(madd(base, out, th / 2 + 0.002), [0, -hgt / 2 + 0.014, 0]));
    ups.push(nn);
    topPts.push(add(madd(base, out, th - 0.011), [0, (0.012 + TILE.base - 0.004) / 2, 0]));
  }
  const vert = (i, p, t) => { const u = sub([0, 1, 0], mul(t, t[1])); return norm(u); };
  void ups;
  sweep(mb, makeFrames(pts, vert), rectProfile(th, hgt, 0.006), { u0: 0, cut0: o.cut0, cut1: o.cut1 });
  if (o.mbTop) sweep(o.mbTop, makeFrames(topPts, vert), rectProfile(0.022, TILE.base - 0.016, 0.003), { u0: 0, cut0: o.cut0, cut1: o.cut1 });
}

// ------------------------------------------------------------------ two-layer eave (出檐椽 + 飞椽)
/**
 * Suzhou eave in two layers: the lower 望砖 lies on the 出檐椽 from their tips (dist = back from the eave) up the
 * slope until the 飞椽 tails end; the 飞椽 (top = upper 望砖 = the roof reference surface) sit on that lower
 * 望砖, so their tapered tails are hidden between the two layers and only the projecting part shows. The step at the
 * 出檐椽 tips is closed by the 里口木 board. dist = ve(u) - v, the same measure as the rafters' drop ramp.
 * o: { back, flyLen, fh, wzT, colStep }
 */
export function buildEaveBand(mbWz, mbBoard, R, F, o = {}) {
  if (!F.eave || F.noEave) return;
  const reg = F.regions ? F.regions[F.regions.length - 1] : F.region;
  if (!reg) return;
  const back = o.back ?? 0.2, flyLen = o.flyLen ?? 0.6, fh = o.fh ?? 0.05, wzT = o.wzT ?? 0.014;
  const ramp = eaveRamp({ back, flyLen, rampEnd: o.rampEnd });
  const drop = (s) => 0.003 + (fh + wzT) * ramp(s);
  const rEnd = Math.max(back + 0.1, o.rampEnd ?? flyLen + 0.05);
  const dl = [back]; for (let i = 1; i <= 8; i++) dl.push(lerp(back, rEnd + 0.012, i / 8));
  const N0 = 24; let Lb = 0;
  for (let i = 0; i < N0; i++) { const a = reg.bot(i / N0), b = reg.bot((i + 1) / N0); Lb += Math.hypot(b[0] - a[0], b[1] - a[1]); }
  const ns = Math.max(2, Math.ceil(Lb / (o.colStep ?? 0.12)));
  const grid = [];
  for (let i = 0; i <= ns; i++) {
    const q = i / ns, Bt = reg.bot(q), Tp = reg.top(q);
    const D = [Tp[0] - Bt[0], Tp[1] - Bt[1]], LT = Math.hypot(D[0], D[1]);
    const col = [];
    for (const d of dl) {
      // walk from the eave point toward the top until ve(u) - v reaches d (monotone near the eave)
      let lo = 0, hi = LT;
      const g = (l) => { const u = Bt[0] + D[0] * l / LT, v = Bt[1] + D[1] * l / LT; return F.ve(u) - v - d; };
      if (LT < 1e-6 || g(hi) < 0) { col.push(null); continue; }
      for (let k = 0; k < 18; k++) { const m = (lo + hi) / 2; if (g(m) < 0) lo = m; else hi = m; }
      const u = Bt[0] + D[0] * hi / LT, v = Bt[1] + D[1] * hi / LT;
      const nn = R.normal(F, u, v), P = R.P(F, u, v);
      col.push({ p: madd(P, nn, -drop(d)), top: madd(P, nn, -0.0015), nn, u, d });
    }
    grid.push(col);
  }
  const ids = grid.map((col) => col.map((c) => (c ? mbWz.vert(c.p, mul(c.nn, -1), c.u, c.d) : null)));
  for (let i = 0; i < ns; i++) for (let j = 0; j < dl.length - 1; j++) {
    const a = ids[i][j], b = ids[i + 1][j], c = ids[i + 1][j + 1], d = ids[i][j + 1];
    if (a !== null && b !== null && c !== null && d !== null) mbWz.quad(a, d, c, b);
  }
  // 里口木: the board face along the 出檐椽 tips, from the lower 望砖 up to the upper layer, facing the eave
  if (mbBoard) {
    for (let i = 0; i < ns; i++) {
      const A = grid[i][0], Bc = grid[i + 1][0];
      if (!A || !Bc) continue;
      const along = sub(Bc.p, A.p);
      let fn = norm(cross(along, A.nn));
      const pe = R.P(F, A.u, F.ve(A.u));
      if (dot(fn, sub(pe, A.p)) < 0) fn = mul(fn, -1);
      const lo = 0.004;
      mbBoard.quad(mbBoard.vert(madd(A.p, A.nn, -lo), fn, 0, 0), mbBoard.vert(madd(Bc.p, Bc.nn, -lo), fn, len(along), 0),
        mbBoard.vert(Bc.top, fn, len(along), 0.06), mbBoard.vert(A.top, fn, 0, 0.06));
    }
  }
}

// ------------------------------------------------------------------ ridge sweep
/** sweep a ridge section along 3D points. o: {w,h, taper:fn(t)->scale, capStart, capEnd, side, profile, round, cut0, cut1} */
export function ridgeSweep(mb, pts, w, h, o = {}) {
  const side = o.side;
  const fr = makeFrames(pts, (i, p, t) => {
    if (side) { let u = cross(side, t); if (u[1] < 0) u = mul(u, -1); return norm(u); }
    let u = sub([0, 1, 0], mul(t, t[1]));
    if (len(u) < 0.2) u = o.altUp || [1, 0, 0];
    return norm(u);
  });
  const prof = o.round ? circleProfile(w / 2, 8) : (o.profile || ridgeProfile(w, h, 4));
  sweep(mb, fr, prof, { caps: [o.capStart ?? true, o.capEnd ?? true], scale: o.taper ? (i, n) => { const s = o.taper(i / (n - 1)); return Array.isArray(s) ? s : [s, s]; } : 1, u0: o.u0 || 0, cut0: o.cut0, cut1: o.cut1 });
}

/** 戗脊 / 垂脊 on a 3D base polyline (on the tile tops): mortar bed, plastered body with 瓦条 fillets and a row of
 *  cap tiles (instanced). o: { side (horizontal across), w, curl (extra points beyond the end, tapered), ts, tone } */
export function tileRidge(B, ts, pts, o = {}) {
  const w = o.w ?? 0.16, side = o.side, hb = o.h ?? 0.12, tipS = o.tipScale ?? 0.2;
  const bed = B.get('ridge'), body = B.get('ridge');
  const base = pts.map((p) => [p[0], p[1] - 0.02, p[2]]);
  // ONE centreline for every layer: bed, body, 瓦条, 盖头灰 and the cover-tile course are all offset from it
  // PERPENDICULAR to the path (in the ridge's vertical plane), so where the ridge rises into the 嫩戗 / 水戗 they
  // stay stacked on the body instead of sliding apart (world-Y offsets did, leaving a floating rail of tiles).
  const all = o.curl ? base.concat(o.curl) : base;
  const nAll = all.length, nBase = base.length;
  const ups = perpUps(all, side);
  const off = (d, n = nAll) => all.slice(0, n).map((p, i) => madd(p, ups[i], d));
  // mortar bed (wide, low) hides cut tile ends
  bed.setTint(0.5);
  const bedTap = (t) => (t > 0.8 ? [lerp(1, 0.3, smooth(0.8, 1, t)), lerp(1, 0.25, smooth(0.8, 1, t))] : [1, 1]);   // runs out under the tiles
  ridgeSweep(bed, off(-0.025, nBase), w + 0.1, 0.07, { side, profile: trapProfile(w + 0.11, w + 0.02, 0.075), capStart: o.capStart ?? false, capEnd: true, cut0: o.cut0, taper: bedTap });
  // body: stacked on-edge tiles plastered over (dark lime), tapering into the 水戗 curl
  const tap = (lo) => (t) => { const i = t * (nAll - 1); if (i < nBase - 1) return 1; const k = (i - nBase + 1) / Math.max(1, nAll - nBase); return lerp(1, lo, Math.pow(k, 0.8)); };
  body.setTint(o.tone ?? 0.9);
  ridgeSweep(body, off(hb * 0.46), w, hb, { side, profile: rectProfile(w, hb, 0.01), taper: tap(tipS), capStart: o.capStart ?? false, cut0: o.cut0 });
  // 瓦条 fillets (thin projecting tile strips) on both faces
  body.setTint(0.42);
  ridgeSweep(body, off(hb * 0.75), w + 0.03, 0.02, { side, profile: rectProfile(w + 0.03, 0.02, 0.004), taper: tap(tipS * 1.1), capStart: o.capStart ?? false, cut0: o.cut0 });
  body.setTint(0.42);
  ridgeSweep(body, off(hb * 0.16), w + 0.024, 0.018, { side, profile: rectProfile(w + 0.024, 0.018, 0.004), taper: tap(tipS * 1.1), capStart: o.capStart ?? false, cut0: o.cut0 });
  // cap: half-round 盖头灰 roll
  body.setTint(0.78);
  ridgeSweep(body, off(hb * 0.98), w * 0.66, 0.05, { side, round: true, taper: tap(tipS * 0.9), capStart: o.capStart ?? false, cut0: o.cut0 });
  if (ts && o.capTiles !== false) {
    // cover tiles laid along the ridge top (overlapping, lower end toward the eave end), from o.tilesTo (default:
    // where the curl begins) back up the ridge; the rising 水戗 itself is plastered, not tiled
    const top = off(hb * 0.98, nBase);
    let acc = 0;
    for (let i = Math.min(nBase - 1, o.tilesTo ?? nBase - 1); i > 0; i--) {
      const a = top[i], b = top[i - 1];
      const seg = len(sub(b, a)); if (seg < 1e-4) continue;
      const Z = norm(sub(a, b));          // pointing toward the end (down the ridge)
      let Y = side ? norm(cross(Z, side)) : [0, 1, 0]; if (dot(Y, ups[i]) < 0) Y = mul(Y, -1);
      const X = norm(cross(Y, Z));
      while (acc < seg) {
        const p = lerp3(a, b, acc / seg);
        const t = 0.8 + (o.rnd ? o.rnd() : 0.5) * 0.2;
        ts.add('ridgeCover', p, X, Y, Z, [t, t, t], [0, 5 + acc]);
        acc += 0.11;
      }
      acc -= seg;
    }
  }
  // 戗头: a modest 灰塑 scroll rolling forward off the 水戗 tip (lime over an iron core, as built in Suzhou)
  if (o.curl && o.curl.length > 1 && o.scroll !== false) {
    const tip = off(hb * 0.46)[nAll - 1], tPrev = off(hb * 0.46)[nAll - 2];
    const tt = norm(sub(tip, tPrev));
    const hz = norm([tt[0], 0, tt[2]]);                    // outward, horizontal
    const sc = o.scroll ?? {};
    const R0 = sc.r ?? 0.055, turns = sc.turns ?? 1.0, r0 = Math.max(0.019, w * tipS * 0.75);
    const C0 = madd(tip, hz, R0);                           // spiral centre ahead of the tip
    const sp = [];
    const nS = 26;
    for (let i = 0; i <= nS; i++) {
      const k = i / nS, ang = Math.PI - k * turns * Math.PI * 2;   // from the tip (behind the centre) over the top
      const r = R0 * (1 - 0.62 * k);
      sp.push(add(C0, [hz[0] * Math.cos(ang) * r, Math.sin(ang) * r, hz[2] * Math.cos(ang) * r]));
    }
    // ang = PI at k = 0 -> C0 - hz*R0 = the tip; decreasing ang rolls up, forward over the top and down (fern head)
    body.setTint(o.tone ?? 0.9);
    ridgeSweep(body, [tPrev, ...sp], r0 * 2, r0 * 2, { side, round: true, taper: (t) => lerp(1, 0.55, t), capStart: false, capEnd: true });
    // small leaf boss on each face where the scroll leaves the blade
    for (const sg of [-1, 1]) {
      const c = madd(madd(tip, side, sg * (w * tipS * 0.5 + 0.004)), hz, 0.012);
      ridgeSweep(body, [madd(c, [0, 1, 0], -0.028), c, madd(madd(c, [0, 1, 0], 0.03), hz, 0.02)], 0.012, 0.012, { side: hz, round: true, taper: (t) => lerp(1, 0.3, t) });
    }
  }
}
/** per-point 'up' of a ridge path: perpendicular to the path in the vertical plane through `side`, kept continuous
 *  along the path (starts pointing up) so a curl that turns past vertical does not flip */
export function perpUps(pts, side) {
  const n = pts.length, out = [];
  let prev = [0, 1, 0];
  for (let i = 0; i < n; i++) {
    const t = norm(sub(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]));
    let u = side ? cross(side, t) : sub([0, 1, 0], mul(t, t[1]));
    if (len(u) < 1e-5) u = prev;
    u = norm(u);
    if (dot(u, prev) < 0) u = mul(u, -1);
    if (i === 0 && u[1] < 0) u = mul(u, -1);
    out.push(u); prev = u;
  }
  return out;
}
export function trapProfile(wb, wt, h) { return { pts: [[wb / 2, -h / 2], [wt / 2, h / 2], [-wt / 2, h / 2], [-wb / 2, -h / 2]], closed: true }; }

/** quadratic / cubic bezier sampling */
export function bez2(a, b, c, n) { const out = []; for (let i = 0; i <= n; i++) { const t = i / n, s = 1 - t; out.push([s * s * a[0] + 2 * s * t * b[0] + t * t * c[0], s * s * a[1] + 2 * s * t * b[1] + t * t * c[1], s * s * a[2] + 2 * s * t * b[2] + t * t * c[2]]); } return out; }
export function bez3(a, b, c, d, n) { const out = []; for (let i = 0; i <= n; i++) { const t = i / n, s = 1 - t; const k0 = s * s * s, k1 = 3 * s * s * t, k2 = 3 * s * t * t, k3 = t * t * t; out.push([0, 1, 2].map((j) => k0 * a[j] + k1 * b[j] + k2 * c[j] + k3 * d[j])); } return out; }
