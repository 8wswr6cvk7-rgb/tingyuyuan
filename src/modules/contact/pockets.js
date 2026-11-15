// 接地 POCKETS (r7 s3 contact, M5 iteration p1, ?ctpocket=1, DEFAULT OFF): the soil BETWEEN stacked stones.
// Client box 1 (hill view): the gaps between the rockery stones read as one smooth olive sheet with a clean edge. v10h kept every
// contact layer off banks steeper than ~42 deg, which is exactly where those gaps are. A real rockery pocket holds dark damp humus
// with fibres and roots, small chips wedged into the crease, moss as separate cushions with dark gaps, and 麦冬 / ferns rooted in it.
//
// pocketMap(): one CPU raster (5 cm) of where such pockets are, read from the stones' own CONTACT RINGS (rubble.js ringOf: where
// each stone's surface really crosses the ground; outward normal per point) and the terrain height:
//   weight  0..1  a terrain cell close to a natural stone (<= ~0.6 m, never inside it) that is either STEEP (a bank between stones)
//                 or ENCLOSED (stone ring points in >= 3-5 of 8 directions within 0.65 m, from >= 2 stones)
//   crease  0..1  the junction line itself (0-8 cm from the stone face)
// Used by rubble.js (wedged chips, humus clods, root fibres), field.js (texture tCtPocket -> contactGround / contactPocket GLSL
// for the ground and the moss carpet) and plants.js (pocket tufts). Stored on ctx.registry.ctPocket.
import * as THREE from 'three';

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
// 11-05 CLIENT DECISION ('都按建议来'): DEFAULT ON; '=0' restores the old default (all off: ?ctfield=0&ctrock=0&ctrubble=0&ctapron=0&ctpavgy=0&ctpocket=0)
export const POCKET_ON = PARAMS.get('ctpocket') !== '0';
// p1e (diagnosis of the RT ground holes on D3D11, 11-05): ?ctpkcheap=1 -> contactPocket() is texture-only and the Worley cushion
// term is a separate function used once (by contactGround); the terrain calls contactPocket() three times
export const POCKET_CHEAP = PARAMS.get('ctpkcheap') === '1';
// ?ctpocket=<strength>,<debris>,<tufts>  (default 1,1,1.5 = the client's DENSE choice 11-05; 1,1,1 = the p4 default): strength scales
// the pocket weight (ground + moss side), debris the chip / clod / root counts, tufts the plant density
export const PQ = (() => { const a = (PARAMS.get('ctpocket') || '').split(',').map(Number); return [1, 1, 1.5].map((d, i) => (Number.isFinite(a[i]) && a[i] >= 0 && (i > 0 || a[i] > 0) ? a[i] : d)); })();

const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * ring: [{ x, y, z, nx, nz, sid, granite }] (contact ring points, sid = stone index), heightAt(x, z) terrain height.
 * Returns { at(x, z) -> { w, crease, d, sl }, x0, z0, nx, nz, res, W (Float32 weight), C (crease), D (distance), stats }.
 */
