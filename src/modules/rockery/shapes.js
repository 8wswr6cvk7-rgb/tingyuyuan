// 叠石 — procedural rock shapes as signed distance fields, meshed with Surface Nets.
// Pure JS (worker-safe). Every generator returns a mesh payload with two levels of detail:
//   { pos, normal, rock(vec4), uv, index, bounds:{min,max}, tris, lo:{ pos, normal, rock, uv, index, tris } }
//
// 太湖石 taihu  : blob skeleton (spine of ellipsoids, lobes) − a few big warped tunnels − sinuous "worm" holes
//                 (zero-set curves of two noise fields), surface = broad sinuous folds with knife-edge crests,
//                 vertical solution flutes (ridged noise stretched along Y), a few large scalloped hollows  → 瘦 漏 透 皱
// 黄石 yellow   : sharp convex polytope, bedding-plane strata with stepped ledges, clefts, angular fracture facets
// 石笋 shoot    : tapered, knobbly, fluted column
// compound      : many "virtual stones" in one field (hill cliffs, outcrops, grotto), narrow-band filled, clipped to ground
import { rng, makeNoise } from '../../core/util.js';
import { groundHeight } from '../../layout.js';
import { Grid, surfaceNets, bakeAttributes, downsample, smoothField, taubin, collapseSlivers, meshStats, projectToSurface, sharpSmoothField, smin, smax, sdEllipsoid, sdCapsule, rotMat, toLocal, cutPendants } from './sdfmesh.js';

/** r7: generator A/B switches from the page URL (pool.js -> worker -> globalThis.__RKF), e.g. ?rkpend=0. */
const rkFlag = (k, def) => { const v = globalThis.__RKF?.[k]; return v == null || v === '' ? def : +v; };

const N = makeNoise(9173);
const n3 = N.noise3;
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const hash1 = (i, s) => { let h = (i * 374761393 + s * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

// ----------------------------------------------------------------------------- cellular noise (F1, F2)
let W1 = 0, W2 = 0, WH = 0;   // WH: hash 0..1 of the nearest feature point's cell (r6 s3: per-cup depth / size variation)
function worley(x, y, z, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let f1 = 1e9, f2 = 1e9, h1 = 0;
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const cx = xi + dx, cy = yi + dy, cz = zi + dz;
    let h = (cx * 374761393 + cy * 668265263 + cz * 1274126177 + seed * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
    const px = cx + 0.12 + 0.76 * ((h & 1023) / 1023) - x;
    const py = cy + 0.12 + 0.76 * (((h >>> 10) & 1023) / 1023) - y;
    const pz = cz + 0.12 + 0.76 * (((h >>> 20) & 1023) / 1023) - z;
    const d2 = px * px + py * py + pz * pz;
    if (d2 < f1) { f2 = f1; f1 = d2; h1 = h; } else if (d2 < f2) f2 = d2;
  }
  W1 = Math.sqrt(f1); W2 = Math.sqrt(f2); WH = (((Math.imul(h1, 0x2c1b3c6d) >>> 7) & 1023) / 1023);
}

// ----------------------------------------------------------------------------- 太湖石 surface
/**
 * Lake-rock surface displacement (positive = carved inward), in metres. s = stone size, o = noise offsets.
 *  皱  broad sinuous folds: |noise| at low frequency -> knife-edge crests along winding lines
 *      vertical solution flutes: ridged noise stretched x4 along Y -> sharp ribs, rounded grooves
 *  窝  a FEW large scalloped hollows: cellular bowls with sharp rims, only in patches
 */
function taihuSurf(x, y, z, s, o, D) {
  const is = 1 / s;
  // folds: three octaves of |noise| (ridged) — knife-edge crests where the field crosses zero, the finer octaves
  // weighted by the coarser one so the crests branch and wrinkle (皱) instead of tiling evenly
  const g1 = Math.abs(n3(x * 0.85 * is + o[0], y * 0.6 * is + o[1], z * 0.85 * is + o[2]));
  const g2 = Math.abs(n3(x * 2.0 * is - o[2], y * 1.5 * is + o[0], z * 2.0 * is - o[1]));
  const g3 = Math.abs(n3(x * 4.4 * is + o[1], y * 3.4 * is - o[2], z * 4.4 * is + o[0]));
  const fold = g1 + 1.0 * g2 * (0.45 + g1) + 0.35 * g3 * (0.35 + g2);
  const kf = (D.kf ?? 2.3) * is;
  const f1 = Math.abs(n3(x * kf + o[2], y * kf * 0.24 + o[0], z * kf + o[1]));
  const f2 = Math.abs(n3(x * kf * 2.3 - o[1], y * kf * 0.5 + o[2], z * kf * 2.3 - o[0]));
  const patch = ss(-0.35, 0.45, n3(x * 0.65 * is - o[2], y * 0.65 * is + o[1], z * 0.65 * is + o[0]));
  const ks = (D.ks ?? 1.8) * is;
  worley(x * ks + o[1], y * ks * 0.7 + o[2], z * ks + o[0], 7);
  const e = Math.min(1, (W2 - W1) * 1.8);
  // r6 s3 (a5-detail#0 'evenly spaced round pits'): per-cell depth 0.25-1.45 (continuous: the rims, e = 0, are untouched)
  const bowl = (1 - (1 - e) * (1 - e)) * (0.25 + 1.2 * WH);
  const lump = n3(x * 1.2 * is - o[0], y * 1.2 * is + o[2], z * 1.2 * is + o[1]);
  const micro = n3(x * 10 * is + o[1], y * 10 * is, z * 10 * is - o[2]);
  // 皱 crests at 5-9 cm (absolute scale, set from the cell size by the caller): sharp |n| ridges, slightly stretched
  // along Y so they run as sinuous near-vertical knife edges; patchy, strongest where the folds are deep
  const kc = D.kc ?? 14;
  const crest = Math.abs(n3(x * kc + o[0] * 1.3, y * kc * 0.45 + o[2] * 1.7, z * kc - o[1] * 1.1));
  const cw = ss(-0.45, 0.35, n3(x * 1.6 * is + o[2] - 5.1, y * 1.3 * is + o[0], z * 1.6 * is - o[1]));
  // 弹子窝 solution cups at ~10-14 cm (absolute): cellular bowls with knife-edge rims between them, in broad patches,
  // so the broad faces stop reading as smooth putty; mean-free so the stone keeps its size
  let cupT = 0;
  const aCup = D.aCup ?? 0.032;
  if (aCup > 0) {
    const k2 = D.kCup ?? 8;
    worley(x * k2 + o[2] * 0.37, y * k2 * 0.45 + o[0] * 0.41, z * k2 + o[1] * 0.29, 11);   // r5: elongated down the fall line (scallops, not round dimples)
    const e2 = Math.min(1, (W2 - W1) * 1.7);
    const pc = ss(-0.12, 0.42, n3(x * 1.9 * is + 7.7 + o[1], y * 1.6 * is - 2.2, z * 1.9 * is - 3.1 + o[0]));
    // r6 s3: size-varied, clustered cups - a third of the cells stay shallow, the rest 0.6-1.6 deep (sharper rims: e2^1.5)
    const cv = WH < 0.33 ? 0.12 + 0.6 * WH : 0.6 + 1.0 * (WH - 0.33) * 1.5;
    cupT = aCup * ((1 - Math.pow(1 - e2, 2.6)) * cv - 0.62) * (0.06 + 0.94 * pc);
  }
  const amp = D.amp ?? 2.3;
  return (D.aCr ?? 0.011) * (crest - 0.3) * (0.25 + 0.75 * cw) + cupT
    + s * (amp * ((D.aFold ?? 0.065) * fold
    + (D.aFl ?? 0.04) * (f1 + 0.5 * f2) * (0.45 + 0.55 * patch)
    + (D.aSc ?? 0.07) * bowl * (0.45 + 0.55 * patch)) * (0.4 + 0.6 * relief(x, y, z, is, o))
    + (D.aLump ?? 0.022) * lump + 0.0015 * micro - amp * (D.bias ?? 0.062));
}
/** Slow modulation of the surface relief: some faces deeply convoluted, others smoother (water-worn). */
function relief(x, y, z, is, o) { return ss(-0.5, 0.5, n3(x * 0.45 * is + o[2] + 3.3, y * 0.45 * is - o[0], z * 0.45 * is + o[1])); }
const TAIHU_MAXD = 0.7; // max |detail| per unit size
/** Crest frequency (1/m) the lattice can carry: >= ~3.3 cells per crest wavelength, finest 6 cm. */
const crestK = (cell) => Math.min(16, 1 / (3.3 * cell));
/** Cup frequency (1/m): ~4.5 cells per cup, 10-14 cm cups. */
const cupK = (cell) => Math.min(9.5, 1 / (4.5 * cell));

// ----------------------------------------------------------------------------- mesh helpers
/** Drop floating fragments. keep: 'largest' or a minimum triangle count. */
function filterComponents(m, keep) {
  const { index, nv } = m;
  const parent = new Int32Array(nv); for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  for (let t = 0; t < index.length; t += 3) { unite(index[t], index[t + 1]); unite(index[t], index[t + 2]); }
  const count = new Map();
  for (let t = 0; t < index.length; t += 3) { const k = find(index[t]); count.set(k, (count.get(k) || 0) + 1); }
  let minTris = typeof keep === 'number' ? keep : 0;
  if (keep === 'largest') { let best = 0; for (const v of count.values()) best = Math.max(best, v); minTris = best; }
  let nOut = 0;
  for (let t = 0; t < index.length; t += 3) if (count.get(find(index[t])) >= minTris) nOut += 3;
  const out = new Uint32Array(nOut); let w = 0;
  for (let t = 0; t < index.length; t += 3) if (count.get(find(index[t])) >= minTris) { out[w++] = index[t]; out[w++] = index[t + 1]; out[w++] = index[t + 2]; }
  const remap = new Int32Array(nv).fill(-1); let nn = 0;
  for (let i = 0; i < out.length; i++) if (remap[out[i]] < 0) remap[out[i]] = nn++;
  const pos = new Float32Array(nn * 3), vcell = new Int32Array(nn);
  for (let v = 0; v < nv; v++) if (remap[v] >= 0) { const q = remap[v]; pos[q * 3] = m.pos[v * 3]; pos[q * 3 + 1] = m.pos[v * 3 + 1]; pos[q * 3 + 2] = m.pos[v * 3 + 2]; vcell[q] = m.vcell[v]; }
  for (let i = 0; i < out.length; i++) out[i] = remap[out[i]];
  return { pos, index: out, vcell, nv: nn };
}
/**
 * Mesh one level: surface nets -> drop floaters -> Taubin smoothing (no shrink, crests survive) -> collapse needle
 * triangles -> validate (components, edge-length histogram) -> bake attributes from the fine field.
 * smooth: Taubin iterations (lambda 0.5 / mu -0.53); a fraction < 1 = one gentler pass (lambda = smooth).
 */
function meshLevel(g, gField, opts, keep, smooth, proj) {
  g.sealBorder();
  let m = surfaceNets(g);
  if (keep) m = filterComponents(m, keep);
  if (smooth >= 1) taubin(m, 0.5, Math.round(smooth)); else if (smooth > 0) taubin(m, smooth, 1);
  // r5: back onto the surface (the raw, unsmoothed field for the near level): crisp crests / lips, no stair steps
  if (proj) projectToSurface(m, proj, 2, proj === g ? 0.5 : 0.65);
  if (opts.nGrid && opts.nSharp && opts.nGrid === proj) sharpSmoothField(proj);   // r7: after the projection (raw is not used again)
  m = collapseSlivers(m, 20);
  const st = meshStats(m, g.cell);
  st.collapsed = m.collapsed; st.cell = +g.cell.toFixed(4);
  const a = bakeAttributes(gField, m, { ...opts, idGrid: g });
  return { pos: m.pos, normal: a.normal, rock: a.rock, uv: a.uv, index: m.index, tris: m.index.length / 3, stats: st };
}
/**
 * Mesh the field at full resolution and (opts.lod, default 2) at a coarser lattice for the far LOD.
 * opts.smoothField: 1-2-1 field pre-filter passes (default 1) - closes sub-cell perforations ("voxel pockets"),
 * removes sub-cell fins and spikes. opts.smooth: Taubin iterations of the near level (the far level gets one).
 */
function finish(g, opts = {}) {
  if (opts.seal !== false) g.sealBorder();
  const sf = opts.smoothField ?? 1;
  // r5: keep the unsmoothed field for the vertex projection (the smoothed one only decides topology: no voxel pockets /
  // sub-cell fins); lattices over 13 M samples project onto the smoothed field (no 50 MB copy)
  let raw = null;
  if (sf > 0 && opts.project !== false && g.n < 13e6) { raw = Object.create(Grid.prototype); Object.assign(raw, g); raw.d = g.d.slice(); }
  if (sf > 0) { smoothField(g, sf); if (opts.seal !== false) g.sealBorder(); }
  // r6 (a5-art#0 'pillow' forms): normals / AO / convexity of the near level come from the UNSMOOTHED field as well (the
  // 1-2-1 pre-filter rounded every crease in the shading even where the projected vertices were crisp)
  // r6 s3 (a5-detail#0 'stepped cells'): only where the lattice is fine (冠云, 1.2 cm: opts.attrRaw). On the library blocks /
  // compounds (1.9-2.8 cm cells) the raw trilinear field's gradient / Laplacian alias at the lattice: a diagonal checker of
  // light / dark cells in the albedo (convexity drives crest / grime) and the wet specular (r1 d08 / d09). Their crisp
  // forms come from the projected vertices and the planar fracture facets.
  // r7 (R3b/c): opts.normalRaw - near-level normals from the raw field at one-cell differences (sdfmesh.js bakeAttributes nGrid)
  const hi = meshLevel(g, (opts.attrRaw && raw) || g, (opts.normalRaw || opts.nMask) && raw && !opts.attrRaw ? { ...opts, nGrid: raw } : opts, opts.keep, opts.smooth ?? 2, opts.project === false ? null : (raw || g));
  raw = null;
  const pos = hi.pos;
  let mnx = Infinity, mny = Infinity, mnz = Infinity, mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    mnx = Math.min(mnx, pos[i]); mxx = Math.max(mxx, pos[i]);
    mny = Math.min(mny, pos[i + 1]); mxy = Math.max(mxy, pos[i + 1]);
    mnz = Math.min(mnz, pos[i + 2]); mxz = Math.max(mxz, pos[i + 2]);
  }
  let lo = null;
  if (opts.lod !== 0) {
    const gl = downsample(g, opts.lod ?? 2);
    lo = meshLevel(gl, g, opts, opts.keep === 'largest' ? 'largest' : (opts.keepLo ?? 30), Math.min(1, opts.smooth ?? 2) * 0.5, opts.project === false ? null : gl);
  }
  if (opts.recenter) { // origin -> bottom centre (both levels shifted identically)
    const cx = (mnx + mxx) / 2, cz = (mnz + mxz) / 2;
    for (const L of [hi, lo]) { if (!L) continue; const p = L.pos; for (let i = 0; i < p.length; i += 3) { p[i] -= cx; p[i + 1] -= mny; p[i + 2] -= cz; } }
    mxx -= cx; mnx -= cx; mxz -= cz; mnz -= cz; mxy -= mny; mny = 0;
  }
  return { ...hi, bounds: { min: [mnx, mny, mnz], max: [mxx, mxy, mxz] }, lo, stats: { hi: hi.stats, lo: lo?.stats } };
}

/** Distance from p to an open polyline of [x,y,z] points. */
function distPolyline3(x, y, z, pts) {
  let best = 1e9;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
    const px = x - a[0], py = y - a[1], pz = z - a[2];
    const h = Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz + 1e-9)));
    best = Math.min(best, Math.hypot(px - bx * h, py - by * h, pz - bz * h));
  }
  return best;
}

