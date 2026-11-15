// 游廊 — zig-zag covered corridor (曲廊) from the hall's west porch-end door to the water pavilion's NW bay.
// 卷棚 roof: posts on 鼓磴, 廊川 beams with short 童柱 carrying the twin 顶桁, rafters arching over the crown.
// At every bend the two roof segments are clipped at the bisector (mitre) plane: purlins, rafters, 望砖, fascia
// and tile lanes all stop exactly on it. Under the mitre a diagonal 角梁 (outside of the bend) or 斜沟梁 (inside)
// carries the jack rafters; above it the outside corner gets a 戗脊, the inside corner a 斜沟 valley course of
// wide pan tiles. Garden side: 半墙 + 坐槛 + 吴王靠; wall side: 半墙 + 坐槛. The crossing bay is open with steps.
import {
  MB, add, sub, mul, dot, cross, len, norm, lerp3, madd, lerp, clamp, smooth, UP,
  makeFrames, sweep, rectProfile, member, roundMember, lathe, flatPoly, slab, monoCurve, offsetPolyline,
} from './kit.js';
import { Roof, settle, planOf, convexClip, linePlane, buildUnderside, buildBedding, buildLanes, buildCrown, buildRafters, buildFascia, buildEaveBand, ridgeSweep, tileRidge, trapProfile, bez3 } from './roof.js';
import { TileSet, TILE, TILE_TOP } from './tiles.js';
import { column, frieze, guaLuo, bench, benchObstacle, tileFloor, lantern, mossBand, beamPad, pegHeads, P3, lerp2, hash01 } from './parts.js';

const NOSAG = typeof location !== 'undefined' && /[?&]pavnosag/.test(location.search);   // A/B: ?pavnosag
const n2 = (a) => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };
const d2 = (a, b) => a[0] * b[0] + a[1] * b[1];

