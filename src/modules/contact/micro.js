// 接地 MICRO-DETAIL (r7 s3 GROUND step 5, ?ctmicro=1, DEFAULT OFF): small loose material where things gather in a real garden -
// irregular pebbles (never spheres), humus clods and matint's leaf / twig litter, at rock feet and tree roots (the contact field's
// NATURAL distance; litter on the uphill side where the field's slope side says leaves are trapped, washed pebbles on the
// downhill side) and along path edges (0-0.35 m outside a path's half width, where sweepings collect). Partly buried, tilted to
// the ground, instanced, inside a hard vertex budget. Built once by field.js right after the contact field (so the field, the
// trees and matint's ctx.registry.litterTpl all exist); imported only on ?ctmicro pages.
//   ?ctmicro=<density>,<pebbles>,<litter>,<budget k verts>   (default 1,1,1,150)
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, noise } from '../../core/util.js';
import { pathDistFn, capByDistance } from './pockets.js';
import { prepMesh } from '../plants/mat.js';

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
export const MICRO_ON = PARAMS.has('ctmicro') && PARAMS.get('ctmicro') !== '0';
const MQ = (() => { const a = (PARAMS.get('ctmicro') || '').split(',').map(Number); return [1, 1, 1, 150].map((d, i) => (Number.isFinite(a[i]) && a[i] >= 0 && (i > 0 || a[i] > 0) ? a[i] : d)); })();

/** an irregular pebble: icosahedron, 3 octaves of displacement along the normal, flattened, smooth normals (rounded, not faceted) */
function pebbleGeometry(seed, detail, amp = null) {
  const r = rng(seed);
  const g0 = new THREE.IcosahedronGeometry(1, detail); g0.deleteAttribute('normal'); g0.deleteAttribute('uv');
  const g = mergeVertices(g0, 1e-4), p = g.attributes.position;
  const o = [r() * 50, r() * 50, r() * 50], fy = 0.42 + 0.38 * r(), fx = 0.85 + 0.3 * r(), fz = 0.8 + 0.25 * r();
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const n1 = noise.noise3(v.x * 1.3 + o[0], v.y * 1.3 + o[1], v.z * 1.3 + o[2]);
    const n2 = noise.noise3(v.x * 3.1 + o[1], v.y * 3.1 + o[2], v.z * 3.1 + o[0]);
    const n3 = noise.noise3(v.x * 7.0 + o[2], v.y * 7.0 + o[0], v.z * 7.0 + o[1]);
    const k = amp ? 1 + amp[0] * n1 + amp[1] * n2 + amp[2] * n3 : 1 + 0.22 * n1 + 0.08 * n2 + 0.025 * n3;
    p.setXYZ(i, v.x * k * fx, v.y * k * fy, v.z * k * fz);
  }
  g.computeVertexNormals();
  // aRock (the rock shader's per-vertex data, as rubble.js chips): x height share, y wetness, z kind 6.75 = loose stone piece
  const rk = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) { rk[i * 4] = 0.55 + 0.45 * Math.min(1, (p.getY(i) / fy + 1) / 1.6); rk[i * 4 + 1] = 0.62; rk[i * 4 + 2] = 6.75; }
  g.setAttribute('aRock', new THREE.BufferAttribute(rk, 4));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.count * 2), 2));
  return g;
}
function clodGeometry(seed) {
  const g = pebbleGeometry(seed, 0), rk = g.attributes.aRock;
  for (let i = 0; i < rk.count; i++) { rk.setY(i, 0.2); rk.setZ(i, 10.5); }   // kind 10.5 = humus (rubble.js clods)
  return g;
}

/** V1 clod (parity 11-10: the d1 clods read as faceted low-poly lumps in PT): icosa d3 (162 v), softer relief, smooth normals */
function clodSmoothGeometry(seed) {
  const g = pebbleGeometry(seed, 3, [0.14, 0.07, 0.03]), rk = g.attributes.aRock;
  for (let i = 0; i < rk.count; i++) { rk.setY(i, 0.2); rk.setZ(i, 10.5); }
  return g;
}

