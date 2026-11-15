// terrain/court.js — 庭院: 花街铺地 forecourt in granite-framed panels, step landing, waterside terrace,
// and the 条石驳岸 dressed-granite retaining wall along the pond.
import * as THREE from 'three';
import { addStone, PathFrame, polyCentroid, pointInPoly, segDist, ccw, insetPoly, convexHull, clipHalf, polyArea, blobOutline } from './geom.js';
import { tintGranite, tintBluestone } from './stone.js';
import { smoothstep, clamp, distToPolygonEdge } from '../../core/util.js';

export const COURT = {
  y: 0.018,                       // mosaic mortar level
  stripW: 0.14, motif: 0.6,
  origin: [-13.02, -7.10],        // panel grid origin (inner corner of the north-west panel)
  pitch: [1.94, 1.34],            // 3 x 2 motifs + frame strip
  // r3b walked lines across the forecourt (x0, z0, x1, z1) + weights: hall steps -> E exit / W exit / terrace
  walk: [[-8.0, -6.5, -7.6, -5.1], [-7.6, -5.1, -2.8, -4.95], [-7.6, -5.1, -13.2, -4.5], [-7.6, -5.1, -5.4, -3.7]],
  walkW: [1.0, 0.85, 0.6, 0.5],
  // r5 (art#5 / detail#4): settled low spots of the 花街 panels where the rain stands as a shallow pool (x, z, rx, rz),
  // each inside one panel: in front of the hall steps, in the eye-level mirror zone of the forecourt (courtLow), beside
  // the 冠云 plinth and right of the landing, one by the magnolia planter. The mosaic shader drowns the pebbles there.
  pools: [[-6.95, -4.18, 0.62, 0.2], [-6.5, -5.05, 0.38, 0.24], [-4.45, -6.35, 0.45, 0.28], [-5.95, -6.5, 0.36, 0.25], [-9.85, -5.0, 0.36, 0.25], [-4.25, -4.1, 0.34, 0.2]],
  // the settled landing slab in front of the open door: a hollow toward its east end holds a pool (aStone2.z 1..2)
  landingPool: [-8.5, -6.06, 0.42, 0.2],
  // a settled terrace slab just north of the court frame (the eye-level mirror zone of the forecourt from the terrace)
  terracePool: [-7.05, -3.62, 0.5, 0.18],
};
/** walked-ness of the forecourt at (x, z), 0..1 (same lines as the mosaic shader's uWalk) */
export function courtWalkAt(x, z) {
  let w = 0;
  COURT.walk.forEach((q, i) => { const d = segDist(x, z, q[0], q[1], q[2], q[3]) / 0.42; w = Math.max(w, COURT.walkW[i] * Math.exp(-d * d)); });
  return w;
}
const courtEx = (k = 1, floor = 0) => (x, z) => [9, Math.max(floor, courtWalkAt(x, z)) * k, 0];

/** Outline of the paved forecourt (courtyard poly + apron up to the platform face, notched for the steps). */
export function courtOutline(L) {
  const H = L.HALL, hc = H.center;
  const zf = hc[1] + H.platform.maxZr + 0.02;            // platform face (-7.28)
  const sx0 = hc[0] + H.frontSteps.xr[0] - 0.02, sx1 = hc[0] + H.frontSteps.xr[1] + 0.02;
  const zs = hc[1] + H.frontSteps.toZr;                    // bottom step front (-6.4)
  return {
    contour: [[-13.2, zf], [sx0, zf], [sx0, zs], [sx1, zs], [sx1, zf], [-2.8, zf], [-2.8, -6.4], [-2.6, -4.8], [-4.0, -3.9], [-7.0, -3.9], [-10.0, -4.0], [-11.6, -4.1], [-13.2, -4.6]],
    holes: [
      { c: L.ROCKS.featureStone.pos, r: 0.98, ring: true },
      ...L.ROCKS.planters.filter((p) => pointInPoly(p.pos[0], p.pos[1], L.COURTYARD.poly)).map((p) => ({ c: p.pos, r: p.radius + 0.06, ring: false })),
    ],
    steps: [sx0, sx1, zf, zs],
  };
}

function mulberry(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function circlePts(c, r, n = 40) { const out = []; for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]); } return out; }

