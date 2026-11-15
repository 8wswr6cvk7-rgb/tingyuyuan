// 臨漪榭 — 卷棚歇山 waterside pavilion. West bay on a masonry platform, east part carried over the pond on
// granite piers (wet algae band at the waterline, chamfered pier caps) and jointed 石梁 under stone floor slabs.
// Frame: 10 columns; two interior 抬梁 frames under the gables (大梁 → 金童柱 → 山界梁 → 童柱 + 荷包梁) carry
// 金桁 and the twin 顶桁 of the rolled ridge; rafters arch over the crown. 歇山 gables (山花) are set back over the
// interior frames (收山) with 博风板 on the 出际 overhang, 垂脊 over the crown, 博脊 at the 山花 foot and 戗脊 to the
// 嫩戗发戗 corners. Roof: real instanced tiles, 黄瓜环 over the crown, lanes fanning and twisting into the corners.
import {
  MB, add, sub, mul, dot, cross, len, norm, lerp3, madd, lerp, clamp, smooth, UP,
  makeFrames, sweep, rectProfile, member, roundMember, lathe, flatPoly, slab, monoCurve,
} from './kit.js';
import { Roof, settle, planOf, localOf, linePlane, buildUnderside, buildBedding, buildLanes, buildCrown, buildRafters, buildFascia, buildEaveBand, tileRidge, ridgeSweep } from './roof.js';
import { buildCorner } from './corner.js';
import { TileSet, TILE, TILE_TOP } from './tiles.js';
import { column, frieze, guaLuo, bench, benchObstacle, boxObstacle, tileFloor, curbRing, lantern, plaque, leaf, mossBand, P3, lerp2, beamPad, pegHeads } from './parts.js';

const S2 = Math.SQRT2, IS2 = Math.SQRT1_2;