/**
 * SINGLE LEAVES from matint's litter templates (parity 11-10). A litter template is a whole drift - 5-30 leaves of 7-14 cm over a
 * 30-42 cm disc - so one 'leaf' piece used to drop a drift of big leaves. Split each template into its connected pieces (one leaf or
 * twig each; vertices joined by a triangle or by an identical position), centre each on its own x/z, and keep its horizontal length
 * L (m) so the caller scales it to the size it wants. matint's geometry is read only; the pieces are new geometries (all attributes).
 */
const LEAF1 = new WeakMap();
function leafSingles(src) {
  let out = LEAF1.get(src); if (out) return out;
  out = [];
  const pos = src.attributes.position, nv = pos.count, idx = src.index ? src.index.array : null, nt = idx ? idx.length / 3 : nv / 3;
  const par = new Int32Array(nv); for (let i = 0; i < nv; i++) par[i] = i;
  const find = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
  const vi = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k);
  for (let t = 0; t < nt; t++) { uni(vi(t, 0), vi(t, 1)); uni(vi(t, 0), vi(t, 2)); }
  const at = new Map();
  for (let i = 0; i < nv; i++) { const k = Math.round(pos.getX(i) * 1e5) + ',' + Math.round(pos.getY(i) * 1e5) + ',' + Math.round(pos.getZ(i) * 1e5); const j = at.get(k); if (j === undefined) at.set(k, i); else uni(j, i); }
  const tris = new Map();
  for (let t = 0; t < nt; t++) { const c = find(vi(t, 0)); let a = tris.get(c); if (!a) tris.set(c, a = []); a.push(t); }
  for (const list of tris.values()) {
    if (list.length < 2) continue;
    const remap = new Map(), verts = [];
    for (const t of list) for (let k = 0; k < 3; k++) { const v = vi(t, k); if (!remap.has(v)) { remap.set(v, verts.length); verts.push(v); } }
    const g = new THREE.BufferGeometry();
    for (const name of Object.keys(src.attributes)) {
      const A = src.attributes[name], isz = A.itemSize, arr = new A.array.constructor(verts.length * isz);
      verts.forEach((v, j) => { for (let c = 0; c < isz; c++) arr[j * isz + c] = A.array[v * isz + c]; });
      g.setAttribute(name, new THREE.BufferAttribute(arr, isz, A.normalized));
    }
    const ix = new Uint32Array(list.length * 3); list.forEach((t, j) => { for (let k = 0; k < 3; k++) ix[j * 3 + k] = remap.get(vi(t, k)); });
    g.setIndex(new THREE.BufferAttribute(ix, 1));
    g.computeBoundingBox();
    const b = g.boundingBox, cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
    g.translate(-cx, 0, -cz);
    {
      const p = g.attributes.position; let sxx = 0, szz = 0, sxz = 0, ymin = 1e9;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); sxx += x * x; szz += z * z; sxz += x * z; ymin = Math.min(ymin, p.getY(i)); }
      const th = 0.5 * Math.atan2(2 * sxz, sxx - szz), ca = Math.cos(th), sa = Math.sin(th);
      const half = Math.max(1e-3, Math.hypot(b.max.x - b.min.x, b.max.z - b.min.z) / 2), k = out.length * 0.618034 % 1;
      const cL = 0.14 + 0.12 * k, cW = 0.1 + 0.1 * ((k * 7.31) % 1);   // lengthwise / crosswise curl (share of the half length)
      let wMax = 1e-3; for (let i = 0; i < p.count; i++) wMax = Math.max(wMax, Math.abs(-p.getX(i) * sa + p.getZ(i) * ca));
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), z = p.getZ(i), u = (x * ca + z * sa) / half, w = (-x * sa + z * ca) / wMax;
        p.setY(i, ymin + (p.getY(i) - ymin) * 0.5 + half * (cL * u * u + cW * w * w * 0.5));
      }
      p.needsUpdate = true; if (g.attributes.normal) g.computeVertexNormals();
    }
    g.computeBoundingBox(); g.computeBoundingSphere();
    out.push({ geo: g, L: Math.max(1e-3, Math.hypot(b.max.x - b.min.x, b.max.z - b.min.z)) });
  }
  LEAF1.set(src, out);
  return out;
}
/** every single leaf / twig of matint's litter templates: [{ geo, L }] */
function litterSingles(lt) {
  const all = [];
  if (lt && Array.isArray(lt.kinds) && typeof lt.geo === 'function') for (const k of lt.kinds) { const nv = typeof lt.variants === 'function' ? lt.variants(k) : 1; for (let i = 0; i < nv; i++) { const g = lt.geo(k, i); if (g?.isBufferGeometry) all.push(...leafSingles(g)); } }
  return all;
}
/** a leaf's scale: 4-9 cm long whatever its template */
const leafScale = (L, u) => (0.04 + 0.05 * u) / L;   // 4-9 cm (planner 11-10)

