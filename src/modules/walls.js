// Garden walls 粉墙, 云墙, 月洞门, 漏窗, garden door with 砖细门罩, 听松半亭, and borrowed scenery 借景
export const meta = { name: 'walls', label: '粉墙漏窗', order: 30 };

import { smoothstep } from '../core/util.js';
import { Buckets } from './walls/geo.js';
import { makeMaterials, CRACK_U } from './walls/materials.js';
import { buildRuns } from './walls/runs.js';
import { buildOpenings } from './walls/openings.js';
import { buildPavilion } from './walls/pavilion.js';
import { buildBorrowed } from './walls/borrowed.js';
import { loadGeoPack, freeAfterUpload } from '../core/baked.js';
import { buildLantern, buildBracket, buildStoneLantern } from './walls/lantern.js';

/** Ridge-top height functions (world). */
function bump(x, a, b, c, d, h) {
  const up = smoothstep(a, b, x), dn = 1 - smoothstep(c, d, x);
  // softer, rounder shoulders than smoothstep alone (观音兜-like)
  const s = (t) => Math.sin(t * Math.PI / 2) ** 1.6;
  return h * s(up) * s(dn);
}

/** r3b de-perfection: the coping line of an old lime-and-brick wall is never ruler-straight — slow settlement waves
 *  (+-2 cm over 3-9 m), six local sags of 1.5-2.6 cm, and none near the attached 半亭 / door hood, whose fixed joints
 *  hold the wall top. Deterministic in (x, z). */
function settle(x, z, PV, door) {
  const t = x * 0.83 + z * 1.13;
  let h = 0.011 * Math.sin(t * 0.71 + 1.3) + 0.0065 * Math.sin(t * 1.63 + 0.4) + 0.003 * Math.sin(t * 3.7 + 2.1);
  for (const [c, w, a] of [[-31.0, 1.4, 0.024], [6.5, 1.1, 0.018], [38.0, 1.7, 0.026], [-7.0, 0.9, 0.015], [22.0, 1.2, 0.02], [-18.0, 1.0, 0.016]]) h -= a * Math.exp(-(((t - c) / w) ** 2));
  const pvd = Math.hypot(x - (PV.minX + PV.maxX) / 2, (z - (PV.minZ + PV.maxZ) / 2) * 1.5);
  const dd = Math.hypot(x - door.center[0], z - door.center[1]);
  return h * smoothstep(2.6, 4.2, pvd) * smoothstep(1.6, 2.8, dd);
}

export function wallDefs(layout) {
  const W = layout.WALLS, PV = layout.WALL_PAVILION, door = W.southDoor;
  const pvc = (PV.minX + PV.maxX) / 2;
  const boundaryH = (x, z) => {
    let h = W.height;
    if (Math.abs(z - W.boundary[0][1]) < 0.6) h += bump(x, pvc - 2.75, pvc - 1.25, pvc + 1.25, pvc + 2.75, 1.2);
    if (Math.abs(z - door.center[1]) < 0.6) h += bump(x, door.center[0] - 1.95, door.center[0] - 1.05, door.center[0] + 1.05, door.center[0] + 1.95, 0.62);
    return h;
  };
  const wz = W.inner.waveZ;
  const innerH = (x, z) => {
    let h = W.inner.height;
    if (Math.abs(x - W.inner.path[0][0]) < 0.3 && z > wz[0] - 0.5 && z < wz[1] + 0.5) {
      const env = smoothstep(wz[0], wz[0] + 1.4, z) * (1 - smoothstep(wz[1] - 1.4, wz[1], z));
      const L = wz[1] - wz[0], ph = (z - wz[0]) / L;
      const crest = 0.5 - 0.5 * Math.cos(ph * Math.PI * 2 * 3);       // three billows
      const amp = 0.56 + 0.1 * Math.sin(ph * Math.PI * 2 + 0.6);
      h += env * amp * Math.pow(crest, 0.85);
    }
    return h;
  };
  // H0 = designed profile (used to find where the top curves), H = as built (with settlement)
  const sk = (H0) => (x, z) => H0(x, z) + settle(x, z, PV, door);
  return [
    { id: 'boundary', pts: W.boundary, closed: true, H: sk(boundaryH), H0: boundaryH },
    { id: 'inner', pts: W.inner.path, closed: false, H: sk(innerH), H0: innerH, skipStart: 0.3, skipEnd: 0.3 },
  ];
}

