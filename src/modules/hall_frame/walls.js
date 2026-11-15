// hall_frame — masonry: 观音兜 gable walls (curved hood rising above the roof with a tiled coping),
// 垛头 piers under the eave corners with 砖细 heads, rear wall with door/window openings,
// grey-brick 勒脚 plinths (moss + splash grime), 砖细 dressed-brick door surrounds with an inscribed 砖额.
// Exterior plaster is tessellated so rain streaks run down from the coping / sills as vertex colour,
// with an algae + rising-damp band above the plinth and a few soft lime patch repairs (low contrast).
// Openings are left for hall_joinery to fill.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { panel, boxMM, loft, roundRect, shade, extrude, bandPolygon, scanPanel, plinthBlock, flipWinding, creased, finish } from './geom.js';
import { noise } from '../../core/util.js';

const V3 = THREE.Vector3;
const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Weathering colour function for an exterior plaster face in panel coords (a along the wall, b = height).
 * topFn(a): edge water runs from; streak: strength; sills: [{a0,a1,b}] (streaks below window sills);
 * patches: [{a,b,w,h}] soft lime repairs.
 */
function weatherFn({ topFn, plinth = 0.6, seed = 0, streak = 1, splash = 1, sills = [], patches = [], damp = 1, mould = 0, sillK = 1 }) {
  return (a, b) => {
    let dk = 0, gr = 0, warm = 0, light = 0, cool = 0;
    // rain streaks from the top edge: narrow columns, varied length, soft
    const top = topFn ? topFn(a) : 99;
    if (b < top + 0.05) {
      const n1 = noise.noise2(a * 9.0 + seed, 0.37), n3 = noise.noise2(a * 23.0 + seed * 1.7, 5.1), n2 = noise.noise2(a * 2.4 + seed, 9.3);
      const colm = sm(0.05, 0.75, 0.5 + 0.55 * n1 + 0.35 * n3);
      const len = 0.45 + 2.4 * (0.5 + 0.5 * n2);
      const d = Math.max(0, top - b);
      const s = colm * Math.exp(-d / len) * streak * (0.75 + 0.25 * noise.noise2(a * 40 + seed, b * 0.8));
      dk += 0.2 * s; gr += 0.04 * s;
      // broad, very faint wash below the edge
      dk += 0.05 * streak * Math.exp(-d / 1.2);
      // r3b: black-green mould blotches in the wet band right under the coping / eave edge
      if (mould > 0 && d < 1.2) {
        const bl = sm(0.52, 0.78, 0.5 + 0.5 * noise.noise2(a * 3.1 + seed * 2.3, b * 2.6 - seed)) * (0.6 + 0.4 * noise.noise2(a * 11 + seed, b * 9));
        const mk = mould * bl * Math.exp(-d / 0.45);
        dk += 0.22 * mk; gr += 0.12 * mk;
      }
    }
    for (const sl of sills) {
      if (b < sl.b && a > sl.a0 - 0.08 && a < sl.a1 + 0.08) {
        const d = sl.b - b;
        const e0 = Math.exp(-(((a - sl.a0) / 0.05) ** 2)), e1 = Math.exp(-(((a - sl.a1) / 0.05) ** 2));
        const mid = sm(sl.a0, sl.a0 + 0.1, a) * (1 - sm(sl.a1 - 0.1, sl.a1, a)) * (0.5 + 0.5 * noise.noise2(a * 17 + seed, 2.0));
        const s = (0.9 * (e0 + e1) + 0.4 * mid) * Math.exp(-d / 0.9) * sillK;
        dk += 0.2 * s; gr += 0.05 * s;
      }
    }
    // algae / splash band above the plinth, and a brownish rising-damp tide line
    const dd = b - plinth;
    if (dd > -0.02 && dd < 1.4) {
      const nb = noise.noise2(a * 1.6 + seed, 3.3), nc = noise.noise2(a * 6.1 + seed, b * 3.0);
      const h = (0.3 + 0.35 * (0.5 + 0.5 * nb)) * damp;
      const band = (1 - sm(0.0, h, dd)) * (0.6 + 0.4 * nc) * splash;
      dk += 0.12 * band; gr += 0.16 * band;
      const tide = Math.exp(-(((dd - h - 0.08) / 0.05) ** 2)) * 0.6 * damp * (0.5 + 0.5 * nc);
      warm += 0.08 * tide; dk += 0.04 * tide;
    }
    for (const p of patches) {
      // r3b: trowelled lime repairs with ragged edges, a touch whiter and cooler than the old wash, dirt-lined rim
      const wob = 0.12 * noise.noise2(a * 7.3 + p.a * 3, b * 6.1 + p.b * 5);
      const u = Math.abs(a - p.a) / p.w + wob, v = Math.abs(b - p.b) / p.h - wob;
      const m = (1 - sm(0.82, 0.92, u)) * (1 - sm(0.82, 0.92, v));
      const rim = Math.max(0, Math.min(1, m * (1 - m) * 4)) * 0.6;
      light += 0.075 * m; cool += 0.5 * m; dk += 0.05 * rim;
    }
    const k = 1 - dk + light;
    return [k * (1 + warm * 0.4 - gr * 0.6 - 0.012 * cool), k * (1 + gr * 0.1 - warm * 0.1), k * (1 - gr * 0.4 - warm * 0.6 + 0.02 * cool)];
  };
}

