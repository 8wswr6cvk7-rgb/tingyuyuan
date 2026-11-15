// photomode/diet.js — scene "diet" for path tracing (photo and the 视频 「路径追踪」 preset).
// =============================================================================================================
//  r5: runs AFTER foliage.js (trees already reduced to what the live view shows) and keeps the scene within the
//  measured limits: ~39 M flattened vertices fit the tracer's packed attribute texture (one GL resource <= ~1.25 GB
//  on ANGLE / D3D11), ArrayBuffers < 2 GiB each and ~13 GiB per page. Default budget 36 M vertices / 4.5 GB
//  (session.js opt.dietVerts / dietBudget). Applied to every build: under the budget it only drops sub-pixel units.
//    units   every instance of an InstancedMesh (small structural instances — tiles, nails — as one set); every big
//            merged mesh (>= SPLIT vertices, one material) cut into 4 m world-grid chunks of triangles; every other
//            mesh as a whole
//    cost    bytes it adds to the flattened buffers (BV per vertex + BI per index)
//    class   tree (always protected), town (borrowed buildings x 0.3), gc (ground-cover tufts x 0.5:
//            dropped ones are painted into the terrain bake), fol (other foliage x 1), struct (x 2)
//    score   angular size from the nearest camera: radius / max(distance - radius, 0.3), x `outside` (0.08) outside
//            every frustum widened by `widen`; units within `near` (3 m) of a camera are protected
//    keep    protected first, then by weighted score until a budget is spent; units below `minScore` are dropped
//  Applied by compacting the kept instances to the front of every per-instance buffer IN PLACE (same arrays: the
//  GPU buffers keep their size) and lowering mesh.count, swapping chunked meshes to a temporary subset geometry
//  (kept triangles, compacted vertices) and hiding whole meshes. The real-time renderer must not run between
//  applyDiet() and restore() (video: the loop is suspended; photo: the session suspends it for the build).
import * as THREE from 'three';
import { markTemporary } from './capture.js';
import { detailCams, framePx } from './foliage.js';
import { refineWeathered } from './refine.js';
import { tessellateBakeMeshes } from './bake.js';   // r7 s2 fix1: build-only tessellation of oversized terrain bake triangles
const PM_TRACE = typeof location !== 'undefined' && /[?&]pmtrace=1/.test(location.search);   // r6: performance marks 'pm:<step>' for long-task attribution
const pmMark = (l) => { if (PM_TRACE) performance.mark('pm:' + l); };

const _m = new THREE.Matrix4(), _w = new THREE.Matrix4(), _c = new THREE.Vector3(), _s = new THREE.Sphere();
// r5: BV = bytes per flattened vertex in the build (packed attributes 32 + position 12 + material id 2 + capture 16),
// BI per index
const SPLIT = 150000, CELL = 4.0, BV = 62, BI = 4;
// the borrowed town beyond the walls (walls module 'walls_town_*', the trees' background groves)
const TOWN = /town|_background|borrow/i;
const WEIGHT = { struct: 2, tree: 1, fol: 1, gc: 0.5, town: 0.6 };   // r6: town 0.3 -> 0.6 (a town roof in the picture is a few vertices for a large area)
function rootPath(o) { const p = []; for (let x = o; x; x = x.parent) p.push(x.name || ''); return p.join('/'); }

function maxScale(e) {
  const sx = e[0] * e[0] + e[1] * e[1] + e[2] * e[2], sy = e[4] * e[4] + e[5] * e[5] + e[6] * e[6], sz = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
  return Math.sqrt(Math.max(sx, sy, sz));
}
const bytesOf = (g) => BV * g.attributes.position.count + BI * (g.index ? g.index.count : g.attributes.position.count);
const isFoliage = (o) => {
  if (o.userData.foliage) return true;
  const m = Array.isArray(o.material) ? o.material[0] : o.material;
  return !!m && m.alphaTest > 0;
};
const matName = (o) => { const m = Array.isArray(o.material) ? o.material[0] : o.material; return (m && m.name) || ''; };
const skipRoot = (ctx, root) => !root.visible || root.name === 'weather' || root.name === 'matboard' || root === ctx.env.sky;

/** per-instance buffers of an InstancedMesh: [{ array, width (floats per instance), owner }] */
function instanceBuffers(mesh) {
  const out = [], seen = new Set();
  const add = (attr) => {
    if (!attr) return;
    if (attr.isInterleavedBufferAttribute) {
      const d = attr.data;
      if (!d.isInstancedInterleavedBuffer || seen.has(d)) return;
      seen.add(d); out.push({ array: d.array, width: d.stride, owner: d });
    } else if (attr.isInstancedBufferAttribute) {
      if (seen.has(attr)) return;
      seen.add(attr); out.push({ array: attr.array, width: attr.itemSize, owner: attr });
    }
  };
  add(mesh.instanceMatrix); add(mesh.instanceColor);
  for (const a of Object.values(mesh.geometry.attributes)) add(a);
  return out;
}

/** can a big mesh be cut into chunks? (plain attributes, one material range, no morphs) */
function splittable(m) {
  const g = m.geometry;
  if (m.isInstancedMesh || Array.isArray(m.material) || g.morphAttributes && Object.keys(g.morphAttributes).length) return false;
  if (g.groups.length > 1) return false;
  for (const a of Object.values(g.attributes)) if (a.isInterleavedBufferAttribute || a.isInstancedBufferAttribute) return false;
  return g.attributes.position.count >= SPLIT;
}

