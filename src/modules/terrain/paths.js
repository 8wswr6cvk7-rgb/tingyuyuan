// terrain/paths.js — every layout.PATHS entry, built by type:
//   slab 青石板 · icecrack 冰裂纹 · stepping 步石 · brick 青砖人字 · pebble 花街 strip · steps 黄石蹬道
import { PathFrame, addStone, voronoiCells, insetPoly, polyCentroid, polyArea, clipHalf, blobOutline, ccw, pointInPoly } from './geom.js';
import { tintBluestone, tintGranite, tintStepStone, tintBoulder, tintBrick } from './stone.js';
import { smoothstep, clamp, noise } from '../../core/util.js';

const PRIO = { stepping: 0, steps: 2 };
const prio = (p) => PRIO[p.type] ?? 1;

// ---------------------------------------------------------------- r3b de-perfection helpers
// How much each route is walked (main circuit round the pond > side paths > back yard): drives the worn,
// smoothed and polished centre band (aStone2.y), the rounder arrises and dished tops of the walked stones.
const TRAFFIC = { northShore: 1.0, southShore: 0.9, toWaterPavilion: 0.75, hallEast: 0.85, hallEastSteps: 0.7, toCorridor: 0.8,
  toMoonGate: 0.8, hillUp: 0.8, hillDown: 0.75, toSouthDoor: 0.6, westCourtA: 0.5, westCourtB: 0.35, toWallPavilion: 0.6,
  bridgeNorth: 0.7, southGrove: 0.45, rearYard: 0.4 };
/** wandering outer edge of a paved band: offset (m) of a side's edge from the nominal half width at arc length s
 *  (two noise scales: a slow swell of the whole edge and a shorter stone-to-stone in/out) */
function edgeWander(p, amp) {
  const sd = (p.idx ?? 0) * 7.31 + 1.7;
  return (s, side) => amp * (0.62 * noise.noise2(s * 0.85 + sd, side * 5.3) + 0.38 * noise.noise2(s * 2.9 - sd, side * 9.1 + 2.0));
}
/** standing-water tendency along a path: how far the centreline ground sits below its ±1.2 m surroundings */
function lowAlong(p, gh) {
  const F = p.frame, L = F.length, st = 0.2, n = Math.max(2, Math.ceil(L / st));
  const H = [];
  for (let i = 0; i <= n; i++) { const f = F.at((i / n) * L); H.push(gh(f.x, f.z)); }
  const win = 6;
  const low = H.map((h, i) => {
    let a = 0, c = 0;
    for (let k = -win; k <= win; k++) { if (!k) continue; const j = i + k; if (j < 0 || j > n) continue; a += H[j]; c++; }
    return c ? a / c - h : 0;
  });
  return (s) => { const i = clamp(Math.round((s / L) * n), 0, n); return clamp((low[i] - 0.003) / 0.02, 0, 1); };
}
/** aStone2 provider for one stone of path p: [metres to the band's outer edge, traffic, low] per vertex.
 *  hw(s, side) = actual half width of the band on that side (with the edge wander). */
function exFor(p, poly, low, hw, trScale = 1) {
  const F = p.frame, [cx, cz] = polyCentroid(poly);
  const pr = F.project(cx, cz), sc = clamp(pr.s, 0, F.length), f = F.at(sc);
  const tr = (TRAFFIC[p.id] ?? 0.5) * trScale, w = p.width, sd = (p.idx ?? 0) * 3.7;
  return (x, z) => {
    const dx = x - f.x, dz = z - f.z;
    const u = dx * f.nx + dz * f.nz, s = sc + dx * f.tx + dz * f.tz;
    const border = hw ? Math.max(0, hw(s, u < 0 ? -1 : 1) - Math.abs(u)) : 9;
    // walked band: centred, a little off-centre on curves (people cut the inside), patchy along the path
    const uc = u - 0.06 * noise.noise2(s * 0.4 + sd, 1.3) * w;
    const t = tr * Math.exp(-((uc / (0.3 * w)) ** 2)) * (0.72 + 0.28 * (0.5 + 0.5 * noise.noise2(s * 0.7 - sd, 4.1)));
    return [border, clamp(t, 0, 1), low];
  };
}
/** a few stones lifted by tree roots (within the root plate of the big specimens) or frost: [lift, gx, gz] or null */
function heaveAt(env, cx, cz, r2) {
  for (const t of env.trees || []) {
    const dx = cx - t.x, dz = cz - t.z, d = Math.hypot(dx, dz), R = t.R;
    if (d > R || d < 0.3) continue;
    const f = 1 - d / R;
    if (r2() < 0.55 * f) {
      const k = 0.03 + 0.06 * r2() * f;     // tipped up toward the trunk (the root runs under that edge)
      return [0.006 + 0.022 * f * (0.5 + 0.5 * r2()), -dx / d * k, -dz / d * k];
    }
  }
  if (r2() < 0.015) return [0.005 + 0.01 * r2(), (r2() - 0.5) * 0.07, (r2() - 0.5) * 0.07];
  return null;
}

/** least-squares plane through ground heights at points -> {y, gx, gz} at centroid */
export function fitPlane(pts, gh, lift = 0) {
  const [cx, cz] = polyCentroid(pts);
  let sxx = 0, sxz = 0, szz = 0, sxh = 0, szh = 0, sh = 0;
  const hs = pts.map((p) => gh(p[0], p[1]));
  for (let i = 0; i < pts.length; i++) sh += hs[i];
  const hm = sh / pts.length;
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i][0] - cx, dz = pts[i][1] - cz, dh = hs[i] - hm;
    sxx += dx * dx; sxz += dx * dz; szz += dz * dz; sxh += dx * dh; szh += dz * dh;
  }
  const det = sxx * szz - sxz * sxz;
  let gx = 0, gz = 0;
  if (Math.abs(det) > 1e-9) { gx = (sxh * szz - szh * sxz) / det; gz = (szh * sxx - sxh * sxz) / det; }
  const hc = gh(cx, cz);
  return { y: Math.max(hm, hc) + lift, gx: clamp(gx, -0.6, 0.6), gz: clamp(gz, -0.6, 0.6) };
}

/**
 * Build all paths.
 * env: { layout, rand, gh(x,z), blocked(x,z) -> bool, mb: {blue, granite, yellow, brick}, strip: callback for pebble ribbons }
 * Returns { frames, stepProfiles, adjusters }
 */
export function preparePaths(layout) {
  const list = layout.PATHS.map((p, idx) => ({ ...p, idx, frame: new PathFrame(p.pts, { smooth: p.type !== 'brick' || p.pts.length > 2 }) }));
  return list;
}

