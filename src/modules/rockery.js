// Hill rock masses, pond-shore rocks, feature stone, planters, stone shoots, stone table
//
// 叠石 — all rock work of 听雨园.
//  * rock library: ~23 procedural SDF rocks (太湖石 peaks/mounds/slabs/ledges/small, 黄石 blocks/slabs, 石笋), meshed with
//    Surface Nets in Web Workers at two resolutions (near / far LOD), instanced with varied rotation/scale/tint;
//    every instance switches LOD by camera distance (hysteresis) — two InstancedMesh draws per library rock
//  * bespoke compound masses: the east cliff of the hill (4 parts, stacked courses, overhang, water cave, pine fissure),
//    stratified outcrop bands on the hill flanks (planting ledges & crevices) and the NE water-source grotto
//    (黄石 lintel cleft over the pond's tip), clipped to the ground so nothing buried is meshed
//  * 峰石 「冠云」 on a granite plinth in a pebble bed; two 花台 rock planters with mossy soil; 石笋 groups; stone table
//  * shading: rockery/material.js — one shader program for every rock (kind per vertex)
import { createPool } from './rockery/pool.js';
import { loadRockeryPack } from '../core/baked.js';
import { makeRockMaterials, prepareGround, ROCK_FILL, CT_ROCK, CT_ON, groundGridAt, CJ, JN } from './rockery/material.js';
import { startContactField, CONTACT } from './contact/field.js';
import { buildRubble, RUBBLE_ON, ringOf } from './contact/rubble.js';
import { GEO_ON, prepContactGeo } from './contact/g9geo.js';
import { POCKET_ON, pathDistFn } from './contact/pockets.js';
import { buildPavilionTrench } from './contact/apron.js';
import { bakeRockRelief, ROCKPT_ON } from './contact/rockrelief.js';
import { LIBRARY } from './rockery/library.js';
import { planCompounds, planInstances } from './rockery/plan.js';
import { buildStoneTable, buildPebbleBed, buildPlanterBeds, buildPlinth } from './rockery/props.js';
import * as LAYOUT from '../layout.js';

export const meta = { name: 'rockery', label: '叠石', order: 20 };

const LOD_NEAR = 20;    // m: instances / masses closer than this use the fine mesh
const LOD_HYST = 1.5;

function toGeometry(THREE, p) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p.pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(p.normal, 3));
  g.setAttribute('aRock', new THREE.BufferAttribute(p.rock, 4));
  g.setAttribute('uv', new THREE.BufferAttribute(p.uv, 2));
  const nv = p.pos.length / 3;
  g.setIndex(new THREE.BufferAttribute(nv < 65535 ? new Uint16Array(p.index) : p.index, 1));
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

/**
 * Generation depends only on the site plan, so it starts as soon as this module is imported: the worker pool
 * spins up and meshes while the other modules are still being imported/built on the main thread.
 */
function startGeneration(layout) {
  const t0 = performance.now();
  const compounds = planCompounds(layout);
  const FEATURE = layout.ROCKS.featureStone;
  const jobs = [];
  for (const L of LIBRARY) jobs.push({ key: L.id, job: { kind: L.kind, spec: L.spec }, cost: (L.spec.res || 30) ** 2 * 60 });
  for (const C of compounds) {
    const b = C.spec.bounds, v = (b.max[0] - b.min[0]) * (b.max[2] - b.min[2]) / C.spec.cell ** 2;
    jobs.push({ key: C.key, job: { kind: 'compound', spec: C.spec }, cost: v * 40 });
  }
  jobs.push({ key: 'feature', job: { kind: 'feature', spec: { seed: 6, height: FEATURE.height, res: 262 } }, cost: 9e6 });
  jobs.push({ key: 'plinth', job: { kind: 'yellow', spec: { seed: 93, size: [1.3, 0.38, 1.02], res: 60, strata: false, cracks: 0, round: 0.12, flatTop: true, extra: 4, kind: 8 } }, cost: 2e5 });
  jobs.sort((a, b) => b.cost - a.cost);
  const pool = createPool();
  const res = {};
  let tFirst = 0;
  const promise = Promise.all(pool.runAll(jobs).map((pr, i) => pr.then((out) => { res[jobs[i].key] = out; if (!tFirst) tFirst = performance.now() - t0; })))
    .then(() => { pool.dispose(); return { res, compounds, workers: pool.size, firstMs: Math.round(tFirst), genMs: Math.round(performance.now() - t0) }; });
  promise.catch(() => pool.dispose());
  return promise;
}
let EARLY = null; // pre-baked dual rockery packs load in <600ms

