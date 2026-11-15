// interior_hall — small objects: 东瓶 vase, 西镜 mirror stand, candlesticks & candles, 灵璧石,
// Xuande censer 宣德炉 on stand, orchid in pot, 盆景, tea things, books. Local coords, base matrix.
import * as THREE from 'three';
import { M, V3, cbox, sweep, rod, lathe, extrude, blob, applyWear } from './geom.js';
import { genTaihu } from '../rockery/shapes.js';   // r3: the rockery's 太湖石 SDF generator (pure JS, read-only reuse)

/** Scholar's-rock geometry from the rockery SDF generator (瘦 漏 透 皱: tunnels, worm holes, flutes), built at
 *  garden-rock size and scaled to tabletop size. UVs stay at the generated (large) scale, so the stone texture
 *  shrinks with the rock. aWear from the baked AO (dust packed into the hollows: darker, matt) and convexity
 *  (ridges polished by generations of handling: a little lighter, glossier). Origin = bottom centre. */
function taihuGeo(spec, scale, pre) {
  const r = pre || genTaihu({ lod: 0, ...spec });
  const n = r.pos.length / 3;
  const pos = new Float32Array(n * 3), wear = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) pos[i] = r.pos[i] * scale;
  for (let i = 0; i < n; i++) {
    const occ = 1 - r.rock[i * 4], cv = Math.max(-1, Math.min(1, (r.rock[i * 4 + 1] - 0.5) * 2.5));
    const ridge = Math.max(0, cv), hol = Math.min(1, occ * 1.3 + Math.max(0, -cv) * 0.4);
    wear[i * 3] = -0.55 * hol + 0.22 * ridge;
    wear[i * 3 + 1] = 0.25 * hol;
    wear[i * 3 + 2] = 0.55 * hol - 0.45 * ridge;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(r.normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(r.uv, 2));
  g.setAttribute('aWear', new THREE.Float32BufferAttribute(wear, 3));
  g.setIndex(new THREE.BufferAttribute(r.index instanceof Uint32Array ? r.index : new Uint32Array(r.index), 1));
  return g;
}

// r5: the two SDF rocks (灵璧石 res 66: ~0.5 s, 盆景 stone res 44: ~0.3 s) are generated OFF the main thread on the
// rockery's worker pool (read-only reuse, same pure generator), started at the top of build() so they run while the
// canvases are painted; main-thread fallback inside the pool, and taihuGeo() still generates locally without them.
export const TAIHU = {
  rock: { seed: 23, form: 'peak', size: [0.56, 1.0, 0.34], res: 66, worm: 0.8, holes: 3, profile: [0.8, 0.66, 0.5, 0.56, 0.68, 0.6, 0.42] },
  penjing: { seed: 57, form: 'lean', size: [0.6, 1.0, 0.42], res: 44, worm: 0.6, holes: 2, profile: [0.9, 0.7, 0.62, 0.8, 0.7, 0.5] },
};
export async function prebuildTaihu() {
  try {
    const { createPool } = await import('../rockery/pool.js');
    const pool = createPool(2);
    const ps = pool.runAll([{ job: { kind: 'taihu', spec: { lod: 0, ...TAIHU.rock } }, cost: 2 }, { job: { kind: 'taihu', spec: { lod: 0, ...TAIHU.penjing } }, cost: 1 }]);
    const [rock, penjing] = await Promise.all(ps);
    pool.dispose();
    return { rock, penjing };
  } catch (e) { console.warn('[interior_hall] rock workers failed, generating locally', e); return null; }
}

/** Part adder: local transform, then wear baked in object-local coords, then placed by base. */
function adder(b, key, base, wear) {
  return (g, local) => { if (local) g.applyMatrix4(local); if (wear) applyWear(g, wear); return b.add(key, g, base.clone()); };
}
const lerp = (a, b, t) => a + (b - a) * t;

/** 玉壶春瓶-style blue-and-white vase on a wooden stand. keys: { bw, wood }. Height ≈ 0.42 */
export function vase(b, keys, base, R) {
  const W = adder(b, keys.wood, base), C = adder(b, keys.bw, base);
  W(lathe([[0, 0], [0.068, 0], [0.072, 0.006], [0.072, 0.02], [0.064, 0.026], [0.058, 0.034], [0, 0.034]], 28, { metric: true }));
  const y0 = 0.034;
  const prof = [[0.0, 0], [0.052, 0], [0.056, 0.004], [0.053, 0.012], [0.06, 0.03], [0.082, 0.08], [0.096, 0.13], [0.094, 0.17], [0.078, 0.215],
    [0.052, 0.26], [0.032, 0.30], [0.026, 0.33], [0.028, 0.355], [0.038, 0.38], [0.045, 0.392], [0.043, 0.397], [0.036, 0.392], [0.024, 0.37], [0.02, 0.34], [0.016, 0.30]];
  // r3b: the belly / shoulder / neck run through a Catmull-Rom spline (4 steps per span) — the silhouette was a
  // polygon of 20 straight segments at 0.6 m; 112 segments around
  C(lathe(smoothProfile(prof, 3, 14, 4), 112), M(0, y0, 0));
  if (keys.leaf && R) osmanthusSpray(b, keys, base, V3(0, y0 + 0.39, 0), R);
  return 0.43;
}

/** Double-sided leaf blade along +x (petiole at origin), lamina in the xz plane, upper side +y.
 *  len, wid in metres; fold = V-fold along the midrib; droop = tip bends down. */
export function leafGeo(len, wid, fold = 0.25, droop = 0.2, nx = 7, nz = 2) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= nx; i++) {
    const t = i / nx, x = t * len;
    const hw = wid * 0.5 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 0.92 + 0.04)), 0.8) * (1 - 0.15 * t);
    for (let j = -nz; j <= nz; j++) {
      const s = j / nz, z = s * hw;
      const y = Math.abs(s) * hw * fold - droop * len * t * t;
      pos.push(x, y, z); uv.push(t, 0.5 + s * 0.5);
    }
  }
  const row = 2 * nz + 1;
  for (let i = 0; i < nx; i++) for (let j = 0; j < row - 1; j++) { const a = i * row + j, c = a + row; idx.push(a, a + 1, c, c, a + 1, c + 1); }
  const top = new THREE.BufferGeometry();
  top.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  top.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  top.setIndex(idx); top.computeVertexNormals();
  // underside: same sheet 0.3 mm lower, reversed winding
  const bot = top.clone(); bot.translate(0, -0.0003, 0);
  const bi = bot.index.array; for (let i = 0; i < bi.length; i += 3) { const t = bi[i]; bi[i] = bi[i + 1]; bi[i + 1] = t; }
  bot.computeVertexNormals();
  const g = new THREE.BufferGeometry();
  const n = pos.length / 3, P = new Float32Array(n * 6), U2 = new Float32Array(n * 4), N2 = new Float32Array(n * 6);
  P.set(top.attributes.position.array, 0); P.set(bot.attributes.position.array, n * 3);
  N2.set(top.attributes.normal.array, 0); N2.set(bot.attributes.normal.array, n * 3);
  U2.set(top.attributes.uv.array, 0); U2.set(bot.attributes.uv.array, n * 2);
  g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N2, 3)); g.setAttribute('uv', new THREE.BufferAttribute(U2, 2));
  g.setIndex([...idx, ...Array.from(bi).map((k) => k + n)]);
  return g;
}

/** 桂花 spray for the altar vase: a crooked woody stem with opposite pairs of glossy leaves and tight golden
 *  flower clusters in the leaf axils (autumn — the painting is dated 丙申秋). keys {bark, leaf, flower}. */