/** Is (x,z) inside a path strip that out-ranks path p? */
function outranked(list, p, x, z, pad = 0.02) {
  for (const q of list) {
    if (q === p) continue;
    const pq = prio(q), pp = prio(p);
    if (pq < pp || (pq === pp && q.idx > p.idx)) continue;
    const pr = q.frame.project(x, z);
    if (pr.s >= -0.05 && pr.s <= q.frame.length + 0.05 && Math.abs(pr.u) < q.width / 2 + pad) return true;
  }
  return false;
}

// ---------------------------------------------------------------- hill steps profile (computed before terrain)
export function prepareSteps(p, gh, rand) {
  const F = p.frame, L = F.length, w = p.width;
  const n = Math.max(8, Math.ceil(L / 0.05));
  const S = [], G = [];
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * L; S.push(s);
    let h = 0; for (const u of [-w * 0.3, 0, w * 0.3]) { const q = F.map(s, u); h += gh(q[0], q[1]); } G.push(h / 3);
  }
  // balanced slope-limited grading (pinned ends): steep stretches are cut above and filled below
  // in equal measure, so the flight never floats far above (or sinks far into) the natural hill
  const m = 0.64, ds = L / n, P = G.slice(), lim = m * ds;
  for (let it = 0; it < 4000; it++) {
    let worst = 0;
    for (let i = it % 2; i < n; i += 2) {
      const d = P[i + 1] - P[i], e = Math.abs(d) - lim;
      if (e <= 0) continue;
      worst = Math.max(worst, e);
      const a = i === 0 ? 0 : 0.5, b = i + 1 === n ? 0 : 0.5, k = a + b;
      if (k === 0) continue;
      const sg = Math.sign(d);
      P[i] += sg * e * (a / k); P[i + 1] -= sg * e * (b / k);
    }
    if (worst < 1e-5 && it > 10) break;
  }
  // quantise into treads (risers 12-18 cm, treads >= 0.3 m, long flats become landings)
  const treads = [];
  let cur = P[0] + 0.03, sA = 0;
  let riser = 0.12 + 0.05 * rand(), minT = 0.3 + 0.12 * rand();
  for (let i = 1; i <= n; i++) {
    const diff = P[i] + 0.03 - cur;
    if (Math.abs(diff) >= riser && (S[i] - sA >= minT || Math.abs(diff) >= 0.185)) {
      treads.push({ s0: sA, s1: S[i], y: cur });
      cur += Math.sign(diff) * Math.min(Math.abs(diff), 0.185); sA = S[i];
      riser = 0.12 + 0.055 * rand(); minT = 0.3 + 0.14 * rand();
    } else if (S[i] - sA > 0.8 + 0.4 * rand()) {
      treads.push({ s0: sA, s1: S[i], y: cur });
      if (Math.abs(diff) < 0.035) cur = P[i] + 0.03;
      sA = S[i];
    }
  }
  treads.push({ s0: sA, s1: L, y: cur });
  // per-tread bedding: how far the soil sits below the tread (exposed thickness = riser + bury: 0.12-0.3 m)
  for (const t of treads) t.bury = 0.012 + 0.07 * rand() * rand() + 0.02 * rand();
  const levelAt = (s) => {
    for (const t of treads) if (s <= t.s1) return t.y;
    return treads[treads.length - 1].y;
  };
  const buryAt = (s) => {
    for (const t of treads) if (s <= t.s1) return t.bury;
    return treads[treads.length - 1].bury;
  };
  // bbox for adjuster early-out
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const q of F.pts) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[1]); z1 = Math.max(z1, q[1]); }
  const pad = w / 2 + 1.05;
  // regrade: under the flight the soil sits 6 cm below each tread (stones partly buried; the lower level
  // continues 16 cm under the higher stone so every riser face shows); beside it cut banks keep the natural
  // slope (the flight is recessed into the hill) and fill stretches get a bank held up to the tread level
  const adjust = (x, z, h) => {
    if (x < x0 - pad || x > x1 + pad || z < z0 - pad || z > z1 + pad) return h;
    const pr = F.project(x, z);
    if (pr.d > pad) return h;
    const au = Math.abs(pr.u);
    if (au > pad) return h;
    const sc = clamp(pr.s, 0, L);
    const along = pr.s < 0 ? smoothstep(-0.8, 0, pr.s) : pr.s > L ? 1 - smoothstep(L, L + 0.8, pr.s) : 1;
    if (along <= 0) return h;
    const lvl = Math.min(levelAt(sc - 0.11) - buryAt(sc - 0.11), levelAt(sc + 0.04) - buryAt(sc + 0.04));
    const core = 1 - smoothstep(w / 2 + 0.04, w / 2 + 0.42, au);
    const band = 1 - smoothstep(w / 2 + 0.42, w / 2 + 1.0, au);
    const sideT = Math.max(h, levelAt(sc) - 0.05);
    const side = h + (sideT - h) * band;
    const t = side + (lvl - side) * core;
    return h + (t - h) * along;
  };
  return { treads, levelAt, adjust, profile: { S, G, P } };
}

// ---------------------------------------------------------------- builders
export async function buildPaths(list, env) {
  const { rand, gh, blocked, mb } = env;
  const stats = { stones: 0 };
  let tY = performance.now();
  for (const p of list) {
    // r5: give the main thread back between paths (no synchronous stretch > ~120 ms during loading)
    if (env.yield && performance.now() - tY > 60) { await env.yield(); tY = performance.now(); }
    const tP = performance.now();
    const r = rand('path-' + p.id);
    const skip = (poly) => {
      const [cx, cz] = polyCentroid(poly);
      return blocked(cx, cz, p) || outranked(list, p, cx, cz);
    };
    // separate stream for the r3b de-perfection decisions (the stage-A stone layout keeps its random sequence)
    env.r2 = rand('deperf-' + p.id);
    if (p.type === 'slab') slabPath(p, r, gh, skip, mb.blue, stats, env);
    else if (p.type === 'icecrack') icePath(p, r, gh, skip, mb.blue, stats, env);
    else if (p.type === 'stepping') steppingPath(p, r, gh, skip, mb, stats, env);
    else if (p.type === 'brick') brickPath(p, r, gh, skip, mb, stats, (x, z) => blocked(x, z, p) || outranked(list, p, x, z, 0.01), env);
    else if (p.type === 'pebble') pebblePath(p, r, gh, skip, mb, env, stats);
    else if (p.type === 'steps') stepsPath(p, r, gh, skip, mb, env, stats);
    const dP = performance.now() - tP;
    if (dP > 60) (stats.slow ||= []).push(p.id + ':' + Math.round(dP));
  }
  stats.heaved = env.heaved || 0; stats.lowStones = env.lowStones || 0; stats.heavedAt = env.heavedAt || [];
  return stats;
}