/** world-grid chunks of a mesh's triangles: [{ tris: Uint32Array (triangle numbers), center, radius }] */
async function chunksOf(m, maybeYield = null) {
  // r6: numeric cell keys + direct array access + yields (string keys per triangle made this a 300-500 ms task for
  // each multi-M-vertex plant mesh)
  const g = m.geometry, P = g.attributes.position, PA = P.array, idx = g.index ? g.index.array : null;
  const total = idx ? g.index.count : P.count;
  const s = Math.max(0, g.drawRange.start | 0), e = Math.min(total, s + (Number.isFinite(g.drawRange.count) ? g.drawRange.count : total));
  const t0 = Math.ceil(s / 3), t1 = Math.floor(e / 3);
  if (!(t1 > t0)) return [];
  const me = m.matrixWorld.elements;
  const cellOf = new Map(), cells = [];
  const cid = new Int32Array(t1 - t0);
  let mn = [], mx = [];   // per cell bounds (flat arrays, grown)
  const cnt = [];
  const wx = (i) => me[0] * PA[i * 3] + me[4] * PA[i * 3 + 1] + me[8] * PA[i * 3 + 2] + me[12];
  const wy = (i) => me[1] * PA[i * 3] + me[5] * PA[i * 3 + 1] + me[9] * PA[i * 3 + 2] + me[13];
  const wz = (i) => me[2] * PA[i * 3] + me[6] * PA[i * 3 + 1] + me[10] * PA[i * 3 + 2] + me[14];
  for (let t = t0; t < t1; t++) {
    const ia = idx ? idx[t * 3] : t * 3, ib = idx ? idx[t * 3 + 1] : t * 3 + 1, ic = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const ax = wx(ia), ay = wy(ia), az = wz(ia), bx = wx(ib), by = wy(ib), bz = wz(ib), cx = wx(ic), cy = wy(ic), cz = wz(ic);
    const key = ((Math.floor((ax + bx + cx) / (3 * CELL)) + 512) * 1024 + (Math.floor((ay + by + cy) / (3 * CELL)) + 512)) * 1024 + (Math.floor((az + bz + cz) / (3 * CELL)) + 512);
    let k = cellOf.get(key);
    if (k === undefined) { k = cells.length; cellOf.set(key, k); cells.push(k); cnt.push(0); mn.push(1e9, 1e9, 1e9); mx.push(-1e9, -1e9, -1e9); }
    cnt[k]++;
    const o = k * 3;
    if (ax < mn[o]) mn[o] = ax; if (bx < mn[o]) mn[o] = bx; if (cx < mn[o]) mn[o] = cx;
    if (ay < mn[o + 1]) mn[o + 1] = ay; if (by < mn[o + 1]) mn[o + 1] = by; if (cy < mn[o + 1]) mn[o + 1] = cy;
    if (az < mn[o + 2]) mn[o + 2] = az; if (bz < mn[o + 2]) mn[o + 2] = bz; if (cz < mn[o + 2]) mn[o + 2] = cz;
    if (ax > mx[o]) mx[o] = ax; if (bx > mx[o]) mx[o] = bx; if (cx > mx[o]) mx[o] = cx;
    if (ay > mx[o + 1]) mx[o + 1] = ay; if (by > mx[o + 1]) mx[o + 1] = by; if (cy > mx[o + 1]) mx[o + 1] = cy;
    if (az > mx[o + 2]) mx[o + 2] = az; if (bz > mx[o + 2]) mx[o + 2] = bz; if (cz > mx[o + 2]) mx[o + 2] = cz;
    cid[t - t0] = k;
    if (maybeYield && (t & 131071) === 0) await maybeYield();
  }
  const lists = cells.map((k) => ({ tris: new Uint32Array(cnt[k]), n: 0, center: new THREE.Vector3((mn[k * 3] + mx[k * 3]) / 2, (mn[k * 3 + 1] + mx[k * 3 + 1]) / 2, (mn[k * 3 + 2] + mx[k * 3 + 2]) / 2),
    radius: 0.5 * Math.hypot(mx[k * 3] - mn[k * 3], mx[k * 3 + 1] - mn[k * 3 + 1], mx[k * 3 + 2] - mn[k * 3 + 2]) }));
  for (let i = 0; i < cid.length; i++) { const L = lists[cid[i]]; L.tris[L.n++] = t0 + i; }
  if (maybeYield) await maybeYield();
  // r5: exact vertices per chunk (a vertex shared by two chunks counts in both: subsetGeometry duplicates it)
  const mark = new Int32Array(P.count).fill(-1);
  for (let k = 0; k < lists.length; k++) {
    const L = lists[k];
    let n = 0;
    for (let q = 0; q < L.tris.length; q++) { const t = L.tris[q]; for (let j = 0; j < 3; j++) { const vi = idx ? idx[t * 3 + j] : t * 3 + j; if (mark[vi] !== k) { mark[vi] = k; n++; } } }
    L.verts = n;
    if (maybeYield) await maybeYield();
  }
  return lists;
}

/** stable rank in [0, 1) of an element (its first vertex index) */
const rank01 = (i) => { let x = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) >>> 0; x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35) >>> 0; x ^= x >>> 16; return (x >>> 0) / 4294967296; };
/**
 * r6 element runs: merged foliage geometry (plants' leaves, petals, pinnae, drops) emits every element as its own
 * contiguous run of vertices and triangles; a run ends where a triangle's smallest index exceeds the largest index
 * seen so far (same rule as photomode/foliage.js). Representative element size = median run extent (bbox diagonal)
 * over three sampled sections of the index, cached on the geometry.
 */