function osmanthusSpray(b, keys, base, mouth, R) {
  const Bk = adder(b, keys.bark, base), L = adder(b, keys.leaf, base), F = adder(b, keys.flower, base);
  const stems = [];
  const main = [mouth.clone().add(V3(0, -0.12, 0)), mouth.clone(), mouth.clone().add(V3(-0.03, 0.12, 0.01)), mouth.clone().add(V3(-0.09, 0.22, 0.03)), mouth.clone().add(V3(-0.17, 0.28, 0.02))];
  stems.push({ pts: main, r0: 0.0055, r1: 0.0022 });
  const c = new THREE.CatmullRomCurve3(main);
  for (const [t, dir, len] of [[0.42, V3(0.10, 0.10, -0.03), 0.16], [0.58, V3(-0.02, 0.12, 0.06), 0.13], [0.75, V3(0.05, 0.08, -0.05), 0.1]]) {
    const p0 = c.getPointAt(t), d = dir.clone().normalize();
    stems.push({ pts: [p0, p0.clone().addScaledVector(d, len * 0.5).add(V3(0, 0.01, 0)), p0.clone().addScaledVector(d, len)], r0: 0.003, r1: 0.0014 });
  }
  for (const st of stems) {
    Bk(sweep(st.pts, { r: (t) => st.r0 + (st.r1 - st.r0) * t, radial: 7, step: 0.015 }));
    const cv = new THREE.CatmullRomCurve3(st.pts);
    const n = Math.max(3, Math.round(cv.getLength() / 0.035));
    for (let k = 1; k <= n; k++) {
      const t = Math.min(1, 0.25 + 0.75 * k / n);
      if (st === stems[0] && t < 0.45) continue;               // the part in and just above the vase mouth is bare
      const P = cv.getPointAt(t), T = cv.getTangentAt(t);
      const yaw0 = Math.atan2(-T.z, T.x) + (k % 2 ? Math.PI / 2 : 0);
      for (const side of [0, Math.PI]) {
        const len = 0.055 + R() * 0.03, yaw = yaw0 + side + (R() - 0.5) * 0.5;
        const pitch = 0.35 + R() * 0.35;
        L(leafGeo(len, len * 0.34, 0.28, 0.12 + R() * 0.12), new THREE.Matrix4().compose(P, new THREE.Quaternion().setFromEuler(new THREE.Euler((R() - 0.5) * 0.4, yaw, pitch, 'YZX')), V3(1, 1, 1)));
        // golden flower cluster in the axil
        if (R() < 0.75) for (let q = 0; q < 6 + Math.floor(R() * 6); q++) {
          const fr = 0.0026 + R() * 0.0012;
          const off = V3((R() - 0.5) * 0.016, (R() - 0.2) * 0.01, (R() - 0.5) * 0.016);
          F(new THREE.IcosahedronGeometry(fr, 0), M(P.x + off.x, P.y + off.y, P.z + off.z, R() * 6, R() * 6, 0, [1, 0.6, 1]));
        }
      }
    }
    // terminal leaf pair
    const P = cv.getPointAt(1), T = cv.getTangentAt(1);
    L(leafGeo(0.05, 0.016, 0.3, 0.05), new THREE.Matrix4().compose(P, new THREE.Quaternion().setFromUnitVectors(V3(1, 0, 0), T.clone().add(V3(0, 0.2, 0)).normalize()), V3(1, 1, 1)));
  }
}
// v = arc-length fraction of the vase profile: foot ring 0.089-0.114, belly 0.24-0.48, neck 0.65-0.74, lip 0.82
export const VASE_BANDS = [
  { v0: 0.0, v1: 0.112, kind: 'foot' }, { v0: 0.116, v1: 0.142, kind: 'lines' }, { v0: 0.146, v1: 0.245, kind: 'petals', n: 10 },
  { v0: 0.25, v1: 0.565, kind: 'lotus', n: 5 }, { v0: 0.575, v1: 0.66, kind: 'ruyi', n: 6 }, { v0: 0.668, v1: 0.79, kind: 'leaves', n: 10 },
  { v0: 0.795, v1: 0.815, kind: 'lines' }, { v0: 0.84, v1: 0.92, kind: 'waves' },
];

/**
 * 大理石插屏 table screen: zitan stand (抱鼓墩 feet, 站牙, 绦环板 with a pierced 海棠 opening) holding a round
 * 大理石 "dream stone" panel whose natural veining reads as misty mountains. keys: { wood, marble, brass }.
 */
export function tableScreen(b, keys, base, wear) {
  const W = adder(b, keys.wood, base, wear), Mb = adder(b, keys.marble, base);
  for (const sx of [-1, 1]) {
    const s = new THREE.Shape(); s.moveTo(-0.075, 0); s.lineTo(0.075, 0); s.lineTo(0.075, 0.012); s.quadraticCurveTo(0.06, 0.03, 0.025, 0.034); s.lineTo(-0.025, 0.034); s.quadraticCurveTo(-0.06, 0.03, -0.075, 0.012); s.closePath();
    W(extrude(s, 0.03, 0.002, 8), M(sx * 0.13, 0, 0, Math.PI / 2));
    // 抱鼓: little drum on each foot, either side of the post
    for (const sz of [-1, 1]) W(lathe([[0, 0], [0.016, 0], [0.019, 0.004], [0.019, 0.01], [0.016, 0.014], [0, 0.014]], 14), M(sx * 0.13, 0.034, sz * 0.026, 0, Math.PI / 2 * sz));
    W(cbox(0.022, 0.37, 0.022, 0.003, 'y'), M(sx * 0.13, 0.034 + 0.185, 0));
    W(lathe([[0, 0], [0.012, 0], [0.013, 0.006], [0.008, 0.012], [0.004, 0.02], [0, 0.022]], 10), M(sx * 0.13, 0.404, 0));   // post finial
    const sp = new THREE.Shape(); sp.moveTo(0, 0); sp.lineTo(0.045, 0); sp.bezierCurveTo(0.03, 0.006, 0.018, 0.02, 0.014, 0.034); sp.bezierCurveTo(0.01, 0.05, 0.004, 0.06, 0, 0.07); sp.closePath();
    for (const sz of [-1, 1]) W(extrude(sp, 0.008, 0.001, 8), M(sx * 0.13, 0.034, sz * 0.011, sz > 0 ? -Math.PI / 2 : Math.PI / 2));
  }
  // lower rails + 绦环板 with a pierced 海棠 (crab-apple) opening
  W(cbox(0.24, 0.02, 0.02, 0.003, 'x'), M(0, 0.07, 0)); W(cbox(0.24, 0.018, 0.02, 0.003, 'x'), M(0, 0.128, 0));
  {
    const ps = new THREE.Shape(); ps.moveTo(-0.118, -0.019); ps.lineTo(0.118, -0.019); ps.lineTo(0.118, 0.019); ps.lineTo(-0.118, 0.019); ps.closePath();
    const h = new THREE.Path(); const n = 40;
    for (let i = 0; i <= n; i++) { const a = (i / n) * Math.PI * 2; const r = 1 - 0.18 * Math.pow(Math.abs(Math.cos(2 * a)), 3); const x = Math.cos(a) * 0.05 * r, y = Math.sin(a) * 0.0115 * r; i ? h.lineTo(x, y) : h.moveTo(x, y); }
    ps.holes.push(h);
    W(extrude(ps, 0.008, 0.0012, 12), M(0, 0.099, 0));
  }
  // screen frame with circular opening (圆光), beaded inner edge
  const fs = new THREE.Shape(); fs.moveTo(-0.118, 0); fs.lineTo(0.118, 0); fs.lineTo(0.118, 0.25); fs.lineTo(-0.118, 0.25); fs.closePath();
  const hole = new THREE.Path(); hole.absarc(0, 0.125, 0.098, 0, Math.PI * 2, true); fs.holes.push(hole);
  W(extrude(fs, 0.022, 0.002, 48), M(0, 0.15, 0));
  for (const zz of [0.0112, -0.0112]) W(new THREE.TorusGeometry(0.0985, 0.0026, 6, 64), M(0, 0.275, zz));
  // marble disc: front cap carries the dream-stone image (cylinder cap UVs map the disc to the unit square)
  const disc = new THREE.CylinderGeometry(0.0995, 0.0995, 0.012, 64, 1); disc.rotateX(Math.PI / 2);
  { const P = disc.attributes.position, N = disc.attributes.normal, U = disc.attributes.uv;
    for (let i = 0; i < P.count; i++) if (Math.abs(N.getZ(i)) > 0.5) U.setXY(i, 0.5 + P.getX(i) / 0.199 * (N.getZ(i) > 0 ? 1 : -1), 0.5 + P.getY(i) / 0.199); }
  Mb(disc, M(0, 0.275, 0.0));
  return 0.43;
}

