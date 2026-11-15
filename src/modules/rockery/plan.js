// 叠石 — site planning: where every stone goes. Pure functions over layout (no three.js).
//
//   planCompounds(L)          -> [{ key, mat, spec }]  bespoke SDF masses: east cliff (4 parts), hill outcrop bands, NE grotto
//   planInstances(L, dims)    -> { rocks:[{id,p,yaw,pitch,roll,s,tint,zone}], soils:[...] }
//
// Composition notes (叠山 after 环秀山庄): the pond face of the hill is a stacked lake-rock cliff that hugs the
// steep natural bank, courses breaking forward and back, an overhang lip over a water cave, a fissure from which the
// cliff pine leans out, a tall peak to the south, then the face steps down. The earth hill behind is 土石相间:
// stratified outcrop bands follow the contours (ledges & crevices for planting), the stepped paths are retained by
// bedded stones with big 蹬道 boulders at the turns. Shore rocks stand IN the water, the bank retained behind them.
// 黄石 is kept to the NE water source (a dark stratified cleft over the pond's tip) and the south-shore revetment.
import { rng, clamp, lerp, noise, resamplePolyline, distToPolyline, pointInPolygon, distToPolygonEdge } from '../../core/util.js';

// ----------------------------------------------------------------------------- geometry helpers
/** Arc-length parametrised polyline in xz with tangent and a consistent "inland" normal. */
export function makeLine(pts, inlandTest) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const Ltot = cum[cum.length - 1];
  let sign = 1;
  const at = (s) => {
    s = clamp(s, 0, Ltot);
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const seg = cum[hi] - cum[lo] || 1, t = (s - cum[lo]) / seg;
    const x = lerp(pts[lo][0], pts[hi][0], t), z = lerp(pts[lo][1], pts[hi][1], t);
    const a = pts[Math.max(0, lo - 3)], b = pts[Math.min(pts.length - 1, hi + 3)];
    let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    return { x, z, tx, tz, nx: -tz * sign, nz: tx * sign, s };
  };
  if (inlandTest) { const m = at(Ltot / 2); if (!inlandTest(m.x + m.nx * 0.5, m.z + m.nz * 0.5)) sign = -1; }
  return { L: Ltot, at };
}
/** Piecewise-linear profile lookup: keys [[k, v], ...] sorted by k. */
function prof(keys, k) {
  if (k <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) if (k <= keys[i][0]) { const t = (k - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]); return lerp(keys[i - 1][1], keys[i][1], t); }
  return keys[keys.length - 1][1];
}
const yawAlong = (tx, tz) => Math.atan2(-tz, tx);
function boundsOf(stones, pad = 0.3) {
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (const st of stones) {
    const e = Math.hypot(...st.h) + pad;
    for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], st.c[k] - e); mx[k] = Math.max(mx[k], st.c[k] + e); }
  }
  return { min: mn, max: mx };
}
/** Hill contour radius (from the hill centre) at angle th for ground height h (bisection on the terrain). */
function makeRadiusAt(L) {
  const { HILL, groundHeight } = L, C = HILL.center;
  return (th, h) => {
    let lo = HILL.plateauR * 0.5, hi = HILL.footR + 1.0;
    for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (groundHeight(C[0] + Math.cos(th) * m, C[1] + Math.sin(th) * m) > h) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };
}
function downhillAt(L, x, z) {
  const e = 0.4, gx = L.groundHeight(x + e, z) - L.groundHeight(x - e, z), gz = L.groundHeight(x, z + e) - L.groundHeight(x, z - e);
  const l = Math.hypot(gx, gz) || 1; return [-gx / l, -gz / l];
}
const trunkList = (L) => L.SPECIMENS.filter((s) => !['magnolia', 'banana'].includes(s.sp) || !L.ROCKS.planters.some((p) => Math.hypot(p.pos[0] - s.pos[0], p.pos[1] - s.pos[1]) < 0.3));

