// photomode/foliage.js — vegetation for the path tracer (照片 and the 视频 「路径追踪」 preset), r5 + r6.
// =============================================================================================================
//  The tracer flattens RAW geometry. The live vegetation is partly vertex-shader geometry, so before the build
//  applyFoliage() reshapes the scene for the photo / film cameras and restore() puts it back exactly:
//
//  1. MODULE PROXIES (mesh.userData.pmProxy; r6: the trees' real leaves, trees/LEAVES_r6.md section 5)
//     pmProxy(cams, { heightPx, maxVerts, countOnly }) -> { geometry } (world-space final leaves) | { hide: true } |
//     null | (countOnly) stats { verts }. r6 contract implemented here:
//       detail    the picture's own cameras. heightPx = the traced frame height (photo: the session size; film: the
//                 band height W x bandH), so the proxy's sub-pixel thinning uses the photo / film pixel, not the live
//                 canvas's (a 1200 px wide live canvas thinned a 1440p film ~2x too early).
//                 Film (poses every 0.5 s per shot): a mid pose is inserted between consecutive poses and every
//                 frustum widened by WIDEN (handheld shake, the frames between poses), heightPx scaled by the same
//                 factor (same metres per pixel). One build per shot: the leaves are frozen for the whole shot (no
//                 per-frame LOD -> nothing can pop or shimmer from leaf LOD in the film).
//       calls     the proxy is synchronous (0.4-1.4 s for a whole view: one long main-thread task, CONTRACT 11.9).
//                 The trees' proxy walks its published 2.5 m instance blocks (ctx.registry.trees.TLS.blocks), so it
//                 is called once per GROUP of visible blocks (WORLD partition, blockProxy: the blocks array is
//                 swapped for that one synchronous call and restored; <= TILE_INST / (1 + cams / 24) instances per
//                 call, yields between calls, every leaf exactly once). Counts first (cheap), so ONE thinning scale
//                 for the whole picture: above DET_V the frame height handed to the proxy is lowered uniformly (=
//                 the proxy's own area-compensated P0 raise). Other countOnly proxies: screen rects (camera view
//                 offsets, seam duplicates removed by a centroid test; ?pmfolrects=1 forces it for the trees too).
//       surround  the leaves OUTSIDE the picture still shade it (sky occlusion under a crown, shadows, pond / wet
//                 paving reflections); before r6 the out-of-frame trees were bare branches in the tracer. The same
//                 proxy for six 90-degree cube cameras at the camera position(s) (film: first / middle / last pose),
//                 coarse (SUR_PX: fewer, larger leaves), minus every leaf whose bounding sphere touches a picture
//                 frustum (no coarse leaf is ever seen directly; only in shadows / reflections / sky occlusion).
//     The pieces are traced as temporary meshes (same material) beside the proxy mesh; the proxy mesh is hidden.
//     Proxies that return { hide: true } (the trees' paged live meshes, the drops) are hidden for the build.
//     The last result per proxy and camera set is cached (a second photo from the same pose skips the rebuild).
//  2. CARD CROWNS without a proxy (r6: only the crape-myrtle flower / wingnut fruit cards, 'leaves_<class>'; the
//     background groves carry no LOD): LOD_GLSL of trees/tree_mats.js replayed on the CPU for the cameras — far
//     fraction f kept by per-card rank, survivors grown by 1 / sqrt(f) about the card centre (coverage constant),
//     swap cards (cardC.w >= 1, incl. hero / pine-core variants) collapsed exactly like the live ramp.
//  (r5's CPU replica of the instanced true leaves is retired: the r6 trees hand the tracer their own leaves.)
//  Plants (r6_plants) need nothing here: every leaf is final CPU geometry, the live shader only adds wind.
import * as THREE from 'three';
import { markTemporary } from './capture.js';

const yieldUI = () => new Promise((r) => setTimeout(r, 0));
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const _s3 = new THREE.Vector3(), _m4 = new THREE.Matrix4();
let TR = null;                                     // debug: [label, ms] step trace (applyFoliage o.trace)
const PM_TRACE = typeof location !== 'undefined' && /[?&]pmtrace=1/.test(location.search);   // r6: performance marks 'pm:<step>' for long-task attribution
const pmMark = (l) => { if (PM_TRACE) performance.mark('pm:' + l); };
const mark = (l) => { pmMark('fol:' + l); if (TR) TR.push([l, Math.round(performance.now())]); };

// tunables (URL overrides: ?pmfolwiden= ?pmsur=0 ?pmsurpx= ?pmfolv= ?pmtile= (visible instances per proxy call))
const WIDEN = 1.08;        // film frusta: x1.08 in tan(fov / 2)
const DET_V = 7e6;         // detail leaves: vertex budget of the picture (above it: uniform area-compensated thinning)
const SUR_PX = 160;        // surround: frame height of the 90-degree cube faces (coarse: ~1.5-2.5 M vertices)
const SUR_V = 3e6;         // surround: vertex cap (frame height lowered uniformly above it)
const TILE_INST = 200000;  // visible instances per synchronous proxy call (<= ~150 ms at 1440p; 300 k measured up to 360 ms)