function elemSize(g) {
  const ud = g.userData, idx = g.index?.array, P = g.attributes.position.array;
  if (!idx) return 0;
  if (ud._pmElem && ud._pmElem.n === idx.length) return ud._pmElem.size;
  const nTri = idx.length / 3, sizes = [];
  for (const start of [0, Math.floor(nTri / 2), Math.floor(nTri * 0.8)]) {
    let t = start, runs = 0;
    while (t < nTri && runs < 1500) {
      let vmin = Math.min(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]), vmax = Math.max(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]), tt = t + 1;
      while (tt < nTri) { const mn = Math.min(idx[tt * 3], idx[tt * 3 + 1], idx[tt * 3 + 2]); if (mn > vmax) break; if (mn < vmin) vmin = mn; vmax = Math.max(vmax, idx[tt * 3], idx[tt * 3 + 1], idx[tt * 3 + 2]); tt++; }
      if (runs > 0 && vmax - vmin < 4096) {   // (the first run of a section may start mid-element)
        let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
        for (let v = vmin; v <= vmax; v++) { const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
        sizes.push(Math.hypot(x1 - x0, y1 - y0, z1 - z0));
      }
      runs++; t = tt;
    }
  }
  sizes.sort((x, y) => x - y);
  const size = sizes.length ? sizes[sizes.length >> 1] : 0;
  ud._pmElem = { n: idx.length, size };
  return size;
}

/**
 * temporary geometry with only the given triangles (vertices compacted, every attribute kept). r6: thins[i] (list i)
 * in (0, 1): keep the element runs of that list whose stable rank < f, each grown by 1 / sqrt(f) about its centroid
 * (area-compensated sub-pixel thinning, the trees' live rule); async (big plant meshes: several M vertices).
 */
async function subsetGeometry(g, triLists, thins = null, maybeYield = null) {
  const idx = g.index ? g.index.array : null, V = g.attributes.position.count, P = g.attributes.position.array;
  let nt = 0; for (const t of triLists) nt += t.length;
  const remap = new Int32Array(V).fill(-1), order = [];
  const out = new Uint32Array(nt * 3);
  const runOf = thins ? new Int32Array(nt * 3).fill(-1) : null, runs = [];   // per output vertex: thinned run id
  let o = 0;
  const put = (t, rid) => { for (let k = 0; k < 3; k++) { const i = idx ? idx[t * 3 + k] : t * 3 + k; let r = remap[i]; if (r < 0) { r = remap[i] = order.length; order.push(i); if (rid >= 0) runOf[r] = rid; } out[o++] = r; } };
  for (let li = 0; li < triLists.length; li++) {
    const list = triLists[li], f = thins ? thins[li] : 1;
    if (!(f < 1) || !idx) { for (let q = 0; q < list.length; q++) put(list[q], -1); }
    else {
      let q = 0;
      while (q < list.length) {
        const t0 = list[q];
        let vmin = Math.min(idx[t0 * 3], idx[t0 * 3 + 1], idx[t0 * 3 + 2]), vmax = Math.max(idx[t0 * 3], idx[t0 * 3 + 1], idx[t0 * 3 + 2]), qq = q + 1;
        while (qq < list.length) { const t = list[qq]; const mn = Math.min(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]); if (mn > vmax) break; if (mn < vmin) vmin = mn; vmax = Math.max(vmax, idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]); qq++; }
        if (rank01(vmin) < f) {
          let cx = 0, cy = 0, cz = 0, n = 0;
          for (let a = q; a < qq; a++) { const t = list[a]; for (let k = 0; k < 3; k++) { const i = idx[t * 3 + k]; cx += P[i * 3]; cy += P[i * 3 + 1]; cz += P[i * 3 + 2]; n++; } }
          const rid = runs.length; runs.push([1 / Math.sqrt(f), cx / n, cy / n, cz / n]);
          for (let a = q; a < qq; a++) put(list[a], rid);
        }
        q = qq;
      }
    }
    if (maybeYield) await maybeYield();
  }
  const sub = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const w = a.itemSize, src = a.array, dst = new src.constructor(order.length * w);
    for (let n = 0; n < order.length; n++) {
      const s0 = order[n] * w; for (let j = 0; j < w; j++) dst[n * w + j] = src[s0 + j];
      if ((n & 262143) === 0 && maybeYield) await maybeYield();
    }
    if (name === 'position' && runs.length) for (let n = 0; n < order.length; n++) {
      const r = runOf[n]; if (r < 0) continue;
      const R = runs[r]; dst[n * 3] = R[1] + (dst[n * 3] - R[1]) * R[0]; dst[n * 3 + 1] = R[2] + (dst[n * 3 + 1] - R[2]) * R[0]; dst[n * 3 + 2] = R[3] + (dst[n * 3 + 2] - R[3]) * R[0];
    }
    sub.setAttribute(name, new THREE.BufferAttribute(dst, w, a.normalized));
  }
  sub.setIndex(new THREE.BufferAttribute(o < out.length ? out.slice(0, o) : out, 1));
  if (g.groups.length === 1) sub.addGroup(0, o, g.groups[0].materialIndex || 0);
  sub.userData = g.userData; sub.name = g.name + '_diet';
  sub.computeBoundingSphere(); sub.computeBoundingBox();
  return markTemporary(sub);
}

/** estimated flattened bytes of the visible scene (same walk as convert.js collect, without classification) */
export function sceneCost(ctx) {
  let B = 0;
  for (const root of ctx.scene.children) {
    if (skipRoot(ctx, root)) continue;
    root.traverseVisible((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position || o.isPoints) return;
      B += bytesOf(o.geometry) * (o.isInstancedMesh ? o.count : 1);
    });
  }
  return B;
}

/** flattened vertices of the visible scene */
export function sceneVerts(ctx) {
  let V = 0;
  for (const root of ctx.scene.children) {
    if (skipRoot(ctx, root)) continue;
    root.traverseVisible((o) => { if (o.isMesh && o.geometry?.attributes?.position && !o.isPoints) V += o.geometry.attributes.position.count * (o.isInstancedMesh ? o.count : 1); });
  }
  return V;
}