// ----------------------------------------------------------------------------- compounds
/** East cliff (four overlapping parts) + hill outcrop bands + NE inlet grotto. */
export function planCompounds(L) {
  const { POND, WATER_Y, groundHeight, shoreDistance, PATHS, SPECIMENS } = L;
  const r = rng(20250);
  const out = [];
  // ---- the cliff front line: east shore between the inlet bridge and the south shore
  let i0 = -1, i1 = -1;
  for (let i = 0; i < POND.length; i++) {
    const [x, z] = POND[i];
    if (x > 9.6 && z > -2.75 && z < 9.45) { if (i0 < 0) i0 = i; i1 = i; }
  }
  const front = POND.slice(i0, i1 + 1);
  const line = makeLine(front, (x, z) => shoreDistance(x, z) > 0);
  const hillUp = PATHS.find((p) => p.id === 'hillUp').pts;
  // top of the face (world y) by z, north -> south
  const TOP = [[-2.8, 0.35], [-2.0, 0.9], [-1.3, 0.65], [-0.9, 0.3], [1.3, 0.3], [2.0, 1.6], [2.7, 2.6], [3.3, 3.2], [4.4, 3.05],
    [5.0, 3.4], [5.9, 3.15], [6.5, 3.75], [7.0, 3.55], [7.6, 2.9], [8.3, 2.1], [8.9, 1.35], [9.5, 0.55]];
  const OVER = [[2.9, 0], [3.2, 0.55], [4.3, 0.6], [4.6, 0], [7.05, 0], [7.25, 0.4], [7.75, 0.35], [7.95, 0]]; // overhang of the top course
  const stones = [];
  const pine = SPECIMENS.find((s) => s.sp === 'pine' && s.pos[0] < 14);
  const maple = SPECIMENS.find((s) => s.sp === 'maple' && s.pos[1] < 2 && s.pos[0] > 12);
  const baseY = WATER_Y - 0.55;
  let y = baseY;
  for (let c = 0; c < 9; c++) {
    const ch = c === 0 ? r.range(0.8, 1.0) : r.range(0.55, 0.9);
    let s = -r.range(0.1, 1.2), placed = 0;
    while (s < line.L) {
      const vertical = c > 0 && r() < (c > 1 ? 0.42 : 0.3);
      const len = vertical ? r.range(0.7, 1.05) : r.range(1.1, 2.0);
      const sc = clamp(s + len / 2, 0.15, line.L - 0.1);
      const P = line.at(sc);
      const top = prof(TOP, P.z) + 0.22 * noise.noise2(sc * 0.7, 3.3);
      let h = vertical ? r.range(1.3, 2.0) : ch * r.range(0.85, 1.18);
      if (y + 0.28 < top) {
        h = Math.min(h, top - y + 0.12);
        if (h > 0.3) {
          const D = vertical ? r.range(0.85, 1.2) : r.range(1.3, 2.2);
          // buttresses & recesses along the face, slight lean-back with height
          let protr = 0.26 * noise.noise2(sc * 0.55 + 3, c * 0.9) + 0.11 * noise.noise2(sc * 1.9, c * 3.1 + 7) + r.range(-0.07, 0.07) - 0.04 * c;
          if (vertical) protr += 0.08;
          const ov = prof(OVER, P.z);
          if (ov > 0 && y + h > top - 0.35) protr += ov;
          const wet = c === 0 ? 0.5 : c === 1 ? 0.3 : 0.12;   // the face rises straight out of the water
          const inl = D / 2 - protr - wet;
          stones.push({
            t: 't', c: [P.x + P.nx * inl, y + h / 2, P.z + P.nz * inl], h: [len / 2, h / 2, D / 2],
            yaw: yawAlong(P.tx, P.tz) + r.range(-0.25, 0.25), pitch: r.range(-0.09, 0.09), roll: r.range(-0.11, 0.11),
            seed: Math.floor(r() * 1e9), worm: c >= 2 && r() < 0.14 ? r.range(0.35, 0.6) : 0, flat: !vertical && r() < 0.6, z: P.z,
          });
          placed++;
        }
      }
      s += len * r.range(0.78, 0.92);
    }
    y += ch * 0.86;
    if (!placed) break;
  }
  // backfill: stepped ledges climbing from the cliff crest into the hill (stones half-buried in the slope)
  for (let s = 0.3; s < line.L; s += r.range(0.8, 1.25)) {
    const P = line.at(s);
    if (P.z < 1.6 || P.z > 9.0) continue;
    for (const depth of [r.range(1.6, 2.0), r.range(2.5, 3.1), r.range(3.5, 4.0)]) {
      if (r() < 0.3) continue;
      const x = P.x + P.nx * depth, z = P.z + P.nz * depth;
      if (distToPolyline(x, z, hillUp) < 1.3) continue;
      if (Math.hypot(x - 18, z - 8) < 3.6) continue;
      const g = groundHeight(x, z);
      const hh = r.range(0.6, 1.0), len = r.range(0.9, 1.5), D = r.range(0.9, 1.4);
      stones.push({ t: 't', c: [x, g + r.range(0.1, 0.4) - hh / 2, z], h: [len / 2, hh / 2, D / 2], yaw: yawAlong(P.tx, P.tz) + r.range(-0.5, 0.5),
        pitch: r.range(-0.1, 0.1), roll: r.range(-0.12, 0.12), seed: Math.floor(r() * 1e9), flat: true, worm: r() < 0.2 ? 0.4 : 0, z });
    }
  }
  // maple bay: tall stones behind the maple, framing the west side of the hill path
  // r6 (a5-detail#0 d05): the first stone starts 0.3 m further north and 6 cm further from the path (the visitor stepping off the
  // hillUp landing at (14, -1.8) stood 15-20 cm from its face: near-plane slices read as 'flat black facets and a shard')
  for (const z of [-0.85, -0.2, 0.75, 1.6]) {
    let px = 16; let best = 1e9;
    for (let x = 13; x < 17.5; x += 0.05) { const d = distToPolyline(x, z, hillUp); if (d < best) { best = d; px = x; } }
    const rr = r.range(0.42, 0.55);
    const x = px - (0.55 + (z < -0.5 ? 0.38 : 0.32) + rr) - r.range(0, 0.15);
    if (maple && Math.hypot(x - maple.pos[0], z - maple.pos[1]) < 0.75 + rr) continue;
    const g = groundHeight(x, z), hh = r.range(1.2, 1.75) * (z > 1 ? 1.15 : 1);
    stones.push({ t: 't', c: [x, g - 0.3 + hh / 2, z], h: [rr, hh / 2, rr * 0.85], yaw: r.range(0, 6.28), pitch: r.range(-0.06, 0.06), roll: r.range(-0.12, 0.12),
      seed: Math.floor(r() * 1e9), worm: r.range(0.35, 0.6), z });
  }
  // keep-out volumes for trunks (the cliff pine grows out of a fissure; the maple stands at the cliff foot)
  const clearings = [];
  if (pine) {
    const [px, pz] = pine.pos, lx = (pine.lean || [-1, 0])[0], lz = (pine.lean || [-1, 0])[1];
    clearings.push({ a: [px, -0.8, pz], b: [px + 0.05, 3.9, pz + 0.02], r: 0.42 });
    clearings.push({ a: [px, -0.2, pz], b: [px + lx * 1.9, 3.6, pz + lz * 1.9], r: 0.5 });
  }
  if (maple) clearings.push({ a: [maple.pos[0], 0.0, maple.pos[1]], b: [maple.pos[0] - 0.7, 4.2, maple.pos[1] + 0.25], r: 0.7 });
  // water cave under the overhang, and two windows through the lip
  const holes = [], noClip = [];
  {
    const P = line.at(nearestS(line, 3.85));
    const a = [P.x - P.nx * 1.0, WATER_Y + 0.12, P.z - P.nz * 1.0], b = [P.x + P.nx * 1.1, WATER_Y + 0.25, P.z + P.nz * 1.1];
    holes.push({ a, b, r: 0.6, k: 0.07, floor: true });   // r6 fix1 (verifier I2 'melted drooping overhangs'): blend .18 -> .07 = a crisp, eroded cave lip
    noClip.push({ a, b, r: 1.5 });
    for (const zz of [3.35, 4.15]) {
      const Q = line.at(nearestS(line, zz)), yt = prof(TOP, zz) - 0.6;
      holes.push({ a: [Q.x - Q.tx * 0.9 - Q.nx * 0.15, yt, Q.z - Q.tz * 0.9 - Q.nz * 0.15], b: [Q.x + Q.tx * 0.9 - Q.nx * 0.05, yt + 0.12, Q.z + Q.tz * 0.9 - Q.nz * 0.05], r: 0.19, k: 0.035 });   // r6 fix1: .08 -> .035 (crisp window lips)
    }
  }
  // drip points: front lip of the overhangs
  const drips = [];
  for (const [z0, z1] of [[3.2, 4.3], [7.25, 7.75]]) {
    const pts = [];
    for (let z = z0; z <= z1 + 1e-6; z += 0.18) { const Q = line.at(nearestS(line, z)); const ov = prof(OVER, z); pts.push([Q.x - Q.nx * (ov - 0.05), prof(TOP, z) - 0.62, Q.z - Q.nz * (ov - 0.05)]); }
    drips.push(pts);
  }
  // split into four overlapping parts (parallel generation, better culling & LOD)
  const parts = [[-3.2, 1.3], [1.0, 4.5], [4.2, 7.3], [7.0, 10.2]];
  parts.forEach(([z0, z1], pi) => {
    const mine = stones.filter((st) => st.z >= z0 && st.z < z1);
    if (!mine.length) return;
    const b = boundsOf(mine, 0.3);
    b.min[1] = Math.max(b.min[1], WATER_Y - 1.2);
    out.push({ key: 'cliff' + pi, mat: 'taihu', spec: { stones: mine, holes, clearings, noClip, cell: 0.028, clipGround: 0.22, bounds: b, aoScale: 0.5 } });
  });
  out.drips = drips;
  out.cliffStones = stones;
  for (const c of planOutcrops(L, rng(31337), stones)) out.push(c);
  out.push(planInlet(L, r));
  return out;
}
function nearestS(line, z) {
  let best = 0, bd = 1e9;
  for (let s = 0; s <= line.L; s += 0.05) { const d = Math.abs(line.at(s).z - z); if (d < bd) { bd = d; best = s; } }
  return best;
}

/**
 * 土石相间: stratified lake-rock outcrop bands following the hill contours. Each band = one compound mass of bedded,
 * flat-topped stones in one or two staggered courses; the soil behind each course forms a planting ledge.
 */