/** Sinuous through-holes: tubes around the zero-set curve of two noise fields, masked to a few regions. */
function wormVoid(wx, wy, wz, s, o, amt, freq) {
  const kw = (freq ?? 1.25) / s;
  const a = n3(wx * kw + o[0] * 0.7, wy * kw * 0.8 + 3.3, wz * kw - o[2] * 0.7);
  const b = n3(wx * kw - 7.1, wy * kw * 0.8 + o[1] * 0.7, wz * kw + 5.3);
  const m = n3(wx * 0.55 / s + 9.7 + o[1], wy * 0.55 / s, wz * 0.55 / s - 4.1);
  // r5: the tube radius swells and pinches along the hole (no drilled round bores)
  const rad = amt * 0.13 * s * ss(-0.15, 0.4, m) * (0.55 + 0.9 * Math.abs(n3(wx * kw * 0.7 + 2.2, wy * kw * 0.5 - o[2] * 0.3, wz * kw * 0.7 + 8.1)));
  return Math.hypot(a, b) / (kw * 1.9) - rad;
}

/** Fill grid from a blob skeleton + tunnels + worm holes + surface detail.
 *  Voids never cut the spine core (P.spine, P.core) so the stone stays one piece; worm holes only eat a shell
 *  of depth P.shell (they go right through thin parts, leave hollows elsewhere). */
function fillOrganic(g, P) {
  const { blobs, tunnels, s, o, blend } = P;
  const D = P.D || {};
  const maxD = TAIHU_MAXD * s + 0.02;
  const spine = P.spine, core = P.core ?? 0, shell = P.shell ?? 0.2 * s;
  const wa = P.warp ?? 1;
  const farO = maxD + 0.05 * s + 0.09 * wa * s;
  const worm = P.worm ?? 0;
  const flatTop = P.flatTop ?? null;
  const f = (x, y, z) => {
    let bound = 1e9;
    for (let b = 0; b < blobs.length; b++) { const B = blobs[b]; bound = Math.min(bound, Math.hypot(x - B.c[0], y - B.c[1], z - B.c[2]) - B.ext); }
    if (bound > farO) return Math.min(bound, 1);
    // organic warp
    const wx = x + 0.07 * wa * s * n3(x * 1.1 / s + 11.3 + o[0], y * 1.1 / s, z * 1.1 / s);
    const wy = y + 0.05 * wa * s * n3(x * 1.1 / s, y * 1.1 / s + 7.1 + o[1], z * 1.1 / s);
    const wz = z + 0.07 * wa * s * n3(x * 1.1 / s, y * 1.1 / s, z * 1.1 / s + 3.7 + o[2]);
    let d = 1e3, nb = null, nbd = 1e9, nq = null;
    for (let b = 0; b < blobs.length; b++) {
      const B = blobs[b];
      const dx = wx - B.c[0], dy = wy - B.c[1], dz = wz - B.c[2];
      if (Math.abs(dx) > B.ext + 0.5 * s || Math.abs(dy) > B.ext + 0.5 * s || Math.abs(dz) > B.ext + 0.5 * s) { d = Math.min(d, Math.hypot(dx, dy, dz) - B.ext); continue; }
      const q = B.R ? toLocal(B.R, dx, dy, dz) : [dx, dy, dz];
      const v = B.T ? taihuPolyField(q[0], q[1], q[2], B.T, s) : sdEllipsoid(q[0], q[1], q[2], B.r[0], B.r[1], B.r[2]);
      if (v < nbd) { nbd = v; nb = B; nq = q; }
      d = smin(d, v, blend);
    }
    if (flatTop) d = smax(d, (wy - flatTop.y) + flatTop.n * s * n3(wx * 1.6 / s, 2.1, wz * 1.6 / s), flatTop.k * s);
    if (d > maxD + 0.03 * s) return Math.min(d, 1);
    const dBase = d;
    const coreGuard = spine && core > 0 ? core - distPolyline3(wx, wy, wz, spine) : -1e3;
    for (const T of tunnels) {
      // tunnels wander: their axis is warped by a slow field so the hole is a winding cave, not a drilled bore
      const tw = 0.12 * s;
      const tx = wx + tw * n3(wx * 1.7 / s + 5.5, wy * 1.7 / s, wz * 1.7 / s), ty = wy + tw * n3(wx * 1.7 / s, wy * 1.7 / s - 2.5, wz * 1.7 / s);
      // r5: irregular cross-section (lobed, pinched: not a drilled round bore) and a crisp lip (small blend, set by caller)
      const irr = T.r * (0.26 * n3(tx * 3.1 / s + 1.7, ty * 2.2 / s - 0.9, wz * 3.1 / s + 4.4) + 0.12 * Math.abs(n3(tx * 7 / s, ty * 5 / s + 2.2, wz * 7 / s)));
      const V = Math.max(sdCapsule(tx, ty, wz, T.a[0], T.a[1], T.a[2], T.b[0], T.b[1], T.b[2], T.r) + irr, coreGuard);
      d = smax(d, -V, T.k);
    }
    if (worm > 0) {
      // P.wormY0: no worm perforations below this height (fading over 0.2 m) - a solid foot, no thin fins at the seat
      const V = Math.max(wormVoid(wx, wy, wz, s, o, worm, P.wormFreq), -(dBase + shell), coreGuard, P.wormY0 != null ? (P.wormY0 + 0.2 - wy) * 0.5 : -1e3);
      d = smax(d, -V, (P.wormK ?? 0.018) * s);   // r5: 0.045 -> 0.018: worm holes with crisp lips, not soap bubbles
    }
    if (d < -(maxD + 0.03 * s)) return Math.max(d, -1);
    d += taihuSurf(wx, wy, wz, s, o, D);
    if (nb && nb.F) d = Math.max(d, facetCut(nb.F, nq[0], nq[1], nq[2]));   // r6: fracture facets after the erosion detail
    return Math.max(-1, Math.min(1, d));
  };
  fillNarrow(g, P.boxMin, P.boxMax, f);
}

/** Coarse-to-fine fill: evaluate f on a coarse lattice, refine only cells the surface may cross. */
function fillNarrow(g, lo, hi, f, step = 4) {
  const c = g.cell, nx = g.nx, ny = g.ny;
  const i0 = Math.max(0, Math.floor((lo[0] - g.ox) / c)), i1 = Math.min(g.nx - 1, Math.ceil((hi[0] - g.ox) / c));
  const j0 = Math.max(0, Math.floor((lo[1] - g.oy) / c)), j1 = Math.min(g.ny - 1, Math.ceil((hi[1] - g.oy) / c));
  const k0 = Math.max(0, Math.floor((lo[2] - g.oz) / c)), k1 = Math.min(g.nz - 1, Math.ceil((hi[2] - g.oz) / c));
  const lat = (a0, a1) => { const out = []; for (let v = a0; ; v += step) { out.push(Math.min(v, a1)); if (v >= a1) break; } return out; };
  const CI = lat(i0, i1), CJ = lat(j0, j1), CK = lat(k0, k1);
  const ni = CI.length, nj = CJ.length, nk = CK.length;
  const C = new Float32Array(ni * nj * nk);
  for (let e = 0; e < nk; e++) for (let b = 0; b < nj; b++) for (let a = 0; a < ni; a++) C[a + ni * (b + nj * e)] = f(g.ox + CI[a] * c, g.oy + CJ[b] * c, g.oz + CK[e] * c);
  const band = step * c * 2.2;
  const v = new Float32Array(8);
  for (let e = 0; e < nk - 1; e++) for (let b = 0; b < nj - 1; b++) for (let a = 0; a < ni - 1; a++) {
    let mn = 1e9, neg = 0;
    for (let q = 0; q < 8; q++) {
      const val = C[(a + (q & 1)) + ni * ((b + ((q >> 1) & 1)) + nj * (e + ((q >> 2) & 1)))];
      v[q] = val; mn = Math.min(mn, Math.abs(val)); if (val < 0) neg++;
    }
    const fine = (neg > 0 && neg < 8) || mn < band;
    const ia = CI[a], ib = CI[a + 1], ja = CJ[b], jb = CJ[b + 1], ka = CK[e], kb = CK[e + 1];
    const iEnd = a === ni - 2 ? ib : ib - 1, jEnd = b === nj - 2 ? jb : jb - 1, kEnd = e === nk - 2 ? kb : kb - 1;
    for (let k = ka; k <= kEnd; k++) {
      const tz = kb > ka ? (k - ka) / (kb - ka) : 0, z = g.oz + k * c;
      for (let j = ja; j <= jEnd; j++) {
        const ty = jb > ja ? (j - ja) / (jb - ja) : 0, y = g.oy + j * c, row = nx * (j + ny * k);
        for (let i = ia; i <= iEnd; i++) {
          if (fine) { g.d[row + i] = f(g.ox + i * c, y, z); continue; }
          const tx = ib > ia ? (i - ia) / (ib - ia) : 0;
          const c00 = v[0] + (v[1] - v[0]) * tx, c10 = v[2] + (v[3] - v[2]) * tx, c01 = v[4] + (v[5] - v[4]) * tx, c11 = v[6] + (v[7] - v[6]) * tx;
          const c0 = c00 + (c10 - c00) * ty, c1 = c01 + (c11 - c01) * ty;
          g.d[row + i] = c0 + (c1 - c0) * tz;
        }
      }
    }
  }
}