const mapPoly = (F, loc) => loc.map(([s, u]) => F.map(s, u));

// ---------------------------------------------------------------- polygon fracture (ice-crack, cracked slabs)
function splitPoly(poly, px, pz, nx, nz) { return [clipHalf(poly, px, pz, nx, nz), clipHalf(poly, px, pz, -nx, -nz)]; }
function longAxis(poly) {
  const [cx, cz] = polyCentroid(poly);
  let xx = 0, xz = 0, zz = 0;
  for (const q of poly) { const dx = q[0] - cx, dz = q[1] - cz; xx += dx * dx; xz += dx * dz; zz += dz * dz; }
  return 0.5 * Math.atan2(2 * xz, xx - zz);
}
function minWidth(poly) {
  // crude: smallest extent over 6 directions
  let best = Infinity;
  for (let k = 0; k < 6; k++) {
    const a = k * Math.PI / 6, c = Math.cos(a), sn = Math.sin(a);
    let lo = Infinity, hi = -Infinity;
    for (const q of poly) { const d = q[0] * c + q[1] * sn; lo = Math.min(lo, d); hi = Math.max(hi, d); }
    best = Math.min(best, hi - lo);
  }
  return best;
}
export function fracture(poly, r, target, out, depth = 0) {
  const A = Math.abs(polyArea(poly));
  if (depth > 14 || A < target * (0.55 + r() * 0.9)) { out.push(poly); return; }
  const [cx, cz] = polyCentroid(poly);
  const ax = longAxis(poly);
  for (let tries = 0; tries < 6; tries++) {
    const ang = ax + (r() - 0.5) * 1.1;
    const nx = Math.cos(ang), nz = Math.sin(ang);
    const off = (r() - 0.5) * Math.sqrt(A) * 0.5;
    const [a, b] = splitPoly(poly, cx + nx * off, cz + nz * off, nx, nz);
    if (a.length < 3 || b.length < 3) continue;
    const aa = Math.abs(polyArea(a)), ab = Math.abs(polyArea(b));
    if (Math.min(aa, ab) < target * 0.22 || minWidth(a) < 0.075 || minWidth(b) < 0.075) continue;
    fracture(a, r, target, out, depth + 1); fracture(b, r, target, out, depth + 1);
    return;
  }
  out.push(poly);
}
const densify = (poly, maxLen) => {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    out.push(a);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.floor(len / maxLen);
    for (let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / (n + 1), a[1] + (b[1] - a[1]) * k / (n + 1)]);
  }
  return out;
};
function chipCorner(loc, r) {
  // cut one corner of a quad with a small chamfer
  const k = Math.floor(r() * loc.length), a = loc[(k - 1 + loc.length) % loc.length], p = loc[k], b = loc[(k + 1) % loc.length];
  const t1 = 0.03 + r() * 0.05, t2 = 0.03 + r() * 0.05;
  const la = Math.hypot(a[0] - p[0], a[1] - p[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
  const pa = [p[0] + (a[0] - p[0]) * Math.min(0.4, t1 / la), p[1] + (a[1] - p[1]) * Math.min(0.4, t1 / la)];
  const pb = [p[0] + (b[0] - p[0]) * Math.min(0.4, t2 / lb), p[1] + (b[1] - p[1]) * Math.min(0.4, t2 / lb)];
  const out = loc.slice(); out.splice(k, 1, pa, pb); return out;
}

/** UVs that map a 0.24 x 0.053 paver exactly onto one random brick face of the brick_grey texture
 *  (running bond, 1 m tile: 16 courses of 0.0625 m, 4 bricks of 0.25 m, odd courses offset half a brick). */
function brickUV(poly, r) {
  const a = longAxis(poly), rot = -a, cr = Math.cos(rot), sr = Math.sin(rot);
  const [cx, cz] = polyCentroid(poly);
  const U = cx * cr - cz * sr, V = cx * sr + cz * cr;
  const row = Math.floor(r() * 16), bi = Math.floor(r() * 4);
  const uc = (bi + 0.5 - 0.5 * (row % 2)) / 4, vc = (row + 0.5) / 16;
  return { uvRot: rot, uvOff: [uc - U, vc - V] };
}

function slabPath(p, r, gh, skip, mb, stats, env) {
  const F = p.frame, L = F.length, w = p.width;
  const r2 = env.r2;
  // r3b: the band's outer edges wander (±4-5 cm swell + per-slab steps, a few proud outriders and short
  // slabs leaving a soil notch) instead of two perfect parallel curves
  const wander = edgeWander(p, 0.05);
  const hw = (s, side) => w / 2 + wander(s, side);
  const lowAt = lowAlong(p, gh);
  const put = (loc, extraLift = 0, hwS = hw) => {
    const poly = mapPoly(F, densify(loc, 0.12)).map(([x, z]) => [x + (r() - 0.5) * 0.005, z + (r() - 0.5) * 0.005]);
    if (skip(poly)) return;
    // settlement: some slabs have sunk a little and tipped (broken reflections, water held at one edge)
    const sunk = r() < 0.2 ? 0.005 + r() * 0.012 : 0;
    const [pcx, pcz] = polyCentroid(poly);
    const hv = sunk ? null : heaveAt(env, pcx, pcz, r2);
    const pl = fitPlane(poly, gh, 0.03 + extraLift + (r() - 0.5) * 0.014 - sunk + (hv ? hv[0] : 0));
    const sl = Math.hypot(pl.gx, pl.gz);
    if (sl > 0.12) {
      // on a slope the slabs are laid level and step down: top at the high side
      let hi = -Infinity; for (const q of poly) hi = Math.max(hi, gh(q[0], q[1]));
      const k = 0.12 / sl; pl.gx *= k * 0.4; pl.gz *= k * 0.4; pl.y = hi + 0.02 + extraLift;
    }
    const tip = sunk ? 0.045 : 0.018;
    pl.gx += (r() - 0.5) * tip; pl.gz += (r() - 0.5) * tip;
    if (hv) { pl.gx += hv[1]; pl.gz += hv[2]; env.heaved = (env.heaved || 0) + 1; (env.heavedAt ??= []).push([+pcx.toFixed(2), +pcz.toFixed(2)]); }
    // standing water: sunk slabs and slabs in a dip of the walk hold a film / puddle (never heaved ones)
    const pr = F.project(pcx, pcz);
    const low = hv || sl > 0.06 ? 0 : clamp(Math.max(lowAt(pr.s), sunk ? 0.45 + 0.55 * sunk / 0.017 : 0), 0, 1);
    if (low > 0.3) env.lowStones = (env.lowStones || 0) + 1;
    const exFn = exFor(p, poly, low, hwS);
    const trC = exFn(pcx, pcz)[1];
    // walked slabs: rounder arrises, a shallow dish worn into the centre, smoother tops
    const old = Math.max(r(), trC * (0.55 + 0.45 * r2()));
    addStone(mb, { poly, top: pl, bevel: 0.002 + old * 0.006, segs: 2, depth: 0.1, round: 0.004 + old * 0.01, roundSegs: 2, chip: 0.3 + old * 0.6, chipSize: 0.01 + old * 0.02,
      color: tintBluestone(r), edgeDark: 0.8, uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), dome: 0.001 + old * 0.002 - trC * (0.002 + 0.003 * r2()) - low * 0.003,
      topNoise: (0.0025 + old * 0.003) * (1 - 0.5 * trC), topFreq: 3 + r() * 3, exFn });
    stats.stones++;
  };
  let s = 0.02;
  const slopeAt = (sv) => { const a = F.at(Math.max(0, sv - 0.25)), b = F.at(Math.min(L, sv + 0.25)); return Math.abs(gh(b.x, b.z) - gh(a.x, a.z)) / 0.5; };
  while (s < L - 0.15) {
    const slp = slopeAt(s + 0.2);
    const longRow = r() < 0.16 && w > 0.9 && slp < 0.1;
    let rowLen = longRow ? 0.8 + r() * 0.5 : 0.34 + r() * 0.4;
    if (slp > 0.2) rowLen = Math.max(0.28, Math.min(rowLen, 0.16 / slp));
    if (s + rowLen > L - 0.02) rowLen = L - 0.02 - s;
    if (rowLen < 0.16) break;
    const t = r(); const ns = longRow ? 2 : t < 0.3 ? 1 : t < 0.8 ? 2 : 3;
    const cuts = [-w / 2];
    if (ns > 1) {
      const ks = [];
      for (let k = 1; k < ns; k++) ks.push(-w / 2 + w * (k / ns) + (r() - 0.5) * w * 0.22);
      ks.sort((a, b) => a - b); cuts.push(...ks);
    }
    cuts.push(w / 2);
    for (let k = 0; k < cuts.length - 1; k++) {
      const u0 = cuts[k], u1 = cuts[k + 1];
      // long rows: one lengthwise slab + a pair of short ones
      const segs = longRow && k === 1 ? [[s, s + rowLen * (0.45 + r() * 0.1)], null] : [[s, s + rowLen]];
      if (segs[1] === null) segs[1] = [segs[0][1], s + rowLen];
      for (const [sa, sb] of segs) {
        const g = () => 0.006 + r() * 0.012;
        const jo = (edge) => (edge ? (r() - 0.5) * 0.06 : 0);
        // outer edge of this slab: the band's wander + a per-slab step; ~7 % proud outriders, ~6 % short
        // slabs (a soil / moss notch in the edge)
        const lo = k === 0, hi = k === cuts.length - 2;
        const pick = r2(), step = (r2() - 0.5) * 0.03;
        const off = step + (pick < 0.07 ? 0.05 + 0.05 * r2() : pick < 0.13 && u1 - u0 > 0.45 ? -(0.05 + 0.06 * r2()) : 0);
        const hwS = (s, side) => hw(s, side) + ((side < 0 && lo) || (side > 0 && hi) ? off : 0);
        const ua = (s) => (lo ? -hwS(s, -1) : u0), ub = (s) => (hi ? hwS(s, 1) : u1);
        const ja = lo ? (r2() - 0.5) * 0.024 : 0, jb = hi ? (r2() - 0.5) * 0.024 : 0;
        let loc = [
          [sa + g() + (r() - 0.5) * 0.016, ua(sa) + g() + jo(lo) * 0.3 + ja],
          [sb - g() + (r() - 0.5) * 0.016, ua(sb) + g() + jo(lo) * 0.3 - ja],
          [sb - g() + (r() - 0.5) * 0.016, ub(sb) - g() + jo(hi) * 0.3 + jb],
          [sa + g() + (r() - 0.5) * 0.016, ub(sa) - g() + jo(hi) * 0.3 - jb],
        ];
        if (r() < 0.3) loc = chipCorner(loc, r);
        if (r() < 0.09) {
          // cracked slab: two pieces, the smaller sunk a few mm
          const out = [];
          fracture(loc, r, Math.abs(polyArea(loc)) * 0.55, out, 13);
          out.forEach((q, i) => put(insetPoly(ccw(q), 0.0025), i ? -0.004 - r() * 0.006 : 0, hwS));
        } else put(loc, 0, hwS);
      }
    }
    s += rowLen;
  }
}

function icePath(p, r, gh, skip, mb, stats, env) {
  const F = p.frame, L = F.length, w = p.width;
  const r2 = env.r2;
  // r3b: wandering outer edges (the outer pieces follow a ±5 cm swell instead of a perfect parallel curve)
  const wander = edgeWander(p, 0.055);
  const hw = (s, side) => w / 2 + wander(s, side);
  const lowAt = lowAlong(p, gh);
  // chunks with slanted ends (never a ladder of square seams across the path)
  let s = 0, tA = 0;
  while (s < L - 0.05) {
    let len = 0.9 + r() * 0.8; if (s + len > L - 0.4) len = L - s;
    const last = s + len >= L - 1e-6;
    const tB = last ? 0 : (r() - 0.5) * Math.min(1.1, (len * 0.7) / w);
    // outline: the long sides sampled every ~15 cm along the wandering edge
    const s0b = s - tA * w / 2, s1b = s + len - tB * w / 2, s1t = s + len + tB * w / 2, s0t = s + tA * w / 2;
    const chunk = [];
    const nb = Math.max(1, Math.ceil((s1b - s0b) / 0.15)), nt = Math.max(1, Math.ceil((s1t - s0t) / 0.15));
    for (let i = 0; i <= nb; i++) { const sv = s0b + (s1b - s0b) * i / nb; chunk.push([sv, -hw(sv, -1)]); }
    for (let i = nt; i >= 0; i--) { const sv = s0t + (s1t - s0t) * i / nt; chunk.push([sv, hw(sv, 1)]); }
    s += len; tA = tB;
    // r5 (detail#22): a real 冰裂纹 lay — Voronoi cells of a jittered Poisson scatter (4-7 sided pieces with straight
    // cracks meeting at three-way joints, sizes 0.2-0.45 m mixed), instead of the recursive straight-cut fracture
    // (triangles and long quads); thin joints (3-6 mm) so the piece sides never show as a thick mosaic
    const pieces = iceCells(chunk, r);
    for (const c of pieces) {
      const cc = ccw(c);
      const joint = 0.003 + r() * 0.003;
      const ins = insetPoly(cc, joint);
      if (Math.abs(polyArea(ins)) < 0.004) continue;
      const poly = mapPoly(F, densify(ins, 0.3));
      if (skip(poly)) continue;
      // a rare outer piece lost (soil / moss fills the bite)
      const [pcx, pcz] = polyCentroid(poly);
      const pr = F.project(pcx, pcz);
      if (Math.abs(pr.u) > w / 2 - 0.14 && r2() < 0.035) continue;
      // settlement: ~8 % of the pieces sunk and tipped, root-heaved ones near the big trees
      const sunk = r2() < 0.08 ? 0.005 + 0.011 * r2() : 0;
      const hv = sunk ? null : heaveAt(env, pcx, pcz, r2);
      const pl = fitPlane(poly, gh, 0.028 + (r() - 0.5) * 0.012 - sunk + (hv ? hv[0] : 0));
      pl.gx += (r() - 0.5) * 0.018; pl.gz += (r() - 0.5) * 0.018;
      if (sunk) { pl.gx += (r2() - 0.5) * 0.04; pl.gz += (r2() - 0.5) * 0.04; }
      if (hv) { pl.gx += hv[1]; pl.gz += hv[2]; env.heaved = (env.heaved || 0) + 1; (env.heavedAt ??= []).push([+pcx.toFixed(2), +pcz.toFixed(2)]); }
      const low = hv ? 0 : clamp(Math.max(lowAt(pr.s), sunk ? 0.45 + 0.55 * sunk / 0.016 : 0), 0, 1);
      if (low > 0.3) env.lowStones = (env.lowStones || 0) + 1;
      const exFn = exFor(p, poly, low, hw);
      const trC = exFn(pcx, pcz)[1];
      addStone(mb, { poly, top: pl, bevel: 0.002 + r() * 0.005 + trC * 0.003, segs: 2, depth: 0.09, round: 0.004, roundSegs: 1, chip: 0.25 + 0.4 * r(), chipSize: 0.012,
        color: tintBluestone(r), edgeDark: 0.8, uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), dome: 0.0015 - trC * 0.0025 - low * 0.002, topNoise: 0.002 * (1 - 0.5 * trC), topFreq: 4, exFn });
      stats.stones++;
    }
  }
}