/** a pebble with one BROKEN face: a planar cut through the displaced shape (vertices beyond the plane are pressed onto it) */
function brokenPebbleGeometry(seed, detail) {
  const g = pebbleGeometry(seed, detail), p = g.attributes.position, r = rng(seed * 7 + 3);
  const n = new THREE.Vector3(r() - 0.5, r() - 0.2, r() - 0.5).normalize(), d = 0.35 + 0.35 * r(), v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const t = v.dot(n) - d; if (t > 0) { v.addScaledVector(n, -t); p.setXYZ(i, v.x, v.y, v.z); } }
  const ng = g.toNonIndexed(); ng.computeVertexNormals();   // the fracture face is flat-shaded, the rest stays rounded enough at d3
  return ng;
}

/**
 * GROUND plan V2, V1 TARGET PATCH (parity photomode/gtarget.js): the loose material for ONE rect, as pure data (no scene changes).
 * Templates: pebbles at a finer LOD (icosa d2 / d3, 8 rounded + 4 broken-face), 3 clods; matint's litter via litterTpl.
 * Instances carry x / z / yaw / scale / SINK (m below the local surface) / colour; the caller composes each matrix on ITS displaced
 * surface (height + normal at x, z), so pieces sit in the real 5 mm ground. Size classes: grit 3-8 mm, small 1-2.5 cm,
 * medium 3-6 cm; each buried (sink .45-.7 of height) or perched (.1-.25). Where: everywhere on soil at a low rate, denser at the
 * contact field's natural feet (uphill side: clods + leaves, downhill: washed pebbles).
 * rect = { x0, z0, x1, z1 }; opts = { CONTACT, litterTpl, seed = 7, density = 1, surface }.
 * surface(x, z) -> height (m): the CALLER's displaced surface incl. the soil fillet (parity's callback; never baked here). When given,
 * each instance also gets y = the template ORIGIN (= surface - sink) and the surface normal n (finite differences, +-4 mm).
 * embed (= buriedFrac) = the share of the piece's HEIGHT in the soil: its lowest point sits embed x height below the surface
 * (perched .10-.25, buried .45-.70); sink already folds in the template's own extent (centred templates), so place the ORIGIN at y.
 */