// ----------------------------------------------------------------------------- 太湖石 library rock
// r6 (a5-detail#0 'soft melted blobs with uniform round pits'): bowls (dimples) x0.6 on the bedded masses, sharper crests,
// fracture facets on every block (fracturePlanes), fewer worm tubes (library.js)
const FORM_D = {
  peak: { kf: 2.4, ks: 2.2, aFold: 0.065, aFl: 0.05, aSc: 0.08, bias: 0.072 },
  lean: { kf: 2.4, ks: 2.2, aFold: 0.065, aFl: 0.05, aSc: 0.08, bias: 0.072 },
  mound: { kf: 2.2, ks: 2.0, aFold: 0.048, aFl: 0.042, aSc: 0.057, bias: 0.062, aCup: 0.02 },
  slab: { kf: 2.0, ks: 1.9, aFold: 0.044, aFl: 0.04, aSc: 0.05, aLump: 0.015, bias: 0.056, aCup: 0.02 },
  ledge: { kf: 2.0, ks: 1.9, aFold: 0.04, aFl: 0.036, aSc: 0.042, aLump: 0.013, bias: 0.05, aCup: 0.02 },
  small: { kf: 2.0, ks: 1.8, aFold: 0.04, aFl: 0.032, aSc: 0.04, bias: 0.048, amp: 1.6, aCup: 0.018 },
};
/**
 * spec: { seed, form:'peak'|'lean'|'mound'|'slab'|'ledge'|'small', size:[sx,sy,sz], res (cells across max dim), worm 0..1, holes n }
 */
export function genTaihu(spec) {
  const r = rng(spec.seed);
  const [SX, SY, SZ] = spec.size;
  const s = Math.max(0.42, Math.cbrt(SX * SY * SZ) * 0.95);
  const o = [r() * 200, r() * 200, r() * 200];
  const blobs = [], tunnels = [], spine = [];
  const form = spec.form;
  const add = (c, rr, R) => { const B = { c, r: rr, R, ext: Math.max(...rr) }; blobs.push(B); return B; };
  let core = 0, flatTop = null;
  if (form === 'peak' || form === 'lean') {
    const n = 6 + (r() < 0.5 ? 1 : 0);
    const ph = r() * 6.28, ph2 = r() * 6.28;
    const lean = form === 'lean' ? (0.25 + r() * 0.15) * SX : 0;
    const prof = spec.profile || [0.78, 0.58, 0.46, 0.62, 0.86, 0.95, 0.72, 0.5];
    const sp = [];
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const pw = prof[Math.min(prof.length - 1, Math.floor(t * prof.length))] * (0.88 + 0.24 * r());
      const cx = SX * 0.14 * Math.sin(t * 4.2 + ph) + lean * t * t;
      const cz = SZ * 0.12 * Math.sin(t * 3.3 + ph2);
      const rx = SX * 0.5 * pw, rz = SZ * 0.5 * pw * (0.85 + 0.25 * r()), ry = SY / n * (0.95 + 0.35 * r());
      add([cx, SY * t, cz], [rx, ry, rz], rotMat(r() * 0.6 - 0.3, (r() - 0.5) * 0.3, (r() - 0.5) * 0.45));
      sp.push({ t, cx, cz, rx, rz });
      spine.push([cx, SY * t, cz]);
    }
    spine.unshift([sp[0].cx, 0, sp[0].cz]);
    core = Math.min(SX, SZ) * 0.12;
    const lobes = 1 + Math.floor(r() * 2.5);
    for (let i = 0; i < lobes; i++) { // ears / arms, rooted on the spine
      const q = sp[Math.min(n - 1, 2 + Math.floor(r() * (n - 2)))];
      const side = r() < 0.5 ? -1 : 1;
      const rr = SX * (0.15 + r() * 0.1);
      add([q.cx + side * (q.rx * 0.75 + rr * 0.5), SY * q.t + (r() - 0.3) * SY * 0.06, q.cz + (r() - 0.5) * SZ * 0.15], [rr * 1.3, rr * 0.75, Math.min(rr * 0.8, q.rz * 0.9)], rotMat(r() * 0.6, (r() - 0.5) * 0.5, side * (0.3 + r() * 0.5)));
    }
    const nh = spec.holes ?? 3;
    for (let i = 0; i < nh; i++) {
      const q = sp[1 + Math.floor(r() * (n - 1))];
      const rr = Math.min(q.rx, SX * 0.22) * (0.42 + r() * 0.3);
      const cx = q.cx + (r() < 0.5 ? -1 : 1) * q.rx * (0.25 + r() * 0.25), cy = SY * q.t + (r() - 0.5) * SY * 0.08;
      const dx = (r() - 0.5) * 0.8, dy = (r() - 0.5) * 0.6;
      tunnels.push({ a: [cx - dx * SZ, cy - dy * SZ, -SZ], b: [cx + dx * SZ, cy + dy * SZ, SZ], r: rr, k: Math.min(rr * 0.2, 0.035) });   // r5: k rr*0.55 -> crisp
    }
  } else { // mound / slab / ledge / small — horizontal masses: fused bedded blocks (polytopes), not soft blobs
    const flat = form === 'slab' || form === 'ledge';
    const T0 = (hx, hy, hz) => taihuPoly(r, hx, hy, hz, flat);
    const rf = rng(spec.seed * 31 + 7);
    const block = (c, h, R) => { const T = T0(h[0], h[1], h[2]); const B = { c, T, R, ext: Math.hypot(h[0], h[1], h[2]), F: fracturePlanes(rf, T, h[0], h[1], h[2], s, 6 + Math.floor(rf() * 5)) }; blobs.push(B); spine.push(c); return B; };
    const yaw = () => (r() - 0.5) * 0.5;
    // principal block
    block([0, SY * 0.47, 0], [SX * 0.4, SY * 0.46, SZ * 0.42], rotMat(yaw(), (r() - 0.5) * 0.12, (r() - 0.5) * 0.14));
    // attendant blocks fused to the sides (lower / set back), breaking the silhouette into bedded masses
    const na = form === 'small' ? (r() < 0.6 ? 1 : 0) : flat ? 1 + (r() < 0.5 ? 1 : 0) : 2;
    let side = r() < 0.5 ? -1 : 1;
    for (let i = 0; i < na; i++) {
      const f = 0.55 + r() * 0.25;
      const hy = SY * 0.46 * f * (flat ? 0.9 : 1), hx = SX * 0.24 * (0.8 + r() * 0.4), hz = SZ * 0.4 * (0.75 + r() * 0.3);
      block([side * SX * (0.27 + r() * 0.08), hy + SY * (r() - 0.6) * 0.06, (r() - 0.5) * SZ * 0.25], [hx, hy, hz], rotMat(yaw() * 1.5, (r() - 0.5) * 0.2, side * (r() * 0.25)));
      side = -side;
    }
    if (form === 'mound' && r() < 0.85) { // a knob / small peak riding on the principal block
      const rr = Math.min(SX, SZ) * (0.14 + r() * 0.08);
      block([(r() - 0.5) * SX * 0.3, SY * 0.86, (r() - 0.5) * SZ * 0.2], [rr * 1.2, Math.max(rr, SY * 0.22), rr * 0.9], rotMat(r() * 6, (r() - 0.5) * 0.4, (r() - 0.5) * 0.4));
    }
    core = Math.min(SY, SZ) * 0.15;
    if (form === 'ledge') flatTop = { y: SY * 0.88, n: 0.03, k: 0.05 };   // bedding top: planting ledge
    const nh = spec.holes ?? 2;
    for (let i = 0; i < nh; i++) {
      const rr = Math.min(SY, SZ) * (0.13 + r() * 0.1);
      const cx = (r() - 0.5) * SX * 0.7, cy = SY * (0.3 + r() * 0.3);
      const along = r() < 0.65; // through the thin axis (z) or along
      const dx = along ? (r() - 0.5) * 0.6 : 1, dz = along ? 1 : (r() - 0.5) * 0.6, dy = (r() - 0.5) * 0.8;
      const L = Math.max(SX, SZ);
      tunnels.push({ a: [cx - dx * L, cy - dy * L * 0.4, -dz * L], b: [cx + dx * L, cy + dy * L * 0.4, dz * L], r: rr, k: Math.min(rr * 0.2, 0.035) });
    }
  }
  const pad = 0.2 * s + 0.08;
  const lo = [-SX * 0.75 - pad, -SY * 0.15 - pad, -SZ * 0.75 - pad], hi = [SX * 0.75 + pad + (form === 'lean' ? SX * 0.4 : 0), SY * 1.12 + pad, SZ * 0.75 + pad];
  const cell = Math.max(SX, SY, SZ) / (spec.res || 40);
  const aoPad = 0.12 * s;
  const g = new Grid([lo[0] - aoPad, lo[1] - aoPad, lo[2] - aoPad], [hi[0] + aoPad, hi[1] + aoPad, hi[2] + aoPad], cell);
  fillOrganic(g, { blobs, tunnels, s, o, worm: spec.worm ?? 0.5, wormFreq: spec.wormFreq, blend: spec.blend ?? 0.09 * s, boxMin: lo, boxMax: hi,
    spine, core, shell: Math.min(SX, SY, SZ) * 0.3, flatTop, D: { kc: crestK(cell), kCup: cupK(cell), aCr: 0.024, ...(FORM_D[form] || FORM_D.mound), ...(spec.D || {}) } });
  return finish(g, { aoScale: 0.32 * s, recenter: true, smooth: 2, keep: 'largest', lod: spec.lod ?? 3, kind: 0, dripScale: Math.min(1.2, 0.5 + 0.5 * s) });
}