function planOutcrops(L, r, cliffStones = []) {
  const { HILL, groundHeight, isClear, ROCKS, PAVILION } = L;
  const C = HILL.center, radiusAt = makeRadiusAt(L);
  const trunks = trunkList(L);
  const cliffZone = ROCKS.cliffZone, inletZone = ROCKS.inletRocks;
  const nearCliff = (x, z, rr) => cliffStones.some((st) => Math.hypot(x - st.c[0], z - st.c[2]) < Math.max(st.h[0], st.h[2]) * 0.8 + rr);
  const okAt = (x, z, rr, crest) => isClear(x, z, rr) && !trunks.some((t) => Math.hypot(x - t.pos[0], z - t.pos[1]) < rr + 0.6)
    && (crest ? !nearCliff(x, z, rr) && x > 13.6 : !(pointInPolygon(x, z, cliffZone) || distToPolygonEdge(x, z, cliffZone) < 0.8))
    && !(pointInPolygon(x, z, inletZone) || distToPolygonEdge(x, z, inletZone) < 0.6)
    && Math.hypot(x - PAVILION.center[0], z - PAVILION.center[1]) > PAVILION.columnRadius + 1.1;
  // [key, theta0 (deg), theta1, contour height, courses]   theta from +x toward +z (south), centre = hill centre
  const BANDS = [
    ['hillS', 58, 112, 1.05, 2], ['hillS2', 70, 104, 2.45, 1], ['hillSW', 128, 158, 2.0, 2],
    ['hillE', -32, 38, 1.15, 2], ['hillE2', -10, 20, 2.6, 1], ['hillNE', -100, -48, 1.55, 2], ['hillN', -150, -122, 2.1, 1],
    ['hillW', 214, 250, 2.7, 2, true], ['hillW2', 198, 238, 3.5, 1, true],
  ];
  const out = [];
  for (const [key, a0, a1, h0, courses, crest] of BANDS) {
    const stones = [];
    for (let course = 0; course < courses; course++) {
      const h = h0 + course * r.range(0.45, 0.65);
      let th = (a0 + r.range(0, 6)) * Math.PI / 180;
      const end = a1 * Math.PI / 180;
      let run = 0;
      while (th < end) {
        const R = radiusAt(th, h);
        const len = r.range(0.85, 1.65) * (course ? 0.85 : 1);
        const cx = C[0] + Math.cos(th) * R, cz = C[1] + Math.sin(th) * R;
        th += (len * r.range(0.8, 0.95)) / R;
        // natural breaks in the band (not a wall): ~1/4 gaps
        if (run > 2 && r() < 0.28) { run = 0; th += r.range(0.6, 1.4) / R; continue; }
        const [dx, dz] = downhillAt(L, cx, cz);
        const D = r.range(0.8, 1.25);
        const x = cx + dx * D * 0.12, z = cz + dz * D * 0.12;
        if (!okAt(x, z, len * 0.32, crest)) { run = 0; continue; }
        const up = groundHeight(x - dx * D * 0.45, z - dz * D * 0.45), dn = groundHeight(x + dx * D * 0.5, z + dz * D * 0.5);
        const top = up + r.range(0.04, 0.28) + (r() < 0.15 ? r.range(0.2, 0.45) : 0);
        const bottom = dn - 0.25;
        let hh = clamp((top - bottom) / 2, 0.22, 0.75);
        const yaw = yawAlong(-dz, dx) + r.range(-0.18, 0.18);
        stones.push({ t: 't', c: [x, top - hh, z], h: [len / 2, hh, D / 2], yaw, pitch: r.range(-0.05, 0.05) - 0.06, roll: r.range(-0.07, 0.07),
          seed: Math.floor(r() * 1e9), flat: true, worm: r() < 0.18 ? r.range(0.3, 0.5) : 0, join: 0.06 });
        run++;
      }
    }
    if (stones.length < 2) continue;
    out.push({ key, mat: 'taihu', spec: { stones, cell: 0.024, clipGround: 0.2, bounds: boundsOf(stones, 0.3), aoScale: 0.4, dripScale: 0.9 } });   // r5: 3 -> 2.4 cm (path-side bands seen at 1-3 m)
  }
  return out;
}

