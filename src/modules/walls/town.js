// 借景 town: a continuous Jiangnan roofscape around the garden — rows of 粉墙黛瓦 民居 (south-facing, ridges E-W),
// 1–2 storeys, staggered heights, 观音兜 / 马头墙 / 硬山 gables, built-up ridges with 雌毛 upturned ends,
// eave overhangs, lattice windows (a few lit at night), timber shop fronts with 腰檐 pent roofs.
// LOD by distance from the boundary wall: 0 (≤ 24 m: real tile lanes on slopes seen from the garden,
// tiled gable copings), 1 (≤ 68 m: textured slopes, simple copings), 2 (far: boxes + textured slopes).
// Pure plan (planTown) is deterministic from the layout; geometry is merged per material (near ring per side).
import * as THREE from 'three';
import { Acc } from './fastgeo.js';
import { rng } from '../../core/util.js';

export const TOWN = { EX: 32.25, EZ: 26.25, LW: 31.6, LWZ: 25.6, WALL_X: 28.19, WALL_Z: 22.19, A: 182, B: 172 };
export const outsideDist = (x, z) => Math.hypot(Math.max(0, Math.abs(x) - TOWN.WALL_X), Math.max(0, Math.abs(z) - TOWN.WALL_Z));
const P = 0.24;          // tile lane pitch (蝴蝶瓦)

// ------------------------------------------------------------------------------------------------ plan
/**
 * opts.blockers: [{x, z, r}] circles kept free of houses (tree trunks, pagoda precinct, ...)
 * returns { houses, pockets }
 */
export function planTown(layout, opts = {}) {
  const r = rng(opts.seed ?? 5150);
  const { EX, EZ, A, B } = TOWN;
  const houses = [], pockets = [];
  const blockers = (opts.blockers || []).slice();
  const door = layout.WALLS.southDoor;
  // street leading south from the garden's back door
  const rects = [[door.center[0] - 2.0, door.center[0] + 2.0, EZ - 1, EZ + 30]];
  const blocked = (x0, x1, z0, z1) => {
    for (const q of rects) if (x1 > q[0] && x0 < q[1] && z1 > q[2] && z0 < q[3]) return true;
    for (const b of blockers) {
      const cx = Math.max(x0, Math.min(b.x, x1)), cz = Math.max(z0, Math.min(b.z, z1));
      if (Math.hypot(cx - b.x, cz - b.z) < b.r) return true;
    }
    return false;
  };
  const pickGable = (lod, facingGarden) => {
    const q = r();
    if (facingGarden) return q < 0.5 ? 'mato' : q < 0.82 ? 'guanyin' : 'plain';
    return q < 0.38 ? 'plain' : q < 0.62 ? 'guanyin' : 'mato';
  };
  // rows from north to south
  const rows = [];
  let z = -B;
  while (z < B) {
    const big = r() < 0.12;
    const d = big ? 10 + r() * 2.2 : 6.8 + r() * 2.8;
    rows.push([z, z + d]);
    z += d + (r() < 0.55 ? 1.7 + r() * 1.5 : 2.6 + r() * 1.8);
  }
  const hallX = layout.HALL?.center?.[0] ?? -8;
  for (const [z0, z1] of rows) {
    const zc = (z0 + z1) / 2;
    const X = A * Math.sqrt(Math.max(0, 1 - (zc / B) ** 2));
    if (X < 12) continue;
    const segs = [];
    if (z1 < -EZ || z0 > EZ) segs.push([-X, X, z0, z1]);
    else {
      segs.push([-X, -EX, z0, z1, 'W'], [EX, X, z0, z1, 'E']);
      // straddling rows: middle part trimmed to the outside of the garden lane
      if (z0 < -EZ) { const a = z0, b = -EZ; if (b - a > 5.2) segs.push([-EX - 0.5, EX + 0.5, a, b]); }
      if (z1 > EZ) { const a = EZ, b = z1; if (b - a > 5.2) segs.push([-EX - 0.5, EX + 0.5, a, b]); }
    }
    for (const [xa, xb, za, zb, side] of segs) fillSegment(xa, xb, za, zb, side);
  }

  function fillSegment(xa, xb, za, zb, side) {
    let x = xa + r() * 1.2, prev = null;
    // houses abutting the garden lane start exactly at it (gable faces the garden)
    if (side === 'E') x = xa; if (side === 'W') x = xa + r() * 1.2;
    const end = xb;
    let guard = 0;
    while (x < end - 3.6 && guard++ < 400) {
      const roll = r();
      if (prev && roll < 0.1) { x += 1.6 + r() * 1.4; prev = null; continue; }                 // 弄 alley
      // r3: back yards with trees are more frequent in the first rows behind the garden walls (above all on the hall's
      // axis), so roofs and crowns, not tall façades, frame the 借景
      const nearRow = Math.min(outsideDist(x, za), outsideDist(x, zb), outsideDist(x + 3, za), outsideDist(x + 3, zb));
      const yardP = nearRow < 9 ? (zb < -TOWN.EZ + 0.5 && Math.abs(x + 2 - hallX) < 16 ? 0.3 : 0.12) : 0.035;
      if (prev && roll < 0.1 + yardP) { const s = 5 + r() * 6; pockets.push({ x: x + s / 2, z: (za + zb) / 2, r: s / 2, d: zb - za }); x += s; prev = null; continue; }
      let w = r() < 0.15 ? 11 + r() * 4 : 5.4 + r() * 6;
      if (side === 'W' && x + w > end) w = end - x;     // west segment ends at the garden lane exactly
      else if (x + w > end) { w = end - x; if (w < 4.2) break; }
      if (w < 4.2) break;
      const dj = (r() - 0.5) * 0.7, dd = (r() - 0.5) * 0.8;
      const hz0 = za + Math.max(0, dj) * 0.5, hz1 = zb + Math.min(0, dj) * 0.5 + dd * 0.3;
      if (blocked(x, x + w, hz0, hz1)) { x += 2.5 + r() * 2; prev = null; continue; }
      const cx = x + w / 2, cz = (hz0 + hz1) / 2, d = hz1 - hz0;
      const near = Math.min(outsideDist(x, hz0), outsideDist(x + w, hz0), outsideDist(x, hz1), outsideDist(x + w, hz1), outsideDist(cx, cz));
      // nearest distance of the footprint to the wall rectangle (rect-rect)
      const dx = Math.max(0, Math.max(Math.abs(x) , Math.abs(x + w)) > TOWN.WALL_X && !(x < TOWN.WALL_X && x + w > -TOWN.WALL_X) ? Math.min(Math.abs(Math.abs(x) - TOWN.WALL_X), Math.abs(Math.abs(x + w) - TOWN.WALL_X)) : 0);
      void dx;
      const lod = near < 24 ? 0 : near < 68 ? 1 : 2;
      let two = r() < (lod === 0 ? 0.5 : lod === 1 ? 0.4 : 0.32);
      // r3: single-storey within ~9 m of the garden wall, and in the first rows behind the hall (north), so the
      // neighbours' roofs rather than their upper façades and blank gables rise over the coping
      if (near < 9) two = false;
      if (hz1 < -TOWN.EZ + 0.5 && near < 17 && Math.abs(cx - hallX) < 17) two = false;
      const lou = lod > 0 && two && r() < 0.07;
      let he = lou ? 8.4 + r() * 0.9 : two ? 5.7 + r() * 1.0 : 3.25 + r() * 0.6;
      const pitch = 0.5 + r() * 0.09;
      const ov = 0.45 + r() * 0.15;
      const h = { cx, cz, yaw: (r() - 0.5) * 0.012, w, d, he, pitch, ov, storeys: two ? 2 : 1, lod, seed: Math.floor(r() * 1e9), near,
        gL: 'plain', gR: 'plain', front: two && r() < 0.55 ? 'timber' : 'wall', age: r(), tint: 0.7 + r() * 0.3, warm: (r() - 0.3) * 0.06,
        ridge: r() < 0.45 ? 'cimao' : r() < 0.6 ? 'wentou' : 'plain', hood: r() < 0.5, roofK: 0.72 + r() * 0.34, chimney: lod < 2 && r() < 0.16 ? 0.15 + r() * 0.7 : -1 };
      // r5 (art#3): no upper storeys in the first rows behind the north wall (their upper windows read as a modern block
      // over the coping in the overview). Applied after the draws so the rest of the town keeps its r3 layout.
      if (two && hz1 < -TOWN.EZ + 0.5 && near < 26) { two = false; he = 3.25 + 0.6 * ((h.seed % 997) / 997); Object.assign(h, { he, storeys: 1, front: 'wall' }); }
      h.zE = d / 2 + ov; h.eaveY = he + 0.12; h.ridgeY = h.eaveY + h.zE * pitch;
      // gables: exposed ends
      const faceG = (end2) => (side === 'E' && end2 === 'L' && Math.abs(x - TOWN.EX) < 0.6) || (side === 'W' && end2 === 'R' && Math.abs(x + w + TOWN.EX) < 0.6);
      h.gL = pickGable(lod, faceG('L')); h.gR = pickGable(lod, faceG('R'));
      if (prev && Math.abs(prev.cx + prev.w / 2 - x) < 0.05) {
        // adjoining: one shared wall, owned by the taller (or a firewall between equals)
        if (prev.ridgeY > h.ridgeY + 0.3) { h.gL = 'none'; if (prev.gR === 'none') prev.gR = r() < 0.5 ? 'mato' : 'plain'; }
        else if (h.ridgeY > prev.ridgeY + 0.3) { prev.gR = 'none'; }
        else if (r() < 0.72) { h.gL = 'none'; prev.gR = r() < 0.75 ? 'mato' : 'guanyin'; }
        else { // continuous roof line
          Object.assign(h, { he: prev.he, pitch: prev.pitch, ov: prev.ov, storeys: prev.storeys, eaveY: prev.eaveY });
          h.cz = prev.cz; h.d = prev.d; h.zE = prev.zE; h.ridgeY = prev.ridgeY; h.gL = 'cont'; prev.gR = 'cont';
        }
      }
      houses.push(h); prev = h; x += w;
    }
  }
  // high compound walls (高墙) along the far side of the lanes round the garden: copings step with each property,
  // alley mouths and the back-door street left open, a few 墙门 gates
  const laneWalls = [];
  const { LW, LWZ } = TOWN;
  const sidesDef = [
    { a: [-LW, -LWZ], b: [LW, -LWZ] }, { a: [LW, -LWZ], b: [LW, LWZ] }, { a: [LW, LWZ], b: [-LW, LWZ] }, { a: [-LW, LWZ], b: [-LW, -LWZ] },
  ];
  for (const sd of sidesDef) {
    const L = Math.hypot(sd.b[0] - sd.a[0], sd.b[1] - sd.a[1]), d = [(sd.b[0] - sd.a[0]) / L, (sd.b[1] - sd.a[1]) / L];
    let t = 0;
    while (t < L - 0.5) {
      let len = 5 + r() * 9; if (t + len > L - 1.2) len = L - t;
      const p0 = [sd.a[0] + d[0] * t, sd.a[1] + d[1] * t], p1 = [sd.a[0] + d[0] * (t + len), sd.a[1] + d[1] * (t + len)];
      const onStreet = (q) => Math.abs(q[1] - LWZ) < 0.1 && q[0] > door.center[0] - 2.2 && q[0] < door.center[0] + 2.2;
      const mid = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
      if (onStreet(mid) || onStreet(p0) || onStreet(p1)) { t += len; continue; }
      const gate = len > 7 && r() < 0.3 ? 0.3 + r() * 0.4 : -1;
      laneWalls.push({ a: p0, b: p1, d, h: 3.7 + r() * 1.3, gate });
      t += len;
      if (r() < 0.22 && t < L - 4) t += 1.6 + r() * 0.8;            // alley mouth
    }
  }
  // visibility of each slope from the garden (detailed tiles only where seen)
  for (const h of houses) {
    const l = Math.hypot(h.cx, h.cz) || 1, tx = -h.cx / l, tz = -h.cz / l;
    h.visF = tz > -0.45; h.visB = -tz > -0.45; void tx;
    // r3: the nearest roofs are seen from above (overview): give them real tile lanes on both slopes
    if (h.near < 13) h.visF = h.visB = true;
  }
  // r3: yard trees (camphor / elm / osmanthus crowns) in the courtyard pockets — the trees module's groves start
  // ~23 m out, so the near ring had none
  const trees = [];
  for (const p of pockets) {
    const od = outsideDist(p.x, p.z);
    if (od > 90 || r() > (od < 26 ? 0.9 : 0.55)) continue;
    const n = p.r > 4 && r() < 0.45 ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const R = Math.min(p.r * (n > 1 ? 0.62 : 0.95), 2.0 + r() * 1.7);
      const ox = n > 1 ? (i ? 1 : -1) * (p.r - R) * 0.8 : (r() - 0.5) * 0.6;
      const oz = (r() - 0.5) * Math.max(0, (p.d || 6) - 2 * R) * 0.5;
      trees.push({ x: p.x + ox, z: p.z + oz, R, H: 5.2 + r() * 3.8 + R * 0.6, seed: Math.floor(r() * 1e9), near: od, kind: r() });
    }
  }
  return { houses, pockets, laneWalls, trees };
}