// ----------------------------------------------------------------------------- 黄石 yellowstone
function yellowField(x, y, z, Y) {
  // Y: { planes:[[nx,ny,nz,off]], k, layer, cracks:[{n,o,w,depth}], o, s }
  let d = -1e3;
  for (const p of Y.planes) d = smax(d, p[0] * x + p[1] * y + p[2] * z - p[3], Y.k);
  if (d > 0.12 * Y.s + 0.06) return d;
  const o = Y.o;
  // bedding strata: recessed partings, each stratum stands proud or set back (stepped ledges with crisp lips)
  // r5 (art#25): crisp +-3.5 cm bed steps (risers) with a shallow notch at the parting: stacked slabs, not
  // the r3 9 %-of-the-bed rounded grooves + +-5.5 cm swellings that read as bread loaves
  if (Y.layer > 0) {
    const u = (y + 0.015 * Y.s * n3(x * 2.5 + o[0], 0.3, z * 2.5 + o[1])) / Y.layer + Y.layerPhase;
    const fi = Math.floor(u), fr = u - fi;
    const edge = Math.min(fr, 1 - fr) * Y.layer;
    d += 0.006 * (1 - ss(0.0, 0.03, edge));   // r5: shallow notch only - a V groove read as a stitched leather seam; the bed STEPS make the lines
    d += (hash1(fi, Y.seed) - 0.5) * 0.07 * Y.s;
  }
  // clefts
  for (const c of Y.cracks) {
    const pd = Math.abs(c.n[0] * x + c.n[1] * y + c.n[2] * z - c.o + 0.02 * n3(x * 4 + o[2], y * 4, z * 4)) - c.w;
    d = Math.max(d, -Math.max(pd, -(d + c.depth)));
  }
  // r5: NO low-frequency bulging any more (the 1.7 / 3.2 per-m swellings made pillowy faces); the facets are real cut
  // planes (yellowSpec); only a faint ridged fracture texture and fine weathering stay
  d += 0.006 * Y.s * (Math.abs(n3(x * 4.1 + o[2], y * 3.0 - o[1], z * 4.1 + o[0])) - 0.3)
     + 0.004 * Y.s * Math.abs(n3(x * 11 - o[2], y * 11 + o[1], z * 11))
     + 0.0025 * Y.s * Math.abs(n3(x * 26 + o[0], y * 26, z * 26 - o[1]));
  return d;
}
function yellowSpec(r, SX, SY, SZ, opts = {}) {
  const s = Math.max(0.4, Math.cbrt(SX * SY * SZ));
  const planes = [];
  const tilt = (a) => (r() - 0.5) * a;
  const pl = (nx, ny, nz, off) => { const L = Math.hypot(nx, ny, nz); planes.push([nx / L, ny / L, nz / L, off]); };
  pl(1, tilt(0.3), tilt(0.35), SX / 2 * (0.92 + 0.12 * r()));
  pl(-1, tilt(0.3), tilt(0.35), SX / 2 * (0.92 + 0.12 * r()));
  if (opts.flatTop) pl(0, 1, 0, SY / 2); else pl(tilt(0.22), 1, tilt(0.22), SY / 2 * (0.95 + 0.08 * r()));
  pl(tilt(0.2), -1, tilt(0.2), SY / 2);
  pl(tilt(0.35), tilt(0.3), 1, SZ / 2 * (0.9 + 0.15 * r()));
  pl(tilt(0.35), tilt(0.3), -1, SZ / 2 * (0.9 + 0.15 * r()));
  const extra = opts.extra ?? 4 + Math.floor(r() * 4);
  for (let i = 0; i < extra; i++) { // fracture cuts on random corners
    const nx = r() < 0.5 ? -1 : 1, ny = r() < 0.6 ? 1 : -1, nz = r() < 0.5 ? -1 : 1;
    const a = [nx * (0.5 + r()), ny * (0.3 + r() * 0.8), nz * (0.5 + r())];
    const L = Math.hypot(...a);
    const sup = (Math.abs(a[0]) * SX / 2 + Math.abs(a[1]) * SY / 2 + Math.abs(a[2]) * SZ / 2) / L;
    pl(a[0], a[1], a[2], sup * (0.72 + 0.14 * r()));
  }
  // r5 (art#25 / detail#13): shallow planar fracture facets on every main face (tilted ~8-20 deg, cutting 3-8 % of the
  // support): each face breaks into 2-4 flat facets with crisp creases (real 黄石 is split, not eroded into cushions)
  for (const f of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    if (f[1] > 0 && opts.flatTop) continue;
    const nf = 1 + Math.floor(r() * 2.6);
    for (let i = 0; i < nf; i++) {
      const t1 = (r() - 0.5) * 0.75, t2 = (r() - 0.5) * 0.75;
      const a = f[0] ? [f[0], t1, t2] : f[1] ? [t1 * 0.6, f[1], t2 * 0.6] : [t1, t2, f[2]];
      const L = Math.hypot(a[0], a[1], a[2]);
      const sup = (Math.abs(a[0]) * SX / 2 + Math.abs(a[1]) * SY / 2 + Math.abs(a[2]) * SZ / 2) / L;
      pl(a[0], a[1], a[2], sup * (0.91 + 0.06 * r()));
    }
  }
  // vertical joints: mostly across the long axis, never crossing (an X of cracks on a top face reads as artificial)
  const cracks = [];
  const nc = Math.min(opts.cracks ?? (r() < 0.65 ? 1 : 0), 1);
  for (let i = 0; i < nc; i++) {
    const a = (SX >= SZ ? 0 : Math.PI / 2) + (r() - 0.5) * 0.5;
    cracks.push({ n: [Math.cos(a), (r() - 0.5) * 0.15, Math.sin(a)], o: (r() < 0.5 ? -1 : 1) * (0.15 + r() * 0.2) * Math.max(SX, SZ), w: 0.012 + r() * 0.016, depth: 0.1 + r() * 0.18 * s });
  }
  return { planes, k: Math.min(0.022, Math.min(SX, SY, SZ) * (opts.round ?? 0.03)), layer: opts.strata === false ? 0 : SY / (opts.layers ?? (2.5 + r() * 2.5)), layerPhase: r(), cracks, o: [r() * 100, r() * 100, r() * 100], s, seed: Math.floor(r() * 1e6) };
}
/** spec: { seed, size:[sx,sy,sz], res } */
export function genYellow(spec) {
  const r = rng(spec.seed);
  const [SX, SY, SZ] = spec.size;
  const Y = yellowSpec(r, SX, SY, SZ, spec);
  const pad = 0.1 + 0.1 * Y.s;
  const cell = Math.max(SX, SY, SZ) / (spec.res || 40);
  const lo = [-SX / 2 - pad, -SY / 2 - pad, -SZ / 2 - pad], hi = [SX / 2 + pad, SY / 2 + pad, SZ / 2 + pad];
  const g = new Grid(lo, hi, cell);
  fillNarrow(g, lo, hi, (x, y, z) => Math.max(-1, Math.min(1, yellowField(x, y, z, Y))));
  return finish(g, { aoScale: 0.25 * Y.s, recenter: true, smooth: 0.25, smoothField: 0, keep: 'largest', lod: spec.lod ?? 2, kind: spec.kind ?? 4, dripScale: 0.8 });
}

// ----------------------------------------------------------------------------- 石笋 stone shoot
/** spec: { seed, height, radius, res } */
export function genShoot(spec) {
  const r = rng(spec.seed);
  const H = spec.height, R0 = spec.radius;
  const o = [r() * 100, r() * 100, r() * 100];
  const nseg = 12, pts = [], rad = [];
  const bx = (r() - 0.5) * H * 0.12, bz = (r() - 0.5) * H * 0.12, ph = r() * 6.28;
  for (let i = 0; i <= nseg; i++) {
    const t = i / nseg;
    pts.push([bx * t * t + 0.03 * H * Math.sin(t * 5 + ph), t * H, bz * t * t + 0.03 * H * Math.cos(t * 4 + ph)]);
    rad.push(R0 * (1 - 0.72 * Math.pow(t, 1.35)) * (1 + 0.08 * Math.sin(t * 13 + ph) * (0.5 + r() * 0.5)) + 0.014);
  }
  // r5 (detail#1): 石笋 are bedded sedimentary shafts: SEGMENTED (stacked drums 12-30 cm with recessed joints, each
  // a little fatter / thinner and offset), FLUTED (sharp vertical ribs), with a BROKEN, chamfered tip (a tilted
  // fracture plane), not smooth extruded cones
  const joints = [];
  for (let y = 0.1 + r() * 0.12; y < H * 0.9; y += 0.12 + r() * 0.18) joints.push({ y, k: 0.5 + r() * 0.8, dr: (r() - 0.5) * 0.12, w: 0.006 + r() * 0.01 });
  const tipY = H * (0.9 + r() * 0.06), ta = r() * 6.28, tt = 0.45 + r() * 0.5;
  const tipN = [Math.cos(ta) * tt, 1, Math.sin(ta) * tt], tL = Math.hypot(...tipN);
  const pad = R0 * 0.6 + 0.06;
  const lo = [Math.min(0, bx) - R0 - pad, -0.05, Math.min(0, bz) - R0 - pad], hi = [Math.max(0, bx) + R0 + pad, H + pad, Math.max(0, bz) + R0 + pad];
  const cell = Math.max(R0 * 2 / 26, H / (spec.res || 130));
  const g = new Grid([lo[0], lo[1] - 0.1, lo[2]], hi, cell);
  const f = 9 / R0 * 0.18;
  g.forBox(lo, hi, (idx, x, y, z) => {
    let d = 1e3;
    for (let i = 0; i < nseg; i++) {
      const a = pts[i], b = pts[i + 1];
      if (y < a[1] - R0 * 1.5 || y > b[1] + R0 * 1.5) continue;
      d = smin(d, sdCapsule(x, y, z, a[0], a[1], a[2], b[0], b[1], b[2], (rad[i] + rad[i + 1]) / 2), R0 * 0.18);
    }
    if (d > R0 * 0.4) { g.d[idx] = Math.min(1, d); return; }
    // drum segments: per-segment swell / pinch, recessed joint slots with crisp lips
    let seg = 0, jd = 1;
    for (let j = 0; j < joints.length; j++) { const J = joints[j]; if (y > J.y) seg = J.dr; jd = Math.min(jd, Math.abs(y - J.y + 0.004 * n3(x * 30, 0.5, z * 30)) - J.w * J.k); }
    d -= seg * R0;
    d = Math.max(d, Math.min(-jd, d + 0.012 + 0.006 * Math.abs(n3(x * 20, y * 3, z * 20))));   // joint slots: a 1.2-1.8 cm deep shell cut only
    const fl = Math.abs(n3(x * f * 7 + o[0], y * f * 0.55 + o[1], z * f * 7 + o[2]));
    d += R0 * (0.13 * fl + 0.035 * Math.abs(n3(x * 30 + o[1], y * 12, z * 30 - o[0])) + 0.05 * n3(x * 6 - o[2], y * 2.2, z * 6) - 0.05);
    // broken tip: a tilted fracture plane with a small chamfer
    d = smax(d, (tipN[0] * (x - pts[nseg][0]) + tipN[1] * (y - tipY) + tipN[2] * (z - pts[nseg][2])) / tL + 0.004 * n3(x * 40, y * 40, z * 40), 0.008);
    g.d[idx] = Math.max(-1, Math.min(1, d));
  });
  return finish(g, { aoScale: R0 * 0.9, recenter: true, smooth: 1, keep: 'largest', lod: spec.lod ?? 2, kind: 2, dripScale: 0.6 });
}

// ----------------------------------------------------------------------------- 峰石 feature stone
/**
 * The courtyard peak 冠云 (r6, a5-arch#1 / a5-art#0). r3-r5 built it from a spine of soft ellipsoid blobs minus round
 * tunnels and worm tubes: it read as grey foam / meringue with bubble holes. Now it is a tall, slender, top-heavy SLAB
 * (瘦) whose mid-surface folds and twists, carved by EXPLICIT dissolution cavities (sharp unions, no blending):
 *  - silhouette from a left / right edge + half-thickness profile (pinched waist, ears, overhanging crown), ragged edges
 *  - 6 large 漏 / 透 eyes: vertically elongated cups from BOTH faces that meet inside the slab, slightly offset ->
 *    oblique through-holes with a crisp outer lip and a knife-edged inner rim where the two cups intersect
 *  - ~300 blind cups of many sizes (2-12 cm, log-distributed, vertically elongated, clustered, with overlapping satellites):
 *    knife ridges (皱) where neighbours meet; the deeper pockets go dark (baked AO)
 *  - rows of overlapping vertical flute grooves (sharp ribs), edge notches carving the silhouette
 *  - fine ridged flutes / 6 cm crests / lumps as a displacement of the slab before the cuts (cup interiors stay smooth)
 * spec: { seed, height, res }
 */