/** the trees module's LOD uniforms as compiled into a card material (fallback: the round-5 defaults) */
function lodOf(ctx, mat) {
  let u = null;
  try { u = ctx.renderer.properties.get(mat)?.uniforms || null; } catch { u = null; }
  const lr = u?.uLodRange?.value, sw = u?.uSwap?.value, sh = u?.uSwapHero?.value;
  return { range: lr ? [lr.x, lr.y, lr.z] : [25, 55, 0.42], swap: sw ? [sw.x, sw.y, sw.z] : [7, 13, 0.4], hero: sh ? [sh.x, sh.y] : [13, 19] };
}

// ------------------------------------------------------------------------------------------------ cameras
/** height in pixels of the traced picture (photo: session size = drawing buffer; film: W x bandH) */
export function framePx(ctx, o = {}) {
  if (o.heightPx > 0) return o.heightPx;
  const s = ctx.fx?.get?.('photomode')?.session?.size;
  if (s && s.y > 0) return s.y;
  return ctx.renderer.getDrawingBufferSize(new THREE.Vector2()).y;
}
/** a fresh perspective camera at the world pose / lens of c */
function camOf(c) {
  c.updateMatrixWorld(true);
  const k = new THREE.PerspectiveCamera(c.fov, c.aspect, c.near, c.far);
  k.zoom = c.zoom || 1;
  c.matrixWorld.decompose(k.position, k.quaternion, _s3);
  k.updateProjectionMatrix(); k.updateMatrixWorld(true);
  return k;
}
function lerpCam(a, b, t) {
  const k = camOf(a);
  k.position.lerpVectors(a.position, b.position, t);
  k.quaternion.slerpQuaternions(a.quaternion, b.quaternion, t);
  k.fov = a.fov + (b.fov - a.fov) * t;
  k.updateProjectionMatrix(); k.updateMatrixWorld(true);
  return k;
}
/** detail cameras: the photo camera as is; a film's poses + mid poses, widened by `widen` (tan of the half fov) */
export function detailCams(cams, widen = WIDEN) {
  const base = cams.map(camOf);
  if (base.length < 2) return { cams: base, widen: 1 };
  const out = [];
  for (let i = 0; i < base.length; i++) { out.push(base[i]); if (i + 1 < base.length) out.push(lerpCam(base[i], base[i + 1], 0.5)); }
  for (const k of out) { k.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(k.fov) / 2) * widen)); k.updateProjectionMatrix(); }
  return { cams: out, widen };
}
/** the cameras of the screen rect (u, v, du, dv) (fractions of the frame, v from the top): same lens scale per pixel */
function rectCams(cams, u, v, du, dv) {
  // (setViewOffset sets aspect = fullWidth / fullHeight: give it the lens's own aspect)
  return cams.map((c) => { const k = camOf(c), a = k.aspect, N = 4096; k.setViewOffset(a * N, N, a * N * u, N * v, a * N * du, N * dv); k.updateProjectionMatrix(); return k; });
}
const CUBE = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]];
/** one 90-degree camera per position looking along d (the six of CUBE cover the whole sphere of directions) */
function faceCams(positions, d) {
  return positions.map((p) => {
    const k = new THREE.PerspectiveCamera(90, 1, 0.05, 4000);
    k.position.copy(p);
    if (d[1] !== 0) k.up.set(0, 0, 1); else k.up.set(0, 1, 0);
    k.lookAt(p.x + d[0], p.y + d[1], p.z + d[2]);
    k.updateProjectionMatrix(); k.updateMatrixWorld(true);
    return k;
  });
}
/** surround positions: the photo camera; a film's first, middle and last pose (merged when < 1 m apart) */
function surroundPositions(cams) {
  const pick = cams.length < 3 ? cams : [cams[0], cams[cams.length >> 1], cams[cams.length - 1]];
  const out = [];
  for (const c of pick) { const p = c.getWorldPosition(new THREE.Vector3()); if (!out.some((q) => q.distanceTo(p) < 1)) out.push(p); }
  return out;
}
const frustaOf = (cams) => cams.map((c) => { c.updateMatrixWorld(true); c.matrixWorldInverse.copy(c.matrixWorld).invert(); return new THREE.Frustum().setFromProjectionMatrix(_m4.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)); });
const camSig = (cams, extra) => cams.map((c) => { c.updateMatrixWorld(true); return c.matrixWorld.elements.map((x) => Math.round(x * 1000)).join(',') + ':' + c.projectionMatrix.elements.map((x) => Math.round(x * 1e4)).join(','); }).join('|') + '|' + extra;