/** Opening outlines in segment coordinates. */
export function openingDefs(layout, runs) {
  const W = layout.WALLS, gh = layout.groundHeight;
  const locate = (runId, x, z) => {
    const run = runs.find((r) => r.id === runId); const pts = run.pts; const n = pts.length; const nseg = run.closed ? n : n - 1;
    let best = null;
    for (let i = 0; i < nseg; i++) {
      const A = pts[i], B = pts[(i + 1) % n]; const dx = B[0] - A[0], dz = B[1] - A[1], len = Math.hypot(dx, dz);
      const d = [dx / len, dz / len]; const s = (x - A[0]) * d[0] + (z - A[1]) * d[1];
      const off = Math.abs((x - A[0]) * -d[1] + (z - A[1]) * d[0]);
      if (s >= -0.01 && s <= len + 0.01 && (!best || off < best.off)) best = { seg: i, s, off, d, n: [-d[1], d[0]], A, len };
    }
    return best;
  };
  const list = [];
  // 月洞门
  {
    const mg = W.inner.moonGate, L = locate('inner', mg.center[0], mg.center[1]);
    const g = gh(mg.center[0] + 1, mg.center[1]), R = mg.diameter / 2, cy = g + 1.0, yT = g + 0.065;   // r3: low worn sill
    const th0 = Math.asin((yT - cy) / R), th1 = Math.PI - th0, outline = [];
    for (let k = 0; k <= 56; k++) { const t = th0 + (th1 - th0) * k / 56; outline.push([L.s + R * Math.cos(t), cy + R * Math.sin(t)]); }
    // r5: the 勒脚 plinth stops at the OUTER edge of the 砖细 ring (R + 0.175): cut to the opening, the ring's outer
    // mould poked through the brick plinth face as two thin curved blades on both sides of the threshold
    const Ro = R + 0.175, t0o = Math.asin(Math.max(-1, (yT - cy) / Ro)), plinthOutline = [];
    for (let k = 0; k <= 56; k++) { const t = t0o + (Math.PI - 2 * t0o) * k / 56; plinthOutline.push([L.s + Ro * Math.cos(t), cy + Ro * Math.sin(t)]); }
    list.push({ id: 'moonGate', run: 'inner', seg: L.seg, kind: 'notch', outline, plinthOutline, loc: L, R, cy, yT, g, sc: L.s, passable: [L.s - 0.72, L.s + 0.72, cy + 1.02] });
  }
  // 漏窗
  const shapes = ['square', 'round', 'square', 'square', 'square', 'octagon', 'hexagon'];
  const patterns = ['icecrack', 'sunflower', 'wanzi', 'haitang', 'fishscale', 'taofang', 'taoqian'];
  const wins = [...W.inner.latticeWindows.map((p) => ['inner', p]), ...W.eastLatticeWindows.map((p) => ['boundary', p])];
  wins.forEach(([runId, p], i) => {
    const L = locate(runId, p[0], p[1]);
    const g = gh(p[0] + L.n[0] * 0.8, p[1] + L.n[1] * 0.8);
    const cy = g + 1.7, shape = shapes[i];
    let outline = [];
    if (shape === 'square') { const h = 0.5; outline = [[L.s - h, cy - h], [L.s + h, cy - h], [L.s + h, cy + h], [L.s - h, cy + h]]; }
    else if (shape === 'round') { const R = 0.53; for (let k = 0; k < 48; k++) { const t = k / 48 * Math.PI * 2; outline.push([L.s + R * Math.cos(t), cy + R * Math.sin(t)]); } }
    else { const N = shape === 'octagon' ? 8 : 6, R = shape === 'octagon' ? 0.55 : 0.56; const rot = shape === 'octagon' ? Math.PI / 8 : 0; for (let k = 0; k < N; k++) { const t = rot + k / N * Math.PI * 2; outline.push([L.s + R * Math.cos(t), cy + R * Math.sin(t)]); } }
    list.push({ id: 'win' + i, run: runId, seg: L.seg, kind: 'hole', outline, loc: L, cy, g, sc: L.s, shape, pattern: patterns[i] });
  });
  // south garden door (opening = stone frame outer extents)
  {
    const D = W.southDoor, L = locate('boundary', D.center[0], D.center[1]);
    const g = gh(D.center[0], D.center[1] - 0.8);
    const hw = D.width / 2 + 0.17, top = g + D.height + 0.2;
    const outline = [[L.s - hw, g], [L.s + hw, g], [L.s + hw, top], [L.s - hw, top]];
    list.push({ id: 'door', run: 'boundary', seg: L.seg, kind: 'notch', outline, loc: L, g, sc: L.s });
  }
  return list;
}

