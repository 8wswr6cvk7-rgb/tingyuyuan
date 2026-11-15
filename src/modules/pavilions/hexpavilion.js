// 留雲亭 — hexagonal 攒尖 pavilion on the hill, 嫩戗发戗 upswept corners.
// Structure (营造法原 practice, small 六角亭): 6 columns on 鼓磴, 檐枋 + 夹堂板 + 连机 under round 檐桁;
// 长短扒梁 carry 童柱 + 坐斗 for the 金桁 ring; 老戗 run from the 金桁 corners over the 檐桁 crossings and
// cantilever out, 嫩戗 stand on their tips (菱角木 / 箴木 / 扁担木 fill the crotch, 千斤销 pin); 由戗 meet the
// hanging 灯心木 with a carved 垂莲. 摔网椽 radiate from the 老戗 foot with 立脚飞椽 on top; 望砖 whitewashed.
// Roof: every 蝴蝶瓦 is a real instanced shell; lanes fan and twist into the corners.
import {
  MB, add, sub, mul, dot, cross, len, norm, lerp3, madd, lerp, clamp, smooth, UP,
  makeFrames, sweep, rectProfile, member, roundMember, lathe, flatPoly, slab, monoCurve,
} from './kit.js';
import { Roof, planOf, localOf, convexClip, linePlane, buildUnderside, buildBedding, buildLanes, buildRafters, buildFascia, buildEaveBand, tileRidge, bez3 } from './roof.js';
import { buildCorner } from './corner.js';
import { CT_APRON } from '../contact/apron.js';
import { TileSet, TILE_TOP } from './tiles.js';
import { column, frieze, guaLuo, bench, benchObstacle, tileFloor, curbRing, lantern, plaque, mossBand, pegHeads, P3, lerp2, hash01 } from './parts.js';

const D2R = Math.PI / 180;