/** Plan-only part (needed before the terrain mesh): outline, wall line, terrain adjuster. */
export function prepareCourt(L) {
  const O = courtOutline(L);
  const ins = insetPoly(ccw(O.contour), COURT.stripW * 0.5 + 0.005);
  const inHole = (x, z, pad = 0) => O.holes.some((h) => Math.hypot(x - h.c[0], z - h.c[1]) < h.r + pad);
  const inside = (x, z) => pointInPoly(x, z, O.contour) && !inHole(x, z);
  const wall = planRetainingWall(L, ins);
  return { O, ins, inHole, inside, wall, adjust: wall ? wall.adjust : null };
}

export function buildCourt(ctx, env, prep) {
  const { layout: L } = ctx;
  const { rand, mb, mosaicMat, root } = env;
  const r = rand('court');
  const { O, ins, inHole, inside } = prep;

  // ---------------------------------------------------------- mosaic surface
  const contour = ccw(O.contour).map(([x, z]) => new THREE.Vector2(x, z));
  const holes = O.holes.map((h) => circlePts(h.c, h.r, 48).reverse().map(([x, z]) => new THREE.Vector2(x, z)));
  const tris = THREE.ShapeUtils.triangulateShape(contour, holes);
  const all = [...contour, ...holes.flat()];
  const pos = new Float32Array(all.length * 3), nrm = new Float32Array(all.length * 3);
  all.forEach((v, i) => { pos[i * 3] = v.x; pos[i * 3 + 1] = COURT.y; pos[i * 3 + 2] = v.y; nrm[i * 3 + 1] = 1; });
  const idx = [];
  for (const t of tris) {
    const [a, b, c] = t;
    const ax = all[a].x, az = all[a].y, bx = all[b].x, bz = all[b].y, cx = all[c].x, cz = all[c].y;
    const cr = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);   // >0 => normal -Y in xz
    if (cr > 0) idx.push(a, c, b); else idx.push(a, b, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setIndex(idx);
  const mosaic = new THREE.Mesh(g, mosaicMat); mosaic.name = 'court_mosaic';
  ctx.tag(mosaic, { noCastShadow: true, noPointShadow: true });
  root.add(mosaic);
  ctx.collision.addWalkable(new THREE.Mesh(g));

  // ---------------------------------------------------------- granite frame strips
  const W = COURT.stripW, topY = COURT.y + 0.014;
  const stripPiece = (ax, az, bx, bz, w, tint = tintGranite) => {
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz); if (l < 0.06) return;
    const nx = -dz / l * w / 2, nz = dx / l * w / 2;
    const gap = 0.003, tx = dx / l * gap, tz = dz / l * gap;
    const poly = [[ax + tx - nx, az + tz - nz], [bx - tx - nx, bz - tz - nz], [bx - tx + nx, bz - tz + nz], [ax + tx + nx, az + tz + nz]];
    addStone(mb.granite, { poly, top: { y: topY + (r() - 0.5) * 0.004, gx: (r() - 0.5) * 0.008, gz: (r() - 0.5) * 0.008 }, bevel: 0.007, segs: 2, depth: 0.16,
      round: 0.004, color: tint(r), uvRot: Math.atan2(dz, dx), uvOff: [r() * 20, r() * 20], rand: r(), topNoise: 0.0015, topFreq: 5, exFn: courtEx(0.9) });
  };
  // a run [a..b] split into pieces of 0.7–1.4 m
  const run = (ax, az, bx, bz, w) => {
    const l = Math.hypot(bx - ax, bz - az); if (l < 0.08) return;
    let s = 0;
    while (s < l - 0.02) {
      let len = 0.7 + r() * 0.7; if (s + len > l - 0.3) len = l - s;
      const t0 = s / l, t1 = (s + len) / l;
      stripPiece(ax + (bx - ax) * t0, az + (bz - az) * t0, ax + (bx - ax) * t1, az + (bz - az) * t1, w);
      s += len;
    }
  };
  // perimeter border, inset half a strip from the contour
  for (let i = 0; i < ins.length; i++) { const a = ins[i], b = ins[(i + 1) % ins.length]; run(a[0], a[1], b[0], b[1], W + 0.03); }
  // grid lines clipped to the region
  const sampleLine = (fx, axisX, from, to) => {
    let open = null; const step = 0.02;
    for (let t = from; t <= to + step; t += step) {
      const x = axisX ? fx : t, z = axisX ? t : fx;
      const ok = t <= to && pointInPoly(x, z, ins) && !inHole(x, z, 0.1) && !(x > O.steps[0] - 0.1 && x < O.steps[1] + 0.1 && z < O.steps[3] + 0.62 && z > O.steps[2] - 0.1);
      if (ok && open === null) open = t;
      if (!ok && open !== null) {
        const a = open + W * 0.5, b = t - step - W * 0.5;
        if (b - a > 0.15) { if (axisX) run(fx, a, fx, b, W); else run(a, fx, b, fx, W); }
        open = null;
      }
    }
  };
  for (let k = 0; k < 8; k++) { const x = COURT.origin[0] - COURT.stripW / 2 + k * COURT.pitch[0]; if (x > -13.1 && x < -2.7) sampleLine(x, true, -7.4, -3.8); }
  for (let k = 0; k < 4; k++) { const z = COURT.origin[1] - COURT.stripW / 2 + k * COURT.pitch[1]; if (z > -7.2 && z < -3.85) sampleLine(z, false, -13.4, -2.5); }
  // rings around holes (feature stone pedestal)
  for (const h of O.holes) {
    if (!h.ring) continue;
    const n = 10;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2 + 0.004, a1 = ((i + 1) / n) * Math.PI * 2 - 0.004;
      const poly = [];
      for (let k = 0; k <= 4; k++) { const a = a0 + (a1 - a0) * k / 4; poly.push([h.c[0] + Math.cos(a) * h.r, h.c[1] + Math.sin(a) * h.r]); }
      for (let k = 4; k >= 0; k--) { const a = a0 + (a1 - a0) * k / 4; poly.push([h.c[0] + Math.cos(a) * (h.r + W + 0.02), h.c[1] + Math.sin(a) * (h.r + W + 0.02)]); }
      addStone(mb.granite, { poly, top: { y: topY + (r() - 0.5) * 0.004, gx: 0, gz: 0 }, bevel: 0.007, segs: 2, depth: 0.16, round: 0.004, color: tintGranite(r), uvRot: a0, uvOff: [r() * 9, r() * 9], rand: r() });
    }
  }
  // landing slabs in front of the hall steps
  {
    const [sx0, sx1, , zs] = O.steps;
    const xs = [sx0 - 0.18, sx0 - 0.18 + (sx1 - sx0 + 0.36) * (0.45 + r() * 0.1), sx1 + 0.18];
    const LP = COURT.landingPool;
    for (let i = 0; i < 2; i++) {
      const poly = [[xs[i] + 0.003, zs + 0.003], [xs[i + 1] - 0.003, zs + 0.003], [xs[i + 1] - 0.003, zs + 0.62], [xs[i] + 0.003, zs + 0.62]];
      // the landing below the hall steps: every visitor treads it (worn smooth, a shallow dish). r5: both are
      // puddle-capable granite; the west one has settled ~5 mm toward its east end (the hollow holds a pool that
      // mirrors the lit lattice at night), the east one only a faint film in its dish
      const ex = (x, z) => {
        const t = Math.max(0.55, courtWalkAt(x, z)) * 0.95;
        return [9, t, i === 0 ? 0.8 : 0.55];     // the hollow itself: graniteLow uPoolA (per fragment)
      };
      addStone(mb.graniteLow, { poly, top: { y: topY + (i === 0 ? 0.001 : 0.006), gx: i === 0 ? -0.004 : 0, gz: 0.004 }, bevel: 0.012, segs: 2, depth: 0.2, round: 0.006, color: tintGranite(r), uvRot: 0, uvOff: [r() * 9, r() * 9], rand: r(), topNoise: 0.002, topFreq: 3,
        dome: i === 0 ? -0.005 : -0.003, exFn: ex });
    }
  }

  // ---------------------------------------------------------- 条石驳岸 retaining wall + waterside terrace
  if (prep.wall) buildRetainingWall(prep.wall, r, mb, L);
  return { inside, outline: O };
}

