// photomode/refine.js — r7 (r7_s1_pt_surf, P6 moon-gate wall finding): height-sliced capture geometry for walls.
// =============================================================================================================
//  The material library's ground-referenced weathering (materials/patch.js ALGAE, cache-key flag 'A': rising damp,
//  green-black algae band, splash grime, efflorescence by WORLD height above userData.groundY; run-off streaks and the
//  grimy lip below userData.streakTop) is computed per PIXEL from the world height. The tracer gets it from the
//  per-VERTEX capture (capture.js), and the garden walls are triangulated polygons whose triangles span the whole
//  plaster face, from the plinth (y ~0.45 m: inside the algae / damp band) to the coping (inside the grimy lip): the dark
//  green-grey vertex values were interpolated over the whole wall -> the cool grey-green, featureless PT wall with dark
//  diagonal lines along the triangle edges (moon gate 32.175 s, westCourt), RT cream with stains.
//  For the build only (like diet.js subsets: swapped in, restored after), meshes with such materials get a temporary
//  copy of their geometry sliced by horizontal world planes every DY metres (shared edge points computed once from
//  the edge's ordered end points: the sliced surface is watertight), so the capture samples the height profile.
//  Flat (horizontal) triangles cross no plane and stay as they are. ?pmslice=0 = off; ?pmslice=<dy> sets DY (m).
import * as THREE from 'three';
import { markTemporary } from './capture.js';
import { dpParam, studyCamProtect } from './ptshader.js';

const DY = 0.12, MAX_ADD = 1.5e6;
const libFlags = (m) => { let k = ''; try { k = m.customProgramCacheKey ? String(m.customProgramCacheKey()) : ''; } catch { k = ''; } const mm = k.match(/ml2?:([A-Z]+)/); return mm ? mm[1] : ''; };

/** candidate: visible plain mesh, one library material with the ALGAE weathering (flag 'A') */
function wants(o) {
  if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.isBatchedMesh || o.isPoints) return false;
  const m = o.material;
  if (!m || Array.isArray(m) || !m.isMeshStandardMaterial || m.alphaTest > 0 || m.transparent) return false;
  const f = libFlags(m);
  return f.includes('A') && !f.includes('T');   // not the triplanar rocks (dense meshes, procedural albedo)
}

