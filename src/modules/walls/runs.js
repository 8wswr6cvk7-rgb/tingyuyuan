// Wall runs: 青砖勒脚 plinth, 粉墙 lime-plaster body (with openings cut out), 砖细 corbel courses,
// tiled 墙帽 coping (real pan + cover tile courses at 0.24 m lane pitch, 滴水/花边 eave tiles) and ridge,
// following wavy / raised tops and the ground. Also wall collision boxes.
import * as THREE from 'three';
import { Soup, sweep, framesHorizontal, polyFace, spanAt, outlineAbove, transformSoup } from './geo.js';
import { smoothstep, rng } from '../../core/util.js';
import { TINT } from './materials.js';
import { CORBEL } from './textures.js';

// coping cross-section (relative to ridge top H), lateral offsets from wall centre line
export const COPING = {
  bodyTop: CORBEL.bodyTop,   // plaster stops here; corbels above (r5: -0.42 -> -0.47, three real 飞砖 courses)
  eaveLat: 0.345, eaveY: -0.305, ridgeLat: 0.085, ridgeY: -0.17, pitch: 0.2,
};
const PLINTH_OFF = 0.028;

// ---------------------------------------------------------------- lane unit (one tile lane, one side)
function laneUnit() {
  const s = new Soup(true);
  const C = COPING;
  const slopeY = (z) => C.ridgeY + (C.eaveY - C.ridgeY) * (z - C.ridgeLat) / (C.eaveLat - C.ridgeLat);
  const dSlope = (C.eaveY - C.ridgeY) / (C.eaveLat - C.ridgeLat);
  const z0 = C.ridgeLat - 0.01, z1 = C.eaveLat;
  const L = Math.hypot(z1 - z0, slopeY(z1) - slopeY(z0));
  const P = COPING.pitch, half = P / 2, dip = 0.014;
  // pan channel (concave), 4 segments across
  const panY = (x, z) => slopeY(z) - dip * Math.cos(Math.PI * x / P);
  const NX = 4;
  for (let i = 0; i < NX; i++) {
    const xa = -half + P * i / NX, xb = -half + P * (i + 1) / NX;
    const nrm = (x) => { const g = dip * Math.PI / P * Math.sin(Math.PI * x / P); const n = [-g, 1, -dSlope]; const l = Math.hypot(...n); return n.map((v) => v / l); };
    s.quad(
      { p: [xa, panY(xa, z0), z0], n: nrm(xa), uv: [xa, 0] },
      { p: [xb, panY(xb, z0), z0], n: nrm(xb), uv: [xb, 0] },
      { p: [xb, panY(xb, z1), z1], n: nrm(xb), uv: [xb, L] },
      { p: [xa, panY(xa, z1), z1], n: nrm(xa), uv: [xa, L] },
    );
  }
  // pan front edge (thickness, one quad) + underside soffit
  const th = 0.013;
  s.quad({ p: [-half, panY(-half, z1), z1], n: [0, 0, 1], uv: [-half, L] }, { p: [half, panY(half, z1), z1], n: [0, 0, 1], uv: [half, L] },
    { p: [half, panY(0, z1) - th, z1], n: [0, 0, 1], uv: [half, L + th] }, { p: [-half, panY(0, z1) - th, z1], n: [0, 0, 1], uv: [-half, L + th] });
  const zu = 0.24;
  s.quad({ p: [-half, slopeY(zu) - dip - th - 0.01, zu], n: [0, -1, 0], uv: [-half, 0] }, { p: [half, slopeY(zu) - dip - th - 0.01, zu], n: [0, -1, 0], uv: [half, 0] },
    { p: [half, slopeY(z1) - dip - th, z1], n: [0, -1, 0], uv: [half, 0.1] }, { p: [-half, slopeY(z1) - dip - th, z1], n: [0, -1, 0], uv: [-half, 0.1] });
  // 滴水 drip tile lip at the pan end (pointed, tilted outwards)
  const ye = panY(0, z1) - th + 0.004, zt = z1 + 0.004, zb = z1 + 0.018;
  // r5 (detail#15): a deeper pointed 滴水 face (5.5 cm) so the tile eave ends read from below
  const lip = [[-0.072, ye, zt], [0.072, ye, zt], [0.06, ye - 0.028, zb - 0.004], [0, ye - 0.055, zb + 0.002], [-0.06, ye - 0.028, zb - 0.004]];
  const nl = [0, -0.45, 0.89];
  for (const [a, b, c] of [[0, 1, 2], [0, 2, 3], [0, 3, 4]]) {
    s.tri({ p: lip[a], n: nl, uv: [lip[a][0], L + 0.02] }, { p: lip[c], n: nl, uv: [lip[c][0], L + 0.06] }, { p: lip[b], n: nl, uv: [lip[b][0], L + 0.04] });
  }
  const panEnd = s.count;
  // cover course (盖瓦) centred at x=+half: a SHALLOW arc (the same curved tile laid convex), 4 segments, with edge thickness
  const hw = 0.066, rc = 0.02, RR = (hw * hw + rc * rc) / (2 * rc), NA = 4, zc0 = C.ridgeLat - 0.01, zc1 = C.eaveLat + 0.008;
  const arcP = (du, z) => [half + du, slopeY(z) + 0.003 + Math.sqrt(RR * RR - du * du) - (RR - rc), z];
  const arcN = (du) => { const ny = Math.sqrt(Math.max(0, RR * RR - du * du)) / RR, nx = du / RR; const n = [nx, ny, -dSlope * ny]; const l = Math.hypot(...n); return n.map((v) => v / l); };
  const Lc = Math.hypot(zc1 - zc0, slopeY(zc1) - slopeY(zc0));
  for (let k = 0; k < NA; k++) {
    const d0 = -hw + 2 * hw * k / NA, d1 = -hw + 2 * hw * (k + 1) / NA;
    s.quad({ p: arcP(d0, zc0), n: arcN(d0), uv: [d0, 0] }, { p: arcP(d1, zc0), n: arcN(d1), uv: [d1, 0] }, { p: arcP(d1, zc1), n: arcN(d1), uv: [d1, Lc] }, { p: arcP(d0, zc1), n: arcN(d0), uv: [d0, Lc] });
  }
  for (const sg of [-1, 1]) { // cut edges of the cover tile (thickness)
    const du = sg * hw, a0 = arcP(du, zc0), a1 = arcP(du, zc1), b0 = [a0[0], a0[1] - 0.013, a0[2]], b1 = [a1[0], a1[1] - 0.013, a1[2]];
    const n = [sg, 0, 0];
    s.quad({ p: a0, n, uv: [0, 0] }, { p: a1, n, uv: [0, Lc] }, { p: b1, n, uv: [0.013, Lc] }, { p: b0, n, uv: [0.013, 0] });
  }
  // 花边 cover-end tile: front face (shield) following the arc, slightly drooped
  const ze = zc1 + 0.004;
  const front = []; for (let k = 0; k <= 6; k++) { const du = -hw - 0.006 + (2 * hw + 0.012) * k / 6; const q = arcP(du, zc1); front.push([q[0], q[1] - 0.006 - 0.022 * (1 - Math.abs(du) / hw) * 0.0, ze]); }
  const fc = [half, slopeY(zc1) - 0.04, ze];            // r5: deeper 花边 shield (cover-tile end)
  for (let k = 0; k < 6; k++) s.tri({ p: fc, n: [0, -0.1, 1], uv: [0.08, L] }, { p: front[k], n: [0, -0.1, 1], uv: [k * 0.03, L + 0.05] }, { p: front[k + 1], n: [0, -0.1, 1], uv: [(k + 1) * 0.03, L + 0.05] });
  // moss affinity per vertex (tile colour .b): pan troughs, more towards the eave; covers little
  s.m = [];
  for (let i = 0; i < s.count; i++) {
    const x = s.p[i * 3], z = s.p[i * 3 + 2];
    const tz = Math.min(1, Math.max(0, (z - z0) / (z1 - z0)));
    if (i < panEnd) s.m.push(Math.min(1, Math.pow(Math.max(0, 1 - Math.abs(x) / half), 0.6) * (0.4 + 0.6 * tz) + 0.1));
    else s.m.push(0.1 + 0.18 * tz);
  }
  return s;
}