export function buildHexPavilion(ctx, root, M, rnd, B, BU, T) {
  const { THREE, layout } = ctx;
  const PV = layout.PAVILION;
  const [cx, cz] = PV.center;
  const y0 = PV.floorY, gY = PV.groundY;
  const Rc = PV.columnRadius, colH = PV.columnHeight, yTop = y0 + colH;
  const cos30 = Math.cos(30 * D2R), tan30 = Math.tan(30 * D2R);
  const aCol = Rc * cos30;
  const colAng = [...Array(6)].map((_, k) => (-60 + 60 * k) * D2R);
  const cols = colAng.map((a) => [cx + Math.cos(a) * Rc, cz + Math.sin(a) * Rc]);
  const ENTR = 5;                               // side 5 (cols[5]->cols[0]) faces north
  const OPEN = 3;                               // side 3 (cols[3]->cols[4]) faces the hillDown stair: second opening
  const sideStep = (k) => {                     // step slab outside an open side
    const mid = colAng[k] + 30 * D2R, out = [Math.cos(mid), Math.sin(mid)], tg = [-out[1], out[0]];
    const a0 = 2.45 * cos30, sw = 0.68, c0 = [cx + out[0] * a0, cz + out[1] * a0];
    const P = (u, d) => [c0[0] + tg[0] * u + out[0] * d, c0[1] + tg[1] * u + out[1] * d];
    return [P(-sw, -0.005), P(sw, -0.005), P(sw, 0.36), P(-sw, 0.36)];
  };

  // ------------------------------------------------ levels
  const colR = 0.1;
  const fang = [yTop - 0.38, yTop - 0.18], board = [yTop - 0.18, yTop - 0.08], lianji = [yTop - 0.08, yTop - 0.005];
  const purR = 0.08, purY = yTop + 0.075, purTop = purY + purR;
  const rafH = 0.055;
  const ve0 = 2.45, dV = 0.3, Lb = 1.15;
  const f = monoCurve([[0, 9.25], [0.85, 8.15], [aCol, purTop + rafH], [ve0, 7.10]], -1.35, -0.3);
  const jinV = 0.85, jinR = jinV / cos30, jinY = f(jinV) - rafH - 0.07;   // 金桁 centre

  // ------------------------------------------------ platform, floor, steps, apron
  const Rp = 2.45;
  const plat = colAng.map((a) => [cx + Math.cos(a) * Rp, cz + Math.sin(a) * Rp]);
  // r6 (r6_wet): plinth, steps and apron kerbs -> bucket 'graniteHex' (own weathered granite clone, pavilions.js M.graniteHex)
  const inner = curbRing(B, 'graniteHex', plat, y0, gY - 0.55, 0.34, rnd, { stoneLen: 1.2, groundY: gY - 0.05 });
  tileFloor(B, 'floor', inner, y0 - 0.004, 0.4, 45 * D2R, rnd, { bedKey: 'graniteHex', bedTint: 0.35 });
  slab(B.get('graniteHex'), inner, gY - 0.55, y0 - 0.05, 0, { sides: false });
  {
    const a0 = Rp * cos30, sw = 0.68;
    const q = [[cx - sw, cz - a0 + 0.005], [cx + sw, cz - a0 + 0.005], [cx + sw, cz - a0 - 0.36], [cx - sw, cz - a0 - 0.36]];
    B.get('graniteHex').setTint(0.95);
    slab(B.get('graniteHex'), q, gY - 0.4, y0 - 0.15, 0.016);
    // second opening toward the hillDown stair: the same single granite step outside side OPEN
    B.get('graniteHex').setTint(0.9);
    slab(B.get('graniteHex'), sideStep(OPEN), gY - 0.4, y0 - 0.15, 0.016);
  }
  // 散水 drip apron of on-edge bricks around the platform: a 3-row field that follows the hill (no flat sheet), closed
  // by a course of granite kerb blocks laid LEVEL and stepping with the slope, their feet sunk into the soil
  {
    const ap = B.get('brick'), g = B.get('graniteHex');
    // r7 s3 contact (?ctapron, contact/apron.js): 2 brick rows to apothem 2.38, a pebble drip trench under the eave drip line
    // (built by rockery with the rock program), the kerb moved out to 2.80-2.91 with a gap in front of the side step
    const CTA = CT_APRON;
    const RA = CTA ? CTA.brickR : Rp + 0.5, RK = CTA ? CTA.kerbR : RA, kw = 0.11;
    const outer = colAng.map((a) => [cx + Math.cos(a) * RA, cz + Math.sin(a) * RA]);
    const outerK = colAng.map((a) => [cx + Math.cos(a) * RK, cz + Math.sin(a) * RK]);
    const gh = (p) => layout.groundHeight(p[0], p[1]);
    for (let k = 0; k < 6; k++) {
      if (k === ENTR) continue;
      const A = plat[k], Bq = plat[(k + 1) % 6], Ao = outer[k], Bo = outer[(k + 1) % 6];
      const segs = 14, rows = CTA ? 2 : 3;
      ap.setTint(0.85 + rnd() * 0.1);
      const ids = [];
      // r5 detail#22: metre UVs along the side (the library 青砖 is a 0.24 x 0.053 m running bond at 1 UV = 1 m; the old
      // x4 UVs laid quarter-size "mosaic" bricks), courses parallel to the platform edge
      const sl = Math.hypot(Bq[0] - A[0], Bq[1] - A[1]), st = [(Bq[0] - A[0]) / sl, (Bq[1] - A[1]) / sl], so = [-st[1], st[0]];
      const sgo = so[0] * (Ao[0] - A[0]) + so[1] * (Ao[1] - A[1]) < 0 ? -1 : 1;
      for (let i = 0; i <= segs; i++) {
        const t = i / segs, pi = lerp2(A, Bq, t), po = lerp2(Ao, Bo, t);
        const col = [];
        for (let j = 0; j <= rows; j++) {
          // the field stops under the kerb's inner face
          const r = CTA ? j / rows : (j / rows) * (1 - (kw * 0.6) / 0.5);
          const p = lerp2(pi, po, r);
          const y = Math.max(gh(p), gY - 0.05) + 0.022 + (j === 0 ? 0.004 : 0);
          const dx = p[0] - A[0], dz = p[1] - A[1];
          col.push(ap.vert([p[0], y, p[1]], [0, 1, 0], dx * st[0] + dz * st[1] + k * 0.37, (dx * so[0] + dz * so[1]) * sgo + 0.011));
        }
        ids.push(col);
      }
      for (let i = 0; i < segs; i++) for (let j = 0; j < rows; j++) ap.quad(ids[i][j], ids[i][j + 1], ids[i + 1][j + 1], ids[i + 1][j]);
      // kerb blocks (路牙石) along the outer edge, 0.45-0.6 m long, mitred at the hex corners
      const out = [Math.cos(colAng[k] + 30 * D2R), Math.sin(colAng[k] + 30 * D2R)];
      const KAo = CTA ? outerK[k] : Ao, KBo = CTA ? outerK[(k + 1) % 6] : Bo;
      const Lside = Math.hypot(KBo[0] - KAo[0], KBo[1] - KAo[1]);
      const nB = Math.max(4, Math.round(Lside / 0.52));
      for (let b = 0; b < nB; b++) {
        const t0 = b / nB + (b ? 0.002 : 0), t1 = (b + 1) / nB - (b < nB - 1 ? 0.002 : 0);
        if (CTA && k === OPEN && Math.abs((t0 + t1) / 2 - 0.5) * Lside < CTA.stepGap) continue;   // gap in front of the side step
        const o0 = lerp2(KAo, KBo, t0), o1 = lerp2(KAo, KBo, t1);
        // inner edge: kw inward (for the end blocks it follows the corner mitre line toward the centre)
        const inw = (p, end) => { if (!end) return [p[0] - out[0] * kw, p[1] - out[1] * kw]; const d = norm([cx - p[0], 0, cz - p[1]]); const k2 = kw / Math.max(0.3, -(d[0] * out[0] + d[2] * out[1])); return [p[0] + d[0] * k2, p[1] + d[2] * k2]; };
        const i0 = inw(o0, b === 0), i1 = inw(o1, b === nB - 1);
        const poly = [o0, o1, i1, i0];
        let hi = -1e9, lo = 1e9;
        for (const q of poly) { const h = gh(q); hi = Math.max(hi, h); lo = Math.min(lo, h); }
        // ?ctapron: the outer kerb is SET INTO the soil berm (1.2 cm proud, weathered darker), not a pale line on the slope
        g.setTint(CTA ? 0.62 + rnd() * 0.12 : 0.8 + rnd() * 0.16);
        slab(g, poly, lo - 0.16, hi + (CTA ? 0.012 : 0.035) + (rnd() - 0.5) * 0.006, 0.01);
      }
    }
    // moss cushions where the apron meets the curb (shaded, damp)
    for (let k = 0; k < 6; k++) {
      if (k === ENTR || k === OPEN) continue;
      const A = plat[k], Bq = plat[(k + 1) % 6];
      const mid = (colAng[k] + 30 * D2R), out = [Math.cos(mid), Math.sin(mid)];
      const pts = []; for (let i = 0; i <= 14; i++) { const p = lerp2(A, Bq, 0.04 + 0.92 * i / 14); pts.push([p[0] + out[0] * 0.035, p[1] + out[1] * 0.035]); }
      mossBand(B, pts, (x, z) => Math.max(layout.groundHeight(x, z), gY - 0.05) + 0.02, out, rnd, { width: 0.16, density: Math.sin(mid) > 0 ? 0.75 : 0.45 });
    }
  }

  // ------------------------------------------------ columns, friezes, purlins, 挂落, benches
  // r6 (r6_wet, a5-detail#2 d30): the 古镜 discs + 鼓磴 drums take the plinth's own granite (bucket 'graniteHex'), not the
  // pale shared pavilion granite - material assignment only (parts.js column() asks its batch for 'granite')
  const BH = { get: (k) => B.get(k === 'granite' ? 'graniteHex' : k) };
  for (let k = 0; k < 6; k++) column(BH, cols[k][0], cols[k][1], y0, colH, rnd, { r0: colR, r1: 0.09, angle: colAng[k] });
  // r5 arch#8: each 檐桁 span (side k, column to column) has settled 7-15 mm at mid-span; the 枋 stack under it and the
  // roof skin above (rafters, 望砖, tiles) follow the SAME curve, so no rafter dips into a straight purlin any more
  const sideA = [...Array(6)].map((_, k) => 0.007 + 0.008 * hash01(k * 3.7 + 1.3, 9.1));
  const NOSAG = ctx.params.has('pavnosag');
  const purSag = (k, x) => { const t = x / Rc; return NOSAG || t <= 0 || t >= 1 ? 0 : sideA[k] * 4 * t * (1 - t); };   // x: m from cols[k]
  const benchRecs = [];
  for (let k = 0; k < 6; k++) {
    const p0 = cols[k], p1 = cols[(k + 1) % 6];
    frieze(B, p0, p1, rnd, { fang, board, lianji, fangW: 0.1, trim: 0.05, sag: (x) => purSag(k, x) });
    guaLuo(B, p0, p1, fang[0], rnd, { colR: 0.095 });
    {   // 销 heads at both 枋 tenons
      const dl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), dn = [(p1[0] - p0[0]) / dl, (p1[1] - p0[1]) / dl], nn = [-dn[1], dn[0]];
      for (const [q, sg] of [[p0, 1], [p1, -1]]) pegHeads(B.get('frame'), [q[0] + dn[0] * sg * (colR + 0.05), q[1] + dn[1] * sg * (colR + 0.05)], (fang[0] + fang[1]) / 2, nn, 0.05, rnd);
    }
    const d = norm(sub(P3(p1, 0), P3(p0, 0)));
    const a = madd(P3(p0, purY), d, -0.13), b = madd(P3(p1, purY), d, 0.13);
    BU.get('frame').setTint(0.9 + rnd() * 0.1);
    roundMember(BU.get('frame'), a, b, purR, purR, { seg: 16, u0: rnd() * 4, sag: (t) => purSag(k, -0.13 + t * (Rc + 0.26)) });
    if (k !== ENTR && k !== OPEN) {
      const mid = (colAng[k] + 30 * D2R);
      benchRecs.push(bench(B, p0, p1, [Math.cos(mid), Math.sin(mid)], rnd, { colR, floorY: y0, seatY: y0 + 0.47, base: 'brick', seatOff: 0.03, extKey: 'extH' }));
    }
  }
  for (const r of benchRecs) benchObstacle(ctx, r);
  for (const c of cols) ctx.collision.addCylinder(c[0], c[1], colR + 0.02, y0, yTop);
  // r5 arch#4: no cobwebs on 留雲亭 (a swept, much-visited pavilion; the r4 webs at three column heads read as neglect)

  // ------------------------------------------------ inner frame: 长短扒梁, 童柱, 坐斗, 金桁, 灯心木
  const fr = BU.get('frame');
  const jx = jinR * 0.5;
  const beamTop = purTop + 0.12, sBeamTop = beamTop + 0.04;
  fr.setTint(0.93);
  for (const sx of [-1, 1]) {
    member(fr, [cx + sx * jx, beamTop - 0.11, cz - aCol - 0.07], [cx + sx * jx, beamTop - 0.11, cz + aCol + 0.07], 0.14, 0.22, { u0: rnd() * 4, chamfer: 0.015 });
    member(fr, [cx + sx * jx, sBeamTop - 0.09, cz], [cx + sx * (Rc + 0.06), sBeamTop - 0.09, cz], 0.12, 0.18, { u0: rnd() * 4, chamfer: 0.014 });
  }
  const jinCorners = [];
  for (let k = 0; k < 6; k++) {
    const a = colAng[k];
    const p = [cx + Math.cos(a) * jinR, cz + Math.sin(a) * jinR];
    jinCorners.push(p);
    const yb = Math.abs(Math.sin(a)) < 0.1 ? sBeamTop : beamTop;
    fr.setTint(0.9 + rnd() * 0.1);
    roundMember(fr, [p[0], yb - 0.01, p[1]], [p[0], jinY - 0.07 - 0.1, p[1]], 0.062, 0.058, { seg: 12, up: [1, 0, 0] });
    lathe(fr, [p[0], jinY - 0.07 - 0.11, p[1]], [[0.055, 0], [0.06, 0.04], [0.085, 0.07], [0.09, 0.11], [0, 0.111]], 4, { a0: a + Math.PI / 4 });
  }
  for (let k = 0; k < 6; k++) {
    const p0 = jinCorners[k], p1 = jinCorners[(k + 1) % 6];
    const d = norm(sub(P3(p1, 0), P3(p0, 0)));
    fr.setTint(0.88 + rnd() * 0.1);
    roundMember(fr, madd(P3(p0, jinY), d, -0.09), madd(P3(p1, jinY), d, 0.09), 0.07, 0.07, { seg: 14, u0: rnd() * 4 });
  }
  const lxTop = f(0) - 0.02, lxBot = 8.72;
  roundMember(fr, [cx, lxBot, cz], [cx, lxTop, cz], 0.095, 0.09, { seg: 16, up: [1, 0, 0] });
  lathe(fr, [cx, lxBot - 0.36, cz], [[0, 0], [0.03, 0.012], [0.058, 0.05], [0.074, 0.1], [0.07, 0.15], [0.09, 0.19], [0.112, 0.25], [0.118, 0.3], [0.1, 0.34], [0.105, 0.36], [0.092, 0.37], [0, 0.371]], 16);

  // ------------------------------------------------ roof surface
  const roof = new Roof();
  const rTip = (ve0 + dV) / cos30, rhoTip = rTip - Rc;
  const Hh0 = (rho) => f((Rc + rho) * cos30);
  const corners = colAng.map((a, k) => roof.addCorner({ root: cols[k], dir: [Math.cos(a), Math.sin(a)], Hh0, rhoJ: 0.58, angN: 22 * D2R, b: 0.2, dMax: 1.6, q: 1.35, rhoTip }));
  const u0c = ve0 * tan30;
  const ve = (u) => ve0 + dV * Math.pow(1 - clamp((u0c - Math.abs(u)) / Lb, 0, 1), 2.0);
  const uC = (ve0 + dV) * tan30;
  const hipDir = (k) => [Math.cos(colAng[(k + 6) % 6]), Math.sin(colAng[(k + 6) % 6])];
  const facets = [];
  for (let k = 0; k < 6; k++) {
    const phi = (-30 + 60 * k) * D2R;
    const n = [Math.cos(phi), Math.sin(phi)], t = [-Math.sin(phi), Math.cos(phi)];
    const lines = [k, k + 1].map((j) => {
      const h = hipDir(j % 6), dn = n[0] * h[0] + n[1] * h[1];
      const nI = norm([n[0] - h[0] * dn, 0, n[1] - h[1] * dn]);
      return { p0: [cx, cz], nI: [nI[0], nI[2]], kind: 'hip', corner: j % 6 };
    });
    const F = { C: [cx, cz], n, t, f, ve, uMin: -uC, uMax: uC, lines, k };
    convexClip(F);
    F.region = { top: () => [0, 0], bot: (s) => { const u = lerp(-uC, uC, s); return [u, ve(u)]; } };
    F.eave = { u0: -uC, u1: uC, anchor: 0 };
    // r5 arch#8 / detail#8: the skin follows the settled 檐桁 (purSag of side k): the rafters pivot on the stiff 金桁 ring
    // (jinV) and rest on the purlin (aCol), so the drop is LINEAR in v (straight rafters, ~2x the purlin sag at the
    // eave), 0 on the hips (the hip fade keeps the neighbouring facets watertight)
    const hs = Rc / 2;
    F.sag = (u, v) => { const su = purSag(k, u + hs); if (!su) return 0; return su * Math.max(0, (v - jinV) / (aCol - jinV)) * smooth(0, 0.25, v * tan30 - Math.abs(u)); };
    F.laneFans = [{ side: 1, uFan0: 0.5, uTip: uC, phiMax: 21 * D2R }, { side: -1, uFan0: 0.5, uTip: uC, phiMax: 21 * D2R }];
    // 摔网椽 focus: the 老戗 foot on the 金桁 corner of each adjacent hip
    F.fans = [[1, k + 1], [-1, k]].map(([side, j]) => {
      const h = hipDir(j % 6);
      const foc = localOf(F, cx + h[0] * jinR, cz + h[1] * jinR);
      return { side, uFan0: Math.abs(foc[0]), focus: foc };
    });
    facets.push(roof.addFacet(F));
  }

  // tiles, bedding, underside, rafters, fascia
  const ts = new TileSet('hex');
  for (const F of facets) {
    const drips = buildLanes(ts, roof, F, rnd, T, { M: { hip: 0.12 }, green: 0.12 + 0.18 * Math.max(0, -F.n[1]), cornerTiles: [1], dbg: ctx.params.get('pavdbg') === '2' });
    if (drips.length > 1) ctx.addEaveLine(drips, { rate: 1, source: 'pavilion' });
    buildBedding(B.get('ridge'), roof, F);
    buildUnderside(BU.get('wz'), roof, F, { rowStep: 0.12 });
    buildRafters(BU.get('rafter'), roof, F, rnd, { pitch: 0.24, w: 0.058, h: rafH, flyLen: 0.6, back: 0.2, rampEnd: 0.8, round: true, M: { hip: 0.06 } });
    buildEaveBand(BU.get('wz'), BU.get('frame'), roof, F, { back: 0.2, flyLen: 0.6, fh: 0.05, rampEnd: 0.8 });
    buildFascia(B.get('rafter'), roof, F, { mbTop: B.get('rafter'), cut0: linePlane(F.lines[0]), cut1: linePlane(F.lines[1]) });
  }
  B.get('ridge').setTint(1);

  // ------------------------------------------------ corners: 老戗/嫩戗 assemblies, 由戗, 戗脊 with 水戗
  for (let k = 0; k < 6; k++) {
    const F = facets[k];   // corner k is facet k's -u end
    const cr = buildCorner({ R: roof, C: corners[k], F, rhoFoot: jinR - Rc, rhoTip, BU, B, ts, rnd, ridgeFrom: 0.1 - Rc, ridgeN: 22, curl: { reach: 0.26, rise: 0.3 } });
    // 由戗 from the 灯心木 to the 老戗 foot
    const h = [Math.cos(colAng[k]), 0, Math.sin(colAng[k])];
    const at = (r) => [cx + h[0] * r, 0, cz + h[2] * r];
    const T0 = at(0.1), T1 = at(jinR);
    const y0r = cr.Hs(0.1 - Rc) - 0.004, y1r = cr.Hs(jinR - Rc) - 0.004;
    const d0 = norm([T1[0] - T0[0], y1r - y0r, T1[2] - T0[2]]);
    let n0 = norm(cross(cross(d0, UP), d0)); if (n0[1] < 0) n0 = mul(n0, -1);
    fr.setTint(0.88);
    member(fr, madd([T0[0], y0r, T0[2]], n0, -0.075), madd(madd([T1[0], y1r, T1[2]], d0, 0.04), n0, -0.075), 0.11, 0.15, { u0: rnd() * 4, chamfer: 0.012 });
  }
  // 宝顶座: a hexagonal lime collar (corners on the hips) bedded on the tiles, swallowing the six converging ridge
  // ends (they now run on to r = 0.1 under it), so no sky shows under the finial; its flanks follow the roof cone
  // down to the tile field like a mortar cone, a fillet and a lip at the top carry the lotus seat.
  const rg0 = B.get('ridge');
  const ybC = f(0.47 * cos30) + TILE_TOP - 0.04, ytC = f(0.2 * cos30) + 0.43, HC = ytC - ybC;
  rg0.setTint(0.55);
  lathe(rg0, [cx, ybC, cz], [[0.5, -0.02], [0.49, 0.03], [0.455, 0.045], [0.44, 0.07], [0.38, HC * 0.42], [0.31, HC * 0.78], [0.275, HC - 0.07],
    [0.3, HC - 0.06], [0.305, HC - 0.03], [0.285, HC - 0.012], [0.26, HC], [0, HC + 0.001]], 6, { a0: 0 });
  rg0.setTint(0.4);
  lathe(rg0, [cx, ybC, cz], [[0.515, -0.03], [0.51, 0.0], [0.47, 0.012], [0, 0.013]], 6, { a0: 0 });   // dark mortar foot on the tiles
  // 宝顶 finial: stacked seat, drum, gourd
  {
    const rg = B.get('ridge');
    const y = ytC - 0.005 + 0.064;
    rg.setTint(0.62);
    const S = 0.8;
    // lotus seat (仰莲) on a short plinth, drum, then the gourd; the seat sits inside the ridge ends
    lathe(rg, [cx, y, cz], [[0.25, -0.08], [0.255, 0.02], [0.24, 0.06], [0.2, 0.1], [0.19, 0.15], [0.16, 0.18], [0.17, 0.24], [0.22, 0.27], [0.235, 0.31], [0.2, 0.35],
      [0.115, 0.38], [0.09, 0.42], [0.145, 0.47], [0.185, 0.53], [0.195, 0.59], [0.17, 0.65], [0.115, 0.7], [0.068, 0.73], [0.06, 0.76], [0.1, 0.8], [0.118, 0.84], [0.108, 0.89],
      [0.07, 0.925], [0.028, 0.945], [0.022, 1.0], [0.0, 1.02]].map(([r, hh]) => [r * (hh > 0.36 ? 0.9 : 1), hh * S]), 20);
  }

  // ------------------------------------------------ plaque 「留雲亭」 on the entrance side
  {
    const a = colAng[ENTR] + 30 * D2R;
    const out = [Math.cos(a), 0, Math.sin(a)];
    const ex = [-Math.sin(a), 0, Math.cos(a)];
    const exF = ex[0] < 0 ? mul(ex, -1) : ex;
    const c = [cx + out[0] * (aCol + 0.09), (fang[0] + board[1]) / 2 + 0.01, cz + out[2] * (aCol + 0.09)];
    plaque(ctx, B, root, M, { c, ex: mul(exF, -1), ez: out }, 0.92, 0.36, rnd, { text: '留雲亭', sub: '聽雨園主人題', seed: 11, tilt: 0.16 });
  }

  // ------------------------------------------------ lantern under the 灯心木
  const ln = lantern(ctx, M, [cx, lxBot - 0.36, cz], lxBot - 0.36 - 6.95, rnd, { name: 'pavilion-lantern', intensity: 2.5, distance: 7.5, color: 0xffb47a });   // r5 art#18: paper-filtered ~2900 K, less saturated bounce on the 挂落
  root.add(ln.group);

  // ------------------------------------------------ 石桌石凳
  {
    // r5 reqs#8: metre UVs (planar top, cylindrical sides: no polar "record groove"), 64 / 48 segments (round rim at
    // 1 m), rolled arrises as real geometry (quarter-round 1.2-2 cm bullnoses, a concave fillet under the slab)
    const g = B.get('granite');
    const arc = (c0, r, a0, a1, n = 5) => { const o = []; for (let i = 0; i <= n; i++) { const a = lerp(a0, a1, i / n); o.push([c0[0] + Math.cos(a) * r, c0[1] + Math.sin(a) * r]); } return o; };
    const H = Math.PI / 2;
    const tableProf = [[0.25, 0], [0.262, 0.012], [0.272, 0.04], [0.29, 0.15], [0.3, 0.32], [0.285, 0.5], [0.258, 0.615], [0.243, 0.652],
      ...arc([0.255, 0.652], 0.012, Math.PI, H, 3), [0.396, 0.664], ...arc([0.396, 0.676], 0.012, -H, 0, 4), [0.408, 0.729],
      ...arc([0.39, 0.729], 0.018, 0, H, 5), [0.2, 0.748], [0, 0.749]];
    g.setTint(0.9);
    lathe(g, [cx, y0, cz], tableProf, 64, { a0: 0.3, uv: 'world' });
    ctx.collision.addCylinder(cx, cz, 0.4, y0, y0 + 0.75);
    const stoolProf = [[0.13, 0], [0.152, 0.025], [0.18, 0.12], [0.19, 0.21], [0.18, 0.3], [0.158, 0.385], ...arc([0.13, 0.4], 0.026, -0.3, H, 5), [0.06, 0.4255], [0, 0.426]];
    for (const a of [62, 118].map((d) => d * D2R)) {
      const sx = cx + Math.cos(a) * 0.82, sz = cz + Math.sin(a) * 0.82;
      g.setTint(0.85 + rnd() * 0.1);
      lathe(g, [sx, y0, sz], stoolProf, 48, { a0: rnd() * 6, uv: 'world' });
      for (let i = 0; i < 14; i++) {
        const t = (i / 14) * Math.PI * 2, rr = 0.172;
        for (const hh of [0.075, 0.345]) lathe(g, [sx + Math.cos(t) * rr, y0 + hh, sz + Math.sin(t) * rr], [[0, -0.01], [0.009, -0.007], [0.012, 0], [0.009, 0.007], [0, 0.01]], 8, { uv: 'world' });
      }
      ctx.collision.addCylinder(sx, sz, 0.21, y0, y0 + 0.5);
    }
  }

  // ------------------------------------------------ walkable
  const walk = new MB();
  flatPoly(walk, plat, y0, 1);
  const stepQ = [[cx - 0.7, cz - Rp * cos30 + 0.02], [cx + 0.7, cz - Rp * cos30 + 0.02], [cx + 0.7, cz - Rp * cos30 - 0.38], [cx - 0.7, cz - Rp * cos30 - 0.38]];
  flatPoly(walk, stepQ, y0 - 0.15, 1);
  flatPoly(walk, sideStep(OPEN), y0 - 0.15, 1);
  ctx.collision.addWalkable(new THREE.Mesh(walk.geometry()));

  return { roof, ts };
}