// ------------------------------------------------------------------------------------------------ build
const C_DARK = [0.16, 0.16, 0.165];
export async function buildTown(ctx, root, M, plan) {
  // r5 (core 11.9): one main-thread task per ~120 houses (the town was one 0.5 s stretch)
  const Y = typeof ctx.yield === 'function' ? () => ctx.yield() : null;
  let nY = 0;
  const sides = ['N', 'E', 'S', 'W'];
  const mk = () => ({ wall: new Acc(true), tile: new Acc(true), far: new Acc(true), wood: new Acc(true), glow: new Acc(true), plinth: new Acc(false) });
  const near = Object.fromEntries(sides.map((s) => [s, mk()]));
  const farG = mk();
  const stats = { lod: [0, 0, 0] };
  for (const h of plan.houses) {
    let G = farG;
    if (h.lod === 0) {
      const s = Math.abs(h.cz) > TOWN.EZ ? (h.cz < 0 ? 'N' : 'S') : (h.cx > 0 ? 'E' : 'W');
      G = near[s];
    }
    stats.lod[h.lod]++;
    house(G, h);
    if (Y && ++nY % 120 === 0) await Y();
  }
  for (const w of plan.laneWalls || []) {
    const s = Math.abs(w.a[1] + w.b[1]) / 2 > TOWN.LWZ - 0.1 ? (w.a[1] < 0 ? 'N' : 'S') : (w.a[0] > 0 ? 'E' : 'W');
    laneWall(near[s], w);
  }
  for (const t of plan.trees || []) {
    // r5 (art#3): the faceted crowns read as grey boulders / smoke puffs over the south and east copings: none within
    // 30 m of the wall (the trees module's background groves start ~23 m out); the far ones stay as dark masses in the haze
    if (t.near < 30) continue;
    let G = farG;
    if (t.near < 24) G = near[Math.abs(t.z) > TOWN.EZ ? (t.z < 0 ? 'N' : 'S') : (t.x > 0 ? 'E' : 'W')];
    yardTree(G.wood, t);
  }
  stats.trees = (plan.trees || []).length;
  const meshes = [];
  const emit = (acc, mat, name, flags) => {
    if (!acc.ni) return;
    const m = new THREE.Mesh(acc.geometry(), mat); m.name = 'walls_town_' + name; m.matrixAutoUpdate = false; m.updateMatrix();
    root.add(m); ctx.tag(m, { noCastShadow: true, noPointShadow: true, noRainOcc: true, noAO: true, noReflect: true, ...(flags || {}) }); meshes.push(m);
  };
  for (const s of sides) {
    const G = near[s];
    emit(G.wall, M.plaster, s + '_wall'); emit(G.tile, M.tileV, s + '_tile'); emit(G.far, M.tileFar, s + '_roof');
    emit(G.wood, M.woodExt, s + '_wood'); emit(G.glow, M.glow, s + '_glow'); emit(G.plinth, M.plinth, s + '_plinth');
  }
  emit(farG.wall, M.plaster, 'far_wall', { noReflect: true }); emit(farG.far, M.tileFar, 'far_roof', { noReflect: true });
  emit(farG.wood, M.woodExt, 'far_wood', { noReflect: true }); emit(farG.glow, M.glow, 'far_glow', { noReflect: true });
  emit(farG.tile, M.tileV, 'far_tile', { noReflect: true }); emit(farG.plinth, M.plinth, 'far_plinth', { noReflect: true });
  stats.tris = meshes.reduce((a, m) => a + m.geometry.index.count / 3, 0);
  return { meshes, stats };
}