// ---------------------------------------------------------------- profiles
const mirror = (prof) => prof.map(([u, v, sm]) => [-u, v, sm]).reverse();
const T2 = 0.19; // half thickness (both walls 0.38)
// r5 (detail#15): three corbelled 飞砖 courses (textures.js CORBEL: profile + per-course texture bands) instead of a
// 6 cm stepped band that read as three plain stripes from below; the tile bedding starts on the top course
const PROF_CORBEL = CORBEL.P;
const PROF_BED = [[CORBEL.front - 0.003, CORBEL.top - 0.001], [0.338, -0.336], [0.345, -0.33], [COPING.ridgeLat, -0.196]];
const PROF_RIDGE = [[0.092, -0.215], [0.092, -0.122], [0.106, -0.117], [0.106, -0.093], [0.084, -0.088], [0.078, -0.066, 1], [0.04, -0.056, 1], [0, -0.054, 1],
  [-0.04, -0.056, 1], [-0.078, -0.066, 1], [-0.084, -0.088], [-0.106, -0.093], [-0.106, -0.117], [-0.092, -0.122], [-0.092, -0.215]];

// ---------------------------------------------------------------- half-round ridge tile (筒瓦 laid along the crest)
// local: x along the crest (0 .. L), y up, z lateral. Lapped: the lower (x = 0) end sits over the previous tile.
function ridgeTileUnit() {
  const s = new Soup(true);
  const L = 0.215, R0 = 0.074, R1 = 0.069, th = 0.011, NA = 8, yc = -0.066;
  const ring = (x, R, rin) => { const o = []; for (let k = 0; k <= NA; k++) { const a = Math.PI * k / NA; o.push([x, yc + Math.sin(a) * (rin ? R - th : R), Math.cos(a) * (rin ? R - th : R), Math.cos(a), Math.sin(a)]); } return o; };
  const A = ring(0, R0), Bq = ring(L, R1), Ai = ring(0, R0, true), Bi = ring(L, R1, true);
  for (let k = 0; k < NA; k++) {
    const v = (q, u) => ({ p: [q[0], q[1], q[2]], n: [0, q[4], q[3]], uv: [q[0], u] });
    s.quad(v(A[k], k * 0.03), v(Bq[k], k * 0.03), v(Bq[k + 1], (k + 1) * 0.03), v(A[k + 1], (k + 1) * 0.03));
    // end faces (tile thickness ring) at both ends
    const e0 = (q) => ({ p: [q[0], q[1], q[2]], n: [-1, 0, 0], uv: [q[2], q[1]] }), e1 = (q) => ({ p: [q[0], q[1], q[2]], n: [1, 0, 0], uv: [q[2], q[1]] });
    s.quad(e0(A[k]), e0(A[k + 1]), e0(Ai[k + 1]), e0(Ai[k]));
    s.quad(e1(Bq[k]), e1(Bi[k]), e1(Bi[k + 1]), e1(Bq[k + 1]));
  }
  // moss affinity: low on the crown, a little more on the flanks and at the lapped (lower) end
  s.m = []; for (let i = 0; i < s.count; i++) { const y = s.p[i * 3 + 1], x = s.p[i * 3]; s.m.push(Math.min(1, 0.08 + 0.5 * Math.max(0, (yc + 0.04 - y) / 0.05) + 0.25 * Math.max(0, 1 - x / 0.05))); }
  s.L = L; return s;
}