export async function buildWalls(ctx, S, B, r, opts = {}) {
  // r5: async with yields between the faces (the whole build was one ~600 ms synchronous task)
  const yieldNow = async () => { if (ctx.yield) await ctx.yield(); };
  const H = S.H, GW = S.GW, RW = S.RW;
  const res = { boxes: [], coping: [], copingDrip: [], crest: [], plaques: [] };
  const O = H.openings;
  const top = (z) => S.T(Math.abs(z)) + S.wzTv(Math.abs(z)) - 0.004;   // 望砖 top line (wall meets roof)
  const kinks = (za, zb) => { // sample z between za and zb incl. purlin kinks
    const zs = new Set([za, zb]);
    for (const p of H.purlins) if (p.z > Math.min(za, zb) && p.z < Math.max(za, zb)) zs.add(p.z);
    return [...zs].sort((a, b) => a - b);
  };
  // r3b: 砖细 (rubbed brick) is not showroom-clean: splash grime and green damp toward the foot, broad soft tone drift,
  // fine mottling, darker under the eave shelter top (soot / dust)
  const zxWeather = (g) => shade(g, (x, y, z) => {
    const splash = 1 - sm(0.0, 0.55, y), n = 0.5 + 0.5 * noise.noise2(x * 3.1 + z * 2.7, y * 4.3);
    const drift = 0.94 + 0.12 * (0.5 + 0.5 * noise.noise2(x * 0.9 + z * 1.1 + 7.7, y * 0.7));
    const fine = 0.96 + 0.08 * (0.5 + 0.5 * noise.noise2(x * 11 + z * 13, y * 17));
    const k = drift * fine * (1 - 0.24 * splash * (0.6 + 0.4 * n));
    return [k * (1 - 0.03 * splash), k * (1 + 0.01 * splash), k * (1 - 0.05 * splash)];
  });
  const add = (key, g) => { if (key === 'zx|ext' && g?.attributes?.color) zxWeather(g); B.add(key, g); };
  const PL = 0.6;   // 勒脚 height
  const intSoot = (x, y) => 1 - 0.16 * Math.min(1, Math.max(0, (y - 1.6) / 4.2));
  /** plinth with moss mask: dense at the foot, in patches, more on the north side and at corners */
  const mossFn = (north, seed, corners = []) => (a, y) => {
    let m = (1 - sm(0.0, 0.32 + 0.12 * noise.noise2(a * 1.3 + seed, 0.4), y)) * (0.55 + 0.45 * noise.noise2(a * 2.2 + seed, 1.1));
    for (const c of corners) m += 0.5 * Math.exp(-(((a - c) / 0.35) ** 2)) * (1 - sm(0.0, 0.5, y));
    m += 0.25 * sm(0.4, 0.6, y) * (0.5 + 0.5 * noise.noise2(a * 4.0 + seed, 7.0));     // under the plinth cap drip
    return Math.max(0, Math.min(1, m * (north ? 1.35 : 0.85)));
  };

  for (const sgn of [-1, 1]) {
    await yieldNow();
    const xi = sgn * GW.inner, xo = sgn * GW.outer, xh = sgn * GW.hoodInner;
    const d = O.gablePorchDoors; const dz0 = d.zr[0], dz1 = d.zr[1], dH = d.headY;
    const seed = sgn * 13.7;
    // 1. interior face (rooms): z -4.15 .. 2.80
    {
      const zs = kinks(RW.inner, 2.8);
      const ol = [[RW.inner, 0], [2.8, 0]];
      for (const z of zs.slice().reverse()) ol.push([z, top(z)]);
      // r3: tessellated, aged lime plaster (soot to the purlins, grime band instead of a painted 踢脚, patches,
      // hairline shrinkage cracks along the half-embedded 穿斗 columns)
      const dG = H.colDiameter.gable;
      const cols = H.gableColZ.filter((z) => z > RW.inner + 0.05 && z < 2.75).map((z) => [z - dG / 2 + 0.004, z + dG / 2 - 0.004]);
      const rI = rng2(sgn > 0 ? 501 : 733);
      const pat = [];
      for (let q = 0; q < 3; q++) pat.push({ a: RW.inner + 0.6 + rI() * 6.0, b: 0.5 + rI() * 2.4, w: 0.12 + 0.25 * rI(), h: 0.1 + 0.2 * rI() });
      const wfI = interiorWeather({ topFn: top, seed: seed + 40, ends: [RW.inner, 2.8], cols, patches: pat, plumes: [{ a: RW.inner + 1.5 + 4 * rI(), b: 1.7 }], north: false });
      add('pl|int', scanPanel(ol, [], 'x', xi, -sgn, wfI, { da: 0.04, rows: 90, warp: (t) => t ** 1.5 }));
      add('pl|int', crackStrips('x', xi, -sgn, wallCracks(rI, cols, [], top, 0.45)));
    }
    // 2. porch inner face with the door notch: z 2.80 .. 4.30 (sheltered)
    {
      const zs = kinks(2.8, GW.duoZ0);
      const ol = [[2.8, 0], [dz0, 0], [dz0, dH], [dz1, dH], [dz1, 0], [GW.duoZ0, 0]];
      for (const z of zs.slice().reverse()) ol.push([z, top(z)]);
      add('pl|ext', scanPanel(ol, [], 'x', xi, -sgn, weatherFn({ topFn: null, plinth: 0.0, seed: seed + 3, streak: 0, splash: 0.5, damp: 0.6, patches: [{ a: 3.5, b: 2.75, w: 0.25, h: 0.12 }] }), { da: 0.05, rows: 40 }));
      add('pl|ext', panel([[Math.min(xh, xi), 0], [Math.max(xh, xi), 0], [Math.max(xh, xi), top(GW.duoZ0)], [Math.min(xh, xi), top(GW.duoZ0)]], [], 'z', GW.duoZ0, -1));
    }
    // 3. 垛头 inner faces (front & rear), plaster above the plinth
    for (const zs of [[GW.duoZ0, GW.duoZ1], [-GW.duoZ1, RW.outer]]) {
      const [za, zb] = zs[0] < zs[1] ? zs : [zs[1], zs[0]];
      add('plg|ext', scanPanel([[za, PL], [zb, PL], [zb, top(zb)], [za, top(za)]], [], 'x', xh, -sgn, weatherFn({ topFn: () => 2.86, plinth: PL, seed: seed + za, streak: 0.5 }), { da: 0.04, rows: 40 }));
      add('brick|ext', plinthBlock(Math.min(xh - sgn * 0.015, xh + sgn * 0.01), Math.max(xh - sgn * 0.015, xh + sgn * 0.01), za, zb, PL, sgn > 0 ? 'x-' : 'x+', mossFn(zs[0] < 0, seed + 5)));
    }
    // 4. 垛头 end faces + 砖细 heads: base moulding, recessed 兜肚 field in a dressed-brick frame, 抛方 corbels
    for (const zs of [1, -1]) {
      const zf = zs * GW.duoZ1;
      const yH = 2.86;
      const xa = Math.min(xh, xo), xb = Math.max(xh, xo);
      add('plg|ext', scanPanel([[xa, PL], [xb, PL], [xb, yH], [xa, yH]], [], 'z', zf, zs, weatherFn({ topFn: () => yH, plinth: PL, seed: seed + zs * 3.1, streak: 1.1, damp: zs < 0 ? 1.3 : 1 }), { da: 0.03, rows: 50 }));
      add('brick|ext', plinthBlock(xa - 0.015, xb + 0.015, Math.min(zf - zs * 0.01, zf + zs * 0.015), Math.max(zf - zs * 0.01, zf + zs * 0.015), PL, zs > 0 ? 'z+' : 'z-', mossFn(zs < 0, seed + zs, [xa, xb])));
      {   // r3b: knocked, chipped arrises on the 垛头 shaft (most between knee and shoulder height, where people pass)
        const rc = rng2(7700 + Math.round(seed * 10) + zs * 31);
        const chips = (n) => { const L = []; for (let q = 0; q < n; q++) { const b = PL + 0.12 + (yH - PL - 0.3) * (rc() < 0.65 ? 0.12 + 0.45 * rc() : rc()); L.push({ b, h: 0.015 + 0.05 * rc(), d: 0.006 + 0.02 * rc() }); } return L; };
        const mirror = (L) => L.map((c) => ({ ...c, d: c.d * (0.5 + 0.6 * rc()), h: c.h * (0.8 + 0.3 * rc()) }));
        for (const [xc, inner] of [[xo, false], [xh, true]]) {
          const L = chips(inner ? 5 : 3);
          add('plg|ext', chipDecals('z', zf, zs, xc, xc === xo ? -sgn : sgn, L, rc));                      // on the end face
          add('plg|ext', chipDecals('x', xc, inner ? -sgn : sgn, zf, -zs, mirror(L), rc));                  // on the side face
        }
      }
      // r3: 垛头 head per 营造法原: 托浑 base course -> 兜肚 (moulded frame + carved relief: 团花 medallion, 岔角 corners)
      // -> 上枋 fillet -> three 飞砖 corbel courses (浑面 / 枭 / 浑面) -> 壶细口 flaring to the eave. The courses are
      // swept profiles wrapping the end face, the outer side (short return) and the porch-side face.
      const yT = top(GW.duoZ1) - 0.01;
      const zIn = zs > 0 ? GW.duoZ0 + 0.004 : RW.outer - 0.004;
      const P = [new V3(xo, 0, zf - zs * 0.16), new V3(xo, 0, zf), new V3(xh, 0, zf), new V3(xh, 0, zIn)];
      const Nn = [new V3(sgn, 0, 0), new V3(0, 0, zs), new V3(-sgn, 0, 0)];
      const rT = rng2(zs > 0 ? (sgn > 0 ? 91 : 57) : (sgn > 0 ? 23 : 77));
      let yc = yH;
      const course = (prof, h) => {
        const y0 = yc, tone = 0.95 + 0.08 * rT();
        const g = sweepMould(prof, P.map((p) => new V3(p.x, y0, p.z)), Nn);
        // soffit grime, dust on the top ledge
        shade(g, (x, y, z) => {
          const b = (y - y0) / h, st = sm(0.25, 0.85, 0.5 + 0.5 * noise.noise2((x + z) * 21 + sgn * 5 + zs, y0 * 3.1));
          const k = tone * (0.82 + 0.18 * sm(0.0, 0.35, b)) * (b > 0.97 ? 0.9 : 1) * (1 - 0.13 * st);
          return [k, k * 0.995, k * 0.985];
        });
        add('zx|ext', g);
        yc += h;
      };
      // body behind the head (its end face is the 兜肚 field); sides tucked 2 mm behind the side plaster
      add('zx|ext', shade(boxMM(xa + 0.002, yH, zf - zs * 0.3, xb - 0.002, yT, zf, 0.003, 'x'), () => 0.93));
      // 托浑 base
      const pBase = [[0, 0], [0.008, 0], [0.008, 0.012]];
      for (let k = 0; k <= 8; k++) { const t = k / 8; pBase.push([0.012 + 0.02 * Math.sin(Math.PI * t), 0.014 + 0.046 * t]); }
      pBase.push([0.012, 0.066], [0.012, 0.072], [0.018, 0.074], [0.018, 0.08], [0, 0.08]);
      course(pBase, 0.08);
      // 兜肚 panels: end face + porch-side face
      const yP0 = yc, hD = 0.07, hC = 0.055 + 0.05 + 0.055, hF = 0.03;
      const yP1 = yT - hD - hC - hF;
      const up = new V3(0, 1, 0);
      duPanel(add, new V3(xa + 0.012, yP0, zf), new V3(1, 0, 0), up, new V3(0, 0, zs), xb - xa - 0.024, yP1 - yP0, rT);
      {
        const z0 = Math.min(zf - zs * 0.03, zIn + zs * 0.03), z1 = Math.max(zf - zs * 0.03, zIn + zs * 0.03);
        add('zx|ext', shade(boxMM(xh, yP0, z0, xh - sgn * 0.004, yP1, z1, 0.0015, 'z'), () => 0.92));
        duPanel(add, new V3(xh - sgn * 0.004, yP0, z0), new V3(0, 0, 1), up, new V3(-sgn, 0, 0), z1 - z0, yP1 - yP0, rT);
      }
      yc = yP1;
      course([[0, 0], [0.02, 0], [0.02, hF], [0, hF]], hF);                      // 上枋 fillet (亚面)
      const pC1 = [[0, 0], [0.024, 0], [0.024, 0.01]];
      for (let k = 1; k <= 8; k++) { const th = -Math.PI / 2 + (Math.PI / 2) * k / 8; pC1.push([0.024 + 0.024 * Math.cos(th), 0.044 + 0.034 * Math.sin(th)]); }
      pC1.push([0.048, 0.055], [0, 0.055]);
      course(pC1, 0.055);                                                        // 飞砖 1: 浑面
      const pC2 = [[0, 0], [0.05, 0]];
      for (let k = 1; k <= 8; k++) { const th = Math.PI - (Math.PI / 2) * k / 8; pC2.push([0.076 + 0.026 * Math.cos(th), 0.04 * Math.sin(th)]); }
      pC2.push([0.076, 0.05], [0, 0.05]);
      course(pC2, 0.05);                                                         // 飞砖 2: 枭 (cove)
      const pC3 = [[0, 0], [0.079, 0], [0.079, 0.008]];
      for (let k = 1; k <= 8; k++) { const th = -Math.PI / 2 + (Math.PI / 2) * k / 8; pC3.push([0.079 + 0.022 * Math.cos(th), 0.04 + 0.032 * Math.sin(th)]); }
      pC3.push([0.101, 0.055], [0, 0.055]);
      course(pC3, 0.055);                                                        // 飞砖 3: 浑面
      const hTop = yT - yc + 0.012;
      const pD = [[0, 0], [0.101, 0], [0.101, 0.006], [0.088, 0.012]];
      for (let k = 1; k <= 10; k++) { const t = k / 10; pD.push([0.088 + 0.05 * t * t, 0.012 + (hTop - 0.02) * t]); }
      pD.push([0.138, hTop], [0, hTop]);
      course(pD, hTop);                                                          // 壶细口 flaring to the eave
    }
    await yieldNow();
    // 5. outer face with door notch, eave steps and the hood curve
    {
      const ol = [[-GW.duoZ1, PL], [dz0, PL], [dz0, dH], [dz1, dH], [dz1, PL], [GW.duoZ1, PL], [GW.duoZ1, top(GW.duoZ1)], [GW.hoodFoot, top(GW.hoodFoot)]];
      const n = 90;
      for (let i = 0; i <= n; i++) { const z = GW.hoodFoot - (2 * GW.hoodFoot) * (i / n); ol.push([z, S.hoodY(z)]); }
      ol.push([-GW.hoodFoot, top(GW.hoodFoot)], [-GW.duoZ1, top(GW.duoZ1)]);
      const topFn = (a) => (Math.abs(a) < GW.hoodFoot ? S.hoodY(a) - 0.07 : top(a) - 0.6);   // eaves shelter the corners
      // r3b: streaks from the 砖额's lower corners and the door-head ends, mould under the coping, ragged repairs, cracks
      const zcD = (dz0 + dz1) / 2;
      const wf = weatherFn({ topFn, plinth: PL, seed, streak: 1.25, damp: 1.1, mould: 1.0,
        sills: [{ a0: dz0 - 0.13, a1: dz1 + 0.13, b: -1 }, { a0: zcD - 0.47, a1: zcD + 0.47, b: dH + 0.15 }, { a0: dz0 - 0.14, a1: dz1 + 0.14, b: dH + 0.14 }],
        patches: [{ a: -1.6 + sgn * 0.4, b: 1.9, w: 0.45, h: 0.3 }, { a: 2.2, b: 3.6, w: 0.3, h: 0.5 }, { a: -3.3, b: 1.1, w: 0.22, h: 0.18 },
          { a: 3.4 - sgn * 0.5, b: 2.4, w: 0.6, h: 0.42 }, { a: -0.6, b: 4.6, w: 0.5, h: 0.35 }] });
      add('plg|ext', scanPanel(ol, [], 'x', xo, sgn, wf, { da: 0.032, rows: 96 }));
      {
        const rC = rng2(4401 + seed * 7);
        const extra = [];
        for (let q = 0; q < 5; q++) extra.push({ a: -3.8 + 7.6 * rC(), b: 1.0 + 3.2 * rC(), ang: Math.PI / 2 + (rC() - 0.5) * 1.6, len: 0.25 + 0.7 * rC() });
        // r5 (detail#25): settlement cracks rising from the plinth line, map-crazing in two small patches near the foot
        for (let q = 0; q < 3; q++) extra.push({ a: -3.6 + 7.2 * rC(), b: PL + 0.02, ang: Math.PI / 2 + (rC() - 0.5) * 0.9, len: 0.2 + 0.45 * rC() });
        const craze = [{ a: -2.8 + 2.0 * rC(), b: PL + 0.2 + 0.25 * rC(), r: 0.12 + 0.08 * rC() }, { a: 1.2 + 2.2 * rC(), b: PL + 0.15 + 0.3 * rC(), r: 0.1 + 0.08 * rC() }];
        add('plg|ext', crackStrips('x', xo, sgn, wallCracks(rC, [], [{ a0: dz0 - 0.14, a1: dz1 + 0.14, b0: -1, b1: dH + 0.14 }, { a0: zcD - 0.47, a1: zcD + 0.47, b0: dH + 0.15, b1: dH + 0.61 }], topFn, 0.6, extra, craze)));
      }
      // plinth along the outer face (stops at the door)
      const xA = Math.min(xo - sgn * 0.01, xo + sgn * 0.015), xB = Math.max(xo - sgn * 0.01, xo + sgn * 0.015);
      add('brick|ext', plinthBlock(xA, xB, -GW.duoZ1 - 0.015, dz0 - 0.13, PL, sgn > 0 ? 'x+' : 'x-', mossFn(false, seed + 9, [-GW.duoZ1, dz0 - 0.13])));
      add('brick|ext', plinthBlock(xA, xB, dz1 + 0.13, GW.duoZ1 + 0.015, PL, sgn > 0 ? 'x+' : 'x-', mossFn(false, seed + 11, [dz1 + 0.13, GW.duoZ1])));
    }
    // 6. hood inner face (towards the roof) and hood end faces
    {
      const n = 90, ol = [];
      for (let i = 0; i <= n; i++) { const z = -GW.hoodFoot + (2 * GW.hoodFoot) * (i / n); ol.push([z, S.G(z) - 0.03]); }
      for (let i = 0; i <= n; i++) { const z = GW.hoodFoot - (2 * GW.hoodFoot) * (i / n); ol.push([z, S.hoodY(z)]); }
      const tileLine = (a) => S.Gt(a);
      const wf0 = weatherFn({ topFn: (a) => S.hoodY(a) - 0.07, plinth: 0, seed: seed + 21, streak: 1.2, splash: 0, damp: 0 });
      const wf = (a, b) => {   // + moss / damp grime where the wall meets the tiles
        const c = wf0(a, b), m = (1 - sm(0.0, 0.35, b - tileLine(a))) * (0.6 + 0.4 * noise.noise2(a * 3 + seed, 1));
        return [c[0] * (1 - 0.3 * m), c[1] * (1 - 0.22 * m), c[2] * (1 - 0.38 * m)];
      };
      add('plg|ext', scanPanel(ol, [], 'x', xh, -sgn, wf, { da: 0.035, rows: 40 }));
      for (const zs of [1, -1]) {
        const xa = Math.min(xh, xo), xb = Math.max(xh, xo), zf = zs * GW.hoodFoot;
        add('plg|ext', panel([[xa, top(GW.hoodFoot) - 0.02], [xb, top(GW.hoodFoot) - 0.02], [xb, S.hoodY(zf)], [xa, S.hoodY(zf)]], [], 'z', zf, zs));
      }
    }
    // 7. porch door: 砖细 reveals, moulded mitred frames on both faces, 砖额 plaque on the outer face
    {
      const xa = Math.min(xi, xo), xb = Math.max(xi, xo);
      add('zx|ext', panel([[xa, 0], [xb, 0], [xb, dH], [xa, dH]], [], 'z', dz0, 1));
      add('zx|ext', panel([[xa, 0], [xb, 0], [xb, dH], [xa, dH]], [], 'z', dz1, -1));
      add('zx|ext', panel([[xa, dz0], [xb, dz0], [xb, dz1], [xa, dz1]], [], 'y', dH, -1));
      // moulding profile (d = distance out from the opening edge in the wall plane, h = projection from the face)
      const prof = [[-0.004, 0], [-0.004, 0.016], [0.006, 0.026], [0.02, 0.028]];
      for (let i = 0; i <= 6; i++) { const a = Math.PI * (1 - i / 6); prof.push([0.032 + 0.012 * Math.cos(a), 0.028 + 0.012 * Math.sin(a)]); }
      prof.push([0.048, 0.022], [0.056, 0.02], [0.13, 0.02], [0.138, 0.012], [0.14, 0], [0.13, -0.002], [0.0, -0.002]);
      for (const [xf, s2, yb] of [[xo, sgn, PL], [xi, -sgn, 0]]) {
        add('zx|ext', mitreFrame([[dz0, yb], [dz0, dH], [dz1, dH], [dz1, yb]], prof, 'x', xf, s2));
      }
      // 砖额 on the outer face, above the frame: recessed field with a raised border, inscribed tablet
      {
        const yP0 = dH + 0.2, yP1 = Math.min(top(dz0) - 0.18, dH + 0.56), zc = (dz0 + dz1) / 2, hw = 0.42;
        const xf = xo + sgn * 0.002;
        const xr = (k) => xf + sgn * k;
        add('zx|ext', boxMM(Math.min(xr(0), xr(0.03)), yP0 - 0.05, zc - hw - 0.05, Math.max(xr(0), xr(0.03)), yP1 + 0.05, zc + hw + 0.05, 0.008, 'z'));
        add('zx|ext', boxMM(Math.min(xr(0.02), xr(0.045)), yP0 - 0.03, zc - hw - 0.03, Math.max(xr(0.02), xr(0.045)), yP1 + 0.03, zc + hw + 0.03, 0.006, 'z'));
        // r3: read right to left; the west door no longer repeats the moon gate's 通幽. Small 上款 (date) / 下款 (signature) + seal.
        res.plaques.push({ x: xr(0.045), s: sgn, z: zc, y0: yP0, y1: yP1, w: 2 * hw, text: sgn < 0 ? '引勝' : '攬秀',
          opts: { shang: sgn < 0 ? '萬曆乙未秋' : '萬曆乙未春', xia: '聽雨主人題', seal: sgn < 0 ? '聽雨' : '園主' } });
      }
    }
    // 8. 观音兜 coping: lime bed, 砖细 bands, end scrolls; tiles are instanced (res.coping, res.crest)
    {
      const pts = [];
      const n = 160;
      const zE = GW.hoodFoot - 0.03;
      for (let i = 0; i <= n; i++) { const z = -zE + (2 * zE) * (i / n); pts.push(new V3(sgn * GW.xc, S.hoodY(z), z)); }
      const tangent = (i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)]; return new V3().subVectors(b, a).normalize(); };
      const st = (off, sec) => pts.map((p, i) => {
        const t = tangent(i);
        const ny = new V3(0, t.z, -t.y);
        return { c: p.clone().addScaledVector(ny, off[1]).add(new V3(off[0], 0, 0)), ax: new V3(1, 0, 0), ay: ny, pts: sec };
      });
      const halfW = (GW.outer - GW.hoodInner) / 2;
      const run = halfW + 0.03;
      add('lime|ext', shade(loft(st([0, 0], [[-run, -0.065], [run, -0.065], [run + 0.004, 0.0], [0.03, 0.105], [-0.03, 0.105], [-run - 0.004, 0.0]])), (x, y, z) => 0.8 + 0.1 * noise.noise2(z * 3, y)));
      // crest line for the instanced cover-tile roll
      res.crest.push(pts.map((p, i) => { const t = tangent(i); return { p: p.clone().addScaledVector(new V3(0, t.z, -t.y), 0.082), t, n: new V3(0, t.z, -t.y) }; }));
      // 砖细 'line' bands below the coping on both faces
      for (const s2 of [-1, 1]) add('zx|ext', loft(st([s2 * (halfW + 0.012), -0.12], roundRect(0.03, 0.07, 0.008, 2))));
      // upturned end scrolls where the coping meets the eave
      for (const ze of [-1, 1]) {
        const z0 = ze * zE, y0 = S.hoodY(z0);
        const cl = [[-0.16, 0.065], [-0.06, 0.068], [0.006, 0.082], [0.04, 0.112], [0.047, 0.148], [0.032, 0.174], [0.008, 0.183], [-0.01, 0.172], [-0.008, 0.155], [0.006, 0.151]];
        const band = bandPolygon(cl, (t) => 0.036 - 0.021 * t).map(([a, b]) => [z0 + ze * a, y0 + b]);
        add('lime|ext', extrude(band, 0.17, 'zy', [sgn * GW.xc, 0, 0], { bevel: 0.009, bevelSegments: 2, crease: 1.0 }));
        add('lime|ext', boxMM(sgn * GW.xc - halfW, y0 - 0.06, z0 - ze * 0.1, sgn * GW.xc + halfW, y0 + 0.03, z0 + ze * 0.015, 0.012, 'z'));
      }
      // coping tile placements (along the curve every half lane), both sides
      let acc = 0, next = 0.06, kind = 0;
      for (let i = 1; i < pts.length; i++) {
        acc += pts[i].distanceTo(pts[i - 1]);
        if (acc < next) continue;
        next += S.LANE / 2; kind ^= 1;
        const p = pts[i];
        const t = tangent(i);
        const ny = new V3(0, t.z, -t.y);
        if (Math.abs(p.z) > zE - 0.2) continue;
        for (const s2 of [-1, 1]) res.coping.push({ p: p.clone(), t, n: ny, side: s2, kind, gable: sgn, halfW });
      }
      const line = [];
      for (let i = 0; i <= 16; i++) { const z = -GW.hoodFoot + 0.1 + (2 * GW.hoodFoot - 0.2) * (i / 16); line.push([sgn * GW.xc + sgn * (halfW + 0.07), S.hoodY(z) - 0.05, z]); }
      res.copingDrip.push(line);
    }
    // collision (local; converted to world by caller)
    res.boxes.push([[Math.min(xi, xo), 0, -GW.duoZ1], [Math.max(xi, xo), 4.2, dz0]]);
    res.boxes.push([[Math.min(xh, xo), 0, dz1], [Math.max(xh, xo), 4.2, GW.duoZ1]]);
    res.boxes.push([[Math.min(xh, xo), 0, -GW.duoZ1], [Math.max(xh, xo), 4.2, -GW.duoZ0]]);
    res.boxes.push([[Math.min(xi, xo), dH, dz0], [Math.max(xi, xo), 4.2, dz1]]);
  }

  await yieldNow();
  // ================================================================ rear wall
  {
    const zi = RW.inner, zo = RW.outer;
    const dr = O.rearDoor, wr = O.rearWindows;
    const yTi = top(zi), yTo = top(zo);
    const wins = wr.centersXr.map((c) => [c - wr.width / 2, c + wr.width / 2]);
    // inner face (rooms): door notch + window holes
    {
      const ol = [[-GW.inner, 0], [dr.xr[0], 0], [dr.xr[0], dr.headY], [dr.xr[1], dr.headY], [dr.xr[1], 0], [GW.inner, 0], [GW.inner, yTi], [-GW.inner, yTi]];
      const holes = wins.map(([a, b]) => [[a, wr.sillY], [b, wr.sillY], [b, wr.headY], [a, wr.headY]]);
      const dE = H.colDiameter.eave, hc = Math.sqrt(Math.max(0, (dE / 2) ** 2 - (zi - (-4.2)) ** 2));
      const cols = [-2.25, 2.25].map((x) => [x - hc + 0.004, x + hc - 0.004]);
      const rI = rng2(919);
      const pat = [{ a: -4.9, b: 1.4, w: 0.3, h: 0.22 }, { a: 1.3, b: 2.6, w: 0.22, h: 0.16 }, { a: 5.2, b: 0.7, w: 0.18, h: 0.14 }, { a: -1.5, b: 3.2, w: 0.4, h: 0.2 }];
      const opn = wins.map(([a, b]) => ({ a0: a, a1: b, b0: wr.sillY, b1: wr.headY }));
      const wfI = interiorWeather({ topFn: () => yTi, seed: 91, ends: [-GW.inner, GW.inner], cols, patches: pat, north: true,
        doors: [{ a0: dr.xr[0], a1: dr.xr[1], h: dr.headY }], windows: opn, plumes: [{ a: 4.9, b: 1.5 }, { a: -3.1, b: 1.6 }] });
      add('pl|int', scanPanel(ol, holes, 'z', zi, 1, wfI, { da: 0.04, rows: 80, warp: (t) => t ** 1.5 }));
      add('pl|int', crackStrips('z', zi, 1, wallCracks(rI, cols, opn.concat([{ a0: dr.xr[0], a1: dr.xr[1], b0: -1, b1: dr.headY }]), () => yTi, 0.5)));
    }
    await yieldNow();
    // outer face (north: damp; sheltered top under the 1.1 m eave, streaks from the window sills)
    {
      const X = GW.hoodInner;
      const holes = wins.map(([a, b]) => [[a, wr.sillY], [b, wr.sillY], [b, wr.headY], [a, wr.headY]]);
      // r5 (arch#6): this face sits under a 1.1 m eave, so rain never reaches the upper wall: no run-off streaks or
      // mould from the eave line, only a light splash / damp band <= ~0.3 m over the plinth and faint drips under the
      // window sills (condensation), plus cracks and repairs
      const wf = weatherFn({ topFn: () => yTo - 0.4, plinth: PL, seed: 77, streak: 0, splash: 0.8, damp: 0.5, mould: 0, sillK: 0.35,
        sills: wins.map(([a, b]) => ({ a0: a - 0.06, a1: b + 0.06, b: wr.sillY - 0.07 })).concat([{ a0: dr.xr[0] - 0.13, a1: dr.xr[1] + 0.13, b: -1 }]),
        patches: [{ a: -1.7, b: 1.5, w: 0.5, h: 0.35 }, { a: 2.1, b: 2.9, w: 0.3, h: 0.25 }, { a: 5.0, b: 1.2, w: 0.25, h: 0.2 }] });
      add('plr|ext', scanPanel([[-X, PL], [dr.xr[0], PL], [dr.xr[0], dr.headY], [dr.xr[1], dr.headY], [dr.xr[1], PL], [X, PL], [X, yTo], [-X, yTo]], holes, 'z', zo, -1, wf, { da: 0.035, rows: 64 }));
      {   // r3b: hairline cracks from the opening corners + a few settlement cracks
        const rC = rng2(5303);
        const extra = [];
        for (let q = 0; q < 6; q++) extra.push({ a: -5.2 + 10.4 * rC(), b: 0.9 + 1.8 * rC(), ang: Math.PI / 2 + (rC() - 0.5) * 1.4, len: 0.2 + 0.6 * rC() });
        for (let q = 0; q < 3; q++) extra.push({ a: -5.0 + 10.0 * rC(), b: PL + 0.02, ang: Math.PI / 2 + (rC() - 0.5) * 0.9, len: 0.2 + 0.4 * rC() });
        const craze = [{ a: -4.4 + 1.5 * rC(), b: PL + 0.22, r: 0.14 }, { a: 3.2 + 1.5 * rC(), b: PL + 0.3, r: 0.11 }];
        const opR = wins.map(([a, b]) => ({ a0: a - 0.06, a1: b + 0.06, b0: wr.sillY - 0.07, b1: wr.headY + 0.07 })).concat([{ a0: dr.xr[0] - 0.13, a1: dr.xr[1] + 0.13, b0: -1, b1: dr.headY + 0.13 }]);
        add('plr|ext', crackStrips('z', zo, -1, wallCracks(rC, [], opR, () => yTo, 0.55, extra, craze)));
      }
      add('brick|ext', plinthBlock(-X, dr.xr[0] - 0.13, zo - 0.015, zo + 0.01, PL, 'z-', mossFn(true, 31, [-X, dr.xr[0] - 0.13])));
      add('brick|ext', plinthBlock(dr.xr[1] + 0.13, X, zo - 0.015, zo + 0.01, PL, 'z-', mossFn(true, 37, [dr.xr[1] + 0.13, X])));
    }
    // reveals
    const zA = Math.min(zi, zo), zB = Math.max(zi, zo);
    add('zx|ext', panel([[zA, 0], [zB, 0], [zB, dr.headY], [zA, dr.headY]], [], 'x', dr.xr[0], 1));
    add('zx|ext', panel([[zA, 0], [zB, 0], [zB, dr.headY], [zA, dr.headY]], [], 'x', dr.xr[1], -1));
    add('zx|ext', panel([[dr.xr[0], zA], [dr.xr[1], zA], [dr.xr[1], zB], [dr.xr[0], zB]], [], 'y', dr.headY, -1));
    for (const [a, b] of wins) {
      add('pl|int', panel([[zA, wr.sillY], [zB, wr.sillY], [zB, wr.headY], [zA, wr.headY]], [], 'x', a, 1));
      add('pl|int', panel([[zA, wr.sillY], [zB, wr.sillY], [zB, wr.headY], [zA, wr.headY]], [], 'x', b, -1));
      add('pl|int', panel([[a, zA], [b, zA], [b, zB], [a, zB]], [], 'y', wr.headY, -1));
      // granite sill projecting outside (weathered, mossy top edge), plaster sill inside
      add('stone|ext', plinthBlock(a - 0.06, b + 0.06, zo - 0.07, zi - 0.1, 0.074, 'z-', (aa, y) => 0.25 * sm(0.04, 0.074, y) * (0.5 + 0.5 * noise.noise2(aa * 5, 2))).translate(0, wr.sillY - 0.07, 0));
      add('pl|int', panel([[a, zi - 0.1], [b, zi - 0.1], [b, zi], [a, zi]], [], 'y', wr.sillY, 1));
    }
    // 砖细 frames on the exterior (moulded, mitred)
    const prof = [[-0.004, 0], [-0.004, 0.012], [0.006, 0.02], [0.02, 0.022], [0.026, 0.03], [0.034, 0.032], [0.042, 0.03], [0.046, 0.022], [0.12, 0.022], [0.128, 0.012], [0.13, 0], [0.12, -0.002], [0, -0.002]];
    add('zx|ext', mitreFrame([[dr.xr[0], PL], [dr.xr[0], dr.headY], [dr.xr[1], dr.headY], [dr.xr[1], PL]], prof, 'z', zo, -1));
    for (const [a, b] of wins) add('zx|ext', mitreFrame([[a, wr.sillY], [a, wr.headY], [b, wr.headY], [b, wr.sillY], [a, wr.sillY]], prof, 'z', zo, -1, true));
    // collision
    res.boxes.push([[-GW.inner, 0, zo], [dr.xr[0], 4.2, zi]]);
    res.boxes.push([[dr.xr[1], 0, zo], [GW.inner, 4.2, zi]]);
    res.boxes.push([[dr.xr[0], dr.headY, zo], [dr.xr[1], 4.2, zi]]);
  }
  return res;
}