// ------------------------------------------------------------------------------------------------ house
function house(G, h) {
  const r = rng(h.seed);
  const c = Math.cos(h.yaw), s = Math.sin(h.yaw);
  const T = (x, y, z) => [h.cx + x * c + z * s, y, h.cz - x * s + z * c];
  const R = (nx, ny, nz) => [nx * c + nz * s, ny, -nx * s + nz * c];
  const { w, d, he, zE, eaveY, ridgeY, lod } = h;
  const rise = ridgeY - eaveY;
  const CC = 0.22;
  const f = (t) => t + CC * t * (1 - t), fp = (t) => 1 + CC * (1 - 2 * t);
  const roofY = (az) => ridgeY - rise * f(Math.min(1, az / zE));   // roof surface at |z|
  const age = h.age;
  // wall tint: (r, g) warm/cool, b = streak strength (see materials: plaster colour decode)
  const k = h.tint * (age > 0.75 ? 0.9 : 1);
  const wc = (st) => [k * (1 + h.warm), k, st];
  const darkC = [0.2 + 0.05 * r(), 0.2 + 0.05 * r(), 0.25];
  const x0 = -w / 2, x1 = w / 2;
  const gW = (g) => (g === 'mato' || g === 'guanyin');
  const xr0 = gW(h.gL) ? x0 + 0.15 : (h.gL === 'plain' ? x0 - 0.04 : x0);
  const xr1 = gW(h.gR) ? x1 - 0.15 : (h.gR === 'plain' ? x1 + 0.04 : x1);
  const W = G.wall;
  const yb = lod === 2 ? 0 : 0.42;     // plinth top

  // ---------------- plinth
  if (lod === 0) {
    const pl = G.plinth, e = 0.025;
    pl.fquad(T(x0 - e, -0.2, d / 2 + e), T(x1 + e, -0.2, d / 2 + e), T(x1 + e, yb, d / 2 + e), T(x0 - e, yb, d / 2 + e), [[x0, -0.2], [x1, -0.2], [x1, yb], [x0, yb]]);
    pl.fquad(T(x1 + e, -0.2, -d / 2 - e), T(x0 - e, -0.2, -d / 2 - e), T(x0 - e, yb, -d / 2 - e), T(x1 + e, yb, -d / 2 - e), [[-x1, -0.2], [-x0, -0.2], [-x0, yb], [-x1, yb]]);
    if (h.gR !== 'cont') pl.fquad(T(x1 + e, -0.2, d / 2 + e), T(x1 + e, -0.2, -d / 2 - e), T(x1 + e, yb, -d / 2 - e), T(x1 + e, yb, d / 2 + e), [[-d / 2, -0.2], [d / 2, -0.2], [d / 2, yb], [-d / 2, yb]]);
    if (h.gL !== 'cont') pl.fquad(T(x0 - e, -0.2, -d / 2 - e), T(x0 - e, -0.2, d / 2 + e), T(x0 - e, yb, d / 2 + e), T(x0 - e, yb, -d / 2 - e), [[-d / 2, -0.2], [d / 2, -0.2], [d / 2, yb], [-d / 2, yb]]);
  } else {
    const pc = [0.3, 0.3, 0.0];
    W.box(T, R, x0 - 0.02, x1 + 0.02, -0.2, 0.42, -d / 2 - 0.02, d / 2 + 0.02, pc, 1 | 2 | 16 | 32);
  }
  // ---------------- long walls (front / back): bands so the streak factor ramps under the eaves
  const bands = lod === 2 ? [yb, he] : [yb, Math.max(yb + 0.3, he - 1.7), he - 0.34, he];
  const stOf = (y) => (y >= he - 0.35 ? 1.0 : y <= yb + 0.01 ? 0.08 : 0.3);
  // r3: eave shadow line baked into the long walls (the town casts no shadows)
  const shd = (y) => (y >= he - 0.01 ? 0.5 : y >= he - 0.35 ? 0.8 : 1);
  for (const sz of [1, -1]) {
    const zz = sz * d / 2;
    for (let i = 0; i < bands.length - 1; i++) {
      const ya = bands[i], yb2 = bands[i + 1];
      const A = sz > 0 ? [x0, x1] : [x1, x0];
      const p = [T(A[0], ya, zz), T(A[1], ya, zz), T(A[1], yb2, zz), T(A[0], yb2, zz)];
      const n = R(0, 0, sz);
      const ca = wc(stOf(ya)), cb = wc(stOf(yb2));
      for (const [cc, yy] of [[ca, ya], [cb, yb2]]) { const q = shd(yy); cc[0] *= q; cc[1] *= q; }
      const u0 = h.cx + A[0] * sz, u1 = h.cx + A[1] * sz;
      const ia = W.v(...p[0], ...n, u0, ya, ca), ib = W.v(...p[1], ...n, u1, ya, ca), ic = W.v(...p[2], ...n, u1, yb2, cb), id = W.v(...p[3], ...n, u0, yb2, cb);
      W.quadIdx(ia, ib, ic, id);
    }
  }
  // ---------------- end walls + gables
  for (const sx of [-1, 1]) {
    const g = sx < 0 ? h.gL : h.gR;
    if (g === 'cont') continue;
    const xe = sx * w / 2;
    // end wall: rectangle bands up to he, then the roof-profile triangle (plain/none) — raised gables add a slab
    const n = R(sx, 0, 0);
    const prof = [];
    const NZ = lod === 2 ? 2 : 6;
    for (let i = 0; i <= NZ; i++) { const zz = -d / 2 + d * i / NZ; prof.push([zz, Math.max(he, roofY(Math.abs(zz)) - 0.05)]); }
    // rect bands
    for (let i = 0; i < bands.length - 1; i++) {
      const ya = bands[i], yb2 = bands[i + 1];
      const za = sx > 0 ? d / 2 : -d / 2, zb = -za;
      const ca = wc(stOf(ya) * 0.6), cb = wc(stOf(yb2) * 0.6);
      const ia = W.v(...T(xe, ya, za), ...n, h.cz + za * -sx, ya, ca), ib = W.v(...T(xe, ya, zb), ...n, h.cz + zb * -sx, ya, ca);
      const ic = W.v(...T(xe, yb2, zb), ...n, h.cz + zb * -sx, yb2, cb), id = W.v(...T(xe, yb2, za), ...n, h.cz + za * -sx, yb2, cb);
      W.quadIdx(ia, ib, ic, id);
    }
    // triangle (fan from the wall-top line)
    {
      const cm = wc(0.25);
      const base = W.v(...T(xe, he, 0), ...n, h.cz, he, cm);
      const idx = prof.map(([zz, yy]) => W.v(...T(xe, yy, zz), ...n, h.cz - zz * sx, yy, cm));
      const bl = W.v(...T(xe, he, -d / 2), ...n, h.cz + d / 2 * sx, he, cm), br = W.v(...T(xe, he, d / 2), ...n, h.cz - d / 2 * sx, he, cm);
      const fan = [bl, ...idx, br];
      for (let i = 0; i < fan.length - 1; i++) { if (sx > 0) W.tri(base, fan[i], fan[i + 1]); else W.tri(base, fan[i + 1], fan[i]); }
    }
    // gable articulation (lod 0/1): brick corbel band at eave height and, often, a small high gable window
    if (lod < 2 && g !== 'none') {
      const xo = xe + sx * ((g === 'mato' || g === 'guanyin') ? 0.15 : 0.0);
      const bx0 = Math.min(xo, xo + sx * 0.045), bx1 = Math.max(xo, xo + sx * 0.045);
      W.box(T, R, bx0, bx1, he - 0.06, he + 0.1, -d / 2 - 0.02, d / 2 + 0.02, [0.34, 0.34, 0.0], 63 ^ (sx > 0 ? 2 : 1));
      if (r() < 0.45) {
        const gy = he + (ridgeY - he) * 0.32, gw = 0.5 + r() * 0.2, gh = 0.42 + r() * 0.15, xg = xo + sx * 0.02;
        const lit = r() < 0.3, cU = r.int(0, 3) * 0.25;
        const col = lit ? [1, 1, 0.35] : [0.45, 0.42, 0.4];
        const uv = [[cU, 0.5], [cU + 0.25, 0.5], [cU + 0.25, 1], [cU, 1]];
        const za = sx > 0 ? gw / 2 : -gw / 2, zb = -za;
        G.glow.fquad(T(xg, gy - gh / 2, za), T(xg, gy - gh / 2, zb), T(xg, gy + gh / 2, zb), T(xg, gy + gh / 2, za), uv, col);
        const fx0 = Math.min(xo, xo + sx * 0.05), fx1 = Math.max(xo, xo + sx * 0.05), fc = [0.33, 0.3, 0.28];
        G.wood.box(T, R, fx0, fx1, gy + gh / 2, gy + gh / 2 + 0.05, -gw / 2 - 0.05, gw / 2 + 0.05, fc, 63);
        G.wood.box(T, R, fx0, fx1, gy - gh / 2 - 0.05, gy - gh / 2, -gw / 2 - 0.05, gw / 2 + 0.05, fc, 63);
        G.wood.box(T, R, fx0, fx1, gy - gh / 2, gy + gh / 2, -gw / 2 - 0.05, -gw / 2, fc, 63);
        G.wood.box(T, R, fx0, fx1, gy - gh / 2, gy + gh / 2, gw / 2, gw / 2 + 0.05, fc, 63);
      }
    }
    if (g === 'plain') plainVerge(G, h, T, R, sx, roofY);
    else if (g === 'guanyin') guanyin(G, h, T, R, sx, roofY, r);
    else if (g === 'mato') mato(G, h, T, R, sx, roofY, r);
    else roofEndBoard(G, h, T, R, sx, roofY, sx < 0 ? xr0 : xr1);
  }
  // ---------------- roof slopes
  const NT = lod === 2 ? 2 : 4;
  for (const sz of [1, -1]) {
    const det = lod === 0 && (sz > 0 ? h.visF : h.visB);
    if (det) tileSlope(G.tile, h, T, R, sz, xr0, xr1, f, fp, rise, r);
    else flatSlope(G.far, h, T, R, sz, xr0, xr1, f, rise, NT);
    // eave soffit + fascia
    if (lod < 2) {
      const za = sz * d / 2, zb = sz * zE;
      const yA = he, yB = eaveY - 0.1;
      const n = R(0, -1, 0);
      const pA = [T(xr0, yA, za), T(xr1, yA, za), T(xr1, yB, zb), T(xr0, yB, zb)];
      const q = sz > 0 ? pA : [pA[1], pA[0], pA[3], pA[2]];
      G.wood.fquad(q[0], q[1], q[2], q[3], null, [0.32, 0.29, 0.27]);
      void n;
      // fascia board
      const fq = [T(xr0, yB - 0.0, zb), T(xr1, yB, zb), T(xr1, eaveY + 0.02, zb + sz * 0.01), T(xr0, eaveY + 0.02, zb + sz * 0.01)];
      if (sz > 0) G.wood.fquad(fq[0], fq[1], fq[2], fq[3], null, [0.26, 0.23, 0.21]); else G.wood.fquad(fq[1], fq[0], fq[3], fq[2], null, [0.26, 0.23, 0.21]);
    }
  }
  // ---------------- ridge
  ridge(G, h, T, R, xr0, xr1, r);
  // ---------------- kitchen chimney 烟囱 on the back slope (brick stack, tiled cap)
  if (h.chimney > 0) {
    const cxl = -w / 2 + 0.8 + (w - 1.6) * h.chimney, czl = -h.zE * 0.45;
    const yr = roofY(Math.abs(czl));
    const cc = [0.42, 0.42, 0.6];
    W.box(T, R, cxl - 0.24, cxl + 0.24, yr - 0.3, yr + 0.95, czl - 0.24, czl + 0.24, cc, 1 | 2 | 16 | 32);
    W.box(T, R, cxl - 0.3, cxl + 0.3, yr + 0.95, yr + 1.04, czl - 0.3, czl + 0.3, C_DARK, 63);
    W.box(T, R, cxl - 0.12, cxl + 0.12, yr + 1.04, yr + 1.2, czl - 0.12, czl + 0.12, C_DARK, 1 | 2 | 4 | 16 | 32);
  }
  // ---------------- facades: windows, doors, timber fronts
  facades(G, h, T, R, r);
}

