// 接地 POCKET TUFTS (r7 s3 contact, M5 iteration p1, ?ctpocket, DEFAULT OFF): 麦冬 (Ophiopogon) and a few 吉祥草 (Reineckea)
// rooted IN the soil pockets between stacked stones (pockets.js map, built by rubble.js from the stones' contact rings).
// Called from plants.js after the ground cover (it reuses that builder's leaf atlas S.atlases.ground and material S.groundMat,
// so the tufts light, wet and sway exactly like the approved ground cover). Clumped (a 0.4 m noise gates them), never on a
// stone, never in the crease itself (the chips and roots are there), upright with only a slight lean down the bank.
import * as THREE from 'three';
import { Geo, V, leafStrip, trueLeaf, leafLow, tube, instanced, lerp, rotAxis, dirYawElev, noise, smoothstep } from '../plants/lib.js';
import { prepMesh } from '../plants/mat.js';
import { PQ, pathDistFn, capByDistance, POCKET_BUDGET } from './pockets.js';
import { CONTACT } from './field.js';

/** a blade tuft (same construction as the ground cover's 麦冬 / 吉祥草 tufts: arched strap leaves from one crown) */
function bladeTuft(r, A, o) {
  const g = new Geo(); const n = o.n, H = o.h;
  for (let i = 0; i < n; i++) {
    const a = r() * 6.283, inner = r();
    const el = lerp(o.el[1], o.el[0], Math.pow(inner, 0.7)) + (r() - 0.5) * 0.12;
    const len = H * (0.6 + 0.5 * r()) * (1 - 0.25 * inner);
    const dir = dirYawElev(a, el), side = V(-Math.sin(a), 0, Math.cos(a)), up = side.clone().cross(dir).normalize();
    rotAxis(up, dir, (r() - 0.5) * 0.7);
    const dead = r() < (o.straw ?? 0);
    const rect = dead ? A.r.straw : o.rects[Math.floor(r() * o.rects.length)];
    const base = V(Math.cos(a) * o.r * inner, -0.02, Math.sin(a) * o.r * inner);
    const ao = (0.55 + 0.45 * (1 - inner * 0.4)) * (0.88 + r() * 0.2);
    leafStrip(g, {
      base, dir, up, len, wid: o.w * (0.8 + r() * 0.4), segs: o.segs ?? 3, cols: o.cols ?? 2, fold: o.fold ?? 0,
      bend: (o.arch ?? 1.2) * (0.6 + 0.6 * r()) * (0.5 + inner), bendPow: 1.6, twist: (r() - 0.5) * 0.8,
      taper: (t) => (t < 0.08 ? 0.6 + t * 5 : 1), rect,
      tint: (t) => { const k = lerp(0.5, 1.0, Math.min(1, t * 2.2)) * ao; return dead ? [k * 1.05, k, k * 0.9] : [k, k * (1.0 + 0.03 * inner), k * 0.97]; },
      bentDir: V(Math.cos(a) * 0.35, 1, Math.sin(a) * 0.35).normalize(), bent: 0.5,
      wfn: (p, t) => (o.wind ?? 0.08) * t * t,
    });
  }
  return g;
}

/**
 * p1b: a small crevice fern (same construction as the ground cover's modelled fern crowns: stipe / rachis tube + pinna pairs from
 * the ground atlas' pinna tiles), lighter: fewer pinna pairs and the 5-vertex leafLow for all but the largest pinnae.
 */