/** Brass pricket candlestick (烛台) with a red candle. keys {brass, candle, wick}. Returns flame tip local y. */
export function candlestick(b, keys, base, R) {
  const B = adder(b, keys.brass, base), Cd = adder(b, keys.candle, base), Wk = adder(b, keys.wick, base);
  B(lathe([[0, 0], [0.072, 0], [0.074, 0.004], [0.07, 0.012], [0.06, 0.016], [0.03, 0.022], [0.02, 0.03], [0.022, 0.04], [0.016, 0.05], [0.014, 0.08], [0.02, 0.09], [0.024, 0.098],
    [0.016, 0.108], [0.012, 0.14], [0.011, 0.18], [0.018, 0.19], [0.022, 0.198], [0.014, 0.206], [0.012, 0.23], [0.016, 0.24], [0.058, 0.25], [0.062, 0.256], [0.058, 0.262],
    [0.05, 0.26], [0.02, 0.262], [0.012, 0.27], [0.0, 0.272]], 24, { sharp: [1, 21] }));
  const cy = 0.262, ch = 0.15 + R() * 0.03;
  // candle (slight taper), melted top rim + a couple of wax drips
  // r3b: the candle is two parts: the body, and the top 2 cm (rim, melt pool) on its own key so it can glow — the
  // wax around a burning wick is lit from inside (uv.y = 0..1 up the top band, 1 in the pool: emissive gradient)
  const body = lathe([[0, 0], [0.0215, 0], [0.0205, ch * 0.6], [0.0199, ch - 0.02], [0, ch - 0.02]], 32, { sharp: [1, 3] });
  const top = lathe([[0, ch - 0.02], [0.0199, ch - 0.02], [0.0198, ch - 0.014], [0.0197, ch - 0.008], [0.0192, ch - 0.0025], [0.0178, ch - 0.0008], [0.0155, ch - 0.0035], [0.011, ch - 0.0062], [0.004, ch - 0.0078], [0, ch - 0.008]], 32, { sharp: [1, 6] });
  // the rim burns down unevenly (one side lower), the pool inside is glossy and a little lighter (translucent wax)
  { const P = top.attributes.position; const ph = R() * 6.28; for (let i = 0; i < P.count; i++) { const y = P.getY(i); if (y > ch - 0.012) { const a = Math.atan2(P.getX(i), P.getZ(i)); P.setY(i, y - 0.0028 * (0.5 + 0.5 * Math.cos(a - ph)) * Math.min(1, (y - ch + 0.012) / 0.01)); } } top.computeVertexNormals(); }
  applyWear(top, (p, n) => (p.y > ch - 0.009 && n.y > 0.5 ? [0.18, 0.2, -0.65] : [0.06, 0.1, -0.2]));
  { const P = top.attributes.position, uv = top.attributes.uv;
    for (let i = 0; i < P.count; i++) { const y = P.getY(i), r = Math.hypot(P.getX(i), P.getZ(i)); uv.setY(i, r < 0.0186 && y > ch - 0.0095 ? 1 : Math.max(0, Math.min(1, (y - ch + 0.02) / 0.02))); } }
  Cd(body, M(0, cy, 0));
  b.add(keys.candleTop || keys.candle, top, base.clone().multiply(M(0, cy, 0)));
  for (let k = 0; k < 3; k++) {
    const a = R() * Math.PI * 2, len = 0.02 + R() * 0.05;
    Cd(sweep([V3(Math.sin(a) * 0.0195, cy + ch - 0.002, Math.cos(a) * 0.0195), V3(Math.sin(a) * 0.0212, cy + ch - len * 0.5, Math.cos(a) * 0.0212), V3(Math.sin(a) * 0.0208, cy + ch - len, Math.cos(a) * 0.0208)],
      { r: (t) => lerp(0.003, 0.0042, t), radial: 6 }));
  }
  // r3b: one run of wax reached the drip pan and spread into a small flat puddle (with a thin trail up the socket)
  { const a = (ch * 997.3) % 6.283, px = Math.sin(a) * 0.034, pz = Math.cos(a) * 0.034;
    const pud = blobDisc(0.0085 + (ch * 131) % 0.004, 0.0016, 18, ch * 53.1);
    applyWear(pud, (p, n) => (n.y > 0.5 ? [0.1, 0.15, -0.55] : null));
    Cd(pud, M(px, cy - 0.0019, pz, a));
    Cd(sweep([V3(Math.sin(a) * 0.0208, cy + 0.006, Math.cos(a) * 0.0208), V3(Math.sin(a) * 0.0232, cy + 0.0012, Math.cos(a) * 0.0232), V3(px * 0.85, cy - 0.0008, pz * 0.85)], { r: (t) => lerp(0.0014, 0.0022, t), radial: 6 }));
  }
  // r3: a burnt, curling wick (black, the tip bent over) standing in a glossy melt pool; the rim is uneven
  Wk(sweep([V3(0, cy + ch - 0.009, 0), V3(0.0004, cy + ch + 0.004, 0), V3(0.0009, cy + ch + 0.0095, 0.0002), V3(0.0026, cy + ch + 0.0118, 0.0006)], { r: (t) => lerp(0.00115, 0.0008, t), radial: 5 }));
  return cy + ch + 0.008;
}

/** 灵璧石 scholar's rock on a carved stand. keys {stone, wood} */
export function scholarRock(b, keys, base, noise3, pre) {
  const S = adder(b, keys.stone, base), W = adder(b, keys.wood, base);
  W(lathe([[0, 0], [0.085, 0], [0.09, 0.006], [0.088, 0.018], [0.08, 0.026], [0, 0.026]], 32, { metric: true }), M(0, 0, 0, 0, 0, 0, [1.25, 1, 0.8]));
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4; W(cbox(0.02, 0.012, 0.02, 0.004, 'y'), M(Math.cos(a) * 0.085, -0.004, Math.sin(a) * 0.055)); }
  // r3: a real 供石 — a leaning peak with tunnels and worm holes, fluted, sunk 3 mm into its fitted stand
  // (generated 1.26 m tall, scaled x0.2 -> ~25 cm, the stand's footprint ~0.21 x 0.14)
  void noise3;
  S(taihuGeo(TAIHU.rock, 0.2, pre), M(0, 0.023, 0, 0.4));
}

/** 宣德炉 censer with 朝冠耳 on a wooden stand, ash + stick. keys {bronze, wood, ash, stick}. Returns stick tip local y. */
export function censer(b, keys, base) {
  const Br = adder(b, keys.bronze, base), W = adder(b, keys.wood, base), A = adder(b, keys.ash, base), St = adder(b, keys.stick, base);
  // r3: fitted 紫檀 炉座 — dished top, waist, cusped skirt, on three small scroll feet
  W(lathe([[0, 0.012], [0.064, 0.012], [0.07, 0.016], [0.074, 0.026], [0.07, 0.03], [0.072, 0.036], [0.076, 0.04], [0.076, 0.046], [0.06, 0.047], [0, 0.044]], 32, { metric: true, sharp: [7] }));
  for (let k = 0; k < 3; k++) { const a = (k / 3) * Math.PI * 2 + Math.PI / 3; W(sweep([V3(Math.sin(a) * 0.058, 0.014, Math.cos(a) * 0.058), V3(Math.sin(a) * 0.066, 0.006, Math.cos(a) * 0.066), V3(Math.sin(a) * 0.071, 0.0, Math.cos(a) * 0.071), V3(Math.sin(a) * 0.075, 0.004, Math.cos(a) * 0.075)], { r: (t) => lerp(0.008, 0.005, t), radial: 8 })); }
  const y0 = 0.058;
  // 宣德炉 冲天耳 type: compressed globular belly (扁鼓腹), short concave neck, thick everted lip, three 乳足.
  // Cast bronze ~4 mm wall: the inner wall is part of the same profile (ash sits 1 cm below the lip).
  Br(lathe([[0, 0.004], [0.026, 0.002], [0.044, 0.006], [0.057, 0.014], [0.065, 0.025], [0.068, 0.036], [0.066, 0.046], [0.059, 0.055], [0.052, 0.061],
    [0.0495, 0.066], [0.051, 0.072], [0.0565, 0.077], [0.0605, 0.0795], [0.061, 0.083], [0.057, 0.0838], [0.0505, 0.081], [0.046, 0.075], [0.046, 0.066], [0.05, 0.05], [0.0, 0.04]], 40, { sharp: [13] }), M(0, y0, 0));
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + Math.PI / 6;
    Br(lathe([[0, 0], [0.0025, 0.0004], [0.0065, 0.0035], [0.0095, 0.009], [0.0112, 0.015], [0.0105, 0.02], [0, 0.021]], 14), M(Math.sin(a) * 0.041, y0 - 0.013, Math.cos(a) * 0.041));
  }
  // 冲天耳: two upright loop ears rising from the lip, flat rectangular section, a little splayed
  for (const sx of [-1, 1]) {
    const P = (x, y, z) => V3(sx * x, y0 + y, z);
    Br(sweep([P(0.0545, 0.081, -0.0175), P(0.0565, 0.1, -0.0175), P(0.059, 0.113, -0.011), P(0.0598, 0.1165, 0), P(0.059, 0.113, 0.011), P(0.0565, 0.1, 0.0175), P(0.0545, 0.081, 0.0175)],
      { r: [0.0032, 0.0058], n: 4, radial: 12, up: V3(1, 0, 0), step: 0.006 }));
  }
  // ash bed (slightly domed, raked by the incense spatula) + the stick
  A(lathe([[0, 0.0755], [0.02, 0.0752], [0.038, 0.0745], [0.0462, 0.0738], [0.0462, 0.07], [0, 0.07]], 40), M(0, y0, 0));
  St(rod([0, y0 + 0.074, 0], [0.004, y0 + 0.161, 0.002], 0.0016, 5));
  return y0 + 0.161;
}