/**
 * cams: THREE.PerspectiveCamera[] (poses the picture is seen from), o: { budget (bytes), maxVerts, widen, outside,
 * minScore, near (m) }
 * returns { restore(), stats, overlay: [{ mesh, idx }] } — overlay: dropped ground-cover instances (painted into the
 * terrain bake by bake.js so the far lawn keeps the grass colour)
 *
 * r6 ORDER (r6_pt_foliage: "leaves are never deleted to fit"): units are kept tier by tier until a budget is spent
 *   tier 0  never dropped: every tree (bark, real-leaf proxies incl. the out-of-frame surround, card crowns, the
 *           background groves — a tree is kept whole), the terrain under the bake, the pond, anything within `near`
 *           (3 m) of a camera
 *   tier 1  the PICTURE: every unit whose bounding sphere meets a picture frustum (photo: its camera; film: the shot's
 *           poses + mid poses widened x1.08, photomode/foliage.js detailCams) and is not sub-pixel — leaves, flowers,
 *           structure, the town — except far ground-cover tufts (angular radius < GC_PIC: those may go to the
 *           terrain bake); plus out-of-frame ENCLOSURE (weighted score >= ENC: the room / roof / wall right behind or
 *           above the camera that shades and bounds the picture)
 *   tier 2  the rest (out of frame, far tufts) by weighted angular size: structure x 2, foliage x 1, ground cover
 *           x 0.5, town x 0.6, x `outside` (0.08) outside every frustum widened x `widen`
 *   Merged foliage (plants' leaf / petal / drop meshes) gets an ELEMENT LOD per chunk first: leaves under P0 px are
 *   thinned with area compensation (the trees' live rule; P0 = 1 px, raised to <= 8 px only while the picture alone
 *   exceeds the budget), sub-pixel drops leave. Tier 1 is then ordered by weighted screen area per vertex, so a
 *   picture that still exceeds the budget loses its densest units per pixel first (stats.picDroppedV, stats.thin).
 */
