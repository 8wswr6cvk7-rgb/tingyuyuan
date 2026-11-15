// =============================================================================
//  audio/scene.js — 声音 (r4): what the listener is near. Pure functions of a world position (plus the static scene),
//  shared by the live engine and the offline film track:
//    roof    rain on roof tiles / wall copings around (rain-occlusion height map well above the ground), weighted
//            by area / distance², with its centroid (the roof bed is panned there; overhead inside the hall)
//    leaves  tree canopies (layout.SPECIMENS) + shrub beds,  bamboo  bamboo groves (PLANT_ZONES.bamboo)
//    pond    open water nearby (nearest water point),  shore  nearest shore point (lapping)
//    paving  hard paving / rock tops nearby,  interior  inside an interior volume (env.interiorVolumes, same soft
//            box maths as env.js),  shelter  something solid right above (porch, corridor, pavilion)
//  plus static source spots: trees for birds, reeds / lotus edges for frogs, shrub beds for crickets, banana clumps,
//  and the weather module's drip emitters in a 2 m grid (nearest-K query + far drip density).
// =============================================================================
import { pointInPolygon, distToPolyline } from '../util.js';
import { smoothstep, clamp } from './dsp.js';

const RINGS = [[0, 1], [1.5, 6], [3, 10], [5, 14], [8, 18], [12, 22]];   // [radius m, samples] for the roof scan