/** Voronoi 冰裂纹 pieces of a chunk polygon given in path (s, u) space. */
function iceCells(chunk, r) {
  let s0 = Infinity, s1 = -Infinity, u0 = Infinity, u1 = -Infinity;
  for (const [a, b] of chunk) { s0 = Math.min(s0, a); s1 = Math.max(s1, a); u0 = Math.min(u0, b); u1 = Math.max(u1, b); }
  const area = Math.abs(polyArea(chunk));
  const target = Math.max(3, Math.round(area / 0.085));
  const pts = [];
  for (let k = 0; k < target * 40 && pts.length < target; k++) {
    const s = s0 + r() * (s1 - s0), u = u0 + r() * (u1 - u0);
    if (!pointInPoly(s, u, chunk)) continue;
    const d = 0.2 + 0.17 * r();
    let ok = true;
    for (const q of pts) if (Math.hypot(q[0] - s, q[1] - u) < Math.min(d, q[2])) { ok = false; break; }
    if (ok) pts.push([s, u, d]);
  }
  if (pts.length < 2) return [chunk];
  const cells = voronoiCells(pts.map((q) => [q[0], q[1]]), chunk, 1.2);
  return cells.filter((c) => c && c.length >= 3 && Math.abs(polyArea(c)) > 0.006);
}