export function buildCorridor(ctx, root, M, rnd, B, BU, T) {
  const { THREE, layout } = ctx;
  const CR = layout.CORRIDOR, WP = layout.WATER_PAVILION, HALL = layout.HALL;
  const y0 = CR.floorY;                       // 0.30
  const half = 0.8;                           // post line offset
  const postH = CR.height ?? 2.4, yTop = y0 + postH;
  const postR = 0.078;
  const wallX = HALL.center[0] + HALL.colX[0] - HALL.gable.thickness / 2;   // gable outer face (-14.04)
  const platX = HALL.center[0] + HALL.platform.minXr;                      // hall platform edge (-14.45)
  const axis = CR.path.map((p) => p.slice());
  axis[0] = [wallX - 0.005, axis[0][1]];
  const nSeg = axis.length - 1;
  const segs = [];
  for (let j = 0; j < nSeg; j++) {
    const A = axis[j], Bp = axis[j + 1];
    const d = n2([Bp[0] - A[0], Bp[1] - A[1]]), L = Math.hypot(Bp[0] - A[0], Bp[1] - A[1]);
    segs.push({ A, B: Bp, d, L, nL: [d[1], -d[0]] });
  }
  const bis = (j) => n2([segs[j - 1].d[0] + segs[j].d[0], segs[j - 1].d[1] + segs[j].d[1]]);   // mitre plane normal at vertex j
  const turnLeft = (j) => d2(segs[j].d, segs[j - 1].nL) > 0;
  const turnDeg = (j) => Math.acos(clamp(d2(segs[j - 1].d, segs[j].d), -1, 1)) * 180 / Math.PI;
  const kindAt = (j, sd) => { const inner = turnLeft(j) ? 1 : -1; return sd === inner ? 'valley' : 'hip'; };
  const sl = segs[nSeg - 1];
  const endU = (WP.minZ - 0.95) - sl.A[1];             // last post station (u on the last segment, ~1 m short of the platform)
  const roofEndU = endU + 0.3 / Math.max(0.5, sl.d[1]);

  // ------------------------------------------------ stations (frames)
  const offL = offsetPolyline(axis, half), offR = offsetPolyline(axis, -half);
  const stations = [];
  const straight = (j, u) => { const s = segs[j]; const p = [s.A[0] + s.d[0] * u, s.A[1] + s.d[1] * u]; return { p, j, u, kind: 'straight', L: [p[0] + s.nL[0] * half, p[1] + s.nL[1] * half], R: [p[0] - s.nL[0] * half, p[1] - s.nL[1] * half] }; };
  const firstU = (platX - 0.17) - axis[0][0];
  stations.push(straight(0, -firstU));
  for (let j = 0; j < nSeg; j++) {
    const s = segs[j];
    if (j > 0) stations.push({ p: s.A, j, u: 0, kind: 'miter', L: offL[j], R: offR[j] });
    const u0 = j === 0 ? -firstU : 0;
    const uEnd = j === nSeg - 1 ? endU : s.L;
    const span = uEnd - u0;
    const nb = j === 2 ? 1 : span > 3.3 ? 2 : 1;
    for (let k = 1; k < nb; k++) stations.push(straight(j, u0 + (span * k) / nb));
    if (j === nSeg - 1) stations.push(straight(j, uEnd));
  }

  // ------------------------------------------------ levels & roof profile
  const purR = 0.065, purY = yTop + 0.06, purTop = purY + purR, rafH = 0.05;
  const vd = 0.22, ve0 = 1.4;
  const yE = purTop + rafH;
  const f = monoCurve([[0, yE + 0.29 + 0.045], [vd, yE + 0.29], [half, yE], [ve0, yE - 0.6 * 0.5]], 0, -0.46);
  const dingY = yE + 0.29 - rafH - 0.055;
  const fang = [yTop - 0.34, yTop - 0.15], lianji = [yTop - 0.08, yTop - 0.005];
  const crownR = (vd * vd) / (2 * 0.045);

  // ------------------------------------------------ plinth: curbs, floor, steps
  const g = B.get('granite');
  const edgeO = 0.98, edgeI = 0.72;
  const oL = offsetPolyline(axis, edgeO), iL = offsetPolyline(axis, edgeI), oR = offsetPolyline(axis, -edgeO), iR = offsetPolyline(axis, -edgeI);
  const clampStart = (pl) => { const q = pl.map((p) => p.slice()); q[0][0] = platX; return q; };
  const OL = clampStart(oL), IL = clampStart(iL), OR = clampStart(oR), IR = clampStart(iR);
  const curbRun = (outer, inner) => {
    for (let j = 0; j < nSeg; j++) {
      const A = outer[j], Bq = outer[j + 1], Ai = inner[j], Bi = inner[j + 1];
      const L = Math.hypot(Bq[0] - A[0], Bq[1] - A[1]);
      const cnt = Math.max(1, Math.round(L / 1.2));
      for (let k = 0; k < cnt; k++) {
        const t0 = k / cnt + (k ? 0.003 / L : 0), t1 = (k + 1) / cnt - (k < cnt - 1 ? 0.003 / L : 0);
        g.setTint(0.86 + rnd() * 0.18);
        slab(g, [lerp2(A, Bq, t0), lerp2(A, Bq, t1), lerp2(Ai, Bi, t1), lerp2(Ai, Bi, t0)], -0.25, y0 + (rnd() - 0.5) * 0.004, 0.014);
      }
    }
  };
  g.colorFn = (p) => { const k = lerp(0.66, 1, smooth(-0.02, y0 - 0.03, p[1])); return [k * 0.97, k, k * 0.95]; };
  curbRun(OL, IL); curbRun(OR, IR);
  g.colorFn = null;
  for (let j = 0; j < nSeg; j++) {
    const poly = [IL[j], IL[j + 1], IR[j + 1], IR[j]];
    const ang = Math.atan2(segs[j].d[1], segs[j].d[0]);
    tileFloor(B, 'floor', poly, y0 - 0.003, 0.4, ang, rnd, { bedKey: 'granite', bedTint: 0.3, uvInset: 0.016 });
  }
  // moss along the outer curb foot (wall side is shadier → denser)
  for (const [pl, sgn] of [[OL, 1], [OR, -1]]) {
    for (let j = 0; j < nSeg; j++) {
      if (j === 2) continue;                                   // crossing bay: steps, trodden
      const s = segs[j];
      const out = [s.nL[0] * sgn, s.nL[1] * sgn];
      const shady = out[0] < -0.3 || out[1] < -0.3;
      mossBand(B, [pl[j], pl[j + 1]].map((p) => [p[0] + out[0] * 0.02, p[1] + out[1] * 0.02]), (x, z) => layout.groundHeight(x, z) + 0.012, out, rnd, { width: 0.15, density: shady ? 0.7 : 0.4 });
    }
  }
  const walk = new MB();
  for (let j = 0; j < nSeg; j++) flatPoly(walk, [OL[j], OL[j + 1], OR[j + 1], OR[j]], y0, 1);
  {
    const s = segs[2];
    const mid = [s.A[0] + s.d[0] * s.L * 0.5, s.A[1] + s.d[1] * s.L * 0.5];
    for (const side of [1, -1]) {
      const nn = [s.nL[0] * side, s.nL[1] * side];
      const c0 = [mid[0] + nn[0] * edgeO, mid[1] + nn[1] * edgeO];
      const w = 0.62;
      const q = [[c0[0] - s.d[0] * w, c0[1] - s.d[1] * w], [c0[0] + s.d[0] * w, c0[1] + s.d[1] * w],
        [c0[0] + s.d[0] * w + nn[0] * 0.34, c0[1] + s.d[1] * w + nn[1] * 0.34], [c0[0] - s.d[0] * w + nn[0] * 0.34, c0[1] - s.d[1] * w + nn[1] * 0.34]];
      g.setTint(0.92);
      slab(g, q, -0.25, y0 - 0.15, 0.014);
      flatPoly(walk, q, y0 - 0.15, 1);
    }
  }
  ctx.collision.addWalkable(new THREE.Mesh(walk.geometry()));

  // ------------------------------------------------ roof facets (one per segment and side, clipped at the mitres)
  const roof = new Roof();
  const facets = [];
  for (let j = 0; j < nSeg; j++) {
    const s = segs[j];
    for (const sd of [1, -1]) {
      const n = [s.nL[0] * sd, s.nL[1] * sd];
      const lines = [];
      if (j === 0) lines.push({ p0: s.A, nI: s.d, kind: 'end', at: 'start' });
      else lines.push({ p0: s.A, nI: bis(j), kind: kindAt(j, sd), at: 'start', vtx: j });
      if (j === nSeg - 1) lines.push({ p0: [s.A[0] + s.d[0] * roofEndU, s.A[1] + s.d[1] * roofEndU], nI: [-s.d[0], -s.d[1]], kind: 'end', at: 'end' });
      else { const b = bis(j + 1); lines.push({ p0: s.B, nI: [-b[0], -b[1]], kind: kindAt(j + 1, sd), at: 'end', vtx: j + 1 }); }
      const F = { C: s.A, n, t: s.d, f, ve: () => ve0, lines, seg: j, side: sd, uMin: -3, uMax: s.L + 3 };
      convexClip(F);
      // u range of the facet at height-line v (from its start / end constraints)
      const uAt = (v) => {
        let lo = -Infinity, hi = Infinity;
        for (const k of F.cons) { if (Math.abs(k.a) < 1e-9) continue; const u = (k.c - k.b * v) / k.a; if (k.a < 0) lo = Math.max(lo, u); else hi = Math.min(hi, u); }
        return [lo, hi];
      };
      const top = uAt(0), bot = uAt(ve0);
      F.uMin = Math.min(top[0], bot[0]); F.uMax = Math.max(top[1], bot[1]);
      F.region = { top: (q) => [lerp(top[0], top[1], q), 0], bot: (q) => [lerp(bot[0], bot[1], q), ve0] };
      F.eave = { u0: bot[0], u1: bot[1], anchor: s.L / 2 };
      F.uTop = top;
      F.uAt = uAt;
      F.sag = (u, v) => baySag(F, u, v);
      facets.push(roof.addFacet(F));
    }
  }
  // r5 arch#8: the corridor settles PER BAY, between the 廊川 beams that carry all four purlins (7-13 mm per 1.75 m
  // bay), not over a whole run between bends (r4 sagged the skin up to 3.7 cm over straight purlins). The supports
  // are the straight stations (beam across the run) and the mitre lines at the bends; the purlins, the 枋 / 连机 under
  // them and the roof skin all read this one function, so nothing dips into anything. 0 at the mitres (watertight
  // facets) and over the cantilevered ends.
  const stU = segs.map(() => []);
  for (const st of stations) if (st.kind === 'straight') stU[st.j].push(st.u);
  for (const a of stU) a.sort((x, y) => x - y);
  const firstStU = stations[0].u;
  function baySag(F, u, v) {
    const j = F.seg;
    const [lo, hi] = F.uAt(v);
    const S = [];
    S.push(j === 0 ? firstStU : lo);
    for (const x of stU[j]) if (x > S[S.length - 1] + 0.05 && x < (j === nSeg - 1 ? endU + 0.01 : hi - 0.05)) S.push(x);
    if (j !== nSeg - 1) S.push(hi); else if (S[S.length - 1] < endU - 0.05) S.push(endU);
    for (let k = 0; k < S.length - 1; k++) {
      if (u < S[k] || u > S[k + 1]) continue;
      const L = S[k + 1] - S[k], t = (u - S[k]) / L;
      const A = (0.007 + 0.006 * hash01(j * 7.7 + k * 1.3 + 0.7, 3.3)) * Math.min(L, 2.4) / 1.75;   // per bay, same at every v
      return NOSAG ? 0 : A * 4 * t * (1 - t);
    }
    return 0;
  }
  /** settled drop of the line at lateral offset `off` (+ = L side) of segment j at axis station u */
  const sagLine = (j, off, u) => baySag(facets[j * 2 + (off >= 0 ? 0 : 1)], u, Math.abs(off));

  // ------------------------------------------------ posts, purlins (mitred), beams, 童柱, 顶桁
  for (const st of stations) for (const p of [st.L, st.R]) {
    column(B, p[0], p[1], y0, postH, rnd, { r0: postR, r1: postR * 0.92, drumR: 0.125, drumH: 0.12, plinthSize: 0.3, seg: 20, drumSeg: 40, plinthSeg: 32 });
    ctx.collision.addCylinder(p[0], p[1], postR + 0.02, y0, yTop);
  }
  const fr = BU.get('frame');
  // plan polyline at lateral offset `off`, from the wall to the roof end
  const lineAt = (off) => {
    const pl = offsetPolyline(axis, off).map((p) => p.slice());
    const s0 = segs[0];
    pl[0] = [s0.A[0] + s0.nL[0] * off, s0.A[1] + s0.nL[1] * off];
    pl[pl.length - 1] = [sl.A[0] + sl.d[0] * roofEndU + sl.nL[0] * off, sl.A[1] + sl.d[1] * roofEndU + sl.nL[1] * off];
    return pl;
  };
  const mitre = (j, p) => ({ p: [p[0], 0, p[1]], n: [bis(j)[0], 0, bis(j)[1]] });
  const purlinRun = (off, y, r) => {
    const pl = lineAt(off);
    for (let j = 0; j < pl.length - 1; j++) {
      fr.setTint(0.88 + rnd() * 0.12);
      const o = { seg: 12, u0: rnd() * 4, caps: [true, true] };
      if (j > 0) o.cut0 = mitre(j, pl[j]);
      if (j < pl.length - 2) o.cut1 = mitre(j + 1, pl[j + 1]);
      const a = P3(pl[j], y), b = P3(pl[j + 1], y);
      const dd = norm(sub(b, a));
      const a2 = j > 0 ? madd(a, dd, -0.2) : a, b2 = j < pl.length - 2 ? madd(b, dd, 0.2) : b;
      const sj = segs[j], ua = (a2[0] - sj.A[0]) * sj.d[0] + (a2[2] - sj.A[1]) * sj.d[1], ub = (b2[0] - sj.A[0]) * sj.d[0] + (b2[2] - sj.A[1]) * sj.d[1];
      o.sag = (t) => sagLine(j, off, lerp(ua, ub, t));
      o.segs = Math.max(12, Math.ceil(Math.abs(ub - ua) / 0.15));
      roundMember(fr, a2, b2, r, r, o);
    }
  };
  purlinRun(half, purY, purR); purlinRun(-half, purY, purR);
  purlinRun(vd, dingY, 0.055); purlinRun(-vd, dingY, 0.055);
  const beamTopY = purY;
  for (const st of stations) {
    const a = P3(st.L, 0), b = P3(st.R, 0), Lb = len(sub(b, a));
    const pts = []; for (let i = 0; i <= 6; i++) { const t = i / 6; const p = lerp3(a, b, t); pts.push([p[0], beamTopY - 0.09 + 0.03 * Math.sin(Math.PI * t), p[2]]); }
    fr.setTint(0.9 + rnd() * 0.1);
    sweep(fr, makeFrames(pts, UP), rectProfile(0.1, 0.18, 0.014), { u0: rnd() * 3 });
    const dd = norm(sub(b, a));
    for (const t of [0.5 - vd / (2 * half), 0.5 + vd / (2 * half)]) {
      const p = lerp3(a, b, t);
      const yb = beamTopY + 0.03 * Math.sin(Math.PI * t);
      roundMember(fr, [p[0], yb - 0.01, p[2]], [p[0], dingY - 0.055 - 0.075, p[2]], 0.045, 0.042, { seg: 10, up: [1, 0, 0] });
      lathe(fr, [p[0], dingY - 0.055 - 0.085, p[2]], [[0.045, 0], [0.05, 0.03], [0.07, 0.055], [0.072, 0.085], [0, 0.086]], 4, { a0: Math.atan2(dd[2], dd[0]) + Math.PI / 4 });
    }
    // 梁垫 + 蒲鞋头 under both ends of the 廊川 where it enters the posts
    const dIn = [dd[0], dd[2]];
    beamPad(fr, st.L, dIn, beamTopY - 0.18, rnd, { colR: postR, w: 0.07, len: 0.24, h: 0.055 });
    beamPad(fr, st.R, [-dIn[0], -dIn[1]], beamTopY - 0.18, rnd, { colR: postR, w: 0.07, len: 0.24, h: 0.055 });
    // r5 arch#4: webs only in TWO high, dark, rarely seen angles on the back (north, R) side of the first run - the
    // mid-span post and the outside corner of the right-angle bend (r4 had them at ~40 % of all post angles)
    const webHere = (st.kind === 'straight' && st.j === 0 && st.u > -firstU + 0.5) || (st.kind === 'miter' && st.j === 1);
    if (M.webs && webHere) for (const [q, sg, hs] of [[st.R, -1, 7.9]]) {
      const di = [dIn[0] * sg, dIn[1] * sg];
      M.webs.add([q[0] + di[0] * (postR + 0.003), beamTopY - 0.18 - 0.05, q[1] + di[1] * (postR + 0.003)], [0.04 * di[0], -1, 0.04 * di[1]], [di[0], -0.06, di[1]], 0.28 + 0.1 * hash01(q[1], hs), 0.36, { billow: 0.02 });
    }
    void Lb;
  }
  // ties, 连机, 挂落 along each side between consecutive posts; walls / benches
  const benchRecs = [];
  const sideBays = (key) => { const arr = []; for (let i = 0; i < stations.length - 1; i++) arr.push([stations[i][key], stations[i + 1][key], stations[i], stations[i + 1]]); return arr; };
  for (const [key] of [['L'], ['R']]) {
    for (const [p0, p1, s0, s1] of sideBays(key)) {
      const jb = s1.kind === 'miter' ? s1.j - 1 : s1.j, sb = segs[jb], off = key === 'L' ? half : -half;
      const fl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), fdn = [(p1[0] - p0[0]) / fl, (p1[1] - p0[1]) / fl];
      const uOf = (x) => (p0[0] + fdn[0] * x - sb.A[0]) * sb.d[0] + (p0[1] + fdn[1] * x - sb.A[1]) * sb.d[1];
      frieze(B, p0, p1, rnd, { fang, lianji, fangW: 0.08, trim: 0.04, lianjiW: 0.045, sag: (x) => sagLine(jb, off, uOf(x)) });
      {   // 销 heads where the 枋 tenons pass through the posts
        const dl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), dn = [(p1[0] - p0[0]) / dl, (p1[1] - p0[1]) / dl], nn = [-dn[1], dn[0]];
        for (const [q, sg] of [[p0, 1], [p1, -1]]) pegHeads(B.get('frame'), [q[0] + dn[0] * sg * (postR + 0.045), q[1] + dn[1] * sg * (postR + 0.045)], (fang[0] + fang[1]) / 2, nn, 0.04, rnd);
      }
      guaLuo(B, p0, p1, fang[0], rnd, { colR: postR - 0.005, cell: 0.032, row: 0.028 });     // low posts: a shallower grid
      const crossing = s0.kind === 'miter' && s0.j === 2;
      if (crossing) continue;
      const dx = p1[0] - p0[0], dz = p1[1] - p0[1], l = Math.hypot(dx, dz);
      let on = [dz / l, -dx / l];
      const mid = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2], ax = [(s0.p[0] + s1.p[0]) / 2, (s0.p[1] + s1.p[1]) / 2];
      if (d2(on, [mid[0] - ax[0], mid[1] - ax[1]]) < 0) on = [-on[0], -on[1]];
      benchRecs.push(bench(B, p0, p1, on, rnd, { colR: postR, floorY: y0, seatY: y0 + 0.46, base: 'plaster', seatOff: 0.0, seatW: 0.26, wallT: 0.2, back: key === 'L', balusterGap: 0.1 }));
    }
  }
  for (const r of benchRecs) benchObstacle(ctx, r);

  const ts = new TileSet('corridor');
  const crownKey = T.crown(crownR);
  for (const F of facets) {
    const drips = buildLanes(ts, roof, F, rnd, T, { M: { hip: 0.12, valley: 0.07, end: 0.1 }, vTop: 0.15, green: 0.16, cornerTiles: F.seg > 0 && F.lines[0].kind === 'hip' ? [0] : [], endIn: { end: 0.0 }, dbg: ctx.params?.get?.('pavdbg') === '2' });
    if (drips.length > 1) ctx.addEaveLine(drips, { rate: 1, source: 'corridor' });
    buildBedding(B.get('ridge'), roof, F);
    buildUnderside(BU.get('wz'), roof, F, { rowStep: 0.1, crownDense: true });
    buildRafters(BU.get('rafter'), roof, F, rnd, { pitch: 0.24, w: 0.05, h: rafH, flyLen: 0.45, back: 0.16, flyH: 0.04, rampEnd: 0.55, round: false, flySegs: 4, M: { hip: 0.045, valley: 0.045, end: 0.03 } });
    buildEaveBand(BU.get('wz'), BU.get('frame'), roof, F, { back: 0.16, flyLen: 0.45, fh: 0.04, rampEnd: 0.55 });
    buildFascia(B.get('rafter'), roof, F, { height: 0.065, mbTop: B.get('rafter'), cut0: linePlane(F.lines[0]), cut1: linePlane(F.lines[1]) });
    if (F.side === 1) {
      // 黄瓜环 along the crown: at every bend both legs run on past the mitre and are cut ON the bisector plane
      // (sliding along the roll, so the cut end keeps the crown section): the two legs' rolls meet in a closed
      // mitre (an L at the right-angle turn) whose seam the 竖带 / 盖头灰 bead below covers. No saddle, no gaps.
      const g0 = F.seg > 0 ? -0.16 : 0.06, g1 = F.seg < nSeg - 1 ? -0.16 : 0.06;
      const clips = (u) => {
        const out = [];
        for (const Ln of F.lines) {
          if (Ln.kind === 'end') continue;
          const p = planOf(F, u, 0), dd = (p[0] - Ln.p0[0]) * Ln.nI[0] + (p[1] - Ln.p0[1]) * Ln.nI[1];
          if (dd < 0.4) out.push({ p: [Ln.p0[0], 0, Ln.p0[1]], n: [Ln.nI[0], 0, Ln.nI[1]], ax: 'x' });
        }
        return out;
      };
      buildCrown(ts, roof, F, rnd, crownKey, { u0: F.uTop[0] + g0, u1: F.uTop[1] - g1, clips, dbg: ctx.params?.get?.('pavdbg') === '1' });
    }
  }
  B.get('ridge').setTint(1);

  // ------------------------------------------------ bends: diagonal 角梁 / 斜沟梁, 戗脊 (outside), 斜沟 (inside)
  const rg = B.get('ridge');
  for (let j = 1; j < nSeg; j++) {
    const b = bis(j), K = axis[j];
    const deg = turnDeg(j);
    for (const sd of [1, -1]) {
      const F = facets[j * 2 + (sd === 1 ? 0 : 1)];          // segment j, this side
      const kind = kindAt(j, sd);
      const m = [-b[1], b[0]];
      const dir = d2(m, F.n) > 0 ? m : [-m[0], -m[1]];        // along the mitre, outward on this side
      const sc = 1 / Math.max(0.2, d2(dir, F.n));             // plan distance along the mitre per unit v
      const at = (v) => [K[0] + dir[0] * v * sc, K[1] + dir[1] * v * sc];
      const Hm = (v) => { const p = at(v); return roof.Pw(F, p[0], p[1])[1]; };
      // diagonal member under the mitre, from the 顶桁 junction to the eave corner
      const v0 = vd - 0.03, v1 = ve0 - 0.02;
      const mpts = []; for (let i = 0; i <= 10; i++) { const v = lerp(v0, v1, i / 10), p = at(v); mpts.push([p[0], Hm(v) - 0.004 - 0.055, p[1]]); }
      fr.setTint(0.84);
      sweep(fr, makeFrames(mpts, UP), rectProfile(0.08, 0.11, 0.01), { u0: rnd() * 2 });
      if (kind === 'hip') {
        // 竖带 along the mitre, one straight run in plan from the inside edge of the crown, over the mitred 黄瓜环
        // (its 盖头灰 covers their seam) and down the outside hip. Built like the hall ridge but low: a lime body
        // sitting IN the tile field (its foot between the pan rims and the cover crests, the bed hiding the cut tile
        // ends), 瓦条 fillets and a 盖头灰 roll. At the right-angle turn it ends in a short rising 水戗 curl past the
        // eave corner; at shallow bends it simply tapers out over the eave tiles.
        const sharp = deg > 45;
        const vS = -0.2, vE = ve0 + 0.02;
        const nP = Math.max(16, Math.ceil(((vE - vS) * sc) / 0.04));
        const pts = [];
        // the inside end emerges from the 黄瓜环 (its foot starts 9 cm low, under the crown tiles), no end cap shows
        for (let i = 0; i <= nP; i++) { const v = lerp(vS, vE, i / nP), p = at(v); pts.push([p[0], f(Math.abs(v)) + 0.105 - 0.09 * (1 - smooth(vS, vS + 0.24, v)), p[1]]); }
        let curl = [];
        if (sharp) {
          const pe = pts[pts.length - 1], pd = norm(sub(pe, pts[pts.length - 2]));
          const hz = norm([dir[0], 0, dir[1]]);
          curl = bez3(pe, madd(pe, pd, 0.07), add(pe, [hz[0] * 0.19, 0.035, hz[2] * 0.19]), add(pe, [hz[0] * 0.27, 0.15, hz[2] * 0.27]), 8).slice(1);
        }
        const bedFrom = Math.ceil(((0.12 - vS) / (vE - vS)) * nP);     // the bed lies only on the lane tiles
        bendRidge(B, pts, curl, { side: norm([-dir[1], 0, dir[0]]), w: sharp ? 0.12 : 0.1, h: sharp ? 0.1 : 0.075, tip: sharp ? 0.28 : 0.62, bedFrom });
      } else {
        // 斜沟: a channel of wide pan tiles laid down the valley, the lane tiles of both slopes overhang into it
        // lime bedding under the channel (fills the V between the two slopes' cut lane ends: nothing to see through)
        {
          // r5 detail#8: the bed is draped on BOTH slopes (max of the two facet surfaces): the old swept trapezoid had a
          // flat section, so its wings dipped 1-2 cm below the 望砖 where the slopes rise away from the valley line
          // (the black wedge shards under the inside corner of the bend, seen from the corridor)
          const Fo = facets[(j - 1) * 2 + (sd === 1 ? 0 : 1)];
          const pd = [-dir[1], dir[0]];
          const surf = (q) => Math.max(roof.Pw(F, q[0], q[1])[1], roof.Pw(Fo, q[0], q[1])[1]);
          const offs = [-0.21, -0.15, -0.08, 0, 0.08, 0.15, 0.21];
          const lift = (o, v) => { const c = 1 - smooth(0.06, 0.21, Math.abs(o)); return 0.01 + (TILE.base - 0.022 + 0.07 * (1 - smooth(0.24, 0.46, v))) * c + 0.028 * (1 - c); };
          const nV = 24, top = [], bot = [];
          rg.setTint(0.52);
          for (let i = 0; i <= nV; i++) {
            const v = lerp(0.06, ve0 + 0.03, i / nV), p = at(v);
            const rt = [], rb = [];
            for (const o of offs) {
              const q = [p[0] + pd[0] * o, p[1] + pd[1] * o], y = surf(q);
              rt.push(rg.vert([q[0], y + lift(o, v), q[1]], [0, 1, 0], q[0], q[1]));
              rb.push(rg.vert([q[0], y + 0.004, q[1]], [0, -1, 0], q[0], q[1]));
            }
            top.push(rt); bot.push(rb);
          }
          for (let i = 0; i < nV; i++) for (let k = 0; k < offs.length - 1; k++) {
            rg.quad(top[i][k], top[i][k + 1], top[i + 1][k + 1], top[i + 1][k]);
            rg.quad(bot[i][k], bot[i + 1][k], bot[i + 1][k + 1], bot[i][k + 1]);
          }
        }
        let v = ve0 + 0.04;
        let first = true;
        while (v > 0.4) {                     // a tile spans ~0.22 in v: the top one ends just under the 黄瓜环 edge (|v| < 0.21)
          const p = at(v), pu = at(v - 0.05);
          const P0 = [p[0], Hm(v), p[1]], P1 = [pu[0], Hm(v - 0.05), pu[1]];
          const Z = norm(sub(P0, P1));
          const nA = roof.normal(F, ...localOfF(F, p)), Fo = facets[(j - 1) * 2 + (sd === 1 ? 0 : 1)];
          const nB = roof.normal(Fo, ...localOfF(Fo, p));
          let Y = norm(add(nA, nB)); Y = norm(sub(Y, mul(Z, dot(Y, Z))));
          const X = norm(cross(Y, Z));
          const t = 0.72 + rnd() * 0.2;
          ts.add('valley', madd(P0, Y, TILE.base + 0.006), X, Y, Z, ctx.params?.get?.('pavdbg') === '2' ? [1.5, 1.4, 0.1] : [t, t * 0.98, t * 0.95], [0.12, 30 + v]);
          first = false;
          // advance by the exposed length measured in 3D
          let dv = 0.02, acc = 0, pv = P0;
          while (acc < 0.13 && v - dv > 0) { const q = at(v - dv); const Q = [q[0], Hm(v - dv), q[1]]; acc += len(sub(Q, pv)); pv = Q; dv += 0.02; }
          v -= dv;
        }
      }
    }
  }
  // free end (water pavilion side): 博风板 + edge roll of cover tiles; hall end: mortar flashing against the gable
  {
    const ends = [{ s: sl, u: roofEndU, out: sl.d, flashing: false }, { s: segs[0], u: 0.0, out: [-segs[0].d[0], -segs[0].d[1]], flashing: true }];
    for (const e of ends) {
      const pts = [], pts2 = [];
      for (let i = 0; i <= 18; i++) {
        const v = lerp(-ve0 - 0.04, ve0 + 0.04, i / 18);
        const p = [e.s.A[0] + e.s.d[0] * e.u + e.s.nL[0] * v, e.s.A[1] + e.s.d[1] * e.u + e.s.nL[1] * v];
        pts.push([p[0], f(Math.abs(v)) + TILE_TOP - 0.02, p[1]]);
        pts2.push([p[0] + e.out[0] * 0.02, f(Math.abs(v)) + 0.06, p[1] + e.out[1] * 0.02]);
      }
      const side = [e.out[0], 0, e.out[1]];
      if (e.flashing) {
        // r5 arch#15: the corridor roof dies into the hall's west gable with a real 泛水 (the r4 white plaster box is
        // gone): a dark lime cove fillet over the cut lane ends, a 披水 above it - a short coping of small tiles on a
        // lime ledge let into the gable plaster, each tile stepping with the roof profile - and the 黄瓜环 crown roll
        // stopped on a small lime 纹头 against the wall
        hallFlashing(B, ts, rnd, e, f, ve0);
      } else {
        const pn = B.get('panel'); pn.setTint(0.78);
        sweep(pn, makeFrames(pts2, (i, p, t) => { let u = cross(side, t); if (u[1] < 0) u = mul(u, -1); return u; }), rectProfile(0.03, 0.22, 0.005), {});
        tileRidge(B, ts, pts.map((p) => [p[0] - e.out[0] * 0.07, p[1] - 0.04, p[2] - e.out[1] * 0.07]), { side, w: 0.1, h: 0.08, rnd, capStart: true, capTiles: true });
      }
    }
  }

  // ------------------------------------------------ lanterns: 2200 K, short reach, at the right-angle turn and the crossing
  const lanternStations = stations.filter((s) => s.kind === 'miter' && (s.j === 1 || s.j === 3));
  for (const st of lanternStations) {
    const hook = [st.p[0], beamTopY - 0.09 + 0.03 - 0.09, st.p[1]];
    // hangs 16 cm on its cord: the candle sits inside the body ~0.1 m below the 挂落 top rail and 0.8 m from the
    // lattice (no clipped streaks on the bars); -40 % intensity, 6 m soft cut-off, the silk carries the visible glow
    const ln = lantern(ctx, M, hook, 0.16, rnd, { name: 'corridor-lantern', radius: 0.13, height: 0.31, intensity: 1.5, distance: 6, tassel: 0.1, glowI: 0.55 });
    root.add(ln.group);
  }
  return { roof, ts };
}