export function pocketMap(ring, heightAt, opts = {}) {
  const t0 = performance.now();
  const RES = opts.res || 0.05, R = 0.65, waterY = opts.waterY ?? -1e9;
  const pts = ring.filter((p) => !p.granite && p.y > waterY + 0.04);
  if (!pts.length) return null;
  let minX = 1e9, minZ = 1e9, maxX = -1e9, maxZ = -1e9;
  for (const p of pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
  const x0 = minX - R, z0 = minZ - R, nx = Math.ceil((maxX - minX + 2 * R) / RES) + 1, nz = Math.ceil((maxZ - minZ + 2 * R) / RES) + 1;
  // spatial hash of ring points, 0.25 m buckets
  const HC = 0.25, hash = new Map();
  const hk = (i, j) => i * 92821 + j;
  for (const p of pts) { const k = hk(Math.floor(p.x / HC), Math.floor(p.z / HC)); let a = hash.get(k); if (!a) hash.set(k, a = []); a.push(p); }
  // candidate cells: stamped within R of a ring point
  const N = nx * nz, cand = new Uint8Array(N), rS = Math.ceil(R / RES);
  for (const p of pts) {
    const ci = Math.round((p.x - x0) / RES), cj = Math.round((p.z - z0) / RES);
    for (let dj = -rS; dj <= rS; dj += 2) for (let di = -rS; di <= rS; di += 2) {
      const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
      cand[j * nx + i] = 1;
    }
  }
  // dilate the stride-2 stamp by one cell
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; if (cand[k] === 1) { if (i + 1 < nx && !cand[k + 1]) cand[k + 1] = 2; if (j + 1 < nz && !cand[k + nx]) cand[k + nx] = 2; if (i + 1 < nx && j + 1 < nz && !cand[k + nx + 1]) cand[k + nx + 1] = 2; } }
  const W = new Float32Array(N), C = new Float32Array(N), D = new Float32Array(N).fill(9), SL = new Float32Array(N);
  const DOT = new Float32Array(N), SID = new Int16Array(N).fill(-1);   // p1e debug: signed offset along the nearest ring normal, its stone
  let nPocket = 0, nInside = 0, nRescued = 0;
  const e = 0.06;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i; if (!cand[k]) continue;
    const x = x0 + i * RES, z = z0 + j * RES;
    const bi = Math.floor(x / HC), bj = Math.floor(z / HC);
    let best = null, bd = 9, sect = 0, sids = new Set();
    for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) {
      const a = hash.get(hk(bi + di, bj + dj)); if (!a) continue;
      for (const p of a) {
        const dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz);
        if (d > R) continue;
        if (d < bd) { bd = d; best = p; }
        sect |= 1 << ((Math.floor((Math.atan2(dz, dx) + Math.PI) / (Math.PI / 4))) & 7);
        if (sids.size < 4) sids.add(p.sid);
      }
    }
    if (!best) continue;
    D[k] = bd; DOT[k] = (x - best.x) * best.nx + (z - best.z) * best.nz; SID[k] = best.sid ?? -1;
    // inside the stone: behind the nearest ring point's outward face
    // p1f (box-1 rays 11-05: a third of the VISIBLE soil cells next to the compound mass cliff2 sat 3-9 cm 'behind' the nearest
    // ring point's normal = a concave outline, not the inside): borderline cells (-12..-1.5 cm) ask the stone itself (a ray along
    // the terrain normal, opts.exposed) and stay soil when nothing of that stone is in front of them
    const dot = (x - best.x) * best.nx + (z - best.z) * best.nz;
    if (dot < -0.015 && (dot < -0.12 || !opts.exposed || !opts.exposed(x, z, best.sid))) { nInside++; W[k] = 0; D[k] = 0; continue; }
    if (dot < -0.015) nRescued++;
    const gx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e), gz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
    const sl = Math.hypot(gx, gz); SL[k] = sl;
    let enc = 0; for (let b = 0; b < 8; b++) enc += (sect >> b) & 1;
    // p1f: the hill's soil between the stones runs at 70-77 deg in box 1 (the terrain IS soil there): fade only above ~76-80 deg;
    // a large compound mass (cliff1 / cliff2) wraps a pocket on its own, so one stone id counts .8 (was .55)
    const steep = sm(0.42, 0.85, sl) * (1 - sm(4.0, 5.5, sl));
    const encl = sm(2.5, 4.5, enc) * (sids.size >= 2 ? 1 : 0.8);
    const near = 1 - sm(0.32, 0.62, bd);
    const w = near * Math.max(steep, encl);
    W[k] = w; C[k] = 1 - sm(0.0, 0.09, bd);
    if (w > 0.3) nPocket++;
  }
  const at = (x, z) => {
    const fi = (x - x0) / RES, fj = (z - z0) / RES, i = Math.round(fi), j = Math.round(fj);
    if (i < 0 || j < 0 || i >= nx || j >= nz) return { w: 0, crease: 0, d: 9, sl: 0, dot: 0, sid: -1 };
    const k = j * nx + i; return { w: W[k], crease: C[k], d: D[k], sl: SL[k], dot: DOT[k], sid: SID[k] };
  };
  const stats = { cells: nx * nz, pocketCells: nPocket, pocketArea: +(nPocket * RES * RES).toFixed(2), inside: nInside, rescued: nRescued, ms: Math.round(performance.now() - t0) };
  return { at, x0, z0, nx, nz, res: RES, W, C, D, SL, stats };
}

/**
 * p1c (planner budget 11-05: the whole pocket stack <= 0.5 M vertices in the hill view): xz distance to where a visitor's eye
 * comes close - the garden PATHS (centre line minus half width) and the first-person POIs. Pocket detail is thinned by it.
 */