/** visible proxy instances (trees: the published 2.5 m blocks), for the tile count; null when unknown */
function estimateVisible(ctx, frusta) {
  const blocks = ctx.registry?.trees?.TLS?.blocks;
  if (!Array.isArray(blocks) || !blocks.length) return null;
  const sph = new THREE.Sphere();
  let n = 0;
  for (const b of blocks) {
    if (!b?.c || !(b.r > 0)) continue;
    sph.center.copy(b.c); sph.radius = b.r;
    for (const f of frusta) if (f.intersectsSphere(sph)) { n += (b.nTw || 0) + (b.nL || 0); break; }
  }
  return n;
}

// ------------------------------------------------------------------------------------------------ leaf filter
/**
 * keep the leaves of a proxy geometry that (a) do not touch any of `sphereFrusta` (bounding sphere test) and
 * (b) whose centroid is in none of `pointFrusta`. A proxy emits every leaf / twig as its own contiguous run of
 * vertices and of index entries, and each triangle of a leaf references a vertex already used by an earlier triangle
 * of the same leaf or the next one in order, so a leaf ends where a triangle's smallest index exceeds the largest
 * index seen so far. Returns { geometry | null, leaves, kept } (geometry = the input when nothing is dropped).
 */
async function filterLeaves(g, sphereFrusta, pointFrusta) {
  mark('filter');
  if (!sphereFrusta.length && !pointFrusta.length) return { geometry: g, leaves: -1, kept: -1 };
  const idx = g.index.array, P = g.attributes.position.array, nTri = idx.length / 3;
  const runs = [];                 // [v0, v1 (excl), t0, t1 (excl)] of kept leaves
  const sph = new THREE.Sphere(), pt = new THREE.Vector3();
  let t = 0, leaves = 0, nV = 0, nI = 0, tY = performance.now();
  while (t < nTri) {
    let a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    let vmin = Math.min(a, b, c), vmax = Math.max(a, b, c), tt = t + 1;
    while (tt < nTri) {
      a = idx[tt * 3]; b = idx[tt * 3 + 1]; c = idx[tt * 3 + 2];
      const mn = Math.min(a, b, c);
      if (mn > vmax) break;
      if (mn < vmin) vmin = mn;
      const mx = Math.max(a, b, c); if (mx > vmax) vmax = mx;
      tt++;
    }
    let cx = 0, cy = 0, cz = 0; const n = vmax - vmin + 1;
    for (let v = vmin; v <= vmax; v++) { cx += P[v * 3]; cy += P[v * 3 + 1]; cz += P[v * 3 + 2]; }
    cx /= n; cy /= n; cz /= n;
    let drop = false;
    if (pointFrusta.length) { pt.set(cx, cy, cz); for (const f of pointFrusta) if (f.containsPoint(pt)) { drop = true; break; } }
    if (!drop && sphereFrusta.length) {
      let r2 = 0; for (let v = vmin; v <= vmax; v++) { const dx = P[v * 3] - cx, dy = P[v * 3 + 1] - cy, dz = P[v * 3 + 2] - cz; const d2 = dx * dx + dy * dy + dz * dz; if (d2 > r2) r2 = d2; }
      sph.center.set(cx, cy, cz); sph.radius = Math.sqrt(r2) + 0.01;
      for (const f of sphereFrusta) if (f.intersectsSphere(sph)) { drop = true; break; }
    }
    if (!drop) { runs.push(vmin, vmax + 1, t, tt); nV += n; nI += (tt - t) * 3; }
    leaves++; t = tt;
    if ((leaves & 4095) === 0 && performance.now() - tY > 40) { await yieldUI(); tY = performance.now(); }
  }
  const kept = runs.length / 4;
  mark('filter-copy');
  if (kept === leaves) return { geometry: g, leaves, kept };
  if (!kept) return { geometry: null, leaves, kept };
  if (nV > 0.9 * (P.length / 3)) {
    // few leaves dropped (tile seams): only the index is rewritten, the dropped leaves' vertices stay unreferenced
    // (<= 10 % of the piece) — no copy of the vertex arrays (less garbage: the big copies caused GC pauses)
    const index = new Uint32Array(nI);
    let o = 0;
    for (let k = 0; k < runs.length; k += 4) {
      const t0 = runs[k + 2], t1 = runs[k + 3];
      index.set(idx.subarray(t0 * 3, t1 * 3), o); o += (t1 - t0) * 3;
      if ((k & 65535) === 0 && performance.now() - tY > 40) { await yieldUI(); tY = performance.now(); }
    }
    g.setIndex(new THREE.BufferAttribute(index, 1));
    return { geometry: g, leaves, kept };
  }
  const out = new THREE.BufferGeometry();
  for (const [name, at] of Object.entries(g.attributes)) {
    const w = at.itemSize, src = at.array, dst = new src.constructor(nV * w);
    let o = 0;
    for (let k = 0; k < runs.length; k += 4) {
      const v0 = runs[k], v1 = runs[k + 1];
      if (v1 - v0 > 32) dst.set(src.subarray(v0 * w, v1 * w), o * w); else for (let j = v0 * w, e = v1 * w, q = o * w; j < e; j++, q++) dst[q] = src[j];
      o += v1 - v0;
      if ((k & 65535) === 0 && performance.now() - tY > 40) { await yieldUI(); tY = performance.now(); }
    }
    out.setAttribute(name, new THREE.BufferAttribute(dst, w, at.normalized));
  }
  const index = new Uint32Array(nI);
  let o = 0, vo = 0;
  for (let k = 0; k < runs.length; k += 4) {
    const v0 = runs[k], v1 = runs[k + 1], t0 = runs[k + 2], t1 = runs[k + 3], d = vo - v0;
    for (let i = t0 * 3; i < t1 * 3; i++) index[o++] = idx[i] + d;
    vo += v1 - v0;
    if ((k & 65535) === 0 && performance.now() - tY > 40) { await yieldUI(); tY = performance.now(); }
  }
  out.setIndex(new THREE.BufferAttribute(index, 1));
  mark('filter-bounds');
  out.computeBoundingSphere(); out.computeBoundingBox();
  out.name = g.name || 'proxy';
  g.dispose();
  return { geometry: out, leaves, kept };
}