/** NE water source: the pond's tip runs on under a 黄石 lintel into a dark grotto; the water seems to issue from a cleft. */
function planInlet(L, r) {
  const { WATER_Y, groundHeight, BRIDGES } = L;
  const M = [16.05, -6.62];                           // centre of the arm at the cave mouth
  const u = [0.969, -0.247], nN = [-0.247, -0.969];   // into the cleft / across toward the north bank
  const P = (a, b) => [M[0] + u[0] * a + nN[0] * b, M[1] + u[1] * a + nN[1] * b];
  const yawU = yawAlong(u[0], u[1]);
  const bridge = BRIDGES.inlet;
  const stones = [];
  // st(a, b, top, length along u, depth across, opts)
  const st = (a, b, top, len, dep, o = {}) => {
    const [x, z] = P(a, b);
    if (distToPolyline(x, z, bridge.path) < bridge.width / 2 + 0.25 + Math.max(len, dep) * 0.45) return;
    const g = Math.min(groundHeight(x, z), 0.1);
    const base = o.base ?? Math.min(g - 0.25, WATER_Y - 0.45);
    const hh = (top - base) / 2;
    const f = r.range(0.9, 1.1);
    stones.push({ t: 'y', c: [x, base + hh, z], h: [len / 2 * f, hh, dep / 2 / f], yaw: yawU + (o.yaw ?? r.range(-0.25, 0.25)) + (o.across ? Math.PI / 2 : 0),
      pitch: o.pitch ?? r.range(-0.06, 0.06), roll: o.roll ?? r.range(-0.08, 0.08), seed: Math.floor(r() * 1e9), round: 0.035, layers: o.layers, cracks: o.cracks });
  };
  // approach: low bedded ledges along both banks of the arm
  st(-1.55, 1.25, -0.1, 1.1, 0.9); st(-0.95, 1.35, 0.18, 0.9, 0.85, { base: -0.7 });
  st(-1.6, -1.15, 0.02, 1.0, 0.85); st(-0.95, -1.25, -0.2, 0.8, 0.7);
  // the mouth: two piers standing in the water carrying a long lintel slab; the dark grotto behind
  st(-0.12, 0.98, 0.3, 0.8, 0.75, { layers: 3 }); st(-0.12, -0.98, 0.26, 0.8, 0.75, { layers: 3 });
  { const [x, z] = P(-0.08, 0.0); stones.push({ t: 'y', c: [x, 0.43, z], h: [0.4, 0.2, 1.3], yaw: yawU + 0.05, pitch: 0.0, roll: 0.03, seed: Math.floor(r() * 1e9), round: 0.03, layers: 2, cracks: 1 }); }
  // the grotto: side walls and roof slabs over the water, stepping up and back into a mound
  st(0.45, 0.85, 0.5, 0.9, 0.75, { base: -0.75 }); st(0.5, -0.82, 0.45, 0.9, 0.7, { base: -0.75 });
  { const [x, z] = P(0.55, 0.0); stones.push({ t: 'y', c: [x, 0.5, z], h: [0.5, 0.17, 1.15], yaw: yawU - 0.08, pitch: 0.02, roll: -0.04, seed: Math.floor(r() * 1e9), round: 0.03, layers: 2, cracks: 1 }); }
  st(1.05, 0.6, 0.55, 0.8, 0.7, { base: -0.6 }); st(1.1, -0.6, 0.5, 0.8, 0.7, { base: -0.6 });
  { const [x, z] = P(1.1, 0.0); stones.push({ t: 'y', c: [x, 0.58, z], h: [0.45, 0.16, 0.9], yaw: yawU + 0.1, pitch: -0.02, roll: 0.05, seed: Math.floor(r() * 1e9), round: 0.03, layers: 2, cracks: 0 }); }
  // the back wall: two tall bedded blocks with a narrow dark cleft between them — the water's source
  st(1.6, 0.42, 1.25, 0.7, 0.7, { base: -0.7, layers: 4 }); st(1.62, -0.4, 1.15, 0.7, 0.7, { base: -0.7, layers: 4 });
  // the mass over and around: stepping up to a crest, then down the far side
  st(0.05, 0.3, 0.95, 1.0, 1.1, { base: 0.55 }); st(0.6, 0.15, 1.1, 1.1, 1.4, { base: 0.62, across: true });
  st(1.2, 0.05, 1.45, 0.9, 1.0, { base: 0.68 }); st(0.3, 1.45, 0.9, 1.2, 1.0, { base: -0.5 }); st(0.35, -1.4, 0.8, 1.1, 0.95, { base: -0.5 });
  st(1.1, 1.35, 1.0, 1.1, 0.9, { base: -0.3 }); st(1.2, -1.3, 0.9, 1.0, 0.9, { base: -0.3 });
  st(2.05, 0.75, 0.85, 1.0, 1.0, { base: -0.3 }); st(2.1, -0.6, 0.7, 1.0, 1.0, { base: -0.3 }); st(2.5, 0.05, 0.55, 1.1, 1.2, { base: -0.3, across: true });
  st(1.75, 0.0, 1.6, 0.6, 0.6, { base: 1.05, layers: 2 });   // crest stone
  // the wisteria rock standing in the water before the mouth (vines module climbs it)
  { const x = 15.6, z = -5.8; stones.push({ t: 'y', c: [x, -0.5, z], h: [0.4, 0.38, 0.34], yaw: 0.6, pitch: 0.03, roll: -0.05, seed: Math.floor(r() * 1e9), round: 0.035, layers: 2 }); }
  // grotto void: the water continues in; the cleft behind is a narrow slot that runs back into darkness
  const a = P(-0.75, 0.0), b = P(1.35, 0.03), c0 = P(1.6, 0.0), c1 = P(2.4, 0.02);
  const holes = [
    { a: [a[0], WATER_Y + 0.12, a[1]], b: [b[0], WATER_Y + 0.18, b[1]], r: 0.58, k: 0.12, floor: true },
    { a: [c0[0], WATER_Y - 0.1, c0[1]], b: [c0[0], 1.0, c0[1]], r: 0.1, k: 0.04 },
    { a: [c0[0], WATER_Y + 0.05, c0[1]], b: [c1[0], WATER_Y + 0.3, c1[1]], r: 0.16, k: 0.05 },
  ];
  const noClip = [{ a: [a[0], WATER_Y, a[1]], b: [c1[0], WATER_Y, c1[1]], r: 1.3 }];
  const bounds = boundsOf(stones, 0.3);
  bounds.min[1] = Math.max(bounds.min[1], WATER_Y - 1.0);
  const res = { key: 'inlet', mat: 'yellow', spec: { stones, holes, noClip, cell: 0.025, clipGround: 0.2, bounds, aoScale: 0.8, dripScale: 0.8 } };
  res.drip = [P(-0.48, -0.75), P(-0.48, -0.2), P(-0.48, 0.35), P(-0.48, 0.8)].map(([x, z]) => [x, 0.22, z]);
  return res;
}

// ----------------------------------------------------------------------------- instanced rocks
const POOL = {
  shoreBig: [['tMoundD', 3], ['tMoundA', 2.5], ['tSlab', 1.5], ['tMoundC', 1.5]],
  shoreMid: [['tMoundA', 2], ['tMoundB', 3], ['tMoundC', 2], ['tLedge', 2], ['tSlab', 1]],
  yBig: [['yBlockA', 2], ['ySlabA', 2.5], ['yBlockB', 1]],
  yMid: [['yBlockA', 2], ['ySlabA', 2], ['ySlabB', 2.5], ['yBlockB', 0.8]],
  yBack: [['ySlabA', 2], ['ySlabB', 2], ['yBlockA', 1.5], ['ySmall', 1]],
  mound: [['tMoundA', 3], ['tMoundB', 3], ['tMoundC', 3], ['tLedge', 2], ['tSlab', 1], ['tSmallA', 1], ['tSmallB', 1]],
  peak: [['tPeakA', 1], ['tPeakB', 1], ['tPeakC', 1.3]],
  small: [['tSmallA', 1], ['tSmallB', 1], ['tSmallC', 1], ['tCobble', 0.6]],
  path: [['tLedge', 2.5], ['tSlab', 1], ['tMoundB', 1.5], ['tSmallA', 1.5], ['tSmallB', 1.5], ['tSmallC', 1], ['tMoundC', 0.8]],
  boulder: [['tMoundD', 2.5], ['tMoundA', 1.5], ['tMoundC', 1.2], ['tMoundB', 1]],
};
function pickW(r, list) { let t = 0; for (const [, w] of list) t += w; let x = r() * t; for (const [id, w] of list) { x -= w; if (x <= 0) return id; } return list[0][0]; }

/** Scale a library rock to target extents (length along local x, height, depth) with bounded anisotropy. */
function fit(dims, id, Lt, Ht, Dt) {
  const d = dims[id];
  const s0 = Lt / d[0];
  return [s0, clamp(Ht / d[1], s0 * 0.65, s0 * 1.45), clamp((Dt ?? Lt * 0.75) / d[2], s0 * 0.7, s0 * 1.35)];
}
/** Fit a rock between `base` and `top`; if the bounded-anisotropy scale cannot reach, keep the top and raise the base. */
function fitTop(dims, id, Lt, top, base, Dt) {
  const s = fit(dims, id, Lt, top - base, Dt);
  const h = dims[id][1] * s[1];
  return { s, y: Math.max(base, top - h) };
}