// ---------------------------------------------------------------------------------- r3 interior plaster ageing
/**
 * r3: sweep a moulding profile [[a, b], ...] (a = projection along the mitred outward offset, b = height along `up`)
 * along the polyline P (V3[]) whose segments have outward normals nrm (V3[], one per segment); square end caps.
 */
function sweepMould(prof, P, nrm, up = new V3(0, 1, 0)) {
  const n = P.length;
  const A = P.map((p, i) => {
    if (i === 0) return nrm[0].clone();
    if (i === n - 1) return nrm[nrm.length - 1].clone();
    const n0 = nrm[i - 1], n1 = nrm[i];
    return n0.clone().add(n1).multiplyScalar(1 / (1 + n0.dot(n1)));
  });
  const U = [0]; for (let i = 1; i < n; i++) U.push(U[i - 1] + P[i].distanceTo(P[i - 1]));
  const Vv = [0]; for (let j = 1; j < prof.length; j++) Vv.push(Vv[j - 1] + Math.hypot(prof[j][0] - prof[j - 1][0], prof[j][1] - prof[j - 1][1]));
  const at = (i, j) => P[i].clone().addScaledVector(A[i], prof[j][0]).addScaledVector(up, prof[j][1]);
  const T0 = P[1].clone().sub(P[0]);
  const flip = T0.clone().cross(up).dot(nrm[0]) < 0;
  const pos = [], uv = [];
  const tri = (a, b, c, ua, ub, uc) => {
    if (flip) { [b, c] = [c, b]; [ub, uc] = [uc, ub]; }
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z); uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  };
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < prof.length - 1; j++) {
    const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
    const ua = [U[i], Vv[j]], ub = [U[i + 1], Vv[j]], uc = [U[i + 1], Vv[j + 1]], ud = [U[i], Vv[j + 1]];
    tri(a, b, c, ua, ub, uc); tri(a, c, d, ua, uc, ud);
  }
  // end caps (profile polygon), facing away from the run
  const cont = prof.map((q) => new THREE.Vector2(q[0], q[1]));
  const faces = THREE.ShapeUtils.triangulateShape(cont, []);
  for (const [i, dir] of [[0, P[0].clone().sub(P[1])], [n - 1, P[n - 1].clone().sub(P[n - 2])]]) {
    for (const f of faces) {
      const [a, b, c] = f.map((k) => at(i, k));
      const nn = b.clone().sub(a).cross(c.clone().sub(a));
      const ua = [prof[f[0]][0], prof[f[0]][1]], ub = [prof[f[1]][0], prof[f[1]][1]], uc = [prof[f[2]][0], prof[f[2]][1]];
      const sw = (nn.dot(dir) < 0) !== flip;      // tri() swaps again when flip is set
      if (sw) tri(a, c, b, ua, uc, ub); else tri(a, b, c, ua, ub, uc);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return finish(creased(g, 0.6));
}
/** r3: a relief piece: shape in face coords (u along U, v along V) raised h out of the face along N (embedded 2 mm). */
function relief(shape, h, O, U, V, N, bevel = 0.003) {
  const sh = Array.isArray(shape) ? new THREE.Shape(shape.map((p) => new THREE.Vector2(p[0], p[1]))) : shape;
  const embed = 0.002, bev = Math.min(bevel, (h + embed) * 0.4);
  const g = new THREE.ExtrudeGeometry(sh, { depth: Math.max(1e-4, h + embed - 2 * bev), bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev, bevelOffset: -bev, bevelSegments: 2, curveSegments: 10, steps: 1 });
  g.translate(0, 0, -embed + bev);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(U, V, N).setPosition(O));
  let ng = g.index ? g.toNonIndexed() : g;
  ng.deleteAttribute('normal');
  if (U.clone().cross(V).dot(N) < 0) flipWinding(ng);
  ng = finish(creased(ng, 0.7));
  // crevice grime at the foot of the relief, lighter worn high points
  return shade(ng, (x, y, z) => { const w = (x - O.x) * N.x + (y - O.y) * N.y + (z - O.z) * N.z; return 0.8 + 0.24 * sm(0.0, Math.max(0.003, h), w); });
}
const rectPts = (u0, v0, u1, v1) => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
function ringShape(o, i) {
  const sh = new THREE.Shape(o.map((p) => new THREE.Vector2(p[0], p[1])));
  sh.holes.push(new THREE.Path(i.slice().reverse().map((p) => new THREE.Vector2(p[0], p[1]))));
  return sh;
}
const polar = (cu, cv, n, fn) => { const p = []; for (let k = 0; k < n; k++) { const a = (k / n) * Math.PI * 2; const r = fn(a); p.push([cu + r * Math.cos(a), cv + r * Math.sin(a)]); } return p; };
/**
 * r3: 兜肚 carved brick panel on a pier face: moulded frame (two steps), inner bead, 团花 medallion (ring, 8-petal
 * rosette, inner rosette, boss), 如意 岔角 in the four corners and short 卷草 scrolls. O = lower-left corner.
 */