function pocketFern(r, A, o) {
  const g = new Geo(); const n = o.n;
  const a0 = r() * 6.28;
  const pr = A.r.pinna, set = o.kind ? [4, 5, 6, 7] : [0, 1, 2, 3];
  const stipe = (() => { const q = pr[o.kind ? 4 : 0], um = (q[0] + q[2]) / 2, du = (q[2] - q[0]) * 0.012; return [um - du, q[1] + (q[3] - q[1]) * 0.05, um + du, q[1] + (q[3] - q[1]) * 0.9]; })();
  for (let i = 0; i < n; i++) {
    const az = a0 + (i / n) * 6.28 + (r() - 0.5) * 0.5;
    const young = r() < 0.12, old = !young && r() < 0.2;
    const el = young ? 1.2 : 0.55 + r() * 0.5;
    const len = o.len * (0.7 + r() * 0.45) * (young ? 0.6 : 1);
    const bend = young ? 0.6 : 1.4 + r() * 0.8, bp = 1.5, twist = (r() - 0.5) * 0.4;
    const sh = (0.74 + r() * 0.25);
    const SEG = 8, P = V(Math.cos(az) * 0.015, -0.01, Math.sin(az) * 0.015);
    const T = dirYawElev(az, el), N = V(-Math.sin(az), 0, Math.cos(az)).cross(T).normalize();
    const pts = [], fr = [];
    for (let k = 0; k <= SEG; k++) {
      const t = k / SEG, Sd = T.clone().cross(N).normalize();
      pts.push(P.clone()); fr.push([T.clone(), N.clone(), Sd]);
      if (k < SEG) {
        P.addScaledVector(T, len / SEG);
        const db = bend * (Math.pow((k + 1) / SEG, bp) - Math.pow(t, bp));
        rotAxis(T, Sd, -db); rotAxis(N, Sd, -db); rotAxis(N, T, twist / SEG);
        N.addScaledVector(T, -N.dot(T)).normalize();
      }
    }
    const wfn = (p, t) => 0.1 * t * t;
    tube(g, { pts, radii: pts.map((_, k) => 0.0022 * (1 - 0.75 * k / SEG) * (o.len / 0.3)), sides: 3, rect: stipe,
      tint: (t) => (t < 0.3 ? [0.95, 0.78, 0.55] : [0.85, 0.9, 0.7]), wfn });
    const at = (t) => { const f = t * SEG, k = Math.min(SEG - 1, Math.floor(f)), u = f - k; return [pts[k].clone().lerp(pts[k + 1], u), fr[k]]; };
    const np = young ? 6 : (o.kind ? 10 : 9);   // p1d: lighter (budget)
    for (let k = 0; k < np; k++) {
      const t = 0.14 + 0.84 * (k + 0.5) / np;
      const size = Math.sin(Math.PI * Math.min(1, t * 1.05 + 0.05)) * (0.6 + 0.4 * (1 - t)) * (young ? 0.55 : 1);
      const [p, [Tk, Nk, Sk]] = at(t);
      const pl = len * (o.kind ? 0.22 : 0.24) * size;
      if (pl < 0.006) continue;
      for (const sd of [-1, 1]) {
        const ang = (o.kind ? 1.12 : 1.02) - 0.3 * t + (r() - 0.5) * 0.12;
        const dir = Tk.clone().multiplyScalar(Math.cos(ang)).addScaledVector(Sk, sd * Math.sin(ang)).addScaledVector(Nk, -0.12 - 0.15 * r()).normalize();
        const up = Nk.clone().addScaledVector(Sk, -sd * 0.15).normalize();
        const tk = (k + sd * 0.25 + 1) / (np + 1);
        const kk = sh * lerp(0.8, 1, Math.min(1, t * 1.6)) * (0.94 + r() * 0.12);
        const tint = old ? [kk * 1.12, kk * 1.0, kk * 0.72] : [kk, kk, kk];
        const rect = pr[set[old ? 3 : (r() < 0.62 ? 0 : r() < 0.6 ? 1 : 2)]];
        const base = p.clone().addScaledVector(Sk, sd * 0.0015);
        const lw = () => wfn(null, t) + 0.01;
        if (pl > 0.05) {
          trueLeaf(g, { base, dir, up, len: pl, wid: pl * (o.kind ? 0.5 : 0.42), rect, segs: 3, cols: 2,
            shape: (tt) => Math.max(0.2, Math.pow(Math.sin(Math.PI * Math.min(0.97, Math.pow(tt, 0.62) + 0.03)), 0.6)),
            fold: 0.12 + r() * 0.12, curl: 0.15, bend: 0.25 + r() * 0.35 + (old ? 0.4 : 0), bendPow: 1.6, twist: (r() - 0.5) * 0.35,
            tint, wfn: lw, phase: (tk * 7.3) % 1, bentDir: V(Math.cos(az), 1.8, Math.sin(az)).normalize(), bent: 0.22 });
        } else {
          leafLow(g, { base, dir, up, len: pl, wid: pl * (o.kind ? 0.5 : 0.42), rect, fold: 0.15, bend: 0.3, twist: (r() - 0.5) * 0.3, tint, wfn: lw, phase: (tk * 7.3) % 1 });
        }
      }
    }
  }
  return g;
}