export function genFeature(spec) {
  const H = spec.height, W = H * 0.34, FZ = rkFlag('rkfz', 0);   // r7 fix1: ?rkfz = 2-5 cm 皱 micro-fold amplitude (fix1 1.6; 0 = r6). r7 fix3: default 0 - verifier r7v_rt_2 G2: the 8 mm carve reshaped the 冠云 lower-left limb (pale face, lost dark channel, glint clusters); the grain is a diffuse-only shader relief now (material.js uRkGr)
  const r = rng(spec.seed);
  const o = [r() * 200, r() * 200, r() * 200];
  // [y/H, left edge x/W, right edge x/W, half thickness /W]: planted foot, pinched waist (offset), swelling body, a left
  // ear, the crown overhanging to +x
  const PROF = [
    [0.0, -0.33, 0.33, 0.2], [0.06, -0.31, 0.31, 0.19], [0.14, -0.22, 0.26, 0.16], [0.22, -0.15, 0.25, 0.14],
    [0.3, -0.14, 0.27, 0.14], [0.39, -0.23, 0.31, 0.15], [0.48, -0.33, 0.37, 0.16], [0.55, -0.37, 0.42, 0.16],
    [0.62, -0.52, 0.47, 0.15], [0.68, -0.36, 0.55, 0.16], [0.75, -0.28, 0.63, 0.15], [0.8, -0.24, 0.76, 0.14],
    [0.86, -0.2, 0.62, 0.14], [0.92, -0.08, 0.5, 0.12], [0.97, 0.04, 0.4, 0.1], [1.0, 0.12, 0.3, 0.07],
  ];
  const NP = 420, PF = new Float32Array(NP * 3);
  for (let i = 0, sg = 0; i < NP; i++) {
    const t = i / (NP - 1);
    while (sg < PROF.length - 2 && PROF[sg + 1][0] < t) sg++;
    const A = PROF[sg], B = PROF[sg + 1], a = Math.min(1, Math.max(0, (t - A[0]) / (B[0] - A[0])));
    for (let c = 0; c < 3; c++) PF[i * 3 + c] = (A[c + 1] + (B[c + 1] - A[c + 1]) * a) * W;
  }
  {
    const tmp = new Float32Array(NP * 3);
    for (let p = 0; p < 80; p++) {
      tmp.set(PF);
      for (let i = 1; i < NP - 1; i++) for (let c = 0; c < 3; c++) PF[i * 3 + c] = 0.25 * tmp[(i - 1) * 3 + c] + 0.5 * tmp[i * 3 + c] + 0.25 * tmp[(i + 1) * 3 + c];
    }
  }
  let XL = 0, XR = 0, TH = 0;
  const prof = (y) => {
    const f = Math.min(1, Math.max(0, y / H)) * (NP - 1), i = Math.min(NP - 2, f | 0), a = f - i, j = i * 3;
    XL = PF[j] + (PF[j + 3] - PF[j]) * a; XR = PF[j + 1] + (PF[j + 4] - PF[j + 1]) * a; TH = PF[j + 2] + (PF[j + 5] - PF[j + 2]) * a;
  };
  // folded, twisting mid-surface z = zc(x, y) and the local half thickness (thinner toward the edges, lumpy)
  const zc = (x, y, cx) => 0.12 * n3(x * 0.9 + o[0], y * 0.5, o[1]) + 0.05 * n3(x * 2.3 - o[1], y * 1.3 + o[2], 3.3)
    + 0.38 * n3(o[0] + 3.1, y * 0.42, 1.7) * (x - cx);
  const thick = (x, y, cx, hw) => {
    const u = (x - cx) / Math.max(0.05, hw);
    return TH * (0.55 + 0.45 * Math.sqrt(Math.max(0, 1 - u * u))) * (1 + 0.3 * n3(x * 1.7 + o[2], y * 1.0, o[0] + 5.5) + 0.12 * n3(x * 4.1 - o[0], y * 2.6, o[1] - 2.2));
  };
  const base = (x, y, z) => {
    prof(y);
    const cx = (XL + XR) * 0.5, hw = Math.max(0.04, (XR - XL) * 0.5);
    const xl = XL + hw * (0.1 * n3(y * 2.6 + o[0], 1.3, o[1] + z * 2) + 0.05 * n3(y * 7.1 + z * 3, o[2], 2.2) + 0.04 * n3(x * 9, y * 6 + o[1], z * 9));
    const xr = XR - hw * (0.1 * n3(y * 2.4 - o[1], 4.4, o[2] - z * 2) + 0.05 * n3(y * 6.7 - z * 3, 7.7, o[0]) + 0.04 * n3(x * 9 + 3, y * 6, z * 9 - o[2]));
    const zm = zc(x, y, cx), th = thick(x, y, cx, hw);
    const d = smax((Math.abs(z - zm) - th) * 0.78, Math.max(xl - x, x - xr), 0.045);
    return smax(d, y - H * (0.985 + 0.03 * n3(x * 2.4 + o[2], 0.7, z * 2.4)), 0.1);
  };
  const detail = (x, y, z) => {
    const fl = Math.abs(n3(x * 9 + o[1], y * 2.3 - o[0], z * 9 + o[2]));        // vertical flutes ~11 cm: sharp ribs
    const fp = ss(-0.3, 0.4, n3(x * 1.4 - o[2], y * 0.9, z * 1.4 + o[1]));         // ... in patches
    const cr = Math.abs(n3(x * 17 + o[0], y * 7 + o[2], z * 17 - o[1]));            // 6 cm crests
    // r6 session 2 (a5-art#0 / reqs#3 '皱': ridged folds at 5-20 cm, not only round holes): wandering drapery folds over the
    // whole stone - knife-edged convex crests (|noise| V) between broad rounded hollows, 15-30 cm apart, stretched down the
    // fall line; + 6-9 cm secondary creases. (The r6 session-1 stone read as soft clay lobes between the cups at 1-2 m.)
    const wx = x + 0.07 * n3(x * 2.1 + o[0], y * 1.3, z * 2.1), wz = z + 0.07 * n3(x * 2.1, y * 1.3 + o[1], z * 2.1 + 4.4);
    const f1 = Math.abs(n3(wx * 4.4 + o[2], y * 1.6 - o[1], wz * 4.4 + o[0]));
    const f2 = Math.abs(n3(wx * 10.5 - o[0], y * 3.8 + o[2], wz * 10.5 + 2.2));
    const fk = 0.55 + 0.45 * ss(-0.35, 0.35, n3(x * 0.9 + 7.7, y * 0.6, z * 0.9 - o[2]));   // folds stronger in broad zones
    return 0.016 * (fl - 0.32) * (0.3 + 0.7 * fp) + 0.0045 * (cr - 0.3) + 0.01 * n3(x * 2.6 - o[0], y * 1.7 + o[1], z * 2.6)
      + (0.036 * (f1 - 0.32) + 0.013 * (f2 - 0.3)) * fk + 0.0015 * n3(x * 34, y * 34 + o[0], z * 34);   // r6 s4: folds .026 / .009 -> .036 / .013 (crisper 皱 between fewer cups)
  };
  // ---- dissolution cavities (ellipsoids; local axes: x across, y up = elongated, z = face normal)
  // CV: x, y, z, 1/rx, 1/ry, 1/rz, min r, rx, ry
  const CV = [];
  const addCav = (x, y, z, rx, ry, rz) => { CV.push(x, y, z, 1 / rx, 1 / ry, 1 / rz, Math.min(rx, ry, rz), rx, ry); };
  const faceAt = (x, y) => {
    prof(y);
    const cx = (XL + XR) * 0.5, hw = Math.max(0.04, (XR - XL) * 0.5);
    return [zc(x, y, cx), thick(x, y, cx, hw), cx, hw];
  };
  // the REAL face (slab + detail displacement) along z from the mid-surface: cups are seated on it, not on the bare slab
  // (the +-3 cm detail made half of the shallow cups miss the surface)
  const faceZ = (x, y, s, zm, th) => {
    let z = zm + s * th;
    for (let it = 0; it < 5; it++) { const v = base(x, y, z) + detail(x, y, z); if (Math.abs(v) < 1e-4) break; z -= s * Math.max(-0.03, Math.min(0.03, v / 0.78)); }
    return z;
  };
  // 6 large eyes (漏 / 透): [u across the width, y/H, rx, ry]
  const HOLES = [[0.15, 0.71, 0.1, 0.21], [-0.38, 0.565, 0.065, 0.14], [0.22, 0.4, 0.055, 0.12], [0.55, 0.815, 0.055, 0.1], [-0.12, 0.865, 0.045, 0.085], [0.05, 0.235, 0.04, 0.085]];
  for (const [u, t, rx, ry] of HOLES) {
    const y = t * H;
    prof(y);
    const x = (XL + XR) * 0.5 + u * (XR - XL) * 0.5;
    const [zm, th] = faceAt(x, y);
    const sx = (r() - 0.5) * 0.5 * rx, sy = (r() - 0.5) * 0.4 * ry;   // the back cup is offset: an oblique hole
    for (const s of [1, -1]) {
      const rz = th * 2.4 + 0.02, off = rz * 0.36;
      addCav(x + s * sx, y + s * sy, zm + s * (th + off), rx * (1 + 0.15 * r()), ry * (1 + 0.15 * r()), rz);
      // lobes: 1-2 smaller cups overlapping the rim on each face (an irregular, lobed eye, not a drilled oval)
      for (let k = 0, nk = 1 + (r() < 0.6 ? 1 : 0); k < nk; k++) {
        const a = r() * 6.283, l = 0.7 + 0.25 * r(), rr = 0.45 + 0.25 * r();
        addCav(x + s * sx + Math.cos(a) * rx * l, y + s * sy + Math.sin(a) * ry * l, zm + s * (th + rz * rr * 0.4), rx * rr, ry * rr * (0.8 + 0.4 * r()), rz * rr * 0.8);
      }
    }
  }
  // large shallow scoops (10-26 cm): concave bays that break the slab into flowing lobes; the cups sit in and around them
  for (let i = 0; i < 64; i++) {
    const s = i % 2 ? 1 : -1, y = H * (0.06 + 0.9 * r());
    prof(y);
    const x = (XL + XR) * 0.5 + (r() * 2 - 1) * 0.85 * (XR - XL) * 0.5;
    const rx = 0.1 + 0.16 * Math.pow(r(), 1.5);
    cupS(x, y, s, rx, rx * (1.2 + 0.9 * r()), 1.0 + 0.4 * r(), 0.55 + 0.25 * r(), 0.45);
  }
  // blind cups: clustered, log-distributed sizes, vertically elongated, with overlapping satellites (compound scallops)
  const cup = (x, y, s, rx, ry, rzK, offK, maxD) => cupS(x, y, s, rx, ry, rzK, offK, maxD);
  function cupS(x, y, s, rx, ry, rzK, offK, maxD) {
    const [zm, th, cx, hw] = faceAt(x, y);
    if (Math.abs(x - cx) > 0.95 * hw) return false;
    let rz = rx * rzK, off = rz * offK;
    const dep = rz - off, lim = maxD * th;
    if (dep > lim) { const k = lim / dep; rz *= k; off *= k; }
    addCav(x, y, faceZ(x, y, s, zm, th) + s * off, rx, ry, rz);
    return true;
  }
  // r6 s4: 380 -> 250 cups, tighter clusters (wider smooth water-worn flows where the folds read)
  for (let placed = 0, tries = 0; placed < 250 && tries < 6000; tries++) {
    const s = r() < 0.5 ? 1 : -1, y = H * (0.07 + 0.9 * r());
    prof(y);
    const x = (XL + XR) * 0.5 + (r() * 2 - 1) * 0.92 * (XR - XL) * 0.5;
    if (r() > 0.06 + 0.94 * ss(0.0, 0.45, n3(x * 2.2 + o[1], y * 1.3, s * 3.3 + o[2]))) continue;   // patchy: cup fields + smooth water-worn flows
    const rx = 0.022 * Math.pow(4.5, Math.pow(r(), 1.6));
    if (!cup(x, y, s, rx, rx * (1.15 + r() * 1.2), 0.6 + r() * 0.3, 0.05 + r() * 0.17, 0.75)) continue;
    placed++;
    const ns = r() < 0.75 ? 1 + Math.floor(r() * 4) : 0;
    for (let k = 0; k < ns; k++) {
      const a = r() * 6.283, dd = rx * (0.9 + 0.5 * r()), rx2 = rx * (0.45 + 0.4 * r());
      cup(x + Math.cos(a) * dd, y + Math.sin(a) * dd * 1.4, s, rx2, rx2 * (1.1 + r() * 1.0), 0.6 + r() * 0.3, 0.05 + r() * 0.17, 0.6);
    }
  }
  // furrows (a5-arch#1 'deeper vertical flutes'): 2-4 parallel deep vertical channels, 3.5-7 cm wide, 20-55 cm long,
  // spacing 1.7 r -> knife ridges between them; the warp makes them wander (drapery-like 皱)
  for (let gI = 0; gI < 44; gI++) {
    const s = gI % 2 ? 1 : -1, y0 = H * (0.1 + 0.84 * r());
    prof(y0);
    const x0 = (XL + XR) * 0.5 + (r() * 2 - 1) * 0.75 * (XR - XL) * 0.5, n = 2 + Math.floor(r() * 3), rx = 0.035 + 0.035 * r(), sp = rx * 1.7;
    const ry = 0.2 + 0.35 * r(), tilt = (r() - 0.5) * 0.25;
    for (let k = 0; k < n; k++) {
      const dx = (k - (n - 1) / 2) * sp;
      cup(x0 + dx, y0 + dx * tilt + (r() - 0.5) * 0.12, s, rx * (0.8 + 0.4 * r()), ry * (0.75 + 0.5 * r()), 1.1, 0.3 + 0.15 * r(), 0.7);
    }
  }
  // flute rows: 3-6 overlapping vertical grooves (spacing 1.75 r: sharp ribs between them)
  for (let gI = 0; gI < 26; gI++) {
    const s = r() < 0.5 ? 1 : -1, y0 = H * (0.12 + 0.8 * r());
    prof(y0);
    const x0 = (XL + XR) * 0.5 + (r() * 2 - 1) * 0.7 * (XR - XL) * 0.5, n = 3 + Math.floor(r() * 4), rx = 0.016 + 0.014 * r(), sp = rx * 1.75;
    for (let k = 0; k < n; k++) cup(x0 + (k - (n - 1) / 2) * sp, y0 + (r() - 0.5) * 0.1, s, rx, 0.14 + 0.24 * r(), 1.2, 0.42, 0.5);
  }
  // edge notches carving the silhouette (through the whole thickness at the edge)
  for (let i = 0; i < 26; i++) {
    const y = H * (0.1 + 0.86 * r());
    prof(y);
    const hw = (XR - XL) * 0.5, side = r() < 0.5 ? -1 : 1, edge = side < 0 ? XL : XR;
    const rx = Math.min(0.035 + 0.075 * Math.pow(r(), 1.5), 0.5 * hw);
    const x = edge + side * rx * (0.4 + 0.3 * r());   // centre outside the edge: cuts 0.3-0.6 rx deep
    const zm = faceAt(x, y)[0];
    addCav(x, y, zm + (r() - 0.5) * TH, rx, rx * (1.2 + r()), rx * (1.1 + 0.5 * r()));
  }
  const NC = CV.length / 9;
  // ---- grid + spatial bins over (x, y)
  let mnx = 1e9, mxx = -1e9, mxT = 0;
  for (let i = 0; i < NP; i++) { mnx = Math.min(mnx, PF[i * 3]); mxx = Math.max(mxx, PF[i * 3 + 1]); mxT = Math.max(mxT, PF[i * 3 + 2]); }
  const zr = 0.13 + 0.3 * 0.6 + mxT * 1.3 + 0.06;
  const lo = [mnx - 0.14, -0.12, -zr], hi = [mxx + 0.14, H * 1.03, zr];
  const BS = 0.1, bnx = Math.ceil((hi[0] - lo[0]) / BS), bny = Math.ceil((hi[1] - lo[1]) / BS);
  const bins = new Array(bnx * bny);
  for (let c = 0; c < NC; c++) {
    const j = c * 9, x0 = CV[j] - CV[j + 7] - 0.05, x1 = CV[j] + CV[j + 7] + 0.05, y0 = CV[j + 1] - CV[j + 8] - 0.06, y1 = CV[j + 1] + CV[j + 8] + 0.06;
    for (let by = Math.max(0, Math.floor((y0 - lo[1]) / BS)); by <= Math.min(bny - 1, Math.floor((y1 - lo[1]) / BS)); by++) {
      for (let bx = Math.max(0, Math.floor((x0 - lo[0]) / BS)); bx <= Math.min(bnx - 1, Math.floor((x1 - lo[0]) / BS)); bx++) {
        const q = bx + bnx * by;
        (bins[q] || (bins[q] = [])).push(j);
      }
    }
  }
  const f = (x, y, z) => {
    let d = base(x, y, z);
    if (d > 0.12) return Math.min(d, 1);
    d += detail(x, y, z);
    const B = bins[Math.min(bnx - 1, Math.max(0, Math.floor((x - lo[0]) / BS))) + bnx * Math.min(bny - 1, Math.max(0, Math.floor((y - lo[1]) / BS)))];
    if (B) {
      // domain warp: the cups / holes / flutes get irregular, wandering rims (no punched ellipses)
      const wx = x + 0.028 * n3(x * 6.3 + o[2], y * 3.9, z * 6.3 - o[0]) + 0.005 * n3(x * 15, y * 11 + o[1], z * 15);
      const wy = y + 0.04 * n3(x * 5.1 - o[1], y * 3.3 + o[2], z * 5.1) + 0.006 * n3(x * 13 + o[0], y * 9, z * 13);
      const wz = z + 0.018 * n3(x * 5.7, y * 4.1 - o[2], z * 5.7 + o[1]);
      let dc = 1e3;
      for (let q = 0; q < B.length; q++) {
        const j = B[q], px = wx - CV[j], py = wy - CV[j + 1], pz = wz - CV[j + 2];
        const ax = px * CV[j + 3], ay = py * CV[j + 4], az = pz * CV[j + 5];
        const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
        const bx2 = ax * CV[j + 3], by2 = ay * CV[j + 4], bz2 = az * CV[j + 5];
        const k1 = Math.sqrt(bx2 * bx2 + by2 * by2 + bz2 * bz2);
        const de = k1 > 1e-9 ? k0 * (k0 - 1) / k1 : -CV[j + 6];
        if (de < dc) dc = de;
      }
      if (dc < 0.08) d = smax(d, -dc, 0.005);   // sharp: knife ridges between neighbouring cups, crisp lips
    }
    return Math.max(-1, Math.min(1, d));
  };
  const cell = H / (spec.res || 170);
  const g = new Grid([lo[0] - 0.06, lo[1] - 0.04, lo[2] - 0.06], [hi[0] + 0.06, hi[1] + 0.06, hi[2] + 0.06], cell);
  fillNarrow(g, lo, hi, f, 3);
  // a solid, slightly flared foot (峰石 are bedded into the plinth): no thin fins / "legs" at the seat
  {
    const fr = [0.33 * W, 0.36, 0.22 * W];
    g.forBox([-fr[0] - 0.15, -0.1, -fr[2] - 0.15], [fr[0] + 0.15, fr[1] + 0.15, fr[2] + 0.15], (i, x, y, z) => {
      const b = sdEllipsoid(x - 0.01 * W, y + 0.04, z, fr[0], fr[1], fr[2]) + 0.012 * n3(x * 9 + o[0], y * 9, z * 9 - o[1]) + 0.006 * Math.abs(n3(x * 22, y * 9 + o[2], z * 22));
      g.d[i] = smin(g.d[i], b, 0.09);
    });
  }
  // flat seat at the foot (it is set into the base)
  g.forBox([lo[0] - 0.1, -0.2, lo[2] - 0.1], [hi[0] + 0.1, 0.0, hi[2] + 0.1], (i) => { g.d[i] = Math.max(g.d[i], 0.02); });
  if (FZ > 0) {
    // r7 fix1 (R3c '皱' at 1.2 m): 2-5 cm knife-edged micro-folds on the FINAL skin (cups / scoops too: they are most of the
    // face, the detail() terms never reach them), stretched down the fall line, warped, in patches; they also notch the lips.
    // G2: the plants / rain-occlusion read the rocks' top-down max height and the plant scatter is one sequential RNG. So the
    // folds only CARVE (the knife crests are the uncarved lines, the term is >= 0: the skin never grows into an empty column)
    // and only where the voxel's own column and its 8 neighbours have solid > V cells above it (never the crown or a ledge
    // top): the top-down height stays bit-identical (checked: shots/r7/s1/rocks/_tools/tdfeat.mjs)
    // r7 fix2: the column switch was binary -> where the cover depth jumped between neighbouring columns (ledge edges, hole
    // rims) the folds stopped in a straight 1 cm step (a rectangular notch on the featStone hole lip, glint .42 -> .60 %).
    // Now the weight is the mean of the neighbours' vertical ramps over +-RL columns, each neighbour's cover taken as the min
    // over +-(RL + 1): any column with weight > 0 still has its own 3x3 covered > V cells above (top-down stays exact).
    // ?rkfzl=0 = the fix-1 binary rule.
    const { nx, ny, nz, d } = g, nxy = nx * ny, V = rkFlag('rkfzv', 6), FU = rkFlag('rkfzu', 0), RL = Math.max(0, Math.round(rkFlag('rkfzl', 2))), top = new Int16Array(nx * nz).fill(-1);
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) for (let j = ny - 1; j >= 0; j--) if (d[i + nx * j + nxy * k] < 0) { top[i + nx * k] = j; break; }
    const RC = RL + 1, jmA = new Int32Array(nx * nz).fill(-32767);
    for (let k = RC; k < nz - RC; k++) for (let i = RC; i < nx - RC; i++) {
      let mt = 32767; for (let c = -RC; c <= RC; c++) for (let a = -RC; a <= RC; a++) mt = Math.min(mt, top[i + a + nx * (k + c)]);
      jmA[i + nx * k] = mt - V;
    }
    const NW = (2 * RL + 1) * (2 * RL + 1);
    for (let k = RL; k < nz - RL; k++) for (let i = RL; i < nx - RL; i++) {
      let jm = -32767; for (let c = -RL; c <= RL; c++) for (let a = -RL; a <= RL; a++) jm = Math.max(jm, jmA[i + a + nx * (k + c)]);
      const x = g.ox + i * g.cell, z = g.oz + k * g.cell;
      for (let j = 0; j < jm; j++) {
        const q = i + nx * j + nxy * k; if (Math.abs(d[q]) > 0.03) continue;
        let wsum = 0; for (let c = -RL; c <= RL; c++) for (let a = -RL; a <= RL; a++) wsum += Math.max(0, Math.min(1, (jmA[i + a + nx * (k + c)] - j) / 4));
        let wl = wsum / NW; if (wl <= 0) continue;
        if (FU > 0 && j > 0 && j < ny - 1) {   // r7 fix2 (?rkfzu): fewer folds on sky-facing skin (their crests catch the wet sky / sun = specks)
          const gx = d[q + 1] - d[q - 1], gy = d[q + nx] - d[q - nx], gz = d[q + nxy] - d[q - nxy], gl = Math.hypot(gx, gy, gz) || 1;
          wl *= 1 - FU * ss(0.15, 0.6, gy / gl);
        }
        const y = g.oy + j * g.cell;
        const rx = x + 0.01 * n3(x * 11 + o[2], y * 6, z * 11 - o[1]), rz = z + 0.01 * n3(x * 11 - o[0], y * 6 + o[2], z * 11);
        const r1 = Math.abs(n3(rx * 21 + o[1], y * 8 - o[2], rz * 21 + o[0])), r2 = Math.abs(n3(rx * 36 - o[0], y * 14 + o[1], rz * 36 + 1.7));
        const rp = ss(-0.25, 0.45, n3(x * 3.1 + o[2], y * 2.2 - o[1], z * 3.1 - o[0]));
        d[q] += FZ * (0.0055 * Math.min(r1, 0.7) + 0.0022 * Math.min(r2, 0.7)) * (0.3 + 0.7 * rp) * wl;   // >= 0: carve only; fades in over 4 cells down and 2RL+1 columns across
      }
    }
  }
  const out = finish(g, { aoScale: 0.33, recenter: false, smooth: 1, keep: 'largest', lod: spec.lod ?? 4, kind: 0, dripScale: 1.1, attrRaw: true });
  out.stats.cavities = NC;
  return out;
}