function planRetainingWall(L, ins) {
  // pond shoreline section facing the courtyard
  const P = L.POND;
  const near = P.map(([x, z]) => x > -8.25 && x < -1.15 && z < -1.2 && distToPolygonEdge(x, z, L.COURTYARD.poly) < 2.2);
  let start = -1;
  for (let i = 0; i < P.length; i++) if (near[i] && !near[(i - 1 + P.length) % P.length]) { start = i; break; }
  const line = [];
  for (let k = 0, i = start; k < P.length && near[i]; k++, i = (i + 1) % P.length) line.push(P[i]);
  if (line.length < 3) return null;
  // orient so that +u (left normal) points inland
  let F = new PathFrame(line, { smooth: true, spacing: 0.04 });
  const f0 = F.at(F.length * 0.5);
  if (L.shoreDistance(f0.x + f0.nx * 0.5, f0.z + f0.nz * 0.5) < 0) F = new PathFrame(line.slice().reverse(), { smooth: true, spacing: 0.04 });
  const face = -0.06;                          // wall face slightly into the water
  const Lw = F.length;
  const map = (s, u) => F.map(s, u);
  const umaxAt = (sv) => {
    for (let u = face + 0.4; u < 3.0; u += 0.02) { const [x, z] = map(sv, u); if (pointInPoly(x, z, ins)) return u - 0.006; }
    return 3.0;
  };
  // terrain adjuster: raise the ground behind the wall, deepen it in front
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const q of F.pts) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[1]); z1 = Math.max(z1, q[1]); }
  const adjust = (x, z, h) => {
    if (x < x0 - 2.5 || x > x1 + 2.5 || z < z0 - 2.5 || z > z1 + 2.5) return h;
    const pr = F.project(x, z);
    const along = smoothstep(-0.6, 0.0, pr.s) * (1 - smoothstep(Lw, Lw + 0.6, pr.s));
    if (along <= 0) return h;
    if (pr.u > face + 0.12) { // behind (the cliff sits inside the wall blocks)
      const w = along * (1 - smoothstep(2.4, 3.2, pr.u));
      return h + (Math.max(h, -0.025) - h) * w;
    }
    const w = along * (1 - smoothstep(0.9, 1.6, face + 0.12 - pr.u));
    return h + (Math.min(h, -1.05) - h) * w;
  };
  return { F, face, Lw, map, umaxAt, adjust };
}