export function buildWaterPavilion(ctx, root, M, rnd, B, BU, T) {
  const { THREE, layout } = ctx;
  const WP = layout.WATER_PAVILION;
  const x0 = (WP.minX + WP.maxX) / 2, z0 = (WP.minZ + WP.maxZ) / 2;   // -16.0, 4.2
  const y0 = WP.floorY;                                               // 0.35
  const WY = layout.WATER_Y;
  const D = 2.2;
  const zN = z0 - 0.85, zS = z0 + 0.85;
  const zA = z0 - 1.9, zB = z0 + 1.9;
  const colH = 2.95, yTop = y0 + colH;
  const colR = 0.105;
  // ------------------------------------------------ columns
  const cols = [[x0 - D, zA], [x0, zA], [x0 + D, zA], [x0 + D, zN], [x0 + D, zS], [x0 + D, zB], [x0, zB], [x0 - D, zB], [x0 - D, zS], [x0 - D, zN]];
  for (const c of cols) { column(B, c[0], c[1], y0, colH, rnd, { r0: colR, r1: 0.095 }); ctx.collision.addCylinder(c[0], c[1], colR + 0.02, y0, yTop); }

  // ------------------------------------------------ levels & roof profile
  const purR = 0.09, purY = yTop + 0.085, purTop = purY + purR;
  const rafH = 0.055;
  const vj = 1.15, vd = 0.3, ve0 = 3.05, dV = 0.25, Lb = 1.3;
  const yRj = purTop + rafH + 1.05 * 0.55;
  const yRd = yRj + 0.85 * 0.78;
  const crownDrop = 0.115;
  const f = monoCurve([[0, yRd + crownDrop], [vd, yRd], [vj, yRj], [D, purTop + rafH], [ve0, purTop + rafH - 0.85 * 0.47]], 0, -0.4);
  const jinY = yRj - rafH - 0.085, dingY = yRd - rafH - 0.08;
  const fang = [yTop - 0.42, yTop - 0.2], board = [yTop - 0.2, yTop - 0.09], lianji = [yTop - 0.09, yTop - 0.005];
  // r5 arch#8: settled spans, ONE curve per span shared by the members and the roof skin they carry:
  // wSag(z): the middle bay zN..zS of the long sides (檐桁, 金桁, 顶桁 between the two 抬梁 frames, ~11 mm);
  // skSag(x, sz): the two 2.2 m bays of each short side's 檐桁 (column at x0), 9-11 mm
  const NOSAG = ctx.params.has('pavnosag');
  const wSag = (z) => (NOSAG ? 0 : settle(z - zN, zS - zN, 0.011, 0.7));
  const skSag = (x, sz) => { if (NOSAG) return 0; const t = Math.abs(x - x0) / D; return t >= 1 ? 0 : (sz < 0 ? 0.011 : 0.009) * 4 * t * (1 - t); };

  // ------------------------------------------------ platform: land masonry + over-water deck on piers
  const g = B.get('granite');
  const landX = WP.landEdgeX;   // -17.2
  const plat = [[WP.minX, WP.minZ], [WP.maxX, WP.minZ], [WP.maxX, WP.maxZ], [WP.minX, WP.maxZ]];
  const curbW = 0.28;
  const inner = curbRing(B, 'granite', plat, y0, 0.08, curbW, rnd, { stoneLen: 1.3, groundY: -0.25 });
  slab(g, [[WP.minX + 0.01, WP.minZ + 0.01], [landX, WP.minZ + 0.01], [landX, WP.maxZ - 0.01], [WP.minX + 0.01, WP.maxZ - 0.01]], -0.6, y0 - 0.06, 0, { sides: true });
  // retaining face at the land edge, down into the pond (wet band at the waterline)
  // waterline weathering by height: silted below the water, a green-black algae band up to ~0.22 m above it,
  // a pale lime tide line, then damp stone fading to dry
  const algae = (k0) => (p) => {
    const y = p[1] - WY;
    if (y < -0.03) return [0.3 * k0, 0.33 * k0, 0.27 * k0];
    if (y < 0.2) { const w = 0.5 + 0.5 * Math.sin(p[0] * 9.1 + p[2] * 7.3); return [(0.24 + 0.05 * w) * k0, (0.33 + 0.05 * w) * k0, (0.2 + 0.03 * w) * k0]; }
    if (y < 0.24) { const t = smooth(0.2, 0.24, y); return [lerp(0.3, 0.96, t) * k0, lerp(0.37, 0.95, t) * k0, lerp(0.23, 0.88, t) * k0]; }
    if (y < 0.5) { const t = smooth(0.24, 0.5, y); return [lerp(0.72, 1, t) * k0, lerp(0.73, 1, t) * k0, lerp(0.7, 0.98, t) * k0]; }
    return [k0, k0, k0 * 0.98];
  };
  g.colorFn = algae(0.84);
  // retaining face at the land edge: three courses of jointed granite blocks down into the pond
  for (let c = 0; c < 4; c++) {
    const yb = -1.2 + c * 0.3, yc = yb + 0.15;
    let z = WP.minZ + 0.15;
    while (z < WP.maxZ - 0.16) {
      const L = Math.min(WP.maxZ - 0.15 - z, 0.7 + rnd() * 0.5);
      g.setTint(0.82 + rnd() * 0.14);
      member(g, [landX + 0.12 + (rnd() - 0.5) * 0.01, yc, z + 0.003], [landX + 0.12, yc, z + L - 0.003], 0.3, 0.296, { chamfer: 0.014, segs: 1 });
      z += L;
    }
  }
  g.colorFn = null;
  {
    const ug = B.get('granite');
    const beamY = 0.06, bh = 0.26, capH = 0.06;
    const pierX = [landX + 0.35, x0, x0 + D];
    const pierZ = [WP.minZ + 0.14, zN, zS, WP.maxZ - 0.14];
    // piers + caps
    for (const x of pierX) for (const z of pierZ) {
      const gh = Math.min(layout.groundHeight(x, z), WY - 0.3);
      const top = beamY - bh / 2 - capH;
      ug.setTint(0.82 + rnd() * 0.12);
      ug.colorFn = algae(1);
      member(ug, [x, gh - 0.1, z], [x, top, z], 0.3 + rnd() * 0.02, 0.3 + rnd() * 0.02, { up: [1, 0, 0], chamfer: 0.018, segs: 18 });
      ug.colorFn = null;
      ug.setTint(0.86 + rnd() * 0.1);
      slab(ug, [[x - 0.21, z - 0.21], [x + 0.21, z - 0.21], [x + 0.21, z + 0.21], [x - 0.21, z + 0.21]], top, top + capH, 0.012, { bottom: true });
      // moss on the cap arrises (damp, shaded side)
      const yc = top + capH;
      mossBand(B, [[x - 0.2, z + 0.2], [x + 0.2, z + 0.2]], () => yc - 0.004, [0, -1], rnd, { width: 0.05, density: 0.5 });
    }
    // 石梁: E-W stone beams jointed over the pier caps
    for (const z of pierZ) {
      const xs = [landX - 0.02, ...pierX.slice(1), WP.maxX - 0.1];
      for (let i = 0; i < xs.length - 1; i++) {
        const xa = i === 0 ? xs[0] : xs[i] + 0.002, xb = i === xs.length - 2 ? xs[i + 1] : xs[i + 1] - 0.002;
        ug.setTint(0.78 + rnd() * 0.14);
        ug.colorFn = (p) => { const k = 0.82 + 0.18 * smooth(beamY - bh / 2, beamY + bh / 2, p[1]); return [k * 0.96, k, k * 0.93]; };
        member(ug, [xa, beamY, z], [xb, beamY, z], 0.26, bh, { chamfer: 0.016, u0: rnd() * 3 });
        ug.colorFn = null;
      }
    }
    // floor slabs spanning N-S between the beams (undersides seen from the water / bridge)
    for (let i = 0; i < pierZ.length - 1; i++) {
      const za = pierZ[i] + 0.12, zb = pierZ[i + 1] - 0.12;
      const nS = Math.max(3, Math.round((WP.maxX - 0.1 - landX) / 0.55));
      for (let k = 0; k < nS; k++) {
        const xa = lerp(landX, WP.maxX - 0.1, k / nS) + 0.004, xb = lerp(landX, WP.maxX - 0.1, (k + 1) / nS) - 0.004;
        ug.setTint(0.62 + rnd() * 0.12);
        slab(ug, [[xa, pierZ[i] - 0.02], [xb, pierZ[i] - 0.02], [xb, pierZ[i + 1] + 0.02], [xa, pierZ[i + 1] + 0.02]], beamY + bh / 2, beamY + bh / 2 + 0.11, 0.008, { bottom: true });
        void za; void zb;
      }
    }
    // stub beams N-S along the pond-side edge (carry the curb stones)
    for (const x of [WP.maxX - 0.14]) {
      for (let i = 0; i < pierZ.length - 1; i++) {                       // jointed over each E-W beam
        ug.setTint(0.76 + rnd() * 0.12);
        ug.colorFn = (p) => { const k = 0.8 + 0.2 * smooth(beamY - bh / 2, beamY + bh / 2, p[1]); return [k * 0.96, k, k * 0.93]; };
        member(ug, [x, beamY + 0.02, pierZ[i] + (i ? 0.003 : -0.0)], [x, beamY + 0.02, pierZ[i + 1] - (i < pierZ.length - 2 ? 0.003 : 0)], 0.22, bh - 0.04, { chamfer: 0.015, u0: rnd() * 3 });
        ug.colorFn = null;
      }
    }
  }
  tileFloor(B, 'floor', inner, y0 - 0.003, 0.4, 0, rnd, { bedKey: 'granite', bedTint: 0.3 });
  // south steps (踏跺) to the path, 2 treads
  {
    const sx0 = x0 - 2.35, sx1 = x0 - 1.05;
    g.setTint(0.95); slab(g, [[sx0, WP.maxZ], [sx1, WP.maxZ], [sx1, WP.maxZ + 0.28], [sx0, WP.maxZ + 0.28]], -0.3, y0 - 0.117, 0.014);
    g.setTint(0.9); slab(g, [[sx0 - 0.04, WP.maxZ + 0.28], [sx1 + 0.04, WP.maxZ + 0.28], [sx1 + 0.04, WP.maxZ + 0.56], [sx0 - 0.04, WP.maxZ + 0.56]], -0.3, y0 - 0.233, 0.014);
  }
  // moss at the land-side curb foot
  {
    const gy = (x, z) => layout.groundHeight(x, z) + 0.01;
    mossBand(B, [[WP.minX - 0.02, WP.minZ + 0.1], [WP.minX - 0.02, WP.maxZ - 0.1]], gy, [-1, 0], rnd, { width: 0.16, density: 0.7 });
    mossBand(B, [[WP.minX + 0.1, WP.minZ - 0.02], [landX - 0.1, WP.minZ - 0.02]], gy, [0, -1], rnd, { width: 0.14, density: 0.6 });
  }

  // ------------------------------------------------ friezes, 挂落, benches, west doors/windows
  const ring = cols;
  const fr = BU.get('frame');
  const benchRecs = [];
  for (let i = 0; i < ring.length; i++) {
    const p0 = ring[i], p1 = ring[(i + 1) % ring.length];
    const fl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), fdn = [(p1[0] - p0[0]) / fl, (p1[1] - p0[1]) / fl];
    const fSag = Math.abs(fdn[0]) < 0.1 ? (x) => wSag(p0[1] + fdn[1] * x) : (x) => skSag(p0[0] + fdn[0] * x, p0[1] < z0 ? -1 : 1);
    frieze(B, p0, p1, rnd, { fang, board, lianji, fangW: 0.11, trim: 0.05, sag: fSag });
    {   // 销 heads at both 枋 tenons
      const dl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), dn = [(p1[0] - p0[0]) / dl, (p1[1] - p0[1]) / dl], nn = [-dn[1], dn[0]];
      for (const [q, sg] of [[p0, 1], [p1, -1]]) pegHeads(B.get('frame'), [q[0] + dn[0] * sg * (colR + 0.05), q[1] + dn[1] * sg * (colR + 0.05)], (fang[0] + fang[1]) / 2, nn, 0.055, rnd);
    }
    const west = Math.abs(p0[0] - (x0 - D)) < 0.01 && Math.abs(p1[0] - (x0 - D)) < 0.01;
    if (!west) guaLuo(B, p0, p1, fang[0], rnd, { colR: colR - 0.005 });
    const east = Math.abs(p0[0] - (x0 + D)) < 0.01 && Math.abs(p1[0] - (x0 + D)) < 0.01;
    const ne = Math.abs(p0[1] - zA) < 0.01 && Math.abs(p1[1] - zA) < 0.01 && Math.min(p0[0], p1[0]) > x0 - 0.01;
    const se = Math.abs(p0[1] - zB) < 0.01 && Math.abs(p1[1] - zB) < 0.01 && Math.min(p0[0], p1[0]) > x0 - 0.01;
    if (east || ne || se) {
      const outN = east ? [1, 0] : ne ? [0, -1] : [0, 1];
      benchRecs.push(bench(B, p0, p1, outN, rnd, { colR, floorY: y0, seatY: y0 + 0.46, base: 'lattice', seatOff: 0.02 }));
    }
  }
  for (const r of benchRecs) benchObstacle(ctx, r);
  // 檐桁 round purlins along all four sides (crossing at the corners)
  const purl = (a, b) => {
    const d = norm(sub(b, a)); fr.setTint(0.88 + rnd() * 0.12);
    const a2 = madd(a, d, -0.14), b2 = madd(b, d, 0.14);
    const sag = Math.abs(d[0]) < 0.1 ? (t) => wSag(lerp(a2[2], b2[2], t)) : (t) => skSag(lerp(a2[0], b2[0], t), a[2] < z0 ? -1 : 1);
    roundMember(fr, a2, b2, purR, purR, { seg: 16, u0: rnd() * 4, sag, segs: 24 });
  };
  purl([x0 - D, purY, zA], [x0 + D, purY, zA]); purl([x0 - D, purY, zB], [x0 + D, purY, zB]);
  purl([x0 - D, purY, zA], [x0 - D, purY, zB]); purl([x0 + D, purY, zA], [x0 + D, purY, zB]);
  {
    const xw = x0 - D;
    const ez = [-1, 0, 0];
    const exS = [0, 0, -1];
    const head = fang[0] - 0.02;
    const lt = B.get('lattice');
    lt.setTint(0.92);
    for (const [za, zb] of [[zA, zN], [zN, zS], [zS, zB]]) {
      member(lt, [xw, head - 0.035, za + colR], [xw, head - 0.035, zb - colR], 0.09, 0.07, { chamfer: 0.008 });
      member(lt, [xw, head + 0.03, za + colR], [xw, head + 0.03, zb - colR], 0.07, 0.06, { chamfer: 0.008 });
    }
    const zd0 = zN + colR + 0.045, zd1 = zS - colR - 0.045;
    member(lt, [xw, y0 + 0.03, zd0 - 0.04], [xw, y0 + 0.03, zd1 + 0.04], 0.12, 0.06, { chamfer: 0.01 });
    member(lt, [xw, y0, zN + colR + 0.02], [xw, head - 0.07, zN + colR + 0.02], 0.09, 0.05, { up: [0, 0, 1], chamfer: 0.008 });
    member(lt, [xw, y0, zS - colR - 0.02], [xw, head - 0.07, zS - colR - 0.02], 0.09, 0.05, { up: [0, 0, 1], chamfer: 0.008 });
    const nL = 4, lw = (zd1 - zd0) / nL, lh = head - 0.07 - (y0 + 0.06);
    for (let i = 0; i < nL; i++) {
      const zStart = zd1 - i * lw;
      if (i === 1 || i === 2) {
        const th = 1.3;
        const hinge = i === 1 ? zd1 - lw : zd0 + lw;
        const ex = i === 1 ? [Math.sin(th), 0, -Math.cos(th)] : [Math.sin(th), 0, Math.cos(th)];
        const ezL = i === 1 ? [-Math.cos(th), 0, -Math.sin(th)] : [-Math.cos(th), 0, Math.sin(th)];
        leaf(B, { o: [xw + 0.02, y0 + 0.06, hinge], ex, ez: ezL }, lw - 0.01, lh, rnd, { kind: 'door', pattern: 'liutiao', paperKey: 'paper' });
      } else {
        leaf(B, { o: [xw + 0.0, y0 + 0.06, zStart - 0.005], ex: exS, ez }, lw - 0.01, lh, rnd, { kind: 'door', pattern: 'liutiao', paperKey: 'paper' });
      }
    }
    for (const [za, zb] of [[zA, zN], [zS, zB]]) {
      const zc0 = za + colR + 0.01, zc1 = zb - colR - 0.01;
      const sill = y0 + 0.62;
      const pl = B.get('plaster');
      pl.setTint(0.97);
      member(pl, [xw, (y0 + sill - 0.05) / 2, zc0], [xw, (y0 + sill - 0.05) / 2, zc1], 0.24, sill - 0.05 - y0, { chamfer: 0.005 });
      const br = B.get('brick');
      member(br, [xw, y0 + 0.08, zc0], [xw, y0 + 0.08, zc1], 0.27, 0.16, { chamfer: 0.006 });
      lt.setTint(0.9);
      member(lt, [xw, sill - 0.025, zc0], [xw, sill - 0.025, zc1], 0.3, 0.05, { chamfer: 0.01 });
      const ww = (zc1 - zc0) / 2, wh = head - 0.07 - sill;
      for (let i = 0; i < 2; i++) leaf(B, { o: [xw, sill, zc1 - i * ww], ex: exS, ez }, ww - 0.008, wh, rnd, { kind: 'window', pattern: 'fangge', paperKey: 'paper' });
      boxObstacle(ctx, [xw, (za + zb) / 2], [0, 1], zb - za, 0.3, y0, head);
    }
    boxObstacle(ctx, [xw, zd1 - lw / 2], [0, 1], lw, 0.12, y0, head);
    boxObstacle(ctx, [xw, zd0 + lw / 2], [0, 1], lw, 0.12, y0, head);
  }

  // ------------------------------------------------ interior frames (抬梁) under the gables
  for (const zf of [zN, zS]) {
    fr.setTint(0.92 + rnd() * 0.08);
    const bpts = []; for (let i = 0; i <= 8; i++) { const t = i / 8; bpts.push([lerp(x0 - D - 0.17, x0 + D + 0.17, t), yTop - 0.06 + 0.05 * Math.sin(Math.PI * t), zf]); }
    sweep(fr, makeFrames(bpts, UP), rectProfile(0.22, 0.34, 0.03), { u0: rnd() * 4 });
    // 梁垫 + 蒲鞋头 under both ends of the 大梁 where it enters the columns
    for (const sx of [-1, 1]) beamPad(fr, [x0 + sx * D, zf], [-sx, 0], yTop - 0.06 - 0.17 + 0.006, rnd, { colR, w: 0.15, len: 0.36, h: 0.08 });
    // r5 arch#4: ONE web, high behind the land-side (west) end of the south 大梁, in the angle between the column and
    // its 梁垫 (the r4 web on the pond facade read as neglect from the bridge)
    if (M.webs && zf === zS) M.webs.add([x0 - (D - colR - 0.004), yTop - 0.06 - 0.17 - 0.07, zf - 0.02], [0, -1, -0.06], [1, -0.05, 0], 0.34, 0.42, { billow: 0.03 });
    const bTop = (x) => yTop - 0.06 + 0.17 + 0.05 * Math.sin(Math.PI * (x - (x0 - D - 0.17)) / (2 * D + 0.34));
    for (const sx of [-1, 1]) {
      const x = x0 + sx * vj;
      roundMember(fr, [x, bTop(x) - 0.02, zf], [x, jinY - 0.085 - 0.1, zf], 0.075, 0.07, { seg: 12, up: [1, 0, 0] });
      lathe(fr, [x, jinY - 0.085 - 0.11, zf], [[0.07, 0], [0.075, 0.04], [0.1, 0.07], [0.105, 0.11], [0, 0.111]], 4, { a0: Math.PI / 4 });
    }
    member(fr, [x0 - vj - 0.12, jinY - 0.1, zf], [x0 + vj + 0.12, jinY - 0.1, zf], 0.17, 0.2, { u0: rnd() * 4, chamfer: 0.016 });
    for (const sx of [-1, 1]) {
      const x = x0 + sx * vd;
      roundMember(fr, [x, jinY, zf], [x, dingY - 0.08 - 0.09, zf], 0.06, 0.056, { seg: 12, up: [1, 0, 0] });
      lathe(fr, [x, dingY - 0.08 - 0.1, zf], [[0.06, 0], [0.064, 0.035], [0.085, 0.065], [0.09, 0.1], [0, 0.101]], 4, { a0: Math.PI / 4 });
    }
    const hp = []; for (let i = 0; i <= 6; i++) { const t = i / 6; hp.push([lerp(x0 - vd - 0.06, x0 + vd + 0.06, t), dingY - 0.2 + 0.035 * Math.sin(Math.PI * t), zf]); }
    sweep(fr, makeFrames(hp, UP), rectProfile(0.12, 0.13, 0.02), { u0: rnd() * 2 });
    // 山面 plate along the gable foot: carries the upper ends of the skirt rafters
    member(fr, [x0 - vj, yRj - rafH - 0.055, zf + (zf < z0 ? -0.06 : 0.06)], [x0 + vj, yRj - rafH - 0.055, zf + (zf < z0 ? -0.06 : 0.06)], 0.12, 0.11, { u0: rnd() * 3, chamfer: 0.012 });
  }
  const over = 0.3;
  for (const sx of [-1, 1]) {
    fr.setTint(0.9 + rnd() * 0.1);
    const za = zN - over + 0.02, zb = zS + over - 0.02, sag = (t) => wSag(lerp(za, zb, t));
    roundMember(fr, [x0 + sx * vj, jinY, za], [x0 + sx * vj, jinY, zb], 0.085, 0.085, { seg: 14, u0: rnd() * 4, sag, segs: 16 });
    roundMember(fr, [x0 + sx * vd, dingY, za], [x0 + sx * vd, dingY, zb], 0.08, 0.08, { seg: 14, u0: rnd() * 4, sag, segs: 16 });
  }
  member(fr, [x0 - vd, dingY - 0.05 - wSag(z0), z0], [x0 + vd, dingY - 0.05 - wSag(z0), z0], 0.08, 0.1, { chamfer: 0.01 });

  // ------------------------------------------------ roof surfaces
  const roof = new Roof();
  const tipD = ve0 + dV;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const rhoTip = (tipD - D) * S2;
  const Hh0 = (rho) => f(D + rho * IS2);
  const cRec = {};
  for (const [sx, sz] of corners) {
    cRec[sx + ',' + sz] = roof.addCorner({ root: [x0 + sx * D, z0 + sz * 1.9], dir: [sx * IS2, sz * IS2], Hh0, rhoJ: 0.74, angN: 20 * Math.PI / 180, b: 0.2, dMax: 1.7, q: 1.35, rhoTip });
  }
  const bul = (dist) => dV * Math.pow(1 - clamp(dist / Lb, 0, 1), 2);
  const u0N = zN - (ve0 - vj), u0S = zS + (ve0 - vj);
  const uTipN = zN - (tipD - vj), uTipS = zS + (tipD - vj);
  const veMain = (u) => ve0 + bul(Math.max(0, u - u0N)) * (u < z0 ? 1 : 0) + bul(Math.max(0, u0S - u)) * (u >= z0 ? 1 : 0);
  const hipLine = (sx, sz) => {   // world plan line through the gable foot and the corner, nI = into the MAIN facet
    const p0 = [x0 + sx * vj, sz < 0 ? zN : zS];
    return { p0, nI: [sx * IS2, -sz * IS2], kind: 'hip' };
  };
  const facets = [];
  const mainF = {};
  for (const sx of [1, -1]) {
    const F = {
      C: [x0, 0], n: [sx, 0], t: [0, 1], f, ve: veMain, uMin: uTipN, uMax: uTipS, side: sx,
      lines: [hipLine(sx, -1), hipLine(sx, 1)],
      clip: (u, M = {}) => {
        const m = (M.hip || 0) * S2;
        const vB = veMain(u);
        let vA = 0;
        if (u < zN) vA = vj + (zN - u) + m; else if (u > zS) vA = vj + (u - zS) + m;
        return vA < vB - 0.003 ? [vA, vB] : null;
      },
      regions: [
        { top: (s) => [lerp(zN, zS, s), 0], bot: (s) => [lerp(zN, zS, s), vj] },
        { top: (s) => [lerp(zN, zS, s), vj], bot: (s) => { const u = lerp(uTipN, uTipS, s); return [u, veMain(u)]; } },
      ],
      eave: { u0: uTipN, u1: uTipS, anchor: z0 },
    };
    // laneDir uses u * side > uFan0: express the north fan with side -1 in the facet's own u (u is world z here)
    F.laneFans = [{ side: 1, uFan0: zS + 0.55, uTip: uTipS, phiMax: 30 * Math.PI / 180 }, { side: -1, uFan0: -(zN - 0.55), uTip: -uTipN, phiMax: 30 * Math.PI / 180 }];
    F.fans = [[1, zS], [-1, zN]].map(([side, zg]) => {
      const foc = localOf(F, x0 + sx * vj, zg);             // 老戗 foot at the 金桁 / gable-foot crossing
      return { side, uFan0: foc[0] * side, focus: foc };
    });
    // r4/r5: the ridge purlin / 金桁 / 檐桁 have settled between the gable frames (the whole slope drops with them:
    // uniform in v, straight rafters), 0 at the gable feet and beyond (hips stay watertight)
    F.sag = (u) => wSag(u);
    mainF[sx] = F;
    facets.push(roof.addFacet(F));
  }
  // 出际 strips above the gables (main slopes continued past the 山花), no eave: lanes start at the gable foot
  const strips = [];
  for (const sx of [1, -1]) for (const [ua, ub] of [[zN - over, zN], [zS, zS + over]]) {
    const F = { C: [x0, 0], n: [sx, 0], t: [0, 1], f, ve: () => vj, noEave: true, uMin: ua, uMax: ub, lines: [],
      clip: (u) => (u >= ua - 1e-6 && u <= ub + 1e-6 ? [0, vj] : null),
      region: { top: (s) => [lerp(ua, ub, s), 0], bot: (s) => [lerp(ua, ub, s), vj] },
      eave: { u0: ua, u1: ub, anchor: z0 } };
    strips.push(roof.addFacet(F));
  }
  // 山面 skirts (north & south)
  const veGable = (u) => ve0 + bul(Math.max(0, ve0 - Math.abs(u)));
  const skirtF = {};
  for (const sz of [-1, 1]) {
    const zg = sz < 0 ? zN : zS;
    const tx = sz < 0 ? 1 : -1;
    const F = {
      C: [x0, zg - sz * vj], n: [0, sz], t: [tx, 0], f, ve: veGable, uMin: -tipD, uMax: tipD, vMin: vj,
      lines: [-tx, tx].map((sx) => ({ p0: [x0 + sx * vj, zg], nI: [-sx * IS2, sz * IS2], kind: 'hip' })),   // ordered u0 -> u1
      clip: (u, M = {}) => { const m = (M.hip || 0) * S2; const vA = Math.max(vj, Math.abs(u) + m), vB = veGable(u); return vA < vB - 0.003 ? [vA, vB] : null; },
      region: { top: (s) => [lerp(-vj, vj, s), vj], bot: (s) => { const u = lerp(-tipD, tipD, s); return [u, veGable(u)]; } },
      eave: { u0: -tipD, u1: tipD, anchor: 0 },
      laneFans: [{ side: 1, uFan0: vj + 0.45, uTip: tipD, phiMax: 30 * Math.PI / 180 }, { side: -1, uFan0: vj + 0.45, uTip: tipD, phiMax: 30 * Math.PI / 180 }],
    };
    F.fans = [1, -1].map((side) => {
      const sxw = side * tx;                                  // world x side of this end
      const foc = localOf(F, x0 + sxw * vj, zg);
      return { side, uFan0: Math.abs(foc[0]), focus: foc };
    });
    // r5 arch#8: the 山面 skin follows its settled 檐桁 (skSag): the skirt rafters pivot on the 山面 plate (vj) and rest
    // on the purlin (v = D): drop LINEAR in v (straight rafters), 0 on the hips
    F.sag = (u, v) => { const su = skSag(x0 + u, sz); return su ? su * Math.max(0, (v - vj) / (D - vj)) * smooth(0, 0.25, v - Math.abs(u)) : 0; };
    skirtF[sz] = F;
    facets.push(roof.addFacet(F));
  }

  // tiles, bedding, underside, rafters, fascia
  const ts = new TileSet('water');
  const crownKey = T.crown((vd * vd) / (2 * crownDrop));
  const M_T = { hip: 0.12 };
  for (const F of facets) {
    const drips = buildLanes(ts, roof, F, rnd, T, { M: M_T, vTop: F.vMin ? 0 : 0.17, green: 0.16, cornerTiles: F.vMin ? [] : [0, 1], dbg: ctx.params.get('pavdbg') === '2' });
    if (drips.length > 1) ctx.addEaveLine(drips, { rate: 1, source: 'waterPavilion' });
    buildBedding(B.get('ridge'), roof, F);
    buildUnderside(BU.get('wz'), roof, F, { rowStep: 0.12, crownDense: !F.vMin });
    buildRafters(BU.get('rafter'), roof, F, rnd, { pitch: 0.24, w: 0.06, h: rafH, flyLen: 0.6, back: 0.2, rampEnd: 0.8, round: true, M: { hip: 0.06 } });
    buildEaveBand(BU.get('wz'), BU.get('frame'), roof, F, { back: 0.2, flyLen: 0.6, fh: 0.05, rampEnd: 0.8 });
    buildFascia(B.get('rafter'), roof, F, { mbTop: B.get('rafter'), cut0: linePlane(F.lines[0]), cut1: linePlane(F.lines[1]) });
  }
  for (const F of strips) {
    buildLanes(ts, roof, F, rnd, T, { M: M_T, vTop: 0.17, green: 0.12, eaveEnds: false });
    buildBedding(B.get('ridge'), roof, F);
    buildUnderside(BU.get('wz'), roof, F, { rowStep: 0.12, crownDense: true });
    buildRafters(BU.get('rafter'), roof, F, rnd, { pitch: 0.24, w: 0.06, h: rafH, round: true });
  }
  B.get('ridge').setTint(1);
  buildCrown(ts, roof, mainF[1], rnd, crownKey, { u0: zN - over + 0.04, u1: zS + over - 0.04 });

  // ------------------------------------------------ corners (老戗/嫩戗 assemblies + 戗脊), gables, 博风, 垂脊, 博脊
  for (const [sx, sz] of corners) {
    const C = cRec[sx + ',' + sz];
    const rFoot = -(D - vj) * S2;
    buildCorner({ R: roof, C, F: mainF[sx], rhoFoot: rFoot, rhoTip, BU, B, ts, rnd, ridgeFrom: rFoot + 0.02, ridgeN: 16, curl: { reach: 0.24, rise: 0.28 }, ridgeW: 0.13 });
  }
  for (const sz of [-1, 1]) {
    const zg = sz < 0 ? zN - 0.07 : zS + 0.07;
    const pl = B.get('plaster');
    pl.setTint(0.93);
    const outline = [];
    const nS = 18;
    for (let i = 0; i <= nS; i++) { const d = lerp(-vj - 0.05, vj + 0.05, i / nS); outline.push([x0 + d, f(Math.abs(d)) + 0.03]); }
    const yb = f(vj) + TILE_TOP * 0.6;
    const nn = [0, 0, sz];
    let prev = null;
    const nin = [0, 0, -sz], zi = zg - sz * 0.04;
    for (const [x, yt] of outline) {
      const ids = [pl.vert([x, yb, zg], nn, x, yb), pl.vert([x, yt, zg], nn, x, yt), pl.vert([x, yb, zi], nin, x, yb), pl.vert([x, yt, zi], nin, x, yt)];
      if (prev) { pl.quad(prev[0], ids[0], ids[1], prev[1]); pl.quad(prev[2], ids[2], ids[3], prev[3]); }
      prev = ids;
    }
    // 博风板 following the roof edge at the 出际 end
    const zb = sz < 0 ? zN - over + 0.015 : zS + over - 0.015;
    const pn = B.get('panel');
    pn.setTint(0.6);
    const bp = []; for (let i = 0; i <= 20; i++) { const d = lerp(-vj - 0.08, vj + 0.08, i / 20); bp.push([x0 + d, f(Math.abs(d)) + 0.05, zb]); }
    sweep(pn, makeFrames(bp, (i, p, t) => { let u = cross([0, 0, 1], t); if (u[1] < 0) u = mul(u, -1); return u; }), rectProfile(0.03, 0.2, 0.006), { u0: 0 });
    // 垂脊 along the gable edge over the crown
    const rp = []; for (let i = 0; i <= 20; i++) { const d = lerp(-vj - 0.02, vj + 0.02, i / 20); rp.push([x0 + d, f(Math.abs(d)) + TILE_TOP - 0.01, zb + sz * -0.09]); }
    tileRidge(B, ts, rp, { side: [0, 0, 1], w: 0.13, h: 0.11, rnd, capStart: true });
    // 博脊 at the foot of the 山花 (on the skirt's upper edge)
    const bj = []; for (let i = 0; i <= 8; i++) { const x = lerp(x0 - vj + 0.1, x0 + vj - 0.1, i / 8); bj.push([x, f(vj) + TILE_TOP * 0.55, (sz < 0 ? zN : zS) + sz * 0.14]); }
    const rg = B.get('ridge'); rg.setTint(0.6);
    ridgeSweep(rg, bj, 0.14, 0.13, { side: [0, 0, 1], profile: rectProfile(0.14, 0.14, 0.012) });
    rg.setTint(0.85);
    ridgeSweep(rg, bj.map((p) => [p[0], p[1] + 0.08, p[2] + sz * 0.01]), 0.1, 0.05, { side: [0, 0, 1], round: true });
  }

  // ------------------------------------------------ plaque 「臨漪榭」 on the pond facade, lantern
  plaque(ctx, B, root, M, { c: [x0 + D + 0.1, (fang[0] + board[1]) / 2 + 0.02, z0], ex: [0, 0, -1], ez: [1, 0, 0] }, 1.05, 0.38, rnd, { text: '臨漪榭', sub: '聽雨園主人題', seed: 23, tilt: 0.15 });
  const ln = lantern(ctx, M, [x0, dingY - 0.1, z0], (dingY - 0.1) - (y0 + 2.62), rnd, { name: 'waterpavilion-lantern', intensity: 2.6, distance: 7.5, color: 0xffb47a });   // r5 art#18: paper-filtered ~2900 K
  root.add(ln.group);
  // a pair of eave lanterns on the pond facade (outer bays, clear of the plaque), hung from the 飞椽 just outside the
  // column line: low 2200 K, unshadowed, so the deck edge and the pond carry warm streaks at night
  for (const zc of [(zA + zN) / 2, (zS + zB) / 2]) {
    const xh = x0 + D + 0.32, yh = f(D + 0.32) - rafH - 0.012;
    const le = lantern(ctx, M, [xh, yh, zc], yh - (y0 + 2.62), rnd, { name: 'waterpavilion-eave-lantern', radius: 0.14, height: 0.34, intensity: 1.8, distance: 8, tassel: 0.12, glowI: 0.55, flicker: 0.2 });
    root.add(le.group);
  }

  // ------------------------------------------------ walkable
  const walk = new MB();
  flatPoly(walk, plat, y0, 1);
  flatPoly(walk, [[x0 - 2.35, WP.maxZ - 0.01], [x0 - 1.05, WP.maxZ - 0.01], [x0 - 1.05, WP.maxZ + 0.28], [x0 - 2.35, WP.maxZ + 0.28]], y0 - 0.117, 1);
  flatPoly(walk, [[x0 - 2.39, WP.maxZ + 0.28], [x0 - 1.01, WP.maxZ + 0.28], [x0 - 1.01, WP.maxZ + 0.56], [x0 - 2.39, WP.maxZ + 0.56]], y0 - 0.233, 1);
  ctx.collision.addWalkable(new THREE.Mesh(walk.geometry()));
  return { roof, ts };
}