function steppingPath(p, r, gh, skip, mb, stats, env) {
  const F = p.frame, L = F.length, w = p.width;
  const n = Math.max(2, Math.round(L / 0.6));
  const stride = L / n;
  const useGranite = p.id === 'bridgeNorth';
  for (let k = 0; k < n; k++) {
    const s = (k + 0.5) * stride + (r() - 0.5) * 0.06;
    const f = F.at(s);
    const u = (r() - 0.5) * w * 0.16;
    const cx = f.x + f.nx * u, cz = f.z + f.nz * u;
    const big = r();
    const rx = w * 0.5 * (0.62 + big * 0.36), rz = 0.17 + r() * 0.1 + big * 0.03;
    const rot = Math.atan2(f.nz, f.nx) + (r() - 0.5) * 0.7;
    const poly = blobOutline(cx, cz, rx, rz, rot, r, 18, 0.24);
    if (skip(poly)) continue;
    // partly sunk into the moss (some barely proud of it), tipped
    const pl = fitPlane(poly, gh, 0.006 + r() * r() * 0.05);
    pl.gx = pl.gx * 0.5 + (r() - 0.5) * 0.05; pl.gz = pl.gz * 0.5 + (r() - 0.5) * 0.05;
    const kind = useGranite ? 'granite' : (r() < 0.5 ? 'granite' : 'blue');
    // granite stepping stones a little darker (they read pale and dry next to the wet bluestone ones)
    const tint = kind === 'granite' ? tintGranite(r).map((v) => v * 0.72) : tintBluestone(r);
    // walked: the centre of every stepping stone (where the foot lands) is smoothed / polished
    const trS = (TRAFFIC[p.id] ?? 0.5) * (0.75 + 0.25 * env.r2()), rr = Math.min(rx, rz) * 0.75;
    const exFn = (x, z) => [9, trS * Math.exp(-(((x - cx) ** 2 + (z - cz) ** 2) / (rr * rr))), 0];
    addStone(mb[kind], { poly, top: pl, bevel: 0.004 + r() * 0.008, segs: 2, depth: 0.16, color: tint, edgeDark: 0.72, footDark: 0.4,
      uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), dome: 0.003 + r() * 0.006, topNoise: 0.0035 + r() * 0.004, topFreq: 2.5 + r() * 2.5,
      // r3b: gentler undulation on more rings (lamp light at night showed star-shaped facets on the old fan)
      topNoise2: 0.0008 + 0.0008 * r(), topFreq2: 9 + 4 * r(), topRings: [0.92, 0.8, 0.66, 0.5, 0.34, 0.18, 0.06], chip: 0.45 + 0.45 * r(), chipSize: 0.016 + 0.014 * r(), sideJag: 0.012, sideRows: 4, exFn });
    stats.stones++;
  }
}