// ------------------------------------------------------------------------------------------------ module proxies
const vertsOf = (r) => (r && Number.isFinite(r.verts) ? r.verts : null);
/**
 * run a countOnly-capable proxy over pieces ({ cams, h, n? }: n = a verts count already taken at scale 1), each call
 * with its own frame height. Count pass first; above `budget` the heights are lowered uniformly (k < 1) until it
 * fits (<= 4 rounds). Returns [{ geometry, i }] and fills st { k, counted, emitted, calls, maxCallMs }.
 */
async function runPieces(fn, pieces, budget, st) {
  let k = 1, counted = 0, maxMs = 0, calls = 0;
  const call = (p, extra) => { mark(extra.countOnly ? 'count' : 'emit'); const t = performance.now(); const r = fn(p.cams, { heightPx: p.h * k, maxVerts: 1e12, ...extra }); const ms = performance.now() - t; calls++; if (ms > maxMs) maxMs = ms; return r; };
  for (let round = 0; round < 4; round++) {
    counted = 0;
    for (const p of pieces) {
      if (round === 0 && Number.isFinite(p.n)) { counted += p.n; continue; }
      counted += vertsOf(call(p, { countOnly: true })) || 0; await yieldUI();
    }
    if (counted <= budget || counted === 0) break;
    k *= Math.min(0.95, Math.sqrt(budget / counted) / 1.04);
  }
  const geos = [];
  let emitted = 0;
  for (let i = 0; i < pieces.length; i++) {
    const r = call(pieces[i], {});
    if (r?.geometry?.attributes?.position?.count) { geos.push({ geometry: r.geometry, i }); emitted += r.geometry.attributes.position.count; }
    await yieldUI();
  }
  Object.assign(st, { k: +k.toFixed(3), counted, emitted, calls, maxCallMs: Math.round(maxMs), P0: fn.lastStats?.P0, P0live: fn.lastStats?.P0live });
  return geos;
}

/**
 * r6 WORLD partition (preferred): the trees publish their instance blocks (ctx.registry.trees.TLS.blocks, 2.5 m,
 * trees/LEAVES_r6.md s.2) and the proxy walks TLS.blocks at call time, so each synchronous call is handed a GROUP of
 * blocks (the array is swapped for the duration of that one call and restored in finally; nothing else can run in
 * between). Every instance belongs to exactly one block: no seam duplicates (screen rects of a film's 50 poses
 * duplicated ~20 % of the leaves and burnt the budget), and the cost of a call is its group's instances only.
 * Groups: visible blocks (detail: any picture frustum; surround: every block) in published order, <= opt.tileInst
 * instances each. Count pass first (one uniform scale k for the whole picture), then emission.
 * Returns { pieces, stats } or null when the blocks are not published / the proxy does not answer countOnly.
 */