function buildRetainingWall(W, r, mb, L) {
  // the terrace stays inside the layout's COURTYARD.terrace (its hull; the courtyard edge bounds it to the north)
  const hull = ccw(convexHull(L.COURTYARD.terrace));
  const clipT = (poly) => {
    let p = poly;
    for (let i = 0; i < hull.length && p.length >= 3; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length];
      const ex = b[0] - a[0], ez = b[1] - a[1], el = Math.hypot(ex, ez) || 1;
      if (-ex / el > 0.5) continue;                // edges facing the pond: the coping bounds the terrace there
      p = clipHalf(p, a[0], a[1], ez, -ex);       // keep the left (inner) side of each CCW hull edge
    }
    return p;
  };
  const { F, face, Lw, map, umaxAt } = W;
  // (r5: du0 / du1 = extra face offset at the s0 / s1 end: a block pushed out of line or twisted in plan)
  const quad = (s0, s1, u0, u1, du0 = 0, du1 = 0) => {
    const n = Math.max(1, Math.ceil((s1 - s0) / 0.3)), out = [];
    for (let i = 0; i <= n; i++) { const t = i / n; out.push(map(s0 + (s1 - s0) * t, u0 + du0 + (du1 - du0) * t)); }
    for (let i = n; i >= 0; i--) { const t = i / n; out.push(map(s0 + (s1 - s0) * t, u1 + du0 + (du1 - du0) * t)); }
    return out;
  };
  // courses: tops at -0.13, -0.38, -0.63, -0.88 ; bottom -1.15
  const courses = [[-0.13, 0.25], [-0.38, 0.25], [-0.63, 0.25], [-0.88, 0.27]];
  // r5 (art#23): a century of frost and water pressure: 2-3 blocks pushed out of line (1.5-3 cm, slightly twisted
  // and leaning out), stronger per-block value / warmth variation (quarried at different times, a few replacements),
  // and lime efflorescence bleeding from the joints under the coping (sideEffl -> stone shader). Separate rng stream
  // so the stage-A block layout is unchanged.
  const rd = mulberry(0x5eed51);
  let displaced = 0;
  courses.forEach(([top, h], ci) => {
    let s = -0.2 + r() * 0.3 + (ci % 2) * 0.35;
    const setback = face - 0.012 * ci;          // lower courses step out slightly (battered face)
    while (s < Lw + 0.1) {
      const len = 0.62 + r() * 0.5;
      const s0 = Math.max(-0.05, s), s1 = Math.min(Lw + 0.05, s + len);
      s += len;
      if (s1 - s0 < 0.15) continue;
      const fj = (r() - 0.5) * 0.02;
      // displaced block (upper two courses only: the ones a visitor sees above the water)
      const pick = ci < 2 && displaced < 3 && s0 > 0.6 && s1 < Lw - 0.6 && rd() < 0.16;
      const pushA = pick ? -(0.018 + 0.017 * rd()) : 0, pushB = pick ? pushA * (0.4 + 0.9 * rd()) : 0;
      if (pick) displaced++;
      const fm = W.F.at((s0 + s1) / 2), lean = pick ? 0.025 + 0.03 * rd() : 0;   // +n = inland: the top tips down toward the water
      const poly = quad(s0 + 0.004, s1 - 0.004, setback + fj, setback + fj + 0.42, pushA, pushB);
      const k = (0.84 + 0.3 * rd()) * (rd() < 0.12 ? 1.12 : 1), warm = (rd() - 0.45) * 0.08;
      addStone(mb.granite, { poly, top: { y: top + (r() - 0.5) * 0.012 - (pick ? 0.006 : 0), gx: fm.nx * lean, gz: fm.nz * lean }, bottom: top - h - 0.02, bevel: 0.003 + r() * 0.007, segs: 2, round: 0.005,
        chip: 0.35 + 0.45 * r(), chipSize: 0.012 + 0.016 * r(), sideJag: 0.006, sideRows: 4, sideJoints: true,
        sideEffl: ci === 0 ? 0.55 + 0.45 * rd() : ci === 1 ? 0.25 * rd() : 0,
        color: tintGranite(r).map((v, i) => v * (0.9 - ci * 0.05) * k * (1 + warm * [1, 0.3, -0.8][i])), edgeDark: 0.85, footDark: 0.7, uvRot: 0, uvOff: [r() * 20, r() * 20], rand: r(), topNoise: 0.004, topFreq: 4 });
    }
  });
  // short return walls at both ends, turning inland
  for (const end of [0, 1]) {
    const sE = end ? Lw : 0, dir = end ? 1 : -1;
    const f = F.at(sE);
    const ux = f.nx, uz = f.nz, tx = f.tx * dir, tz = f.tz * dir;
    const [bx, bz] = map(sE, face);
    const len = Math.min(1.6, umaxAt(sE) - face + 0.1);
    const rect = (a0, a1, t0, t1) => [[bx + ux * a0 + tx * t0, bz + uz * a0 + tz * t0], [bx + ux * a1 + tx * t0, bz + uz * a1 + tz * t0], [bx + ux * a1 + tx * t1, bz + uz * a1 + tz * t1], [bx + ux * a0 + tx * t1, bz + uz * a0 + tz * t1]];
    courses.slice(0, 3).forEach(([top, h], ci) => {
      let a = -0.02 + (ci % 2) * 0.2;
      while (a < len) {
        const l = Math.min(0.55 + r() * 0.4, len - a); if (l < 0.12) break;
        addStone(mb.granite, { poly: rect(a + 0.004, a + l - 0.004, -0.4, 0.0 + (r() - 0.5) * 0.015), top: { y: top + (r() - 0.5) * 0.01, gx: 0, gz: 0 }, bottom: top - h - 0.02,
          bevel: 0.004 + 0.006 * r(), segs: 2, round: 0.005, chip: 0.3 + 0.4 * r(), chipSize: 0.014, sideJoints: true, color: tintGranite(r).map((v) => v * (0.9 - ci * 0.05)), uvRot: 0, uvOff: [r() * 20, r() * 20], rand: r(), topNoise: 0.004, topFreq: 4 });
        a += l;
      }
    });
    addStone(mb.granite, { poly: rect(-0.04, len, -0.42, 0.04), top: { y: 0.035, gx: 0, gz: 0 }, bottom: -0.14, bevel: 0.005, segs: 2, round: 0.006,
      chip: 0.4, chipSize: 0.015, color: tintGranite(r), uvRot: 0, uvOff: [r() * 20, r() * 20], rand: r(), topNoise: 0.002, topFreq: 3 });
    // weathered boulders bedded against the earthen bank where the dressed wall ends: no cut soil face beside
    // the return wall; partly in the water (waterline algae band from the stone shader)
    for (let k = 0; k < 3; k++) {
      const a0 = [-0.02, 0.3, 0.68][k] + r() * 0.1, t0 = [0.24, 0.3, 0.42][k] + r() * 0.12;
      const cx = bx + ux * a0 + tx * t0, cz = bz + uz * a0 + tz * t0;
      const rx = 0.3 + 0.15 * r(), rz = 0.22 + 0.1 * r();
      const poly = blobOutline(cx, cz, rx, rz, Math.atan2(uz, ux) + (r() - 0.5) * 0.8, r, 22, 0.22);
      const g = L.groundHeight(cx, cz);
      const topY = Math.max(g, -0.95) + 0.07 + 0.1 * r();
      addStone(mb.granite, { poly, top: { y: topY, gx: (r() - 0.5) * 0.3, gz: (r() - 0.5) * 0.3 }, bottom: Math.min(g, -0.6) - 0.3,
        bevel: 0.012 + 0.014 * r(), segs: 2, dome: 0.08 + 0.06 * r(), topNoise: 0.028, topFreq: 2.6, topNoise2: 0.006, topFreq2: 9, topRings: [0.88, 0.7, 0.5, 0.28],
        chip: 0.7, chipSize: 0.03, sideJag: 0.06, sideRows: 4, color: tintGranite(r).map((v, i) => v * [0.5, 0.49, 0.45][i]), edgeDark: 0.8, footDark: 0.5,
        // rand chosen so the stone shader's tooling / pitting variants never land on a field boulder (r3b)
        uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: (Math.floor(r() * 13) + 0.72 + 0.26 * r()) / 13.7 });
    }
  }
  // coping 压顶: long slabs overhanging the face by ~4 cm
  let s = 0;
  while (s < Lw - 0.05) {
    let len = 0.95 + r() * 0.6; if (s + len > Lw - 0.4) len = Lw - s;
    const poly = quad(s + 0.004, s + len - 0.004, face - 0.04, face + 0.36);
    addStone(mb.granite, { poly, top: { y: 0.035 + (r() - 0.5) * 0.008, gx: 0, gz: 0 }, bottom: -0.14, bevel: 0.004 + 0.006 * r(), segs: 2, round: 0.006,
      chip: 0.3 + 0.4 * r(), chipSize: 0.012 + 0.012 * r(), color: tintGranite(r), uvRot: 0, uvOff: [r() * 20, r() * 20], rand: r(), topNoise: 0.002, topFreq: 3 });
    s += len;
  }
  // terrace behind the coping: granite 条石 rows parallel to the shore, up to the courtyard frame
  const uStart = face + 0.365;
  s = 0;
  while (s < Lw - 0.05) {
    let len = 0.7 + r() * 0.6; if (s + len > Lw - 0.25) len = Lw - s;
    const s0 = s, s1 = s + len; s = s1;
    const um0 = umaxAt(s0 + 0.01), um1 = umaxAt(s1 - 0.01);
    let u = uStart;
    while (u < Math.max(um0, um1) - 0.05) {
      const wdt = 0.32 + r() * 0.16;
      const ua = u + 0.004, ub = u + wdt - 0.004;
      u += wdt;
      const b0 = Math.min(ub, um0), b1 = Math.min(ub, um1);
      if (b0 - ua < 0.06 && b1 - ua < 0.06) continue;
      const poly = clipT([map(s0 + 0.004, ua), map(s1 - 0.004, ua), map(s1 - 0.004, Math.max(ua + 0.02, b1)), map(s0 + 0.004, Math.max(ua + 0.02, b0))]);
      if (poly.length < 3 || Math.abs(polyArea(poly)) < 0.02) continue;
      // r5: terrace slabs are puddle-capable (graniteLow); only the settled one (COURT.terracePool) holds water
      addStone(mb.graniteLow || mb.granite, { poly, top: { y: 0.03 + (r() - 0.5) * 0.008, gx: (r() - 0.5) * 0.008, gz: (r() - 0.5) * 0.008 }, depth: 0.14, bevel: 0.01, segs: 2, round: 0.006,
        color: tintGranite(r), uvRot: 0, uvOff: [r() * 20, r() * 20], rand: r(), topNoise: 0.002, topFreq: 4 });
    }
  }
}