/** 箸瓶 of the 炉瓶三事: small bronze vase holding the incense tongs (香箸) and spatula (香铲). keys {bronze, brass} */
export function toolVase(b, keys, base) {
  const Br = adder(b, keys.bronze, base, (p) => [0, 0, p.y > 0.085 ? -0.3 : 0]);
  // tools: the same bronze, hand-polished along the shafts (lighter, glossier), dark in the cast collars
  const Bs = adder(b, keys.bronze, base, (p) => [0.22, -0.1, -0.45]);
  Br(lathe([[0, 0], [0.019, 0], [0.021, 0.004], [0.02, 0.008], [0.026, 0.03], [0.027, 0.045], [0.02, 0.062], [0.012, 0.074], [0.011, 0.084], [0.016, 0.092], [0.0165, 0.095], [0.0125, 0.094], [0.009, 0.085], [0.009, 0.07]], 24, { metric: true }));
  // r3: 香箸 (a pair of slender chopsticks, square-ish upper third, tips together, a cast knob cap each) and
  // 香铲 (incense spatula: shaft with a collar and a flat, rounded spade head) — heads up, as the set is displayed
  const top = (a, lean, len) => [a[0] + Math.sin(lean) * len, a[1] + Math.cos(lean) * len, a[2] - 0.06 * len];
  for (const [dx, dz, lean] of [[-0.0028, 0.001, -0.075], [0.0028, -0.001, -0.06]]) {
    const a = [dx, 0.012, dz], t = top(a, lean, 0.19);
    Bs(sweep([V3(...a), V3(...t)], { r: (u) => lerp(0.0013, 0.0021, u), n: 3, curve: 'line', seg: 1, radial: 6, up: V3(0, 0, 1) }));
    Bs(lathe([[0, 0], [0.0028, 0], [0.0032, 0.003], [0.0022, 0.0055], [0.003, 0.0075], [0.0016, 0.0105], [0, 0.011]], 10), M(t[0], t[1] - 0.001, t[2], 0, 0, -lean));
  }
  {
    const a = [0.002, 0.012, 0.0], t = top(a, 0.13, 0.17);
    Bs(sweep([V3(...a), V3(...t)], { r: (u) => lerp(0.0016, 0.0022, u), radial: 7, curve: 'line', seg: 1, up: V3(0, 0, 1) }));
    Bs(lathe([[0, 0], [0.003, 0], [0.0034, 0.0025], [0.0026, 0.005], [0, 0.0055]], 10), M(t[0], t[1] - 0.004, t[2], 0, 0, -0.13));
    // spade: a thin rounded blade, slightly dished, rising from the collar
    const s = new THREE.Shape(); s.moveTo(-0.0035, 0); s.lineTo(0.0035, 0);
    s.quadraticCurveTo(0.0105, 0.004, 0.0105, 0.014); s.quadraticCurveTo(0.0105, 0.026, 0, 0.027); s.quadraticCurveTo(-0.0105, 0.026, -0.0105, 0.014); s.quadraticCurveTo(-0.0105, 0.004, -0.0035, 0);
    Bs(extrude(s, 0.0016, 0.0005, 8), M(t[0] + 0.0001, t[1] + 0.0005, t[2], 0.6, 0.05, -0.13));
  }
}

/** 手卷 handscroll lying on its side: brocade wrapper, jade-white roller knobs, silk tie with a toggle. keys {cover, knob, tie} */
export function handscroll(b, keys, base, len = 0.30, r = 0.021) {
  const C = adder(b, keys.cover, base), K = adder(b, keys.knob, base), T = adder(b, keys.tie, base);
  const roll = new THREE.CylinderGeometry(r, r, len, 28, 6, true); roll.rotateZ(Math.PI / 2);
  { const P = roll.attributes.position, U = roll.attributes.uv; for (let i = 0; i < P.count; i++) U.setXY(i, P.getX(i), Math.atan2(P.getZ(i), P.getY(i)) * r); }
  C(roll, M(0, r, 0));
  for (const sx of [-1, 1]) {
    C(new THREE.CircleGeometry(r * 0.98, 24).rotateY(sx * Math.PI / 2), M(sx * len / 2, r, 0));
    K(lathe([[0, 0], [0.008, 0], [0.0095, 0.004], [0.009, 0.012], [0.0105, 0.016], [0, 0.017]], 16), M(sx * len / 2, r, 0, 0, 0, -sx * Math.PI / 2));
  }
  // silk tie: two wraps around the middle and a dangling end with a jade 别子
  for (const dx of [-0.006, 0.006]) T(new THREE.TorusGeometry(r + 0.0012, 0.0016, 5, 32).rotateY(Math.PI / 2), M(0.03 + dx, r, 0));
  T(sweep([V3(0.03, r * 2, 0.002), V3(0.05, r * 1.9, 0.02), V3(0.07, r * 1.0, 0.03), V3(0.085, 0.003, 0.035), V3(0.11, 0.0016, 0.04)], { r: [0.0008, 0.004], n: 6, radial: 8, step: 0.01 }));
  K(cbox(0.03, 0.006, 0.01, 0.0025, 'x'), M(0.04, r * 2 + 0.003, 0.0, 0, 0, 0.15));
}

/** 官皮箱 document box (huanghuali, brass mounts): 盝顶 lid, two front doors, round 面叶 plate with a hasp,
 *  corner mounts, side bail handles, cusped base. keys {wood, brass}. Origin = floor centre. */
export function documentBox(b, keys, base, wear) {
  const Wd = adder(b, keys.wood, base, wear), Bs = adder(b, keys.brass, base, (p, n) => [n.z > 0.5 ? 0.06 : 0, 0.2, n.z > 0.5 ? -0.35 : 0]);
  const W = 0.33, D = 0.25, Hb = 0.045, H = 0.30, lidH = 0.055;
  // base with cusped apron
  Wd(cbox(W + 0.012, 0.016, D + 0.012, 0.003, 'x'), M(0, Hb - 0.008, 0));
  const ap = new THREE.Shape(); ap.moveTo(-W / 2, 0); ap.lineTo(W / 2, 0); ap.lineTo(W / 2, -0.03); ap.quadraticCurveTo(W / 2 - 0.03, -0.03, W / 2 - 0.05, -0.012); ap.lineTo(-W / 2 + 0.05, -0.012); ap.quadraticCurveTo(-W / 2 + 0.03, -0.03, -W / 2, -0.03); ap.closePath();
  for (const [rz, z] of [[0, D / 2 - 0.006], [Math.PI, -D / 2 + 0.006]]) Wd(extrude(ap, 0.012, 0.001, 6), M(0, Hb - 0.016, z, rz));
  // case body with the two doors proud by 2 mm and a centre stile
  Wd(cbox(W, H - Hb - lidH, D, 0.004, 'y'), M(0, Hb + (H - Hb - lidH) / 2, 0));
  const dh = H - Hb - lidH - 0.03;
  for (const sx of [-1, 1]) Wd(cbox(W / 2 - 0.026, dh, 0.006, 0.0025, 'y'), M(sx * (W / 4 - 0.004), Hb + 0.015 + dh / 2, D / 2 + 0.002));
  // 盝顶 lid: sloped top edges
  const lid = new THREE.CylinderGeometry(Math.SQRT1_2, Math.SQRT1_2, 1, 4, 1); lid.rotateY(Math.PI / 4);
  { const P = lid.attributes.position; for (let i = 0; i < P.count; i++) { const top = P.getY(i) > 0; P.setXYZ(i, Math.sign(P.getX(i)) * (top ? W / 2 - 0.03 : W / 2), (top ? lidH : 0), Math.sign(P.getZ(i)) * (top ? D / 2 - 0.03 : D / 2)); } }
  { const P = lid.attributes.position, U = lid.attributes.uv; for (let i = 0; i < P.count; i++) U.setXY(i, P.getX(i) + P.getZ(i) * 0.3, P.getY(i) + P.getZ(i)); }
  const lidF = lid.index !== null ? lid.toNonIndexed() : lid; lidF.computeVertexNormals();
  Wd(lidF, M(0, H - lidH, 0));
  Wd(cbox(W + 0.004, 0.012, D + 0.004, 0.003, 'x'), M(0, H - lidH + 0.004, 0));
  // brass: round 面叶 at the door meeting, hasp 拍子 from the lid, little lock nose, door hinges, corner mounts, bail handles
  const fz = D / 2 + 0.0055;
  Bs(new THREE.CylinderGeometry(0.03, 0.03, 0.0014, 32).rotateX(Math.PI / 2), M(0, Hb + 0.015 + dh * 0.62, fz));
  Bs(cbox(0.016, 0.07, 0.0016, 0.002, 'y'), M(0, H - lidH - 0.015, fz + 0.0012));
  Bs(lathe([[0, 0], [0.004, 0], [0.004, 0.006], [0.0025, 0.009], [0, 0.009]], 10).rotateX(Math.PI / 2), M(0, H - lidH - 0.05, fz + 0.001));
  for (const sx of [-1, 1]) for (const yy of [0.25, 0.8]) Bs(cbox(0.022, 0.03, 0.0012, 0.0005, 'x'), M(sx * (W / 2 - 0.016), Hb + 0.015 + dh * yy, fz + 0.0003));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    Bs(cbox(0.03, 0.0012, 0.03, 0.001, 'x'), M(sx * (W / 2 - 0.013), H - lidH + 0.0105, sz * (D / 2 - 0.013)));
    Bs(cbox(0.0012, 0.03, 0.03, 0.001, 'y'), M(sx * (W / 2 + 0.0006), H - lidH - 0.012, sz * (D / 2 - 0.013)));
  }
  for (const sx of [-1, 1]) {
    Bs(cbox(0.0014, 0.028, 0.05, 0.002, 'z'), M(sx * (W / 2 + 0.0007), H - lidH - 0.05, 0));
    Bs(sweep([V3(sx * (W / 2 + 0.002), H - lidH - 0.042, -0.026), V3(sx * (W / 2 + 0.006), H - lidH - 0.075, -0.02), V3(sx * (W / 2 + 0.007), H - lidH - 0.085, 0), V3(sx * (W / 2 + 0.006), H - lidH - 0.075, 0.02), V3(sx * (W / 2 + 0.002), H - lidH - 0.042, 0.026)], { r: 0.0022, radial: 6, step: 0.008 }));
  }
  return { min: [-W / 2 - 0.01, 0, -D / 2 - 0.01], max: [W / 2 + 0.01, H, D / 2 + 0.01] };
}