async function blockProxy(ctx, fn, D, dFr, H, opt) {
  const TLS = ctx.registry?.trees?.TLS;
  const all = TLS?.blocks;
  if (!Array.isArray(all) || !all.length || !all[0]?.c || !(all[0].r > 0)) return null;
  const sph = new THREE.Sphere();
  const groupsOf = (frusta, nCams) => {
    // instances per call scaled down with the camera count (per-instance frustum tests: a 53-pose film shot made
    // 200 k-instance calls take ~310 ms)
    const lim = opt.tileInst / (1 + nCams / 24);
    const groups = []; let cur = [], n = 0, vis = 0;
    for (const b of all) {
      if (frusta) { sph.center.copy(b.c); sph.radius = b.r; let hit = false; for (const f of frusta) if (f.intersectsSphere(sph)) { hit = true; break; } if (!hit) continue; }
      const bn = (b.nTw || 0) + (b.nL || 0);
      if (cur.length && n + bn > lim) { groups.push(cur); cur = []; n = 0; }
      cur.push(b); n += bn; vis += bn;
    }
    if (cur.length) groups.push(cur);
    return { groups, vis };
  };
  const callWith = (blocks, cams, o) => {
    const saved = TLS.blocks;
    try { TLS.blocks = blocks; return fn(cams, { ...o, maxVerts: 1e12, blocks }); } finally { TLS.blocks = saved; }
  };
  // capability probe: an empty group must answer countOnly with numbers
  const probe = callWith([], D.cams, { countOnly: true, heightPx: H * D.widen });
  if (vertsOf(probe) === null) { if (probe?.geometry) probe.geometry.dispose(); return null; }
  const run = async (groups, cams, h, budget, st) => {
    let k = 1, counted = 0, maxMs = 0, calls = 0;
    const call = (g, extra) => { mark(extra.countOnly ? 'count' : 'emit'); const t = performance.now(); const r = callWith(g, cams, { heightPx: h * k, ...extra }); const ms = performance.now() - t; calls++; if (ms > maxMs) maxMs = ms; return r; };
    for (let round = 0; round < 4; round++) {
      counted = 0;
      for (const g of groups) { counted += vertsOf(call(g, { countOnly: true })) || 0; await yieldUI(); }
      if (counted <= budget || counted === 0) break;
      k *= Math.min(0.95, Math.sqrt(budget / counted) / 1.04);
    }
    const geos = [];
    let emitted = 0;
    for (const g of groups) {
      const r = call(g, {});
      if (r?.geometry?.attributes?.position?.count) { geos.push(r.geometry); emitted += r.geometry.attributes.position.count; }
      await yieldUI();
    }
    Object.assign(st, { k: +k.toFixed(3), counted, emitted, calls, maxCallMs: Math.round(maxMs), P0: fn.lastStats?.P0, P0live: fn.lastStats?.P0live });
    return geos;
  };
  const dg = groupsOf(dFr, D.cams.length);
  const st = { mode: 'blocks', blocks: dg.groups.reduce((a, g) => a + g.length, 0), groups: dg.groups.length, visible: dg.vis };
  const pieces = (await run(dg.groups, D.cams, H * D.widen, opt.detV, st)).map((g) => markTemporary(g));
  st.verts = pieces.reduce((a, g) => a + g.attributes.position.count, 0);
  const stats = { detail: st };
  if (opt.surround) {
    // the whole canopy from six 90-degree cameras per position, coarse, minus every leaf a picture frustum can see
    const pos = surroundPositions(D.cams);
    const cube = CUBE.flatMap((d) => faceCams(pos, d));
    const sgp = groupsOf(null, cube.length);
    const ss = { positions: pos.length, groups: sgp.groups.length };
    const raw = await run(sgp.groups, cube, opt.surPx, opt.surV, ss);
    let kept = 0, leaves = 0, sv = 0;
    for (const g of raw) {
      const f = await filterLeaves(g, dFr, []);
      leaves += Math.max(0, f.leaves); kept += Math.max(0, f.kept);
      if (f.geometry) { f.geometry.userData.pmSurround = true; sv += f.geometry.attributes.position.count; pieces.push(markTemporary(f.geometry)); }
    }
    Object.assign(ss, { leaves, kept, verts: sv });
    stats.surround = ss;
  }
  return { pieces, stats };
}