/** a surface swept along rows: rows[i][k] world points (i along the path, k across the section); smooth normals
 *  oriented toward ref(i) */
function gridSurf(mb, rows, ref, uv = (i, k) => [i * 0.05, k * 0.05]) {
  const ni = rows.length, nk = rows[0].length, ids = [];
  for (let i = 0; i < ni; i++) {
    const r = [];
    for (let k = 0; k < nk; k++) {
      const a = rows[Math.max(0, i - 1)][k], b = rows[Math.min(ni - 1, i + 1)][k], c = rows[i][Math.max(0, k - 1)], d = rows[i][Math.min(nk - 1, k + 1)];
      let nn = norm(cross(sub(b, a), sub(d, c)));
      if (dot(nn, ref(i, k)) < 0) nn = mul(nn, -1);
      r.push(mb.vert(rows[i][k], nn, ...uv(i, k)));
    }
    ids.push(r);
  }
  for (let i = 0; i < ni - 1; i++) for (let k = 0; k < nk - 1; k++) mb.quad(ids[i][k], ids[i + 1][k], ids[i + 1][k + 1], ids[i][k + 1]);
}

/** r5 arch#15: 泛水 where the corridor roof meets the hall's west gable (e: the hall end record, f: rafter-top profile) */
function hallFlashing(B, ts, rnd, e, f, ve0) {
  const rg = B.get('ridge');
  const away = [-e.out[0], 0, -e.out[1]];                       // from the wall into the corridor
  const base = (v) => [e.s.A[0] + e.s.d[0] * e.u + e.s.nL[0] * v, e.s.A[1] + e.s.d[1] * e.u + e.s.nL[1] * v];
  const yTile = (v) => f(Math.abs(v)) + TILE.base + TILE.coverLift + 0.03;      // ~ mid tile relief at the wall
  const at = (v, d, h) => { const b = base(v); return [b[0] + away[0] * d, yTile(v) + h, b[1] + away[2] * d]; };
  const vs = []; const vE = ve0 + 0.02;
  for (let i = 0; i <= 36; i++) vs.push(lerp(-vE, vE, i / 36));
  // 泛水灰 cove: from 8 cm up the wall down onto the tiles 11 cm out, sunk into them below
  const cove = [[0.004, 0.08], [0.012, 0.05], [0.028, 0.026], [0.055, 0.008], [0.09, -0.006], [0.135, -0.032], [0.11, -0.07], [0.004, -0.07]];
  rg.setTint(0.5);
  // the cove runs back INTO the wall over the last 12 cm before each eave (only its reach shrinks, its height stays):
  // the old run-out shrank both and twisted into a dark pointed flap beside the last drip tile
  const coveK = (v) => smooth(vE - 0.02, vE - 0.14, Math.abs(v));
  gridSurf(rg, vs.map((v) => cove.map(([d, h]) => at(v, 0.004 + (d - 0.004) * coveK(v), h))), () => [away[0], 0.8, away[2]], (i, k) => [vs[i], cove[k][0] * 3]);
  // tile flashing (瓦片泛水 / 披水): a course of small cover tiles set in lime, their upper ends let into the gable
  // plaster ~9 cm above the tiles, lapping down over the cove onto the roof tiles; each follows the local roof slope,
  // so the course steps with the roof profile. It stops short of both eaves (nothing hangs in the air there).
  const sc = 0.7, step = TILE.covW * sc * 0.9;
  const nF = Math.floor((2 * (vE - 0.3)) / step), v0 = -(nF * step) / 2;   // centred, last tile edge >= 0.24 m from the drip line
  for (let i = 0; i <= nF; i++) {
    const v = v0 + i * step;
    const W = at(v, 0.0, 0.07), P = at(v, 0.118, -0.012);           // lip bedded on the cove (no open underside)
    const p0 = at(v - 0.03, 0.06, 0.05), p1 = at(v + 0.03, 0.06, 0.05);
    const Zd = norm(sub(P, W));                                   // out of the wall and down onto the tiles
    let X = norm(sub(p1, p0)); X = norm(sub(X, mul(Zd, dot(X, Zd))));
    let Y = norm(cross(Zd, X)); if (Y[1] < 0) { Y = mul(Y, -1); }
    const Xo = norm(cross(Y, Zd));
    const t = 0.74 + rnd() * 0.16;
    ts.add('cover', P, Xo, Y, Zd, [t, t * 0.99, t * 0.97], [v * 3.1, 11.0], sc);
  }
  // 纹头: the crown roll stops on a small lime scroll boss against the wall
  {
    const yc = f(0) + TILE_TOP - 0.02, b0 = base(0);
    const C0 = [b0[0], yc, b0[1]], C1 = madd(C0, away, 0.085);
    rg.setTint(0.5);
    ridgeSweep(rg, [C0, madd(C0, away, 0.04), C1], 0.15, 0.15, { round: true, side: [e.s.nL[0], 0, e.s.nL[1]], capStart: false, capEnd: true });
    rg.setTint(0.62);
    const C2 = madd(C1, away, 0.012);
    ridgeSweep(rg, [madd(C1, away, -0.01), C2], 0.085, 0.085, { round: true, side: [e.s.nL[0], 0, e.s.nL[1]], capStart: false, capEnd: true });
    // a lime saddle from the boss down both slopes a little way, so the roll end has no gap against the wall
    rg.setTint(0.42);
    const sad = [[0.004, 0.06], [0.03, 0.04], [0.07, 0.0], [0.07, -0.05], [0.004, -0.05]];
    const vv = []; for (let i = 0; i <= 8; i++) vv.push(lerp(-0.26, 0.26, i / 8));
    gridSurf(rg, vv.map((v) => sad.map(([d, h]) => [base(v)[0] + away[0] * d, f(Math.abs(v)) + TILE_TOP - 0.05 + h, base(v)[1] + away[2] * d])), () => [away[0], 1, away[2]]);
  }
}