/**
 * Build all wall runs.
 * runs: [{ id, pts:[[x,z]..], closed, H:(x,z)=>ridge top y, skipStart, skipEnd }]
 * openings: [{ run, seg, outline:[[s,y]..] (segment coords), kind:'hole'|'notch' }]
 */
let ridgeTile = null;
export function buildRuns(ctx, B, runs, openings) {
  const { THREE: _T, layout } = ctx;
  const gh = layout.groundHeight;
  const unit = laneUnit();
  const r = rng(404);
  const tileSoup = B.soup('tileV');
  const result = { segs: [], eaves: [] };

  for (const run of runs) {
    const pts = run.pts, n = pts.length, nseg = run.closed ? n : n - 1;
    // segment data
    const segs = [];
    let dist = 0;
    for (let i = 0; i < nseg; i++) {
      const A = pts[i], Bp = pts[(i + 1) % n];
      const dx = Bp[0] - A[0], dz = Bp[1] - A[1], len = Math.hypot(dx, dz);
      const d = [dx / len, dz / len], nl = [-d[1], d[0]];
      segs.push({ i, A, B: Bp, d, n: nl, len, dist0: dist, run });
      dist += len;
    }
    // vertex lateral miter vectors
    const miter = pts.map((_, i) => {
      const prev = i > 0 ? segs[i - 1] : (run.closed ? segs[nseg - 1] : null);
      const next = i < nseg ? segs[i] : (run.closed ? segs[0] : null);
      const a = prev ? prev.n : next.n, b = next ? next.n : prev.n;
      let mx = a[0] + b[0], mz = a[1] + b[1]; const ml = Math.hypot(mx, mz); mx /= ml; mz /= ml;
      const k = 1 / Math.max(0.3, mx * b[0] + mz * b[1]);
      return [mx * k, mz * k];
    });
    const P = (seg, s) => [seg.A[0] + seg.d[0] * s, seg.A[1] + seg.d[1] * s];
    const Hs = (seg, s) => { const p = P(seg, s); return run.H(p[0], p[1]); };

    for (const seg of segs) {
      const i = seg.i;
      // ---- sample s positions for the top (dense where H varies)
      const sList = [];
      const H0s = (sg, s) => { const p = P(sg, s); return (run.H0 || run.H)(p[0], p[1]); };
      const step = 0.06; let prevH = H0s(seg, -0.5); const varying = [];
      for (let s = -0.5; s <= seg.len + 0.5; s += step) { const h = H0s(seg, s); if (Math.abs(h - prevH) > 1e-5) varying.push(s); prevH = h; }
      const offs = (side, off) => { // face extent on a side
        const m0 = miter[i], m1 = miter[(i + 1) % n];
        const o0 = [seg.A[0] + m0[0] * off * side, seg.A[1] + m0[1] * off * side];
        const o1 = [seg.B[0] + m1[0] * off * side, seg.B[1] + m1[1] * off * side];
        return [(o0[0] - seg.A[0]) * seg.d[0] + (o0[1] - seg.A[1]) * seg.d[1], (o1[0] - seg.A[0]) * seg.d[0] + (o1[1] - seg.A[1]) * seg.d[1]];
      };
      const dense = (sa, sb) => {
        const out = [sa];
        let v0 = Infinity, v1 = -Infinity;
        if (varying.length) {
          v0 = Math.max(sa, varying[0] - 0.24); v1 = Math.min(sb, varying[varying.length - 1] + 0.24);
          for (let s = v0; s < v1; s += 0.12) if (s > sa + 0.03 && s < sb - 0.03) out.push(s);
        }
        // r3b: the as-built top settles (walls.js settle): sample it every 0.4 m elsewhere
        if (run.H0) for (let s = sa + 0.4; s < sb - 0.2; s += 0.4) if (s < v0 - 0.06 || s > v1 + 0.06) out.push(s);
        out.push(sb); out.sort((a, b) => a - b); return out;
      };
      seg.dense = dense;
      // ---- ground / plinth levels (constant per segment)
      let gMax = -1, gMin = 1;
      for (let s = 0; s <= seg.len; s += 0.5) {
        const p = P(seg, s);
        for (const sd of [1, -1]) { const g = gh(p[0] + seg.n[0] * 0.5 * sd, p[1] + seg.n[1] * 0.5 * sd); gMax = Math.max(gMax, g); gMin = Math.min(gMin, g); }
      }
      const yb = 0.45 + Math.max(0, gMax * 0.85);
      const yLo = Math.min(-0.25, gMin - 0.3);
      seg.yb = yb; seg.yLo = yLo;
      const segOpen = openings.filter((o) => o.run === run.id && o.seg === i);
      const notches = segOpen.filter((o) => o.kind === 'notch').sort((a, b) => a.outline[0][0] - b.outline[0][0]);
      const holes = segOpen.filter((o) => o.kind === 'hole');

      for (const side of [1, -1]) {
        const off = T2;
        const nx = seg.n[0] * side, nz = seg.n[1] * side;
        const map = (o) => (s, y) => [seg.A[0] + seg.d[0] * s + nx * o, y, seg.A[1] + seg.d[1] * s + nz * o];
        const uvm = (s, y) => [(seg.dist0 + s) * side, y];
        // ---------- plaster face (yb .. H-0.42), notches & holes
        const [sa, sb] = offs(side, off);
        const top = dense(sa, sb).map((s) => [s, Hs(seg, s) + COPING.bodyTop]);
        const contour = [[sa, yb]];
        for (const o of notches) {
          const up = outlineAbove(o.outline, yb + 1e-4);
          if (up) for (const q of up) contour.push([q[0], Math.max(q[1], yb)]);
        }
        contour.push([sb, yb]);
        for (let k = top.length - 1; k >= 0; k--) contour.push(top[k]);
        const holeList = holes.map((o) => o.outline);
        polyFace(B.soup('plaster', TINT.wall), contour, holeList, map(off), [nx, 0, nz], uvm);
        // ---------- plinth band pieces
        const [pa, pb] = offs(side, off + PLINTH_OFF);
        const pieces = [];
        let left = [[pa, yLo], [pa, yb]];
        const sideOf = (o, which) => {
          const ol = o.plinthOutline || o.outline;      // r5: moon gate = outer edge of its ring
          const ys = []; const ymin = Math.min(...ol.map((q) => q[1]));
          for (let k = 0; k <= 6; k++) ys.push(yLo + (yb - yLo) * k / 6);
          return ys.map((y) => { const sp = spanAt(ol, Math.max(y, ymin + 1e-4)); return [which === 'L' ? sp[0] : sp[1], y]; });
        };
        for (const o of notches) {
          const right = sideOf(o, 'L');
          pieces.push([left, right]);
          left = sideOf(o, 'R');
        }
        pieces.push([left, [[pb, yLo], [pb, yb]]]);
        for (const [Lb, Rb] of pieces) {
          if (Rb[0][0] - Lb[0][0] < 0.01) continue;
          const poly = [...Lb.slice().reverse().map((q) => q), ...Rb];
          // poly: Lb top->bottom then Rb bottom->top = CCW? (left side down, right side up) yes for s right / y up
          const contourP = [...Lb.slice().reverse(), ...Rb];
          polyFace(B.soup('plinth'), contourP, [], map(off + PLINTH_OFF), [nx, 0, nz], uvm);
          // plinth top weathering cap (sloped)
          const s0 = Lb[Lb.length - 1][0], s1 = Rb[Rb.length - 1][0];
          const cs = B.soup('plinth');
          // r3b: the weathering cap is laid brick by brick (0.24 m): each sits a few mm higher / lower / prouder,
          // with a small front lip, so the top of the 勒脚 is no longer a ruler line
          const nb = Math.max(1, Math.round((s1 - s0) / 0.24));
          for (let k = 0; k < nb; k++) {
            const a0 = s0 + (s1 - s0) * k / nb, a1 = s0 + (s1 - s0) * (k + 1) / nb;
            const dy = (r() - 0.5) * 0.005, dz = (r() - 0.5) * 0.003, tilt = (r() - 0.5) * 0.004, lip = 0.006 + 0.004 * r();
            const m1 = map(off + PLINTH_OFF + 0.002 + dz), m0 = map(off - 0.002);
            const capN = [nx * 0.6, 0.8, nz * 0.6], fN = [nx, 0, nz];
            const y0 = yb + dy - tilt, y1 = yb + dy + tilt;
            cs.quad({ p: m1(a0, y0), n: capN, uv: [a0, 0] }, { p: m1(a1, y1), n: capN, uv: [a1, 0] }, { p: m0(a1, y1 + 0.022), n: capN, uv: [a1, 0.03] }, { p: m0(a0, y0 + 0.022), n: capN, uv: [a0, 0.03] });
            cs.quad({ p: m1(a0, y0 - lip), n: fN, uv: [a0, -0.01] }, { p: m1(a1, y1 - lip), n: fN, uv: [a1, -0.01] }, { p: m1(a1, y1), n: fN, uv: [a1, 0] }, { p: m1(a0, y0), n: fN, uv: [a0, 0] });
            for (const [aa, yy, sg] of [[a0, y0, -1], [a1, y1, 1]]) {   // end faces (visible where neighbours differ)
              const eN = [seg.d[0] * sg, 0, seg.d[1] * sg];
              cs.quad({ p: m1(aa, yy - lip), n: eN, uv: [0, -0.01] }, { p: m0(aa, yy - lip), n: eN, uv: [0.03, -0.01] }, { p: m0(aa, yy + 0.022), n: eN, uv: [0.03, 0.03] }, { p: m1(aa, yy), n: eN, uv: [0, 0] });
            }
          }
          void poly;
        }
      }
      result.segs.push(seg);
      // ---- collision (oriented boxes; moon-gate style notches that are 'passable' get a gap)
      const pass = segOpen.filter((o) => o.passable);
      let cur = -T2;
      const boxes = [];
      for (const o of pass.sort((a, b) => a.passable[0] - b.passable[0])) { boxes.push([cur, o.passable[0], yLo, 4.6]); boxes.push([o.passable[0], o.passable[1], o.passable[2], 6.0]); cur = o.passable[1]; }
      boxes.push([cur, seg.len + T2, yLo, 6.0]);
      for (const [s0, s1, y0, y1] of boxes) {
        if (s1 - s0 < 0.01) continue;
        const g = new THREE.BoxGeometry(s1 - s0, y1 - y0, 2 * T2 + 0.1);
        const ang = Math.atan2(-seg.d[1], seg.d[0]);
        const m = new THREE.Matrix4().makeRotationY(ang); const c = P(seg, (s0 + s1) / 2);
        m.setPosition(c[0], (y0 + y1) / 2, c[1]); g.applyMatrix4(m);
        ctx.collision.addObstacle(new THREE.Mesh(g));
      }
    }

    // ---------- coping sweeps along the whole run (corbels, bedding, ridge)
    const samples = [];
    const trim = run.closed ? 0 : T2 - 0.015;     // open runs end at the face of the wall they abut
    for (const seg of segs) {
      const sa0 = !run.closed && seg.i === 0 ? trim : 0, sb0 = !run.closed && seg.i === nseg - 1 ? seg.len - trim : seg.len;
      const sl = seg.dense(sa0, sb0);
      for (let k = 0; k < sl.length; k++) {
        if (k === sl.length - 1 && (seg.i < nseg - 1 || run.closed)) continue; // next segment adds its start
        const p = P(seg, sl[k]); samples.push([p[0], run.H(p[0], p[1]), p[1]]);
      }
    }
    if (run.closed) samples.push(samples[0].slice());
    else { const last = segs[nseg - 1]; const p = P(last, last.len - trim); samples.push([p[0], run.H(p[0], p[1]), p[1]]); }
    const frames = framesHorizontal(samples, { closed: run.closed });
    if (run.closed) { frames[0].a = frames[frames.length - 1].a = closedMiter(samples); }
    for (const side of [1, -1]) {
      const pc = side > 0 ? PROF_CORBEL : mirror(PROF_CORBEL);
      const pbd = side > 0 ? PROF_BED : mirror(PROF_BED);
      // own bucket / texture (staggered head joints per course); the mirrored side runs the profile backwards
      sweep(B.soup('corbel'), frames, pc, side > 0 ? {} : { vScale: -1, vOffset: -CORBEL.total });
      sweep(B.soup('tileV', TINT.bed), frames, pbd, {});
    }
    sweep(B.soup('plaster', TINT.ridge), frames, PROF_RIDGE, { capStart: !run.closed, capEnd: !run.closed });
    {
      const RT = ridgeTile || (ridgeTile = ridgeTileUnit());
      const cum = [0]; for (let k = 1; k < samples.length; k++) cum.push(cum[k - 1] + Math.hypot(samples[k][0] - samples[k - 1][0], samples[k][1] - samples[k - 1][1], samples[k][2] - samples[k - 1][2]));
      const tot = cum[cum.length - 1];
      let j = 1;
      const at = (a) => { while (j < cum.length - 1 && cum[j] < a) j++; while (j > 1 && cum[j - 1] > a) j--; const t = (a - cum[j - 1]) / Math.max(1e-6, cum[j] - cum[j - 1]); const p0 = samples[j - 1], p1 = samples[j]; return [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, p0[2] + (p1[2] - p0[2]) * t]; };
      const step = 0.19;
      for (let a = 0.02; a < tot - 0.05; a += step) {
        const pA = at(a), pB = at(Math.min(tot, a + RT.L));
        const X = [pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]]; const xl = Math.hypot(...X) || 1; X[0] /= xl; X[1] /= xl; X[2] /= xl;
        let Z = [-X[2], 0, X[0]]; const zl = Math.hypot(...Z) || 1; Z = Z.map((v) => v / zl);
        // r3b: ridge tiles laid by hand: yaw / lateral creep (lapped joints open a little), roll
        { const yw = (r() - 0.5) * 0.04, c0 = Math.cos(yw), s0 = Math.sin(yw); const Xn = [X[0] * c0 + Z[0] * s0, X[1], X[2] * c0 + Z[2] * s0]; Z = [Z[0] * c0 - X[0] * s0, 0, Z[2] * c0 - X[2] * s0]; X[0] = Xn[0]; X[2] = Xn[2]; }
        const latR = (r() - 0.5) * 0.007; pA[0] += Z[0] * latR; pA[2] += Z[2] * latR;
        const Y = [Z[1] * X[2] - Z[2] * X[1], Z[2] * X[0] - Z[0] * X[2], Z[0] * X[1] - Z[1] * X[0]];
        const rollA = (r() - 0.5) * 0.05, cr = Math.cos(rollA), sr = Math.sin(rollA);
        const Yr = [Y[0] * cr + Z[0] * sr, Y[1] * cr + Z[1] * sr, Y[2] * cr + Z[2] * sr], Zr = [Z[0] * cr - Y[0] * sr, Z[1] * cr - Y[1] * sr, Z[2] * cr - Y[2] * sr];
        const dy = (r() - 0.5) * 0.006 + 0.004;
        const m = new THREE.Matrix4().set(X[0], Yr[0], Zr[0], pA[0], X[1], Yr[1], Zr[1], pA[1] + dy, X[2], Yr[2], Zr[2], pA[2], 0, 0, 0, 1);
        const T = new Soup(true); T.p = RT.p.slice(); T.n = RT.n.slice(); T.uv = RT.uv.slice();
        const k = 0.8 + 0.3 * r(), warm = (r() - 0.5) * 0.05, mAge = 0.7 + 0.6 * r();
        T.c = []; for (let q = 0; q < RT.count; q++) T.c.push(k * (1 + warm), k, Math.min(1, RT.m[q] * mAge));
        transformSoup(T, m);
        tileSoup.append(T);
      }
    }

    // ---------- tile lanes (mitred at bends and corners: lanes run past the corner and are squashed onto the
    // bisector plane, so the two slopes meet in a clean hip on the convex side and a valley on the concave side)
    for (const seg of segs) {
      const i = seg.i;
      const hasPrev = run.closed || i > 0, hasNext = run.closed || i < nseg - 1;
      const ext = 0.75;
      const s0 = hasPrev ? -ext : T2 + 0.005, s1 = hasNext ? seg.len + ext : seg.len - T2 - 0.005;
      const tab = [[s0, 0]]; const st = 0.05; let acc = 0, ph = Hs(seg, s0);
      for (let s = s0 + st; s <= s1 + 1e-6; s += st) { const h = Hs(seg, s); acc += Math.hypot(st, h - ph); ph = h; tab.push([s, acc]); }
      const inv = (a) => {
        let lo = 0, hi = tab.length - 1;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (tab[mid][1] < a) lo = mid; else hi = mid; }
        const t = (a - tab[lo][1]) / Math.max(1e-9, tab[hi][1] - tab[lo][1]); return tab[lo][0] + (tab[hi][0] - tab[lo][0]) * t;
      };
      const prevSeg = hasPrev ? segs[(i - 1 + nseg) % nseg] : null, nextSeg = hasNext ? segs[(i + 1) % nseg] : null;
      const plane = (dA, dB, c) => { const nx = dA[0] + dB[0], nz = dA[1] + dB[1], l = Math.hypot(nx, nz); return { nx: nx / l, nz: nz / l, cx: c[0], cz: c[1] }; };
      const pS = prevSeg ? plane(prevSeg.d, seg.d, seg.A) : null;
      const pE = nextSeg ? plane(seg.d, nextSeg.d, seg.B) : null;
      const dS = pS ? seg.d[0] * pS.nx + seg.d[1] * pS.nz : 1, dE = pE ? seg.d[0] * pE.nx + seg.d[1] * pE.nz : 1;
      const inside = (x, z, tol) => (!pS || (x - pS.cx) * pS.nx + (z - pS.cz) * pS.nz > -tol) && (!pE || (x - pE.cx) * pE.nx + (z - pE.cz) * pE.nz < tol);
      const total = acc;
      for (const side of [1, -1]) {
        for (let a = 0.12; a <= total - 0.12; a += COPING.pitch) {
          const s = inv(a);
          const p = P(seg, s);
          const lm = [p[0] + seg.n[0] * side * 0.22, p[1] + seg.n[1] * side * 0.22];
          if (!inside(lm[0], lm[1], 0.1)) continue;
          // r3b de-perfection: every lane sits a little differently (hand-laid in lime): height, yaw, lateral creep;
          // ~2.5 % slipped a few cm down the slope, ~7 % with a chipped 滴水 lip, ~5 % with a chipped 花边 shield
          const slip = r() < 0.025 ? 0.012 + 0.016 * r() : 0;
          const H = Hs(seg, s) + (r() - 0.5) * 0.01 - slip * 0.85;
          const dh = (Hs(seg, s + 0.05) - Hs(seg, s - 0.05)) / 0.1 + (r() - 0.5) * 0.045 + (slip ? (r() - 0.5) * 0.12 : 0);
          const yaw = (r() - 0.5) * 0.022 + (slip ? (r() - 0.5) * 0.05 : 0), cy = Math.cos(yaw), sy = Math.sin(yaw);
          const lat = (r() - 0.5) * 0.008 + slip;
          // basis: X along wall (tilted with slope), Y world up (shear), Z lateral outward
          const tx0 = seg.d[0] * side, tz0 = seg.d[1] * side, ty = dh * side;
          const Z0 = [seg.n[0] * side, 0, seg.n[1] * side];
          const tx = tx0 * cy + Z0[0] * sy, tz = tz0 * cy + Z0[2] * sy;
          const Z = [Z0[0] * cy - tx0 * sy, 0, Z0[2] * cy - tz0 * sy];
          const m = new THREE.Matrix4().set(
            tx, 0, Z[0], p[0] + Z0[0] * lat,
            ty, 1, 0, H,
            tz, 0, Z[2], p[1] + Z0[2] * lat,
            0, 0, 0, 1);
          const L = new Soup(true);
          L.p = unit.p.slice(); L.n = unit.n.slice(); L.uv = unit.uv.slice();
          const chipLip = r() < 0.07, chipShield = r() < 0.05, cs = r() < 0.5 ? 1 : -1;
          if (chipLip) {          // a corner of the drip lip broken off (lip = unit vertices 36..44)
            for (let q = 36; q < 45; q++) { const x = L.p[q * 3]; if (x * cs > 0.025) { L.p[q * 3] = x * 0.55; L.p[q * 3 + 1] += 0.01; L.p[q * 3 + 2] -= 0.004; } }
          }
          if (chipShield) {       // a bite out of the cover-end shield (vertices 81..98, centred at x = pitch / 2)
            const hx = COPING.pitch / 2;
            for (let q = 81; q < 99; q++) { const dx = L.p[q * 3] - hx; if (dx * cs > 0.02) { L.p[q * 3] = hx + dx * 0.6; L.p[q * 3 + 1] += 0.008; } }
          }
          const k = 0.86 + 0.26 * r(); const warm = (r() - 0.5) * 0.06;
          const replaced = r() < 0.06 ? 1.18 : 1;
          const mAge = (0.75 + 0.5 * r()) * (side * seg.n[1] < -0.5 ? 1.3 : 1);   // north-facing slopes stay damp
          L.c = []; for (let q = 0; q < unit.count; q++) L.c.push(k * replaced * (1 + warm), k * replaced, Math.min(1, unit.m[q] * mAge));
          transformSoup(L, m);
          for (let q = 0; q < L.p.length; q += 3) {
            const x = L.p[q], z = L.p[q + 2];
            if (pS) { const dd = (x - pS.cx) * pS.nx + (z - pS.cz) * pS.nz; if (dd < 0) { const kk = -dd / dS; L.p[q] += seg.d[0] * kk; L.p[q + 2] += seg.d[1] * kk; } }
            if (pE) { const dd = (L.p[q] - pE.cx) * pE.nx + (L.p[q + 2] - pE.cz) * pE.nz; if (dd > 0) { const kk = dd / dE; L.p[q] -= seg.d[0] * kk; L.p[q + 2] -= seg.d[1] * kk; } }
          }
          tileSoup.append(L);
        }
      }
      // drip eave lines (low rate) — garden side only for the boundary, both for inner
      for (const side of (run.id === 'boundary' ? [1] : [1, -1])) {
        const ep = [];
        for (let s = 0.3; s <= seg.len - 0.3; s += Math.max(0.6, (seg.len - 0.6) / 12)) {
          const p = P(seg, s); ep.push([p[0] + seg.n[0] * side * (COPING.eaveLat + 0.02), Hs(seg, s) + COPING.eaveY - 0.06, p[1] + seg.n[1] * side * (COPING.eaveLat + 0.02)]);
        }
        if (ep.length > 1) result.eaves.push(ep);
      }
    }
    // hip ridges on the convex side of every corner / bend
    for (let vi = 0; vi < n; vi++) {
      if (!run.closed && (vi === 0 || vi === n - 1)) continue;
      const pv = segs[(vi - 1 + nseg) % nseg], nx = segs[vi % nseg];
      const turn = Math.abs(pv.d[0] * nx.d[1] - pv.d[1] * nx.d[0]);
      if (turn < 0.12) continue;
      const c = pts[vi], m = miter[vi];
      const side = (m[0] * pv.d[0] + m[1] * pv.d[1]) > 0 ? 1 : -1;
      const H = run.H(c[0], c[1]);
      const tip = [c[0] + m[0] * side * (COPING.eaveLat + 0.01), H + COPING.eaveY + 0.01, c[1] + m[1] * side * (COPING.eaveLat + 0.01)];
      const rp = [c[0], H - 0.06, c[1]];
      const fr = framesHorizontal([rp, tip]);
      const prof = [[0.05, -0.06], [0.05, -0.01], [0.035, 0.012, 1], [0, 0.022, 1], [-0.035, 0.012, 1], [-0.05, -0.01], [-0.05, -0.06]];
      sweep(B.soup('plaster', TINT.ridge), fr, prof, { capEnd: true });
    }
  }
  return result;
}

function closedMiter(samples) {
  const n = samples.length; // last == first
  const p = samples[0], prev = samples[n - 2], next = samples[1];
  let d0x = p[0] - prev[0], d0z = p[2] - prev[2]; let l = Math.hypot(d0x, d0z); d0x /= l; d0z /= l;
  let d1x = next[0] - p[0], d1z = next[2] - p[2]; l = Math.hypot(d1x, d1z); d1x /= l; d1z /= l;
  const n0 = [-d0z, d0x], n1 = [-d1z, d1x];
  let ax = n0[0] + n1[0], az = n0[1] + n1[1]; const al = Math.hypot(ax, az); ax /= al; az /= al;
  const k = 1 / Math.max(0.35, ax * n1[0] + az * n1[1]);
  return [ax * k, 0, az * k];
}