export function pathDistFn(layout) {
  const segs = [];
  for (const p of layout.PATHS || []) for (let i = 0; i + 1 < p.pts.length; i++) segs.push([p.pts[i][0], p.pts[i][1], p.pts[i + 1][0], p.pts[i + 1][1], (p.width || 1) / 2]);
  const pts = Object.values(layout.POIS || {}).filter((o) => o.mode === 'fp').map((o) => [o.pos[0], o.pos[2]]);
  return (x, z) => {
    let d = 1e9;
    for (const [ax, az, bx, bz, hw] of segs) {
      const vx = bx - ax, vz = bz - az, L = vx * vx + vz * vz;
      const t = L > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / L)) : 0;
      d = Math.min(d, Math.max(0, Math.hypot(x - ax - t * vx, z - az - t * vz) - hw));
    }
    for (const [px, pz] of pts) d = Math.min(d, Math.hypot(x - px, z - pz));
    return d;
  };
}
/** density factor by path distance d: 1 within full, sparse (.3 -> .1) out to far, 0 beyond */
export const thinK = (d, full, far) => (d <= full ? 1 : d <= far ? 0.3 - 0.2 * (d - full) / (far - full) : 0);
/**
 * hard vertex cap: list items carry { dp, cv, key? } (path distance, vertex cost, optional sort key = dp - k x pocket weight so
 * strong pockets win); keeps the lowest key first (with a little jitter so the cut is not a ring) until the budget is spent.
 * Returns the kept items (order not preserved) and the dropped count.
 */
export function capByDistance(list, budget, r) {
  let tot = 0; for (const o of list) tot += o.cv;
  if (tot <= budget) return { kept: list, dropped: 0 };
  const n0 = list.length;
  // p1f: thin UNIFORMLY first (the distance profile is already in the placement odds), so every pocket keeps its share; the rank
  // cut below only trims what the dice left over the budget
  const f = budget / tot;
  list = list.filter(() => r() < f * 0.97);
  tot = 0; for (const o of list) tot += o.cv;
  if (tot <= budget) return { kept: list, dropped: n0 - list.length };
  const s = list.map((o) => [(o.key ?? o.dp) + 1.5 * r(), o]).sort((a, b) => a[0] - b[0]);
  const kept = []; let v = 0;
  for (const [, o] of s) { if (v + o.cv > budget) continue; v += o.cv; kept.push(o); }
  return { kept, dropped: n0 - kept.length };
}
// ?ctpocketv=<debris k verts>,<plants k verts> (default 60,300 = the client's DENSE choice 11-05; plants read at the client distance)
const PV = (PARAMS.get('ctpocketv') || '').split(',').map(Number);
export const POCKET_BUDGET = { debris: (Number.isFinite(PV[0]) && PV[0] > 0 ? PV[0] : 60) * 1000, plants: (Number.isFinite(PV[1]) && PV[1] > 0 ? PV[1] : 300) * 1000 };

/** a thin, curved root strand (local: starts at the origin, runs along +z, sags / curls), 4 x 7 tube */
export function rootGeometry(seed) {
  let s = seed * 9301 + 49297; const r = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const P = []; let x = 0, y = 0, z = 0, a = (r() - 0.5) * 0.6;
  for (let i = 0; i < 7; i++) { P.push(new THREE.Vector3(x, y, z)); a += (r() - 0.5) * 0.9; x += Math.sin(a) * 0.17; z += Math.cos(a) * 0.17; y = -0.08 * Math.sin(Math.PI * (i + 1) / 7) * (0.4 + r()); }
  const curve = new THREE.CatmullRomCurve3(P);
  const g = new THREE.TubeGeometry(curve, 12, 0.025, 4, false);   // ~1 m long, 2.5 cm thick: x 0.08-0.2 -> 8-20 cm, 2-5 mm
  // taper: full radius at the stone end -> 0.35 at the tip
  const p = g.attributes.position, n = 13 * 5;
  for (let i = 0; i < p.count; i++) {
    const seg = Math.floor(i / 5), t = seg / 12, c = curve.getPointAt(Math.min(1, t));
    const f = 1 - 0.65 * t;
    p.setXYZ(i, c.x + (p.getX(i) - c.x) * f, c.y + (p.getY(i) - c.y) * f, c.z + (p.getZ(i) - c.z) * f);
  }
  void n;
  g.computeVertexNormals();
  return g;
}