// --------------------------------------------------------------------------------- detailed tile slope
function tileSlope(acc, h, T, R, sz, xa, xb, f, fp, rise, r) {
  const { zE, ridgeY } = h;
  const nL = Math.max(1, Math.round((xb - xa) / P)), pp = (xb - xa) / nL;
  const ts = [0.015, 0.36, 0.7, 1.0];
  const dip = 0.022, hw = Math.min(0.085, pp * 0.36), rc = 0.03, RR = (hw * hw + rc * rc) / (2 * rc);
  const rows = ts.map((t) => {
    const zz = sz * t * zE, yy = ridgeY - rise * f(t);
    const tz = sz * zE, ty = -rise * fp(t); const L = Math.hypot(tz, ty);
    const nz = sz * (-ty) / L, ny = sz * tz / L;
    return { zz, yy, ny, nz, t, arc: t * Math.hypot(zE, rise) };
  });
  const ageM = 0.6 + 0.6 * h.age;
  const pv = (u, row, o, nx) => { // local point at lateral u, profile offset o along the slope normal; local normal (nx along x mixed)
    const p = T(u, row.yy + o * row.ny, row.zz + o * row.nz);
    let n = [nx, row.ny * Math.sqrt(Math.max(0, 1 - nx * nx)), row.nz * Math.sqrt(Math.max(0, 1 - nx * nx))];
    n = R(n[0], n[1], n[2]);
    return [p, n];
  };
  for (let k = 0; k < nL; k++) {
    const uc = xa + pp * (k + 0.5);
    const kk = (0.84 + 0.26 * r()) * (h.roofK ?? 0.9), wm = (r() - 0.5) * 0.05, rep = r() < 0.04 ? 1.2 : 1;
    const tint = kk * rep;
    // pan channel: 5 across
    const panIdx = [];
    for (const row of rows) {
      const ids = [];
      for (let j = 0; j <= 4; j++) {
        const du = pp * (j / 4 - 0.5), u = uc + du;
        const o = -dip * Math.cos(Math.PI * du / pp);
        const g = dip * Math.PI / pp * Math.sin(Math.PI * du / pp);
        const [p, n] = pv(u, row, o, -g * 2.2);
        const moss = Math.min(1, (0.25 + 0.6 * row.t) * ageM * (1 - Math.abs(du) / pp));
        ids.push(acc.v(p[0], p[1], p[2], n[0], n[1], n[2], u, row.arc, [tint * (1 + wm), tint, moss]));
      }
      panIdx.push(ids);
    }
    for (let i = 0; i < rows.length - 1; i++) for (let j = 0; j < 4; j++) {
      const a = panIdx[i][j], b = panIdx[i][j + 1], cc = panIdx[i + 1][j + 1], dd = panIdx[i + 1][j];
      if (sz > 0) acc.quadIdx(a, dd, cc, b); else acc.quadIdx(a, b, cc, dd);
    }
    // cover course at the lane's right boundary (shared with the next lane)
    if (k < nL - 1 || true) {
      const ub = uc + pp / 2;
      if (k === nL - 1 && ub > xb - 0.01 && false) continue;
      const ck = 0.84 + 0.26 * r(), cw = (r() - 0.5) * 0.05;
      const covIdx = [], eL = [], eR = [];
      for (const row of rows) {
        const ids = [];
        for (let j = 0; j <= 4; j++) {
          const du = hw * (j / 2 - 1);
          const o = 0.004 + Math.sqrt(RR * RR - du * du) - (RR - rc);
          const [p, n] = pv(ub + du, row, o, du / RR);
          ids.push(acc.v(p[0], p[1], p[2], n[0], n[1], n[2], ub + du, row.arc, [ck * (1 + cw), ck, 0.12 * ageM]));
        }
        covIdx.push(ids);
        // edge faces (thickness)
        const e0 = pv(ub - hw, row, 0.004, -1), e0b = pv(ub - hw, row, -0.009, -1);
        const e1 = pv(ub + hw, row, 0.004, 1), e1b = pv(ub + hw, row, -0.009, 1);
        const cc2 = [ck * 0.8, ck * 0.8, 0.2];
        eL.push([acc.v(...e0[0], ...e0[1], 0, row.arc, cc2), acc.v(...e0b[0], ...e0b[1], 0.013, row.arc, cc2)]);
        eR.push([acc.v(...e1[0], ...e1[1], 0, row.arc, cc2), acc.v(...e1b[0], ...e1b[1], 0.013, row.arc, cc2)]);
      }
      for (let i = 0; i < rows.length - 1; i++) {
        for (let j = 0; j < 4; j++) {
          const a = covIdx[i][j], b = covIdx[i][j + 1], cc = covIdx[i + 1][j + 1], dd = covIdx[i + 1][j];
          if (sz > 0) acc.quadIdx(a, dd, cc, b); else acc.quadIdx(a, b, cc, dd);
        }
        if (sz > 0) { acc.quadIdx(eL[i][0], eL[i][1], eL[i + 1][1], eL[i + 1][0]); acc.quadIdx(eR[i][0], eR[i + 1][0], eR[i + 1][1], eR[i][1]); }
        else { acc.quadIdx(eL[i][0], eL[i + 1][0], eL[i + 1][1], eL[i][1]); acc.quadIdx(eR[i][0], eR[i][1], eR[i + 1][1], eR[i + 1][0]); }
      }
      // 花边 cover end (front fan)
      const last = rows[rows.length - 1];
      const fwd = R(0, -0.25, sz); const fl = Math.hypot(...fwd); const fn = fwd.map((v) => v / fl);
      const cen = T(ub, last.yy - 0.012, last.zz + sz * 0.006);
      const ci = acc.v(...cen, ...fn, 0.05, last.arc, [ck * 0.9, ck * 0.9, 0.3]);
      const ring = [];
      for (let j = 0; j <= 4; j++) {
        const a = Math.PI * j / 4, du = -(hw + 0.006) * Math.cos(a), o = (rc + 0.01) * Math.sin(a) - 0.01;
        const p = T(ub + du, last.yy + o * last.ny, last.zz + o * last.nz + sz * 0.006);
        ring.push(acc.v(...p, ...fn, j * 0.03, last.arc + 0.04, [ck * 0.9, ck * 0.9, 0.3]));
      }
      for (let j = 0; j < 4; j++) { if (sz > 0) acc.tri(ci, ring[j + 1], ring[j]); else acc.tri(ci, ring[j], ring[j + 1]); }
    }
    // 滴水 drip lip under the pan end
    {
      const last = rows[rows.length - 1];
      const fwd = R(0, -0.55, sz); const fl = Math.hypot(...fwd); const fn = fwd.map((v) => v / fl);
      const by = last.yy - dip - 0.008, bz = last.zz + sz * 0.012;
      const pts = [[-0.085, 0, 0], [0.085, 0, 0], [0.07, -0.028, 0.006], [0, -0.055, 0.012], [-0.07, -0.028, 0.006]];
      const ids = pts.map(([du, dy, dz], j) => acc.v(...T(uc + du, by + dy, bz + sz * dz), ...fn, j * 0.04, last.arc + 0.05, [tint * 0.85, tint * 0.85, 0.35]));
      for (const [a, b, cc] of [[0, 1, 2], [0, 2, 3], [0, 3, 4]]) { if (sz > 0) acc.tri(ids[a], ids[cc], ids[b]); else acc.tri(ids[a], ids[b], ids[cc]); }
    }
  }
}

// --------------------------------------------------------------------------------- textured (flat) slope
function flatSlope(acc, h, T, R, sz, xa, xb, f, rise, NT) {
  const { zE, ridgeY } = h;
  const Ls = Math.hypot(zE, rise);
  const rk = h.roofK ?? 0.9;
  const col = [rk * (1 + h.warm * 0.4), rk, 0.3 + 0.55 * h.age];
  const ids = [];
  for (let i = 0; i <= NT; i++) {
    const t = i / NT, zz = sz * t * zE, yy = ridgeY - rise * f(Math.max(0.0, t)) + 0.01;
    const t2 = Math.min(1, t + 0.02), t1 = Math.max(0, t - 0.02);
    const dz = sz * (t2 - t1) * zE, dy = -rise * (f(t2) - f(t1)); const L = Math.hypot(dz, dy);
    const n = R(0, sz * dz / L, sz * (-dy) / L);
    const a = acc.v(...T(xa, yy, zz), ...n, xa, t * Ls, col), b = acc.v(...T(xb, yy, zz), ...n, xb, t * Ls, col);
    ids.push([a, b]);
  }
  for (let i = 0; i < NT; i++) { const [a, b] = ids[i], [c2, d2] = ids[i + 1]; if (sz > 0) acc.quadIdx(a, c2, d2, b); else acc.quadIdx(a, b, d2, c2); }
  // eave edge strip (front face of the tile courses)
  const yE = ridgeY - rise, zz = sz * zE;
  const n = R(0, 0, sz);
  const p = [T(xa, yE - 0.07, zz), T(xb, yE - 0.07, zz), T(xb, yE + 0.02, zz), T(xa, yE + 0.02, zz)];
  if (sz > 0) acc.fquad(p[0], p[1], p[2], p[3], [[xa, 0], [xb, 0], [xb, 0.09], [xa, 0.09]], [col[0] * 0.5, col[1] * 0.5, 0.3]);
  else acc.fquad(p[1], p[0], p[3], p[2], [[xb, 0], [xa, 0], [xa, 0.09], [xb, 0.09]], [col[0] * 0.5, col[1] * 0.5, 0.3]);
  void n;
}