const GC_PIC = 0.004, ENC = 0.1;
// r7 s2 W9: in-picture tufts down to this angular radius are kept while the budget allows (tier-2 order, above)
const GC_PIC_LO = 0.0025;
// r7 s2 dev gate (same rule as bake.js): stage-2 defaults ship after r7_s2_pt_ground's first A/B; ?pmground=1 / ?pmgcpic=1 on
const GROUND_DEFAULT = true;   // r7 s2: ON since 2026-10-30 23:45Z (?pmground=0 / ?pmgcpic=0 / ?pmcellsplit=0 = stage 1)
function groundOn(ctx, key) {
  const P = ctx.params; if (!P) return GROUND_DEFAULT;
  if (P.has(key)) return P.get(key) !== '0';
  return P.get('pmground') === '1' || (GROUND_DEFAULT && P.get('pmground') !== '0');
}
// r7 s2 W9 (westCourt 'stamped' litter): instanced cards whose atlas cell comes from a per-instance attribute in the vertex
// shader (material.userData.pmInstUV = { attr, scale }: terrain/leaves.js aCell, 16-leaf atlas) are traced with the WHOLE atlas
// on every card (the tracer reads the mesh uv): a 4 x 4 grid of tiny leaves per card. For the build each such mesh is replaced
// by one InstancedMesh per atlas cell with the uv pre-mapped (uv * scale + cell), sharing the other vertex attributes; the
// originals are hidden and come back in restore(). The part meshes are cached per source mesh (same uuids every build: the
// capture keeps one point-cloud wrapper per mesh). ?pmcellsplit=0 = old.
const CELL_PARTS = new WeakMap();
function splitAtlasCells(ctx, undo) {
  const list = [];
  ctx.scene.traverseVisible((m) => { if (m.isInstancedMesh && !Array.isArray(m.material) && m.material?.userData?.pmInstUV && m.count > 0) list.push(m); });
  let parts = 0, inst = 0;
  for (const m of list) {
    const spec = m.material.userData.pmInstUV, g = m.geometry, A = g.attributes[spec.attr], uv = g.attributes.uv;
    if (!A || !uv || A.itemSize < 2 || !m.parent) continue;
    let c = CELL_PARTS.get(m);
    if (!c || c.count !== m.count || c.src !== A.array || c.geo !== g) {
      const w = A.itemSize, groups = new Map();
      for (let i = 0; i < m.count; i++) {
        const k = Math.round(A.array[i * w] * 4096) * 65536 + Math.round(A.array[i * w + 1] * 4096);
        let a = groups.get(k); if (!a) groups.set(k, (a = [])); a.push(i);
      }
      if (groups.size > 64) continue;
      const sc = spec.scale, su = Array.isArray(sc) ? sc[0] : sc, sv = Array.isArray(sc) ? sc[1] : sc;
      const meshes = [];
      for (const idx of groups.values()) {
        const cu = A.array[idx[0] * w], cv = A.array[idx[0] * w + 1];
        const pg = new THREE.BufferGeometry();
        for (const [name, a] of Object.entries(g.attributes)) { if (name !== 'uv' && !a.isInstancedBufferAttribute) pg.setAttribute(name, a); }
        const u2 = new Float32Array(uv.count * 2);
        for (let v = 0; v < uv.count; v++) { u2[v * 2] = uv.getX(v) * su + cu; u2[v * 2 + 1] = uv.getY(v) * sv + cv; }
        pg.setAttribute('uv', new THREE.BufferAttribute(u2, 2));
        if (g.index) pg.setIndex(g.index);
        if (!g.boundingSphere) g.computeBoundingSphere();
        pg.boundingSphere = g.boundingSphere.clone(); if (g.boundingBox) pg.boundingBox = g.boundingBox.clone();
        const pm = new THREE.InstancedMesh(pg, m.material, idx.length);
        const im = m.instanceMatrix.array;
        for (let j = 0; j < idx.length; j++) pm.instanceMatrix.array.set(im.subarray(idx[j] * 16, idx[j] * 16 + 16), j * 16);
        if (m.instanceColor) {
          const ca = new Float32Array(idx.length * 3), src = m.instanceColor.array;
          for (let j = 0; j < idx.length; j++) ca.set(src.subarray(idx[j] * 3, idx[j] * 3 + 3), j * 3);
          pm.instanceColor = new THREE.InstancedBufferAttribute(ca, 3);
        }
        pm.name = m.name + '_cell' + meshes.length;
        pm.userData = { ...m.userData, pmCellOf: m.uuid };
        pm.position.copy(m.position); pm.quaternion.copy(m.quaternion); pm.scale.copy(m.scale);
        pm.matrixAutoUpdate = m.matrixAutoUpdate; pm.matrix.copy(m.matrix);
        pm.frustumCulled = false; pm.castShadow = m.castShadow; pm.receiveShadow = m.receiveShadow; pm.layers.mask = m.layers.mask; pm.renderOrder = m.renderOrder;
        meshes.push(pm);
      }
      c = { meshes, count: m.count, src: A.array, geo: g };
      CELL_PARTS.set(m, c);
    }
    const parent = m.parent;
    for (const pm of c.meshes) parent.add(pm);
    m.visible = false;
    undo.push({ m, parent, meshes: c.meshes });
    parts += c.meshes.length; inst += m.count;
  }
  return { meshes: undo.length, parts, instances: inst };
}
function gcPicOn(ctx) {
  const P = ctx.params; if (!P) return GROUND_DEFAULT;
  if (P.has('pmgcpic')) return P.get('pmgcpic') !== '0';
  return P.get('pmground') === '1' || (GROUND_DEFAULT && P.get('pmground') !== '0');
}
// r6 element LOD of merged foliage (plants' leaf / petal / drop meshes, per 4 m chunk): element size in pixels of the
// picture px = elem / (distance x pxK). Leaves: area-compensated thinning below P0 px (f = (px / P0)^2, >= THIN_MIN; P0
// = 1 always, raised up to P0_MAX only while the picture alone exceeds the budget); drops (no compensation possible)
// leave the picture below CULL_PX.
const P0_BASE = 1, P0_MAX = 8, THIN_MIN = 0.15, CULL_PX = 0.35, DROP = /bead|drop/i, LEAFY = /^(bambooLea|shrub|vines|aquatic$|reeds|banana$)/;   // (culms, stems, moss shells: never thinned)
let CELL_PENDING = null;   // r7 s2: atlas-cell swaps of a build in progress (undone if the diet throws)
function undoCells(list) { for (let i = list.length - 1; i >= 0; i--) { const u = list[i]; for (const pm of u.meshes) u.parent.remove(pm); u.m.visible = true; } list.length = 0; }
export async function applyDiet(ctx, cams, o = {}) {
  try { return await applyDiet0(ctx, cams, o); }
  catch (e) { if (CELL_PENDING) { undoCells(CELL_PENDING); CELL_PENDING = null; } throw e; }
}
async function applyDiet0(ctx, cams, o = {}) {
  const yieldUI = ctx.yield || (() => new Promise((r) => setTimeout(r, 0)));   // r5: no long main-thread task
  let tY = performance.now();
  const maybeYield = async () => { if (performance.now() - tY > 40) { await yieldUI(); tY = performance.now(); } };
  const t0 = performance.now();
  pmMark('diet:start');
  const budget = o.budget ?? 4.5e9, maxVerts = o.maxVerts ?? 36e6, widen = o.widen ?? 1.3, outside = o.outside ?? 0.08, minScore = o.minScore ?? 0.0015;
  const near = o.near ?? 3;
  ctx.scene.updateMatrixWorld(true);
  // r7 (r7_s1_pt_surf, refine.js): walls with height-dependent library weathering get height-sliced capture geometry BEFORE
  // the unit walk, so the budget below accounts for the added vertices (restored after the build, LIFO with the diet's swaps)
  const pre = [];
  let refine = null;
  try { refine = await refineWeathered(ctx, pre, maybeYield); } catch (e) { console.warn('[photomode] refine', e); refine = { error: String(e) }; }
  // r7 s2 fix1 (ground): long earcut triangles of the court mosaic -> grid-clipped for the camera bands (bake.js; same `pre` LIFO)
  let tess = null;
  try { tess = tessellateBakeMeshes(ctx, pre, cams); } catch (e) { console.warn('[photomode] tessellate', e); tess = { error: String(e) }; }
  const cellUndo = [];
  CELL_PENDING = cellUndo;
  let cells = null;
  if (groundOn(ctx, 'pmcellsplit')) { try { cells = splitAtlasCells(ctx, cellUndo); } catch (e) { console.warn('[photomode] atlas cells', e); cells = { error: String(e) }; } }
  ctx.scene.updateMatrixWorld(true);
  const views = cams.map((c) => {
    const k = c.clone(); k.fov = Math.min(170, c.fov * widen); k.updateProjectionMatrix(); k.updateMatrixWorld(true);
    const f = new THREE.Frustum().setFromProjectionMatrix(_m.multiplyMatrices(k.projectionMatrix, k.matrixWorldInverse));
    return { f, p: k.getWorldPosition(new THREE.Vector3()) };
  });
  // r6: the picture's own frusta (the same set as the foliage proxies); metres per pixel per metre of the picture
  // (film: the widened lens x the widened frame height = the real pixel)
  const picCams = detailCams(cams), H = framePx(ctx, o);
  const pic = picCams.cams.map((k) => { k.updateMatrixWorld(true); return new THREE.Frustum().setFromProjectionMatrix(_m.multiplyMatrices(k.projectionMatrix, k.matrixWorldInverse)); });
  const pxK = 2 / (picCams.cams[0].projectionMatrix.elements[5] * H * picCams.widen);
  const camPs = picCams.cams.map((k) => k.getWorldPosition(new THREE.Vector3()));
  const nearestD = (c, r) => { let d = 1e9; for (const p of camPs) d = Math.min(d, c.distanceTo(p)); return Math.max(0.3, d - r); };
  let nearHit = false, inPic = false, raw = 0;
  const score = (center, radius) => {
    let best = 0; nearHit = false; inPic = false; raw = 0;
    _s.center.copy(center); _s.radius = radius;
    for (const v of views) {
      const d0 = center.distanceTo(v.p) - radius;
      if (d0 < near) nearHit = true;
      const d = Math.max(d0, 0.3);
      if (radius / d > raw) raw = radius / d;
      const s = (radius / d) * (v.f.intersectsSphere(_s) ? 1 : outside);
      if (s > best) best = s;
    }
    for (const f of pic) if (f.intersectsSphere(_s)) { inPic = true; break; }
    return best;
  };
  // ---- units
  const units = [];          // { s, tier, pic, cost, cv, rec, i }
  const recs = [];
  const meshes = [];
  for (const root of ctx.scene.children) {
    if (skipRoot(ctx, root)) continue;
    root.traverseVisible((m) => { if (m.isMesh && m.geometry?.attributes?.position && !m.isPoints && !m.isSkinnedMesh && !m.isBatchedMesh) meshes.push([root, m]); });
  }
  // r6 fix1 (verifier V4(4): static black / white single-pixel specks on the PT lotus leaves): water BEADS / pendant drops
  // (plants 'beads', material waterBead: 12x8 / 6x4 spheres, clear coat 1, roughness 0.04, alpha-tested -> flat-shaded in
  // the tracer) trace as faceted mirror balls: each 1-3 px drop is one sky facet (white) or one ground facet (black), the
  // same in every frame. Real time shows them as a soft clear-coat glint that TAA melts into the leaf. Not traced at any
  // size (?pmbeads=1: the r6 rule, culled below CULL_PX only); the trees' leaf_drops already answer { hide: true }.
  const beadsOff = ctx.params?.get?.('pmbeads') !== '1', beadMeshes = [];
  for (const [root, m] of meshes) {
    await maybeYield();
    if (beadsOff && root.name !== 'trees' && isFoliage(m) && DROP.test(matName(m))) { beadMeshes.push(m); continue; }
    {
      const g = m.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      const bs = g.boundingSphere;
      if (!bs || !Number.isFinite(bs.radius)) continue;
      const fol = isFoliage(m), cost = bytesOf(g), cv = g.attributes.position.count;
      // every tree is protected — garden trees, real-leaf proxies, the borrowed background groves: bark and crown are
      // never separated and no crown is ever dropped (r5 coupled decision)
      const tree = root.name === 'trees';
      const town = !tree && TOWN.test(rootPath(m));
      const gc = !tree && m.isInstancedMesh && fol && bs.radius * maxScale(m.matrixWorld.elements) < 0.7 && (root.name === 'plants' || root.name === 'terrain');
      const cls = town ? 'town' : tree ? 'tree' : gc ? 'gc' : fol ? 'fol' : 'struct';
      const W = WEIGHT[cls];
      const fixed = (root.name === 'terrain' && !m.isInstancedMesh && !fol) || (m.material && m.material.name === 'pond-water-body');
      // call right after score(): reads nearHit / inPic / raw
      const tierOf = (sv) => {
        if (fixed || nearHit || cls === 'tree') return 0;
        if (inPic && raw >= minScore && (cls !== 'gc' || raw >= GC_PIC)) return 1;
        if (!inPic && sv >= ENC) return 1;
        return 2;
      };
      // small structural instances (roof tiles, nails, bricks) form one surface: scored as a set, kept or dropped together
      const smallSet = m.isInstancedMesh && m.count > 1 && !fol && bs.radius * maxScale(m.matrixWorld.elements) < 0.6;
      if (smallSet) {
        if (!m.boundingSphere) m.computeBoundingSphere();
        _c.copy(m.boundingSphere.center).applyMatrix4(m.matrixWorld);
        const rec = { kind: 'whole', mesh: m, first: units.length, n: 1, cls };
        recs.push(rec);
        const s = score(_c, m.boundingSphere.radius * maxScale(m.matrixWorld.elements));
        units.push({ s: s * W, tier: tierOf(s * W), pic: inPic, cost: cost * m.count, cv: cv * m.count, rec, i: 0 });
      } else if (m.isInstancedMesh) {          // (count 1 too: the instance matrix places it — the feature stone)
        const rec = { kind: 'inst', mesh: m, first: units.length, n: m.count, cls };
        recs.push(rec);
        const arr = m.instanceMatrix.array;
        for (let i = 0; i < m.count; i++) {
          _m.fromArray(arr, i * 16); _w.multiplyMatrices(m.matrixWorld, _m);
          _c.copy(bs.center).applyMatrix4(_w);
          const s = score(_c, bs.radius * maxScale(_w.elements));
          units.push({ s: s * W, tier: tierOf(s * W), pic: inPic, cost, cv, rec, i, raw, gcp: cls === 'gc' && inPic });
        }
      } else if (splittable(m) && (m.userData._dietChunks = await chunksOf(m, maybeYield)).length > 1) {
        const chunks = m.userData._dietChunks;
        delete m.userData._dietChunks;
        const rec = { kind: 'split', mesh: m, first: units.length, n: chunks.length, chunks, cls };
        recs.push(rec);
        // r6 element LOD (merged foliage only): element size of this mesh, per chunk its pixel size in the picture
        const mn = m.material?.name || '';
        const mode = cls === 'fol' && g.index ? (DROP.test(mn) ? 'cull' : LEAFY.test(mn) ? 'thin' : null) : null;
        const elem = mode ? elemSize(g) : 0;
        chunks.forEach((c, i) => {
          const s = score(c.center, c.radius);
          const u = { s: s * W, tier: tierOf(s * W), pic: inPic, cost: BV * c.verts + BI * 3 * c.tris.length, cv: c.verts, rec, i, f: 1 };
          if (mode && elem > 0) {
            u.mode = mode; u.px = elem / (nearestD(c.center, c.radius) * pxK); u.cv0 = u.cv; u.cost0 = u.cost;
            if (mode === 'cull' && u.px < CULL_PX) { u.f = 0; u.tier = 2; u.s = 0; }
          }
          units.push(u);
        });
      } else {
        _c.copy(bs.center).applyMatrix4(m.matrixWorld);
        const rec = { kind: 'whole', mesh: m, first: units.length, n: 1, cls };
        recs.push(rec);
        const s = score(_c, bs.radius * maxScale(m.matrixWorld.elements));
        units.push({ s: s * W, tier: tierOf(s * W), pic: inPic, cost, cv, rec, i: 0 });
      }
    }
  }
  const total = units.reduce((a, u) => a + u.cost, 0), totalV = units.reduce((a, u) => a + u.cv, 0);
  // ---- r6 element LOD: leaves below P0 px thinned (area-compensated); P0 raised while tiers 0 + 1 exceed the budget
  const thinU = units.filter((u) => u.mode === 'thin');
  const applyP0 = (P0) => { for (const u of thinU) { const f = Math.min(1, Math.max(THIN_MIN, (u.px / P0) ** 2)); u.f = f >= 0.999 ? 1 : f; u.cv = Math.round(u.cv0 * u.f); u.cost = Math.round(u.cost0 * u.f); } };
  const picSum = () => { let v = 0, b = 0; for (const u of units) if (u.tier <= 1) { v += u.cv; b += u.cost; } return { v, b }; };
  let P0 = P0_BASE;
  applyP0(P0);
  let ps = picSum();
  if (ps.v > maxVerts || ps.b > budget) {
    let lo = P0_BASE, hi = P0_MAX;
    applyP0(hi); ps = picSum();
    if (ps.v <= maxVerts && ps.b <= budget) {
      for (let it = 0; it < 12; it++) { const mid = (lo + hi) / 2; applyP0(mid); ps = picSum(); if (ps.v > maxVerts || ps.b > budget) lo = mid; else hi = mid; }
    }
    P0 = hi; applyP0(P0);
  }
  const thinStats = { P0: +P0.toFixed(2), chunks: thinU.filter((u) => u.f < 1).length, savedV: thinU.reduce((a, u) => a + (u.cv0 - u.cv), 0), culledDropV: units.filter((u) => u.mode === 'cull' && u.f === 0).reduce((a, u) => a + u.cv0, 0) };
  // ---- tier by tier within bytes and flattened vertices (the tracer's packed attribute texture: ~39 M vertices per
  // GL resource, see convert.js). Tier 1 (the picture) by weighted screen area per vertex — when the picture alone
  // exceeds the budget, the densest units per pixel (far ground-cover tufts, far dense foliage) give way first and a
  // town roof (a few vertices for a large area) last; tier 0 / 2 by weighted angular size.
  const dens = (u) => (u.s * u.s) / Math.max(1, u.cv);
  // r7 s2 W9 (r7_s2_pt_ground, ?pmgcpic=0 = old): IN-PICTURE ground-cover tufts below GC_PIC (tier 2: may go to the bake) come
  // first in tier 2, before every out-of-picture unit, and are kept down to GC_PIC_LO while the budget has room (the films'
  // beds behind the terrace were dropped for out-of-frame structure: corMaple 71 k / corClip 59 k picture gc vertices)
  const gcFirst = gcPicOn(ctx);
  const t2key = (u) => (gcFirst && u.gcp && u.raw >= GC_PIC_LO ? 0 : 1);
  const order = units.map((_, k) => k).sort((a, b) => (units[a].tier - units[b].tier) || (units[a].tier === 1 ? dens(units[b]) - dens(units[a]) : (t2key(units[a]) - t2key(units[b])) || (units[a].tier === 2 && t2key(units[a]) === 0 ? units[b].raw - units[a].raw : units[b].s - units[a].s)));
  let spent = 0, spentV = 0, protV = 0;
  const tierV = [0, 0, 0], tierKeptV = [0, 0, 0];
  const keep = new Uint8Array(units.length);
  for (const k of order) {
    const u = units[k];
    tierV[u.tier] += u.cv;
    if (u.tier === 0) { keep[k] = 1; spent += u.cost; spentV += u.cv; protV += u.cv; tierKeptV[0] += u.cv; continue; }
    if (u.tier === 2 && u.s < minScore && !(gcFirst && u.gcp && u.raw >= GC_PIC_LO)) continue;
    if (u.f === 0) continue;
    if (spent + u.cost > budget || spentV + u.cv > maxVerts) continue;   // a smaller, less important unit may still fit
    keep[k] = 1; spent += u.cost; spentV += u.cv; tierKeptV[u.tier] += u.cv;
  }
  pmMark('diet:apply');
  // ---- apply
  const saved = [], overlay = [];
  const by = {};
  let droppedInst = 0, hidden = 0, split = 0, droppedChunks = 0, beadV = 0;
  for (const m of beadMeshes) { saved.push({ kind: 'vis', m }); m.visible = false; hidden++; beadV += m.geometry.attributes.position.count * (m.isInstancedMesh ? m.count : 1); }
  for (const r of recs) {
    const m = r.mesh;
    const kept = [], dropped = [];
    for (let i = 0; i < r.n; i++) (keep[r.first + i] ? kept : dropped).push(i);
    const B = by[r.cls] || (by[r.cls] = { units: 0, dropped: 0, V: 0, keptV: 0, picV: 0, picDroppedV: 0 });
    B.units += r.n; B.dropped += dropped.length;
    for (let i = 0; i < r.n; i++) {   // r6: flattened vertices, in the picture, dropped from the picture
      const u = units[r.first + i];
      B.V += u.cv; if (keep[r.first + i]) B.keptV += u.cv;
      if (u.pic) { B.picV += u.cv; if (!keep[r.first + i]) B.picDroppedV += u.cv; }
    }
    const thins = r.kind === 'split' ? kept.map((i) => units[r.first + i].f ?? 1) : null;
    if (!dropped.length && !(thins && thins.some((f) => f < 1))) continue;
    if (r.cls === 'gc' && r.kind === 'inst') overlay.push({ mesh: m, idx: Int32Array.from(dropped) });
    if (kept.length === 0) { saved.push({ kind: 'vis', m }); m.visible = false; hidden++; if (r.kind === 'inst') droppedInst += r.n; continue; }
    if (r.kind === 'split') {
      await maybeYield();
      const sub = await subsetGeometry(m.geometry, kept.map((i) => r.chunks[i].tris), thins.some((f) => f < 1) ? thins : null, maybeYield);
      saved.push({ kind: 'geo', m, geometry: m.geometry, sub });
      m.geometry = sub; split++; droppedChunks += r.n - kept.length;
      continue;
    }
    // instances: compact the kept ones to the front of every per-instance buffer (in place)
    const bufs = instanceBuffers(m);
    const rec = { kind: 'inst', m, count: m.count, bufs: bufs.map((b) => ({ ...b, copy: b.array.slice(0, r.n * b.width) })) };
    for (const b of bufs) {
      const a = b.array, w = b.width;
      kept.forEach((src, dst) => { if (src !== dst) a.copyWithin(dst * w, src * w, src * w + w); });
      b.owner.needsUpdate = true;
    }
    m.count = kept.length;
    droppedInst += r.n - kept.length;
    saved.push(rec);
  }
  // r7 s2 texture budget (r7_s2_pt_ground): maps referenced ONLY by meshes the W9 picture-gc rule alone keeps visible (every kept
  // unit below minScore) are NEW to the texture set; textures.js sorts them after every other big map so they can never push a
  // stage-1 2048 map into the small array (hill: one such map moved a stage-1 map out, a3)
  let lowTex = 0;
  if (gcFirst) {
    const gcOnly = new Set();
    for (const r of recs) {
      const m = r.mesh; if (!m.visible) continue;
      let any = false, all = true;
      for (let i = 0; i < r.n; i++) if (keep[r.first + i]) { any = true; const u = units[r.first + i]; if (!(u.tier === 2 && u.gcp && u.s < minScore)) { all = false; break; } }
      if (any && all) gcOnly.add(m);
    }
    if (gcOnly.size) {
      const MK = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'alphaMap', 'emissiveMap'];
      const texOf = (o) => { const out = []; for (const x of (Array.isArray(o.material) ? o.material : [o.material])) if (x) for (const k of MK) if (x[k]?.isTexture) out.push(x[k]); return out; };
      const normal = new Set(), cand = new Set();
      ctx.scene.traverseVisible((o) => { if (!o.isMesh || !o.material) return; for (const t of texOf(o)) (gcOnly.has(o) ? cand : normal).add(t.source.uuid); });
      ctx.scene.traverseVisible((o) => { if (!gcOnly.has(o)) return; for (const t of texOf(o)) if (!normal.has(t.source.uuid) && !t.userData.pmLowPri) { t.userData.pmLowPri = true; saved.push({ kind: 'lowpri', t }); lowTex++; } });
    }
  }
  pmMark('diet:end');
  const MB = (b) => Math.round(b / 1048576);
  const stats = { beforeMB: MB(total), afterMB: MB(spent), budgetMB: MB(budget), vertsBefore: Math.round(totalV), verts: Math.round(spentV), protectedVerts: Math.round(protV), maxVerts, units: units.length, droppedInstances: droppedInst, hiddenMeshes: hidden, splitMeshes: split, droppedChunks, overlayInstances: overlay.reduce((a, x) => a + x.idx.length, 0), byClass: by, tierV: tierV.map(Math.round), tierKeptV: tierKeptV.map(Math.round), picDroppedV: Object.values(by).reduce((a, B) => a + B.picDroppedV, 0), lowTex, gcPic: gcFirst ? { lo: GC_PIC_LO, keptLoV: units.reduce((a, u, k) => a + (keep[k] && u.tier === 2 && u.gcp ? u.cv : 0), 0) } : null, cells, tess, thin: thinStats, refine, beadsOffV: beadV, pxK: +pxK.toExponential(3), heightPx: H, cams: cams.length, ms: Math.round(performance.now() - t0) };
  return {
    stats, overlay,
    restore() {
      for (const s of saved) {
        if (s.kind === 'vis') s.m.visible = true;
        else if (s.kind === 'geo') { s.m.geometry = s.geometry; s.sub.dispose(); }
        else if (s.kind === 'lowpri') delete s.t.userData.pmLowPri;
        else { for (const b of s.bufs) { b.array.set(b.copy, 0); b.owner.needsUpdate = true; } s.m.count = s.count; }
      }
      saved.length = 0;
      for (let i = pre.length - 1; i >= 0; i--) { const s = pre[i]; s.m.geometry = s.geometry; s.sub.dispose(); }   // r7: sliced walls
      pre.length = 0;
      undoCells(cellUndo); if (CELL_PENDING === cellUndo) CELL_PENDING = null;   // r7 s2: atlas cells
    },
  };
}