function localOfF(F, p) { const dx = p[0] - F.C[0], dz = p[1] - F.C[1]; return [dx * F.t[0] + dz * F.t[1], dx * F.n[0] + dz * F.n[1]]; }

/**
 * 竖带 on a corridor bend. pts: foot line (bottom of the lime body) sampled evenly; curl: extra points of the
 * rising tip. Layers: wide low bed (hides cut tile ends), body w x h, two 瓦条 fillets, 盖头灰 roll. The section
 * swells in over the first 0.12 m (it starts on the crown) and tapers to `tip` along the curl.
 */
function bendRidge(B, pts, curl, o) {
  const rg = B.get('ridge');
  const { side, w, h } = o;
  const all = pts.concat(curl);
  const n = all.length, nb = pts.length;
  const arc = [0]; for (let i = 1; i < n; i++) arc.push(arc[i - 1] + len(sub(all[i], all[i - 1])));
  const aEnd = arc[nb - 1], aTot = arc[n - 1];
  const sAt = (i) => {
    const a = arc[i];
    let s = lerp(0.55, 1, smooth(0, 0.3, a));
    if (curl.length) { if (a > aEnd) s *= lerp(1, o.tip, Math.pow((a - aEnd) / Math.max(1e-4, aTot - aEnd), 0.85)); }
    else s *= lerp(1, o.tip, smooth(aEnd - 0.14, aEnd, a));
    return s;
  };
  const tap = (k) => (t) => { const s = sAt(Math.round(t * (n - 1))); return [lerp(1, s, k), lerp(1, s, k)]; };
  const up = (p, dy) => p.map((q) => [q[0], q[1] + dy, q[2]]);
  // bed: only under the straight run (on the tiles), ends just past the eave corner
  rg.setTint(0.38);
  const b0 = o.bedFrom ?? 0, bed = up(pts.slice(b0), -0.012), nbb = bed.length;
  ridgeSweep(rg, bed, w + 0.11, 0.06, { side, profile: trapProfile(w + 0.12, w + 0.02, 0.06), capStart: true, capEnd: true, taper: (t) => { const k = Math.round(t * (nbb - 1)); const s = sAt(b0 + k) * lerp(0.6, 1, smooth(0, 4, k)); return [s, 1]; } });
  // body (刷黑 lime plaster: dark grey, like the hall ridge)
  rg.setTint(0.6);
  ridgeSweep(rg, up(all, h * 0.5), w, h, { side, profile: rectProfile(w, h, 0.012), taper: tap(1), capStart: true });
  // 瓦条 fillets
  rg.setTint(0.34);
  ridgeSweep(rg, up(all, h * 0.8), w + 0.028, 0.018, { side, profile: rectProfile(w + 0.028, 0.018, 0.004), taper: tap(1), capStart: true });
  ridgeSweep(rg, up(all, h * 0.24), w + 0.022, 0.016, { side, profile: rectProfile(w + 0.022, 0.016, 0.004), taper: tap(1), capStart: true });
  // 盖头灰 roll
  rg.setTint(0.52);
  ridgeSweep(rg, up(all, h + 0.004), w * 0.62, w * 0.62, { side, round: true, taper: tap(1), capStart: true });
}