export function createProbe(ctx) {
  const L = ctx.layout, env = ctx.env;
  const gh = (x, z) => L.groundHeight(x, z);

  // ---------------------------------------------------------------- static spots
  const trees = L.SPECIMENS.filter((s) => s.sp !== 'banana').map((s) => {
    const base = s.baseY ?? gh(s.pos[0], s.pos[1]);
    return { sp: s.sp, x: s.pos[0], z: s.pos[1], y: base + s.height * 0.65, r: Math.max(1.2, s.height * 0.3), h: s.height };
  });
  const bananas = L.SPECIMENS.filter((s) => s.sp === 'banana').map((s) => {
    const base = s.baseY ?? gh(s.pos[0], s.pos[1]);
    return { x: s.pos[0], z: s.pos[1], y: base + s.height * 0.6 };
  });
  const polyArea = (P) => { let a = 0; for (let i = 0; i < P.length; i++) { const [x0, z0] = P[i], [x1, z1] = P[(i + 1) % P.length]; a += x0 * z1 - x1 * z0; } return Math.abs(a) / 2; };
  const centroid = (P) => { let x = 0, z = 0; for (const p of P) { x += p[0]; z += p[1]; } return [x / P.length, z / P.length]; };
  const shrubs = (L.PLANT_ZONES?.shrubBeds || []).map((P) => { const [x, z] = centroid(P); return { x, z, y: gh(x, z) + 0.8, a: polyArea(P) }; });
  const bamboo = [];
  for (const P of L.PLANT_ZONES?.bamboo || []) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of P) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    for (let x = x0 + 1; x < x1; x += 2) for (let z = z0 + 1; z < z1; z += 2) if (pointInPolygon(x, z, P)) bamboo.push({ x, z, y: gh(x, z) + 3.5 });
  }
  const WY = L.WATER_Y;
  const frogSpots = [];
  for (const pl of L.AQUATIC?.reeds || []) for (const [x, z] of pl) frogSpots.push({ x, z, y: WY + 0.05 });
  for (const P of [L.AQUATIC?.lotus, L.AQUATIC?.waterLily]) for (const [x, z] of P || []) frogSpots.push({ x, z, y: WY + 0.05 });
  for (let i = 0; i < L.POND.length; i += 9) { const [x, z] = L.POND[i]; frogSpots.push({ x, z, y: WY + 0.1 }); }
  const cricketSpots = [0, 2, 3, 6, 8, 1].map((i) => shrubs[i % Math.max(1, shrubs.length)]).filter(Boolean).map((s, k) => ({ x: s.x + (k % 2 ? 0.7 : -0.6), z: s.z + (k % 3 ? 0.5 : -0.4), y: gh(s.x, s.z) + 0.15 }));
  const paveLines = (L.PATHS || []).map((p) => ({ pts: p.pts, hw: (p.width || 1) / 2 }));
  const pavePolys = [L.COURTYARD?.poly, L.COURTYARD?.terrace].filter(Boolean);
  const apron = L.COURTYARD?.apron;

  // ---------------------------------------------------------------- helpers
  function nearestOnPolygon(x, z, P) {
    let best = Infinity, bx = 0, bz = 0;
    for (let i = 0; i < P.length; i++) {
      const [ax, az] = P[i], [cx, cz] = P[(i + 1) % P.length];
      const dx = cx - ax, dz = cz - az, l2 = dx * dx + dz * dz || 1;
      const t = clamp(((x - ax) * dx + (z - az) * dz) / l2);
      const px = ax + dx * t, pz = az + dz * t, d = (x - px) ** 2 + (z - pz) ** 2;
      if (d < best) { best = d; bx = px; bz = pz; }
    }
    return { x: bx, z: bz, d: Math.sqrt(best) };
  }
  function interiorAt(p) {
    let inside = 0;
    for (const V of env.interiorVolumes || []) {
      let f = V.weight ?? 1;
      for (let a = 0; a < 3 && f > 0; a++) {
        const q = a === 0 ? p.x : a === 1 ? p.y : p.z, s = V.soft?.[a] ?? 0.3;
        f *= smoothstep(V.min[a], V.min[a] + s, q) * (1 - smoothstep(V.max[a] - s, V.max[a], q));
      }
      inside = Math.max(inside, f);
    }
    return inside;
  }
  const occ = () => ctx.rainOcc;

  // ---------------------------------------------------------------- analysis
  function analyze(p) {
    const O = occ();
    const ground = gh(p.x, p.z);
    // roof / rock scan
    let rw = 0, rx = 0, ry = 0, rz = 0, sw = 0;
    if (O) {
      for (let ri = 0; ri < RINGS.length; ri++) {
        const [rad, cnt] = RINGS[ri];
        const dr = ri === 0 ? 0.75 : (RINGS[Math.min(RINGS.length - 1, ri + 1)][0] - RINGS[ri - 1][0]) / 2;
        const area = ri === 0 ? Math.PI * 0.75 * 0.75 : 2 * Math.PI * rad * dr / cnt;
        for (let k = 0; k < cnt; k++) {
          const a = (k + 0.5 * (ri & 1)) / cnt * Math.PI * 2;
          const sx = p.x + Math.cos(a) * rad, sz = p.z + Math.sin(a) * rad;
          const h = O.heightAt(sx, sz);
          if (h < -99) continue;
          const g = gh(sx, sz);
          const rk = O.rockHeightAt ? O.rockHeightAt(sx, sz) : -100;
          const d2 = (sx - p.x) ** 2 + (h - p.y) ** 2 + (sz - p.z) ** 2;
          if (rk > -99 && rk >= h - 0.05) { if (h > g + 0.3) sw += area / (1 + d2 / 9); continue; }
          if (h < g + 1.4) continue;
          const c = area / (1 + Math.max(0.25, d2) / 9);
          rw += c; rx += c * sx; ry += c * h; rz += c * sz;
        }
      }
    }
    const roof = rw > 1e-6 ? { w: Math.min(1.6, rw / 40), x: rx / rw, y: ry / rw, z: rz / rw } : { w: 0, x: p.x, y: p.y + 4, z: p.z };
    // shelter right above (5 taps)
    let shelter = 0;
    if (O) for (const [dx, dz] of [[0, 0], [0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]]) if (O.heightAt(p.x + dx, p.z + dz) > p.y + 0.15) shelter += 0.2;
    // canopies
    let lw = 0, lx = 0, ly = 0, lz = 0;
    for (const t of trees) {
      const d = Math.max(0.5, Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z) - t.r * 0.5);
      const c = Math.PI * t.r * t.r / Math.pow(1 + d * d / 9, 1.5);
      lw += c; lx += c * t.x; ly += c * t.y; lz += c * t.z;
    }
    for (const s of shrubs) {
      const d = Math.hypot(s.x - p.x, s.y - p.y, s.z - p.z), c = 0.3 * s.a / Math.pow(1 + d * d / 9, 1.5);
      lw += c; lx += c * s.x; ly += c * s.y; lz += c * s.z;
    }
    const inGarden = p.x > L.GARDEN.minX && p.x < L.GARDEN.maxX && p.z > L.GARDEN.minZ && p.z < L.GARDEN.maxZ;
    const leaves = lw > 1e-6 ? { w: Math.min(1.5, lw / 22 + (inGarden ? 0.12 : 0.05)), x: lx / lw, y: ly / lw, z: lz / lw } : { w: 0.1, x: p.x, y: p.y + 3, z: p.z };
    let bw = 0, bx = 0, by = 0, bz = 0;
    for (const b of bamboo) {
      const d2 = (b.x - p.x) ** 2 + (b.y - p.y) ** 2 + (b.z - p.z) ** 2, c = 4 / Math.pow(1 + d2 / 9, 1.5);
      bw += c; bx += c * b.x; by += c * b.y; bz += c * b.z;
    }
    const bam = bw > 1e-6 ? { w: Math.min(1.5, bw / 14), x: bx / bw, y: by / bw, z: bz / bw } : { w: 0, x: p.x, y: p.y, z: p.z };
    // pond
    const inPond = pointInPolygon(p.x, p.z, L.POND);
    const sh = nearestOnPolygon(p.x, p.z, L.POND);
    let pond;
    if (inPond) { const dv = Math.max(0.3, p.y - WY); pond = { w: 1 / (1 + (dv / 4) ** 2), x: p.x, y: WY, z: p.z, d: dv }; }
    else {
      // push the source 2.5 m into the water (rain on the open water beyond the bank)
      const dx = sh.x - p.x, dz = sh.z - p.z, l = Math.hypot(dx, dz) || 1;
      const px = sh.x + dx / l * 2.5, pz = sh.z + dz / l * 2.5;
      const d = Math.hypot(px - p.x, WY - p.y, pz - p.z);
      pond = { w: 1.25 / (1 + (d / 5) ** 2), x: px, y: WY, z: pz, d };
    }
    const shoreD = Math.hypot(sh.d, Math.max(0, p.y - WY - 1.2));
    const shore = { x: sh.x, y: WY + 0.05, z: sh.z, d: shoreD, w: shoreD < 14 ? 1 / (1 + (shoreD / 2.5) ** 2) : 0 };
    // paving
    let dp = Infinity;
    for (const P of pavePolys) if (pointInPolygon(p.x, p.z, P)) dp = 0;
    if (apron && p.x > apron[0] && p.x < apron[1] && p.z > apron[2] && p.z < apron[3]) dp = 0;
    if (dp > 0) for (const l of paveLines) dp = Math.min(dp, Math.max(0, distToPolyline(p.x, p.z, l.pts) - l.hw));
    const alt = Math.max(0, p.y - ground - 1.6);
    const paving = clamp(1 / (1 + (dp / 3) ** 2) / (1 + alt * alt / 9) + Math.min(0.5, sw / 20), 0, 1.3);
    return {
      ground, alt, interior: interiorAt(p), shelter, inGarden,
      roof, leaves, bamboo: bam, pond, shore, paving, rock: Math.min(1, sw / 20),
    };
  }

  // ---------------------------------------------------------------- drip emitters (weather module), 2 m grid
  let grid = null;
  function dripGrid() {
    const em = ctx.weather?.drips?.emitters;
    if (!em || !em.length) return null;
    if (grid && grid.src === em) return grid;
    const G = new Map(), CS = 2;
    const key = (ix, iz) => ix * 65536 + iz;
    em.forEach((e, i) => {
      const ix = Math.floor(e.x / CS), iz = Math.floor(e.z / CS), k = key(ix, iz);
      let c = G.get(k); if (!c) { c = { ix, iz, list: [], rate: 0, x: 0, y: 0, z: 0 }; G.set(k, c); }
      c.list.push(i); c.rate += 1 / e.T; c.x += e.x / e.T; c.y += e.landY / e.T; c.z += e.z / e.T;
    });
    for (const c of G.values()) { c.x /= c.rate; c.y /= c.rate; c.z /= c.rate; }
    grid = { src: em, G, CS, key };
    return grid;
  }
  /** nearest K drip emitters within R m (indices into ctx.weather.drips.emitters) + far drip density (drops/s, distance weighted) */
  function drips(p, K = 12, R = 10, RF = 26) {
    const g = dripGrid();
    if (!g) return { near: [], far: 0, farPos: { x: p.x, y: p.y, z: p.z } };
    const em = g.src, cx = Math.floor(p.x / g.CS), cz = Math.floor(p.z / g.CS), n = Math.ceil(RF / g.CS);
    const cand = [];
    let far = 0, fw = 0, fx = 0, fy = 0, fz = 0;
    for (let ix = cx - n; ix <= cx + n; ix++) for (let iz = cz - n; iz <= cz + n; iz++) {
      const c = g.G.get(g.key(ix, iz)); if (!c) continue;
      const d2c = (c.x - p.x) ** 2 + (c.y - p.y) ** 2 + (c.z - p.z) ** 2;
      if (d2c > RF * RF) continue;
      if (d2c < (R + 2) * (R + 2)) for (const i of c.list) {
        const e = em[i], d2 = (e.x - p.x) ** 2 + (e.landY - p.y) ** 2 + (e.z - p.z) ** 2;
        if (d2 < R * R) cand.push([d2, i]);
      }
      const w = c.rate / (1 + d2c / 25);
      far += w; fw += w; fx += w * c.x; fy += w * c.y; fz += w * c.z;
    }
    cand.sort((a, b) => a[0] - b[0]);
    const near = cand.slice(0, K).map((c) => c[1]);
    // the near ones are voiced individually: take them out of the far density
    for (const i of near) { const e = em[i], d2 = (e.x - p.x) ** 2 + (e.landY - p.y) ** 2 + (e.z - p.z) ** 2; far -= (1 / e.T) / (1 + d2 / 25); }
    return { near, far: Math.max(0, far), farPos: fw > 1e-6 ? { x: fx / fw, y: fy / fw, z: fz / fw } : { x: p.x, y: p.y, z: p.z } };
  }

  return {
    analyze, drips, trees, bananas, bamboo, shrubs, frogSpots, cricketSpots, interiorAt, nearestOnPolygon,
    emitters: () => ctx.weather?.drips?.emitters || null,
    inPond: (x, z) => pointInPolygon(x, z, L.POND),
    waterY: WY,
  };
}