let PT_TPL = null;
export function microPatchTemplates() {
  if (PT_TPL) return PT_TPL;
  PT_TPL = {
    // by size class: 0-2 grit (d1, 42 v), 3-7 small (d2), 8-10 medium (d3), 11-14 medium broken-face (d3)
    pebble: [331, 332, 333].map((s) => pebbleGeometry(s, 1)).concat([301, 302, 303, 304, 305].map((s) => pebbleGeometry(s, 2)), [306, 307, 308].map((s) => pebbleGeometry(s, 3)), [311, 312, 313, 314].map((s) => brokenPebbleGeometry(s, 3))),
    clod: [321, 322, 323].map((s) => { const g = pebbleGeometry(s, 1), rk = g.attributes.aRock; for (let i = 0; i < rk.count; i++) { rk.setY(i, 0.2); rk.setZ(i, 10.5); } return g; }),   // the joins' soil crumbs (joins_page)
    clodS: [321, 322, 323].map((s) => clodSmoothGeometry(s)),   // microPatch clods (smooth, d3)
  };
  return PT_TPL;
}
const BBY = new WeakMap();
function bboxY(g) { let b = BBY.get(g); if (!b) { g.computeBoundingBox(); b = [g.boundingBox.min.y, g.boundingBox.max.y]; BBY.set(g, b); } return b; }
export function microPatch(rect, opts = {}) {
  const { CONTACT = null, litterTpl = null, seed = 7, density = 1, surface = null } = opts;
  const T = microPatchTemplates(), out = [];
  let r = null;
  const WY = Number.isFinite(opts.waterY) ? opts.waterY : CONTACT?._ctx?.layout?.WATER_Y ?? -0.55;
  const WGH = CONTACT?._ctx?.registry?.terrain?.heightAt || CONTACT?._ctx?.layout?.groundHeight || null;
  const L1 = litterSingles(litterTpl), lit = L1.map((o) => o.geo);
  const STEP = 0.02;
  for (let iz = Math.floor(rect.z0 / STEP); iz * STEP < rect.z1; iz++) for (let ix = Math.floor(rect.x0 / STEP); ix * STEP < rect.x1; ix++) {
    const x = (ix + 0.5) * STEP, z = (iz + 0.5) * STEP;
    if (x < rect.x0 || z < rect.z0 || x >= rect.x1 || z >= rect.z1) continue;
    r = rng((Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663)) >>> 0);
    const jx = x + (r() - 0.5) * STEP, jz = z + (r() - 0.5) * STEP;
    const c = CONTACT && CONTACT.ready ? (CONTACT.atFine ? CONTACT.atFine(jx, jz) : CONTACT.at(jx, jz)) : { nat: 3, built: 3, side: 0 };
    if (c.nat <= 0.002 || c.built < 0.03) continue;                       // under a stone / on paving (stepping stones too, in a fine window)
    // the water line (planner 11-10): nothing below the pond surface + 2 cm except SHORE COBBLES (washed, rounded, at the shore stones'
    // feet in the band surface - 8 cm .. + 2 cm); the surface here is the caller's (else the garden ground)
    const gy = surface ? surface(jx, jz) : WGH ? WGH(jx, jz) : 1e9;
    const wet = gy < WY + 0.02;
    if (wet && (gy < WY - 0.08 || c.nat > 0.5 || r() > 0.45 * density)) continue;
    const foot = c.nat < 0.35 ? (1 - c.nat / 0.35) ** 2 : 0, up = Math.max(c.side, 0), dn = Math.max(-c.side, 0);
    const clump = 0.5 + 0.5 * noise.noise2(jx * 3.1 + seed, jz * 3.1 - seed);   // loose material gathers in drifts, not evenly
    const p = (0.035 + 0.5 * foot) * (0.4 + 1.2 * clump) * density;
    if (r() > p) continue;
    const u = r(), pLit = lit.length ? 0.03 + 0.17 * up * foot : 0, pClod = 0.1 + 0.3 * up * foot;   // leaves: few, at uphill feet
    let kind = wet ? 'pebble' : u < pLit ? 'leaf' : u < pLit + pClod ? 'clod' : 'pebble';
    const cls = r(), buried = r() < 0.6;
    let size;
    if (wet) size = 0.01 + 0.015 * r();   // SHORE COBBLE 2-5.5 cm across: kind 'pebble' + shore: true (parity's composer needs nothing new)
    else if (kind === 'pebble') size = cls < 0.62 ? 0.003 + 0.005 * r() : cls < 0.92 ? 0.01 + 0.015 * r() : 0.03 + 0.03 * r() * (0.6 + 0.6 * (foot + dn));
    else if (kind === 'clod') size = 0.008 + 0.022 * r();
    else size = r();   // leaf: scaled below from its own length
    const pc = kind === 'pebble' ? (cls < 0.62 && !wet ? [0, 3] : [8, 11]) : null;   // grit d1 (3-8 mm), everything else the rounded d3 ones
    const t = kind === 'pebble' ? pc[0] + Math.floor(r() * (pc[1] - pc[0])) : kind === 'clod' ? Math.floor(r() * T.clodS.length) : Math.floor(r() * lit.length);
    if (kind === 'leaf') size = leafScale(L1[t].L, size);
    const sy = size;
    // EMBED = the share of the piece's own height that is in the soil (perched .10-.25, buried .45-.70; clods a little deeper)
    const embed = kind === 'leaf' ? 0.25 + 0.15 * r() : wet ? 0.3 + 0.3 * r() : kind === 'clod' ? 0.5 + 0.2 * r() : 0.6 + 0.2 * r();   // planner: pebbles 60-80 % buried
    let col = null;
    if (wet) { const v = 0.15 + 0.1 * r(), a = r(); col = [v * (0.94 - 0.05 * a), v * (1.0 + 0.04 * a), v * (0.92 - 0.04 * a)]; }   // washed, a little algae-green
    else if (kind === 'pebble') { const v = 0.11 + 0.14 * r(), w = r(), d = 0.3 + 0.2 * r(); col = [v * (1.02 + 0.08 * w), v, v * (0.95 - 0.08 * w)].map((c, i) => c + ([0.3, 0.25, 0.19][i] - c) * d); }   // dusted with soil
    else if (kind === 'clod') { const v = 0.42 + 0.14 * r(); col = [v, v * 0.92, v * 0.84]; }
    const dark = kind === 'leaf' ? +(0.5 + 0.2 * r()).toFixed(3) : undefined;   // a leaf lying in the soil at a foot is damp, part rotted
    // the template's own vertical extent (unit space): the ORIGIN goes where the piece's LOWEST point sits embed x height below the surface
    const bb = bboxY(kind === 'pebble' ? T.pebble[t] : kind === 'clod' ? T.clodS[t] : lit[t]);
    const H = (bb[1] - bb[0]) * sy, lift = -bb[0] * sy;                          // height (m); origin above the lowest point
    const sink = embed * H - lift;                                             // origin depth below the surface (m; negative = above)
    const o = { kind, t, x: jx, z: jz, yaw: r() * Math.PI * 2, scale: kind === 'leaf' ? [size, size, size] : [size * (0.85 + 0.3 * r()), size, size * (0.85 + 0.3 * r())], sink, color: col, buried: kind === 'leaf' ? false : buried || kind === 'pebble',
      embed: +embed.toFixed(3), height: +H.toFixed(4), buriedFrac: +embed.toFixed(3) };
    if (wet) o.shore = true;
    if (dark !== undefined) o.dark = dark;   // albedo multiplier for the leaf (the litter material has no per-instance colour)
    if (surface) {
      const e = 0.004, h = surface(jx, jz), hx = surface(jx + e, jz) - surface(jx - e, jz), hz = surface(jx, jz + e) - surface(jx, jz - e);
      const nx = -hx / (2 * e), nz = -hz / (2 * e), l = Math.hypot(nx, 1, nz);
      o.y = h - sink; o.n = [nx / l, 1 / l, nz / l];                              // y = the template ORIGIN (place it there)
    }
    out.push(o);
  }
  const counts = out.reduce((a, o) => { a[o.kind] = (a[o.kind] || 0) + 1; return a; }, {});
  let verts = 0; for (const o of out) verts += (o.kind === 'pebble' ? T.pebble[o.t] : o.kind === 'clod' ? T.clodS[o.t] : lit[o.t]).attributes.position.count;
  return { templates: { pebble: T.pebble, clod: T.clodS, leaf: lit }, instances: out, stats: { ...counts, verts, area: +((rect.x1 - rect.x0) * (rect.z1 - rect.z0)).toFixed(2) } };
}