// --------------------------------------------------------------------------------- ridge
function ridge(G, h, T, R, xa, xb, r) {
  const { ridgeY, lod } = h;
  const acc = lod === 0 ? G.tile : G.wall;
  const col = lod === 0 ? [0.78, 0.78, 0.25] : C_DARK;
  if (lod === 2) { G.wall.box(T, R, xa - 0.05, xb + 0.05, ridgeY - 0.12, ridgeY + 0.2, -0.11, 0.11, C_DARK, 1 | 2 | 4 | 16 | 32); return; }
  // profile (z, y) relative to the apex, CCW around the solid seen from +x
  const hb = lod === 0 ? 0.3 : 0.26;
  const half = lod === 0
    ? [[0.21, -0.07], [0.13, 0.03], [0.155, 0.045], [0.155, 0.075], [0.115, 0.085], [0.115, hb - 0.06], [0.14, hb - 0.05], [0.14, hb - 0.025], [0.1, hb - 0.015], [0.085, hb + 0.02], [0.05, hb + 0.04], [0, hb + 0.045]]
    : [[0.2, -0.07], [0.12, 0.04], [0.12, hb], [0.07, hb + 0.04], [0, hb + 0.05]];
  const prof = [...half.map(([zz, yy]) => [zz, yy]), ...half.slice(0, -1).reverse().map(([zz, yy]) => [-zz, yy])];
  // path along x with optional upturned ends (雌毛脊) or scroll blocks (纹头脊)
  const xs = [], lift = [], tipKs = [];
  const hornL = h.ridge === 'cimao' && h.gL === 'plain', hornR = h.ridge === 'cimao' && h.gR === 'plain';
  const eL = hornL ? 0.45 : (h.gL === 'plain' ? 0.06 : 0), eR = hornR ? 0.45 : (h.gR === 'plain' ? 0.06 : 0);
  const N = hornL || hornR ? 14 : 3;
  const xA = xa - eL, xB = xb + eR;
  for (let i = 0; i <= N; i++) {
    const q = i / N; const x = xA + (xB - xA) * q;
    xs.push(x);
    const dL = x - xA, dR = xB - x;
    const lL = hornL ? 0.42 * Math.pow(Math.max(0, 1 - dL / 1.1), 2.2) : 0, lR = hornR ? 0.42 * Math.pow(Math.max(0, 1 - dR / 1.1), 2.2) : 0;
    lift.push(Math.max(lL, lR));
    const kL = hornL ? 1 - 0.55 * Math.pow(Math.max(0, 1 - dL / 0.5), 1.5) : 1, kR = hornR ? 1 - 0.55 * Math.pow(Math.max(0, 1 - dR / 0.5), 1.5) : 1;
    tipKs.push(Math.min(kL, kR));
  }
  const ringI = [];
  const n2 = prof.length;
  for (let i = 0; i < xs.length; i++) {
    const tipK = tipKs[i];
    const ids = [];
    for (let j = 0; j < n2; j++) {
      const [zz, yy] = prof[j];
      const j0 = (j - 1 + n2) % n2, j1 = (j + 1) % n2;
      const tz = prof[j1][0] - prof[j0][0], ty = prof[j1][1] - prof[j0][1];
      const l = Math.hypot(tz, ty) || 1;
      const n = R(0, -tz / l, ty / l);
      ids.push(acc.v(...T(xs[i], ridgeY + lift[i] + yy * tipK, zz * tipK), ...n, j * 0.06, xs[i], col));
    }
    ringI.push(ids);
  }
  for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < n2 - 1; j++) acc.quadIdx(ringI[i][j], ringI[i + 1][j], ringI[i + 1][j + 1], ringI[i][j + 1]);
  // r5 (art#3): lime-pointed ridge body (纸筋灰 band on both sides): the pale line that draws each roof's ridge
  // against the dark 黛瓦 slopes in the overview (the roofs read as flat grey planes without it)
  {
    const zb = lod === 0 ? 0.118 : 0.123, ya = lod === 0 ? 0.09 : 0.05, yb2 = hb - (lod === 0 ? 0.07 : 0.03);
    const lc = [0.52, 0.52, 0.45], W = G.wall;
    for (const sgn of [-1, 1]) {
      const ids = xs.map((x, i) => [W.v(...T(x, ridgeY + lift[i] + ya * tipKs[i], sgn * zb * tipKs[i]), ...R(0, 0, sgn), x, ya, lc), W.v(...T(x, ridgeY + lift[i] + yb2 * tipKs[i], sgn * zb * tipKs[i]), ...R(0, 0, sgn), x, yb2, lc)]);
      for (let i = 0; i < ids.length - 1; i++) { const [a, b] = ids[i], [c2, d2] = ids[i + 1]; if (sgn > 0) W.quadIdx(a, c2, d2, b); else W.quadIdx(a, b, d2, c2); }
    }
  }
  // end caps
  for (const [i, sgn] of [[0, -1], [xs.length - 1, 1]]) {
    const cx = xs[i];
    const cId = acc.v(...T(cx + sgn * 0.002, ridgeY + lift[i] + 0.12, 0), ...R(sgn, 0, 0), 0, 0, col);
    for (let j = 0; j < n2 - 1; j++) { if (sgn > 0) acc.tri(cId, ringI[i][j + 1], ringI[i][j]); else acc.tri(cId, ringI[i][j], ringI[i][j + 1]); }
  }
  // 纹头脊: scroll blocks at the ends
  if (h.ridge === 'wentou') for (const sgn of [-1, 1]) {
    if ((sgn < 0 ? h.gL : h.gR) !== 'plain') continue;
    const xe = sgn < 0 ? xa + 0.12 : xb - 0.12;
    G.wall.box(T, R, xe - 0.13, xe + 0.13, ridgeY + 0.05, ridgeY + hb + 0.22, -0.1, 0.1, C_DARK, 63);
    G.wall.box(T, R, xe - 0.18 + sgn * 0.05, xe + 0.18 + sgn * 0.05, ridgeY + hb + 0.16, ridgeY + hb + 0.27, -0.11, 0.11, C_DARK, 63);
  }
  void r;
}

// --------------------------------------------------------------------------------- gables
function plainVerge(G, h, T, R, sx, roofY) {
  // 硬山: a slightly raised verge (博风 band) following the roof line, tile edge on top
  const xe = sx * h.w / 2;
  const N = h.lod === 2 ? 2 : 6;
  const pts = [];
  for (let i = 0; i <= N; i++) { const zz = -h.zE + 2 * h.zE * i / N; pts.push([zz, roofY(Math.abs(zz))]); }
  const W = G.wall, tileA = h.lod === 0 ? G.tile : G.wall;
  const bandC = [0.86 * h.tint, 0.86 * h.tint, 0.4], capC = h.lod === 0 ? [0.8, 0.8, 0.2] : C_DARK;
  for (let i = 0; i < N; i++) {
    const [za, ya] = pts[i], [zb, yb] = pts[i + 1];
    const xo = xe + sx * 0.06, xi = xe - sx * 0.12;
    // outer face band (plaster) under the verge
    const q = [T(xo, ya - 0.28, za), T(xo, yb - 0.28, zb), T(xo, yb + 0.04, zb), T(xo, ya + 0.04, za)];
    if (sx > 0) W.fquad(q[1], q[0], q[3], q[2], null, bandC); else W.fquad(q[0], q[1], q[2], q[3], null, bandC);
    // top cap (tile edge row)
    const t = [T(xo + sx * 0.03, ya + 0.04, za), T(xo + sx * 0.03, yb + 0.04, zb), T(xi, yb + 0.1, zb), T(xi, ya + 0.1, za)];
    if (sx < 0) tileA.fquad(t[0], t[1], t[2], t[3], [[za, 0], [zb, 0], [zb, 0.2], [za, 0.2]], capC); else tileA.fquad(t[1], t[0], t[3], t[2], [[zb, 0], [za, 0], [za, 0.2], [zb, 0.2]], capC);
    // underside of the band where it overhangs the eave (outside the wall line)
  }
}

function roofEndBoard(G, h, T, R, sx, roofY, xe) {
  // close the roof section at an end that has no raised gable
  const N = h.lod === 2 ? 2 : 5;
  const col = [0.22, 0.2, 0.19];
  for (const sz of [1, -1]) {
    for (let i = 0; i < N; i++) {
      const za = sz * h.zE * i / N, zb = sz * h.zE * (i + 1) / N;
      const ya = roofY(Math.abs(za)), yb = roofY(Math.abs(zb));
      const q = [T(xe, ya - 0.22, za), T(xe, yb - 0.22, zb), T(xe, yb + 0.03, zb), T(xe, ya + 0.03, za)];
      if ((sx > 0) !== (sz > 0)) G.wood.fquad(q[0], q[1], q[2], q[3], null, col); else G.wood.fquad(q[1], q[0], q[3], q[2], null, col);
    }
  }
}

/** raised gable slab from an outline [[z,y],...] (CCW in (z,y) seen from +x), thickness 0.3 centred on the end plane */
function gableSlab(G, h, T, R, sx, outline, stCol) {
  const xe = sx * h.w / 2, xo = xe + sx * 0.15, xi = xe - sx * 0.15;
  const W = G.wall;
  const v2 = outline.map((p) => new THREE.Vector2(p[0], p[1]));
  const tris = THREE.ShapeUtils.triangulateShape(v2, []);
  for (const face of [[xo, sx], [xi, -sx]]) {
    const [xx, nsg] = face;
    const n = R(nsg, 0, 0);
    const ids = outline.map(([zz, yy]) => W.v(...T(xx, yy, zz), ...n, h.cz - zz * nsg, yy, stCol(yy)));
    for (const t of tris) { if (nsg > 0) W.tri(ids[t[0]], ids[t[2]], ids[t[1]]); else W.tri(ids[t[0]], ids[t[1]], ids[t[2]]); }
  }
  // edges (top strip and ends)
  for (let i = 0; i < outline.length; i++) {
    const [za, ya] = outline[i], [zb, yb] = outline[(i + 1) % outline.length];
    const p = [T(xo, ya, za), T(xo, yb, zb), T(xi, yb, zb), T(xi, ya, za)];
    // outward edge normal in (z,y): outline is CCW (z right, y up) => outward = (dy, -dz)
    const dz = zb - za, dy = yb - ya;
    const q = sx > 0 ? p : [p[1], p[0], p[3], p[2]];
    void dz; void dy;
    W.fquad(q[0], q[1], q[2], q[3], null, stCol(Math.max(ya, yb)));
  }
}

function guanyin(G, h, T, R, sx, roofY, r) {
  // 观音兜: the gable top rides a little above the roof line and swells into a rounded hood over the ridge
  const zG = h.d / 2 + 0.3, yb0 = h.he - 0.35;
  const crown = 0.5 + r() * 0.35, off = 0.36 + r() * 0.08;
  const N = h.lod === 0 ? 26 : h.lod === 1 ? 14 : 8;
  const curve = [];
  for (let i = 0; i <= N; i++) {
    const zz = -zG + 2 * zG * i / N, q = Math.abs(zz) / zG;
    const base = roofY(Math.min(h.zE, Math.sqrt(zz * zz + 0.45 * 0.45))) + off;
    const y = base + crown * Math.exp(-6.5 * q * q) + 0.12 * Math.pow(Math.max(0, q - 0.82) / 0.18, 2);
    curve.push([zz, Math.max(y, h.he + 0.45)]);
  }
  const outline = [[-zG, yb0], [zG, yb0], ...curve.slice().reverse()];
  const stCol = (y) => [h.tint * (1 + h.warm), h.tint, y > h.he + 0.3 ? 0.85 : 0.35];
  gableSlab(G, h, T, R, sx, outline, stCol);
  const line = curve.map(([zz, yy]) => T(sx * h.w / 2, yy, zz));
  coping(G, h, line, R(1, 0, 0), 0.15);
}