function duPanel(add, O, U, V, N, W, Hh, R) {
  const fw = 0.03, bd = 0.007;
  add('zx|ext', relief(ringShape(rectPts(0, 0, W, Hh), rectPts(fw, fw, W - fw, Hh - fw)), 0.013, O, U, V, N, 0.005));
  add('zx|ext', relief(ringShape(rectPts(fw + 0.005, fw + 0.005, W - fw - 0.005, Hh - fw - 0.005), rectPts(fw + 0.005 + bd, fw + 0.005 + bd, W - fw - 0.005 - bd, Hh - fw - 0.005 - bd)), 0.006, O, U, V, N, 0.0025));
  const cu = W / 2, cv = Hh / 2, Rm = Math.min(W - 2 * fw, Hh - 2 * fw) * 0.36;
  add('zx|ext', relief(ringShape(polar(cu, cv, 48, () => Rm), polar(cu, cv, 48, () => Rm * 0.86)), 0.006, O, U, V, N, 0.002));
  const rot = R() * 0.4;
  add('zx|ext', relief(polar(cu, cv, 96, (a) => Rm * 0.76 * (0.5 + 0.5 * Math.abs(Math.cos(4 * (a + rot))) ** 0.6)), 0.008, O, U, V, N, 0.0035));
  add('zx|ext', relief(polar(cu, cv, 64, (a) => Rm * 0.44 * (0.55 + 0.45 * Math.abs(Math.cos(4 * (a + rot) + Math.PI / 2)) ** 0.7)), 0.011, O, U, V, N, 0.003));
  add('zx|ext', relief(polar(cu, cv, 24, () => Rm * 0.13), 0.014, O, U, V, N, 0.004));
  // 如意 岔角: three-lobed corner pieces inside the bead, each with a small boss
  // (cloud fan: three rounded lobes between the bead arms, a raised inner fan on top)
  const ci = fw + 0.005 + bd + 0.004, L = Math.min(W - 2 * ci, Hh - 2 * ci) * 0.34;
  for (const [u0, du] of [[ci, 1], [W - ci, -1]]) for (const [v0, dv] of [[ci, 1], [Hh - ci, -1]]) {
    for (const [sc, hh] of [[1, 0.006], [0.56, 0.0095]]) {
      const pts = [[u0, v0]];
      for (let k = 0; k <= 36; k++) { const ph = (k / 36) * Math.PI / 2; const rr = L * sc * (0.5 + 0.5 * Math.abs(Math.sin(6 * ph)) ** 0.7); pts.push([u0 + du * rr * Math.cos(ph), v0 + dv * rr * Math.sin(ph)]); }
      add('zx|ext', relief(pts, hh, O, U, V, N, 0.0028));
    }
  }
  // short 卷草 scrolls left and right of the medallion
  for (const s of [-1, 1]) {
    const gap = W / 2 - fw - Rm, r0 = Math.min(gap * 0.36, Hh * 0.12);
    if (r0 < 0.008) continue;
    const c0u = cu + s * (Rm + gap * 0.5), band = [];
    for (let k = 0; k <= 30; k++) { const t = k / 30, a = t * Math.PI * 1.6, rr = r0 * (1 - 0.55 * t); band.push([c0u + s * rr * Math.cos(a), cv + rr * Math.sin(a)]); }
    add('zx|ext', relief(bandPolygon(band, 0.006), 0.006, O, U, V, N, 0.002));
  }
}
function rng2(seed) { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
/**
 * Interior lime plaster weathering in panel coords (a along the wall, b above the floor) -> [r,g,b] multiplier on a
 * warm off-white base: room-scale mottling, yellowing + smoke soot rising to the purlins (25-30 % at the top),
 * soot plumes above old lamp places, dusty corners / column junctions, a grimy, scuffed foot band (replaces the
 * painted 踢脚), hand smudges at door and window jambs, whiter lime patch repairs, rising damp on the north wall.
 */
function interiorWeather({ topFn, seed = 0, ends = [], cols = [], patches = [], plumes = [], doors = [], windows = [], north = false }) {
  return (a, b) => {
    const n1 = noise.noise2(a * 0.62 + seed, b * 0.7 - seed), n2 = noise.noise2(a * 2.1 - seed, b * 2.3 + seed * 0.7), n3 = noise.noise2(a * 7.3 + seed, b * 6.1);
    let k = 1 + 0.055 * n1 + 0.03 * n2 + 0.012 * n3;                  // trowelled lime is never even
    let warm = 0.02 + 0.02 * (0.5 + 0.5 * n1);                         // yellowed lime wash
    const yt = topFn ? topFn(a) : 5;
    // smoke: rises and collects under the roof, clouded
    const s = sm(1.7, yt, b) ** 1.3 * (0.8 + 0.35 * (0.5 + 0.5 * noise.noise2(a * 0.9 + 3 * seed, b * 0.5)));
    let soot = 0.34 * s;
    for (const p of plumes) {
      const dx = (a - p.a) / (0.35 + 0.22 * Math.max(0, b - p.b)), up = sm(p.b - 0.1, p.b + 0.6, b);
      soot += 0.11 * up * Math.exp(-dx * dx) * (0.75 + 0.25 * n2);
    }
    // corners and column junctions gather dust and cobweb grime, more toward the top
    let dust = 0;
    for (const e of ends) dust += Math.exp(-(((a - e) / 0.22) ** 2)) * (0.05 + 0.1 * sm(1.5, yt, b));
    for (const [c0, c1] of cols) dust += (Math.exp(-(((a - c0) / 0.05) ** 2)) + Math.exp(-(((a - c1) / 0.05) ** 2))) * (0.035 + 0.05 * sm(2.0, yt, b));
    // foot band: broom grime, splash, furniture scuffs (no hard line)
    const foot = 1 - sm(0.0, 0.32 + 0.06 * n2, b);
    const toe = 1 - sm(0.0, 0.1, b);
    const scuff = sm(0.55, 0.85, noise.noise2(a * 1.4 + seed, 3.7)) * Math.exp(-(((b - 0.42 - 0.12 * noise.noise2(a * 0.6, seed)) / 0.07) ** 2));
    const grime = 0.13 * foot + 0.1 * toe + 0.06 * scuff;
    // rising damp tide line (north wall)
    let tide = 0;
    if (north) { const h = 0.38 + 0.1 * noise.noise2(a * 0.8 + seed, 1.3); tide = Math.exp(-(((b - h) / 0.04) ** 2)) * (0.5 + 0.5 * n2) + 0.5 * (1 - sm(h - 0.15, h, b)); }
    // hands at door jambs and window jambs
    let hand = 0;
    for (const d of doors) for (const e of [d.a0, d.a1]) {
      const dx = Math.abs(a - e) - 0.05; if (dx > 0.4) continue;
      hand += Math.exp(-((Math.max(0, dx) / 0.16) ** 2)) * Math.exp(-(((b - 1.15) / 0.32) ** 2)) * (0.6 + 0.4 * n3);
    }
    for (const w of windows) {
      for (const e of [w.a0, w.a1]) { const dx = Math.abs(a - e) - 0.03; if (dx < 0.3) hand += 0.6 * Math.exp(-((Math.max(0, dx) / 0.1) ** 2)) * Math.exp(-(((b - (w.b0 + 0.35)) / 0.3) ** 2)) * (0.6 + 0.4 * n3); }
      if (a > w.a0 - 0.15 && a < w.a1 + 0.15 && b < w.b0) {          // condensation runs below the sill
        const d = w.b0 - b; tide += 0.35 * Math.exp(-d / 0.5) * sm(0.2, 0.8, 0.5 + 0.5 * noise.noise2(a * 19 + seed, 2.0));
      }
    }
    // lime patch repairs: whiter, cooler, faint dark rim
    let patch = 0, rim = 0;
    for (const p of patches) {
      const u = Math.abs(a - p.a) / p.w, v = Math.abs(b - p.b) / p.h, q = Math.max(u, v) + 0.12 * noise.noise2(a * 9 + seed, b * 9);
      patch += 1 - sm(0.85, 1.0, q); rim += Math.exp(-(((q - 1.0) / 0.06) ** 2));
    }
    patch = Math.min(1, patch);
    k *= (1 - soot) * (1 - dust) * (1 - grime) * (1 - 0.07 * tide) * (1 - 0.1 * hand) * (1 - 0.035 * rim);
    k = k * (1 - patch) + Math.min(1.08, k + 0.07) * patch;
    warm = warm * (1 - patch) + 0.12 * soot + 0.25 * grime + 0.3 * tide;
    const cool = 0.03 * patch;
    return [k * (1 + 0.35 * warm - cool), k * (1 + 0.05 * warm - cool * 0.3), k * (1 - 0.6 * warm + cool)];
  };
}
/** hairline crack polylines (panel coords): along column / plaster junctions and from opening corners */
function wallCracks(R, cols, openings, topFn, amount = 0.5, extra = [], craze = []) {
  const lines = [];
  const branch = (p, ang) => {
    let [a, b] = p; let an = ang + (R() < 0.5 ? 0.6 : -0.6);
    const pts = [[a, b]];
    for (let i = 0, n = 4 + Math.floor(R() * 8); i < n; i++) { an += (R() - 0.5) * 0.4; a += Math.cos(an) * 0.025; b += Math.sin(an) * 0.025; pts.push([a, b]); }
    lines.push(pts);
  };
  // r3b: a crack never runs into an opening or above the wall's top edge (strips would float in the hole / sky)
  const blocked = (a, b) => b > topFn(a) - 0.08 || b < 0.05 || openings.some((o) => a > o.a0 - 0.005 && a < o.a1 + 0.005 && b > o.b0 - 0.005 && b < o.b1 + 0.005);
  const walk = (a, b, ang, len, wig = 0.35) => {
    if (blocked(a, b) && !openings.some((o) => Math.abs(b - o.b1) < 0.03 || Math.abs(b - o.b0) < 0.03)) return;
    const pts = [[a, b]];
    let L = 0;
    while (L < len) {
      ang += (R() - 0.5) * wig; const na = a + Math.cos(ang) * 0.025, nb = b + Math.sin(ang) * 0.025;
      if (blocked(na, nb)) break;
      a = na; b = nb; L += 0.025; pts.push([a, b]);
    }
    if (pts.length < 3) return;
    lines.push(pts);
    if (R() < 0.35 && pts.length > 8) branch(pts[Math.floor(pts.length * (0.3 + 0.4 * R()))], ang);
  };
  for (const [c0, c1] of cols) for (const e of [c0, c1]) {   // shrinkage gaps along the timber, in runs
    let b = 0.3 + R() * 0.6;
    const yt = topFn(e) - 0.2;
    while (b < yt) {
      const len = 0.25 + R() * 1.1;
      if (R() < amount + 0.25) {
        const pts = []; for (let t = 0; t <= len; t += 0.04) pts.push([e + (e === c0 ? -1 : 1) * (0.002 + 0.003 * Math.sin(t * 7 + b)), Math.min(yt, b + t)]);
        lines.push(pts);
      }
      b += len + 0.2 + R() * 0.8;
    }
  }
  for (const e of extra) walk(e.a, e.b, e.ang, e.len, 0.45);                    // r3b: free settlement / shrinkage cracks
  // r5 (detail#25): fine map-crazing only in a few small patches (near the wall foot / junctions): short, kinked,
  // partly connected cracks (step 12 mm), not a wall-wide cell web
  for (const cz of craze) {
    const n = 6 + Math.floor(R() * 5), starts = [];
    for (let k = 0; k < n; k++) {
      const st = k > 1 && R() < 0.6 ? starts[Math.floor(R() * starts.length)] : [cz.a + (R() - 0.5) * 2 * cz.r, cz.b + (R() - 0.5) * 1.4 * cz.r];
      let [a, b] = st, an = R() * Math.PI * 2;
      const pts = [[a, b]], L = 0.04 + 0.1 * R();
      for (let t = 0; t < L; t += 0.012) {
        an += (R() - 0.5) * 1.1; const na = a + Math.cos(an) * 0.012, nb = b + Math.sin(an) * 0.012;
        if (blocked(na, nb) || Math.hypot(na - cz.a, (nb - cz.b) / 0.7) > cz.r) break;
        a = na; b = nb; pts.push([a, b]); if (R() < 0.2) starts.push([a, b]);
      }
      if (pts.length > 2) lines.push(pts);
      starts.push([a, b]);
    }
  }
  for (const o of openings) for (const [a, s] of [[o.a0, -1], [o.a1, 1]]) {   // diagonal cracks from opening corners
    if (R() < amount + 0.2) walk(a + s * 0.01, o.b1 + 0.01, Math.PI / 2 - s * (0.5 + 0.4 * R()), 0.2 + 0.45 * R());
    if (o.b0 > 0.2 && R() < amount * 0.6) walk(a + s * 0.01, o.b0 - 0.01, -Math.PI / 2 + s * (0.5 + 0.4 * R()), 0.15 + 0.3 * R());
  }
  return lines;
}
/**
 * r3b: chipped plaster arrises — jagged half-disc decals 0.8 mm proud of a wall plane, their straight side on the corner
 * line a = a0, reaching dir (+1/-1) into the face; exposed grey base coat inside, a paler broken rim. Panel coords as
 * panel() / crackStrips(). chips: [{ b, h, d }] (centre height, height along the arris, depth into the face).
 */
function chipDecals(axis, c, s, a0, dir, chips, R) {
  const pos = [], uv = [], col = [], nor = [];
  const P = (a, b) => (axis === 'x' ? [c + s * 0.0008, b, a] : [a, b, c + s * 0.0008]);
  const N = axis === 'x' ? [s, 0, 0] : [0, 0, s];
  for (const ch of chips) {
    const n = 9, rim = [];
    for (let k = 0; k <= n; k++) {
      const t = k / n, th = Math.PI * t;
      const j = k === 0 || k === n ? 0 : 0.55 + 0.7 * R();
      rim.push([a0 + dir * ch.d * Math.sin(th) * j, ch.b - (ch.h / 2) * Math.cos(th)]);
    }
    const cen = [a0 + dir * ch.d * 0.3, ch.b], g0 = 0.5 + 0.12 * R();
    for (let k = 0; k < n; k++) {
      const q = [cen, rim[k], rim[k + 1]];
      for (let v = 0; v < 3; v++) {
        pos.push(...P(q[v][0], q[v][1])); uv.push(q[v][0], q[v][1]); nor.push(...N);
        const g = v === 0 ? g0 : g0 + 0.14 + 0.1 * Math.abs(Math.sin(k * 2.1 + v));
        col.push(g, g * 0.985, g * 0.96);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  if (pos.length >= 9) {   // every fan triangle has the same winding: face +s
    const A = new THREE.Vector3(pos[0], pos[1], pos[2]), Bv = new THREE.Vector3(pos[3], pos[4], pos[5]), Cv = new THREE.Vector3(pos[6], pos[7], pos[8]);
    const nn = new THREE.Vector3().subVectors(Bv, A).cross(new THREE.Vector3().subVectors(Cv, A));
    if (nn.x * N[0] + nn.z * N[2] < 0) flipWinding(g);
  }
  const l = new Float32Array((pos.length / 3) * 2); for (let i = 0; i < l.length; i += 2) l[i] = 0.5;
  g.setAttribute('aLoc', new THREE.BufferAttribute(l, 2));
  return g;
}
/** thin dark strips (~1.2 mm) 0.7 mm proud of a wall plane along polylines in panel coords; merged with the plaster */
function crackStrips(axis, c, s, lines, w = 0.0012) {
  const pos = [], uv = [], col = [], nor = [];
  const P = (a, b) => (axis === 'x' ? [c + s * 0.0007, b, a] : [a, b, c + s * 0.0007]);
  const N = axis === 'x' ? [s, 0, 0] : [0, 0, s];
  // r5 (detail#25): edge spalling — small jagged flakes of the finish coat lost beside the crack (grey base coat shows),
  // 0.4 mm proud (under the crack strip), more of them toward the crack's wide end
  const Pf = (a, b) => (axis === 'x' ? [c + s * 0.0004, b, a] : [a, b, c + s * 0.0004]);
  let sh = 0;
  const hsh = () => { sh = (sh * 1664525 + 1013904223) >>> 0; return sh / 4294967296; };
  for (const pts of lines) {
    sh = Math.floor(Math.abs(pts[0][0] * 7919 + pts[0][1] * 104729)) >>> 0;
    for (let i = 1; i + 1 < pts.length; i += 2) {
      if (hsh() > 0.1 + 0.18 * (1 - i / pts.length)) continue;
      const [pa, pb] = pts[i], [qa, qb] = pts[i + 1];
      const L = Math.hypot(qa - pa, qb - pb) || 1, ta = (qa - pa) / L, tb = (qb - pb) / L, side = hsh() < 0.5 ? -1 : 1;
      const len = 0.006 + 0.012 * hsh(), wid = 0.003 + 0.006 * hsh(), gq = 0.6 + 0.08 * hsh(), m = 7;
      const ring = [];
      for (let k = 0; k <= m; k++) { const th = Math.PI * k / m, j = k === 0 || k === m ? 0 : 0.6 + 0.6 * hsh(); ring.push([pa + ta * len * (-Math.cos(th)) - tb * side * wid * Math.sin(th) * j, pb + tb * len * (-Math.cos(th)) + ta * side * wid * Math.sin(th) * j]); }
      for (let k = 0; k < m; k++) {
        let tri = [[pa, pb], ring[k], ring[k + 1]];
        const ar = (tri[1][0] - tri[0][0]) * (tri[2][1] - tri[0][1]) - (tri[1][1] - tri[0][1]) * (tri[2][0] - tri[0][0]);
        if (Math.abs(ar) < 1e-12) continue;
        if (ar < 0) tri = [tri[0], tri[2], tri[1]];   // same 2D orientation as the crack quads
        for (const q of tri) { pos.push(...Pf(q[0], q[1])); uv.push(q[0], q[1]); col.push(gq, gq * 0.985, gq * 0.96); nor.push(...N); }
      }
    }
  }
  for (const pts of lines) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a0, b0] = pts[i], [a1, b1] = pts[i + 1];
      const dx = a1 - a0, dy = b1 - b0, l = Math.hypot(dx, dy) || 1;
      const t = 1 - i / pts.length;
      const hw = w * (0.5 + 0.5 * t) * (0.7 + 0.6 * ((i * 7919) % 13) / 13);
      const nx = -dy / l * hw, ny = dx / l * hw;
      const q = [[a0 - nx, b0 - ny], [a1 - nx, b1 - ny], [a1 + nx, b1 + ny], [a0 + nx, b0 + ny]];
      for (const k of [0, 1, 2, 0, 2, 3]) { pos.push(...P(q[k][0], q[k][1])); uv.push(q[k][0], q[k][1]); const g = 0.42 + 0.12 * t; col.push(g, g * 0.97, g * 0.93); nor.push(...N); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  // winding must face the room (+s): flip if the geometric normal points the other way
  if (pos.length >= 9) {
    const A = new THREE.Vector3(pos[0], pos[1], pos[2]), Bv = new THREE.Vector3(pos[3], pos[4], pos[5]), Cv = new THREE.Vector3(pos[6], pos[7], pos[8]);
    const nn = new THREE.Vector3().subVectors(Bv, A).cross(new THREE.Vector3().subVectors(Cv, A));
    if (nn.x * N[0] + nn.z * N[2] < 0) flipWinding(g);
  }
  const n = pos.length / 3, l = new Float32Array(n * 2); for (let i = 0; i < n; i++) l[i * 2] = 0.5;
  g.setAttribute('aLoc', new THREE.BufferAttribute(l, 2));
  return g;
}

/**
 * Mitred moulding frame around an opening on a wall plane. path: [[a,b],...] opening corner points (panel coords),
 * traversed around the opening; prof: [[d,h]] closed section (d outward from the opening edge, h out of the face).
 * axis/c/s: wall plane (as panel()); closed: path closes on itself.
 */
function mitreFrame(path, prof, axis, c, s, closed = false) {
  const P3 = (a, b, h) => (axis === 'x' ? new V3(c + s * h, b, a) : new V3(a, b, c + s * h));
  // opening centre (to know which side is "outward")
  let ca = 0, cb = 0; for (const p of path) { ca += p[0]; cb += p[1]; } ca /= path.length; cb /= path.length;
  const n = path.length, segs = closed ? n - 1 : n - 1;
  const dirAt = (i) => { const p = path[i], q = path[i + 1]; const l = Math.hypot(q[0] - p[0], q[1] - p[1]); return [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; };
  const outN = (dir, p) => { // in-plane normal pointing away from the opening centre
    let nx = -dir[1], ny = dir[0];
    const mx = p[0] - ca, my = p[1] - cb;
    if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
    return [nx, ny];
  };
  // signed area -> CCW profile in (d, h)
  let ar = 0; for (let i = 0; i < prof.length; i++) { const p = prof[i], q = prof[(i + 1) % prof.length]; ar += p[0] * q[1] - q[0] * p[1]; }
  const pf = ar < 0 ? prof.slice().reverse() : prof;
  const parts = [];
  for (let i = 0; i < segs; i++) {
    const dir = dirAt(i), on = outN(dir, [(path[i][0] + path[i + 1][0]) / 2, (path[i][1] + path[i + 1][1]) / 2]);
    const ends = [];
    for (const k of [i, i + 1]) {
      // neighbouring segment at this vertex (for the mitre); open ends are square
      let other = null;
      if (k === i && (i > 0 || closed)) other = dirAt(i > 0 ? i - 1 : segs - 1);
      if (k === i + 1 && (i + 1 < segs || closed)) other = dirAt(i + 1 < segs ? i + 1 : 0);
      let mx = on[0], my = on[1], sc = 1;
      if (other) {
        const on2 = outN(other, path[k]);
        mx = on[0] + on2[0]; my = on[1] + on2[1]; const l = Math.hypot(mx, my); mx /= l; my /= l;
        sc = 1 / Math.max(0.3, mx * on[0] + my * on[1]);
      }
      ends.push({ p: path[k], m: [mx, my], sc });
    }
    // build two stations; section point (d,h) -> P = edge point + m * d * sc (in plane) + h * normal
    const g = new THREE.BufferGeometry();
    const pos = [], uv = [], idx = [];
    const L = Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]);
    // r3: the moulding is cut from long dressed bricks: the whole profile maps inside ONE texture course (no joint
    // runs along the moulding or zig-zags across it), only butt joints across the run; offset per segment
    let pl = 0; for (let j = 1; j <= pf.length; j++) { const a = pf[j % pf.length], b = pf[j - 1]; pl += Math.hypot(a[0] - b[0], a[1] - b[1]); }
    const vk = 0.11 / Math.max(1e-3, pl), vOff = 0.02 + 0.15 * ((i * 3 + 1) % 8), uOff = 0.137 * i;
    let v = 0;
    for (let j = 0; j <= pf.length; j++) {
      const q = pf[j % pf.length];
      if (j > 0) { const q0 = pf[j - 1]; v += Math.hypot(q[0] - q0[0], q[1] - q0[1]); }
      for (let e = 0; e < 2; e++) {
        const E = ends[e];
        const a = E.p[0] + E.m[0] * q[0] * E.sc, b = E.p[1] + E.m[1] * q[0] * E.sc;
        const P = P3(a, b, q[1]);
        pos.push(P.x, P.y, P.z); uv.push(e * L + uOff, vOff + v * vk);
      }
    }
    for (let j = 0; j < pf.length; j++) { const a = j * 2, b = a + 1, c2 = a + 2, d = a + 3; idx.push(a, c2, b, b, c2, d); }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    let ng = g.toNonIndexed();
    ng.computeVertexNormals();
    // orientation check: the face at max h should point out of the wall (+s along the wall normal)
    const nn = ng.attributes.normal, pp = ng.attributes.position;
    let best = -1, bh = -Infinity;
    for (let t = 0; t < pp.count; t++) { const h = axis === 'x' ? (pp.getX(t) - c) * s : (pp.getZ(t) - c) * s; if (h > bh) { bh = h; best = t; } }
    const nOut = axis === 'x' ? nn.getX(best) * s : nn.getZ(best) * s;
    if (nOut < 0) { const ix = ng.attributes; for (const k of Object.keys(ix)) { const A = ix[k], sz = A.itemSize, arr = A.array; for (let t = 0; t < A.count; t += 3) for (let q = 0; q < sz; q++) { const tmp = arr[(t + 1) * sz + q]; arr[(t + 1) * sz + q] = arr[(t + 2) * sz + q]; arr[(t + 2) * sz + q] = tmp; } } ng.computeVertexNormals(); }
    parts.push(shade(ng.attributes.color ? ng : addColor(ng), () => 1));
  }
  return mergeGeometries(parts.map(finishLike), false);
}
function addColor(g) { g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3)); return g; }
function finishLike(g) {
  const n = g.attributes.position.count;
  if (!g.attributes.color) addColor(g);
  if (!g.attributes.aLoc) { const a = new Float32Array(n * 2); for (let i = 0; i < n; i++) a[i * 2] = 0.5; g.setAttribute('aLoc', new THREE.BufferAttribute(a, 2)); }
  return g;
}