const GP = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
const gnum = (k, d) => { const v = Number(GP.get(k)); return GP.has(k) && Number.isFinite(v) ? v : d; };
function liveMicroRect(ctx, CONTACT, root, rect, mats, lt) {
  const key = [rect.x0, rect.z0, rect.x1, rect.z1].map((v) => (+v).toFixed(3)).join(',');
  for (const o of [...root.children]) if (o.userData.ctLiveRect === key) { root.remove(o); o.traverse((m) => { if (m.isMesh) m.geometry.dispose(); }); }
  // the field scatter inside the rect goes (zero-scale instances)
  const Z = new THREE.Matrix4().makeScale(0, 0, 0);
  for (const im of root.children) {
    const xz = im.userData.ctXZ; if (!im.isInstancedMesh || !xz) continue;
    let n = 0; for (let i = 0; i < im.count; i++) { const x = xz[i * 2], z = xz[i * 2 + 1]; if (x >= rect.x0 && x < rect.x1 && z >= rect.z0 && z < rect.z1) { im.setMatrixAt(i, Z); n++; } }
    if (n) { im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); }
  }
  if (GP.get('gtpebbles') === '0') return { live: 0, off: 'gtpebbles=0' };
  const density = Math.max(0, gnum('gtdensity', 1)), seed = Math.round(gnum('gtseed', 7));
  if (!(density > 0)) return { live: 0 };
  const heightAt = ctx.registry?.terrain?.heightAt || ctx.layout.groundHeight;
  const mp = microPatch(rect, { CONTACT, litterTpl: lt, seed, density, surface: heightAt });
  const grp = new THREE.Group(); grp.name = 'contact_micro_v1'; grp.userData.ctLiveRect = key; grp.userData.ctLiveTwin = true;
  const groups = new Map();
  for (const o of mp.instances) { const k = o.kind + ':' + o.t; let a = groups.get(k); if (!a) groups.set(k, a = []); a.push(o); }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), nn = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  let n = 0;
  for (const [k, list] of groups) {
    const kind = k.split(':')[0], t = +k.split(':')[1], src = mp.templates[kind][t], mat = kind === 'leaf' ? lt?.material : mats.taihu;
    if (!src || !mat) continue;
    const geo = src.clone(), im = new THREE.InstancedMesh(geo, mat, list.length), cc = kind === 'leaf' ? null : new Float32Array(list.length * 3);
    list.forEach((o, i) => {
      nn.set(o.n[0], o.n[1], o.n[2]).normalize();
      q.setFromUnitVectors(UP, nn); qy.setFromAxisAngle(UP, o.yaw); q.multiply(qy);
      p.set(o.x, o.y, o.z); s.set(o.scale[0], o.scale[1], o.scale[2]);
      m4.compose(p, q, s); im.setMatrixAt(i, m4);
      if (cc && o.color) cc.set(o.color, i * 3);
    });
    if (cc) geo.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
    im.instanceMatrix.needsUpdate = true; im.computeBoundingBox(); im.computeBoundingSphere();
    im.name = 'contact_micro_v1_' + kind + '_' + t;
    im.userData.ctLiveTwin = true;     // parity: gtarget's copies are the PT version - skip these in the capture
    im.userData.pmNoJunction = true;
    if (kind === 'leaf') prepMesh(ctx, im, { castShadow: false, pointShadow: false, reflect: false, prepass: true });
    else ctx.tag?.(im, { noCastShadow: true, noPointShadow: true, noRainOcc: true });
    grp.add(im); n += list.length;
  }
  root.add(grp);
  const st = { live: n, rect: key, seed, density, ...mp.stats };
  console.log('[contact] micro v1 ' + JSON.stringify(st));
  return st;
}