/** Small round lacquer incense box (香盒). key */
export function incenseBox(b, key, base) {
  const A = adder(b, key, base);
  // r3: 剔红 carved cinnabar lacquer (永乐 style): body + lid walls with a carved 锦地 diaper band, the lid top carved
  // in relief — a five-petal flower roundel framed by a ring of peony leaves on a diaper ground. The carving is
  // real geometry (dense polar grid / cylinder bands); dust and the black under-layer read in the recesses (aWear).
  const R0 = 0.0405, Hb = 0.021, Hl = 0.019;
  A(lathe([[0, 0], [0.034, 0], [0.037, 0.0015], [0.0385, 0.004], [0.0385, 0.0035], [0, 0.0035]], 32));   // foot ring
  A(carvedBand(0.0385, 0.004, Hb - 0.0005, 36, 0.0009));                                               // body wall
  A(lathe([[0.0372, Hb - 0.001], [0.0388, Hb - 0.001], [0.0388, Hb + 0.0012], [0.0372, Hb + 0.0012]], 32));  // the dark seam lip
  A(carvedBand(R0, Hb + 0.0012, Hb + Hl - 0.004, 40, 0.0009));                                         // lid wall
  A(lathe([[R0, Hb + Hl - 0.004], [R0 - 0.0005, Hb + Hl - 0.0015], [R0 - 0.0025, Hb + Hl - 0.0005], [0.0, Hb + Hl - 0.0005]], 40));   // rounded lid shoulder (closed under the carving)
  A(carvedTop(R0 - 0.0025, Hb + Hl));
}
/** Cylinder wall r, y0..y1 with a carved lozenge diaper (锦纹): raised diamonds, grooves cut `depth`, n per turn. */
function carvedBand(r, y0, y1, n, depth) {
  const NA = n * 10, NY = Math.max(4, Math.round((y1 - y0) / 0.0008));
  const pos = [], uv = [], idx = [], wear = [];
  const per = (y1 - y0) * 0.5;
  for (let j = 0; j <= NY; j++) {
    const v = j / NY, y = y0 + (y1 - y0) * v;
    for (let i = 0; i <= NA; i++) {
      const a = (i / NA) * Math.PI * 2, s = (i / NA) * n;
      const p = s + (y - y0) / per, q = s - (y - y0) / per;
      const f = Math.abs(p - Math.round(p)) + Math.abs(q - Math.round(q));     // 0 at the lattice lines .. 1 in cells
      const k = Math.min(1, Math.max(0, (f - 0.12) / 0.12));                 // grooves along the lattice
      const edge = Math.min(v, 1 - v) * (y1 - y0) < 0.0012 ? 1 : k;            // plain rim bands top and bottom
      const rr = r - depth * (1 - edge);
      pos.push(Math.sin(a) * rr, y, Math.cos(a) * rr); uv.push(a * r, y);
      wear.push(-0.55 * (1 - edge), 0.0, 0.5 * (1 - edge));
    }
  }
  for (let j = 0; j < NY; j++) for (let i = 0; i < NA; i++) { const a = j * (NA + 1) + i, b2 = a + NA + 1; idx.push(a, a + 1, b2, b2, a + 1, b2 + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aWear', new THREE.Float32BufferAttribute(wear, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
/** Carved lid top (polar grid, slightly domed): five-petal flower roundel, a ring of six lobed peony leaves with
 *  incised veins, lozenge diaper ground, a plain border. Heights in metres above the ground plane. */
function carvedTop(R, y) {
  const NR = 70, NA = 288;
  const pos = [], uv = [], idx = [], wear = [];
  const sm = (a, b2, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b2 - a))); return t * t * (3 - 2 * t); };
  for (let j = 0; j <= NR; j++) {
    const r = (j / NR) * R;
    for (let i = 0; i <= NA; i++) {
      const a = (i / NA) * Math.PI * 2, x = Math.sin(a) * r, z = Math.cos(a) * r;
      let h = 0.0011 * (1 - (r / R) ** 2), w = 0;                     // dome
      // diaper ground (lozenges): fine grooves
      const s = 1 / 0.0034, p = (x + z) * s, q = (x - z) * s;
      const f = Math.abs(p - Math.round(p)) + Math.abs(q - Math.round(q));
      let relief = -0.00035 * (1 - sm(0.1, 0.2, f));
      // flower roundel: 5 petals (r < 13 mm), each petal a raised lobe with a centre groove, a seed-pod centre
      const pet = 0.0085 + 0.0045 * Math.cos(5 * a), inFl = 1 - sm(pet - 0.0012, pet, r);
      const vein = Math.abs(Math.sin(5 * a * 0.5 + Math.PI / 4 * 0)) < 0.08 && r > 0.003 ? 0.0003 : 0;
      let motif = inFl * (0.0013 + 0.0004 * Math.cos(r / pet * 3.1) - vein);
      if (r < 0.0032) motif = 0.0016 - 0.00035 * (Math.sin(x * 2600) * Math.sin(z * 2600) > 0.3 ? 1 : 0);   // seed pod with pits
      // leaf ring: 6 lobed leaves on a circle at 23 mm, each an elongated lobe along the tangent, midrib incised
      const ring = 0.0235, ang = a * 6 / (Math.PI * 2), lf = ang - Math.round(ang);
      const dt = lf * (2 * Math.PI * ring / 6), dr = r - ring - 0.0016 * Math.sin(lf * Math.PI * 2);
      const lobe = 1 + 0.18 * Math.cos(lf * 6 * Math.PI);
      const e = (dt / (0.0105 * lobe)) ** 2 + (dr / (0.0052 * lobe)) ** 2;
      const leaf = 1 - sm(0.82, 1.0, e);
      const rib = Math.abs(dr + 0.0012 * Math.sin(lf * 5)) < 0.00028 ? 0.00035 : 0;
      motif = Math.max(motif, leaf * (0.0012 + 0.00025 * (1 - e) - rib));
      // plain raised border ring
      const border = sm(R - 0.0032, R - 0.0026, r);
      h += Math.max(relief * (1 - Math.max(inFl, leaf)), motif);
      h = h * (1 - border) + border * 0.0012;
      const lip = sm(R - 0.0008, R, r); h = h * (1 - lip) - lip * 0.0005;     // rolls down onto the shoulder
      w = Math.max(0, -relief) > 0 && motif < 0.0004 ? 1 : 0;
      pos.push(x, y + h, z); uv.push(x, z);
      // recesses: dust and the dark under-layer show (darker, matt); high relief rubbed (lighter, glossier)
      const hi = Math.max(0, Math.min(1, (h - 0.0009) / 0.0008));
      wear.push(-0.5 * w * (1 - sm(0.1, 0.2, f)) - 0.25 * (motif < 0.0003 ? 1 : 0) + 0.12 * hi, 0, 0.45 * w - 0.35 * hi);
    }
  }
  for (let j = 0; j < NR; j++) for (let i = 0; i < NA; i++) { const a = j * (NA + 1) + i, b2 = a + NA + 1; idx.push(a, b2, a + 1, a + 1, b2, b2 + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aWear', new THREE.Float32BufferAttribute(wear, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** Orchid 蕙蘭 in a celadon pot on a little stand: a fountain of arching strap leaves (narrow at the base, widest
 *  at a third, long acuminate tips, a few with dry brown tips) and two spikes of pale green flowers (3 sepals,
 *  2 hooded petals, a spotted down-curled lip). keys {pot, wood, soil, leaf, flower} */
export function orchid(b, keys, base, R) {
  const P = adder(b, keys.pot, base), W = adder(b, keys.wood, base), So = adder(b, keys.soil, base), L = adder(b, keys.leaf, base), F = adder(b, keys.flower, base);
  W(lathe([[0, 0], [0.085, 0], [0.09, 0.008], [0.088, 0.02], [0.08, 0.026], [0, 0.026]], 32, { metric: true }));
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4; W(cbox(0.018, 0.01, 0.018, 0.003, 'y'), M(Math.cos(a) * 0.072, -0.004, Math.sin(a) * 0.072)); }
  P(lathe([[0, 0], [0.06, 0], [0.064, 0.006], [0.072, 0.05], [0.08, 0.1], [0.088, 0.112], [0.084, 0.118], [0.078, 0.112], [0.07, 0.1], [0.06, 0.04], [0, 0.03]], 32, { sharp: [1] }), M(0, 0.026, 0));
  So(new THREE.CylinderGeometry(0.074, 0.07, 0.01, 24), M(0, 0.026 + 0.1, 0));
  const top = 0.026 + 0.105;
  // leaves
  const nL = 24;
  for (let k = 0; k < nL; k++) {
    const a = (k / nL) * Math.PI * 2 + (R() - 0.5) * 0.5, len = 0.26 + R() * 0.26, rise = 0.14 + R() * 0.22, out = 0.1 + R() * 0.24;
    const pts = [];
    const sx = (R() - 0.5) * 0.03, sz = (R() - 0.5) * 0.03;
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      const r = out * t, y = rise * Math.sin(Math.PI * 0.6 * t) * (1 - 0.3 * t * t) - t * t * t * len * 0.35;
      pts.push(V3(sx + Math.cos(a) * r, top + 0.004 + Math.max(y, -0.09), sz + Math.sin(a) * r));
    }
    const wmax = 0.0045 + R() * 0.0025;
    const g = sweep(pts, { r: (t) => [0.0006, wmax * Math.pow(Math.sin(Math.PI * Math.min(1, 0.06 + t * 0.97)), 0.7) * (t < 0.15 ? 0.45 + 3.6 * t : 1)], n: 2, radial: 6, step: 0.018, caps: false, up: V3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(0.3).add(V3(0, 1, 0)).normalize() });
    // a few leaves have dry, brown tips (wear attribute: darker, warmer, rougher toward the tip)
    const dry = R() < 0.3;
    const pa = g.attributes.position, wa = new Float32Array(pa.count * 3);
    for (let i = 0; i < pa.count; i++) { const tt = Math.min(1, Math.hypot(pa.getX(i) - sx, pa.getZ(i) - sz) / Math.max(out, 0.01)); const d = dry ? Math.max(0, (tt - 0.82) / 0.18) : 0; wa[i * 3] = -0.1 * tt + 0.9 * d; wa[i * 3 + 1] = 2.6 * d; wa[i * 3 + 2] = 0.8 * d; }
    g.setAttribute('aWear', new THREE.BufferAttribute(wa, 3));
    L(g);
  }
  // flower spikes
  for (let k = 0; k < 2; k++) {
    const a = R() * Math.PI * 2, h = 0.28 + R() * 0.08;
    const spts = [V3(0, top, 0), V3(Math.cos(a) * 0.015, top + h * 0.5, Math.sin(a) * 0.015), V3(Math.cos(a) * 0.05, top + h, Math.sin(a) * 0.05)];
    L(sweep(spts, { r: 0.0017, radial: 6 }));
    const cv = new THREE.CatmullRomCurve3(spts);
    for (let f = 0; f < 4; f++) {
      const t = 0.5 + f * 0.15, P2 = cv.getPointAt(Math.min(1, t));
      const face = a + (f % 2 ? 0.9 : -0.9) + (R() - 0.5) * 0.6;                     // flowers alternate along the spike
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -face, 0.25, 'YZX'));
      const m = (lx, ly, lz, yaw, pitch, roll) => new THREE.Matrix4().compose(P2.clone().add(V3(lx, ly, lz).applyQuaternion(q)), q.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(roll, yaw, pitch, 'YZX'))), V3(1, 1, 1));
      F(rod([0, 0, 0], [0.012, -0.004, 0], 0.0011, 5), m(0, 0, 0, 0, 0, 0));        // pedicel
      const fx = 0.012;
      // 3 sepals: dorsal up, two lateral spreading
      F(leafGeo(0.022, 0.006, 0.25, 0.1, 5, 1), m(fx, 0, 0, 0, Math.PI / 2 - 0.25, 0));
      F(leafGeo(0.021, 0.006, 0.25, 0.15, 5, 1), m(fx, 0, 0, -1.9, 0.1, 0));
      F(leafGeo(0.021, 0.006, 0.25, 0.15, 5, 1), m(fx, 0, 0, 1.9, 0.1, 0));
      // 2 petals hooded forward over the column
      F(leafGeo(0.013, 0.005, 0.4, 0.05, 4, 1), m(fx, 0.002, 0, -0.5, 0.9, 0));
      F(leafGeo(0.013, 0.005, 0.4, 0.05, 4, 1), m(fx, 0.002, 0, 0.5, 0.9, 0));
      // lip curled down and forward (pale, spotted — the spots are carried by the wear attribute)
      const lip = leafGeo(0.014, 0.008, 0.5, 0.5, 5, 2);
      const la = lip.attributes.position, lw = new Float32Array(la.count * 3);
      for (let i = 0; i < la.count; i++) { const sp = Math.sin(la.getX(i) * 900 + la.getZ(i) * 1300) > 0.6 && la.getX(i) > 0.004 ? 1 : 0; lw[i * 3] = 0.15 - 0.6 * sp; lw[i * 3 + 1] = 3.0 * sp; }
      lip.setAttribute('aWear', new THREE.BufferAttribute(lw, 3));
      F(lip, m(fx + 0.002, -0.002, 0, 0, -0.5, 0));
    }
  }
}

