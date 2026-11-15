// 台基 platform (土衬石 / 侧塘石 / 阶沿石), 磉石, floors (方砖 + 木地板), 踏跺 steps.
// All in hall-local coordinates (x = xr, y above finished floor, z = zr). Ground is y = -floorY.
import * as THREE from 'three';
import { rectSubAll } from './geo.js';
import { rng, noise } from '../../core/util.js';

export const TILE = 0.40, TGAP = 0.0028;
export const BOARD_W = 2 / 9;   // 0.222 m nominal board width
// r3 s4: the library wood_floor texture (materials r3) has its OWN board layout: 9 boards per 2 m tile, each edge
// shifted +-15 % by a hash, and one butt joint per board per tile at a hashed position along the grain. With fixed
// 0.222 m geometric boards the painted seams ran 2-3 cm inside the real joints (twin lines / laminate strips).
// Mirror the recipe's integer PCG hash here (uSeed = FNV(name) % 997 + 1) so every geometric board segment can be mapped onto exactly
// ONE texture board: V spans that board edge to edge, U starts at its butt joint (segments < 2 m: no painted joint).
export const FLOOR_TEX = (() => {
  const pcg = (v) => {
    const st = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
    const w = Math.imul(((st >>> ((st >>> 28) + 4)) ^ st) >>> 0, 277803737) >>> 0;
    return ((w >>> 22) ^ w) >>> 0;
  };
  // the library seeds each recipe by an FNV hash of its name (materials/index.js seedOf -> uSeed)
  const nameSeed = (name) => { let h = 2166136261 >>> 0; for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) % 997 + 1; };
  const SEED = nameSeed('wood_floor');
  const seedOf = (sd, seed = SEED) => pcg((Math.floor(sd * 131 + 0.5) + Math.floor(seed * 7919 + 0.5)) >>> 0);
  const hsh = (x, y, sd) => pcg(((Math.floor(x) + 1048576) >>> 0) ^ pcg(((Math.floor(y) + 1048576) >>> 0) ^ seedOf(sd))) / 4294967295;
  const nb = 9, T = 2;
  const off = (k) => 0.3 * (hsh(((k % nb) + nb) % nb, 31, 3) - 0.5);
  const out = [];
  for (let k = 0; k < nb; k++) {
    const v0 = ((k + off(k)) / nb) * T, v1 = ((k + 1 + off(k + 1)) / nb) * T;
    out.push({ k, v0, v1, w: v1 - v0, u0: hsh(k, 3, 2) * T });
  }
  return out;
})();

/** jitter colour */
const jc = (r, base, amt, warm = 0) => { const k = 1 + (r() - 0.5) * 2 * amt; return [base[0] * k * (1 + warm), base[1] * k, base[2] * k * (1 - warm)]; };

/** split a length into random segments between lmin..lmax. */
function segments(a, b, lmin, lmax, r) {
  const out = []; let x = a;
  while (b - x > lmax) { const l = lmin + r() * (lmax - lmin); out.push([x, x + l]); x += l; }
  if (b - x > lmin * 0.55 || !out.length) out.push([x, b]); else if (out.length) out[out.length - 1][1] = b;
  return out;
}

