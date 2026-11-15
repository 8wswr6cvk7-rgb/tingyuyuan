// 借景 borrowed scenery: the surrounding Jiangnan town (town.js) plus two pagodas —
// a 7-storey 楼阁式 timber-eaved pagoda NW of the garden (seen from the hill pavilion, west court, rear yard)
// and a slender 7-storey brick pagoda to the ESE (seen across the pond from the bridge, over the hill's shoulder).
// Clearings are left around the trees module's outer groves (read from its pure plan, if present).
import * as THREE from 'three';
import { Acc } from './fastgeo.js';
import { planTown, buildTown } from './town.js';

export const PAGODAS = [
  { id: 'north', x: -136, z: -122, storeys: 7, rb0: 4.2, style: 'timber', hk: 0.84 },
  { id: 'east', x: 157, z: 63, storeys: 7, rb0: 3.0, style: 'brick' },   // ESE: seen over the hill's shoulder from the bridge
];

export async function buildBorrowed(ctx, root, M) {
  const { layout } = ctx;
  const t0 = performance.now();
  // ---- clearings: trees module background groves (pure plan from the layout) + pagoda precinct
  const blockers = [];
  let treeN = 0;
  try {
    const tb = await import('./../trees/background.js');
    if (tb && typeof tb.planBackground === 'function') {
      for (const p of tb.planBackground(layout)) { blockers.push({ x: p.x, z: p.z, r: Math.max(2.4, 0.17 * (p.H || 10)) }); treeN++; }
    }
  } catch (e) { /* trees module absent: no clearings */ }
  for (const P of PAGODAS) blockers.push({ x: P.x, z: P.z, r: P.rb0 + 9 });
  const Y = typeof ctx.yield === 'function' ? () => ctx.yield() : async () => {};
  await Y();
  const plan = planTown(layout, { blockers });
  await Y();
  const town = await buildTown(ctx, root, M, plan);
  await Y();
  // ---- pagodas
  let outerH = () => 0;
  try { const g = await import('./../terrain/ground.js'); if (typeof g.outerHeight === 'function') outerH = g.outerHeight; } catch (e) { /* flat */ }
  const pw = new Acc(true), pd = new Acc(true);
  for (const P of PAGODAS) {
    let gy = 0; for (const [dx, dz] of [[0, 0], [5, 0], [-5, 0], [0, 5], [0, -5]]) gy = Math.min(gy === 0 ? 1e9 : gy, outerH(P.x + dx, P.z + dz));
    if (!Number.isFinite(gy) || gy > 1e8) gy = 0;
    pagoda(pw, pd, P.x, gy - 0.4, P.z, P);
  }
  const meshes = [...town.meshes];
  for (const [acc, mat, name] of [[pw, M.plaster, 'pagoda_body'], [pd, M.woodExt, 'pagoda_wood']]) {
    if (!acc.ni) continue;
    const m = new THREE.Mesh(acc.geometry(), mat); m.name = 'walls_' + name; root.add(m);
    ctx.tag(m, { noCastShadow: true, noPointShadow: true, noRainOcc: true, noAO: true }); meshes.push(m);
  }
  return { meshes, plan, stats: { ...town.stats, houses: plan.houses.length, pockets: plan.pockets.length, treeClearings: treeN, ms: Math.round(performance.now() - t0) } };
}