/** 盆景: shallow oval basin with a rock, a little old tree and moss. keys {basin, stone, bark, foliage, moss} */
export function penjing(b, keys, base, R, noise3, o = {}) {
  const Bs = adder(b, keys.basin, base), S = adder(b, keys.stone, base), Bk = adder(b, keys.bark, base), Fo = adder(b, keys.foliage, base), Mo = adder(b, keys.moss, base);
  // r3: basin with a defined, unglazed-looking foot ring (darker, matt) and a rolled lip; glaze pools in the cove
  Bs(lathe([[0, 0.002], [0.092, 0.002], [0.093, 0], [0.098, 0], [0.1, 0.004], [0.104, 0.006], [0.112, 0.03], [0.118, 0.036], [0.1185, 0.0385], [0.114, 0.0395], [0.108, 0.035], [0.104, 0.032], [0, 0.03]], 56, { sharp: [3, 5], metric: true }),
    M(0, 0.008, 0, 0, 0, 0, [1.55, 1, 1]));
  { const ring = lathe([[0.0925, 0.0005], [0.0985, 0.0005], [0.0985, 0.0035], [0.0925, 0.0035]], 56); applyWear(ring, () => [-0.35, 0.3, 0.5]); Bs(ring, M(0, 0.0065, 0, 0, 0, 0, [1.55, 1, 1])); }
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4; Bs(cbox(0.022, 0.01, 0.018, 0.003, 'y'), M(Math.cos(a) * 0.13, 0.004, Math.sin(a) * 0.075)); }
  // moss mound: lumpy, and its texture scaled down to penjing size (cushion moss a few mm tall)
  const mound = blob(0.1, 4, 0.3, 26, noise3, 1.1, [1.5, 0.14, 0.95]);
  { const u = mound.attributes.uv; for (let i = 0; i < u.count; i++) u.setXY(i, u.getX(i) * 7, u.getY(i) * 7); }
  applyWear(mound, () => [-0.35, 0, 0.2]);            // the ground under the tufts reads darker
  // r3: cushion moss as dense tufts — ~1400 tiny tapered fronds standing on the mound's upper surface (merged),
  // lighter tips, darker bases, a few taller sporophyte-like hairs
  const fronds = [];
  {
    const P = mound.attributes.position, N = mound.attributes.normal;
    const tufts = [];
    for (let i = 0; i < P.count; i++) if (N.getY(i) > 0.55) tufts.push(i);
    for (let k = 0; k < 1400 && tufts.length; k++) {
      const i = tufts[Math.floor(R() * tufts.length)];
      const jx = (R() - 0.5) * 0.008, jz = (R() - 0.5) * 0.008;
      const x = P.getX(i) + jx, y = P.getY(i) + 0.034 - 0.0006, z = P.getZ(i) + jz;
      if ((x / 0.155) ** 2 + (z / 0.098) ** 2 > 0.92) continue;
      const nf = 3 + Math.floor(R() * 3);
      for (let q = 0; q < nf; q++) {
        const az = R() * Math.PI * 2, el = 0.9 + R() * 0.6, len = 0.0025 + R() * 0.003;
        const d = [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)];
        const fr = rod([x, y, z], [x + d[0] * len, y + d[1] * len, z + d[2] * len], [0.0007, 0.00015], 3);
        applyWear(fr, (p) => [(p.y - y) / len * 0.35 - 0.15, -0.2, 0.1]);
        fronds.push(fr);
      }
    }
  }
  Mo(mound, M(0, 0.034, 0));
  for (const fr of fronds) Mo(fr);
  for (let k = 0; k < 7; k++) { const a = R() * 6.28, r = 0.03 + R() * 0.08; Mo(blob(0.012 + R() * 0.01, 2, 0.4, 90, noise3, k * 3.1, [1.4, 0.5, 1.2]), M(Math.cos(a) * r * 1.4, 0.04, Math.sin(a) * r * 0.8)); }
  S(taihuGeo(TAIHU.penjing, 0.1, o.preStone), M(0.075, 0.034, -0.012, 0.6));
  // twisted trunk leaning out over the basin
  // old, twisted trunk: thick flared base with surface roots, a hard bend, a jin (dead, silvered) snag
  const trunk = [V3(-0.035, 0.03, 0), V3(-0.048, 0.07, 0.012), V3(-0.022, 0.115, -0.006), V3(-0.035, 0.15, 0.004), V3(-0.07, 0.185, 0.016), V3(-0.115, 0.203, 0.022), V3(-0.155, 0.215, 0.012)];
  Bk(sweep(trunk, { r: (t) => lerp(0.021, 0.0045, Math.pow(t, 0.7)) * (1 + 0.12 * Math.sin(t * 40)), radial: 10, step: 0.008 }));
  Bk(sweep([V3(-0.033, 0.155, 0.004), V3(-0.005, 0.195, 0.0), V3(0.02, 0.238, -0.01)], { r: (t) => lerp(0.0075, 0.0025, t), radial: 8 }));
  Bk(sweep([V3(-0.03, 0.12, -0.004), V3(-0.012, 0.135, -0.022), V3(-0.002, 0.142, -0.03)], { r: (t) => lerp(0.004, 0.0012, t), radial: 6 }));
  for (const [a, l] of [[0.4, 0.05], [2.3, 0.045], [3.9, 0.055], [5.2, 0.04]]) {
    Bk(sweep([V3(-0.035, 0.04, 0), V3(-0.035 + Math.cos(a) * l * 0.5, 0.036, Math.sin(a) * l * 0.5), V3(-0.035 + Math.cos(a) * l, 0.03, Math.sin(a) * l)], { r: (t) => lerp(0.007, 0.0015, t), radial: 6 }));
  }
  // foliage: flat cloud-pads of 黑松 needle tufts (each tuft a starburst of fine needles, mostly upward)
  for (const [x, y, z, s] of [[-0.16, 0.225, 0.01, 1], [-0.1, 0.212, 0.03, 0.8], [0.02, 0.245, -0.01, 0.85], [-0.04, 0.218, -0.025, 0.65], [-0.065, 0.252, 0.0, 0.75]]) {
    Fo(blob(0.016 * s, 2, 0.35, 60, noise3, x * 10, [1.3, 0.3, 1.0]), M(x, y - 0.003, z, R() * 3));        // shaded core of the pad
    const nt = Math.round(26 * s);
    for (let k = 0; k < nt; k++) {
      const a = R() * Math.PI * 2, r = 0.032 * s * Math.sqrt(R());
      const cx = x + Math.cos(a) * r, cz = z + Math.sin(a) * r * 0.75, cy = y + 0.004 * (1 - r / (0.032 * s)) + (R() - 0.5) * 0.004;
      for (let q = 0; q < 14; q++) {
        const az = R() * Math.PI * 2, el = 0.2 + R() * 1.15, len = 0.009 + R() * 0.009;
        const d = V3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
        Fo(rod([cx, cy, cz], [cx + d.x * len, cy + d.y * len, cz + d.z * len], [0.0006, 0.0002], 3));
      }
    }
  }
}