/** slice geometry g (world matrix M) by planes y = k * dy; returns a new BufferGeometry or null (nothing to slice) */
export function sliceGeometry(g, M, dy) {
  const pos = g.attributes.position, n = pos.count;
  const e = M.elements;
  const wy = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i); wy[i] = e[1] * x + e[5] * y + e[9] * z + e[13]; }
  const idx = g.index ? g.index.array : null, triN = (idx ? idx.length : n) / 3;
  const names = Object.keys(g.attributes);
  const A = names.map((k) => g.attributes[k]);
  const W = A.map((a) => a.itemSize);
  // output vertices: originals first (same order), then edge-plane points
  const out = names.map((_, j) => []);
  for (let i = 0; i < n; i++) for (let j = 0; j < A.length; j++) { const a = A[j]; for (let c = 0; c < W[j]; c++) out[j].push(a.getComponent(i, c)); }
  let nv = n;
  const cut = new Map();
  const edgePoint = (i, j, y) => {
    const lo = Math.min(i, j), hi = Math.max(i, j), key = lo * 4294967296 + hi * 4096 + Math.round(y / dy) % 4096;
    let v = cut.get(key);
    if (v !== undefined) return v;
    const t = (y - wy[lo]) / (wy[hi] - wy[lo]);
    for (let q = 0; q < A.length; q++) {
      const a = A[q], w = W[q];
      const vals = [];
      for (let c = 0; c < w; c++) { const x0 = a.getComponent(lo, c), x1 = a.getComponent(hi, c); vals.push(x0 + (x1 - x0) * t); }
      if (names[q] === 'normal' || (names[q] === 'tangent' && w >= 3)) { const l = Math.hypot(vals[0], vals[1], vals[2]) || 1; vals[0] /= l; vals[1] /= l; vals[2] /= l; }
      if (names[q] === 'tangent' && w === 4) vals[3] = a.getComponent(lo, 3);
      out[q].push(...vals);
    }
    v = nv++; cut.set(key, v);
    return v;
  };
  const tris = [];
  let sliced = 0;
  // polygon vertex: { v (output index), y }
  for (let t = 0; t < triN; t++) {
    const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const y0 = Math.min(wy[a], wy[b], wy[c]), y1 = Math.max(wy[a], wy[b], wy[c]);
    const k0 = Math.floor(y0 / dy) + 1, k1 = Math.ceil(y1 / dy) - 1;    // planes strictly inside (y0, y1)
    if (k1 < k0 || y1 - y0 < dy * 0.5) { tris.push(a, b, c); continue; }
    sliced++;
    // band by band: clip the triangle (as a polygon of ORIGINAL edges) to [yl, yh]
    const corner = [a, b, c];
    for (let k = k0 - 1; k <= k1; k++) {
      const yl = k === k0 - 1 ? -Infinity : k * dy, yh = k === k1 ? Infinity : (k + 1) * dy;
      const poly = [];
      for (let s = 0; s < 3; s++) {
        const p = corner[s], q = corner[(s + 1) % 3], yp = wy[p], yq = wy[q];
        const inP = yp >= yl && yp <= yh;
        if (inP) poly.push(p);
        // crossings of this edge with the band's planes, in order from p to q
        const xs = [];
        for (const yy of [yl, yh]) {
          if (!Number.isFinite(yy)) continue;
          if ((yp < yy && yq > yy) || (yp > yy && yq < yy)) xs.push([(yy - yp) / (yq - yp), yy]);
        }
        xs.sort((u, w) => u[0] - w[0]);
        for (const [, yy] of xs) poly.push(edgePoint(p, q, yy));
      }
      // dedupe consecutive repeats
      const P = poly.filter((v, i) => v !== poly[(i + poly.length - 1) % poly.length]);
      for (let i = 1; i + 1 < P.length; i++) tris.push(P[0], P[i], P[i + 1]);
    }
  }
  if (!sliced) return null;
  const sub = new THREE.BufferGeometry();
  names.forEach((k, j) => sub.setAttribute(k, new THREE.BufferAttribute(new Float32Array(out[j]), W[j])));
  sub.setIndex(new THREE.BufferAttribute(nv > 65535 ? new Uint32Array(tris) : new Uint16Array(tris), 1));
  if (g.groups.length === 1) sub.addGroup(0, tris.length, g.groups[0].materialIndex || 0);
  sub.userData = g.userData; sub.name = (g.name || '') + '_slice';
  sub.computeBoundingSphere(); sub.computeBoundingBox();
  sub.userData = { ...g.userData, pmSliced: { added: nv - n, slicedTris: sliced } };
  return markTemporary(sub);
}