function mato(G, h, T, R, sx, roofY, r) {
  const zG = h.d / 2 + 0.35, yb0 = h.he - 0.35;
  const nS = h.lod === 2 ? 2 : (h.d > 8.2 ? 3 : 2) + (r() < 0.25 ? 1 : 0);
  const zc = 0.55 + r() * 0.5;
  const L = (zG - zc) / Math.max(1, nS - 1);
  // levels: 0 top (|z| <= zc), k: zc+(k-1)L .. zc+kL
  const ys = [];
  for (let k = 0; k < nS; k++) {
    const zIn = k === 0 ? 0 : zc + (k - 1) * L;
    ys.push(roofY(zIn) + (k === 0 ? 0.6 : 0.42));
  }
  for (let k = 1; k < nS; k++) ys[k] = Math.min(ys[k], ys[k - 1] - 0.35);
  // build explicit stepped outline (z,y) with risers
  const st = [[-zG, yb0], [zG, yb0]];
  for (let k = nS - 1; k >= 1; k--) { const zo = zc + k * L, zi = zc + (k - 1) * L; st.push([zo, ys[k]], [zi, ys[k]], [zi, ys[k - 1]]); }
  st.pop(); st.push([zc, ys[0]]);
  // after the loop the last pushed riser top is (zc, ys[0])
  st.push([-zc, ys[0]]);
  for (let k = 1; k < nS; k++) { const zi = zc + (k - 1) * L, zo = zc + k * L; st.push([-zi, ys[k]], [-zo, ys[k]]); if (k < nS - 1) st.push([-zo, ys[k + 1]]); }
  // the outer end goes down to the bottom
  const clean = [];
  for (const p of st) { const q = clean[clean.length - 1]; if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-4) clean.push(p); }
  const stCol = (y) => [h.tint * (1 + h.warm), h.tint, y > h.he + 0.3 ? 0.85 : 0.35];
  gableSlab(G, h, T, R, sx, clean, stCol);
  // copings on each level + 座头 at the outer ends
  const xe = sx * h.w / 2;
  for (let k = 0; k < nS; k++) {
    const segs = k === 0 ? [[-zc - 0.05, zc + 0.05]] : [[zc + (k - 1) * L - 0.02, zc + k * L + 0.08], [-(zc + k * L) - 0.08, -(zc + (k - 1) * L) + 0.02]];
    for (const [za, zb] of segs) {
      const line = [T(xe, ys[k], za), T(xe, ys[k], zb)];
      coping(G, h, line, R(1, 0, 0), 0.15);
      if (k > 0) { // 座头: upturned end block at the outer end of the step
        const zo = za < 0 ? za : zb, so = za < 0 ? -1 : 1;
        const zt = zo - so * 0.02;
        const W = G.wall, cD = C_DARK;
        W.box(T, R, xe - 0.2, xe + 0.2, ys[k] + 0.02, ys[k] + 0.2, Math.min(zt, zt - so * 0.38), Math.max(zt, zt - so * 0.38), cD, 63);
        // upturned beak
        const yA = ys[k] + 0.2;
        const p = [T(xe - 0.19, yA, zt - so * 0.3), T(xe + 0.19, yA, zt - so * 0.3), T(xe + 0.17, yA + 0.2, zt + so * 0.07), T(xe - 0.17, yA + 0.2, zt + so * 0.07)];
        if (so > 0) W.fquad(p[0], p[1], p[2], p[3], null, cD); else W.fquad(p[1], p[0], p[3], p[2], null, cD);
        for (const sgn of [-1, 1]) {
          const xs2 = xe + sgn * 0.19;
          const q = [T(xs2, yA, zt - so * 0.3), T(xs2, yA, zt + so * 0.02), T(xs2 - sgn * 0.02, yA + 0.2, zt + so * 0.07)];
          if ((sgn > 0) === (so > 0)) W.ftri(q[0], q[1], q[2], null, cD); else W.ftri(q[0], q[2], q[1], null, cD);
        }
      }
    }
  }
}

/** tiled coping along a 3D line on a gable/wall top. lat: world lateral unit (wall normal). halfT: half wall thickness. */
function coping(G, h, line, lat, halfT) {
  const lod = h.lod;
  { // the sweep winding assumes travel direction = lat x up
    const a = line[0], b = line[line.length - 1];
    const want = [-lat[2], 0, lat[0]];
    if ((b[0] - a[0]) * want[0] + (b[2] - a[2]) * want[2] < 0) line = line.slice().reverse();
  }
  const W = G.wall;
  // densify & arc length
  const pts = [];
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1]; const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const n = Math.max(1, Math.ceil(L / 0.6));
    for (let k = 0; k < n; k++) { const t = k / n; pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); }
  }
  pts.push(line[line.length - 1]);
  const lx = lat[0], lz = lat[2];
  const eav = halfT + 0.13, drop = 0.13;
  // cross-section (lateral, y) for the simple cap: bedding + double slope + ridge roll
  const prof = [[eav, -0.1], [eav, -0.06], [0.05, 0.05], [0.04, 0.085], [0, 0.1], [-0.04, 0.085], [-0.05, 0.05], [-eav, -0.06], [-eav, -0.1]];
  const acc = lod === 0 ? G.tile : W;
  const col = lod === 0 ? [0.75, 0.75, 0.35] : C_DARK;
  const ring = [];
  let sAcc = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i > 0) sAcc += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1], p[2] - pts[i - 1][2]);
    const ids = prof.map(([l, y], j) => {
      const j0 = Math.max(0, j - 1), j1 = Math.min(prof.length - 1, j + 1);
      const dl = prof[j1][0] - prof[j0][0], dy = prof[j1][1] - prof[j0][1]; const ll = Math.hypot(dl, dy) || 1;
      const nl = dy / ll, ny = -dl / ll;   // outward for CCW (lateral right, y up) list going from +lat to -lat over the top
      const nn = [lx * -nl, -ny, lz * -nl];
      return acc.v(p[0] + lx * l, p[1] + y, p[2] + lz * l, -nn[0], -nn[1], -nn[2], j * 0.08, sAcc, col);
    });
    ring.push(ids);
  }
  for (let i = 0; i < ring.length - 1; i++) for (let j = 0; j < prof.length - 1; j++) acc.quadIdx(ring[i][j], ring[i][j + 1], ring[i + 1][j + 1], ring[i + 1][j]);
  // end caps (simple)
  for (const [i, sgn] of [[0, -1], [ring.length - 1, 1]]) {
    const ids = ring[i];
    for (let j = 1; j < prof.length - 2; j++) { if (sgn > 0) acc.tri(ids[0], ids[j], ids[j + 1]); else acc.tri(ids[0], ids[j + 1], ids[j]); }
  }
  // lod 0: real cover-tile rolls across the slopes (蝴蝶瓦 lanes)
  if (lod === 0) {
    const T2 = G.tile;
    const total = sAcc; const pitch = 0.19;
    const at = (s) => { let acc2 = 0; for (let i = 0; i < pts.length - 1; i++) { const a = pts[i], b = pts[i + 1]; const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); if (acc2 + L >= s || i === pts.length - 2) { const t = Math.min(1, (s - acc2) / (L || 1)); return [[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], [(b[0] - a[0]) / L, (b[1] - a[1]) / L, (b[2] - a[2]) / L]]; } acc2 += L; } return [pts[0], [0, 0, 1]]; };
    for (let s = pitch * 0.5; s < total - 0.05; s += pitch) {
      const [p, t] = at(s);
      for (const side of [1, -1]) {
        // a cover roll from the ridge out to the eave, sitting on the cap slope
        const NA = 4, rx = 0.045, ry = 0.025;
        const ids0 = [], ids1 = [];
        for (let a = 0; a <= NA; a++) {
          const th = Math.PI * a / NA, ax = rx * Math.cos(th), ay = ry * Math.sin(th);
          const P0l = 0.05, P1l = eav + 0.01;
          const y0 = 0.05, y1 = -0.06;
          const mk = (l, yy) => [p[0] + lx * l * side + t[0] * ax, p[1] + yy + ay + t[1] * ax, p[2] + lz * l * side + t[2] * ax];
          const n = [t[0] * Math.cos(th), Math.sin(th), t[2] * Math.cos(th)];
          ids0.push(T2.v(...mk(P0l, y0 + 0.004), ...n, a * 0.03, 0, [0.82, 0.82, 0.2]));
          ids1.push(T2.v(...mk(P1l, y1 + 0.004), ...n, a * 0.03, 0.22, [0.82, 0.82, 0.3]));
        }
        for (let a = 0; a < NA; a++) { if (side > 0) T2.quadIdx(ids0[a], ids0[a + 1], ids1[a + 1], ids1[a]); else T2.quadIdx(ids0[a], ids1[a], ids1[a + 1], ids0[a + 1]); }
      }
    }
  }
  void drop;
}

// --------------------------------------------------------------------------------- facades
function facades(G, h, T, R, r) {
  const { w, d, he, lod } = h;
  const two = h.storeys === 2;
  const nb = Math.max(1, Math.round(w / 3.3));
  const bw = w / nb;
  for (const sz of [1, -1]) {
    const zz = sz * d / 2;
    const front = sz > 0;
    const timber = front && h.front === 'timber' && lod < 2;
    if (timber) { timberFront(G, h, T, R, r); continue; }
    for (let b = 0; b < nb; b++) {
      const xc = -w / 2 + bw * (b + 0.5) + (r() - 0.5) * 0.4;
      // ground floor
      if (front) {
        if (b === Math.floor(nb / 2)) door(G, h, T, R, xc, zz, sz, r);
        else if (r() < 0.45) win(G, h, T, R, xc, 1.65 + r() * 0.15, zz, sz, 0.7 + r() * 0.3, 0.65 + r() * 0.2, r, true);
      } else if (r() < (lod === 0 ? 0.28 : 0.2)) win(G, h, T, R, xc, 2.0, zz, sz, 0.5 + r() * 0.2, 0.45 + r() * 0.15, r, false);
      // upper floor
      if (two) {
        if (front) { if (r() < 0.62) kanchuang(G, h, T, R, r, xc, he - 1.75, zz, sz, r() < 0.6 ? 0.8 : 1.2, 0.9, false); }
        else if (r() < 0.35) win(G, h, T, R, xc, he - 1.3, zz, sz, 0.55 + r() * 0.25, 0.5 + r() * 0.15, r, front);
      }
    }
  }
}