/** Purple-clay teapot + two cups on a lacquer tray. keys {zisha, white, tray} */
export function teaSet(b, keys, base) {
  const Z = adder(b, keys.zisha, base), Wt = adder(b, keys.white, base), T = adder(b, keys.tray, base);
  T(lathe([[0, 0], [0.13, 0], [0.135, 0.004], [0.14, 0.016], [0.136, 0.018], [0.13, 0.008], [0, 0.007]], 28, { sharp: [1, 3] }));
  const py = 0.007;
  Z(lathe([[0, 0], [0.034, 0], [0.036, 0.004], [0.05, 0.02], [0.055, 0.04], [0.05, 0.062], [0.036, 0.072], [0.026, 0.074], [0.026, 0.078], [0, 0.078]], 32, { sharp: [1] }), M(-0.035, py, 0));
  Z(lathe([[0, 0], [0.026, 0], [0.026, 0.006], [0.018, 0.012], [0.008, 0.014], [0.009, 0.02], [0.006, 0.026], [0, 0.026]], 24), M(-0.035, py + 0.074, 0));
  Z(sweep([V3(0.012, 0.03, 0), V3(0.035, 0.05, 0), V3(0.05, 0.075, 0), V3(0.058, 0.082, 0)], { r: (t) => lerp(0.012, 0.0045, t), radial: 10 }), M(-0.035, py, 0));
  Z(sweep([V3(-0.045, 0.06, 0), V3(-0.075, 0.064, 0), V3(-0.085, 0.04, 0), V3(-0.07, 0.016, 0), V3(-0.048, 0.016, 0)], { r: 0.0055, radial: 8 }), M(-0.035, py, 0));
  for (const [x, z] of [[0.065, -0.04], [0.07, 0.045]]) Wt(lathe([[0, 0], [0.015, 0], [0.017, 0.004], [0.026, 0.03], [0.028, 0.034], [0.026, 0.034], [0.024, 0.03], [0.014, 0.008], [0, 0.007]], 24, { sharp: [1, 4] }), M(x, py, z));
  // pewter tea caddy (錫茶葉罐) with a domed lid, beside the pot
  if (keys.pewter) {
    const Pw = adder(b, keys.pewter, base, (p) => [0, 0, p.y > 0.06 ? -0.3 : 0.1]);
    Pw(lathe([[0, 0], [0.026, 0], [0.028, 0.003], [0.028, 0.058], [0.024, 0.062], [0.016, 0.066], [0.016, 0.07], [0, 0.07]], 28, { metric: true }), M(-0.03, py, -0.092, 0, 0, 0, 0.86));
    Pw(lathe([[0, 0.062], [0.0262, 0.062], [0.027, 0.066], [0.022, 0.08], [0.012, 0.086], [0.006, 0.09], [0.0065, 0.094], [0, 0.096]], 28, { metric: true }), M(-0.03, py, -0.092, 0, 0, 0, 0.86));
  }
}

/** Covered bowl 盖碗 with saucer (blue-and-white). key bw */
export function gaiwan(b, key, base, o = {}) {
  const A = adder(b, key, base);
  A(lathe([[0, 0], [0.04, 0], [0.058, 0.006], [0.06, 0.009], [0.056, 0.01], [0.03, 0.006], [0, 0.005]], 32, { sharp: [1] }));
  A(lathe([[0, 0.005], [0.02, 0.005], [0.022, 0.012], [0.04, 0.04], [0.046, 0.058], [0.043, 0.059], [0.036, 0.042], [0.018, 0.016], [0, 0.015]], 32, { sharp: [1] }), M(0, 0.004, 0));
  const lid = lathe([[0, 0.075], [0.012, 0.075], [0.012, 0.068], [0.03, 0.06], [0.046, 0.05], [0.045, 0.047], [0.03, 0.054], [0, 0.058]], 32, { sharp: [2] });
  // r3b: lid ajar — tipped ~11 deg, its rim resting on the bowl's lip on one side, lifted ~9 mm on the other
  if (o.ajar) { lid.translate(0, -0.047, 0); A(lid, M(0.004, 0.004 + 0.0505, -0.006, 0.6, 0.19, 0.05)); }
  else A(lid, M(0, 0.004, 0));
}

/** r3b: fallen 桂花 florets (four rounded, slightly cupped petals, ~6-8 mm across) lying on a surface at local y 0
 *  around o.centre (gaussian spread [x, z]), outside rMin of the origin (vase stand), clipped to [zMin, zMax];
 *  ~1 in 4 browned (older). o.floor: a second scatter at o.floor.y (the floor). */