export async function buildPocketTufts(ctx, root, S) {
  const pm = ctx.registry?.ctPocket, A = S.atlases?.ground, mat = S.groundMat;
  if (!pm || !A || !mat) { console.warn('[contact] pocket tufts skipped', { map: !!pm, atlas: !!A, mat: !!mat }); return null; }
  const t0 = performance.now(), r = S.rand('ctPocketTufts');
  const tpl = {
    // p1i (p3 close view: the sparse, strongly arched tufts read as flat star bursts from above): 麦冬 as a dense arching MOUND -
    // twice the leaves, longer, less flop (arch 1.2-1.45), the inner leaves near upright, a few dead straw leaves at the base
    oph: [bladeTuft(r, A, { n: 56, h: 0.24, w: 0.0046, r: 0.04, el: [0.8, 1.45], arch: 1.3, rects: A.r.oph, straw: 0.025 }),
      bladeTuft(r, A, { n: 44, h: 0.2, w: 0.0042, r: 0.032, el: [0.75, 1.42], arch: 1.4, rects: A.r.oph, straw: 0.03 }),
      bladeTuft(r, A, { n: 66, h: 0.28, w: 0.005, r: 0.05, el: [0.75, 1.45], arch: 1.25, rects: A.r.oph, straw: 0.02 })],
    rein: [bladeTuft(r, A, { n: 12, h: 0.27, w: 0.012, r: 0.045, el: [0.6, 1.25], arch: 1.2, cols: 3, fold: 0.25, rects: A.r.rein, straw: 0.04, wind: 0.1 })],
    // p1b: crevice ferns (the steep pocket faces between the stacked stones; the client view's box 1)
    fern: A.r.pinna ? [pocketFern(r, A, { n: 5, len: 0.3, kind: 0 }), pocketFern(r, A, { n: 6, len: 0.24, kind: 1 }), pocketFern(r, A, { n: 4, len: 0.36, kind: 0 })] : [],
  };
  const L = { oph: tpl.oph.map(() => []), rein: tpl.rein.map(() => []), fern: tpl.fern.map(() => []) };
  const nK = { oph: 0, rein: 0, fern: 0 }; let nSteep = 0;
  // p1c (budget): plants are what reads at the client distance, so they thin more gently than the debris: full within 6 m of a
  // path / first-person POI, falling to 35 % at 14 m and staying there; then a hard vertex cap (nearest first)
  const pdist = pathDistFn(ctx.layout), cvOf = {}, built = {};
  for (const kind of Object.keys(tpl)) { built[kind] = tpl[kind].map((g) => g.build()); cvOf[kind] = built[kind].map((b) => b.attributes.position.count); }
  const cand = [];
  const STEP = 0.1;
  let n = 0;
  for (let z = pm.z0; z < pm.z0 + pm.nz * pm.res; z += STEP) for (let x = pm.x0; x < pm.x0 + pm.nx * pm.res; x += STEP) {
    const jx = x + (r() - 0.5) * 0.08, jz = z + (r() - 0.5) * 0.08, q = pm.at(jx, jz);
    // p1b: the steep pocket FACES (slope 2.4-3.6, 67-75 deg) are planted too: in the client view they are most of the visible
    // soil between the stones (v1 stopped at 2.4 and left them bare); plants there lean out of the face
    if (q.w < 0.4 || q.d < 0.04 || q.sl > 4.5) continue;   // p1f: to ~77 deg (box 1's soil faces run 70-75 deg)
    const steepK = smoothstep(0.9, 2.4, q.sl);
    // clumps: a 0.4 m noise gates where tufts colonise; between the clumps the humus / moss cushions show
    const clump = smoothstep(0.42, 0.68, 0.5 + 0.5 * noise.noise2(jx * 2.6 + 41.3, jz * 2.6 - 17.9));
    const dp = pdist(jx, jz), kp = dp <= 6 ? 1 : Math.max(0.35, 1 - 0.65 * (dp - 6) / 8);
    // p1h (p2 box 1: the budget spread evenly over 138 m2 left the steep faces between the stones - what the client sees - with
    // one tuft): the steep faces are the planting pockets of a rockery: denser there and always some (the clump noise only thins
    // them), gentle pocket floors sparser
    const clumpEff = Math.max(clump, 0.5 * steepK);
    if (r() > 0.55 * q.w * clumpEff * PQ[2] * (0.3 + 1.25 * steepK) * kp) continue;   // p1i: gentle floors .3, steep faces 1.55
    // never on / in a stone: the rock-height map sees the tops; p1f: under an overhang a plant may still grow when the stone
    // leaves >= 18 cm clear along the ground normal (the recessed soil faces between stacked stones)
    if (S.rockTop && S.rockTop(jx, jz) > 0.02 && !(pm.clear && pm.clear(jx, jz, 0.18))) continue;
    const y = S.ground(jx, jz);
    const e = 0.06, gx = (S.ground(jx + e, jz) - S.ground(jx - e, jz)) / (2 * e), gz = (S.ground(jx, jz + e) - S.ground(jx, jz - e)) / (2 * e);
    const nrm = V(-gx, 1, -gz).normalize();
    // ferns in their own ~0.6 m patches, 吉祥草 1 in 5 of the rest, 麦冬 otherwise
    const fernN = 0.5 + 0.5 * noise.noise2(jx * 1.7 + 5.1, jz * 1.7 - 9.3);
    const kind = tpl.fern.length && fernN > 0.66 && r() < 0.5 ? 'fern' : r() < 0.2 ? 'rein' : 'oph', T = tpl[kind], k = Math.floor(r() * T.length);
    // plants stand up with a slight lean down the bank; on the steep faces they lean further out (crevice plants arch out of the face)
    const tk = (kind === 'fern' ? 0.25 : 0.3) + 0.4 * steepK;
    const tilt = [Math.atan2(nrm.z, nrm.y) * tk, -Math.atan2(nrm.x, nrm.y) * tk];
    const s = (0.7 + 0.45 * r()) * (kind === 'rein' ? 0.9 : kind === 'fern' ? 0.95 : 1), sh = (0.82 + r() * 0.22);
    if (steepK > 0.5) nSteep++;
    cand.push({ kind, k, dp, key: dp - 2 * q.w, cv: cvOf[kind][k], it: { pos: [jx, y - 0.012, jz], rotY: r() * 6.28, scale: [s * (0.85 + r() * 0.3), s * (0.8 + r() * 0.4), s * (0.85 + r() * 0.3)], color: [sh, sh * (0.97 + r() * 0.06), sh * (0.9 + r() * 0.06)], tilt } });
  }
  const cap = capByDistance(cand, POCKET_BUDGET.plants, r);
  for (const c of cap.kept) { L[c.kind][c.k].push(c.it); n++; nK[c.kind]++; }
  const group = new THREE.Group(); group.name = 'contact_pocket_tufts'; root.add(group);
  let verts = 0;
  for (const kind of Object.keys(L)) L[kind].forEach((list, i) => {
    if (!list.length) return;
    const m = instanced(built[kind][i], mat, list, 'ct_pocket_' + kind + i);
    prepMesh(ctx, m, { castShadow: false, pointShadow: false, reflect: false, prepass: true });
    m.userData.pmGroundRest = true;   // parity: re-seated on the PT displaced ground (V3)
    group.add(m); verts += m.geometry.attributes.position.count * list.length;
  });
  CONTACT.setters.push((o) => { if ('pocket' in o) group.visible = !!+o.pocket; return { pocketTufts: group.visible }; });
  // G9 (?ctgeo): tufts rooted in the seams / at the uphill feet, on this system's templates + material (one 麦冬 + one fern draw)
  ctx.registry.ctTuftAdd = (spots) => {
    const Lo = [], Lf = [];
    for (const o of spots) {
      const s = (0.55 + 0.35 * r()) * (o.fern ? 0.8 : 0.85) * (o.big ? 1.3 : 1), sh = 0.82 + r() * 0.22;   // G10 o.big: 15-30 cm clumps
      (o.fern && tpl.fern.length ? Lf : Lo).push({ pos: [o.x, o.y - 0.01, o.z], rotY: r() * 6.28, scale: [s, s * (0.85 + 0.3 * r()), s], color: [sh, sh * (0.97 + r() * 0.06), sh * (0.9 + r() * 0.06)], tilt: [0, 0] });
    }
    const g2 = new THREE.Group(); g2.name = 'contact_g9_tufts'; (ctx.registry.ctGeo?.group || root).add(g2);
    let v = 0, draws = 0;
    for (const [list, b, nm] of [[Lo, built.oph[0], 'ct_g9_oph'], [Lf, built.fern?.[1], 'ct_g9_fern']]) {
      if (!list.length || !b) continue;
      const m = instanced(b, mat, list, nm); prepMesh(ctx, m, { castShadow: false, pointShadow: false, reflect: false, prepass: true });
      g2.add(m); v += b.attributes.position.count * list.length; draws++;
    }
    return { oph: Lo.length, fern: Lf.length, verts: v, draws };
  };
  const stats = { tufts: n, ...nK, verts, pre: cand.length, preSteep: nSteep, capDropped: cap.dropped, budget: POCKET_BUDGET.plants, ms: Math.round(performance.now() - t0) };
  console.log('[contact] pocket tufts ' + JSON.stringify(stats));
  if (S.stats) S.stats.ctPocket = stats;
  return stats;
}