function win(G, h, T, R, xc, yc, zz, sz, ww, hh, r, front) {
  const lit = r() < (h.lod === 0 ? 0.3 : 0.2);      // r5 (art#3): more warm windows at dusk / night (same draws)
  const cell = r.int(0, 3);
  const off = sz * 0.02;
  const g = G.glow;
  const cU = (cell % 4) * 0.25, cV = 0.5;
  const col = lit ? [1, 1, 0.32] : [0.45, 0.42, 0.4];
  const xl = xc - ww / 2, xr = xc + ww / 2, y0 = yc - hh / 2, y1 = yc + hh / 2;
  const uvw = [[cU, cV], [cU + 0.25, cV], [cU + 0.25, cV + 0.5], [cU, cV + 0.5]];
  if (sz > 0) g.fquad(T(xl, y0, zz + off), T(xr, y0, zz + off), T(xr, y1, zz + off), T(xl, y1, zz + off), uvw, col);
  else g.fquad(T(xr, y0, zz + off), T(xl, y0, zz + off), T(xl, y1, zz + off), T(xr, y1, zz + off), uvw, col);
  if (h.lod === 2) return;
  // timber frame (projecting 4 cm) + sill
  const wd = G.wood, fc = [0.36, 0.32, 0.3];
  const fz0 = Math.min(zz, zz + sz * 0.045), fz1 = Math.max(zz, zz + sz * 0.045);
  const t = 0.055;
  const faces = 63 ^ (sz > 0 ? 32 : 16);
  wd.box(T, R, xc - ww / 2 - t, xc + ww / 2 + t, yc + hh / 2, yc + hh / 2 + t, fz0, fz1, fc, faces);
  wd.box(T, R, xc - ww / 2 - t, xc + ww / 2 + t, yc - hh / 2 - t, yc - hh / 2, fz0, fz1, fc, faces);
  wd.box(T, R, xc - ww / 2 - t, xc - ww / 2, yc - hh / 2, yc + hh / 2, fz0, fz1, fc, faces);
  wd.box(T, R, xc + ww / 2, xc + ww / 2 + t, yc - hh / 2, yc + hh / 2, fz0, fz1, fc, faces);
  // little tiled window hood 窗罩 on some garden-facing walls (lod 0)
  if (h.lod === 0 && h.hood && (!front || r() < 0.4)) {
    const line = [T(xc - ww / 2 - 0.2, yc + hh / 2 + 0.22, zz + sz * 0.05), T(xc + ww / 2 + 0.2, yc + hh / 2 + 0.22, zz + sz * 0.05)];
    G.wall.box(T, R, xc - ww / 2 - 0.15, xc + ww / 2 + 0.15, yc + hh / 2 + 0.06, yc + hh / 2 + 0.2, Math.min(zz, zz + sz * 0.12), Math.max(zz, zz + sz * 0.12), C_DARK, 63 ^ (sz > 0 ? 32 : 16));
    coping(G, h, line, R(0, 0, 1), 0.02);
  }
  void front;
}

function door(G, h, T, R, xc, zz, sz, r) {
  const wd = G.wood, ww = 1.2, hh = 2.3;
  const off = sz * 0.03;
  const col = [0.42, 0.36, 0.33];
  const q = [T(xc - ww / 2, 0.42, zz + off), T(xc + ww / 2, 0.42, zz + off), T(xc + ww / 2, 0.42 + hh, zz + off), T(xc - ww / 2, 0.42 + hh, zz + off)];
  if (sz > 0) wd.fquad(q[0], q[1], q[2], q[3], [[xc - ww / 2, 0], [xc + ww / 2, 0], [xc + ww / 2, hh], [xc - ww / 2, hh]], col);
  else wd.fquad(q[1], q[0], q[3], q[2], [[xc + ww / 2, 0], [xc - ww / 2, 0], [xc - ww / 2, hh], [xc + ww / 2, hh]], col);
  if (h.lod === 2) return;
  // stone frame + lintel (dark grey plaster tint)
  const fz0 = Math.min(zz, zz + sz * 0.07), fz1 = Math.max(zz, zz + sz * 0.07);
  const sc = [0.5, 0.5, 0.0];
  const W = G.wall, faces = 63 ^ (sz > 0 ? 32 : 16);
  W.box(T, R, xc - ww / 2 - 0.16, xc - ww / 2, 0.42, 0.42 + hh, fz0, fz1, sc, faces);
  W.box(T, R, xc + ww / 2, xc + ww / 2 + 0.16, 0.42, 0.42 + hh, fz0, fz1, sc, faces);
  W.box(T, R, xc - ww / 2 - 0.22, xc + ww / 2 + 0.22, 0.42 + hh, 0.42 + hh + 0.2, fz0, fz1, sc, faces);
  W.box(T, R, xc - ww / 2 - 0.1, xc + ww / 2 + 0.1, 0.0, 0.42, Math.min(zz, zz + sz * 0.35), Math.max(zz, zz + sz * 0.35), sc, 63);
  void r;
}

function timberFront(G, h, T, R, r) {
  const { w, d, he, lod } = h;
  const zz = d / 2;
  const wd = G.wood, g = G.glow;
  const nB = Math.max(2, Math.round(w / 1.9));
  const bw = w / nB;
  const yF = 3.05;                    // upper floor line
  const pc = [0.34, 0.28, 0.24], panel = [0.42, 0.36, 0.32];
  // posts
  for (let i = 0; i <= nB; i++) {
    const x = -w / 2 + bw * i; const x0 = Math.max(-w / 2, x - 0.07), x1 = Math.min(w / 2, x + 0.07);
    wd.box(T, R, x0, x1, 0.42, yF, zz, zz + 0.06, pc, 63 ^ 32);
  }
  // ground floor: plank shutters (板门), one open bay as a dark doorway
  const openBay = r.int(0, nB - 1);
  for (let i = 0; i < nB; i++) {
    const xa = -w / 2 + bw * i + 0.07, xb = xa + bw - 0.14;
    const col = i === openBay ? [0.12, 0.1, 0.09] : panel;
    wd.fquad(T(xa, 0.42, zz + 0.03), T(xb, 0.42, zz + 0.03), T(xb, yF - 0.25, zz + 0.03), T(xa, yF - 0.25, zz + 0.03), [[xa, 0], [xb, 0], [xb, yF], [xa, yF]], col);
  }
  // beam at floor line
  wd.box(T, R, -w / 2, w / 2, yF - 0.28, yF + 0.02, zz, zz + 0.08, pc, 63 ^ 32);
  // 腰檐 pent roof
  {
    const pe = 0.75, y0 = yF + 0.32, y1 = yF - 0.05;
    const mini = { ...h, zE: pe, ridgeY: y0, eaveY: y1, lod: lod };
    const T2 = (x, y, z) => T(x, y, zz + z);
    const f = (t) => t, fp = () => 1;
    if (lod === 0 && h.visF) tileSlope(G.tile, mini, T2, R, 1, -w / 2, w / 2, f, fp, y0 - y1, r);
    else flatSlope(G.far, mini, T2, R, 1, -w / 2, w / 2, f, y0 - y1, 1);
    // flashing strip against the upper wall
    wd.box(T, R, -w / 2, w / 2, y0 - 0.03, y0 + 0.08, zz, zz + 0.06, [0.2, 0.2, 0.2], 63 ^ 32);
  }
  // r3: upper floor = white lime wall with DISCRETE 槛窗 / 和合窗 units (not a continuous paper band): corner posts
  // only, one window unit per two bays on a 裙板 panel + 窗台 sill
  for (const x of [-w / 2 + 0.07, w / 2 - 0.07]) wd.box(T, R, x - 0.07, x + 0.07, yF, he, zz, zz + 0.06, pc, 63 ^ 32);
  wd.box(T, R, -w / 2, w / 2, he - 0.2, he, zz, zz + 0.07, pc, 63 ^ 32);           // 檐枋 under the eave
  const nU = Math.max(1, Math.round(w / 3.6));
  for (let i = 0; i < nU; i++) {
    const xc = -w / 2 + w * (i + 0.5) / nU + (r() - 0.5) * 0.3;
    const leaves = w / nU > 3.0 && r() < 0.5 ? 4 : r() < 0.6 ? 3 : 2;
    kanchuang(G, h, T, R, r, xc, yF + 0.72, zz + 0.0, 1, leaves * (0.38 + r() * 0.06), Math.min(1.05, he - yF - 1.05), true);
  }
  void g; void panel;
}

/** r3: a Jiangnan 槛窗 / 和合窗 unit: 2-4 lattice leaves (步步锦 / 冰裂 / 直棂 cells, per-house pattern) in a dark
 *  chestnut frame on a 窗台 sill, a 裙板 panel below (front units), ~40 % of the leaves closed by board shutters. */
function kanchuang(G, h, T, R, r, xc, yS, zz, sz, uw, hh, skirt) {
  const lod = h.lod, wd = G.wood, g = G.glow;
  const fc = [0.24, 0.17, 0.14], sh = [0.36, 0.28, 0.23];
  const leaves = Math.max(2, Math.round(uw / 0.4)), lw = uw / leaves;
  const pat = [0, 1, 3, 0, 1][h.seed % 5];                      // atlas cell: 步步锦, 冰裂纹, 直棂
  const off = sz * 0.03, faces = 63 ^ (sz > 0 ? 32 : 16);
  const fz0 = Math.min(zz, zz + sz * 0.06), fz1 = Math.max(zz, zz + sz * 0.06);
  const xl = xc - uw / 2, y0 = yS, y1 = yS + hh;
  const shutAll = r() < 0.15;
  for (let k = 0; k < leaves; k++) {
    const a = xl + lw * k, b = a + lw;
    const closed = shutAll || r() < 0.3;
    if (closed && lod < 2) {
      // 窗板 board shutter: planks, proud of the frame
      const q = [T(a, y0, zz + sz * 0.045), T(b, y0, zz + sz * 0.045), T(b, y1, zz + sz * 0.045), T(a, y1, zz + sz * 0.045)];
      const uv = [[a * 1.7, y0], [b * 1.7, y0], [b * 1.7, y1], [a * 1.7, y1]];
      if (sz > 0) wd.fquad(q[0], q[1], q[2], q[3], uv, sh); else wd.fquad(q[1], q[0], q[3], q[2], uv, sh);
    } else {
      const lit = r() < (lod === 0 ? 0.3 : 0.2);
      const cU = pat * 0.25, u0 = cU + 0.25 * 0.28, u1 = cU + 0.25 * 0.72;
      const col = lit ? [1, 1, 0.32] : [0.42, 0.4, 0.38];
      const q = [T(a, y0, zz + off), T(b, y0, zz + off), T(b, y1, zz + off), T(a, y1, zz + off)];
      const uv = [[u0, 0.5], [u1, 0.5], [u1, 1], [u0, 1]];
      if (sz > 0) g.fquad(q[0], q[1], q[2], q[3], uv, col); else g.fquad(q[1], q[0], q[3], q[2], [uv[1], uv[0], uv[3], uv[2]], col);
    }
    if (lod < 2 && k > 0) wd.box(T, R, a - 0.025, a + 0.025, y0, y1, fz0, fz1, fc, faces);        // 边梃 between leaves
  }
  if (lod === 2) return;
  const t = 0.06;
  wd.box(T, R, xl - t, xl + uw + t, y1, y1 + t, fz0, fz1, fc, faces);                               // 上槛
  wd.box(T, R, xl - t, xl, y0, y1, fz0, fz1, fc, faces); wd.box(T, R, xl + uw, xl + uw + t, y0, y1, fz0, fz1, fc, faces);
  // 窗台 sill board (projecting)
  wd.box(T, R, xl - t - 0.06, xl + uw + t + 0.06, y0 - 0.06, y0, Math.min(zz, zz + sz * 0.14), Math.max(zz, zz + sz * 0.14), fc, 63);
  if (skirt) {
    // 裙板 panel below with a mid rail
    const ya = y0 - 0.66, yb = y0 - 0.06;
    const q = [T(xl, ya, zz + sz * 0.02), T(xl + uw, ya, zz + sz * 0.02), T(xl + uw, yb, zz + sz * 0.02), T(xl, yb, zz + sz * 0.02)];
    const uv = [[xl * 1.7, ya], [(xl + uw) * 1.7, ya], [(xl + uw) * 1.7, yb], [xl * 1.7, yb]];
    if (sz > 0) wd.fquad(q[0], q[1], q[2], q[3], uv, sh); else wd.fquad(q[1], q[0], q[3], q[2], uv, sh);
    wd.box(T, R, xl - t, xl, ya, yb, fz0, fz1, fc, faces); wd.box(T, R, xl + uw, xl + uw + t, ya, yb, fz0, fz1, fc, faces);
    wd.box(T, R, xl, xl + uw, ya + 0.27, ya + 0.33, fz0, fz1, fc, faces);
  }
}

