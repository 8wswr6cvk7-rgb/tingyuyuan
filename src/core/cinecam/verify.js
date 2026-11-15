// =============================================================================
//  cinecam/verify.js — dev checks for the 运镜 shots (r4). Loaded on demand only (ctx.cinecam.checkClearance,
//  shots/r4/cinecam/tools/*.mjs). Not used by the running mode.
// =============================================================================
//  checkClearance: every shot is sampled along time (default every 1/30 s, handheld drift ON at full scale);
//  against the RENDERED scene geometry (every visible mesh incl. instanced foliage cards, roofs, water;
//  transient taaLayer content such as rain and drips excluded) it measures
//    * crossings: the camera segment between two samples passes through a surface (= clipping);
//    * clearance: nearest surface in 26 directions within `radius` (near plane is 0.05 m; < 0.12 m flags).
//  Geometry BVHs (three-mesh-bvh) are built lazily for meshes near each path and kept in a WeakMap.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

const bvhs = new WeakMap();
const skipped = new Set();
function bvhOf(geo, name) {
  let b = bvhs.get(geo);
  if (b === undefined) {
    try { b = new MeshBVH(geo, { maxLeafTris: 8 }); } catch (e) { b = null; skipped.add(`${name}: ${String(e.message || e).slice(0, 80)}`); }
    bvhs.set(geo, b);
  }
  return b;
}
const DIRS = (() => {
  const d = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) d.push(new THREE.Vector3(x, y, z).normalize());
  return d;
})();

function collect(ctx) {
  const out = [];
  ctx.scene.updateMatrixWorld(true);
  ctx.scene.traverseVisible((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    if (o.userData.taaLayer === true) return;                     // rain streaks, drips, splashes, koi, leaves
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!m || m.visible === false || m.colorWrite === false) return;   // shadow / occlusion proxies
    // participating media and helper shells are not surfaces a lens can hit
    if (/mist|fog|haze|cloud|volum|godray|rainocc|proxy/i.test(`${o.name} ${m.name || ''}`)) return;
    if (o.geometry.attributes.position.count < 3) return;
    const geo = o.geometry;
    if (geo.isInstancedBufferGeometry) { skipped.add(`${o.name || o.parent?.name}: InstancedBufferGeometry (shader instancing)`); return; }
    if (!geo.boundingBox) geo.computeBoundingBox();
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    const r = geo.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis();
    if (m.side === THREE.BackSide && r > 60) return;              // sky dome
    if (o.isInstancedMesh) {
      const n = o.count, boxes = new Float32Array(n * 6), mats = [];
      const im = new THREE.Matrix4(), bb = new THREE.Box3();
      for (let i = 0; i < n; i++) {
        o.getMatrixAt(i, im); im.premultiply(o.matrixWorld);
        bb.copy(geo.boundingBox).applyMatrix4(im);
        boxes.set([bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z], i * 6);
        mats.push(im.clone());
      }
      out.push({ o, inst: true, boxes, mats, name: o.name || o.parent?.name || 'inst' });
    } else {
      const bb = geo.boundingBox.clone().applyMatrix4(o.matrixWorld);
      out.push({ o, inst: false, box: bb, mat: o.matrixWorld.clone(), name: o.name || o.parent?.name || 'mesh' });
    }
  });
  return out;
}
const rootName = (o) => { let p = o; while (p.parent && p.parent.type !== 'Scene') p = p.parent; return p.name || '?'; };

// r8 (tour): the r6 TRUE LEAVES are shader-instanced (InstancedBufferGeometry, skipped by collect()). The trees module's
// path-tracing proxy (carrier mesh 'leaves_true_pm', userData.pmProxy(cams)) builds the world-space leaves + twigs the
// given cameras see, with the live view's LOD rules; six short-range cube cameras every ~0.8 m along the path give every
// leaf / twig within R + 0.6 m of the camera path. One BVH per shot; closest-point distance + segment raycasts.
function trueLeafGeometry(ctx, pts, R) {
  let carrier = null;
  ctx.scene.traverse((o) => { if (!carrier && o.name === 'leaves_true_pm' && typeof o.userData?.pmProxy === 'function') carrier = o; });
  if (!carrier) return { geo: null, note: 'no true-leaf carrier' };
  const F = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const cams = []; let last = null;
  const add = (p) => {
    for (const d of F) {
      const c = new THREE.PerspectiveCamera(100, 1, 0.01, R + 0.6);
      c.position.copy(p); c.up.set(0, d[1] ? 0 : 1, d[1] ? 1 : 0); c.lookAt(p.x + d[0], p.y + d[1], p.z + d[2]);
      c.updateMatrixWorld(); c.updateProjectionMatrix(); cams.push(c);
    }
  };
  for (const p of pts) { if (last && p.distanceTo(last) < 0.8) continue; last = p; add(p); }
  add(pts[pts.length - 1]);
  let res = null;
  try { res = carrier.userData.pmProxy(cams, { maxVerts: 4e7 }); } catch (e) { return { geo: null, note: 'proxy failed: ' + String(e.message || e).slice(0, 80) }; }
  const geo = res?.geometry || null;
  if (!geo || !geo.attributes?.position || geo.attributes.position.count < 3) return { geo: null, note: 'no leaves near the path' };
  return { geo, note: `${geo.attributes.position.count} leaf vertices, ${cams.length} cameras` };
}