// 青砖人字 herringbone with granite curbs
function brickPath(p, r, gh, skip, mb, stats, skipPt, env) {
  const F = p.frame, w = p.width;
  const curbW = 0.11;
  // straight, square ends where the path meets a wall threshold or runs into an out-ranking path
  let sStart = 0, sEnd = F.length;
  const blockedAt = (sv) => { const f = F.at(sv); return skipPt(f.x, f.z) || skipPt(f.x + f.nx * w * 0.45, f.z + f.nz * w * 0.45) || skipPt(f.x - f.nx * w * 0.45, f.z - f.nz * w * 0.45); };
  while (sStart < F.length && blockedAt(sStart)) sStart += 0.02;
  while (sEnd > sStart && blockedAt(sEnd)) sEnd -= 0.02;
  if (sEnd - sStart < 0.3) return;
  const S0 = sStart + (sStart > 0 ? 0.03 : 0), L = sEnd - (sEnd < F.length ? 0.03 : 0);
  // curbs: r3b each curb set by hand — a little in or out (±7 mm, slightly skewed), proud or settled, ~22 %
  // leaning out toward the soil, ~8 % broken in two (the pieces settled differently)
  const r2 = env.r2;
  for (const side of [-1, 1]) {
    let s = S0;
    while (s < L - 0.05) {
      let len = 0.7 + r() * 0.6; if (s + len > L) len = L - s;
      if (len < 0.12) break;
      const oA = (r2() - 0.5) * 0.014, oB = (r2() - 0.5) * 0.014;
      const broken = len > 0.5 && r2() < 0.08 ? 0.35 + 0.3 * r2() : 0;
      const parts = broken ? [[0, broken - 0.006], [broken + 0.006, 1]] : [[0, 1]];
      const s0 = s; s += len;
      const tintC = tintGranite(r), rC = r();
      for (const [fa, fb] of parts) {
        const sa = s0 + 0.004 + (len - 0.008) * fa, sb = s0 + 0.004 + (len - 0.008) * fb;
        const nSeg = Math.max(1, Math.ceil((sb - sa) / 0.25));
        const off = (t) => oA + (oB - oA) * (fa + (fb - fa) * t);
        const loc = [];
        for (let i = 0; i <= nSeg; i++) { const t = i / nSeg; loc.push([sa + (sb - sa) * t, side * (w / 2 - curbW + off(t))]); }
        for (let i = nSeg; i >= 0; i--) { const t = i / nSeg; loc.push([sa + (sb - sa) * t, side * (w / 2 + off(t))]); }
        const poly = mapPoly(F, loc);
        if (skip(poly)) continue;
        const pl = fitPlane(poly, gh, 0.045 + (r() - 0.5) * 0.008 + (r2() - 0.6) * 0.012);
        const fm = F.at(clamp((sa + sb) / 2, 0, F.length));
        const lean = r2() < 0.22 || broken ? 0.025 + 0.05 * r2() : 0;
        pl.gx -= side * fm.nx * lean; pl.gz -= side * fm.nz * lean;
        if (broken) { pl.gx += (r2() - 0.5) * 0.03; pl.gz += (r2() - 0.5) * 0.03; pl.y -= 0.006 * r2(); }
        const exFn = exFor(p, poly, 0, (sv, sd) => w / 2 + (oA + oB) / 2, 0.3);
        addStone(mb.granite, { poly, top: pl, bevel: 0.004 + 0.003 * r2(), segs: 2, depth: 0.2, round: 0.004, color: tintC, uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: rC, chip: broken ? 0.7 : 0.35 + 0.3 * r2(), chipSize: 0.012 + 0.008 * r2(), exFn });
        stats.stones++;
      }
    }
  }
  // herringbone in a frame rotated 45° to the path
  const lowAt = lowAlong(p, gh);
  const BL = 0.24, BW = 0.053, J = 0.0045, Lj = BL + J, Wj = BW + J;
  const umax = w / 2 - curbW - 0.009;   // r3b: curbs may sit up to 7 mm further in
  const c = Math.SQRT1_2;
  const toSU = (a, b) => [(a + b) * c, (b - a) * c];   // pattern (a,b) -> path local (s,u)
  // pattern-space bounds of the strip
  const corners = [[S0, -umax], [L, -umax], [L, umax], [S0, umax]].map(([s, u]) => [(s - u) * c, (s + u) * c]);
  const amin = Math.min(...corners.map((q) => q[0])) - 0.5, amax = Math.max(...corners.map((q) => q[0])) + 0.5;
  const bmin = Math.min(...corners.map((q) => q[1])) - 0.5, bmax = Math.max(...corners.map((q) => q[1])) + 0.5;
  // origins O = m*(Wj,Wj) + n*(Lj,-Lj)
  const bricks = [];
  for (let n = -Math.ceil((amax - amin) / Lj) - 4; n <= Math.ceil((amax - amin) / Lj) + 4; n++) {
    for (let m = -Math.ceil((bmax - bmin + amax - amin) / Wj) - 4; m <= Math.ceil((bmax - bmin + amax - amin) / Wj) + 4; m++) {
      const ox = m * Wj + n * Lj, oy = m * Wj - n * Lj;
      if (ox < amin - 1 || ox > amax + 1 || oy < bmin - 1 || oy > bmax + 1) continue;
      bricks.push([[ox, oy], [ox + BL, oy], [ox + BL, oy + BW], [ox, oy + BW]]);
      const vx = ox + Lj, vy = oy + Wj - Lj;
      bricks.push([[vx, vy], [vx + BW, vy], [vx + BW, vy + BL], [vx, vy + BL]]);
    }
  }
  for (const b of bricks) {
    let loc = b.map(([a, bb]) => toSU(a, bb));
    const sc = loc.reduce((acc, q) => acc + q[0], 0) / 4, uc = loc.reduce((acc, q) => acc + q[1], 0) / 4;
    if (sc < S0 - 0.2 || sc > L + 0.2 || Math.abs(uc) > umax + 0.2) continue;
    loc = clipHalf(loc, 0, umax, 0, 1);
    if (loc.length < 3) continue;
    loc = clipHalf(loc, 0, -umax, 0, -1);
    if (loc.length < 3) continue;
    loc = clipHalf(loc, L - 0.004, 0, 1, 0);
    if (loc.length < 3) continue;
    loc = clipHalf(loc, S0 + 0.004, 0, -1, 0);
    if (loc.length < 3) continue;
    const area = Math.abs(polyArea(loc));
    if (area < BL * BW * 0.05) continue;
    const poly = mapPoly(F, loc);
    if (skip(poly)) continue;
    // per-brick settlement / tilt, wear (worn bricks: rounder arris, dished), chipped corners
    const [bcx, bcz] = polyCentroid(poly);
    const pr = F.project(bcx, bcz);
    const low = clamp(lowAt(pr.s), 0, 1);
    const exFn = exFor(p, poly, low, null);
    const trB = exFn(bcx, bcz)[1];
    const wear = Math.max(r(), trB * (0.6 + 0.4 * r2()));
    // walked centre line settles a few mm (a shallow trough that holds water after rain)
    const pl = fitPlane(poly, gh, 0.032 + (r() - 0.5) * 0.008 - wear * 0.003 - trB * 0.004 - low * 0.004);
    pl.gx += (r() - 0.5) * 0.024; pl.gz += (r() - 0.5) * 0.024;
    addStone(mb.brick, { poly, top: pl, bevel: 0.0015 + wear * wear * 0.006, segs: 2, depth: 0.06, round: 0.002 + 0.003 * wear, roundSegs: 1, chip: 0.15 + 0.5 * r(), chipSize: 0.005 + 0.007 * r(), chipRes: 0.025,
      color: tintBrick(r), edgeDark: 0.78, ...brickUV(poly, r), rand: r(), topNoise: 0.0012 + 0.0015 * wear, topFreq: 9, dome: -0.0015 * wear, exFn });
    stats.stones++;
  }
}