// --------------------------------------------------------------------------------- yard trees (r3)
const ICO = {};
const icoPos = (det) => (ICO[det] ||= new THREE.IcosahedronGeometry(1, det).getAttribute('position').array);
/** a broadleaf yard tree (camphor 香樟 / elm 榔榆 / osmanthus 桂): trunk + 4-7 lumpy crown masses, colour on the
 *  exterior-wood material (vertex colour x silvered-wood albedo ≈ dark wet green), fake self-occlusion baked in. */
function yardTree(acc, t) {
  const r = rng(t.seed);
  const H = t.H, R = t.R;
  const lean = (r() - 0.5) * 0.12;
  const T = (x, y, z) => [t.x + x + lean * y, y, t.z + z];
  const tw = 0.1 + R * 0.035;
  acc.box(T, null, -tw, tw, 0, H - R * 1.05, -tw * 0.9, tw * 0.9, [0.42, 0.36, 0.33], 1 | 2 | 16 | 32);
  // two main limbs into the crown
  for (const s of [-1, 1]) acc.box((x, y, z) => T(x + s * (y - (H - R * 1.6)) * 0.35, y, z), null, -tw * 0.6, tw * 0.6, H - R * 1.6, H - R * 0.7, -tw * 0.5, tw * 0.5, [0.4, 0.34, 0.31], 1 | 2 | 16 | 32);
  const k = t.kind;
  // r3b: darker, less saturated (they sit 15-40 m away in drizzle), and a broken silhouette: a smaller core + 7-12
  // leaf-cluster lumps with higher-frequency relief (they read as smooth green boulders over the coping before)
  const base = (k < 0.4 ? [0.34, 0.7, 0.32] : k < 0.75 ? [0.27, 0.54, 0.3] : [0.25, 0.5, 0.34]).map((v) => v * 0.85);
  const lumps = [[0, H - R * 0.95, 0, R * 0.78]];
  const nl = 7 + Math.floor(r() * 6);
  for (let i = 0; i < nl; i++) {
    const a = r() * Math.PI * 2, e = (r() - 0.3) * 1.2, rr = R * (0.32 + 0.24 * r());
    const d = 0.62 + 0.2 * r();
    lumps.push([Math.cos(a) * Math.cos(e) * R * d, H - R * 0.95 + Math.sin(e) * R * 0.55, Math.sin(a) * Math.cos(e) * R * d, rr]);
  }
  const pos = icoPos(t.near < 24 ? 3 : 2);
  const ph = [r() * 6.3, r() * 6.3, r() * 6.3, r() * 6.3];
  const yTop = H, yBot = H - R * 1.9;
  for (const [lx, ly, lz, lr] of lumps) {
    const lk = 0.82 + 0.36 * r();
    const ids = [];
    for (let i = 0; i < pos.length; i += 3) {
      const dx = pos[i], dy = pos[i + 1], dz = pos[i + 2];
      const hf = Math.sin(13.1 * dx + 7.7 * dy + ph[1]) * Math.sin(11.3 * dz - 5.9 * dx + ph[2]) * Math.sin(9.1 * dy + 12.7 * dz + ph[3]);
      const bump = 1 + 0.13 * Math.sin(3.3 * dx + ph[0]) * Math.sin(2.9 * dz + ph[1]) + 0.09 * Math.sin(5.7 * dy + 4.1 * dx + ph[2]) + 0.05 * Math.sin(9.3 * dz - 7.1 * dy + ph[3]) + 0.11 * hf;
      const sq = dy < 0 ? 0.62 : 1.0;                                   // flatter undersides
      const x = lx + dx * lr * bump, y = ly + dy * lr * bump * sq, z = lz + dz * lr * bump;
      const hgt = Math.min(1, Math.max(0, (y - yBot) / (yTop - yBot)));
      const sh = (0.42 + 0.58 * Math.min(1, Math.max(0, (dy + 0.55) / 1.25))) * (0.62 + 0.38 * hgt) * lk * (0.8 + 0.35 * Math.max(-0.5, hf));   // clusters lit, gaps dark
      const p = T(x, y, z);
      ids.push(acc.v(p[0], p[1], p[2], dx, dy, dz, p[0] * 0.37, p[1] * 0.37, [base[0] * sh, base[1] * sh, base[2] * sh]));
    }
    for (let i = 0; i < ids.length; i += 3) acc.tri(ids[i], ids[i + 1], ids[i + 2]);
  }
}

// --------------------------------------------------------------------------------- lane (compound) walls
function laneWall(G, w) {
  const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
  const yaw = Math.atan2(-w.d[1], w.d[0]);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const cx = (w.a[0] + w.b[0]) / 2, cz = (w.a[1] + w.b[1]) / 2;
  const T = (x, y, z) => [cx + x * c + z * s, y, cz - x * s + z * c];
  const R = (nx, ny, nz) => [nx * c + nz * s, ny, -nx * s + nz * c];
  const h = { lod: 0, tint: 0.8, warm: 0.02, age: 0.6 };
  const k = 0.72 + 0.16 * ((cx * 7.31 + cz * 3.17) % 1 + 1) % 1;
  const W = G.wall, half = L / 2, th = 0.15;
  const col = (y) => [k * 1.02, k, y > w.h - 1.6 ? 0.75 : y < 0.6 ? 0.1 : 0.15];
  const ys = [0, 0.45, w.h - 1.6, w.h - 0.32];
  // two long faces in bands (streak factor ramps under the coping) + ends
  for (const sz of [1, -1]) {
    for (let i = 0; i < ys.length - 1; i++) {
      const ya = ys[i], yb = ys[i + 1];
      const xa = sz > 0 ? -half : half, xb = -xa;
      const n = R(0, 0, sz);
      const u0 = sz > 0 ? cx - half : cx + half, u1 = sz > 0 ? cx + half : cx - half;
      const ia = W.v(...T(xa, ya, sz * th), ...n, u0, ya, col(ya)), ib = W.v(...T(xb, ya, sz * th), ...n, u1, ya, col(ya));
      const ic = W.v(...T(xb, yb, sz * th), ...n, u1, yb, col(yb)), id = W.v(...T(xa, yb, sz * th), ...n, u0, yb, col(yb));
      W.quadIdx(ia, ib, ic, id);
    }
  }
  W.box(T, R, -half, half, -0.2, 0.45, -th - 0.025, th + 0.025, [0.3, 0.3, 0.0], 1 | 2 | 16 | 32);
  W.box(T, R, -half, half, w.h - 0.32, w.h - 0.2, -th - 0.05, th + 0.05, [0.24, 0.24, 0.0], 63);
  for (const sx of [-1, 1]) W.box(T, R, sx * half - 0.001, sx * half + 0.001, 0, w.h - 0.32, -th, th, col(2), sx > 0 ? 1 : 2);
  coping(G, h, [T(-half - 0.05, w.h - 0.2, 0), T(half + 0.05, w.h - 0.2, 0)], R(0, 0, 1), th);
  if (w.gate > 0) { // 墙门: dark plank door with a small tiled hood on both sides
    const gx = -half + L * w.gate, gw = 0.65;
    for (const sz of [1, -1]) {
      const q = [T(gx - gw, 0.05, sz * (th + 0.01)), T(gx + gw, 0.05, sz * (th + 0.01)), T(gx + gw, 2.35, sz * (th + 0.01)), T(gx - gw, 2.35, sz * (th + 0.01))];
      if (sz > 0) G.wood.fquad(q[0], q[1], q[2], q[3], null, [0.3, 0.26, 0.24]); else G.wood.fquad(q[1], q[0], q[3], q[2], null, [0.3, 0.26, 0.24]);
      W.box(T, R, gx - gw - 0.14, gx + gw + 0.14, 2.35, 2.55, sz > 0 ? th : -th - 0.06, sz > 0 ? th + 0.06 : -th, [0.45, 0.45, 0.0], 63);
      const line = [T(gx - gw - 0.35, 2.82, sz * (th + 0.1)), T(gx + gw + 0.35, 2.82, sz * (th + 0.1))];
      W.box(T, R, gx - gw - 0.3, gx + gw + 0.3, 2.55, 2.75, sz > 0 ? th : -th - 0.2, sz > 0 ? th + 0.2 : -th, C_DARK, 63);
      coping(G, h, line, R(0, 0, sz), 0.04);
    }
  }
}