export function buildPlatform(ctx, B, K, H, col) {
  const r = rng(9101);
  const rS = rng(9202);               // r3: per-stone ids (mlSlab) / chip seeds, separate so the tile & board layouts stay put
  let chipSeed = 1;
  const P = H.platform;
  const G = -H.floorY;                // ground level in local y (-0.45)
  const x0 = P.minXr, x1 = P.maxXr, z0 = P.minZr, z1 = P.maxZr;
  const JS = 0.005;                   // stone joint
  const granite = [0.84, 0.84, 0.83];   // a touch darker than the library base: weathered 金山石, not chalk
  const gWall = H.gable.thickness, rw = H.rearWall;
  const gx = H.colX[3];               // 5.85
  const wallOut = gx + gWall / 2;     // 6.04
  const wallIn = gx - 0.02;           // 5.83 gable inner face (hall_frame: columns ~40% proud)
  const duoIn = gx - gWall / 2;       // 5.66 垛头 inner face (porch front, |z| 4.30..4.75)
  const rearOut = rw.zr - rw.thickness / 2;   // -4.36
  const rearIn = -4.15;               // rear wall inner face used by hall_frame
  const FX = wallIn + 0.03, FZ = rearIn - 0.03;   // floors run a little under the walls
  const frontEdge = z1 - 0.45;        // 4.75: inner edge of front 阶沿石 (= 垛头 front)
  const ET = 0.15;                    // 阶沿石 thickness (= first riser)
  const NOSE = 0.015;                 // 阶沿石 overhang beyond 侧塘

  // shade: damp darkening + faint green near the ground for stone
  const stoneShade = (p, n, c) => {
    const wy = p.y; // local
    const k = THREE.MathUtils.smoothstep(wy, G - 0.05, G + 0.28);
    const d = 0.62 + 0.38 * k;
    return [c[0] * d * (0.95 + 0.05 * k), c[1] * d * (1.03 - 0.03 * k), c[2] * d * (0.86 + 0.14 * k)];   // r3: greener splash grime at the foot
  };

  // ------------------------------------------------------------- core (hidden body)
  B.box(K.granite, x0 + 0.17, G - 0.02, z0 + 0.17, x1 - 0.17, -0.03, z1 - 0.17, { c: 0, col: [0.5, 0.5, 0.5], skip: 'ny' });

  // ------------------------------------------------------------- perimeter: 土衬, 侧塘, 阶沿
  B.shade = stoneShade;
  // edges as (axis, fixed, from, to, outward sign)
  const edges = [
    { ax: 'z', at: z1, a: x0, b: x1, s: 1, name: 'front' },
    { ax: 'z', at: z0, a: x0, b: x1, s: -1, name: 'rear' },
    { ax: 'x', at: x1, a: z0, b: z1, s: 1, name: 'east' },
    { ax: 'x', at: x0, a: z0, b: z1, s: -1, name: 'west' },
  ];
  const steps = [ // gaps in the facing where steps abut (still have the top band)
    { name: 'front', a: H.frontSteps.xr[0], b: H.frontSteps.xr[1] },
    { name: 'rear', a: H.rearSteps.xr[0], b: H.rearSteps.xr[1] },
    { name: 'east', a: 2.9, b: 4.1 },
  ];
  const put = (e, u0, u1, d0, d1, y0, y1, o) => { // u along edge, d = inward depth from edge face (positive inward)
    B.slabV = rS();
    if (e.ax === 'z') { const za = e.at - e.s * d0, zb = e.at - e.s * d1; B.box(K.granite, u0, y0, Math.min(za, zb), u1, y1, Math.max(za, zb), o); }
    else { const xa = e.at - e.s * d0, xb = e.at - e.s * d1; B.box(K.granite, Math.min(xa, xb), y0, u0, Math.max(xa, xb), y1, u1, o); }
  };
  for (const e of edges) {
    // corners: front/rear run full length; sides fit between them
    const ua = e.ax === 'x' ? e.a + 0.205 : e.a + NOSE, ub = e.ax === 'x' ? e.b - 0.205 : e.b - NOSE;
    const gap = steps.find((s) => s.name === e.name);
    // 土衬石 (ground course), projects beyond the facing
    const ta = e.ax === 'z' ? e.a - 0.035 : e.a + 0.29, tb = e.ax === 'z' ? e.b + 0.035 : e.b - 0.29;
    for (const [a, b] of segments(ta, tb, 1.1, 1.8, r)) {
      put(e, a + JS / 2, b - JS / 2, -0.05 + NOSE, 0.28, G - 0.08, G + 0.025, { c: 0.012, col: jc(r, granite, 0.05), grain: e.ax === 'z' ? 'x' : 'z', uOff: r() * 5, vOff: r() * 5 });
    }
    // 侧塘石 (facing blocks)
    for (const [a, b] of segments(ua, ub, 0.7, 1.35, r)) {
      let segs = [[a, b]];
      if (gap) segs = segs.flatMap(([p, q]) => (q <= gap.a || p >= gap.b) ? [[p, q]] : [[p, Math.max(p, gap.a)], [Math.min(q, gap.b), q]].filter(([m, n]) => n - m > 0.05));
      for (const [p, q] of segs) put(e, p + JS / 2, q - JS / 2, NOSE, 0.20, G + 0.025, -ET - 0.002, { c: 0.008, col: jc(r, granite, 0.06), grain: e.ax === 'z' ? 'x' : 'z', uOff: r() * 5, vOff: r() * 5 });
    }
  }
  B.slabV = 0.5;
  // 阶沿石 top band (edge slabs)
  // r3: hand-dressed slabs with irregular chipped arrises (B.slab chip), per-stone variation (mlSlab), and on the front
  // band a shallow polished dish where everyone steps up from the 踏跺 (x ~ 0, outer edge)
  const bandDish = (x, z) => (z > frontEdge ? -0.004 * Math.exp(-(x * x) / (2 * 0.55 * 0.55)) * THREE.MathUtils.smoothstep(z, frontEdge, z1) : 0);
  const bandPol = (x, z) => 1 + 100 * bandDish(x, z);
  const band = (zA, zB, xA, xB, along, lmin = 1.0, lmax = 1.85) => {
    const so = (L, D, grain) => ({ c: 0.011, nx: Math.max(4, Math.round(L / 0.024)), nz: Math.max(3, Math.round(D / 0.03)), chip: { seed: chipSeed++, amt: 0.85 },
      dish: bandDish, pol: bandPol, col: jc(r, granite, 0.06), grain, uOff: r() * 5, vOff: r() * 5 });
    if (along === 'x') {
      for (const [a, b] of segments(xA, xB, lmin, lmax, r)) {
        const yt = r() * 0.0016;
        const za = zA + (zA === z0 ? 0 : JS / 2), zb = zB - (zB === z1 ? 0 : JS / 2);
        B.slabV = rS();
        B.slab(K.granite, a + JS / 2, -ET, za, b - JS / 2, yt, zb, so(b - a, zb - za, 'x'));
      }
    } else {
      for (const [a, b] of segments(zA, zB, lmin, lmax, r)) {
        const yt = r() * 0.0016;
        const xa = xA + (xA === x0 ? 0 : JS / 2), xb = xB - (xB === x1 ? 0 : JS / 2);
        B.slabV = rS();
        B.slab(K.granite, xa, -ET, a + JS / 2, xb, yt, b - JS / 2, so(xb - xa, b - a, 'z'));
      }
    }
    B.slabV = 0.5;
  };
  B.shade = null;
  band(frontEdge, z1, x0, x1, 'x');                 // front
  band(z0, rearOut, x0, x1, 'x');                   // rear
  band(rearOut, frontEdge, wallOut, x1, 'z', 1.2, 1.9);  // east side strip
  band(rearOut, frontEdge, x0, -wallOut, 'z', 1.2, 1.9); // west side strip
  // slabs under the gable porch openings (through the wall)
  const pd = H.openings.gablePorchDoors;
  for (const sx of [-1, 1]) {
    const xa = sx > 0 ? wallIn - 0.01 : -wallOut, xb = sx > 0 ? wallOut : -wallIn + 0.01;  // through the gable
    B.box(K.granite, xa, -ET, pd.zr[0] - 0.06, xb, 0.0, pd.zr[1] + 0.06, { c: 0.01, col: jc(r, granite, 0.04, 0.01), grain: 'z', skip: 'ny' });
  }
  // under-wall caps (hidden; keeps the platform closed where walls sit)
  B.box(K.granite, -wallOut, -0.03, rearOut, -FX + 0.01, -0.004, frontEdge, { c: 0, col: [0.6, 0.6, 0.6], skip: 'ny' });
  B.box(K.granite, FX - 0.01, -0.03, rearOut, wallOut, -0.004, frontEdge, { c: 0, col: [0.6, 0.6, 0.6], skip: 'ny' });
  B.box(K.granite, -FX, -0.03, rearOut, FX, -0.004, FZ + 0.01, { c: 0, col: [0.6, 0.6, 0.6], skip: 'ny' });

  // ------------------------------------------------------------- holes for hall_frame's 磉石 (it builds 鼓磴 + 磉石)
  const plinths = [];
  for (const x of [-2.25, 2.25]) for (const z of [H.rowZ.frontEave, H.rowZ.frontStep, H.rowZ.rearStep, H.rowZ.rearEave]) plinths.push([x, z, Math.abs(z) < 3 ? 0.32 : 0.29]);
  for (const x of [H.colX[0], H.colX[3]]) for (const z of H.gableColZ) plinths.push([x, z, 0.29]);
  const holes = plinths.map(([px, pz, sq]) => [px - sq - 0.002, pz - sq - 0.002, px + sq + 0.002, pz + sq + 0.002]);

  // ------------------------------------------------------------- traffic (hall-local): where feet go
  // door -> 八仙桌, the cross lane 落地罩 <-> bedroom door, the porch walk and the steps, study 落地罩 -> desk chair,
  // study strip -> rear partition door, rear passage -> rear door, bedroom door -> bed
  const TRAFFIC = [
    [[0, 5.3], [0, 2.8], 1.0], [[0, 2.8], [0, 0.4], 1.0], [[-2.3, 1.0], [2.3, 1.2], 0.9], [[-5.5, 3.65], [5.5, 3.65], 0.6],
    [[2.3, 1.2], [3.6, 1.35], 0.85], [[3.6, 1.35], [4.4, 1.5], 0.8], [[2.9, 1.0], [2.85, -3.5], 0.6], [[2.25, -3.5], [0, -3.55], 0.7],
    [[0, -3.55], [0, -4.25], 0.7], [[-2.3, 1.0], [-3.3, 0.6], 0.75], [[-3.3, 0.6], [-4.0, -1.4], 0.55],
  ];
  const traffic = (x, z) => {
    let m = 0;
    for (const [a, b2, w] of TRAFFIC) {
      const dx = b2[0] - a[0], dz = b2[1] - a[1], L2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2));
      const ex = x - a[0] - dx * t, ez = z - a[1] - dz * t;
      m = Math.max(m, w * Math.exp(-(ex * ex + ez * ez) / (2 * 0.3 * 0.3)));
    }
    return m;
  };

  // ------------------------------------------------------------- 方砖 floors (r3)
  // Old honed 方砖, not new porcelain: every tile is laid a little out of true (tilt ±1.2 mm over the tile, ±0.5 mm
  // lippage), cupped and polished where feet go (traffic paths), a few corners chipped, joints packed with lime-grey
  // grime (interior) or pale dust / efflorescence (porch). glow.x carries a polish factor (roughness multiplier, see
  // hall_joinery.js floorPatch); the first-frame bake (glow.js floorDust) darkens the tiles under / around furniture.
  // r3b: dirt left along the foot of walls, partitions and sills where the broom does not reach (not across the walk lanes)
  const RI = 0.07;   // room extents are usable areas; the sill / wall faces stand ~7 cm further out
  const ROOMS = Object.entries(H.rooms).map(([k, rm]) => ({ x0: rm.xr[0] - RI, x1: rm.xr[1] + RI, z0: rm.zr[0] - RI, z1: rm.zr[1] + RI, openZ1: k === 'porch' }));
  const wallDist = (x, z) => {
    let d = 9;
    for (const q of ROOMS) {
      if (x < q.x0 - 0.08 || x > q.x1 + 0.08 || z < q.z0 - 0.08 || z > q.z1 + 0.08) continue;
      d = Math.min(d, Math.abs(x - q.x0), Math.abs(x - q.x1), Math.abs(z - q.z0));
      if (!q.openZ1) d = Math.min(d, Math.abs(z - q.z1));
    }
    return d;
  };
  const wallK = (x, z) => {   // 0..1: unswept margin along the wall feet (~25 cm, strongest in the last 8 cm)
    const wd = wallDist(x, z);
    if (wd >= 0.25) return 0;
    const n = 0.75 + 0.25 * Math.sin(x * 23.1 + z * 17.3) * Math.sin(x * 7.7 - z * 11.9);
    return ((1 - wd / 0.25) ** 1.7) * (1 - 0.85 * traffic(x, z)) * n;
  };
  const wallDirt = (x, z, amt) => 1 - amt * wallK(x, z);
  const tiles = (bucket, ax0, az0, ax1, az1, gridX0, gridZ0, porch) => {
    // (r6: interior joints = dark oil-and-lime putty, a hair darker than the oiled tiles; r5 0.62 read as pale grout)
    B.box(bucket, ax0, -0.02, az0, ax1, -0.0035, az1, { c: 0, col: porch ? [1.5, 1.48, 1.42] : [0.4, 0.385, 0.365], skip: 'ny,nx,px,nz,pz', uOff: 0.13, vOff: 0.07 });
    const i0 = Math.floor((ax0 - gridX0) / TILE) - 1, i1 = Math.ceil((ax1 - gridX0) / TILE) + 1;
    const j0 = Math.floor((az0 - gridZ0) / TILE) - 1, j1 = Math.ceil((az1 - gridZ0) / TILE) + 1;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const tx0 = gridX0 + i * TILE, tz0 = gridZ0 + j * TILE;
      const rect = [Math.max(tx0, ax0), Math.max(tz0, az0), Math.min(tx0 + TILE, ax1), Math.min(tz0 + TILE, az1)];
      if (rect[2] - rect[0] < 0.02 || rect[3] - rect[1] < 0.02) continue;
      const parts = rectSubAll([rect], holes);
      // pick one of the 6x6 tiles of the 2.4 m floor_tile texture (UV offsets k x 0.4, k = 0..5)
      const ku = Math.floor(r() * 6) * TILE, kv = Math.floor(r() * 6) * TILE;
      const cx = tx0 + TILE / 2, cz = tz0 + TILE / 2;
      const wv = traffic(cx, cz);
      // per-tile tone: ±4 % inside, ±8 % on the porch; ~5 % of porch tiles are later replacements (warmer, crisper)
      const repl = porch && r() < 0.05;
      const v = 1 + (r() - 0.5) * 2 * (porch ? 0.08 : 0.04);
      const warm = (r() - 0.5) * 0.03 + (repl ? 0.06 : 0);
      // r6 (a5-detail#10): the interior 方砖 still read as pale grey porcelain in the full scene: dark oiled 金砖,
      // ~0.08 linear (library tile ~0.03 x material colour 4 x 0.66), the porch stays the r5 honed dusty grey
      const pk = porch ? 1.06 : 0.66;
      const base = [v * (1 + warm) * (repl ? 1.12 : 1) * pk, v * (repl ? 1.08 : 1) * pk, v * (1 - warm) * pk * (porch ? 0.99 : 1)];
      // geometry: tilt + lippage + a cupped wear dish in traffic; 桐油 sheen differs per tile
      const sx = (r() - 0.5) * 0.006, sz = (r() - 0.5) * 0.006, lip = (r() - 0.5) * 0.001 - 0.0004 * wv;
      const sheen = porch ? 1.3 + r() * 0.16 : 0.88 + r() * 0.2;   // porch: dusty, honed matt (rough ~0.65-0.85); room: 桐油 sheen
      const chip = r() < (porch ? 0.1 : 0.06) ? { k: Math.floor(r() * 4), s: 0.022 + r() * 0.02, d: 0.003 + r() * 0.003 } : null;
      const cornerOf = (k) => [k === 1 || k === 2 ? tx0 + TILE : tx0, k >= 2 ? tz0 + TILE : tz0];
      const chipF = (x, z) => { if (!chip) return 0; const [qx, qz] = cornerOf(chip.k); const d = Math.max(Math.abs(x - qx), Math.abs(z - qz)); return d < chip.s ? 1 - d / chip.s : 0; };
      const h = (x, z) => {
        const u = (x - cx) / (TILE / 2), w = (z - cz) / (TILE / 2);
        let y = lip + sx * (x - cx) + sz * (z - cz) - 0.0005 * wv * Math.max(0, 1 - 0.8 * (u * u + w * w));
        const f = chipF(x, z); if (f > 0) y -= chip.d * f ** 1.5;
        return y;
      };
      const col = (x, z) => {
        const t = traffic(x, z);
        let k = 1 + 0.07 * t;                                        // polished path: slightly lighter
        // r6: low-contrast oil cloud across the room (+-4 %, 0.4-1.5 m blotches running over the joints): 桐油 soaked
        // in unevenly, so the floor reads as one oiled surface rather than a grid of identical tiles
        if (!porch) k *= 1 + 0.03 * noise.noise2(x * 1.3 + 4.1, z * 1.3 - 2.7) + 0.015 * noise.noise2(x * 3.7 - 9.3, z * 3.7 + 5.1);
        const e = Math.min(Math.abs(x - tx0), Math.abs(x - tx0 - TILE), Math.abs(z - tz0), Math.abs(z - tz0 - TILE));
        k *= 1 - 0.08 * Math.max(0, 1 - e / 0.035) * (1 - t);        // grime / dust at the rims, worn off in the paths
        k *= wallDirt(x, z, porch ? 0.3 : 0.42);                       // r3b: dirt along the wall feet
        const f = chipF(x, z);
        if (f > 0) return porch ? [base[0] * k * (1 + 0.5 * f), base[1] * k * (1 + 0.42 * f), base[2] * k * (1 + 0.32 * f)] : [base[0] * k * (1 - 0.3 * f), base[1] * k * (1 - 0.3 * f), base[2] * k * (1 - 0.3 * f)];
        return [base[0] * k, base[1] * k, base[2] * k];
      };
      const glow = (x, z) => [sheen * (1 - 0.32 * traffic(x, z)) * (1 + 0.45 * wallK(x, z)), 0];      // roughness factor: waxed / polished where walked, dull dusty margins (r3b)
      for (const q of parts) {
        if (q[2] - q[0] < 0.015 || q[3] - q[1] < 0.015) continue;
        // r3b: hand-laid joints: every joint line wanders +-1 mm from tile to tile and its width varies 1.8-4.2 mm
        // (offsets shared by the two tiles on either side, so joints stay consistent)
        const jh = (a, b, c) => { const v = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return v - Math.floor(v); };
        const jOff = (a, b, c) => (jh(a, b, c) - 0.5) * 0.002, jGap = (a, b, c) => 0.0018 + 0.0024 * jh(a * 1.7, b * 2.3, c + 5);
        const eL = jOff(i, j, 1) + jGap(i, j, 1) / 2, eR = jGap(i + 1, j, 1) / 2 - jOff(i + 1, j, 1);
        const eB = jOff(j, i, 2) + jGap(j, i, 2) / 2, eT = jGap(j + 1, i, 2) / 2 - jOff(j + 1, i, 2);
        const ga = (vv, edge, e) => (Math.abs(vv - edge) < 1e-6 ? e : 0.0008);
        const X0 = q[0] + ga(q[0], tx0, eL), Z0 = q[1] + ga(q[1], tz0, eB), X1 = q[2] - ga(q[2], tx0 + TILE, eR), Z1 = q[3] - ga(q[3], tz0 + TILE, eT);
        const cA = porch ? 0.0032 : 0.0024;                         // worn, rounded arrises (porch more)
        const lines = (a0, a1, alongZ) => {
          const L = a1 - a0; const out = [a0 + cA]; const n = Math.max(1, Math.round(L / 0.1));
          for (let m = 1; m < n; m++) out.push(a0 + L * m / n);
          out.push(a1 - cA);
          if (chip) { const [qx, qz] = cornerOf(chip.k); const cv = alongZ ? qz : qx; for (const e of [cv - chip.s, cv + chip.s]) if (e > a0 + cA + 0.004 && e < a1 - cA - 0.004) out.push(e); }
          return [...new Set(out.map((vv) => +vv.toFixed(5)))].sort((m1, m2) => m1 - m2);
        };
        B.tileGrid(bucket, X0, Z0, X1, Z1, lines(X0, X1, false), lines(Z0, Z1, true), { h, col, glow, c: cA, edgeK: 1.04, uOff: ku - tx0, vOff: kv - tz0 });
      }
    }
  };
  // 堂屋 + rear passage (interior), porch (exterior); grid centred on the hall axis
  tiles(K.tileI, -2.25, -2.8, 2.25, 2.8, -TILE / 2, -2.8, false);
  tiles(K.tileI, -2.25, FZ, 2.25, -2.8, -TILE / 2, -2.8, false);
  tiles(K.tileE, -FX, 2.8, FX, 4.30, -TILE / 2, -2.8, true);
  tiles(K.tileE, -duoIn - 0.03, 4.30, duoIn + 0.03, frontEdge, -TILE / 2, -2.8, true);

  // ------------------------------------------------------------- wooden floors 书房 / 卧房 (r3)
  // waxed fir boards subdivided along their length so the darker wax path (落地罩 -> desk / bedroom door -> bed) and
  // the first-frame dust bake (under furniture, along the walls) can shade them; glow.x = polish (roughness factor).
  const boards = (xa, xb, za, zb, seed) => {
    const rb = rng(seed);
    // joists bed: dark dirt packed between the boards
    B.box(K.board, xa, -0.04, za, xb, -0.012, zb, { c: 0, col: [0.13, 0.11, 0.09], skip: 'ny,nx,px,nz,pz', grain: 'z' });
    // r3 s4: boards 0.20-0.245 m wide (slight width variation), segments 1.1-1.95 m, each mapped onto one texture board
    let prevK = -1;
    for (let bx0 = xa; bx0 < xb - 0.02;) {
      const wB = 0.2 + rb() * 0.045;
      let bx1 = Math.min(xb, bx0 + wB);
      if (xb - bx1 < 0.06) bx1 = xb;                 // no sliver board at the wall
      const bw = bx1 - bx0;
      let z = za - rb() * 1.2;
      while (z < zb) {
        const L = 1.1 + rb() * 0.85;
        // texture board: one of the 4 closest in width (V stretch <= ~12 %), never the previous one (no repeats)
        const cand = FLOOR_TEX.filter((t) => t.k !== prevK).sort((a, b2) => Math.abs(a.w - bw) - Math.abs(b2.w - bw)).slice(0, 4);
        const TB = cand[Math.floor(rb() * cand.length)];
        prevK = TB.k;
        const zStart = z;
        const uvMap = (x, zz) => [TB.u0 + 0.0015 + (zz - Math.max(zStart, za)), TB.v0 + ((x - bx0) / bw) * TB.w];
        const s0 = Math.max(z, za), s1 = Math.min(z + L, zb);
        if (s1 - s0 > 0.05) {
          const parts = rectSubAll([[bx0, s0, bx1, s1]], holes);
          const base = jc(rb, [0.8, 0.76, 0.72], 0.06, (rb() - 0.5) * 0.04);   // waxed fir, darker than the furniture
          const yt = (rb() - 0.5) * 0.0012, cup = 0.0006 + rb() * 0.0006;    // boards cup a little across their width
          const uo = rb() * 2;
          const sheen = 0.9 + rb() * 0.2;
          const bxc = (bx0 + bx1) / 2;
          const h = (x, zz) => yt - cup * 0.5 * (1 - ((x - bxc) / (bw / 2)) ** 2) - 0.0004 * traffic(x, zz);
          const col = (x, zz) => { const k = (1 - 0.16 * traffic(x, zz)) * wallDirt(x, zz, 0.3); return [base[0] * k, base[1] * k * 0.98, base[2] * k * 0.95]; };   // darker wax path, r3b dirt at the walls
          const glow = (x, zz) => [sheen * (1 - 0.3 * traffic(x, zz)), 0];
          for (const q of parts) {
            if (q[2] - q[0] < 0.012 || q[3] - q[1] < 0.012) continue;
            const X0 = q[0] + 0.001, Z0 = q[1] + 0.0008, X1 = q[2] - 0.001, Z1 = q[3] - 0.0008, cB = 0.0016;
            const nz = Math.max(1, Math.round((Z1 - Z0) / 0.25));
            const zs = [Z0 + cB]; for (let m = 1; m < nz; m++) zs.push(Z0 + (Z1 - Z0) * m / nz); zs.push(Z1 - cB);
            if (Z1 - Z0 > 0.3) { zs.push(Z0 + cB + 0.07, Z1 - cB - 0.07); zs.sort((m1, m2) => m1 - m2); }   // r3b: wall-dirt gradient at the board ends
            B.tileGrid(K.board, X0, Z0, X1, Z1, [X0 + cB, (X0 + X1) / 2, X1 - cB], zs, { h, col, glow, c: cB, edgeK: 1.02, grain: 'z', uv: uvMap });
          }
        }
        z += L;
      }
      bx0 = bx1;
    }
  };
  boards(2.25, FX, FZ, 2.8, 31);
  boards(-FX, -2.25, FZ, 2.8, 37);

  // ------------------------------------------------------------- 踏跺 steps (worn granite blocks)
  const walk = [];   // walkable boxes (local) [x0,y0,z0,x1,y1,z1]
  B.shade = stoneShade;
  /**
   * A step course from xa..xb, split into 1-3 blocks; each block is a slab with a traffic-worn dish
   * (centred on wearX along the run) and a slight settlement tilt.
   */
  const joints = [];   // r3: vertical joints between step blocks (moss)
  const course = (xa, xb, za, zb, ya, yb, o = {}) => {
    const along = o.along || 'x';
    const len = along === 'x' ? xb - xa : zb - za;
    const n = Math.max(1, Math.round(len / (o.piece || 1.35)));
    const cuts = [0];
    for (let k = 1; k < n; k++) cuts.push(k / n + (r() - 0.5) * 0.18 / n);
    cuts.push(1);
    for (let k = 1; k < n; k++) joints.push(along === 'x' ? { a: [xa + (xb - xa) * cuts[k], za], b: [xa + (xb - xa) * cuts[k], zb], y: yb } : { a: [xa, za + (zb - za) * cuts[k]], b: [xb, za + (zb - za) * cuts[k]], y: yb });
    for (let k = 0; k < n; k++) {
      const a = cuts[k], b = cuts[k + 1];
      const p0 = along === 'x' ? [xa + (xb - xa) * a + (k ? JS / 2 : 0), za] : [xa, za + (zb - za) * a + (k ? JS / 2 : 0)];
      const p1 = along === 'x' ? [xa + (xb - xa) * b - (k < n - 1 ? JS / 2 : 0), zb] : [xb, za + (zb - za) * b - (k < n - 1 ? JS / 2 : 0)];
      const cx = (p0[0] + p1[0]) / 2, cz = (p0[1] + p1[1]) / 2, cy = (ya + yb) / 2;
      const tilt = new THREE.Matrix4().makeTranslation(cx, cy, cz)
        .multiply(new THREE.Matrix4().makeRotationX((r() - 0.5) * 0.006))
        .multiply(new THREE.Matrix4().makeRotationZ((r() - 0.5) * 0.006))
        .multiply(new THREE.Matrix4().makeTranslation(-cx, -cy + (r() - 0.5) * 0.003, -cz));
      const wx = o.wearX ?? 0, wz = o.wearZ ?? zb;
      // r3: foot-wear dish 8-9 mm deep where feet land (polished there: lower roughness via hjPol), centred on wearX
      const WEAR = o.wear ?? 0.0085;
      const wearF = (x, z) => {
        const u = along === 'x' ? x - wx : z - wx;
        const front = along === 'x' ? 1 - Math.min(1, Math.abs(z - wz) / Math.max(0.1, zb - za)) : 1 - Math.min(1, Math.abs(x - wz) / Math.max(0.1, xb - xa));
        return Math.exp(-(u * u) / (2 * 0.45 * 0.45)) * (0.3 + 0.7 * front);
      };
      const dish = (x, z) => -WEAR * wearF(x, z) + 0.0012 * Math.sin(x * 23.1 + z * 7.7) * Math.sin(z * 19.3 - x * 5.1);
      const pol = (x, z) => 1 - 0.42 * wearF(x, z);
      B.push(tilt);
      const L = along === 'x' ? p1[0] - p0[0] : p1[1] - p0[1], D = along === 'x' ? p1[1] - p0[1] : p1[0] - p0[0];
      B.slabV = rS();
      B.slab(K.granite, p0[0], ya, p0[1], p1[0], yb, p1[1], {
        c: o.c ?? 0.014, nx: Math.max(4, Math.round((along === 'x' ? L : D) / 0.022)), nz: Math.max(3, Math.round((along === 'x' ? D : L) / 0.022)),
        dish, pol, chip: { seed: chipSeed++, amt: 1 }, col: jc(r, granite, 0.05), grain: along, uOff: r() * 5, vOff: r() * 5,
      });
      B.slabV = 0.5;
      B.pop();
    }
    walk.push([xa, ya, za, xb, yb, zb]);
  };
  // front: 3 risers with 垂带 side slabs, worn in the middle where feet land
  const fs = H.frontSteps, CW = 0.27;
  const sx0 = fs.xr[0] + CW, sx1 = fs.xr[1] - CW;
  course(sx0, sx1, z1 - 0.05, z1 + 0.30, -0.30, -0.15, { wearX: 0.05, wearZ: z1 + 0.30 });
  course(sx0, sx1, z1 + 0.25, z1 + 0.60, G, -0.30, { wearX: -0.05, wearZ: z1 + 0.60 });
  course(fs.xr[0] - 0.05, fs.xr[1] + 0.05, z1 + 0.56, fs.toZr + 0.06, G - 0.06, G + 0.018, { wearX: 0, wearZ: z1 + 0.62, wear: 0.005, piece: 1.1 }); // 砚窝石 landing
  for (const s of [-1, 1]) { // 垂带: sloped side slab + 象眼 triangle body
    const xa = s < 0 ? fs.xr[0] : sx1, xb = s < 0 ? sx0 : fs.xr[1];
    // r3: the 象眼 body (set back 12 mm on the outer face) under a sloped, hand-dressed 垂带 slab with chipped arrises
    const yTop = -0.003, zA = z1 + 0.003, zB = fs.toZr - 0.02, yB = G + 0.11;
    const ang = Math.atan2(yTop - yB, zB - zA), Ls = Math.hypot(zB - zA, yTop - yB), TH = 0.12;
    const inA = s < 0 ? 0.012 : 0.002, inB = s < 0 ? 0.002 : 0.012;
    const prof = [[zA, yTop - 0.04], [zA, G], [zB, G], [zB, yB - 0.04 / Math.cos(ang)]];
    B.extrudeX(K.granite, prof, xa + inA, xb - inB, { col: jc(r, granite, 0.04) });
    B.push(new THREE.Matrix4().makeTranslation(0, yTop, zA).multiply(new THREE.Matrix4().makeRotationX(ang)));
    B.slabV = rS();
    B.slab(K.granite, xa, -TH, 0, xb, 0, Ls, { c: 0.013, nx: Math.max(4, Math.round((xb - xa) / 0.022)), nz: Math.round(Ls / 0.022), chip: { seed: chipSeed++, amt: 1.1 },
      col: jc(r, granite, 0.05), grain: 'z', uOff: r() * 5, vOff: r() * 5 });
    B.slabV = 0.5;
    B.pop();
    walk.push([xa, G, z1, xb, -0.2, fs.toZr]);
  }
  // rear: 2 treads + ground
  const rs = H.rearSteps;
  course(rs.xr[0], rs.xr[1], z0 - 0.30, z0 + 0.05, -0.30, -0.15, { wearX: 0, wearZ: z0 - 0.30, piece: 2 });
  course(rs.xr[0] - 0.02, rs.xr[1] + 0.02, z0 - 0.62, z0 - 0.25, G - 0.04, -0.30, { wearX: 0, wearZ: z0 - 0.62, piece: 2 });
  // east porch-end steps (to the hallEast path)
  course(x1 - 0.05, x1 + 0.30, 2.9, 4.1, -0.30, -0.15, { along: 'z', wearX: 3.5, wearZ: x1 + 0.30, piece: 2 });
  course(x1 + 0.25, x1 + 0.62, 2.86, 4.14, G - 0.04, -0.30, { along: 'z', wearX: 3.5, wearZ: x1 + 0.62, piece: 2 });
  B.shade = null;

  // ------------------------------------------------------------- r3: moss in the damp joints and inner corners
  // Cushion moss (2-6 cm clumps) where brooms and feet do not reach: the feet of the risers and the corners against
  // the 垂带, the joints between step blocks, the 土衬石 at the ground (splash zone below the eave drip) and its ledge.
  // More on the shaded north (rear) side; clustered along each line by low-frequency noise, sparse in walked lanes.
  if (K.moss) {
    B.shade = null;
    const rM = rng(9303);
    const mossCol = () => { const t = 0.68 + 0.4 * rM(); return rM() < 0.16 ? [t * 1.3, t * 0.98, t * 0.72] : [t * 1.04, t, t * 0.86]; };
    const cushion = (x, y, z, rad, h) => {
      const n = 6, rot = rM() * Math.PI, ring = [], el = 0.7 + 0.6 * rM();
      for (let k = 0; k < n; k++) { const a = rot + (k / n) * Math.PI * 2, rr = rad * (0.75 + 0.5 * rM()); ring.push([x + Math.cos(a) * rr, y + 0.0008, z + Math.sin(a) * rr * el]); }
      const top = [x + (rM() - 0.5) * rad * 0.3, y + h, z + (rM() - 0.5) * rad * 0.3];
      const c0 = mossCol(), c1 = c0.map((v) => v * 0.6);
      for (let k = 0; k < n; k++) {
        const a = ring[k], b2 = ring[(k + 1) % n];
        const ux = a[0] - top[0], uy = a[1] - top[1], uz = a[2] - top[2], vx = b2[0] - top[0], vy = b2[1] - top[1], vz = b2[2] - top[2];
        let nn = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        if (nn[1] < 0) nn = nn.map((v) => -v);
        const L = Math.hypot(nn[0], nn[1], nn[2]) || 1;
        B.face(K.moss, [top, a, b2], nn.map((v) => v / L), [[top[0], top[2]], [a[0], a[2]], [b2[0], b2[2]]], [c0, c1, c1]);
      }
    };
    // cushions scattered along a joint line; o: thr (cluster threshold), walk(x,z) -> 0..1 penalty, ox/oz random offset
    const line = (ax, az, bx, bz, y, dens, o = {}) => {
      const L = Math.hypot(bx - ax, bz - az), n = Math.round(L * dens);
      for (let i = 0; i < n; i++) {
        const t = rM(), x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        const cl = noise.noise2(x * 2.7 + 13.1, z * 2.7 - 7.7) * 0.5 + 0.5;
        let keep = cl - (o.thr ?? 0.5);
        if (o.walk) keep -= o.walk(x, z);
        if (keep <= 0 || rM() > Math.min(1, keep * 4)) continue;
        const rad = 0.009 + rM() * 0.02 * (0.6 + cl);
        cushion(x + (o.ox || 0) * (rM() - 0.5), y, z + (o.oz || 0) * (rM() - 0.5), rad, rad * (0.5 + 0.4 * rM()));
      }
    };
    const midWalk = (half) => (x) => Math.max(0, 1 - Math.abs(x) / half) * 1.2;   // feet keep the middle of a flight clean
    // front flight: riser feet, the corners against the 垂带, the landing at the ground
    const fz = fs.toZr + 0.06;
    line(sx0, z1 + 0.30, sx1, z1 + 0.30, -0.30, 60, { walk: midWalk(0.9), oz: 0.012 });
    line(sx0, z1 + 0.60, sx1, z1 + 0.60, -0.432, 60, { walk: midWalk(0.85), oz: 0.012 });
    for (const xs of [sx0, sx1]) {
      line(xs, z1 - 0.05, xs, z1 + 0.30, -0.15, 50, { thr: 0.42, ox: 0.012 });
      line(xs, z1 + 0.30, xs, z1 + 0.60, -0.30, 60, { thr: 0.38, ox: 0.012 });
      line(xs, z1 + 0.60, xs, fz - 0.02, -0.432, 60, { thr: 0.36, ox: 0.012 });
    }
    line(fs.xr[0] - 0.05, fz, fs.xr[1] + 0.05, fz, G, 50, { thr: 0.4, oz: 0.02 });
    for (const xs of [fs.xr[0] - 0.05, fs.xr[1] + 0.05]) line(xs, z1 + 0.56, xs, fz, G, 50, { thr: 0.36, ox: 0.02 });
    // joints between step blocks, on the tread (open joints fill with grit and moss, except where trodden)
    for (const j of joints) line(j.a[0], j.a[1], j.b[0], j.b[1], j.y, 70, { thr: 0.38, walk: (x, z) => (Math.abs(x) < 0.7 && Math.abs(z) > 4 ? 0.25 : 0), ox: 0.004, oz: 0.004 });
    // rear flight (north, shaded): denser
    line(rs.xr[0], z0 - 0.30, rs.xr[1], z0 - 0.30, -0.30, 70, { thr: 0.36, walk: midWalk(0.4), oz: 0.012 });
    line(rs.xr[0] - 0.02, z0 - 0.62, rs.xr[1] + 0.02, z0 - 0.62, G, 70, { thr: 0.32, oz: 0.02 });
    // 土衬石 at the ground: splash zone below the eave drip (front sparse, rear and gables denser); and its ledge
    const T0 = 0.035, LEDGE = 0.01;
    const segX = (z, y, a, b, dens, thr, gaps) => {
      let segs = [[a, b]];
      for (const [g0, g1] of gaps) segs = segs.flatMap(([p, q]) => (q <= g0 || p >= g1) ? [[p, q]] : [[p, Math.max(p, g0)], [Math.min(q, g1), q]].filter(([m, n2]) => n2 - m > 0.05));
      for (const [p, q] of segs) line(p, z, q, z, y, dens, { thr, oz: 0.016 });
    };
    const segZ = (x, y, a, b, dens, thr, gaps) => {
      let segs = [[a, b]];
      for (const [g0, g1] of gaps) segs = segs.flatMap(([p, q]) => (q <= g0 || p >= g1) ? [[p, q]] : [[p, Math.max(p, g0)], [Math.min(q, g1), q]].filter(([m, n2]) => n2 - m > 0.05));
      for (const [p, q] of segs) line(x, p, x, q, y, dens, { thr, ox: 0.016 });
    };
    segX(z1 + T0, G, x0 - T0, x1 + T0, 30, 0.5, [[fs.xr[0] - 0.08, fs.xr[1] + 0.08]]);
    segX(z0 - T0, G, x0 - T0, x1 + T0, 45, 0.36, [[rs.xr[0] - 0.05, rs.xr[1] + 0.05]]);
    segZ(x1 + T0, G, z0 - T0, z1 + T0, 38, 0.42, [[2.84, 4.16]]);
    segZ(x0 - T0, G, z0 - T0, z1 + T0, 38, 0.42, []);
    segX(z1 + T0 - 0.03 - LEDGE, G + 0.025, x0, x1, 18, 0.55, [[fs.xr[0] - 0.05, fs.xr[1] + 0.05]]);
    segX(z0 - T0 + 0.03 + LEDGE, G + 0.025, x0, x1, 30, 0.42, [[rs.xr[0] - 0.05, rs.xr[1] + 0.05]]);
  }

  // ------------------------------------------------------------- collision (walkables)
  walk.push([x0, -0.05, z0, x1, 0, z1]);
  return { walk };
}