/** the tiled detail + surround build of one proxy; returns { pieces: BufferGeometry[], stats } or null (not tileable) */
async function tiledProxy(ctx, fn, D, dFr, H, opt) {
  // screen rects (fractions of the frame), first an n x n grid from the visible-instance estimate (trees blocks;
  // 2 x 2 when unknown), then every rect whose count shows too many visible instances is split 2 x 2 (twice at most)
  const est = estimateVisible(ctx, dFr);
  const nT = est === null ? 4 : Math.max(1, Math.ceil(est / opt.tileInst));
  const n = Math.min(6, Math.ceil(Math.sqrt(nT)));
  const mk = (u, v, du, dv, depth) => ({ u, v, du, dv, depth, cams: rectCams(D.cams, u, v, du, dv), h: H * D.widen * dv });
  let todo = [];
  for (let iy = 0; iy < n; iy++) for (let ix = 0; ix < n; ix++) todo.push(mk(ix / n, iy / n, 1 / n, 1 / n, 0));
  // capability probe on the first rect: a proxy that does not answer countOnly is used whole (caller)
  const probe = fn(todo[0].cams, { countOnly: true, heightPx: todo[0].h, maxVerts: 1e12 });
  if (vertsOf(probe) === null) { if (probe?.geometry) probe.geometry.dispose(); return null; }
  const tiles = [], first = todo[0];
  let countMs = 0, splits = 0;
  while (todo.length) {
    const t = todo.shift();
    const tc = performance.now();
    const c = t === first ? probe : fn(t.cams, { countOnly: true, heightPx: t.h, maxVerts: 1e12 });
    countMs += performance.now() - tc;
    await yieldUI();
    if ((c.visible || 0) > 1.6 * opt.tileInst && t.depth < 2) {
      splits++;
      const hu = t.du / 2, hv = t.dv / 2;
      todo.unshift(mk(t.u, t.v, hu, hv, t.depth + 1), mk(t.u + hu, t.v, hu, hv, t.depth + 1), mk(t.u, t.v + hv, hu, hv, t.depth + 1), mk(t.u + hu, t.v + hv, hu, hv, t.depth + 1));
      continue;
    }
    t.n = c.verts || 0; t.visible = c.visible || 0;
    if (t.visible > 0) tiles.push(t);
  }
  const st = { est, grid: n, tiles: tiles.length, splits, countMs: Math.round(countMs), maxVisible: tiles.reduce((a, t) => Math.max(a, t.visible), 0) };
  const raw = await runPieces(fn, tiles, opt.detV, st);
  // seams: a leaf whose centroid lies in an earlier rect was kept there
  const tFr = tiles.map((t) => frustaOf(t.cams));
  const pieces = [];
  let dropped = 0;
  for (const { geometry, i } of raw) {
    const f = await filterLeaves(geometry, [], tFr.slice(0, i).flat());
    if (f.leaves > 0) dropped += f.leaves - f.kept;
    if (f.geometry) pieces.push(markTemporary(f.geometry));
  }
  st.seamDupes = dropped;
  st.verts = pieces.reduce((a, g) => a + g.attributes.position.count, 0);
  const stats = { detail: st };
  // surround: cube faces, coarse, nothing that a picture frustum can see; faces deduplicated like the rects
  if (opt.surround) {
    const pos = surroundPositions(D.cams);
    const faces = [];
    for (const d of CUBE) {   // each face as 2 x 2 rects (the up face over a crown is the heavy one)
      const fc = faceCams(pos, d);
      for (let q = 0; q < 4; q++) faces.push({ cams: rectCams(fc, (q & 1) / 2, (q >> 1) / 2, 0.5, 0.5), h: opt.surPx / 2 });
    }
    const ss = { positions: pos.length, faces: faces.length };
    const rawS = await runPieces(fn, faces, opt.surV, ss);
    const fFr = faces.map((f) => frustaOf(f.cams));
    let kept = 0, leaves = 0, sv = 0;
    for (const { geometry, i } of rawS) {
      const f = await filterLeaves(geometry, dFr, fFr.slice(0, i).flat());
      leaves += Math.max(0, f.leaves); kept += Math.max(0, f.kept);
      if (f.geometry) { f.geometry.userData.pmSurround = true; sv += f.geometry.attributes.position.count; pieces.push(markTemporary(f.geometry)); }
    }
    Object.assign(ss, { leaves, kept, verts: sv });
    stats.surround = ss;
  }
  return { pieces, stats };
}