let _floret = null;
function floretGeo() {
  if (_floret) return _floret;
  const pos = [], idx = [], N = 24, R0 = 0.0034;
  pos.push(0, 0.0007, 0);
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2, r = R0 * (0.42 + 0.58 * Math.pow(Math.abs(Math.cos(2 * a)), 0.6));
    pos.push(Math.cos(a) * r, 0.0002 + 0.0009 * (r / R0) * (r / R0), Math.sin(a) * r);   // petal tips curl up
  }
  for (let i = 0; i < N; i++) idx.push(0, 1 + ((i + 1) % N), 1 + i);
  // underside (same rim, flat centre) so the floret is solid from any side
  const base = pos.length / 3;
  pos.push(0, 0.0001, 0);
  for (let i = 0; i < N; i++) idx.push(base, 1 + i, 1 + ((i + 1) % N));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  _floret = g; return g;
}
export function fallenFlorets(b, key, base, R, o = {}) {
  const gauss = () => { let s = 0; for (let k = 0; k < 4; k++) s += R(); return (s - 2) * 1.2; };
  const one = (x, y, z, s, browned) => {
    const g = floretGeo().clone();
    // fallen florets are already a day or more off the branch: duller and a touch browner than the fresh clusters;
    // the older ones a dull rust-brown
    const w = browned ? [-0.6 - R() * 0.2, 1.4, 0.35] : [-0.22 + (R() - 0.5) * 0.2, 0.35 + R() * 0.4, 0.1];
    applyWear(g, () => w);
    // lying flat, a few tipped on their side against a neighbour / on edge
    const tip = R() < 0.15 ? 0.5 + R() * 0.8 : (R() - 0.5) * 0.25;
    return b.add(key, g, base.clone().multiply(M(x, y + (Math.abs(tip) > 0.4 ? 0.0012 : 0), z, R() * 6.28, tip, (R() - 0.5) * 0.2, s)));
  };
  let placed = 0, guard = 0;
  while (placed < (o.n || 30) && guard++ < 400) {
    const x = (o.centre?.[0] || 0) + gauss() * (o.spread?.[0] || 0.15), z = (o.centre?.[1] || 0) + gauss() * (o.spread?.[1] || 0.1);
    if (Math.hypot(x, z) < (o.rMin || 0)) continue;
    if (z < (o.zMin ?? -1e9) || z > (o.zMax ?? 1e9)) continue;
    one(x, 0.0004, z, 0.75 + R() * 0.45, R() < 0.4);
    // florets drop in little clusters (a whole axil lets go)
    if (R() < 0.3) { one(x + (R() - 0.5) * 0.012, 0.0004, z + (R() - 0.5) * 0.012, 0.75 + R() * 0.4, R() < 0.4); placed++; }
    placed++;
  }
  const f = o.floor;
  if (f) for (let i = 0; i < f.n; i++) one(f.centre[0] + gauss() * f.spread[0], f.y + 0.0015, f.centre[1] + gauss() * f.spread[1], 0.8 + R() * 0.4, R() < 0.5);
}

/** r3b: incense ash spilled around the censer: small grey flakes and two or three fallen ash curls (the burnt
 *  stick's ash keeps its shape and breaks off). Local y 0 = surface. o.avoid: [[x, z, r]] keep-out discs. */
export function ashSpill(b, key, base, R, o = {}) {
  const ok = (x, z) => !(o.avoid || []).some(([ax, az, ar]) => Math.hypot(x - ax, z - az) < ar);
  const rnd = (a, c) => a + (c - a) * R();
  let n = 0, guard = 0;
  while (n < 16 && guard++ < 300) {
    // biased toward the front (+z, where the incense is lit and the spatula is used)
    const a = Math.PI * 0.5 + (R() - 0.5) * Math.PI * 1.6, r = rnd(o.rMin || 0.08, o.rMax || 0.17) * (0.85 + 0.15 * R());
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!ok(x, z)) continue;
    const s = rnd(0.0008, 0.0022);
    const g = new THREE.IcosahedronGeometry(s, 0);
    applyWear(g, () => [-0.15 + (R() - 0.5) * 0.4, 0, 0]);
    b.add(key, g, base.clone().multiply(M(x, s * 0.2, z, R() * 6, R() * 6, 0, [1, 0.28, 0.8 + R() * 0.5])));
    n++;
  }
  for (let k = 0; k < 2; k++) {
    let x, z, g2 = 0;
    do { const a = Math.PI * 0.5 + (R() - 0.5) * 2.2, r = rnd(0.09, 0.15); x = Math.cos(a) * r; z = Math.sin(a) * r; } while (!ok(x, z) && g2++ < 40);
    const len = rnd(0.005, 0.011), yaw = R() * 6.28, c = Math.cos(yaw), sn = Math.sin(yaw);
    // a slightly bent cylinder of ash, lighter grey (fully burnt), lying on the top
    const g = sweep([V3(-len / 2 * c, 0.0007, len / 2 * sn), V3(0.0005, 0.0008, 0.0003), V3(len / 2 * c, 0.0007, -len / 2 * sn)], { r: (t) => 0.0008 + 0.00015 * Math.sin(t * 9), radial: 6 });
    applyWear(g, () => [-0.25, -0.2, 0.1]);
    b.add(key, g, base.clone().multiply(M(x, 0, z, 0)));
  }
}

/** Stitched books (線裝書): paper blocks with indigo covers, four-hole stitching wrapped over the spine edge,
 *  a pale title slip (簽條) on each cover. keys {cloth, paper, thread} */
export function books(b, keys, base, R) {
  const C = adder(b, keys.cloth, base), P = adder(b, keys.paper, base), T = adder(b, keys.thread || keys.cloth, base);
  let y = 0;
  for (let k = 0; k < 3; k++) {
    const w = 0.15 + R() * 0.02, d = 0.24 + R() * 0.02, h = 0.012 + R() * 0.006, rot = (R() - 0.5) * 0.18, ox = (R() - 0.5) * 0.01;
    const at = (lx, ly, lz) => M(ox + lx * Math.cos(rot) + lz * Math.sin(rot), y + ly, -lx * Math.sin(rot) + lz * Math.cos(rot), rot);
    P(cbox(w - 0.004, h - 0.002, d - 0.004, 0.001, 'z'), at(0, h / 2, 0));
    C(cbox(w, 0.0015, d, 0.0006, 'z'), at(0, h - 0.0005, 0));
    C(cbox(w, 0.0015, d, 0.0006, 'z'), at(0, 0.0007, 0));
    // title slip near the left edge of the top cover
    P(cbox(0.022, 0.0006, d * 0.55, 0.0002, 'z'), at(-w / 2 + 0.022, h + 0.0005, -d * 0.12));
    // stitching: four threads over the binding edge (right side), plus the corner wraps
    for (const zz of [-0.4, -0.13, 0.13, 0.4]) {
      T(cbox(0.012, 0.0008, 0.0012, 0.0003, 'x'), at(w / 2 - 0.006, h + 0.0004, zz * d));
      T(cbox(0.0012, h + 0.0012, 0.0012, 0.0003, 'y'), at(w / 2 + 0.0004, h / 2, zz * d));
    }
    y += h;
  }
}

/** r3b: irregular flat puddle (wax / ash): a disc of radius ~r with a wobbly edge, domed to height h. Origin = bottom centre. */
function blobDisc(r, h, n = 16, seed = 0) {
  const prof = [];
  const g = new THREE.CylinderGeometry(1, 1, 1, n, 1, false);
  const P = g.attributes.position;
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i), a = Math.atan2(z, x);
    const k = 1 + 0.22 * Math.sin(a * 3 + seed) + 0.12 * Math.sin(a * 5 + seed * 1.7);
    const top = y > 0;
    P.setXYZ(i, x * r * k * (top ? 0.86 : 1), top ? h * (0.55 + 0.45 * (1 - Math.hypot(x, z))) : 0, z * r * k * (top ? 0.86 : 1));
  }
  void prof;
  g.computeVertexNormals();
  return g;
}

/** r3b: dry leaves blown in from the garden, collected where the wind eddies (porch corners, along a sill).
 *  spots: [{ c: [x, z], r: [rx, rz], n, y }] in the base frame (y = surface). Curled (dry), each a different tone. */
export function dryLeaves(b, key, base, R, spots) {
  for (const sp of spots) for (let i = 0; i < sp.n; i++) {
    const len = 0.05 + R() * 0.045, curl = 0.35 + R() * 0.4, droop = -0.03 - R() * 0.2;   // dry tips curl up
    const g = leafGeo(len, len * (0.32 + R() * 0.12), curl, droop, 8, 2);
    const t = (R() - 0.5) * 0.35, w = [t, (R() - 0.3) * 0.6, 0.1];
    applyWear(g, () => w);
    const x = sp.c[0] + (R() - 0.5) * 2 * sp.r[0], z = sp.c[1] + (R() - 0.5) * 2 * sp.r[1];
    // a curled leaf rests on its edge / tips: lift by the curl, tip a little
    b.add(key, g, base.clone().multiply(M(x, (sp.y || 0) + 0.0015, z, R() * 6.28, 0, (R() - 0.5) * 0.12)));
  }
}

/** r3b: Catmull-Rom resample of profile points [i0..i1] (inclusive), n steps per span; the rest is kept as is. */
function smoothProfile(prof, i0, i1, n) {
  const out = prof.slice(0, i0);
  const P = (k) => prof[Math.max(0, Math.min(prof.length - 1, k))];
  for (let i = i0; i < i1; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out.concat(prof.slice(i1));
}