// 花街 strip: brick-on-edge borders + mosaic ribbon
function pebblePath(p, r, gh, skip, mb, env, stats) {
  const F = p.frame, L = F.length, w = p.width;
  const bw = 0.055, gap = 0.004;
  // borders: bricks on edge laid lengthwise, two rows each side
  for (const side of [-1, 1]) {
    for (let row = 0; row < 2; row++) {
      let s = row * 0.12;
      const uA = side * (w / 2 - bw * (row + 1)), uB = side * (w / 2 - bw * row - gap);
      while (s < L) {
        const len = Math.min(0.24, L - s); if (len < 0.05) break;
        const loc = [[s + gap, uA], [s + len - gap, uA], [s + len - gap, uB], [s + gap, uB]];
        const poly = mapPoly(F, loc);
        s += len;
        if (skip(poly)) continue;
        // r3b: hand-laid border bricks: a few mm proud / settled, slightly tipped, the outer row leaning out
        const pl = fitPlane(poly, gh, 0.03 + (r() - 0.5) * 0.004 + (env.r2() - 0.55) * 0.008);
        const fm = F.at(clamp(s - len / 2, 0, L));
        const lean = row === 0 ? 0.03 * env.r2() : 0.012 * (env.r2() - 0.5);
        pl.gx -= side * fm.nx * lean; pl.gz -= side * fm.nz * lean;
        pl.gx += (env.r2() - 0.5) * 0.012; pl.gz += (env.r2() - 0.5) * 0.012;
        addStone(mb.brick, { poly, top: pl, bevel: 0.004 + r() * 0.003, segs: 2, depth: 0.06, round: 0.003, roundSegs: 1, color: tintBrick(r), ...brickUV(poly, r), rand: r(),
          chip: 0.2 + 0.4 * env.r2(), chipSize: 0.006 + 0.006 * env.r2(), chipRes: 0.025, exFn: exFor(p, poly, 0, row === 0 ? (sv, sd) => w / 2 - gap : null, 0.3) });
        stats.stones++;
      }
    }
  }
  env.strip?.(p, F, w / 2 - 2 * bw - gap, (s, u) => {
    const q = F.map(s, u); return gh(q[0], q[1]) + 0.022;
  }, (x, z) => env.blocked(x, z, p));
}