// ------------------------------------------------------------------------------------------------ r7 s2 camera-local refine
// r7 s2 (r7_s2_pt_surf W5b / W10, scout G-pave-5 / G-stair-1, critic W10): the per-vertex capture samples the live per-pixel
// shading only at the mesh's vertices. Paving / step tops are a rim ring + a centre fan (terrain/geom.js): the tread / slab
// corners carry the joint moss / soil / edge grime of the live stone shader, interpolated over the whole top (brown 'mud'
// treads on the hill, radial star streaks on the slab tops); tree trunks (tree_bark: world-space triplanar moss / lichen /
// stemflow noise, 5-50 cm features) are sampled every 10-30 cm (smooth sage plates). For the build only, triangles of such
// meshes that are IN the picture and near the camera are split into an n x n barycentric grid (edge points shared, so the
// surface stays watertight) with a target edge of clamp(kD x distance, Lmin, Lmax): the capture then samples the live
// shading every few cm where the picture can resolve it. Restored after the build like the slices. ?pmrefnear=0 = off;
// ?pmrefnear=<kD>. Moss carpet triangles join only while the tracer has no per-hit moss test (materials.js mossHit).
const NEAR = { R: 16, kD: 0.012, Lmin: 0.03, Lmax: 0.3, nMax: 8, MAX: 900000, widen: 1.12 };
// r7 s3 deperf ?pmdpstone=1 (client 11-04 on inv3_kerb: 'why does PT lack the wet marks here'): the paving / kerb / step tops near the
// camera are refined FINER (target edge clamp(kD x d, Lmin, Lmax), up to nMax splits per triangle: ~1.2 cm at 2 m, 3 cm at 5 m), so the
// capture samples the stone shader per pixel-ish - stone.js wet joint line / dished film / settled pool, the joint grime and the moss
// creeping from the joints, the band-edge soil, the library's wet film patches (settle / wv noise) - where RT has them. It implies the
// paving refine that stage 2 shipped OFF (fix1: the captured library litter became ghost leaves); with ?pmdpcap the capture carries no
// litter (GRIME zeroed) and ?pmdplitter draws the leaves per hit, so it needs pmdpcap on. ?pmdpstone=<kD> sets kD. Desk-room cameras: off.
// R 40 / Lmax .25 (not the bark's 16 / .3 cut): the target edge grows with distance out to where a slab is a few px, so there is no
// ring where the mid-distance paving switches from sampled to smeared (planner d4 guard b)
const NEAR_STONE = { kD: 0.006, Lmin: 0.012, Lmax: 0.25, nMax: 24, R: 40 };
// r7 s3 deperf (d4 S1 2026-11-04): ?pmdpstone's own refine room, pave only, used first (the in-picture wall slicer takes ~all of
// the shared room at the paving poses: s4_kerb sliceV 1.496 M of 1.5 M -> stone 3.7 k vertices). Before the diet's unit walk like
// the rest of the refine (the diet drops the least visible units for it; no post-diet growth). ?pmdpstoneroom=<V>, 0 = shared only.
const STONE_ROOM = 6e5, STONE_ROOM_MAX = 1.2e6;
function stoneRoomOf(params) { const v = parseFloat(params?.get?.('pmdpstoneroom') ?? ''); return Number.isFinite(v) ? Math.max(0, Math.min(STONE_ROOM_MAX, v)) : STONE_ROOM; }
let NEAR_PAVE = true;   // r7 s2 fix1: ?pmrefpave=0 = no camera-local refine of paving / step tops (bark only) - A/B of the g_slabPath ghost leaves
function nearKind(o, mossToo) {
  if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.isBatchedMesh || o.isPoints) return null;
  const m = o.material;
  if (!m || Array.isArray(m) || !m.isMeshStandardMaterial || m.transparent || !o.geometry?.attributes?.position) return null;
  const n = m.name || '';
  // r7 s2 a2 (22:10Z): every terrain stone / step / paving material (the stair treads are 'terrain_step'), not only mapped ones;
  // never the baked ground, litter, lantern or bake tiles
  if (NEAR_PAVE && /^terrain_/.test(n) && !/^terrain_(ground|leaves|lantern|tile|fine|near|far)/.test(n) && !(m.alphaTest > 0)) return 'pave';
  if (/^tree_bark/.test(n) && !/background/.test(n) && !(m.alphaTest > 0)) return 'bark';
  if (mossToo && n === 'moss' && o.geometry.attributes.mossA) return 'moss';
  return null;
}
const _v0 = new THREE.Vector3(), _sph = new THREE.Sphere();
/** n x n split of the near, in-picture triangles of g (world matrix M); returns a new BufferGeometry or null */
export function refineNearGeometry(g, M, cams, frusta, o, budget) {
  const pos = g.attributes.position, n0 = pos.count;
  if (g.groups.length > 1) return null;
  const e = M.elements, sc = Math.cbrt(Math.abs(M.determinant())) || 1;
  const W3 = new Float32Array(n0 * 3);
  for (let i = 0; i < n0; i++) { const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i); W3[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12]; W3[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; W3[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]; }
  const cps = cams.map((c) => c.getWorldPosition(new THREE.Vector3()));
  const idx = g.index ? g.index.array : null, triN = (idx ? idx.length : n0) / 3;
  const d2 = (i, j) => (W3[i * 3] - W3[j * 3]) ** 2 + (W3[i * 3 + 1] - W3[j * 3 + 1]) ** 2 + (W3[i * 3 + 2] - W3[j * 3 + 2]) ** 2;
  // plan: per triangle split count (nearest first so the budget goes to what the picture shows largest)
  const plan = [];
  for (let t = 0; t < triN; t++) {
    const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const cx = (W3[a * 3] + W3[b * 3] + W3[c * 3]) / 3, cy = (W3[a * 3 + 1] + W3[b * 3 + 1] + W3[c * 3 + 1]) / 3, cz = (W3[a * 3 + 2] + W3[b * 3 + 2] + W3[c * 3 + 2]) / 3;
    const emax = Math.sqrt(Math.max(d2(a, b), d2(b, c), d2(c, a)));
    let dist = 1e9; for (const cp of cps) dist = Math.min(dist, Math.hypot(cx - cp.x, cy - cp.y, cz - cp.z));
    if (dist - emax > o.R) continue;
    const Lt = Math.min(o.Lmax, Math.max(o.Lmin, o.kD * dist));
    const n = Math.min(o.nMax, Math.ceil(emax / Lt - 1e-6));
    if (n < 2) continue;
    _sph.center.set(cx, cy, cz); _sph.radius = emax;
    if (!frusta.some((f) => f.intersectsSphere(_sph))) continue;
    plan.push([t, n, dist]);
  }
  if (!plan.length) return null;
  plan.sort((p, q) => p[2] - q[2]);
  const names = Object.keys(g.attributes), A = names.map((k) => g.attributes[k]), Wd = A.map((a) => a.itemSize);
  const out = names.map(() => []);
  for (let i = 0; i < n0; i++) for (let j = 0; j < A.length; j++) { const a = A[j]; for (let c = 0; c < Wd[j]; c++) out[j].push(a.getComponent(i, c)); }
  let nv = n0, added = 0, split = 0;
  const vals = (i, j, k, u, v, w) => {         // barycentric blend of vertices i, j, k (weights u, v, w) -> new vertex
    for (let q = 0; q < A.length; q++) {
      const a = A[q], wd = Wd[q], r = [];
      for (let c = 0; c < wd; c++) r.push(a.getComponent(i, c) * u + a.getComponent(j, c) * v + a.getComponent(k, c) * w);
      if (names[q] === 'normal' || (names[q] === 'tangent' && wd >= 3)) { const l = Math.hypot(r[0], r[1], r[2]) || 1; r[0] /= l; r[1] /= l; r[2] /= l; }
      if (names[q] === 'tangent' && wd === 4) r[3] = a.getComponent(i, 3);
      out[q].push(...r);
    }
    return nv++;
  };
  const edgeMap = new Map();
  const edgePt = (p, q, s, n) => {             // point s / n along edge p -> q, computed from the lower index (watertight)
    const lo = Math.min(p, q), hi = Math.max(p, q), k = p === lo ? s : n - s;
    const key = lo + ':' + hi + ':' + n + ':' + k;
    let v = edgeMap.get(key);
    if (v === undefined) { v = vals(lo, hi, hi, 1 - k / n, k / n, 0); edgeMap.set(key, v); }
    return v;
  };
  const keep = new Uint8Array(triN).fill(1);
  const tris = [];
  for (const [t, n] of plan) {
    const add = (n + 1) * (n + 2) / 2 - 3;
    if (added + add > budget) continue;
    const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const v0 = nv;
    // grid point (i, j): weight of b = i / n, c = j / n, a = 1 - (i + j) / n
    const G = [];
    for (let i = 0; i <= n; i++) {
      const row = [];
      for (let j = 0; j <= n - i; j++) {
        let v;
        if (i === 0 && j === 0) v = a; else if (i === n) v = b; else if (j === n) v = c;
        else if (j === 0) v = edgePt(a, b, i, n);
        else if (i === 0) v = edgePt(a, c, j, n);
        else if (i + j === n) v = edgePt(b, c, j, n);
        else v = vals(a, b, c, 1 - (i + j) / n, i / n, j / n);
        row.push(v);
      }
      G.push(row);
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) {
      tris.push(G[i][j], G[i + 1][j], G[i][j + 1]);
      if (j < n - i - 1) tris.push(G[i + 1][j], G[i + 1][j + 1], G[i][j + 1]);
    }
    added += nv - v0; keep[t] = 0; split++;
  }
  if (!split) return null;
  for (let t = 0; t < triN; t++) if (keep[t]) { const a = idx ? idx[t * 3] : t * 3; tris.push(a, idx ? idx[t * 3 + 1] : t * 3 + 1, idx ? idx[t * 3 + 2] : t * 3 + 2); }
  const sub = new THREE.BufferGeometry();
  names.forEach((k, j) => sub.setAttribute(k, new THREE.BufferAttribute(new Float32Array(out[j]), Wd[j], false)));
  sub.setIndex(new THREE.BufferAttribute(nv > 65535 ? new Uint32Array(tris) : new Uint16Array(tris), 1));
  if (g.groups.length === 1) sub.addGroup(0, tris.length, g.groups[0].materialIndex || 0);
  sub.name = (g.name || '') + '_near';
  sub.computeBoundingSphere(); sub.computeBoundingBox();
  sub.userData = { ...g.userData, pmNear: { added: nv - n0, splitTris: split, scale: sc } };
  return markTemporary(sub);
}
async function refineNear(ctx, saved, maybeYield, room, cams0) {
  const p = ctx.params?.get?.('pmrefnear');
  if (p === '0') return { off: true };
  // the picture's cameras: the diet's (5th argument, if the caller passes them: film shot poses) or the live camera (photos)
  const cams = (Array.isArray(cams0) && cams0.length ? cams0 : [ctx.camera]).filter((c) => c?.isPerspectiveCamera).slice(0, 24);
  if (!cams.length) return { noCamera: true };
  const o = { ...NEAR };
  NEAR_PAVE = ctx.params?.get?.('pmrefpave') === '1';   // fix1: default OFF (f1 g_slabPath: the refined paving vertices capture tan leaf-shaped spots = radial ghost leaves; rp0 none)
  const kq = parseFloat(p ?? ''); if (Number.isFinite(kq) && kq > 0.002 && kq < 0.2) o.kD = kq;
  // r7 s3 deperf ?pmdpstone (see NEAR_STONE): finer paving refine, only with the capture's GRIME (litter) neutralised (?pmdpcap)
  const sv = dpParam(ctx.params, 'pmdpstone'), cv = dpParam(ctx.params, 'pmdpcap');
  const stoneOn = !!sv && sv !== '0' && !!cv && cv !== '0' && cv !== 'edge' && ctx.params?.get?.('pmrefpave') !== '0' && !studyCamProtect(ctx.params, cams[0].getWorldPosition(new THREE.Vector3()));
  const oPave = stoneOn ? { ...o, ...NEAR_STONE } : o;
  if (stoneOn) { NEAR_PAVE = true; const ks = parseFloat(sv); if (Number.isFinite(ks) && ks > 0.002 && ks < 0.05 && sv.includes('.')) oPave.kD = ks; }
  const frusta = cams.map((cam) => {
    cam.updateMatrixWorld(true);
    const k = cam.clone(); k.fov = Math.min(170, cam.fov * o.widen); k.updateProjectionMatrix(); k.updateMatrixWorld(true);
    return new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(k.projectionMatrix, k.matrixWorldInverse));
  });
  const cps = cams.map((c) => c.getWorldPosition(new THREE.Vector3()));
  // moss carpet: only while the tracer has no per-hit coverage test (the 13-shell fallback picks one level per triangle)
  let mossHit = false;
  try { const PTS = await import('./ptshader.js'); mossHit = Number(PTS.PM_MOSS_HIT) > 0 && ctx.params?.get?.('pmmosshit') !== '0' && ctx.params?.get?.('pmmossv2') !== '0'; } catch { mossHit = false; }
  const done = new Set(saved.map((s) => s.m));
  const list = [];
  for (const root of ctx.scene.children) {
    if (!root.visible || root.name === 'weather' || root.name === 'matboard' || root === ctx.env?.sky) continue;
    // r7 s2 a2: meshes already height-sliced (the paving / steps carry the library's ground weathering, flag A) are refined ON TOP
    // of their slices (a second undo entry; diet.js restores the refine list in reverse order) - a2 found every paving / step mesh
    // excluded here (tread tops cross no slice plane, so slicing alone never touched them)
    root.traverseVisible((ob) => { const kd = nearKind(ob, !mossHit); if (kd && (kd !== 'moss' || !done.has(ob))) list.push([ob, kd]); });
  }
  const cap = Math.max(0, Math.min(o.MAX, room));
  const sRoom = stoneOn ? stoneRoomOf(ctx.params) : 0;   // pave only, on top of the shared room, used first (0 = the old loop)
  let added = 0, addedS = 0, meshes = 0, skipped = 0;
  const by = {};
  for (const [m, kd] of list) {
    if (maybeYield) await maybeYield();
    const freeS = kd === 'pave' ? Math.max(0, sRoom - addedS) : 0;
    if (added >= cap && freeS <= 0) { skipped++; continue; }
    m.updateMatrixWorld();
    if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
    _sph.copy(m.geometry.boundingSphere).applyMatrix4(m.matrixWorld);
    if (!frusta.some((f) => f.intersectsSphere(_sph)) || Math.min(...cps.map((cp) => _sph.distanceToPoint(cp))) > (kd === 'pave' ? oPave : o).R) continue;
    let sub = null;
    try { sub = refineNearGeometry(m.geometry, m.matrixWorld, cams, frusta, kd === 'pave' ? oPave : o, Math.max(0, cap - added) + freeS); } catch (e) { console.warn('[photomode] refine near', m.name, e); sub = null; }
    if (!sub) continue;
    saved.push({ kind: 'geo', m, geometry: m.geometry, sub });
    { const a = sub.userData.pmNear.added, sa = Math.min(a, freeS); addedS += sa; added += a - sa; }
    m.geometry = sub; meshes++;
    const b = (by[kd] ||= { meshes: 0, addedV: 0, tris: 0, names: [] }); b.meshes++; b.addedV += sub.userData.pmNear.added; b.tris += sub.userData.pmNear.splitTris; if (b.names.length < 6) b.names.push((m.name || '?') + ':' + sub.userData.pmNear.added);
  }
  return { kD: o.kD, stone: stoneOn ? { ...oPave, room: sRoom, roomUsedV: addedS } : null, cams: cams.length, meshes, addedV: added + addedS, sharedV: added, stoneRoomV: addedS, skipped, candidates: list.length, candNames: list.slice(0, 12).map(([ob, kd]) => kd + ':' + (ob.name || '?')), by, mossNear: !mossHit };
}

