// Borrowed scenery (借景): tree masses beyond the walls, clustered in groves BEHIND the neighbours'
// roof ring (3-25 m outside the boundary). Crowns come down low (no bare trunks above the roofs).
// fix1 (r6 V3b / I8): the crowns are TRUE LEAVES now (leaves3d.js bgCrown: clustered leaves on the shells of the
// crown clumps listed in T.bgClumps, paged with the garden leaves), not 2.4 m painted clump cards (those read as flat
// colour patches with straight cut edges against the sky). ?treeBgCards=1 restores the old cards (A/B).
import * as THREE from 'three';
import { TreeBuilder } from './grow.js';
import { rng, clamp, lerp, smoothstep } from '../../core/util.js';
import { CELLS } from './atlas_paint.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

export function planBackground(layout, seed = 77) {
  const r = rng(seed);
  const G = layout.GARDEN;
  const out = [];
  const cx = (G.minX + G.maxX) / 2, cz = (G.minZ + G.maxZ) / 2;
  const pag = [-60, -140];
  const pagBearing = Math.atan2(pag[1] - cz, pag[0] - cx);
  const inGarden = (x, z, m) => x > G.minX - m && x < G.maxX + m && z > G.minZ - m && z < G.maxZ + m;
  const ok = (x, z, minD) => {
    if (inGarden(x, z, 23)) return false;                       // stay behind the neighbours' roof ring (3-25 m out)
    const b = Math.atan2(z - cz, x - cx); let db = Math.abs(b - pagBearing); db = Math.min(db, Math.PI * 2 - db);
    if (db < 0.09 && Math.hypot(x - cx, z - cz) < 130) return false;   // keep the pagoda visible
    for (const o of out) if (Math.hypot(o.x - x, o.z - z) < minD) return false;
    return true;
  };
  // groves: clustered masses at irregular intervals (weighted N and W, where the garden looks out most)
  const groves = [];
  const side = (k, n, d0, d1, spanK = 1) => {
    for (let i = 0; i < n; i++) {
      const u = (i + 0.15 + r() * 0.7) / n, d = lerp(d0, d1, r());
      const span = (k === 'N' || k === 'S') ? [G.minX - 18 * spanK, G.maxX + 18 * spanK] : [G.minZ - 14 * spanK, G.maxZ + 14 * spanK];
      const t = lerp(span[0], span[1], u);
      if (k === 'N') groves.push([t, G.minZ - d, d]);
      if (k === 'S') groves.push([t, G.maxZ + d, d]);
      if (k === 'W') groves.push([G.minX - d, t, d]);
      if (k === 'E') groves.push([G.maxX + d, t, d]);
    }
  };
  side('N', 6, 27, 38); side('W', 4, 27, 36); side('E', 4, 27, 36); side('S', 4, 27, 36);
  side('N', 3, 46, 75, 1.6); side('W', 2, 46, 70, 1.6); side('E', 2, 46, 70, 1.6); side('S', 2, 46, 65, 1.4);
  for (const [gx, gz, dist] of groves) {
    const far = dist > 42;
    const n = far ? r.int(4, 7) : r.int(3, 6);
    const rad = far ? 11 : 7.5;
    let placed = 0;
    for (let k = 0; k < n * 5 && placed < n; k++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * rad;
      const x = gx + Math.cos(a) * d, z = gz + Math.sin(a) * d;
      if (!ok(x, z, far ? 6.5 : 4.8)) continue;
      out.push({ x, z, H: far ? lerp(14, 22, r()) : lerp(11, 18, r()), seed: Math.floor(r() * 1e6), shape: r(), dark: r() < 0.45, far });
      placed++;
    }
  }
  return out;
}