// ------------------------------------------------------------------------------------------------ cards
function cardSubset(mesh, cams, lod) {
  const g = mesh.geometry, P = g.attributes.position, C = g.attributes.cardC, TB = g.attributes.treeBase;
  const V = P.count, me = mesh.matrixWorld.elements;
  const camP = cams.map((c) => c.getWorldPosition(new THREE.Vector3()));
  const dist = (x, y, z) => { // object -> world, nearest camera
    const wx = me[0] * x + me[4] * y + me[8] * z + me[12], wy = me[1] * x + me[5] * y + me[9] * z + me[13], wz = me[2] * x + me[6] * y + me[10] * z + me[14];
    let d = 1e9; for (const p of camP) d = Math.min(d, Math.hypot(wx - p.x, wy - p.y, wz - p.z)); return d;
  };
  const [lx, ly, lz] = lod.range, [sx, sy, sz] = lod.swap, [hx, hy] = lod.hero;
  const scale = new Float32Array(V);
  let lastKey = NaN, lastS = 1;
  for (let i = 0; i < V; i++) {
    const w = C.getW(i);
    if (w < 0) { scale[i] = 1; continue; }
    const cx = C.getX(i), cy = C.getY(i), cz = C.getZ(i);
    const key = cx * 7.13 + cy * 3.31 + cz + w;   // vertices of one card share cardC (consecutive)
    if (key === lastKey) { scale[i] = lastS; continue; }
    // LOD_GLSL (trees/tree_mats.js), uTreeCam = the nearest picture camera
    const rk = w - Math.floor(w);
    const f = 1 + (lz - 1) * smooth(lx, ly, dist(TB.getX(i), TB.getY(i), TB.getZ(i)));
    let s = (1 / Math.sqrt(f)) * (1 - smooth(f - 0.08, f, rk));
    if (w >= 1) {
      const hero = w >= 3 ? 1 : 0, core = w >= 4 ? 1 : 0;
      const ds = (hero ? hx : sx) + ((hero ? hy : sy) - (hero ? hx : sx)) * rk;
      const k = smooth(ds - sz, ds + sz, dist(cx, cy, cz));
      s *= 0.55 * core + (1 - 0.55 * core) * k;
    }
    lastKey = key; lastS = s; scale[i] = s;
  }
  // triangles whose three vertices survive; positions scaled about the card centre
  const idx = g.index ? g.index.array : null, n = idx ? g.index.count : V;
  const keepTri = [];
  for (let t = 0; t + 2 < n; t += 3) {
    const a = idx ? idx[t] : t, b = idx ? idx[t + 1] : t + 1, c = idx ? idx[t + 2] : t + 2;
    if (scale[a] > 1e-4 && scale[b] > 1e-4 && scale[c] > 1e-4) keepTri.push(a, b, c);
  }
  const remap = new Int32Array(V).fill(-1), order = [];
  const out = new Uint32Array(keepTri.length);
  for (let k = 0; k < keepTri.length; k++) { const v = keepTri[k]; let r = remap[v]; if (r < 0) { r = remap[v] = order.length; order.push(v); } out[k] = r; }
  const sub = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const w = a.itemSize, src = a.array, dst = new src.constructor(order.length * w);
    for (let q = 0; q < order.length; q++) { const s0 = order[q] * w; for (let j = 0; j < w; j++) dst[q * w + j] = src[s0 + j]; }
    sub.setAttribute(name, new THREE.BufferAttribute(dst, w, a.normalized));
  }
  const p = sub.attributes.position.array, cc = sub.attributes.cardC.array;
  for (let q = 0; q < order.length; q++) {
    const s = scale[order[q]];
    if (s === 1 || cc[q * 4 + 3] < 0) continue;
    for (let j = 0; j < 3; j++) p[q * 3 + j] = cc[q * 4 + j] + (p[q * 3 + j] - cc[q * 4 + j]) * s;
  }
  sub.setIndex(new THREE.BufferAttribute(out, 1));
  if (g.groups.length === 1) sub.addGroup(0, out.length, g.groups[0].materialIndex || 0);
  sub.userData = g.userData; sub.name = (g.name || mesh.name) + '_pm';
  sub.computeBoundingSphere(); sub.computeBoundingBox();
  return { geometry: sub, cards: { verts: V, kept: order.length } };
}
/** does a card mesh carry any LOD at all (cardC.w >= 0)? (the background groves do not) */
function hasCardLOD(g) {
  if (g.userData._pmCardLOD !== undefined) return g.userData._pmCardLOD;
  const c = g.attributes.cardC.array; let any = false;
  for (let i = 3; i < c.length; i += 4) if (c[i] >= 0) { any = true; break; }
  g.userData._pmCardLOD = any;
  return any;
}

// ------------------------------------------------------------------------------------------------ apply
const isCardMesh = (o) => o.isMesh && !o.isInstancedMesh && !!o.geometry?.attributes?.cardC && !!o.geometry.attributes.treeBase;

const CACHE = new Map();      // key -> { sig, geos: BufferGeometry[], stats }
const POOL = new WeakMap();   // proxy mesh -> its persistent piece meshes (reused: stable capture materials)
function cached(key, sig) { const c = CACHE.get(key); return c && c.sig === sig ? c : null; }
function store(key, sig, geos, stats) {
  const o = CACHE.get(key);
  if (o) for (const g of o.geos) if (!geos.includes(g)) g.dispose();
  const c = { sig, geos, stats }; CACHE.set(key, c); return c;
}
function pieceMesh(m, i) {
  let list = POOL.get(m);
  if (!list) { list = []; POOL.set(m, list); }
  let sm = list[i];
  if (!sm) {
    sm = new THREE.Mesh(new THREE.BufferGeometry(), m.material);
    sm.name = m.name + '_pt' + i; sm.frustumCulled = false;
    sm.userData = Object.assign({}, m.userData); delete sm.userData.pmProxy;
    list[i] = sm;
  }
  sm.material = m.material; sm.castShadow = m.castShadow; sm.receiveShadow = m.receiveShadow;
  return sm;
}

/**
 * cams: the poses the picture is seen from (photo: its camera; video: the shot's poses). o: { off, heightPx,
 * surround }. Returns { restore(), stats }. The real-time renderer must not run until restore() (same rule as diet.js).
 */