export async function checkClearance(api, ctx, ids, opts = {}) {
  const dtS = opts.step ?? 1 / 30, R = opts.radius ?? 0.6, warn = opts.warn ?? 0.12;
  const hh = opts.handheld ?? true;
  const all = collect(ctx);
  const results = [];
  const inv = new THREE.Matrix4(), ray = new THREE.Ray(), wp = new THREE.Vector3(), tmpBox = new THREE.Box3();
  const t0 = performance.now();
  for (const id of ids) {
    const D = api.duration(id);
    const N = Math.max(2, Math.ceil(D / dtS));
    const pts = [];
    for (let i = 0; i <= N; i++) pts.push(api.evaluate(id, (i / N) * D, { handheld: hh }).position);
    // path bounds -> candidate meshes / instances
    const pb = new THREE.Box3().setFromPoints(pts).expandByScalar(R + 0.05);
    const cands = [];
    for (const e of all) {
      if (e.inst) {
        const list = [];
        for (let i = 0; i < e.mats.length; i++) {
          const b = e.boxes;
          if (b[i * 6] > pb.max.x || b[i * 6 + 3] < pb.min.x || b[i * 6 + 1] > pb.max.y || b[i * 6 + 4] < pb.min.y || b[i * 6 + 2] > pb.max.z || b[i * 6 + 5] < pb.min.z) continue;
          tmpBox.min.set(b[i * 6], b[i * 6 + 1], b[i * 6 + 2]); tmpBox.max.set(b[i * 6 + 3], b[i * 6 + 4], b[i * 6 + 5]);
          list.push({ e, box: tmpBox.clone(), mat: e.mats[i], inv: e.mats[i].clone().invert(), inst: i });
        }
        cands.push(...list);
      } else if (e.box.intersectsBox(pb)) cands.push({ e, box: e.box, mat: e.mat, inv: e.mat.clone().invert(), inst: -1 });
    }
    // world-space raycast against one candidate (returns world distance or Infinity)
    const cast = (c, origin, dir, far) => {
      const bvh = bvhOf(c.e.o.geometry, c.e.name);
      if (!bvh) return Infinity;
      ray.origin.copy(origin); ray.direction.copy(dir);
      ray.applyMatrix4(c.inv);
      const L = ray.direction.length(); ray.direction.divideScalar(L);
      const hit = bvh.raycastFirst(ray, THREE.DoubleSide, 0, far * L * 1.0001 + 1e-4);
      if (!hit) return Infinity;
      wp.copy(hit.point).applyMatrix4(c.mat);
      const d = wp.distanceTo(origin);
      return d <= far ? d : Infinity;
    };
    // r8: true leaves (see trueLeafGeometry); opts.leaves === false skips them
    let leafBvh = null, leafNote = null, leafMin = Infinity, leafAt = null;
    if (opts.leaves !== false) {
      const LG = trueLeafGeometry(ctx, pts, R); leafNote = LG.note;
      if (LG.geo) { try { leafBvh = new MeshBVH(LG.geo, { maxLeafTris: 8 }); } catch (e) { leafNote = 'leaf BVH failed: ' + String(e.message || e).slice(0, 60); } }
    }
    const LEAF = { e: { o: { parent: null, name: 'trees' }, name: 'true leaves' } }, _lt = { point: new THREE.Vector3(), distance: Infinity };
    let minClear = Infinity, minAt = null, crossings = [], near = [];
    const sb = new THREE.Box3(), seg = new THREE.Vector3(), sDir = new THREE.Vector3();
    for (let i = 0; i <= N; i++) {
      const p = pts[i];
      sb.min.copy(p).subScalar(R); sb.max.copy(p).addScalar(R);
      const local = cands.filter((c) => c.box.intersectsBox(sb));
      let best = Infinity, bestC = null;
      for (const c of local) for (const d of DIRS) { const h = cast(c, p, d, R); if (h < best) { best = h; bestC = c; } }
      // the pond surface is drawn by the water module's own pass (its mesh is hidden during the scene walk)
      if (ctx.layout?.isInPond?.(p.x, p.z)) { const dw = p.y - ctx.layout.WATER_Y; if (dw < best) { best = dw; bestC = { e: { o: { parent: null, name: 'water' }, name: 'pond surface' } }; } }
      if (leafBvh) {
        const h = leafBvh.closestPointToPoint(p, _lt, 0, R);
        if (h && h.distance < best) { best = h.distance; bestC = LEAF; }
        if (h && h.distance < leafMin) { leafMin = h.distance; leafAt = +((i / N) * D).toFixed(2); }
      }
      if (best < minClear) { minClear = best; minAt = { t: +((i / N) * D).toFixed(2), obj: bestC ? `${rootName(bestC.e.o)}/${bestC.e.name}` : null }; }
      if (best < warn) near.push({ t: +((i / N) * D).toFixed(2), d: +best.toFixed(3), obj: bestC ? `${rootName(bestC.e.o)}/${bestC.e.name}` : null });
      if (i > 0) {
        const q = pts[i - 1];
        seg.subVectors(p, q); const L = seg.length();
        if (L > 1e-5) {
          sDir.copy(seg).divideScalar(L);
          sb.makeEmpty().expandByPoint(p).expandByPoint(q).expandByScalar(0.01);
          for (const c of cands) {
            if (!c.box.intersectsBox(sb)) continue;
            const h = cast(c, q, sDir, L);
            if (h < Infinity) { crossings.push({ t: +((i / N) * D).toFixed(2), obj: `${rootName(c.e.o)}/${c.e.name}` }); break; }
          }
          if (leafBvh) {
            ray.origin.copy(q); ray.direction.copy(sDir);
            if (leafBvh.raycastFirst(ray, THREE.DoubleSide, 0, L)) crossings.push({ t: +((i / N) * D).toFixed(2), obj: 'trees/true leaves' });
          }
        }
      }
    }
    // compress the near list into ranges
    const ranges = [];
    for (const n of near) {
      const r = ranges[ranges.length - 1];
      if (r && n.t - r.t1 <= dtS * 1.5 + 1e-6 && r.obj === n.obj) { r.t1 = n.t; r.min = Math.min(r.min, n.d); } else ranges.push({ t0: n.t, t1: n.t, min: n.d, obj: n.obj });
    }
    results.push({ id, samples: N + 1, candidates: cands.length, minClear: +minClear.toFixed(3), minAt, crossings: crossings.slice(0, 20), crossingCount: crossings.length, nearRanges: ranges.slice(0, 20), ok: crossings.length === 0 && minClear >= warn,
      leaves: leafNote, leafMin: Number.isFinite(leafMin) ? +leafMin.toFixed(3) : null, leafAt });
    await new Promise((r) => setTimeout(r, 0));
  }
  return { ms: Math.round(performance.now() - t0), radius: R, warn, results, skipped: [...skipped].slice(0, 40) };
}