export function growBackgroundTree(layout, p, opt = {}) {
  const H = p.H;
  const gy = layout.groundHeight(p.x, p.z);
  const T = new TreeBuilder({ sp: 'background', H, seed: p.seed, pos: [p.x, gy, p.z], ground: (x, z) => layout.groundHeight(x, z) });
  T.lowPoly = true; T.minBarkR = 0.06; T.bend = 0.75; T.collide = false;
  const r = T.r;
  const shape = p.shape ?? 0.5;               // 0..0.2 columnar, 0.2..0.75 rounded, 0.75..1 broad spreading
  // low crown: base ~1.5-3 m above ground, so no bare trunk shows above the neighbours' roofs
  const cy = gy + H * (shape < 0.2 ? 0.5 : lerp(0.46, 0.54, r()));
  const R = H * (shape < 0.2 ? lerp(0.18, 0.24, r()) : shape > 0.75 ? lerp(0.42, 0.5, r()) : lerp(0.3, 0.4, r()));
  const ryB = cy - (gy + lerp(1.5, 3.0, r()));
  T.setEnv({ c: [p.x, cy, p.z], rx: R * 1.15, rz: R * 1.1, ryT: H - (cy - gy), ryB, lump: 0.25 });
  T.windStart = H * 0.2; T.windRange = H;
  const trunk = T.grow({ start: V(p.x, gy - 0.3, p.z), dir: V((r() - 0.5) * 0.25, 1, (r() - 0.5) * 0.25), len: H * 0.4, r0: H * 0.022, r1: H * 0.014, lvl: 0, seg: H * 0.08, gnarl: 0.2 });
  const cells = p.dark ? ['background2', 'background'] : ['background', 'background2'];
  const cards = !!opt.cards;
  if (!cards) {   // fix1: true-leaf crown parameters (leaves3d.js bgCrown)
    T.bgClumps = [];
    T.bgKey = p.dark ? 'camphor' : (r() < 0.5 ? 'hackberry' : 'zelkova');
    T.bgLeafK = p.far ? 1.6 : 1.3;   // sprig scale (1.4 = 0.3-0.42 m sprigs of 11-15 cm leaves)
    T.bgDens = p.far ? 0.9 : 1.0;
    T.bgPrm = p.dark ? [0.42, 0.1, 0.5, 0.95] : [0.5, 0.12, 0.6, 0.8];
    T.bg = true;
    const G = layout.GARDEN, gx = (G.minX + G.maxX) / 2 - p.x, gz = (G.minZ + G.maxZ) / 2 - p.z, gl = Math.hypot(gx, gz) || 1;
    T.bgFace = [gx / gl, gz / gl];          // toward the garden: the side every garden camera sees
    T.bgWallY = gy + 4.5;                   // below ~ the wall / neighbours' eaves line: mostly hidden from the garden
  }
  const m = CELLS.background.m;
  const nC = r.int(6, 9);
  const tint0 = p.far ? lerp(0.85, 1.0, r()) : lerp(0.88, 1.08, r());
  for (let i = 0; i < nC; i++) {
    const a = (i / nC) * Math.PI * 2 + r() * 0.8;
    const rr = R * lerp(0.3, 0.72, r());
    const yOff = (r() - 0.45) * (ryB + T.env.ryT) * 0.42;
    const c = V(p.x + Math.cos(a) * rr, cy + yOff, p.z + Math.sin(a) * rr);
    if (i === nC - 1) c.set(p.x + (r() - 0.5), cy + T.env.ryT * 0.45, p.z + (r() - 0.5));
    if (i === 0) c.set(p.x + (r() - 0.5), cy - ryB * 0.55, p.z + (r() - 0.5));     // low skirt clump hides the trunk
    const cr = R * lerp(0.42, 0.62, r());
    const tp = trunk.tip(V(0, 0, 0));
    const dir = c.clone().sub(tp); const L = dir.length(); dir.normalize();
    if (L > 0.5) T.grow({ start: tp, dir, len: L * 0.8, r0: trunk.rad[trunk.rad.length - 1] * 0.7, r1: 0.05, lvl: 1, parent: trunk, pl0: H * 0.45, seg: L / 3, gnarl: 0.2 });
    if (!cards) {
      const v = tint0 * lerp(0.9, 1.06, r());
      T.bgClumps.push({ c: c.clone(), cr, sy: 0.8, tint: [v, v * lerp(0.97, 1.04, r()), v * lerp(0.88, 1.0, r())] });
      continue;
    }
    const n = Math.round(cr * cr * 1.5 + 8);
    for (let k = 0; k < n; k++) {
      const y = lerp(-0.7, 1, Math.pow(r(), 0.7));
      const ph = r() * Math.PI * 2, hr = Math.sqrt(Math.max(0, 1 - y * y)), s = lerp(0.55, 1, r());
      const P = V(c.x + Math.cos(ph) * hr * cr * s, c.y + y * cr * 0.8 * s, c.z + Math.sin(ph) * hr * cr * s);
      const nh = P.clone().sub(c).normalize();
      const ax = V(r() - 0.5, 0.7, r() - 0.5).normalize();
      const h = m * lerp(0.85, 1.25, r());
      const ao = clamp((0.42 + 0.58 * smoothstep(-0.8, 0.8, y)) * lerp(0.75, 1, s), 0.25, 1);
      const v = tint0 * lerp(0.88, 1.08, r());
      T.addLeaf(P.addScaledVector(ax, -h * 0.45), ax, { size: [h, h], cells, nh, mode: 'normal', clump: c, ao, wind: 0.5 + 0.4 * r(), tint: [v, v * lerp(0.96, 1.04, r()), v * lerp(0.86, 1.0, r())], droop: 0.04, cup: 0.05 }, null, 0);
    }
  }
  return T;
}