export async function applyFoliage(ctx, cams, o = {}) {
  const t0 = performance.now();
  const P = ctx.params || new URLSearchParams();
  const num = (k, d) => (P.has(k) && Number.isFinite(parseFloat(P.get(k))) ? parseFloat(P.get(k)) : d);
  const stats = { cards: { meshes: 0, verts: 0, kept: 0 }, proxies: [], moduleProxies: 0, hidden: 0, cached: 0, ms: 0 };
  const undo = [];
  const restore = () => {
    for (const u of undo.splice(0).reverse()) {
      if (u.kind === 'geo') u.m.geometry = u.geometry;
      else if (u.kind === 'vis') u.m.visible = true;
      else if (u.kind === 'add') { u.m.parent?.remove(u.m); u.m.geometry = u.empty; }
    }
  };
  if (o.off || !cams || !cams.length) return { restore, stats };
  TR = o.trace ? [] : null; mark('start');
  ctx.scene.updateMatrixWorld(true);
  const H = framePx(ctx, o);
  const D = detailCams(cams, num('pmfolwiden', WIDEN));
  const dFr = frustaOf(D.cams);
  const opt = { surround: P.get('pmsur') !== '0' && o.surround !== false, surPx: num('pmsurpx', SUR_PX), surV: num('pmsurv', SUR_V), detV: num('pmfolv', DET_V), tileInst: Math.max(2e4, num('pmtile', TILE_INST)) };
  const sig = camSig(D.cams, [H, opt.surround, opt.surPx, opt.surV, opt.detV, opt.tileInst].join(':'));
  Object.assign(stats, { heightPx: H, detailCams: D.cams.length, widen: D.widen });
  try {
    // ---- 1. module proxies (opt-in API)
    const own = new Set();
    ctx.scene.traverseVisible((m) => { if (m.isMesh && typeof m.userData.pmProxy === 'function') own.add(m); });
    for (const m of own) {
      const fn = m.userData.pmProxy, ps = { name: m.name };
      const tp = performance.now();
      let hit = cached(m.uuid, sig), r = null;
      if (hit) { ps.cached = true; stats.cached++; Object.assign(ps, hit.stats); }
      else {
        let tiled = null;
        // the trees' leaf proxy walks its published blocks: world partition; any other countOnly proxy: screen rects
        try { tiled = (m.name === 'leaves_true_pm' && P.get('pmfolrects') !== '1' ? await blockProxy(ctx, fn, D, dFr, H, opt) : null) || await tiledProxy(ctx, fn, D, dFr, H, opt); } catch (e) { console.warn('[photomode] pmProxy (tiled)', m.name, e); tiled = null; }
        if (tiled) hit = store(m.uuid, sig, tiled.pieces, { ...tiled.stats, ms: Math.round(performance.now() - tp) });
        else {
          // a plain proxy (hide / one geometry for the whole camera set)
          try { r = fn(D.cams, { heightPx: H * D.widen }); } catch (e) { console.warn('[photomode] pmProxy', m.name, e); r = null; }
          if (r?.geometry?.attributes?.position) hit = store(m.uuid, sig, [markTemporary(r.geometry)], { plain: true, ms: Math.round(performance.now() - tp) });
          else if (r?.hide) hit = store(m.uuid, sig, [], { hide: true });
          else hit = store(m.uuid, sig, [], { none: true });
          Object.assign(ps, hit.stats);
        }
        Object.assign(ps, hit.stats);
      }
      if (hit.stats.none) continue;
      stats.moduleProxies++;
      // the proxy mesh itself is hidden; its pieces (if any) are traced as temporary meshes beside it
      m.visible = false; undo.push({ kind: 'vis', m });
      if (hit.stats.hide) { stats.hidden++; continue; }
      if (!m.parent) continue;
      hit.geos.forEach((g, i) => {
        const sm = pieceMesh(m, i);
        const empty = sm.geometry.attributes.position ? new THREE.BufferGeometry() : sm.geometry;
        sm.geometry = g; sm.visible = true;
        m.parent.add(sm); sm.updateMatrixWorld(true);
        undo.push({ kind: 'add', m: sm, empty });
      });
      ps.pieces = hit.geos.length;
      ps.verts = hit.geos.reduce((a, g) => a + g.attributes.position.count, 0);
      stats.proxies.push(ps);
    }
    mark('cards');
    // ---- 2. card crowns without a proxy (trees root)
    const root = ctx.scene.children.find((c) => c.name === 'trees');
    if (root && root.visible) {
      const cards = [];
      root.traverseVisible((m) => { if (!own.has(m) && isCardMesh(m) && hasCardLOD(m.geometry)) cards.push(m); });
      const camSet = cams.map(camOf);
      const ck = camSig(camSet, '');
      for (const m of cards) {
        const lod = lodOf(ctx, m.material);
        const sg = ck + ':' + m.geometry.uuid + ':' + lod.range.join(',') + ':' + lod.swap.join(',') + ':' + lod.hero.join(',');
        let c = cached(m.uuid, sg);
        if (!c) { const r = cardSubset(m, camSet, lod); markTemporary(r.geometry); c = store(m.uuid, sg, [r.geometry], r.cards); } else stats.cached++;
        stats.cards.meshes++; stats.cards.verts += c.stats.verts; stats.cards.kept += c.stats.kept;
        undo.push({ kind: 'geo', m, geometry: m.geometry });
        m.geometry = c.geos[0];
        await yieldUI();
      }
    }
  } catch (e) { restore(); throw e; }
  mark('end');
  if (TR) { stats.trace = TR; TR = null; }
  stats.ms = Math.round(performance.now() - t0);
  return { restore, stats };
}

/** forget cached proxies (video dispose / memory) */
export function releaseFoliageCache() { for (const c of CACHE.values()) for (const g of c.geos) g.dispose(); CACHE.clear(); }