// ----------------------------------------------------------------------------- 湖石 block for compounds
/** Irregular polytope (bedding faces, chamfered corners) scooped by dissolution hollows (窝) with sharp rims. */
function taihuPoly(r, hx, hy, hz, flat) {
  const planes = [];
  const pl = (nx, ny, nz, off) => { const L = Math.hypot(nx, ny, nz); planes.push([nx / L, ny / L, nz / L, off]); };
  const tilt = (a) => (r() - 0.5) * a;
  pl(1, tilt(0.8), tilt(0.8), hx * (0.85 + 0.2 * r()));
  pl(-1, tilt(0.8), tilt(0.8), hx * (0.85 + 0.2 * r()));
  pl(tilt(flat ? 0.15 : 0.5), 1, tilt(flat ? 0.15 : 0.5), hy * (0.9 + 0.12 * r()));
  pl(tilt(0.35), -1, tilt(0.35), hy);
  pl(tilt(0.8), tilt(0.6), 1, hz * (0.85 + 0.2 * r()));
  pl(tilt(0.8), tilt(0.6), -1, hz * (0.85 + 0.2 * r()));
  const nch = 4 + Math.floor(r() * 3);
  for (let i = 0; i < nch; i++) {
    const a = [(r() < 0.5 ? -1 : 1) * (0.4 + r()), (r() < 0.65 ? 1 : -1) * (0.2 + r() * 0.9), (r() < 0.5 ? -1 : 1) * (0.4 + r())];
    const L = Math.hypot(...a);
    const sup = (Math.abs(a[0]) * hx + Math.abs(a[1]) * hy + Math.abs(a[2]) * hz) / L;
    pl(a[0], a[1], a[2], sup * (0.66 + 0.16 * r()));
  }
  const m = Math.min(hx, hy, hz);
  const scoops = [];
  const nsc = 2 + Math.floor(r() * 3);
  for (let i = 0; i < nsc; i++) {
    const th = r() * Math.PI * 2, el = (r() - 0.35) * 1.2;
    const dir = [Math.cos(th) * Math.cos(el), Math.sin(el), Math.sin(th) * Math.cos(el)];
    const sup = Math.abs(dir[0]) * hx + Math.abs(dir[1]) * hy + Math.abs(dir[2]) * hz;
    const rs = m * (0.6 + 0.75 * r());
    const off = sup * 0.8 + rs * (0.4 + 0.25 * r());
    scoops.push([dir[0] * off, dir[1] * off, dir[2] * off, rs]);
  }
  return { planes, k: m * 0.09, scoops };   // r3: crisper arrises (0.24 read as pillows); r5 0.14 -> 0.09
}
function taihuPolyField(x, y, z, T, s) {
  let d = -1e3;
  for (const p of T.planes) d = smax(d, p[0] * x + p[1] * y + p[2] * z - p[3], T.k);
  for (const c of T.scoops) d = smax(d, c[3] - Math.hypot(x - c[0], y - c[1], z - c[2]), 0.03 * s);
  return d;
}
/**
 * r6 (a5-art#0 'pillow forms'): planar fracture facets for a lake-rock block - planes that shave 1-4.5 cm off its bulges,
 * applied with a SHARP max AFTER the eroded surface detail (fresh joint / bedding fracture faces with crisp arrises).
 * Normals: ~30 % near-horizontal (bedding), ~30 % near-vertical (joints), the rest random. Returns [nx, ny, nz, c, ...].
 */
function fracturePlanes(r, T, hx, hy, hz, s, n) {
  const F = [];
  for (let i = 0; i < n; i++) {
    let nx = r() * 2 - 1, ny = r() * 2 - 1, nz = r() * 2 - 1;
    const sn = r();
    if (sn < 0.3) ny = (ny < 0 ? -1 : 1) * (1.6 + r());
    else if (sn < 0.6) ny *= 0.15;
    const L = Math.hypot(nx, ny, nz) || 1; nx /= L; ny /= L; nz /= L;
    let a = 0, b = Math.abs(nx) * hx + Math.abs(ny) * hy + Math.abs(nz) * hz + 0.1;
    for (let k = 0; k < 18; k++) { const m = (a + b) / 2; if (taihuPolyField(nx * m, ny * m, nz * m, T, s) < 0) a = m; else b = m; }
    F.push(nx, ny, nz, a - (0.01 + 0.035 * r()));
  }
  return F;
}
const facetCut = (F, x, y, z) => { let m = -1e3; for (let i = 0; i < F.length; i += 4) { const v = F[i] * x + F[i + 1] * y + F[i + 2] * z - F[i + 3]; if (v > m) m = v; } return m; };