export function planInstances(L, dims, compounds) {
  const rocks = [], soils = [];
  let r = rng(4711);
  const { POND, WATER_Y, groundHeight, shoreDistance, isClear, COURTYARD, BRIDGES, ROCKS, PATHS, HILL, GARDEN } = L;
  const trunks = trunkList(L);
  const nearTrunk = (x, z, rr, m = 0.55) => trunks.some((t) => Math.hypot(x - t.pos[0], z - t.pos[1]) < rr + m);
  const add = (o) => { const R = { tint: r(), ...o }; rocks.push(R); return R; };
  const cliffZone = ROCKS.cliffZone, inletZone = ROCKS.inletRocks;
  const inZone = (x, z, poly, m) => pointInPolygon(x, z, poly) || distToPolygonEdge(x, z, poly) < m;

  // =========================================================== 1. pond shore 驳岸 — stones stand IN the water
  const pts = resamplePolyline(POND, 0.12, true);
  const N = pts.length;
  const bridgeEnds = Object.values(BRIDGES).flatMap((b) => [b.path[0], b.path[b.path.length - 1]]);
  const classify = (x, z) => {
    if (inZone(x, z, cliffZone, 0.3)) return 0;
    if (inZone(x, z, inletZone, 0.4)) return 0;
    if (pointInPolygon(x, z, COURTYARD.poly) || distToPolygonEdge(x, z, COURTYARD.poly) < 0.7) return 0;
    if (pointInPolygon(x, z, COURTYARD.terrace) || distToPolygonEdge(x, z, COURTYARD.terrace) < 0.5) return 0;
    if (x > -9.3 && x < -2.1 && z < -1.2) return 0;          // dressed-stone landing below the forecourt (terrain)
    if (x > -17.4 && x < -13.2 && z > 2 && z < 6.6) return 0;  // 水榭 piers
    if (bridgeEnds.some((e) => Math.hypot(x - e[0], z - e[1]) < 0.9)) return 0;
    for (const b of Object.values(BRIDGES)) if (distToPolyline(x, z, b.path) < b.width / 2 + 0.35) return 0;
    if (z > 8.2 && x > -10.6 && x < 9.9) return 2;   // south shore: 黄石 revetment
    return 1;                                          // lake rock
  };
  const cls = pts.map(([x, z]) => classify(x, z));
  const P = (i) => {
    const a = pts[(i - 3 + N) % N], b = pts[(i + 3) % N], p = pts[((i % N) + N) % N];
    let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    let nx = -tz, nz = tx;
    if (shoreDistance(p[0] + nx * 0.4, p[1] + nz * 0.4) < 0) { nx = -nx; nz = -nz; }
    return { x: p[0], z: p[1], tx, tz, nx, nz };
  };
  // 石矶: flat slabs jutting into the water at chosen spots (low, a step above the water for leaning over the koi)
  const JI = [[9.1, -3.1, 1], [-1.2, 11.5, 2], [-13.6, 8.42, 1], [5.2, 10.95, 2], [-16.2, 0.9, 1], [2.6, -2.85, 1], [-6.6, 10.0, 2]];
  const jiIdx = JI.map(([x, z]) => { let bi = 0, bd = 1e9; pts.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - z); if (d < bd) { bd = d; bi = i; } }); return bi; });
  for (let k = 0; k < JI.length; k++) {
    const i = jiIdx[k], Q = P(i), yel = JI[k][2] === 2;
    if (cls[i] === 0) continue;
    const id = yel ? 'ySlabA' : (k % 2 ? 'tLedge' : 'tSlab');
    const Lt = r.range(1.4, 1.9);
    const off = -Lt * r.range(0.25, 0.35);
    const x = Q.x + Q.nx * off, z = Q.z + Q.nz * off;
    if (!isClear(x, z, 0.3, { water: true })) continue;
    const base = WATER_Y - 0.45, top = WATER_Y + r.range(0.12, 0.2);
    const F = fitTop(dims, id, Lt, top, base, Lt * 0.6);
    add({ id, p: [x, F.y, z], yaw: yawAlong(Q.nx, Q.nz) + r.range(-0.3, 0.3), pitch: r.range(-0.03, 0.03), roll: r.range(-0.03, 0.03), s: F.s, zone: 'ji' });
    for (let d = -3; d <= 3; d++) cls[(i + d + N) % N] = -1; // reserved (r5: +-0.84 -> +-0.36 m: the revetment runs up to the 矶, detail#13)
  }
  let i = 0, steps = 0;
  while (i < N && steps++ < 6000) {
    if (cls[i] <= 0) { i++; continue; }
    let runLeft = r.range(2.5, 7.5);
    let k = 0;
    while (runLeft > 0 && i < N && cls[i] > 0) {
      const yel = cls[i] === 2;
      // 大小错落: a principal stone every few, small fillers between
      const role = k % 3 === 0 && r() < 0.85 ? 'big' : r() < 0.3 ? 'fill' : 'mid';
      k++;
      let id;
      if (role === 'fill') id = yel ? 'ySmall' : pickW(r, POOL.small);
      else if (role === 'big') id = pickW(r, yel ? POOL.yBig : POOL.shoreBig);
      else id = pickW(r, yel ? POOL.yMid : POOL.shoreMid);
      let small = id === 'tCobble' || id.startsWith('tSmall') || id === 'ySmall';
      let Lt = small ? r.range(0.4, 0.68) : role === 'big' ? r.range(1.4, 2.2) : yel ? r.range(0.95, 1.5) : r.range(0.8, 1.3);
      let ic = Math.min(N - 1, i + Math.round(Lt / 2 / 0.12));
      // r5 (detail#13): a short stretch (between a 矶 and a bridge end) gets a filler stone instead of nothing
      if (cls[ic] <= 0 && !small) { id = yel ? 'ySmall' : pickW(r, POOL.small); small = true; Lt = r.range(0.4, 0.6); ic = Math.min(N - 1, i + Math.round(Lt / 2 / 0.12)); }
      if (cls[ic] <= 0) { i = ic + 1; break; }
      const Q = P(ic);
      // 进出: the line breaks forward and back; the stone stands in the water, its back retaining the bank
      const inout = 0.28 * noise.noise2(Q.x * 0.55 + 4.1, Q.z * 0.55) + (role === 'big' ? -0.12 : role === 'fill' ? r.range(-0.25, 0.2) : 0);
      const Dt = yel ? Math.min(1.3, Lt * r.range(0.65, 0.85)) : Lt * r.range(0.7, 0.95);
      const off = -0.12 + inout;                      // centre near the visible waterline (~0.18 m inside the polygon)
      const x = Q.x + Q.nx * off, z = Q.z + Q.nz * off;
      // 高低起伏: slow swell along the shore + per-stone variation, occasional upright accent
      const sNoise = 0.5 + 0.5 * noise.noise2(Q.x * 0.28, Q.z * 0.28);
      let hA = 0.24 + 0.38 * sNoise + r.range(-0.1, 0.1);
      if (role === 'big') hA += r.range(0.1, 0.35);
      if (role === 'big' && !yel && r() < 0.2) hA += r.range(0.35, 0.65);
      if (small) hA *= 0.55;
      const bank = groundHeight(Q.x + Q.nx * (off + Dt * 0.48), Q.z + Q.nz * (off + Dt * 0.48));
      const floor = groundHeight(Q.x + Q.nx * (off - Dt * 0.45), Q.z + Q.nz * (off - Dt * 0.45));
      const base = Math.min(floor, WATER_Y - (yel ? 0.3 : 0.38)) - 0.06;
      const top = Math.max(WATER_Y + hA, bank + r.range(0.06, 0.3) * (small ? 0.4 : 1));
      if (!nearTrunk(x, z, Lt * 0.45) && isClear(x, z, Lt * 0.22, { water: true })) {
        const jit = yel ? 0.12 : 0.32;
        const F = fitTop(dims, id, Lt, top, base, Dt);
        add({ id, p: [x, F.y, z], yaw: yawAlong(Q.tx, Q.tz) + (r() < 0.5 ? 0 : Math.PI) + r.range(-jit, jit), pitch: r.range(-0.05, 0.05), roll: r.range(-0.06, 0.06),
          s: F.s, zone: 'shore' });
        // a loose stone in the water just off the face
        if (!yel && role !== 'fill' && r() < 0.16) {
          const id3 = pickW(r, POOL.small), L3 = r.range(0.35, 0.6), o3 = off - Dt * 0.5 - r.range(0.1, 0.35);
          const x3 = Q.x + Q.nx * o3 + Q.tx * r.range(-0.4, 0.4), z3 = Q.z + Q.nz * o3 + Q.tz * r.range(-0.4, 0.4);
          if (isClear(x3, z3, 0.15, { water: true })) {
            const F3 = fitTop(dims, id3, L3, WATER_Y + r.range(0.04, 0.2), WATER_Y - 0.5, L3 * 0.8);
            add({ id: id3, p: [x3, F3.y, z3], yaw: r.range(0, 6.28), pitch: r.range(-0.1, 0.1), roll: r.range(-0.1, 0.1), s: F3.s, zone: 'shoreW' });
          }
        }
        // second course behind, retaining the bank
        if (r() < (yel ? 0.6 : role === 'big' ? 0.4 : 0.2) || bank > WATER_Y + 0.45) {
          const id2 = pickW(r, yel ? POOL.yBack : POOL.small.concat([['tLedge', 1.5], ['tMoundB', 1]]));
          const L2 = yel ? r.range(0.8, 1.3) : r.range(0.5, 0.95), o2 = off + Dt * 0.5 + r.range(0.0, 0.25);
          const x2 = Q.x + Q.nx * o2 + Q.tx * r.range(-0.3, 0.3), z2 = Q.z + Q.nz * o2 + Q.tz * r.range(-0.3, 0.3), g2 = groundHeight(x2, z2);
          if (isClear(x2, z2, L2 * 0.3, { water: true }) && !nearTrunk(x2, z2, L2 * 0.4)) {
            const top2 = Math.max(groundHeight(x2 + Q.nx * L2 * 0.35, z2 + Q.nz * L2 * 0.35) + r.range(0.08, 0.32), top + 0.04);
            const F2 = fitTop(dims, id2, L2, top2, g2 - 0.28, L2 * 0.8);
            add({ id: id2, p: [x2, F2.y, z2], yaw: yawAlong(Q.tx, Q.tz) + r.range(-0.6, 0.6), pitch: r.range(-0.08, 0.08), roll: r.range(-0.08, 0.08),
              s: F2.s, zone: 'shore2' });
          }
        }
      }
      const adv = Math.max(2, Math.round(Lt * r.range(0.6, 0.82) / 0.12));
      i += adv; runLeft -= adv * 0.12;
    }
    // earth / planting gaps (irises, reeds). r5 (detail#13): shorter and rarer long gaps (the west bay read as a bare silt
    // band), and a broken beach of half-sunk cobbles in the longer ones so the revetment line never just stops
    const gap = r() < 0.16 ? r.range(0.9, 1.5) : r.range(0.2, 0.6);
    if (gap > 0.7) {
      for (let q = 0.3; q < gap - 0.2; q += r.range(0.3, 0.5)) {
        const ig = Math.min(N - 1, i + Math.round(q / 0.12));
        if (cls[ig] <= 0) break;
        const Q = P(ig), id4 = r() < 0.6 ? 'tCobble' : pickW(r, POOL.small), L4 = r.range(0.25, 0.45), o4 = -0.1 + r.range(-0.15, 0.2);
        const x4 = Q.x + Q.nx * o4, z4 = Q.z + Q.nz * o4;
        if (!isClear(x4, z4, 0.1, { water: true }) || nearTrunk(x4, z4, 0.2)) continue;
        const F4 = fitTop(dims, id4, L4, WATER_Y + r.range(-0.02, 0.12), WATER_Y - 0.35, L4 * 0.8);
        add({ id: id4, p: [x4, F4.y, z4], yaw: r.range(0, 6.28), pitch: r.range(-0.12, 0.12), roll: r.range(-0.12, 0.12), s: F4.s, zone: 'shoreW' });
      }
    }
    i += Math.round(gap / 0.12);
  }

  // =========================================================== 2. hill: pavilion ring, path retaining & 蹬道 boulders, foot outcrops
  r = rng(9001);
  const C = HILL.center;
  const placeOnSlope = (id, x, z, Lt, Ht, Dt, sinkFrac, yaw, zone, extra = {}) => {
    const d = dims[id];
    const sc = fit(dims, id, Lt, Ht, Dt);
    const rx = d[0] * sc[0] / 2, rz = d[2] * sc[2] / 2;
    // lowest ground under the footprint so the uphill side is buried, not the downhill side floating
    let gmin = groundHeight(x, z);
    for (let a = 0; a < 6.28; a += 1.05) gmin = Math.min(gmin, groundHeight(x + Math.cos(a) * rx * 0.8, z + Math.sin(a) * rz * 0.8));
    add({ id, p: [x, gmin - sinkFrac * d[1] * sc[1], z], yaw, pitch: r.range(-0.06, 0.06), roll: r.range(-0.08, 0.08), s: sc, zone, ...extra });
  };
  const compBoxes = compounds.filter((c) => c.key !== 'inlet').flatMap((c) => c.spec.stones.map((st) => [st.c[0], st.c[2], Math.max(st.h[0], st.h[2])]));
  const nearCompound = (x, z, rr) => compBoxes.some(([cx, cz, e]) => Math.hypot(x - cx, z - cz) < e + rr * 0.6);
  const okHill = (x, z, rr) => isClear(x, z, rr) && !nearTrunk(x, z, rr) && !inZone(x, z, cliffZone, 0.6) && !inZone(x, z, inletZone, 0.5)
    && !rocks.some((q) => q.zone !== 'shore' && Math.hypot(q.p[0] - x, q.p[2] - z) < rr + 0.3) && !nearCompound(x, z, rr);
  let clusterId = 0;
  /** An outcrop: principal stone + attendants strung along the contour, all deeply bedded, strata parallel. */
  const cluster = (x, z, o) => {
    const cid = ++clusterId;
    const [dx, dz] = downhillAt(L, x, z);
    const tx = -dz, tz = dx;                      // contour tangent
    const yaw0 = yawAlong(tx, tz) + r.range(-0.25, 0.25);
    const n = o.n ?? 2 + Math.floor(r() * 3);
    let count = 0;
    const ok = (px, pz, rr) => isClear(px, pz, rr) && !nearTrunk(px, pz, rr) && (o.crest ? px > 14.2 : !inZone(px, pz, cliffZone, 0.5)) && !inZone(px, pz, inletZone, 0.5) && !nearCompound(px, pz, rr * (o.crest ? 0.6 : 1))
      && !rocks.some((q) => q.cid && q.cid !== cid && Math.hypot(q.p[0] - px, q.p[2] - pz) < rr + 0.5);
    let side = r() < 0.5 ? -1 : 1;
    const reach = [0, 0];
    for (let k = 0; k < n; k++) {
      const prin = k === 0;
      const peak = prin && o.peak;
      const id = peak ? pickW(r, POOL.peak) : pickW(r, prin ? POOL.mound : (o.small ? POOL.small : POOL.mound));
      const sz = (o.size ?? 1) * (prin ? 1 : r.range(0.5, 0.78));
      const Lt = peak ? r.range(0.5, 0.7) * sz : r.range(0.9, 1.4) * sz;
      const Ht = peak ? r.range(1.1, 1.7) * sz : r.range(0.5, 0.8) * sz * (o.low ? 0.65 : 1);
      let px = x, pz = z;
      if (!prin) {
        const si = side; side = -side;
        const ri = si > 0 ? 1 : 0;
        reach[ri] += Lt * r.range(0.45, 0.7) + (reach[ri] === 0 ? (o.size ?? 1) * 0.45 : 0);
        const dd = reach[ri];
        const dn = r.range(-0.15, 0.35);
        px = x + tx * dd * si + dx * dn; pz = z + tz * dd * si + dz * dn;
      }
      const rr = Lt * 0.42;
      if (!ok(px, pz, rr)) { if (prin) return 0; continue; }
      const d = dims[id];
      const sc = fit(dims, id, Lt, Ht, Lt * r.range(0.65, 0.85));
      let gmin = groundHeight(px, pz);
      for (let a = 0; a < 6.28; a += 1.05) gmin = Math.min(gmin, groundHeight(px + Math.cos(a) * rr, pz + Math.sin(a) * rr));
      const sink = peak ? 0.1 : (o.sink ?? 0.42) * r.range(0.85, 1.15);
      add({ id, p: [px, gmin - sink * d[1] * sc[1], pz], yaw: yaw0 + r.range(-0.35, 0.35) + (r() < 0.5 ? Math.PI : 0), pitch: r.range(-0.07, 0.07), roll: r.range(-0.09, 0.09), s: sc, zone: o.zone, cid });
      count++;
    }
    return count;
  };
  // pavilion plateau (platform radius ~2.6 kept clear): backdrop to the east, a gate pair at the stair arrival, low to the west
  const RING = [[-6, 3.35, { peak: true, size: 1.25, n: 4 }], [-50, 3.5, { size: 1.05, n: 3 }], [-114, 3.25, { size: 0.9, n: 1, peak: true }], [-68, 3.3, { size: 0.8, n: 2 }],
    [68, 3.4, { size: 1.0, n: 3 }], [192, 3.3, { size: 0.75, n: 2, low: true, small: true }], [28, 3.6, { size: 0.95, n: 3 }], [140, 3.4, { size: 0.9, n: 2 }],
    [100, 3.5, { size: 0.85, n: 2, peak: true }], [-150, 3.4, { size: 0.8, n: 2 }]];
  for (const [deg, R, o] of RING) {
    const th = deg * Math.PI / 180;
    cluster(C[0] + Math.cos(th) * R, C[1] + Math.sin(th) * R, { zone: 'ring', sink: 0.35, ...o });
  }
  // the crest between the cliff top and the climbing path: outcrops so the upper slope is not a bald dome
  for (const [x, z, o] of [[15.0, 1.1, { size: 1.0, n: 3, crest: true }], [14.9, 2.6, { size: 1.15, n: 3, peak: true, crest: true }], [15.7, 3.9, { size: 0.9, n: 2, crest: true }], [16.3, 5.2, { size: 0.85, n: 2, crest: true }],
    [20.2, 2.4, { size: 0.9, n: 3 }], [21.9, 4.6, { size: 0.85, n: 2 }]]) {
    for (let k = 0; k < 6; k++) { const a = k * 2.1, d = k ? 0.35 + 0.15 * k : 0; if (cluster(x + Math.cos(a) * d, z + Math.sin(a) * d, { zone: 'flank', sink: 0.42, ...o })) break; }
  }
  // the stepped paths: bedded retaining stones on both flanks, big 蹬道 boulders on the outside of every turn
  for (const pid of ['hillUp', 'hillDown']) {
    const path = PATHS.find((p) => p.id === pid);
    for (let v = 1; v < path.pts.length - 1; v++) {
      const a = path.pts[v - 1], b = path.pts[v], c = path.pts[v + 1];
      const t1 = [b[0] - a[0], b[1] - a[1]], t2 = [c[0] - b[0], c[1] - b[1]];
      const l1 = Math.hypot(...t1), l2 = Math.hypot(...t2);
      const cross = (t1[0] * t2[1] - t1[1] * t2[0]) / (l1 * l2);
      const bis = [t1[0] / l1 - t2[0] / l2, t1[1] / l1 - t2[1] / l2], bl = Math.hypot(...bis) || 1;   // points to the outside of the turn
      if (Math.abs(cross) < 0.12) continue;
      const id = pickW(r, POOL.boulder);
      const Lt = r.range(1.0, 1.5), Ht = r.range(0.9, 1.45);
      for (let tries = 0; tries < 6; tries++) {
        const off = path.width / 2 + 0.3 + Lt * 0.42 + tries * 0.15;
        const x = b[0] + bis[0] / bl * off, z = b[1] + bis[1] / bl * off;
        if (!okHill(x, z, Lt * 0.38)) continue;
        placeOnSlope(id, x, z, Lt, Ht, Lt * 0.8, 0.25, r.range(0, 6.28), 'path');
        break;
      }
    }
    const line = makeLine(resamplePolyline(path.pts, 0.2));
    for (let s = 0.4; s < line.L - 0.3; s += r.range(0.6, 1.1)) {
      const Q = line.at(s);
      for (const side of [-1, 1]) {
        if (r() > 0.8) continue;
        const id = pickW(r, POOL.path);
        const Lt = r.range(0.55, 1.15), Ht = r.range(0.32, 0.62);
        const rr = Lt * 0.36;
        const off = path.width / 2 + 0.2 + rr + r.range(0, 0.25);
        const x = Q.x + Q.nx * off * side, z = Q.z + Q.nz * off * side;
        if (!okHill(x, z, rr)) continue;
        placeOnSlope(id, x, z, Lt, Ht, Lt * 0.75, 0.38, yawAlong(Q.tx, Q.tz) + r.range(-0.4, 0.4) + (r() < 0.5 ? Math.PI : 0), 'path');
      }
    }
  }
  // stepped outcrops at the hill foot (transition to the lawn) and a few up the slope
  const radiusAt = makeRadiusAt(L);
  for (const [h, gap, n0, p] of [[0.55, [2.4, 4.2], 2, 0.62], [1.5, [4.0, 6.5], 2, 0.4], [3.2, [3.0, 5.0], 2, 0.5]]) {
    let th = r.range(-Math.PI, Math.PI); const end = th + Math.PI * 2;
    while (th < end) {
      const R = radiusAt(th, h);
      const x = C[0] + Math.cos(th) * R, z = C[1] + Math.sin(th) * R;
      if (x < GARDEN.maxX - 1.2 && z < GARDEN.maxZ - 1.2 && r() < p) {
        cluster(x, z, { zone: 'flank', n: n0 + Math.floor(r() * 2.5), size: r.range(0.75, 1.1), peak: r() < 0.18, sink: 0.45 });
      }
      th += r.range(gap[0], gap[1]) / Math.max(2.5, R);
    }
  }

  // =========================================================== 3. planters 花台
  r = rng(9002);
  ROCKS.planters.forEach((pl, pi) => {
    const [cx, cz] = pl.pos, R = pl.radius;
    const n = Math.max(7, Math.round(Math.PI * 2 * R / 0.5));
    const ph = r() * 6.28;
    for (let k = 0; k < n; k++) {
      const th = ph + (k / n) * Math.PI * 2 + r.range(-0.06, 0.06);
      const rad = R * (1 + 0.07 * noise.noise2(Math.cos(th) * 1.3 + pi * 5, Math.sin(th) * 1.3)) - 0.05;
      const x = cx + Math.cos(th) * rad, z = cz + Math.sin(th) * rad;
      const id = pickW(r, POOL.small.filter(([q]) => q !== 'tCobble'));
      const Lt = r.range(0.5, 0.7);
      let top = pl.soilY + r.range(0.05, 0.16);
      if (r() < 0.2) top += r.range(0.1, 0.25);     // a few taller rim stones
      if (r() < 0.12) top -= 0.08;                  // and a low spot where the moss spills over
      const F = fitTop(dims, id, Lt, top, -0.1, r.range(0.4, 0.5));
      add({ id, p: [x, F.y, z], yaw: -th + Math.PI / 2 + r.range(-0.35, 0.35) + (r() < 0.5 ? Math.PI : 0), pitch: r.range(-0.05, 0.05), roll: r.range(-0.07, 0.07),
        s: F.s, zone: 'planter' });
    }
    soils.push({ x: cx, z: cz, r: R - 0.3, y: pl.soilY, seed: 100 + pi });
  });

  r = rng(9003);
  // =========================================================== 4. accents (restraint: odd-numbered groups, principal + attendants)
  const ACC = [
    [-24.15, -10.35, 'tPeakC', 1.25], [-23.7, -10.0, 'tCobble', 0.35],     // 梅石 under the old plum
    [-20.55, -6.05, 'tSmallA', 0.5],                                       // banana by the corridor
    [-22.35, -2.75, 'tMoundB', 0.55], [-22.9, -2.2, 'tCobble', 0.3],       // inside the moon gate
    [-25.75, -2.85, 'tSmallC', 0.55],                                      // by the podocarpus
    [-4.45, -19.25, 'tPeakB', 1.35], [-3.85, -19.45, 'tSmallB', 0.4],     // 雨打芭蕉 rock at the rear banana
    [-9.9, -19.45, 'tMoundC', 0.6],                                        // rear yard
    [18.8, 15.4, 'tMoundC', 0.55],                                         // south shrub bed
    [15.45, 19.1, 'tSmallA', 0.45],                                        // by the south door path
    [-6.6, 17.1, 'tSmallB', 0.42],                                         // under the ginkgo
    [-19.05, 10.5, 'tPeakC', 1.05],                                        // plum by the water pavilion
  ];
  const placeAccent = (x0, z0, id, Ht, zone, yaw) => {
    const peak = id.startsWith('tPeak');
    const Lt = peak ? Ht * 0.48 : Ht * r.range(1.5, 2.1);
    const rr = Lt * 0.42;
    let best = null;
    for (let k = 0; k < 24 && !best; k++) {
      const a = k * 2.4, d = k === 0 ? 0 : 0.15 + 0.06 * k;
      const x = x0 + Math.cos(a) * d, z = z0 + Math.sin(a) * d;
      if (isClear(x, z, rr) && !nearTrunk(x, z, rr, 0.45) && !rocks.some((q) => (q.zone === 'accent' || q.zone === 'group') && Math.hypot(q.p[0] - x, q.p[2] - z) < rr + 0.25)) best = [x, z];
    }
    if (!best) return null;
    placeOnSlope(id, best[0], best[1], Lt, Ht, Lt * 0.8, peak ? 0.08 : 0.25, yaw ?? r.range(0, 6.28), zone);
    return best;
  };
  for (const [x0, z0, id, Ht] of ACC) placeAccent(x0, z0, id, Ht, 'accent');
  // NE quadrant groups (ROCKS.accentGroups): one principal (an upright 峰 or a broad mound) + 2-3 attendants, planted by plants
  const GROUPS = [
    { prin: 'tPeakD', H: 1.9, att: [['tMoundB', 0.5], ['tSmallC', 0.38], ['tCobble', 0.25]] },
    { prin: 'tPeakA', H: 1.6, att: [['tMoundC', 0.55], ['tSmallA', 0.36]] },
    { prin: 'tMoundD', H: 0.85, att: [['tSmallB', 0.4], ['tPeakC', 0.95], ['tCobble', 0.26]] },
    { prin: 'tPeakB', H: 1.35, att: [['tLedge', 0.4], ['tSmallC', 0.35]] },
  ];
  ROCKS.accentGroups.forEach(([gx, gz], gi) => {
    const G = GROUPS[gi % GROUPS.length];
    const at = placeAccent(gx, gz, G.prin, G.H, 'group');
    if (!at) return;
    const ph = r() * 6.28;
    G.att.forEach(([id, H], k) => {
      const a = ph + k * 2.1 + r.range(-0.4, 0.4), d = 0.7 + k * 0.35 + r.range(0, 0.3);
      placeAccent(at[0] + Math.cos(a) * d, at[1] + Math.sin(a) * d, id, H, 'group');
    });
  });

  r = rng(9004);
  // =========================================================== 5. 石笋 among the bamboo (groups of 2-3)
  for (const [x0, z0] of ROCKS.stoneShoots) {
    let best = null;
    for (let k = 0; k < 30 && !best; k++) {
      const a = k * 2.4, d = k === 0 ? 0 : 0.12 + 0.07 * k;
      const x = x0 + Math.cos(a) * d, z = z0 + Math.sin(a) * d;
      if (isClear(x, z, 0.5, { walls: false })) best = [x, z];
    }
    if (!best) best = [x0, z0];
    const [x, z] = best, g = groundHeight(x, z);
    const big = r() < 0.6 ? 'sShootA' : 'sShootB';
    const sc = r.range(0.85, 1.05);
    add({ id: big, p: [x, g - 0.06, z], yaw: r.range(0, 6.28), pitch: r.range(-0.04, 0.04), roll: r.range(-0.04, 0.04), s: [sc, sc * r.range(0.9, 1.08), sc], zone: 'shoot' });
    const a2 = r.range(0, 6.28);
    add({ id: big === 'sShootA' ? 'sShootB' : 'sShootC', p: [x + Math.cos(a2) * 0.38, g - 0.05, z + Math.sin(a2) * 0.38], yaw: r.range(0, 6.28), pitch: r.range(-0.07, 0.07), roll: r.range(-0.07, 0.07), s: [0.9, 0.85 + r() * 0.2, 0.9].map((v) => v * sc), zone: 'shoot' });
    if (r() < 0.7) { const a3 = a2 + r.range(1.6, 2.6); add({ id: 'sShootC', p: [x + Math.cos(a3) * 0.42, g - 0.04, z + Math.sin(a3) * 0.42], yaw: r.range(0, 6.28), pitch: r.range(-0.1, 0.1), roll: r.range(-0.1, 0.1), s: [0.8, 0.7 + r() * 0.3, 0.8], zone: 'shoot' }); }
  }
  // =========================================================== r3: bed every land stone into the soil
  // A rounded base sitting on the ground reads as a dropped lump: every land stone is set at least 10-25 cm (<= 40 % of
  // its height) below the LOWEST ground under its whole footprint, so the soil meets it on a steep flank, never under a
  // bulge. (Shore stones already stand in the pond; planter rims are fitted to their beds.)
  let sunk = 0;
  for (const R of rocks) {
    if (!/^(ring|flank|path|accent|group)$/.test(R.zone)) continue;
    const d = dims[R.id]; if (!d) continue;
    const h = d[1] * R.s[1], rr = 0.92 * Math.max(d[0] * R.s[0], d[2] * R.s[2]) / 2;
    let gmin = groundHeight(R.p[0], R.p[2]);
    for (let a = 0; a < 6.28; a += 0.785) gmin = Math.min(gmin, groundHeight(R.p[0] + Math.cos(a) * rr, R.p[2] + Math.sin(a) * rr));
    const want = gmin - Math.min(0.1 + 0.1 * h, 0.4 * h);
    if (R.p[1] > want) { R.p[1] = want; sunk++; }
  }
  rocks.sunk = sunk;
  return { rocks, soils };
}