export async function build(ctx, root) {
  const { layout } = ctx;
  const t0 = performance.now();
  // r5 (core 11.9): keep every synchronous stretch of the build short (a cold load of the share package hung Chrome):
  // one main-thread task per step
  const Y = typeof ctx.yield === 'function' ? () => ctx.yield() : async () => {};
  const { M } = await makeMaterials(ctx);
  await Y();
  const tMat = performance.now();
  const T = { mat: Math.round(tMat - t0) };
  const lap = (k) => { T[k] = Math.round(performance.now() - (T._l || tMat)); T._l = performance.now(); };
  const B = new Buckets(['plaster', 'tileV', 'woodExt', 'lattice']);
  const runs = wallDefs(layout);
  const openings = openingDefs(layout, runs);
  // grime streak sources under the 漏窗 sills (plaster shader uniform array)
  let di = 0;
  for (const o of openings) {
    if (!o.id.startsWith('win') || di >= 8) continue;
    const ymin = Math.min(...o.outline.map((q) => q[1]));
    const x = o.loc.A[0] + o.loc.d[0] * o.sc, z = o.loc.A[1] + o.loc.d[1] * o.sc;
    M.drips.value[di++].set(x, z, ymin - 0.09, 0.62);
  }
  // r5 (art#14 / detail#25): crack origins at the opening corners (stress concentrates where the lime render meets a
  // rigid 砖细 surround): 1-2 corners per 漏窗 (diagonal, up from the head, down from the sill), the moon-gate haunch,
  // both head corners of the garden door surround
  {
    const rr = ctx.rand(5151), CO = [];
    const push = (L, s, y, sx, up, len) => {
      if (CO.length >= 16) return;
      const sA = Math.abs(L.d[0]) > Math.abs(L.d[1]) ? Math.sign(L.d[0]) : Math.sign(L.d[1]);
      CO.push([L.A[0] + L.d[0] * s, L.A[1] + L.d[1] * s, y, (sx * sA > 0 ? 1 : 0) + (up ? 2 : 0) + 8 * Math.round(len * 100)]);
    };
    for (const o of openings) {
      if (o.id.startsWith('win')) {
        const sq = o.shape === 'square', e = 0.125;
        const xs = o.outline.map((q) => q[0] - o.sc), ys = o.outline.map((q) => q[1] - o.cy);
        const hw = (sq ? Math.max(...xs) : Math.max(...xs) * 0.72) + e * (sq ? 1 : 0.75), hh = (sq ? Math.max(...ys) : Math.max(...ys) * 0.72) + e * (sq ? 1 : 0.75);
        const n = rr() < 0.45 ? 2 : 1;
        for (let k = 0; k < n; k++) { const sx = rr() < 0.5 ? 1 : -1, up = rr() < 0.6; push(o.loc, o.sc + sx * hw, o.cy + (up ? hh : -hh), sx, up, 0.28 + 0.4 * rr()); }
      } else if (o.id === 'moonGate') {
        const Ro = o.R + 0.175, a = 0.62 + 0.2 * rr(), sx = rr() < 0.5 ? 1 : -1;
        push(o.loc, o.sc + sx * Ro * Math.cos(a), o.cy + Ro * Math.sin(a), sx, true, 0.55 + 0.25 * rr());
      } else if (o.id === 'door') {
        const xs = o.outline.map((q) => q[0] - o.sc), top = Math.max(...o.outline.map((q) => q[1])), hw = Math.max(...xs);
        for (const sx of [1, -1]) if (rr() < 0.75) push(o.loc, o.sc + sx * hw, top, sx, true, 0.3 + 0.25 * rr());
      }
    }
    // where the 云墙 abuts the boundary wall (T-junction: differential settlement) a vertical crack rises from the plinth
    { const ip = layout.WALLS.inner.path, a = ip[0], b = ip[1], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const s = 0.55 + 0.3 * rr(); CO.push([a[0] + (b[0] - a[0]) / d * s, a[1] + (b[1] - a[1]) / d * s, 0.5, 4 + 8 * Math.round((0.9 + 0.5 * rr()) * 100)]); }
    CO.forEach((c, i) => { if (i < 16) CRACK_U.value[i].set(c[0], c[1], c[2], c[3]); });
    if (ctx.registry?.walls) ctx.registry.walls.cracks = CO;
  }
  // r5 (arch#16): moon-gate threshold for the brick crease dirt / scuff term
  { const g = openings.find((q) => q.id === 'moonGate'); if (g) M.gateU.value.set(g.loc.A[0] + g.loc.d[0] * g.sc, g.loc.A[1] + g.loc.d[1] * g.sc, g.yT, g.R + 0.15); }
  const wGeo = ctx.params?.get('nobake') === '1' ? null : await loadGeoPack('./baked/geo/walls.bin.gz');
  if (wGeo) {
    const { THREE } = ctx;
    const tW0 = performance.now();
    const matMap = {
      plaster: M.plaster, lattice: M.lattice, plinth: M.plinth, dressed: M.dressed, corbel: M.corbel,
      tileV: M.tileV, tileFar: M.tileFar, granite: M.granite, bluestone: M.bluestone, signs: M.signs,
      woodFrame: M.woodFrame, woodExt: M.woodExt, floor: M.floor, wangzhuan: M.wangzhuan, glow: M.glow,
    };
    for (const item of (wGeo.meta.main || [])) {
      const g = wGeo.geos[item.name]; const mt = matMap[item.key];
      if (!g || !mt) continue;
      if (ctx.quality?.zeroLossOpt) freeAfterUpload(g);
      const m = new THREE.Mesh(g, mt); m.name = item.name; root.add(m);
      if (item.key === 'tileV') ctx.tag(m, { noCastShadow: true, ...(ctx.quality?.pondReflLean ? { noReflect: true } : {}) });
    }
    for (const item of (wGeo.meta.borrowed || [])) {
      const g = wGeo.geos[item.name]; const mt = matMap[item.mkey];
      if (!g || !mt) continue;
      if (ctx.quality?.zeroLossOpt) freeAfterUpload(g);
      const m = new THREE.Mesh(g, mt); m.name = item.name; m.matrixAutoUpdate = false; m.updateMatrix();
      root.add(m);
      ctx.tag(m, { noCastShadow: true, noPointShadow: true, noRainOcc: true, noAO: true, ...(item.isPagoda ? {} : { noReflect: true }) });
    }
    for (let i = 0; i < (wGeo.meta.walkCount || 0); i++) {
      if (wGeo.geos['walk_' + i]) ctx.collision.addWalkable(new THREE.Mesh(wGeo.geos['walk_' + i]));
    }
    for (let i = 0; i < (wGeo.meta.obstCount || 0); i++) {
      if (wGeo.geos['obst_' + i]) ctx.collision.addObstacle(new THREE.Mesh(wGeo.geos['obst_' + i]));
    }
    for (const b of (wGeo.meta.boxes || [])) ctx.collision.addBox(b[0], b[1]);
    for (const c of (wGeo.meta.cylinders || [])) ctx.collision.addCylinder(c[0], c[1], c[2], c[3], c[4]);
    for (const e of (wGeo.meta.eaves || [])) {
      ctx.addEaveLine(e.pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), e.opts);
    }
    // Live lanterns & door hand-wear zones (<10ms)
    const warm = 0xffa45a;
    const WP = layout.WALL_PAVILION;
    const pcx = (WP.minX + WP.maxX) / 2, pcz = (WP.minZ + WP.maxZ) / 2;
    buildLantern(ctx, root, M, { name: 'walls_lantern_pine', hang: [pcx, 3.05, pcz], drop: 0.45, R: 0.15, H: 0.34, glow: 0.75,
      light: { color: warm, intensity: 2.6, distance: 6, decay: 2, flicker: 0.18, name: 'tingsong_lantern' } });
    for (const o of openings) {
      if (o.id === 'moonGate') {
        const s = o.sc - 1.78, off = -0.19, L = o.loc;
        const w0 = [L.A[0] + L.d[0] * s + L.n[0] * off, L.A[1] + L.d[1] * s + L.n[1] * off];
        const hook = [w0[0] - L.n[0] * 0.56, o.g + 2.78, w0[1] - L.n[1] * 0.56];
        buildLantern(ctx, root, M, { name: 'walls_lantern_moongate', hang: hook, drop: 0.16, R: 0.13, H: 0.3, phase: 1.7, glow: 0.42,
          light: { color: warm, intensity: 0.9, distance: 4.5, decay: 2, flicker: 0.16, castShadow: false, sourceRadius: 0.13, name: 'moongate_lantern' } });
      } else if (o.id === 'door') {
        const s = o.sc + 1.95, off = 0.19, L = o.loc;
        const w0 = [L.A[0] + L.d[0] * s + L.n[0] * off, L.A[1] + L.d[1] * s + L.n[1] * off];
        const hook = [w0[0] + L.n[0] * 0.54, o.g + 2.62, w0[1] + L.n[1] * 0.54];
        buildLantern(ctx, root, M, { name: 'walls_lantern_door', hang: hook, drop: 0.14, R: 0.12, H: 0.28, phase: 3.1, glow: 0.42,
          light: { color: warm, intensity: 0.85, distance: 4.2, decay: 2, flicker: 0.16, sourceRadius: 0.12, name: 'gardendoor_lantern' } });
        if (!ctx.params.has('wallsNoHands')) {
          const P = (ss, y, of) => [L.A[0] + L.d[0] * ss + L.n[0] * of, y, L.A[1] + L.d[1] * ss + L.n[1] * of];
          M.woodExt.userData.handZones = [
            { c: P(o.sc - 0.11, o.g + 1.03, 0.16), r: 0.22, k: 1.0, tone: 0.5 },
            { c: P(o.sc + 0.11, o.g + 1.03, 0.16), r: 0.22, k: 1.0, tone: 0.5 },
            { c: P(o.sc, o.g + 1.15, 0.15), r: 0.34, k: 0.8, tone: 0.74 },
            { c: P(o.sc, o.g + 1.1, -0.12), r: 0.34, k: 0.8, tone: 0.74 },
          ];
        }
      }
    }
    console.log(`[walls] loaded pre-baked static geo (${(wGeo.meta.main||[]).length} wall + ${(wGeo.meta.borrowed||[]).length} borrowed meshes) in ${Math.round(performance.now() - tW0)} ms`);
    return;
  }
  const res = buildRuns(ctx, B, runs, openings); lap('runs'); await Y();
  for (const ep of res.eaves) ctx.addEaveLine(ep, { rate: 0.06, source: 'walls_coping' });
  const op = await buildOpenings(ctx, B, M, openings); lap('openings');
  for (const ep of op.eaves) ctx.addEaveLine(ep, { rate: 0.7, source: 'walls_doorhood' });
  const pv = { walkables: [], eaves: [] };
  buildPavilion(ctx, B, M, pv); lap('pavilion'); await Y();
  for (const ep of pv.eaves) ctx.addEaveLine(ep, { rate: 1.0, source: 'walls_pavilion' });
  for (const w of pv.walkables) ctx.collision.addWalkable(w);
  for (const w of op.walkables) ctx.collision.addWalkable(w);

  // ---------------- lanterns: 听松半亭, by the moon gate (garden side), beside the garden door
  const warm = 0xffa45a;
  if (pv.lantern) buildLantern(ctx, root, M, { name: 'walls_lantern_pine', hang: pv.lantern.hang, drop: pv.lantern.hang[1] - pv.lantern.center[1] - 0.22, R: 0.15, H: 0.34, glow: 0.75,
    light: { color: warm, intensity: 2.6, distance: 6, decay: 2, flicker: 0.18, name: 'tingsong_lantern' } });
  // r3: low stone lantern where path 11 reaches the 半亭 step (night: warm pool on the wet paving)
  buildStoneLantern(ctx, B, root, M, 10.75, -18.95, 0.12);
  for (const o of openings) {
    if (o.id === 'moonGate') {
      const s = o.sc - 1.78, off = -0.19, L = o.loc;
      const w0 = [L.A[0] + L.d[0] * s + L.n[0] * off, L.A[1] + L.d[1] * s + L.n[1] * off];
      // r5 (art#11): a lantern, not an electric fitting — the lamp stays at the lantern centre (pivot space) but at
      // ~half the power (1.7 -> 0.9: the tight hot disc on the plaster 0.44 m behind it was its near-wall hotspot),
      // hung 6 cm further out, silk glow gain down so the ribs and the colour gradient survive the bloom
      const hook = buildBracket(B, w0, [-L.n[0], -L.n[1]], o.g + 2.78, 0.56);
      buildLantern(ctx, root, M, { name: 'walls_lantern_moongate', hang: hook, drop: 0.16, R: 0.13, H: 0.3, phase: 1.7, glow: 0.42,
        light: { color: warm, intensity: 0.9, distance: 4.5, decay: 2, flicker: 0.16, castShadow: false, sourceRadius: 0.13, name: 'moongate_lantern' } });
    } else if (o.id === 'door') {
      const s = o.sc + 1.95, off = 0.19, L = o.loc;
      const w0 = [L.A[0] + L.d[0] * s + L.n[0] * off, L.A[1] + L.d[1] * s + L.n[1] * off];
      const hook = buildBracket(B, w0, [L.n[0], L.n[1]], o.g + 2.62, 0.54);
      buildLantern(ctx, root, M, { name: 'walls_lantern_door', hang: hook, drop: 0.14, R: 0.12, H: 0.28, phase: 3.1, glow: 0.42,
        light: { color: warm, intensity: 0.85, distance: 4.2, decay: 2, flicker: 0.16, sourceRadius: 0.12, name: 'gardendoor_lantern' } });
    }
  }

  // r3b lived-in: hands polish and grease the 铺首 rings, the meeting stiles and the street-side pull of the garden door
  {
    const o = openings.find((q) => q.id === 'door');
    if (o && !ctx.params.has('wallsNoHands')) {
      const L = o.loc, P = (s, y, off) => [L.A[0] + L.d[0] * s + L.n[0] * off, y, L.A[1] + L.d[1] * s + L.n[1] * off];
      M.woodExt.userData.handZones = [
        { c: P(o.sc - 0.11, o.g + 1.03, 0.16), r: 0.22, k: 1.0, tone: 0.5 },
        { c: P(o.sc + 0.11, o.g + 1.03, 0.16), r: 0.22, k: 1.0, tone: 0.5 },
        { c: P(o.sc, o.g + 1.15, 0.15), r: 0.34, k: 0.8, tone: 0.74 },
        { c: P(o.sc, o.g + 1.1, -0.12), r: 0.34, k: 0.8, tone: 0.74 },
      ];
    }
  }
  const dbg = [];
  await Y();
  const meshes = await B.build(root, {
    plaster: M.plaster, lattice: M.lattice, plinth: M.plinth, dressed: M.dressed, corbel: M.corbel, tileV: M.tileV, granite: M.granite, bluestone: M.bluestone,
    signs: M.signs, woodFrame: M.woodFrame, woodExt: M.woodExt, floor: M.floor, wangzhuan: M.wangzhuan,
  }, { debug: dbg, mats: ctx.mats, edges: ctx.params.has('wallsNoEdges') ? null : {
    // r3b: soft / chipped arrises + crease dirt wherever a visitor gets within 0.6-2 m. Plaster faces are separate
    // soups (T-junctions at plinth / corbel / reveals): open boundaries must NOT read as convex arrises there.
    plaster: { angle: 35, boundary: false }, lattice: { angle: 30 }, dressed: { angle: 35, boundary: false }, corbel: { angle: 35, boundary: false }, granite: { angle: 35 }, bluestone: { angle: 35 },
    woodFrame: { angle: 35 }, woodExt: { angle: 35 }, floor: { angle: 35, boundary: false }, signs: { angle: 35, boundary: false },
    tileV: { angle: 40 }, plinth: { angle: 35, boundary: false },
  }, jitter: ctx.params.has('wallsNoJitter') ? null : {
    // r3b de-perfection: timber bows / leans a few mm (pavilion, brackets), benches and door warp, dressed-brick
    // frames and corbel courses waver (no vertical move: the plaster face stops at their underside), granite not dead flat
    woodFrame: { amp: 0.004, scale: 1.3, seed: 11, axes: [1, 0.25, 1] }, woodExt: { amp: 0.0025, scale: 0.6, seed: 12, axes: [1, 0.4, 1] },
    dressed: { amp: 0.0016, scale: 0.7, seed: 13, axes: [1, 0, 1] }, corbel: { amp: 0.0016, scale: 0.7, seed: 13, axes: [1, 0, 1] }, granite: { amp: 0.0014, scale: 0.3, seed: 14, axes: [1, 0.6, 1] },
    // every tile course (coping, 半亭 roof, door hood) slightly wavy: coherent, so laps stay closed
    tileV: { amp: 0.0022, scale: 0.35, seed: 15 },
  }, yield: Y }); lap('merge');
  let bstats = null;
  if (!ctx.params.has('noBorrowed')) { const bb = await buildBorrowed(ctx, root, M); bstats = bb.stats; lap('borrowed'); }
  delete T._l;
  if (ctx.params.has('wallsDebug')) console.log('[walls] timing ' + JSON.stringify(T) + ' tris ' + dbg.join(' ') + ' town ' + JSON.stringify(bstats));
  if (meshes.tileV) ctx.tag(meshes.tileV, { noCastShadow: true });
  if (ctx.params.has('wallsProg')) { let n = 0; ctx.onUpdate(() => { if (++n === 18) console.log('[walls] programs ' + JSON.stringify((ctx.renderer.info.programs || []).map((p) => p.name + '#' + p.usedTimes))); }); }
}