// ------------------------------------------------------------------------------------------- pagoda
const A8 = (k) => (k + 0.5) / 8 * Math.PI * 2;
function boxY(acc, w, h, d, x, y, z, yaw, col) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const T = (lx, ly, lz) => [x + lx * c + lz * s, y + ly, z - lx * s + lz * c];
  acc.box(T, null, -w / 2, w / 2, -h / 2, h / 2, -d / 2, d / 2, col);
}
function ring(acc, cx, cz, r0, r1, y0, y1, col) {
  for (let k = 0; k < 8; k++) {
    const a0 = A8(k), a1 = A8(k + 1);
    const p00 = [cx + r0 * Math.cos(a0), y0, cz + r0 * Math.sin(a0)], p01 = [cx + r0 * Math.cos(a1), y0, cz + r0 * Math.sin(a1)];
    const p10 = [cx + r1 * Math.cos(a0), y1, cz + r1 * Math.sin(a0)], p11 = [cx + r1 * Math.cos(a1), y1, cz + r1 * Math.sin(a1)];
    acc.fquad(p00, p10, p11, p01, [[0, y0], [0, y1], [1, y1], [1, y0]], col);
  }
}
function disc(acc, cx, cz, r, y, col, down = false) {
  for (let k = 0; k < 8; k++) {
    const a = [cx + r * Math.cos(A8(k)), y, cz + r * Math.sin(A8(k))], b = [cx + r * Math.cos(A8(k + 1)), y, cz + r * Math.sin(A8(k + 1))];
    if (down) acc.ftri([cx, y, cz], a, b, null, col); else acc.ftri([cx, y, cz], b, a, null, col);
  }
}
/** octagonal eave ring: inner edge r0 at y0+rise down to the outer edge r1 at y0 with upturned corners */
function eaveRing(top, under, cx, cz, r0, r1, y0, rise, lift, colTop, colUnder, nr = 1) {
  const NS = 6;
  const ringPts = (rad, yy, liftK, ext) => {
    const pts = [];
    for (let k = 0; k < 8; k++) for (let j = 0; j < NS; j++) {
      const t = j / NS, a0 = A8(k), a1 = A8(k + 1);
      const q = Math.abs(2 * t - 1), corner = Math.pow(q, 2.4);
      const rr = rad * (1 + ext * corner);
      pts.push([cx + rr * (Math.cos(a0) + (Math.cos(a1) - Math.cos(a0)) * t), yy + liftK * corner, cz + rr * (Math.sin(a0) + (Math.sin(a1) - Math.sin(a0)) * t)]);
    }
    pts.push(pts[0]);
    return pts;
  };
  const rows = [];
  for (let i = 0; i <= nr; i++) {
    const f = i / nr;
    const rad = r0 + (r1 - r0) * f, yy = y0 + rise * (1 - f) - rise * 0.18 * Math.sin(Math.PI * f) * (nr > 1 ? 1 : 0);
    rows.push(ringPts(rad, yy, lift * f * f, 0.12 * f));
  }
  for (let i = 0; i < nr; i++) for (let j = 0; j < rows[i].length - 1; j++) top.fquad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j], null, colTop);
  const outer = rows[nr], inner = rows[0];
  for (let j = 0; j < outer.length - 1; j++) {
    const a = outer[j], b = outer[j + 1];
    const a2 = [a[0], a[1] - 0.22, a[2]], b2 = [b[0], b[1] - 0.22, b[2]];
    under.fquad(a, b, b2, a2, null, colUnder);
    const ia = [inner[j][0], inner[j][1] - 0.5, inner[j][2]], ib = [inner[j + 1][0], inner[j + 1][1] - 0.5, inner[j + 1][2]];
    under.fquad(a2, b2, ib, ia, null, colUnder);
  }
}
function pagoda(body, wood, cx, y0, cz, o) {
  const brick = o.style === 'brick';
  const cBody = brick ? [0.62, 0.6, 0.35] : [0.9, 0.85, 0.25];
  const cRoof = [0.15, 0.15, 0.0], cWood = [0.5, 0.27, 0.2], cDark = [0.12, 0.1, 0.09];
  let y = y0;
  ring(body, cx, cz, o.rb0 + 3.4, o.rb0 + 2.8, y, y + 1.4, [0.5, 0.5, 0.1]); disc(body, cx, cz, o.rb0 + 2.8, y + 1.4, [0.45, 0.45, 0]); y += 1.4;
  for (let i = 0; i < o.storeys; i++) {
    const rb = o.rb0 - i * (brick ? 0.27 : 0.33), hb = ((brick ? 3.6 : 4.6) - i * (brick ? 0.22 : 0.26)) * (o.hk || 1);
    ring(body, cx, cz, rb, rb - 0.06, y, y + hb, cBody);
    for (let k = 0; k < 8; k++) {
      const am = (A8(k) + A8(k + 1)) / 2, rm = (rb - 0.03) * Math.cos(Math.PI / 8) + 0.02;
      const isDoor = k % 2 === (i % 2);
      if (!brick) {
        const a = A8(k); boxY(wood, 0.32, hb, 0.32, cx + (rb + 0.04) * Math.cos(a), y + hb / 2, cz + (rb + 0.04) * Math.sin(a), -a, cWood);
        boxY(isDoor ? wood : body, isDoor ? 1.2 : 0.9, isDoor ? 2.1 : 0.9, 0.12, cx + rm * Math.cos(am), y + (isDoor ? 1.3 : hb * 0.55), cz + rm * Math.sin(am), -am + Math.PI / 2, isDoor ? cDark : [0.3, 0.2, 0.15]);
      } else if (isDoor) boxY(body, 0.8, 1.5, 0.1, cx + rm * Math.cos(am), y + hb * 0.5, cz + rm * Math.sin(am), -am + Math.PI / 2, [0.08, 0.08, 0]);
    }
    if (brick) {
      // 叠涩 corbelled brick eave: stepped rings + short tiled slope
      ring(body, cx, cz, rb, rb + 0.25, y + hb, y + hb + 0.2, [0.55, 0.53, 0.1]);
      ring(body, cx, cz, rb + 0.25, rb + 0.45, y + hb + 0.2, y + hb + 0.35, [0.5, 0.48, 0.1]);
      eaveRing(body, body, cx, cz, rb + 0.0, rb + 0.95, y + hb + 0.35, 0.45, 0.18, cRoof, [0.4, 0.4, 0.05]);
      y += hb + 0.85;
    } else {
      ring(wood, cx, cz, rb + 0.08, rb + 0.08, y + hb - 0.45, y + hb, cWood);
      eaveRing(body, wood, cx, cz, rb + 0.05, rb + 1.75, y + hb + 0.05, 0.95, 0.62, cRoof, [0.36, 0.22, 0.17]);
      y = y + hb + 0.05 + 0.95;
      if (i < o.storeys - 1) {
        const rp = rb - 0.36 + 1.0;
        disc(wood, cx, cz, rp, y + 0.25, cWood); ring(wood, cx, cz, rp, rp, y, y + 0.25, cWood);
        ring(wood, cx, cz, rp - 0.05, rp - 0.05, y + 0.25, y + 0.95, [0.42, 0.23, 0.18]);
        y += 0.25;
      }
    }
  }
  const rTop = o.rb0 - (o.storeys - 1) * (brick ? 0.27 : 0.36);
  const rt = brick ? rTop + 0.9 : rTop + 1.9, apex = y + (brick ? 2.4 : 3.6);
  eaveRing(body, brick ? body : wood, cx, cz, 0.5, rt, y + 0.35, apex - y - 0.35, brick ? 0.3 : 0.62, cRoof, brick ? [0.4, 0.4, 0.05] : [0.36, 0.22, 0.17], 3);
  // 塔刹 finial
  const ys = apex - 0.3, metal = [0.22, 0.2, 0.05];
  ring(body, cx, cz, 0.75, 0.35, ys, ys + 0.6, metal);
  for (let k = 0; k < 7; k++) ring(body, cx, cz, 0.42 - k * 0.035, 0.42 - k * 0.035, ys + 0.8 + k * 0.42, ys + 0.92 + k * 0.42, metal);
  ring(body, cx, cz, 0.09, 0.08, ys + 0.6, ys + 4.4, metal);
  ring(body, cx, cz, 0.28, 0.12, ys + 4.4, ys + 4.9, metal);
  ring(body, cx, cz, 0.12, 0.0, ys + 4.9, ys + 5.6, metal);
}