/**
 * Frame strip of a real-time playback: captures the canvas (scaled to `width`) whenever the sequence clock
 * passes one of `times` (sequence seconds). Use with ?cineclock=<fps> for frame-exact times.
 * Resolves with [{ T, shotId, t, url }] (JPEG data URLs).
 */
export function grabTimes(api, ctx, times, width = 480) {
  const want = [...times].sort((a, b) => a - b);
  const out = [];
  return new Promise((resolve) => {
    const fn = () => {
      if (!api.active || !want.length || !api.currentShotId) return;
      const T = api.sequenceTime;
      if (T + 1e-6 < want[0]) return;
      while (want.length && T + 1e-6 >= want[0]) want.shift();
      const src = ctx.renderer.domElement, h = Math.round(width * src.height / src.width);
      const c = document.createElement('canvas'); c.width = width; c.height = h;
      c.getContext('2d').drawImage(src, 0, 0, width, h);
      out.push({ T: +T.toFixed(3), shotId: api.currentShotId, t: +api.state.t.toFixed(3), url: c.toDataURL('image/jpeg', 0.88) });
      if (!want.length) { api.hooks.afterRender.splice(api.hooks.afterRender.indexOf(fn), 1); resolve(out); }
    };
    api.hooks.afterRender.push(fn);
  });
}