/**
 * applies the slicing to every candidate mesh (after the diet). saved: diet's undo list ({ kind: 'geo', m, geometry, sub }).
 * returns stats { meshes, addedV, skipped }.
 */
export async function refineWeathered(ctx, saved, maybeYield, room = MAX_ADD, cams = null) {
  // r7 s2 a2 (22:10Z): the scene-wide wall slicing used the WHOLE room (1.5 M of 1.5 M at pondClient / d07 / hill) -> the
  // camera-local refinement got 22 vertices. With the near pass on, the slicer handles in-picture meshes first (nearest first) and
  // leaves NEAR_RES of the room to it; same total room, so the flattened vertex count does not grow. ?pmrefnear=0 = old order / cap.
  const nearOn = ctx.params?.get?.('pmrefnear') !== '0';
  const res = nearOn ? Math.min(NEAR.MAX, Math.round(room * 0.4)) : 0;
  const r = await refineSliced(ctx, saved, maybeYield, room, nearOn ? cams : null, nearOn, res);
  // r7 s2: camera-local refinement of paving / step tops and trunks (see NEAR), after the wall slices, within the same room
  let near = null;
  try { near = await refineNear(ctx, saved, maybeYield, Math.max(0, room - (r.addedV || 0)), cams); } catch (e) { console.warn('[photomode] refine near', e); near = { error: String(e) }; }
  return { ...r, near };
}
async function refineSliced(ctx, saved, maybeYield, room = MAX_ADD, cams0 = null, prio = false, res = 0) {
  const p = ctx.params?.get?.('pmslice');
  if (p === '0') return { off: true };
  const dy = Number.isFinite(parseFloat(p)) && parseFloat(p) > 0.02 ? parseFloat(p) : DY;
  const list = [];
  for (const root of ctx.scene.children) {
    if (!root.visible || root.name === 'weather' || root.name === 'matboard' || root === ctx.env?.sky) continue;
    root.traverseVisible((o) => { if (wants(o)) list.push(o); });
  }
  let inPic = null;   // r7 s2 a2c: in-picture meshes may use the WHOLE room (never less slicing than stage 1); the rest leave res
  if (prio && list.length > 1) {                 // in-picture (widened frustum) first, nearest first; the rest after
    const cams = (Array.isArray(cams0) && cams0.length ? cams0 : [ctx.camera]).filter((c) => c?.isPerspectiveCamera).slice(0, 24);
    if (cams.length) {
      const fr = cams.map((cam) => { cam.updateMatrixWorld(true); const k = cam.clone(); k.fov = Math.min(170, cam.fov * NEAR.widen); k.updateProjectionMatrix(); k.updateMatrixWorld(true); return new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(k.projectionMatrix, k.matrixWorldInverse)); });
      const cps = cams.map((c) => c.getWorldPosition(new THREE.Vector3()));
      const key = new Map();
      for (const m of list) {
        m.updateMatrixWorld(); if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
        _sph.copy(m.geometry.boundingSphere).applyMatrix4(m.matrixWorld);
        key.set(m, (fr.some((f) => f.intersectsSphere(_sph)) ? 0 : 1e6) + Math.min(...cps.map((cp) => Math.max(0, _sph.distanceToPoint(cp)))));
      }
      list.sort((a, b) => key.get(a) - key.get(b));
      inPic = new Set(list.filter((m) => key.get(m) < 1e6));
    }
  }
  let added = 0, meshes = 0, skipped = 0; const skippedN = [];
  const cap = Math.max(0, Math.min(MAX_ADD, room)), capOut = Math.max(0, cap - (prio ? res : 0));
  for (const m of list) {
    if (maybeYield) await maybeYield();
    m.updateMatrixWorld();
    const g = m.geometry;
    if (!g?.attributes?.position || g.attributes.position.count > 400000) { skipped++; continue; }
    let sub = null;
    try { sub = sliceGeometry(g, m.matrixWorld, dy); } catch (e) { console.warn('[photomode] slice', m.name, e); sub = null; }
    if (!sub) continue;
    const a = sub.userData.pmSliced.added;
    if (added + a > (inPic && inPic.has(m) ? cap : capOut)) { sub.dispose(); skipped++; if (skippedN.length < 8) skippedN.push((m.name || '?') + ':' + a + (inPic && inPic.has(m) ? ':in' : '')); continue; }
    saved.push({ kind: 'geo', m, geometry: g, sub });
    m.geometry = sub; added += a; meshes++;
  }
  return { dy, meshes, addedV: added, skipped, skippedN, inPic: inPic ? inPic.size : null, candidates: list.length };
}