/** Lowest drip lips of a mesh: vertices on downward-facing, open (not cave-deep) undersides, spread apart. */
function dripLips(p, matrix, n, minSep, THREE) {
  const cand = [];
  const pos = p.pos, nrm = p.normal, rock = p.rock;
  for (let i = 0; i < pos.length / 3; i += 3) {
    if (nrm[i * 3 + 1] > -0.75 || rock[i * 4] < 0.45) continue;
    cand.push(i);
  }
  const v = new THREE.Vector3();
  const pts = [];
  cand.sort((a, b) => pos[b * 3 + 1] - pos[a * 3 + 1]);
  for (const i of cand) {
    v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(matrix);
    if (pts.some((q) => q.distanceTo(v) < minSep)) continue;
    pts.push(v.clone());
    if (pts.length >= n) break;
  }
  return pts;
}

export async function build(ctx, root) {
  const { THREE, layout } = ctx;
  const t0 = performance.now();
  const debug = ctx.params.get('rkdebug');
  // r5 (CONTRACT 11.9): no synchronous stretch > ~200 ms - the ground / traffic texture is built in slices first, and the
  // build yields between its stages below
  // r6 s7: every yield records the synchronous stretch since the previous resume (stats.gaps, ms)
  let tMark = performance.now();
  const gaps = [], mark = () => { tMark = performance.now(); };
  const yieldNow = (tag) => { gaps.push((tag || gaps.length) + ':' + Math.round(performance.now() - tMark)); return (ctx.yield ? ctx.yield() : Promise.resolve()).then(mark); };
  await prepareGround(ctx);
  mark();
  const mats = makeRockMaterials(ctx);
  // r7 s3 contact (parity #7, ?ctrockpt): a baked tileable relief set for the PATH TRACER (RT is unchanged): the photo-mode
  // materials use it instead of the library pit normal map (userData.pmRockPT; carrier = photomode/materials.js, r7_s3_parity)
  if (false && ROCKPT_ON) {
    try {
      const rr = bakeRockRelief(ctx.renderer);
      if (rr) { for (const m of [mats.taihu, mats.feature]) m.userData.pmRockPT = { noLibNormal: true, relief: rr }; mats.yellow.userData.pmRockPT = { noLibNormal: true, relief: null }; }
      console.log('[contact] rock relief ' + JSON.stringify({ ms: rr?.ms, tileM: rr?.tileM }));
    } catch (err) { console.warn('[contact] rock relief failed', err); }
  }
  const LIB = Object.fromEntries(LIBRARY.map((L) => [L.id, L]));
  const FEATURE = layout.ROCKS.featureStone;
  const matOf = (kind) => (kind === 'yellow' ? mats.yellow : mats.taihu);

  // ------------------------------------------------------------------ generated meshes (workers, started at import)
  let G = null;
  const tBaked = performance.now();
  const packId = ctx.quality?.rockPack || 'lo';
  const bakedRes = ctx.params?.get('nobake') === '1' ? null : await loadRockeryPack(packId);
  if (bakedRes) {
    const genMs = Math.round(performance.now() - tBaked);
    G = { res: bakedRes, compounds: planCompounds(layout), workers: 0, firstMs: genMs, genMs };
    console.log(`[rockery] loaded pre-baked ${packId} pack (${Object.keys(bakedRes).length} meshes) in ${genMs} ms`);
  }
  if (!G && EARLY) { try { G = await EARLY; } catch (e) { console.warn('[rockery] early generation failed, retrying', e); } EARLY = null; }
  if (!G) G = await startGeneration(layout);
  mark();
  const { res, compounds } = G;
  const geo = {}, geoLo = {};
  for (const k in res) { geo[k] = toGeometry(THREE, res[k]); geoLo[k] = res[k].lo ? toGeometry(THREE, res[k].lo) : geo[k]; }
  await yieldNow('geo');
  const stats = { workers: G.workers, waitMs: Math.round(performance.now() - t0), firstMs: G.firstMs, genMs: G.genMs, parts: {} };
  for (const k in res) stats.parts[k] = { tris: res[k].tris, lo: res[k].lo?.tris, ms: Math.round(res[k].ms) };

  if (debug === 'lib') return debugLibrary(ctx, root, ctx.params.get('rklod') === 'far' ? geoLo : geo, mats, LIB, matOf);

  const lodSets = [], lodMasses = [];
  const tagRock = (m, extra = {}) => ctx.tag(m, { terrainFeature: true, ...extra });

  // ------------------------------------------------------------------ instanced rocks (near + far LOD per library rock)
  const dims = {};
  for (const L of LIBRARY) { const bb = geo[L.id].boundingBox; dims[L.id] = [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z]; }
  const { rocks, soils } = planInstances(layout, dims, compounds);
  await yieldNow('plan');
  // r3: rock footprints for the planting module (moss / fern skirts at every soil contact). Land stones only.
  //   { x, z, r: footprint radius (m), y: ground at the centre, top, zone, kind: 'taihu'|'yellow'|'shoot', compound?: key }
  {
    const fp = [];
    for (const R of rocks) {
      if (/^(shore|shoreW|ji)$/.test(R.zone)) continue;
      const d = dims[R.id];
      fp.push({ x: R.p[0], z: R.p[2], r: 0.45 * Math.max(d[0] * R.s[0], d[2] * R.s[2]), y: layout.groundHeight(R.p[0], R.p[2]), top: R.p[1] + d[1] * R.s[1], zone: R.zone, kind: LIB[R.id].kind });
    }
    for (const C of compounds) for (const st of C.spec.stones) {
      const g = layout.groundHeight(st.c[0], st.c[2]);
      if (st.c[1] - st.h[1] > g + 0.05 || st.c[1] + st.h[1] < g + 0.05 || g < layout.WATER_Y + 0.05) continue;   // touches the soil
      fp.push({ x: st.c[0], z: st.c[2], r: 0.9 * Math.max(st.h[0], st.h[2]), y: g, top: st.c[1] + st.h[1], zone: 'compound', kind: st.t === 'y' ? 'yellow' : 'taihu', compound: C.key });
    }
    ctx.registry.rockFootprints = fp;
  }
  const byId = new Map();
  for (const R of rocks) { if (!byId.has(R.id)) byId.set(R.id, []); byId.get(R.id).push(R); }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  // r7 s3 contact (?ctbed=<k>, DEFAULT OFF, client choice: it re-poses approved compositions): stones bedded in a slope lean
  // with it. Hill / path / accent stones turn k of the way (default .5) from upright toward the ground normal about their base,
  // so the burial line follows the slope instead of a horizontal cut through an inclined ground ('pushed straight in')
  const ctBedV = ctx.params.get('ctbed'), CT_BED = ctBedV === null || ctBedV === '0' ? 0 : (+ctBedV > 0 ? Math.min(1, +ctBedV) : 0.5);
  const bedUP = new THREE.Vector3(0, 1, 0), bedN = new THREE.Vector3(), bedQ = new THREE.Quaternion(), bedQ0 = new THREE.Quaternion();
  const bed = (R, qq) => {
    if (!CT_BED || !/^(ring|flank|path|accent|group)$/.test(R.zone)) return qq;
    const x = R.p[0], z = R.p[2], d = 0.3, gh = layout.groundHeight;
    bedN.set(-(gh(x + d, z) - gh(x - d, z)) / (2 * d), 1, -(gh(x, z + d) - gh(x, z - d)) / (2 * d)).normalize();
    bedQ.setFromUnitVectors(bedUP, bedN);
    return qq.premultiply(bedQ0.identity().slerp(bedQ, CT_BED));
  };
  let instTris = 0, instTrisLo = 0;
  const rocksGroup = new THREE.Group(); rocksGroup.name = 'rocks'; root.add(rocksGroup);
  for (const [id, list] of byId) {
    const L = LIB[id];
    const n = list.length;
    const hi = new THREE.InstancedMesh(geo[id], matOf(L.kind), n);
    const lo = new THREE.InstancedMesh(geoLo[id], matOf(L.kind), n);
    hi.name = 'rock_' + id; lo.name = 'rock_' + id + '_far';
    // r7 s3 junction (?ctjunction): the stone's size per instance (bounding radius, m) - the soil band scales with it (8-25 cm)
    const szH = JN && geoLo[id] !== geo[id] ? new THREE.InstancedBufferAttribute(new Float32Array(n), 1) : null, szL = szH ? new THREE.InstancedBufferAttribute(new Float32Array(n), 1) : null;
    if (szH) { geo[id].setAttribute('aRkSz', szH); geoLo[id].setAttribute('aRkSz', szL); }
    const M = new Float32Array(n * 16), C = new Float32Array(n * 3), cen = new Float32Array(n * 3), rad = new Float32Array(n);
    const bs = geo[id].boundingSphere;
    list.forEach((R, k) => {
      e.set(R.pitch, R.yaw, R.roll, 'YXZ'); q.setFromEuler(e); bed(R, q);
      s.set(R.s[0], R.s[1], R.s[2]); p.set(R.p[0], R.p[1], R.p[2]);
      m4.compose(p, q, s); m4.toArray(M, k * 16);
      hi.setMatrixAt(k, m4); lo.setMatrixAt(k, m4);
      const v = 0.88 + 0.22 * R.tint, h = (R.tint * 7.3) % 1 - 0.5;
      col.setRGB(v * (1 + 0.03 * h), v, v * (1 - 0.04 * h));
      col.toArray(C, k * 3);
      hi.setColorAt(k, col); lo.setColorAt(k, col);
      const c = bs.center.clone().applyMatrix4(m4); c.toArray(cen, k * 3);
      rad[k] = bs.radius * Math.max(R.s[0], R.s[1], R.s[2]);
      if (szH) { szH.array[k] = rad[k]; szL.array[k] = rad[k]; }
      // collision proxy: footprint cylinder (slightly inset), base -> top
      const d = dims[id];
      const rr = 0.42 * Math.min(d[0] * R.s[0], d[2] * R.s[2]);
      const top = R.p[1] + d[1] * R.s[1];
      if (top - layout.groundHeight(R.p[0], R.p[2]) > 0.18 && rr > 0.08) ctx.collision.addCylinder(R.p[0], R.p[2], rr, R.p[1], top);
    });
    for (const im of [hi, lo]) { im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; im.computeBoundingBox(); im.computeBoundingSphere(); }
    lo.count = 0; lo.visible = false;
    const small = L.cls === 'small';
    const noReflSmall = small && !!ctx.quality?.pondReflLean;
    tagRock(hi, small ? { noCastShadow: true, ...(noReflSmall ? { noReflect: true } : {}) } : {});
    tagRock(lo, small ? { noCastShadow: true, noPointShadow: true, ...(noReflSmall ? { noReflect: true } : {}) } : { noPointShadow: true });
    rocksGroup.add(hi, lo);
    instTris += (geo[id].index.count / 3) * n; instTrisLo += (geoLo[id].index.count / 3) * n;
    lodSets.push({ hi, lo, n, M, C, cen, rad, near: new Uint8Array(n).fill(1), sig: -1, szH, szL });
  }

  await yieldNow('inst');
  // ------------------------------------------------------------------ compound masses (cliff, outcrops, inlet grotto)
  // single-instance InstancedMeshes: they share the instanced rock shader program (fewer programs to compile)
  let compTris = 0;
  const one = new THREE.Matrix4();
  const massMesh = (g, mat, name, color = 1) => {
    const m = new THREE.InstancedMesh(g, mat, 1);
    m.setMatrixAt(0, one); m.setColorAt(0, col.setRGB(color, color, color));
    m.name = name; m.computeBoundingBox(); m.computeBoundingSphere();
    return m;
  };
  for (const C of compounds) {
    const hi = massMesh(geo[C.key], matOf(C.mat === 'yellow' ? 'yellow' : 'taihu'), C.key);
    const lo = massMesh(geoLo[C.key], matOf(C.mat === 'yellow' ? 'yellow' : 'taihu'), C.key + '_far');
    lo.visible = false;
    tagRock(hi, { noPointShadow: true }); tagRock(lo, { noPointShadow: true });
    root.add(hi, lo);
    compTris += geo[C.key].index.count / 3;
    lodMasses.push({ hi, lo, box: geo[C.key].boundingBox.clone(), near: true });
    for (const st of C.spec.stones) {  // proxies for the exposed stones
      const g = layout.groundHeight(st.c[0], st.c[2]);
      const top = st.c[1] + st.h[1];
      if (top < g + 0.25) continue;
      ctx.collision.addCylinder(st.c[0], st.c[2], 0.8 * Math.min(st.h[0], st.h[2]), Math.max(st.c[1] - st.h[1], g - 0.3), top);
    }
  }
  // drips from the overhang lips and the grotto lintel (weather spawns falling drops there)
  for (const line of compounds.drips || []) ctx.addDripPoints(line, { rate: 0.4, source: 'rockery' });
  const inlet = compounds.find((c) => c.key === 'inlet');
  if (inlet?.drip) ctx.addDripPoints(inlet.drip, { rate: 0.6, source: 'rockery' });

  await yieldNow('comp');
  // ------------------------------------------------------------------ 峰石 「冠云」 on its plinth in a pebble bed
  {
    // ?rkfeat=dx,dz,scale: placement study (debug only; the real position is layout.ROCKS.featureStone)
    const fOff = (ctx.params.get('rkfeat') || '').split(',').map(Number);
    const fx = FEATURE.pos[0] + (fOff[0] || 0), fz = FEATURE.pos[1] + (fOff[1] || 0), fS = fOff[2] || 1;
    const pb = geo.plinth.boundingBox;
    const sink = 0.12;
    // r3b: hand-dressed granite block (library stone_granite: 4K, parallax, EDGE chips, GRIME), same footprint / top as the
    // old SDF plinth (its bounding box sets the size)
    const pc = pb.getCenter(new THREE.Vector3()).applyAxisAngle(new THREE.Vector3(0, 1, 0), -2.45).add(new THREE.Vector3(fx, -sink, fz));
    buildPlinth(ctx, root, mats.dressed, { size: [(pb.max.x - pb.min.x) * 0.93, pb.max.y - pb.min.y, (pb.max.z - pb.min.z) * 0.93], center: [pc.x, pc.y, pc.z], yaw: -2.45 });
    const topY = pb.max.y - sink;
    // the broad, pierced face (local z) looks at the hall's main door; the crown leans away from the door axis
    const door = layout.hallToWorld(0, 0, layout.HALL.openings.frontDoors.zr);
    const yaw = Math.atan2(door[0] - fx, door[2] - fz);
    const fm = new THREE.Matrix4().compose(new THREE.Vector3(fx + 0.04, topY - 0.06, fz - 0.02), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)), new THREE.Vector3(fS, fS, fS));
    const hiF = new THREE.InstancedMesh(geo.feature, mats.feature, 1), loF = new THREE.InstancedMesh(geoLo.feature, mats.feature, 1);
    for (const im of [hiF, loF]) { im.setMatrixAt(0, fm); im.setColorAt(0, col.setRGB(1, 1, 1)); im.computeBoundingBox(); im.computeBoundingSphere(); tagRock(im); root.add(im); }
    hiF.name = 'featureStone'; loF.name = 'featureStone_far'; loF.visible = false;
    lodMasses.push({ hi: hiF, lo: loF, box: geo.feature.boundingBox.clone().applyMatrix4(fm), near: true, far: 32 });
    const pebbleMat = mats.taihu;   // pebbles: kind 6 -> instance colour (shares the rock program)
    buildPebbleBed(ctx, root, mats.dressed, [fx, fz], { inner: Math.max(pb.max.x, pb.max.z) * 0.78, outer: 0.93, pebbleMat });
    ctx.collision.addCylinder(fx, fz, 0.78, -0.05, 0.3);   // bed inside the curb (courtyard POI stands 1.08 m away)
    ctx.collision.addCylinder(fx + 0.1, fz, 0.42, 0.2, topY + FEATURE.height);
    ctx.addDripPoints(dripLips(res.feature, fm, 5, 0.35, THREE), { rate: 0.25, source: 'rockery' });
  }

  await yieldNow('feat');
  // ------------------------------------------------------------------ planters, table
  buildPlanterBeds(ctx, root, soils, mats.taihu);
  await yieldNow('plant');
  buildStoneTable(ctx, root, mats.dressed, layout.ROCKS.stoneTable.pos);
  await yieldNow('table');

  // ------------------------------------------------------------------ r6 (a5-arch#1): porch-lamp fill at night
  // No extra lights (the lamp budget is core's): the rock shader adds a faint wrapped bounce of the lamps' CURRENT output
  // (0 by day, follows each lamp's own ignition). Lamps are registered by other modules during the build, so the outdoor
  // lamps nearest 冠云 are (re)picked every 120 frames; positions / intensities are copied every frame (4 lamps).
  {
    const F = ROCK_FILL, fpos = new THREE.Vector3(FEATURE.pos[0], 1.6, FEATURE.pos[1]), wp = new THREE.Vector3();
    F.uRkFillK.value = ctx.params.has('rknofill') ? 0 : parseFloat(ctx.params.get('rkfill') || '2.4');
    F.uRkDbg.value = parseFloat(ctx.params.get('rkdbg') || '0');   // r6 s5/s6 debug: bitmask of relief terms to switch off
    if (ctx.params.has('rkdbg')) window.__rkFill = F;
    let pick = [], frame = 0;
    ctx.onUpdate(() => {
      const lamps = ctx.lights?.lamps;
      if (!lamps || !F.uRkFillK.value) return;
      if (frame++ % 120 === 0) {
        pick = lamps.filter((r) => r.light && !r.interior).map((r) => ({ r, d: r.light.getWorldPosition(wp).distanceTo(fpos) }))
          .filter((o) => o.d < 8).sort((a, b) => a.d - b.d).slice(0, 4);
        stats.fillLamps = pick.map((o) => o.r.light.name + ':' + o.d.toFixed(1));
      }
      for (let i = 0; i < 4; i++) {
        const o = pick[i];
        if (!o) { F.uRkFillC.value[i].setRGB(0, 0, 0); continue; }
        o.r.light.getWorldPosition(wp);
        F.uRkFillP.value[i].set(wp.x, wp.y, wp.z, o.r.light.distance || 0);
        F.uRkFillC.value[i].copy(o.r.light.color).multiplyScalar(o.r.light.intensity);
      }
    });
  }

  // ------------------------------------------------------------------ LOD switching (camera distance, hysteresis)
  const camP = new THREE.Vector3(), last = new THREE.Vector3(1e9, 1e9, 1e9), tmpM = new THREE.Matrix4(), tmpC = new THREE.Color();
  let lastScale = 1.0;
  const updateLOD = () => {
    ctx.camera.getWorldPosition(camP);
    const lScale = ctx.quality?.zeroLossOpt ? (ctx.lodScale || 1) : 1;
    if (camP.distanceToSquared(last) < 0.09 && Math.abs(lScale - lastScale) < 0.04) return;
    last.copy(camP); lastScale = lScale;
    const baseNear = (ctx.quality?.rockLodNear ?? LOD_NEAR) * lScale;
    for (const S of lodSets) {
      let nh = 0, nl = 0, sig = 0;
      for (let k = 0; k < S.n; k++) {
        const d = Math.hypot(S.cen[k * 3] - camP.x, S.cen[k * 3 + 1] - camP.y, S.cen[k * 3 + 2] - camP.z) - S.rad[k];
        if (S.near[k] && d > baseNear + LOD_HYST) S.near[k] = 0; else if (!S.near[k] && d < baseNear - LOD_HYST) S.near[k] = 1;
        if (S.near[k]) sig = (Math.imul(sig, 31) + k + 1) | 0;
      }
      if (sig === S.sig) continue;
      S.sig = sig;
      for (let k = 0; k < S.n; k++) {
        tmpM.fromArray(S.M, k * 16); tmpC.fromArray(S.C, k * 3);
        const im = S.near[k] ? S.hi : S.lo, slot = S.near[k] ? nh++ : nl++;
        im.setMatrixAt(slot, tmpM); im.setColorAt(slot, tmpC);
        if (S.jbA && S.near[k]) S.jbA.array[slot] = S.jb[k];   // ROCK JOINS (?ctjoin): each hi slot's first texel in the join data
        if (S.szH) (S.near[k] ? S.szH : S.szL).array[slot] = S.rad[k];   // junction band size
      }
      if (S.jbA) S.jbA.needsUpdate = true;
      if (S.szH) { S.szH.needsUpdate = true; S.szL.needsUpdate = true; }
      S.hi.count = nh; S.lo.count = nl; S.hi.visible = nh > 0; S.lo.visible = nl > 0;
      for (const im of [S.hi, S.lo]) { im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; }
    }
    for (const Mm of lodMasses) {
      const d = Mm.box.distanceToPoint(camP), lim = Math.min(Mm.far ?? LOD_NEAR, baseNear);
      if (Mm.near && d > lim + LOD_HYST) Mm.near = false; else if (!Mm.near && d < lim - LOD_HYST) Mm.near = true;
      Mm.hi.visible = Mm.near; Mm.lo.visible = !Mm.near;
    }
  };
  ctx.onUpdate(updateLOD);

  // r5 (reqs#1) dev check: count the ACTIVE samplers of the rock programs once (three warns on every draw when a program
  // needs more texture units than MAX_TEXTURE_IMAGE_UNITS, vertex + fragment counted together; Chrome then stops reporting
  // real WebGL errors after 256). One log line at frame 12, never per frame. The rock program is at 14 with every FX (was 17).
  {
    let frames = 0;
    const names = new Set([mats.taihu.name, mats.feature.name, mats.yellow.name, mats.dressed.name]);
    ctx.onUpdate(() => {
      if (++frames !== 12) return;   // shots render ~24-30 frames
      try {
        const r = ctx.renderer, gl = r.getContext(), max = r.capabilities.maxTextures;
        const ST = new Set([gl.SAMPLER_2D, gl.SAMPLER_CUBE, gl.SAMPLER_3D, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_2D_ARRAY_SHADOW,
          gl.SAMPLER_CUBE_SHADOW, gl.INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_2D, gl.INT_SAMPLER_3D, gl.UNSIGNED_INT_SAMPLER_3D, gl.INT_SAMPLER_2D_ARRAY, gl.UNSIGNED_INT_SAMPLER_2D_ARRAY]);
        const seen = {};
        for (const p of r.info.programs || []) {
          if (!names.has(p.name) || !p.program) continue;
          const n = gl.getProgramParameter(p.program, gl.ACTIVE_UNIFORMS);
          let c = 0;
          for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(p.program, i); if (u && ST.has(u.type)) c += u.size; }
          seen[p.name] = Math.max(seen[p.name] || 0, c);
          if (c > max) console.warn(`[rockery] program '${p.name}' needs ${c} texture units, GPU max ${max}`);
        }
        stats.samplers = seen;
        console.log('[rockery] samplers ' + JSON.stringify(seen) + ' max ' + max);
      } catch (e) { /* GL query failed: dev check only */ }
    });
  }

  // r7 s3 contact (M5): rubble at the feet of the stones that stand in soil (?ctrubble) - contact rings from the far-LOD meshes
  if (CT_ON && (RUBBLE_ON || POCKET_ON)) {   // p1: ?ctpocket reads the same contact rings (the rubble group stays hidden without ?ctrubble)
    try {
      const items = [], shoreItems = [];
      for (const [id, list] of byId) {
        const L = LIB[id];
        for (const R of list) {
          if (GEO_ON && /^(shore|shoreW|ji)$/.test(R.zone)) { e.set(R.pitch, R.yaw, R.roll, 'YXZ'); q.setFromEuler(e); bed(R, q); s.set(R.s[0], R.s[1], R.s[2]); p.set(R.p[0], R.p[1], R.p[2]); shoreItems.push({ geo: geoLo[id], matrix: new THREE.Matrix4().compose(p, q, s), kind: L.kind === 'yellow' ? 'yellow' : 'taihu' }); }
          if (/^(shore|shoreW|ji)$/.test(R.zone)) continue;
          e.set(R.pitch, R.yaw, R.roll, 'YXZ'); q.setFromEuler(e); bed(R, q); s.set(R.s[0], R.s[1], R.s[2]); p.set(R.p[0], R.p[1], R.p[2]);
          items.push({ geo: geoLo[id], matrix: new THREE.Matrix4().compose(p, q, s), kind: L.kind === 'yellow' ? 'yellow' : 'taihu' });
        }
      }
      for (const C of compounds) items.push({ geo: geoLo[C.key], matrix: null, kind: C.mat === 'yellow' ? 'yellow' : 'taihu' });
      // the hill stair treads (terrain's merged 'paving_step' mesh): grit and washed soil at the riser feet / step ends.
      // Terrain builds concurrently (order 10): wait for it (bounded) - it never waits on the rockery
      for (let i = 0; i < 900 && !ctx.report?.modules?.terrain; i++) await (ctx.yield ? ctx.yield() : new Promise((r) => setTimeout(r, 16)));
      const stepMesh = ctx.scene?.getObjectByName?.('paving_step');
      if (stepMesh?.geometry) { stepMesh.updateMatrixWorld(true); items.push({ geo: stepMesh.geometry, matrix: stepMesh.matrixWorld.clone(), kind: 'granite' }); }
      // own scene root 'contact': the plants module renders the whole 'rockery' root as its rock-height map (rubble there
      // re-scattered the approved planting round every stone); the tracer converts every root but weather / matboard
      let croot = ctx.scene.children.find((c) => c.name === 'contact');
      if (!croot) { croot = new THREE.Group(); croot.name = 'contact'; ctx.scene.add(croot); }
      const rb = await buildRubble(ctx, croot, items, mats, { yield: () => yieldNow('rubble'), coarseAt: groundGridAt });
      // r7 s3 contact G9 (?ctgeo, DEFAULT OFF): contact GEOMETRY (contact/g9geo.js) - rings now; built after the joins bake (seams) or now
      if (GEO_ON) {
        const gin = prepContactGeo(ctx, items, shoreItems, ringOf, pathDistFn, groundGridAt);
        if (!CJ) import('./contact/g9geo.js').then((G) => G.buildContactGeo(ctx, { ...gin, seam: null, mats, yieldNow: () => yieldNow('g9') })).catch((err) => console.warn('[contact] g9 geometry failed', err));
      }
      ctx.registry.ctMats = { taihu: mats.taihu };   // the rock material for loose pieces: contact/micro.js (?ctmicro) and parity's photomode/gtarget.js patch (the rubble uses it too)
      // GROUND step 3 (?ctjunction, DEFAULT OFF): the stone materials opt in to the RVT-style junction blend (contact/junction.js);
      // the PT side (parity groundpt.js) reads this marker - keep it stable: { cls: JUNCTION_CLASS id, name }
      if (ctx.params.has('ctjunction') && ctx.params.get('ctjunction') !== '0') {
        mats.taihu.userData.pmJunction = { cls: 0, name: 'taihu' }; mats.feature.userData.pmJunction = { cls: 0, name: 'taihu' };
        mats.yellow.userData.pmJunction = { cls: 1, name: 'yellow' };
        // sampler guard (planner rule): after the first frames, count each junction program's fragment samplers; drop the junction
        // from any program that failed to link or exceeds the limit (console line); re-check once after that
        const VO = ['uRkGround', 'uCtAlb', 'uRkJoin'];   // vertex-stage samplers (the join data is read per vertex)
        let gf = 0;
        ctx.onUpdate(() => {
          gf++;
          if (gf !== 30 && gf !== 150 && gf !== 270) return;
          import('./contact/junction.js').then((J) => {
            const rocks = [mats.taihu, mats.feature, mats.yellow];
            const list = [...rocks.map((mat) => ({ mat, vertexOnly: VO })), ...(ctx.registry.ctJnMats || [])];
            ctx.registry.ctJnGuard = J.junctionGuard(ctx.renderer, list, 3);
            // level 2 (?ctjunction=2): matint's mtGroundAt for the ROCKS, once, only where the guard measured room for +3 samplers
            const reg = ctx.registry.mtGroundAt;
            if (gf === 30 && reg) {   // 11-10: every junction page (matint's mtGroundAt confirmed on the GPU)
              const tex = reg.capture ? reg.capture() : true;
              const up = rocks.filter((m) => m.userData.ctJnRoom && !m.userData.ctJnOff);
              if (tex) for (const m of up) { m.userData.ctJnLvl = 2; m.needsUpdate = true; }
              console.log('[contact] junction level 2 ' + JSON.stringify({ capture: !!tex, rocks: up.map((m) => m.name) }));
            }
          });
        });
      }
      stats.rubble = rb.stats;
      CONTACT.setters.push((o) => { if ('rubble' in o) rb.group.visible = !!+o.rubble && RUBBLE_ON; return { rubble: rb.group.visible }; });
      if (rb.pocketGroup) CONTACT.setters.push((o) => { if ('pocket' in o) rb.pocketGroup.visible = !!+o.pocket; return { pocket: rb.pocketGroup.visible }; });
    } catch (err) { console.warn('[contact] rubble failed', err); stats.rubbleError = String(err); }
  }
  // r7 s3 contact ROCK-TO-ROCK JOINS (?ctjoin with the junction): the seam bake in a worker, applied as data (contact/joins_page.js)
  if (CJ) import('./contact/joins_page.js').then((M) => M.startRockJoins(ctx, { lodSets, geo, geoLo, res, compounds, mats, yieldNow: () => yieldNow('joins') }))
    .catch((err) => { console.warn('[contact] joins failed', err); stats.joinsError = String(err); });
  // r7 s3 contact: the hill pavilion's pebble drip trench + soil berm (?ctapron; the brick / kerb part is in hexpavilion.js)
  try {
    let croot2 = ctx.scene.children.find((c) => c.name === 'contact');
    if (!croot2) { croot2 = new THREE.Group(); croot2.name = 'contact'; ctx.scene.add(croot2); }
    const ap = buildPavilionTrench(ctx, croot2, mats);   // 'contact' root: the planting keeps its approved layout and grows over the berm
    if (ap) { stats.apron = ap.stats; CONTACT.setters.push((o) => { if ('apron' in o) ap.group.visible = !!+o.apron; return { apron: ap.group.visible }; }); }
  } catch (err) { console.warn('[contact] apron failed', err); stats.apronError = String(err); }
  // r7 s3 contact (M5): the contact field (?ctfield, built on the first frames) and the in-page rock-foot switch (?ctrock)
  ctx.registry.rockMats = mats;
  if (CT_ON) startContactField(ctx);
  CONTACT.setters.push((o) => {
    if (!CT_ON) return { rock: 'not compiled (page needs ?ctrock)' };
    const u = CT_ROCK.uCtRk.value;
    if ('rock' in o) u.x = +o.rock;
    if (o.rockQ) u.set(u.x, ...o.rockQ);
    if (o.soil) CT_ROCK.uCtSoil.value.set(...o.soil);
    return { rock: u.toArray() };
  });
  stats.instances = rocks.length; stats.sunk = rocks.sunk; stats.footprints = ctx.registry.rockFootprints.length;
  stats.instTris = Math.round(instTris); stats.instTrisFar = Math.round(instTrisLo);
  stats.compTris = Math.round(compTris);
  stats.featureTris = geo.feature.index.count / 3;
  stats.zones = rocks.reduce((a, r) => { a[r.zone] = (a[r.zone] || 0) + 1; return a; }, {});
  gaps.push('end:' + Math.round(performance.now() - tMark)); stats.gaps = gaps.join(' ');
  stats.buildMs = Math.round(performance.now() - t0);
  root.userData.rockStats = stats;
  stats.slowest = Object.entries(stats.parts).sort((a, b) => b[1].ms - a[1].ms).slice(0, 5).map(([k, v]) => k + ':' + v.ms).join(' ');
  stats.hc = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 0;
  console.log('[rockery] ' + JSON.stringify({ ...stats, parts: undefined }));
  if (ctx.params.has('rkprof')) console.log('[rockery] parts ' + JSON.stringify(stats.parts));
  // r6 s7 (CONTRACT 11.9): end on a yield, so core's post-build work (rain occlusion, tags) starts in a fresh task (the build's
  // last stretch + core's next step made one 295-352 ms task labelled 叠石)
  await (ctx.yield ? ctx.yield() : Promise.resolve());
}

function debugLibrary(ctx, root, geo, mats, LIB, matOf) {
  const { THREE } = ctx;
  const rowX = { taihu: -14, yellow: -14, shoot: -14 };
  const rowZ = { taihu: -6.4, yellow: -3.4, shoot: -4.8 };
  for (const id in LIB) {
    const L = LIB[id], g = geo[id];
    const w = g.boundingBox.max.x - g.boundingBox.min.x;
    rowX[L.kind] += w / 2 + 0.25;
    const m = new THREE.InstancedMesh(g, matOf(L.kind), 1);
    m.setMatrixAt(0, new THREE.Matrix4().makeTranslation(rowX[L.kind], 0, rowZ[L.kind]));
    m.setColorAt(0, new THREE.Color(1, 1, 1));
    root.add(m);
    rowX[L.kind] += w / 2 + 0.25;
  }
  const f = new THREE.InstancedMesh(geo.feature, mats.feature, 1);
  f.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-5.2, 0, -5.0));
  f.setColorAt(0, new THREE.Color(1, 1, 1));
  root.add(f);
}