// ----------------------------------------------------------------------------- compound masses
/**
 * spec: {
 *   stones: [{ t:'t'|'y', c:[x,y,z], h:[hx,hy,hz], yaw, pitch, roll, seed, round, worm, flat }],
 *   holes:  [{ a:[..], b:[..], r, k, floor }]  (capsules subtracted after stones: caves, windows)
 *   clearings: same as holes but applied as keep-out volumes (tree trunks)
 *   cell, clipGround: metres below groundHeight to clip (or null), noClip: capsules exempt from clipping, bounds:{min,max}
 * }
 * Narrow-band filled (cost ~ surface area), stones looked up through a coarse spatial bin grid.
 */
/**
 * r7 fix3 (R3b wisps): carve-only bedding ledges on the covered skin of a compound (under its own overhangs: alcove mouths,
 * pendant walls). Each bed (period S, dipping ~10 deg, warped) is proud at its top and recedes by A towards its bottom, where
 * the next bed down steps out under it: the soft lit lumps break into down-tilted bed faces with crisp step lines.
 * G2 (plants / rain occlusion read the top-down max height): only voxels whose own column and every column within +-(RL+1)
 * is solid more than V cells above them change (soft weight over +-RL columns, same rule as the 冠云 folds): the carve can
 * never reach a column top, so the top-down height stays exact (checked: shots/r7/s1/rocks/_tools/topdown.mjs).
 * Undersides (field gradient y < -0.35) are left alone. Returns { n, ms }.
 */
function carveLedges(g, o) {
  const t0 = Date.now();
  const { nx, ny, nz, d } = g, nxy = nx * ny, V = o.V, RL = o.RL, RC = RL + 1, A = o.A, S = o.S, rr = o.r;
  const top = new Int16Array(nx * nz).fill(-1);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) for (let j = ny - 1; j >= 0; j--) if (d[i + nx * j + nxy * k] < 0) { top[i + nx * k] = j; break; }
  const jmA = new Int32Array(nx * nz).fill(-32767);
  for (let k = RC; k < nz - RC; k++) for (let i = RC; i < nx - RC; i++) {
    let mt = 32767; for (let c = -RC; c <= RC; c++) for (let a = -RC; a <= RC; a++) mt = Math.min(mt, top[i + a + nx * (k + c)]);
    jmA[i + nx * k] = mt < 0 ? -32767 : mt - V;
  }
  const r = rng(o.seed | 0), ang = r() * 6.2832, dip = 0.12 + 0.1 * r(), dx = Math.cos(ang) * dip, dz = Math.sin(ang) * dip, o0 = r() * 50, NW = (2 * RL + 1) * (2 * RL + 1);
  const add = new Float32Array(g.n); let n = 0;
  for (let k = RL + 1; k < nz - RL - 1; k++) for (let i = RL + 1; i < nx - RL - 1; i++) {
    let jm = -32767; for (let c = -RL; c <= RL; c++) for (let a = -RL; a <= RL; a++) jm = Math.max(jm, jmA[i + a + nx * (k + c)]);
    if (jm <= 1) continue;
    const x = g.ox + i * g.cell, z = g.oz + k * g.cell;
    for (let j = 1; j < Math.min(jm, ny - 1); j++) {
      const q = i + nx * j + nxy * k; if (Math.abs(d[q]) > 0.06) continue;
      let wsum = 0; for (let c = -RL; c <= RL; c++) for (let a = -RL; a <= RL; a++) wsum += Math.max(0, Math.min(1, (jmA[i + a + nx * (k + c)] - j) / 4));
      let w = wsum / NW; if (w <= 0) continue;
      const gx = d[q + 1] - d[q - 1], gy = d[q + nx] - d[q - nx], gz = d[q + nxy] - d[q - nxy], gl = Math.hypot(gx, gy, gz) || 1;
      w *= ss(-0.35, -0.1, gy / gl); if (w <= 0) continue;
      const y = g.oy + j * g.cell;
      const yb = (y + dx * x + dz * z + 0.025 * n3(x * 3.1 + o0, y * 1.3, z * 3.1 - o0)) / S + 0.35 * n3(x * 0.9 - o0, z * 0.9 + o0, 1.7);
      const t = yb - Math.floor(yb);
      const c = t < rr ? t / rr : (1 - t) / (1 - rr);   // 0 at the step (proud bed top), A just above it (recessed bed foot)
      add[q] = A * c * w * (0.75 + 0.25 * n3(x * 7 + o0, y * 5, z * 7));
      n++;
    }
  }
  for (let q = 0; q < add.length; q++) if (add[q] > 0) d[q] += add[q];
  return { n, ms: Date.now() - t0 };
}