/** build once; returns stats (also console '[contact] micro') */
export async function buildMicro(ctx, CONTACT, yieldNow = () => Promise.resolve()) {
  const t0 = performance.now(), { layout } = ctx;
  const mats = ctx.registry?.ctMats, heightAt = ctx.registry?.terrain?.heightAt || layout.groundHeight;
  if (!mats?.taihu || !CONTACT.ready) { console.warn('[contact] micro skipped', { mats: !!mats?.taihu, field: CONTACT.ready }); return null; }
  const pm = ctx.registry?.ctPocket || null, pdist = pathDistFn(layout);
  // matint's litter templates: ctx.registry.litterTpl = { kinds: [..], variants(k), geo(k, i) (built on demand), material }
  // (plants/ground.js); the material is matint's and stays read-only here
  const lt = ctx.registry?.litterTpl;
  const L1 = lt && lt.material ? litterSingles(lt) : [];   // single leaves (a template is a whole 30-40 cm drift)
  const litter = L1.length ? { geos: L1.map((o) => o.geo), L: L1.map((o) => o.L), material: lt.material } : null;
  const r = rng(9137), STEP = 0.06;
  const e = 0.05, slopeN = (x, z, out) => out.set(-(heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e), 1, -(heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e)).normalize();
  // half widths for "on the path" vs "path edge"
  const cand = [];
  const B = CONTACT.bounds, x0 = B.x, z0 = B.y, x1 = x0 + 1 / B.z, z1 = z0 + 1 / B.w;
  let nCells = 0, row = 0;
  for (let z = z0 + STEP / 2; z < z1; z += STEP) {
    for (let x = x0 + STEP / 2; x < x1; x += STEP) {
      nCells++;
      const jx = x + (r() - 0.5) * STEP, jz = z + (r() - 0.5) * STEP;
      const c = CONTACT.at(jx, jz);
      if (c.built < 0.04) continue;                                     // on / against paving, steps, kerbs, walls: never
      if (layout.isInPond && layout.isInPond(jx, jz)) continue;
      const dp = pdist(jx, jz);                                          // 0 = on a path (inside its half width)
      const foot = c.nat > 0.005 && c.nat < 0.35 ? (1 - c.nat / 0.35) ** 2 : 0;
      const edge = dp > 0.0 && dp < 0.35 ? (1 - dp / 0.35) : 0;
      if (dp <= 0) continue;                                             // on the path itself
      if (foot <= 0 && edge <= 0) continue;
      if (pm) { const q = pm.at(jx, jz); if (q.w > 0.3 || q.d === 0) continue; }   // pockets carry their own debris; d 0 = inside a stone
      const p = (0.34 * foot + 0.12 * edge) * MQ[0];
      if (r() > p) continue;
      // what: uphill side of a stone / trunk traps leaves and humus, the downhill side is washed (pebbles); path edges: both
      const up = Math.max(c.side, 0), dn = Math.max(-c.side, 0), u = r();
      const pLit = litter ? (0.18 + 0.45 * up * foot + 0.25 * edge) * MQ[2] : 0;
      const pClod = 0.12 + 0.3 * up * foot;
      let kind;
      if (u < pLit) kind = 'litter'; else if (u < pLit + pClod) kind = 'clod'; else kind = 'pebble';
      if (kind === 'pebble' && r() > MQ[1] * (0.7 + 0.6 * dn + 0.3 * edge)) continue;
      cand.push({ x: jx, z: jz, kind, dp, key: dp - 1.5 * foot, foot, edge, nat: c.nat });
    }
    if ((++row & 31) === 0) await yieldNow();
  }
  await yieldNow();
  // templates and vertex costs
  const PEB = [pebbleGeometry(101, 1), pebbleGeometry(102, 1), pebbleGeometry(103, 1), pebbleGeometry(104, 2), pebbleGeometry(105, 1), pebbleGeometry(106, 2)];
  const CLOD = [clodGeometry(201), clodGeometry(202)];
  const LIT = litter ? litter.geos : [];
  const cvP = PEB.map((g) => g.attributes.position.count), cvC = CLOD.map((g) => g.attributes.position.count), cvL = LIT.map((g) => g.attributes.position.count);
  for (const o of cand) {
    if (o.kind === 'pebble') { o.t = Math.floor(r() * PEB.length); o.cv = cvP[o.t]; }
    else if (o.kind === 'clod') { o.t = Math.floor(r() * CLOD.length); o.cv = cvC[o.t]; }
    else { o.t = Math.floor(r() * LIT.length); o.cv = cvL[o.t]; }
  }
  const cap = capByDistance(cand, MQ[3] * 1000, r);
  const groups = new Map();   // key 'P3' -> list
  for (const o of cap.kept) { const k = o.kind[0] + o.t; let a = groups.get(k); if (!a) groups.set(k, a = []); a.push(o); }
  const root = new THREE.Group(); root.name = 'contact_micro';
  (ctx.scene.getObjectByName('rockery') || ctx.scene).add(root);
  ctx.tag?.(root, { noRainOcc: true });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), n = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
  let verts = 0; const counts = { pebble: 0, clod: 0, litter: 0 };
  for (const [k, list] of groups) {
    const kind = k[0] === 'p' ? 'pebble' : k[0] === 'c' ? 'clod' : 'litter', t = +k.slice(1);
    const geo = kind === 'pebble' ? PEB[t] : kind === 'clod' ? CLOD[t] : LIT[t];
    const mat = kind === 'litter' ? litter.material : mats.taihu;
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    const cc = kind === 'litter' ? null : new Float32Array(list.length * 3);
    list.forEach((o, i) => {
      const g = heightAt(o.x, o.z); slopeN(o.x, o.z, n);
      const size = kind === 'pebble' ? 0.01 + 0.045 * Math.pow(r(), 2.2) * (0.6 + 0.6 * o.foot + 0.3 * o.edge) : kind === 'clod' ? 0.012 + 0.025 * r() : leafScale(litter.L[t], r());
      const sink = kind === 'litter' ? -0.003 : size * (0.3 + 0.3 * r()) * (kind === 'pebble' ? 0.6 : 0.5);   // partly buried
      q.setFromUnitVectors(UP, n); qy.setFromAxisAngle(UP, r() * Math.PI * 2); q.multiply(qy);
      p.set(o.x, g - sink, o.z);
      if (kind === 'litter') s.setScalar(size); else s.set(size * (0.85 + 0.3 * r()), size, size * (0.85 + 0.3 * r()));
      m4.compose(p, q, s); im.setMatrixAt(i, m4);
      if (cc) {
        if (kind === 'pebble') { const v = 0.12 + 0.12 * r(), w = r(); col.setRGB(v * (1.02 + 0.08 * w), v, v * (0.95 - 0.08 * w)); }   // grey to warm grey
        else { const v = 0.45 + 0.12 * r(); col.setRGB(v, v * 0.92, v * 0.84); }                                                   // damp humus
        cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b;
      }
      counts[kind]++;
    });
    if (cc) geo.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
    im.instanceMatrix.needsUpdate = true; im.computeBoundingBox(); im.computeBoundingSphere();
    im.name = 'contact_micro_' + k;
    im.userData.pmGroundRest = true;   // parity: re-seated on the PT displaced ground (V3)
    im.userData.pmNoJunction = true;   // parity: loose pieces never take the PT per-hit junction (mats.taihu carries pmJunction)
    im.userData.ctXZ = Float32Array.from(list.flatMap((o) => [o.x, o.z]));   // V1 rects take these out (liveRect below)
    if (kind === 'litter') prepMesh(ctx, im, { castShadow: false, pointShadow: false, reflect: false, prepass: true });   // as the ground cover's litter
    else ctx.tag?.(im, { noCastShadow: true, noPointShadow: true, noRainOcc: true });
    root.add(im); verts += geo.attributes.position.count * list.length;
  }
  CONTACT.setters.push((o) => { if ('micro' in o) root.visible = !!+o.micro; return { micro: root.visible }; });
  // V1 rects (parity 11-10: live and PT must show the SAME loose pieces): CONTACT.refine(rect) -> inside the rect the field scatter is
  // taken out and microPatch's pieces (the same call gtarget makes: seed / density from ?gtseed / ?gtdensity, none on ?gtpebbles=0)
  // are instanced on the RT terrain. PT keeps gtarget's own copies on the displaced surface: these meshes carry ctLiveTwin.
  const liveRect = (rect) => liveMicroRect(ctx, CONTACT, root, rect, mats, lt);
  CONTACT._microRefine = liveRect;
  for (const q of CONTACT.fines || []) liveRect(q.rect);   // windows refined before this build finished
  const stats = { cells: nCells, cand: cand.length, ...counts, capDropped: cap.dropped, budget: MQ[3] * 1000, verts, litter: !!litter, ms: Math.round(performance.now() - t0) };
  console.log('[contact] micro ' + JSON.stringify(stats));
  return stats;
}