// 黄石蹬道: irregular natural slabs (0.6-1.2 m wide, yaw ±12°, partly buried), single or paired per tread,
// landings of several slabs, the lower slab tucked under the higher one, odd flanking boulders at the risers
/** angular split-stone slab: a skewed quad with jittered corners, one or two knocked-off corners, wavy edges */
function splitSlabOutline(cx, cz, W, D, ang, r) {
  const c = Math.cos(ang), s = Math.sin(ang);
  let loc = [[-W / 2, -D / 2], [W / 2, -D / 2], [W / 2, D / 2], [-W / 2, D / 2]].map(([x, z]) => [x + (r() - 0.5) * 0.07, z + (r() - 0.5) * 0.05]);
  const skew = (r() - 0.5) * 0.12; loc = loc.map(([x, z]) => [x + z * skew, z]);
  const chips = r() < 0.5 ? 1 : 2;
  for (let k = 0; k < chips; k++) {
    const i = Math.floor(r() * loc.length), a = loc[(i - 1 + loc.length) % loc.length], p = loc[i], b = loc[(i + 1) % loc.length];
    const ta = 0.04 + r() * 0.09, tb = 0.03 + r() * 0.07;
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    loc.splice(i, 1, [p[0] + (a[0] - p[0]) * Math.min(0.35, ta / la), p[1] + (a[1] - p[1]) * Math.min(0.35, ta / la)], [p[0] + (b[0] - p[0]) * Math.min(0.35, tb / lb), p[1] + (b[1] - p[1]) * Math.min(0.35, tb / lb)]);
  }
  const out = [];
  for (let i = 0; i < loc.length; i++) {
    const a = loc[i], b = loc[(i + 1) % loc.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(len / 0.14));
    const nx = -(b[1] - a[1]) / len, nz = (b[0] - a[0]) / len;
    for (let k = 0; k < n; k++) { const t = k / n, w = k ? (r() - 0.5) * 0.018 : 0; out.push([a[0] + (b[0] - a[0]) * t + nx * w, a[1] + (b[1] - a[1]) * t + nz * w]); }
  }
  return out.map(([x, z]) => [cx + x * c - z * s, cz + x * s + z * c]);
}
const FLANK_LUMPS = false;   // r5: kept off — the rockery module places the path / hill stones this round (brown 黄石 lumps beside its grey lake rock mixed badly); the hook (own rng stream) stays for A/B
function stepsPath(p, r, gh, skip, mb, env, stats) {
  const F = p.frame, w = p.width, L = F.length;
  const tr = p.steps.treads;
  const M = mb.blue, MB = mb.yellow;
  const slab = (a, b, y, bottom) => {
    const depth = b - a; if (depth < 0.12) return;
    const f = F.at(clamp((a + b) / 2, 0, L));
    const items = [];
    const pk = r();
    if (pk < 0.5 || w < 0.85) {
      const W = pk < 0.12 ? 1.05 + 0.15 * r() : clamp(w * (0.62 + 0.4 * r()), 0.6, 1.1);
      items.push([(r() - 0.5) * Math.max(0.06, w + 0.16 - W), W]);
    } else {
      const A = 0.6 + 0.2 * r(), B = 0.32 + 0.22 * r(), gap = 0.02 + 0.04 * r();
      const tot = A + B + gap, left = -tot / 2 + (r() - 0.5) * 0.08;
      const [wa, wb] = r() < 0.5 ? [A, B] : [B, A];
      items.push([left + wa / 2, wa], [left + wa + gap + wb / 2, wb]);
    }
    for (const [uc, W] of items) {
      const ds = (r() - 0.5) * 0.02;
      const cx = f.x + f.nx * uc + f.tx * ds, cz = f.z + f.nz * uc + f.tz * ds;
      const yaw = (r() - 0.5) * 2 * 0.21 * (W > 0.95 ? 0.6 : 1);
      const ang = Math.atan2(f.nz, f.nx) + yaw;
      const poly = r() < 0.62 ? splitSlabOutline(cx, cz, W, depth + 0.02, ang, r) : blobOutline(cx, cz, W / 2, depth / 2 + 0.01, ang, r, 18, 0.1 + 0.1 * r());
      const [qx, qz] = polyCentroid(poly);
      if (env.blocked(qx, qz, p)) continue;
      const top = { y: y + (r() - 0.5) * 0.016, gx: (r() - 0.5) * 0.05, gz: (r() - 0.5) * 0.05 };
      // split (cleft) stone: small arris radius (0-8 mm) broken by chips and flakes, a rough cleft top with
      // a worn dish (1-2 cm) along the walking line, irregular split sides bedded deep into the soil
      const worn = r();
      // walked: the tread centre along the walking line (aStone2.y) — smoothed, polished, deeper dish
      const exFn = exFor(p, poly, 0, (sv, sd) => w / 2 + 0.08);
      addStone(mb.step, { exFn, poly, top, bottom: bottom - 0.04 - r() * 0.06, bevel: 0.002 + 0.006 * r(), segs: 2, round: 0.004 + 0.008 * r(), roundSegs: 2,
        color: tintStepStone(r).map((v, i) => v * [0.66, 0.655, 0.64][i]), edgeDark: 0.9, footDark: 0.6,
        uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), dome: -(0.008 + 0.012 * worn), topNoise: 0.005 + 0.006 * r(), topFreq: 2.4 + 2.4 * r(),
        topNoise2: 0.0018 + 0.0022 * (1 - worn), topFreq2: 9 + 6 * r(), topRings: [0.9, 0.76, 0.58, 0.36, 0.16],
        chip: 0.6 + 0.4 * r(), chipSize: 0.018 + 0.022 * r(), chipRes: 0.035, sideJag: 0.012 + 0.016 * r(), sideRows: 4 });   // r5: flat split risers, not loaves
      stats.stones++;
    }
  };
  for (let k = 0; k < tr.length; k++) {
    const t = tr[k], prev = tr[k - 1], next = tr[k + 1];
    const len = t.s1 - t.s0;
    if (len < 0.05) continue;
    const dPrev = prev ? prev.y - t.y : 0, dNext = next ? next.y - t.y : 0;
    const sA = t.s0 - (dPrev > 0.02 ? 0.08 + 0.05 * r() : -(0.006 + r() * 0.02));
    const sB = t.s1 + (dNext > 0.02 ? 0.08 + 0.05 * r() : -(0.006 + r() * 0.02));
    const exp = Math.max(-dPrev, -dNext, 0);                       // height standing above a lower neighbour
    const bottom = t.y - Math.max(exp, 0.06) - 0.07 - r() * 0.05;
    const rows = len > 0.8 ? Math.ceil(len / (0.42 + r() * 0.14)) : 1;
    let ra = sA;
    for (let ri = 0; ri < rows; ri++) {
      const rb = ri === rows - 1 ? sB : sA + (sB - sA) * (ri + 1) / rows + (r() - 0.5) * 0.06;
      slab(ri === 0 ? ra : ra + 0.014 + r() * 0.03, rb, t.y + (rows > 1 ? (r() - 0.5) * 0.014 : 0), bottom);
      ra = rb;
    }
    // flanking stones, half buried in the cut bank, where the flight steps up (r5: own rng stream so the slab layout
    // keeps its sequence; small angular split stones, not domed lumps — the big flank stones are the rockery's)
    if (FLANK_LUMPS && (exp > 0.09 || (prev && dPrev > 0.09))) {
      const q = env.r2;
      for (const side of [-1, 1]) {
        if (q() > 0.45) continue;
        const sv = clamp(t.s0 + (q() - 0.25) * Math.min(0.35, len), 0, L);
        const f = F.at(sv);
        const u = side * (w / 2 + 0.12 + 0.22 * q());
        const cx = f.x + f.nx * u, cz = f.z + f.nz * u;
        if (env.blocked(cx, cz, p)) continue;
        const g = gh(cx, cz);
        const hi = Math.max(t.y, prev ? prev.y : t.y);
        const rx = 0.1 + 0.13 * q(), rz = 0.08 + 0.1 * q();
        const topY = Math.min(hi + 0.02, g + 0.03 + 0.07 * q());
        const poly = blobOutline(cx, cz, rx, rz, q() * 6.28, q, 9, 0.22);
        addStone(MB, { poly, top: { y: topY, gx: (q() - 0.5) * 0.3, gz: (q() - 0.5) * 0.3 }, bottom: g - 0.25, bevel: Math.min(rx, rz) * (0.12 + 0.1 * q()), segs: 2,
          color: tintBoulder(q).map((v, i) => v * [0.85, 0.84, 0.8][i]), edgeDark: 0.85, footDark: 0.5, uvRot: q() * 6.28, uvOff: [q() * 20, q() * 20], rand: (Math.floor(q() * 13) + 0.72 + 0.26 * q()) / 13.7,
          dome: 0.008 + 0.012 * q(), topNoise: 0.008, topFreq: 3.5, chip: 0.6, chipSize: 0.015, chipRes: 0.04, sideJag: 0.025 });
        stats.stones++;
      }
    }
  }
}