export function genCompound(spec) {
  const { min, max } = spec.bounds;
  const g = new Grid(min, max, spec.cell);
  const NS = spec.stones.length;
  const tints = new Float32Array(NS + 1), kinds = new Float32Array(NS + 1);
  // ---- compound-wide lake-rock surface: ONE detail evaluation per sample (world space, continuous across joints)
  const rc = rng(spec.seed ?? (NS * 7919 + Math.round(min[0] * 100)));
  const tStones = spec.stones.filter((st) => st.t !== 'y');
  const sizes = tStones.map((st) => Math.max(0.35, Math.cbrt(st.h[0] * st.h[1] * st.h[2] * 8) * 0.9)).sort((a, b) => a - b);
  const Sc = sizes.length ? sizes[sizes.length >> 1] : 1;
  const Oc = [rc() * 300, rc() * 300, rc() * 300];
  const flatShare = tStones.filter((st) => st.flat).length / Math.max(1, tStones.length);
  // r5 (art#1 / reqs#2): deeper vertical flutes (皱), fewer / shallower dimples (the 'foam / Swiss cheese' read), crisper blocks
  // r6: bowls (dimples) 0.08-0.09 -> 0.05, folds -20 %, crests 0.024 -> 0.03 (sharper 皱), fracture facets per stone (below)
  const Dc0 = flatShare > 0.5 ? { kf: 1.9, ks: 1.7, aFold: 0.04, aFl: 0.062, aSc: 0.05, aLump: 0.01, bias: 0.056, amp: 1.4 } : { kf: 2.1, ks: 1.8, aFold: 0.046, aFl: 0.062, aSc: 0.05, aLump: 0.012, bias: 0.062, amp: 1.4 };
  const Dc = { ...Dc0, kc: crestK(spec.cell), kCup: cupK(spec.cell), aCr: 0.03, aCup: 0.016 };
  const ampC = Dc.amp ?? 1.35;
  const maxOut = Sc * (ampC * Dc.bias + Dc.aLump + 0.01) + 0.06;   // the detail can push the surface out at most this far
  const maxIn = Sc * 0.6 + 0.03;                                   // ... and carve in at most this deep
  // ---- prepare stones
  const ST = spec.stones.map((st, si) => {
    const id = si + 1;
    const r = rng(st.seed);
    tints[id] = r(); kinds[id] = st.t === 'y' ? 4 : 0;
    const R = rotMat(st.yaw || 0, st.pitch || 0, st.roll || 0);
    const [hx, hy, hz] = st.h;
    const s = Math.max(0.35, Math.cbrt(hx * hy * hz * 8) * 0.9);
    const P = { id, t: st.t, R, cx: st.c[0], cy: st.c[1], cz: st.c[2], hx, hy, hz, s };
    if (st.t === 'y') {
      P.Y = yellowSpec(r, hx * 2, hy * 2, hz * 2, { round: st.round ?? 0.04, cracks: st.cracks, layers: st.layers });
      P.far = 0.12 * P.Y.s + 0.08;
    } else {
      P.T = taihuPoly(r, hx, hy, hz, st.flat);
      P.F = fracturePlanes(rng((st.seed | 0) * 31 + 977), P.T, hx, hy, hz, s, 7 + Math.floor(hash1(si, 5) * 5));
      P.worm = st.worm ?? 0;
      P.far = maxOut + 0.06 * Sc + 0.05;
      P.kJoin = st.join ?? 0.05;
    }
    const ex = Math.abs(R[0]) * hx + Math.abs(R[1]) * hy + Math.abs(R[2]) * hz + P.far + 0.1;
    const ey = Math.abs(R[3]) * hx + Math.abs(R[4]) * hy + Math.abs(R[5]) * hz + P.far + 0.1;
    const ez = Math.abs(R[6]) * hx + Math.abs(R[7]) * hy + Math.abs(R[8]) * hz + P.far + 0.1;
    P.lo = [P.cx - ex, P.cy - ey, P.cz - ez]; P.hi = [P.cx + ex, P.cy + ey, P.cz + ez];
    return P;
  });
  // ---- spatial bins
  const BS = 0.45;
  const bnx = Math.max(1, Math.ceil((max[0] - min[0]) / BS)), bny = Math.max(1, Math.ceil((max[1] - min[1]) / BS)), bnz = Math.max(1, Math.ceil((max[2] - min[2]) / BS));
  const bins = new Array(bnx * bny * bnz);
  const bi = (v, o, n) => Math.min(n - 1, Math.max(0, Math.floor((v - o) / BS)));
  for (const P of ST) {
    for (let k = bi(P.lo[2], min[2], bnz); k <= bi(P.hi[2], min[2], bnz); k++)
      for (let j = bi(P.lo[1], min[1], bny); j <= bi(P.hi[1], min[1], bny); j++)
        for (let i = bi(P.lo[0], min[0], bnx); i <= bi(P.hi[0], min[0], bnx); i++) {
          const q = i + bnx * (j + bny * k); (bins[q] || (bins[q] = [])).push(P);
        }
  }
  const EMPTY = [];
  // ---- ground column cache
  const gh = new Float32Array(g.nx * g.nz);
  g.forColumns((i, k, x, z) => { gh[i + g.nx * k] = groundHeight(x, z); });
  const ground = (x, z) => {
    const fi = Math.min(g.nx - 1, Math.max(0, Math.round((x - g.ox) / g.cell))), fk = Math.min(g.nz - 1, Math.max(0, Math.round((z - g.oz) / g.cell)));
    return gh[fi + g.nx * fk];
  };
  const boxed = (H, m) => ({ ...H, lo: [Math.min(H.a[0], H.b[0]) - H.r - m, Math.min(H.a[1], H.b[1]) - H.r - m, Math.min(H.a[2], H.b[2]) - H.r - m], hi: [Math.max(H.a[0], H.b[0]) + H.r + m, Math.max(H.a[1], H.b[1]) + H.r + m, Math.max(H.a[2], H.b[2]) + H.r + m] });
  const holes = (spec.holes || []).map((H) => boxed(H, 0.35));
  const clearings = (spec.clearings || []).map((H) => boxed(H, 0.2));
  const inBox = (H, x, y, z) => x > H.lo[0] && x < H.hi[0] && y > H.lo[1] && y < H.hi[1] && z > H.lo[2] && z < H.hi[2];
  const noClip = spec.noClip || [];
  const cl = spec.clipGround;
  let lastId = 0, lastGap = 1e9, lastId2 = 0;   // lastGap / lastId2 (r7 s3 contact ?ctjoin): 2nd-nearest minus nearest stone distance = the stone-stone seam, and that 2nd stone
  // J0c (?ctjoin): a SMALL noise-modulated smooth-min (1-3 cm) where yellow stones meet (they were a hard min) and where yellow meets
  // taihu; the nearest stone's fracture facets fade out within 6 cm of a joint (they cut the taihu smin back into a crisp line). smin
  // only adds material inside the concave crease (both fields < k): the outer silhouettes stay as they are.
  const J0 = rkFlag('ctjoin', 0) > 0;
  const kJ = (x, y, z) => 0.01 + 0.02 * Math.min(1, Math.max(0, 0.5 + 0.5 * n3(x * 4.1 + 7.3, y * 4.1, z * 4.1 - 2.9)));
  const f = (x, y, z) => {
    const list = bins[bi(x, min[0], bnx) + bnx * (bi(y, min[1], bny) + bny * bi(z, min[2], bnz))] || EMPTY;
    let dT = 1.0, dY = 1.0, best = 1e9, bid = 0, worm = 0, bP = null, bqx = 0, bqy = 0, bqz = 0, sec = 1e9, sid2 = 0;
    let warped = false, wx = 0, wy = 0, wz = 0;
    for (let n = 0; n < list.length; n++) {
      const P = list[n], R = P.R;
      let dx = x - P.cx, dy = y - P.cy, dz = z - P.cz;
      let qx = R[0] * dx + R[3] * dy + R[6] * dz, qy = R[1] * dx + R[4] * dy + R[7] * dz, qz = R[2] * dx + R[5] * dy + R[8] * dz;
      const bx = Math.abs(qx) - P.hx, by = Math.abs(qy) - P.hy, bz = Math.abs(qz) - P.hz;
      const boxD = Math.hypot(Math.max(bx, 0), Math.max(by, 0), Math.max(bz, 0)) + Math.min(Math.max(bx, by, bz), 0);
      let dd;
      if (boxD > P.far) { if (P.t === 'y') { if (boxD < dY) dY = boxD; } else if (boxD < dT) dT = boxD; if (boxD < sec) { sec = boxD; sid2 = P.id; } continue; }
      if (P.t === 'y') {
        dd = yellowField(qx, qy, qz, P.Y);
        if (J0) dY = dY < 0.5 && dd < 0.5 ? smin(dY, dd, kJ(x, y, z)) : Math.min(dY, dd); else if (dd < dY) dY = dd;
        if (dd < best) { sec = best; sid2 = bid; best = dd; bid = P.id; bP = null; } else if (dd < sec) { sec = dd; sid2 = P.id; }
        continue;
      }
      else {
        if (!warped) {   // compound-wide organic warp (world space), computed once
          wx = 0.06 * Sc * n3(x * 1.2 / Sc + Oc[0], y * 1.2 / Sc, z * 1.2 / Sc);
          wy = 0.035 * Sc * n3(x * 1.2 / Sc, y * 1.2 / Sc + Oc[1], z * 1.2 / Sc);
          wz = 0.06 * Sc * n3(x * 1.2 / Sc, y * 1.2 / Sc, z * 1.2 / Sc + Oc[2]);
          warped = true;
        }
        dx += wx; dy += wy; dz += wz;
        qx = R[0] * dx + R[3] * dy + R[6] * dz; qy = R[1] * dx + R[4] * dy + R[7] * dz; qz = R[2] * dx + R[5] * dy + R[8] * dz;
        dd = taihuPolyField(qx, qy, qz, P.T, P.s);
      }
      if (dd < best) { sec = best; sid2 = bid; best = dd; bid = P.id; worm = P.worm; bP = P; bqx = qx; bqy = qy; bqz = qz; } else if (dd < sec) { sec = dd; sid2 = P.id; }
      dT = dT < 0.5 ? smin(dT, dd, P.kJoin) : Math.min(dT, dd);
    }
    lastId = bid; lastGap = sec - best; lastId2 = sid2;
    // lake-rock surface detail once, on the union of the lake-rock stones
    if (dT < maxOut && dT > -maxIn) {
      if (worm > 0) dT = smax(dT, -Math.max(wormVoid(x, y, z, Sc, Oc, worm, 1.2), -(dT + 0.22 * Sc)), 0.02 * Sc);
      dT += taihuSurf(x, y, z, Sc, Oc, Dc);
      if (bP && bP.F) {   // r6: fracture facets after the erosion detail (J0c: faded out within 6 cm of a joint)
        const fc = facetCut(bP.F, bqx, bqy, bqz);
        dT = J0 ? dT + (Math.max(dT, fc) - dT) * Math.min(1, Math.max(0, (sec - best) / 0.06)) : Math.max(dT, fc);
      }
    }
    let d = J0 && dT < 0.3 && dY < 0.3 ? smin(dT, dY, kJ(x, y, z)) : Math.min(dT, dY);
    for (let n = 0; n < holes.length; n++) {
      const H = holes[n]; if (!inBox(H, x, y, z)) continue;
      // r6 fix1 (verifier I2 'smooth drooping melted overhangs'): ragged, eroded cave / window lips - knife-edged |noise| scallops
      // (7-12 cm) on top of the 20 cm wobble, with the smaller blend set in plan.js (the soft k 0.18 lip hung like wax)
      const hd = sdCapsule(x, y, z, H.a[0], H.a[1], H.a[2], H.b[0], H.b[1], H.b[2], H.r) + 0.03 * n3(x * 5, y * 5, z * 5)
        - 0.03 * (Math.abs(n3(x * 9 + 4.1, y * 13, z * 9 - 2.7)) - 0.35) - 0.012 * (Math.abs(n3(x * 23 - 1.3, y * 31 + 5.5, z * 23)) - 0.35);
      d = smax(d, -hd, H.k ?? 0.1);
      if (H.floor && hd < 0.3) d = Math.min(d, y - (ground(x, z) + 0.05 + 0.02 * n3(x * 6, 0.5, z * 6)));
    }
    for (let n = 0; n < clearings.length; n++) {
      const H = clearings[n]; if (!inBox(H, x, y, z)) continue;
      d = smax(d, -sdCapsule(x, y, z, H.a[0], H.a[1], H.a[2], H.b[0], H.b[1], H.b[2], H.r), 0.15);
    }
    if (cl != null) {
      let exempt = false;
      for (let n = 0; n < noClip.length && !exempt; n++) { const H = noClip[n]; if (sdCapsule(x, y, z, H.a[0], H.a[1], H.a[2], H.b[0], H.b[1], H.b[2], H.r) < 0) exempt = true; }
      if (!exempt) d = Math.max(d, ground(x, z) - cl - y);
    }
    return Math.max(-1, Math.min(1, d));
  };
  fillNarrow(g, min, max, f, 4);
  // r7 (R3a): break off the thin lobes hanging below the blocks (melted 'drip' fingers) with crisp fracture planes (default ON; ?rkpend=0: r6)
  const pend = rkFlag('rkpend', 1) > 0 && tStones.length * 2 >= NS ? cutPendants(g, { seed: NS * 131 + Math.round(min[0] * 10), r: rkFlag('rkpr', 0.085), maxW: rkFlag('rkpw', 0.15), maxSolid: rkFlag('rkpsol', 0.25), up: rkFlag('rkpup', 0.08), minA: rkFlag('rkpa', 2), gap: rkFlag('rkpgap', 0.08), prot: rkFlag('rkpprot', 0.04), cutH: rkFlag('rkpcut', 0.16), tilt: rkFlag('rkptilt', 0.5),
    topo: rkFlag('rkptopo', 1) > 0, bump: rkFlag('rkpbump', 0.06), thread: rkFlag('rkpthr', 0.1), cov: rkFlag('rkpcov', 1) > 0 ? [rkFlag('rkpcl', 6), rkFlag('rkpcv', 6), rkFlag('rkpci', 3), rkFlag('rkpbl', 1) > 0 ? [rkFlag('rkpbl', 1), rkFlag('rkpbv', 2), rkFlag('rkpbi', 0)] : null] : null, keepBelow: rkFlag('rkpsc', 1) > 0, ext: rkFlag('rkpx', 5), probe: globalThis.__RKF?.rkprobe ? String(globalThis.__RKF.rkprobe).split(',').map(Number) : null }) : null;   // r7 fix1: cut .08 -> .16, topology-field detection, top-down cover rule (G2)
  // r7 fix3 (verifier r7v_rt_2 R3b 'milky wisps': lit, soft, lumpy up / sun-facing facets in the recesses read as smoke):
  // carve-only BEDDING LEDGES in the covered recesses (alcove mouths, pendant walls under a roof). ?rkld=0 = r6.
  const ledges = rkFlag('rkld', 0) > 0 && tStones.length * 2 >= NS ? carveLedges(g, { A: rkFlag('rklda', 0.03), S: rkFlag('rklds', 0.12), V: rkFlag('rkldv', 6), RL: 2, r: rkFlag('rkldr', 0.3), seed: NS * 17 + Math.round(min[2] * 10) }) : null;
  const idAt = (x, y, z) => { f(x, y, z); return lastId; };
  if (typeof globalThis.__RKDBG === 'function') globalThis.__RKDBG(g, spec, pend);   // r7 node tools (shots/r7/s1/rocks/_tools)
  // r7 (R3b): sky visibility in the baked AO (alcove 'wisps'); ?rksky=0 off, rkskyk / rkskyr tune, rkskydbg=1 writes it to .y
  const skyK = rkFlag('rksky', 0) > 0 ? rkFlag('rkskyk', 0.9) : 0;   // r7 fix1: default OFF again (it darkened the rocks -> auto-exposure +0.2 EV -> paler, glintier ivy: G2)
  // r7 fix1 (R3a): raw-field normals (5-tap filtered, see sharpSmoothField) only around the pendant cuts: the fracture faces /
  // undercuts are shaded crisp instead of as rounded wax (the rest keeps the r6 smoothed-field normals). ?rkpnr=0 off
  const PB = pend && rkFlag('rkpnr', 1) > 0 && pend.boxes.length ? pend.boxes : null, pbM = 2.5 * g.cell;
  const nMask = PB ? (x, y, z) => {
    let k = 0;
    for (let b = 0; b < PB.length; b++) {
      const B = PB[b];
      const ex = Math.max(B[0] - x, x - B[3], 0), ey = Math.max(B[1] - y, y - B[4], 0), ez = Math.max(B[2] - z, z - B[5], 0);
      if (ex > pbM || ey > pbM || ez > pbM) continue;
      const kk = 1 - Math.hypot(ex, ey, ez) / pbM; if (kk > k) k = kk;
    }
    return k;
  } : null;
  const out = finish(g, { aoScale: spec.aoScale ?? 0.45, recenter: false, smooth: 2, tints, kindOf: kinds, idAt, lod: spec.lod ?? 3, keepLo: 40, skyK, skyR: rkFlag('rkskyr', 1.4), skyDbg: rkFlag('rkskydbg', 0) > 0, normalH: rkFlag('rknh', 0.75), normalRaw: rkFlag('rknraw', 0) > 0, nMask, nRawH: rkFlag('rknrawh', 1), nRawK: rkFlag('rknrawk', 1), nSharp: rkFlag('rknf', 1) > 0,
    keep: spec.keep ?? 60, ground: cl != null ? (x, z) => ground(x, z) - 0.05 : null, dripScale: spec.dripScale ?? 1.1 });
  if (pend) { out.stats.pend = { ends: pend.ends, kept: pend.kept, cut: pend.cut, ms: pend.ms }; out.pendList = pend.list; if (pend.probeOut) out.stats.pendProbe = pend.probeOut; }
  // r7 s3 contact ROCK JOINS (?ctjoin, DEFAULT OFF; nothing above changes): per vertex the EXACT stone-stone seam from the field's
  // own stones - join[v * 2] = gap (m) between the nearest and the 2nd-nearest stone's base fields (0 = on the joint), join[v * 2 + 1]
  // = OPEN: how much the gap widens 4 cm higher (> 0: the crevice opens to the sky, < 0: an overhang / under-cut joint)
  if (rkFlag('ctjoin', 0) > 0) {
    const t0 = Date.now(), gapAt = (x, y, z) => { f(x, y, z); return Math.max(0, lastGap); };
    for (const L of [out, out.lo]) {
      if (!L) continue;
      const p = L.pos, nv = p.length / 3, J = new Float32Array(nv * 2), R = L.rock;
      for (let v = 0; v < nv; v++) {
        const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2], g0 = gapAt(x, y, z);
        // J0c shared weathering: within 12 cm of a joint between two stones of one kind the tint blends half-way to the neighbour's
        // (the per-stone tint stepped at every stone border); the kind (integer part) never changes
        const i1 = lastId, i2 = lastId2;
        if (g0 < 0.12 && i2 > 0 && kinds[i1] === kinds[i2]) {
          const w = 0.5 * (1 - g0 / 0.12), zr = R[v * 4 + 2], kI = Math.floor(zr);
          R[v * 4 + 2] = kI + Math.min(0.999, (zr - kI) * (1 - w) + (tints[i2] ?? 0.5) * w);
        }
        J[v * 2] = Math.min(1, g0);
        J[v * 2 + 1] = g0 < 0.25 ? Math.max(-1, Math.min(1, (gapAt(x, y + 0.04, z) - g0) / 0.04)) : 0;
      }
      L.join = J;
    }
    out.stats.join = { ms: Date.now() - t0 };
  }
  return out;
}

/** Dispatch a job (used by the worker and the main-thread fallback). */
export function runJob(job) {
  switch (job.kind) {
    case 'taihu': return genTaihu(job.spec);
    case 'yellow': return genYellow(job.spec);
    case 'shoot': return genShoot(job.spec);
    case 'feature': return genFeature(job.spec);
    case 'compound': return genCompound(job.spec);
    default: throw new Error('unknown rock job ' + job.kind);
  }
}
