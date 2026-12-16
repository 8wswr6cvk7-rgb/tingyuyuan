// Trees 嘉木 — every specimen tree in layout.SPECIMENS (except bananas → plants module), fill trees
// for framing/backdrops, and borrowed-scenery groves beyond the walls.
// Procedural skeletons per species (trees/species.js), GPU bark textures, a worker-painted 4096² leaf atlas
// at true leaf scale (+ per-leaf normal/translucency atlas, coverage-preserving mips), curved alpha-to-coverage
// cards and willow whip ribbons with crown-bent normals, voxel cone-traced crown occlusion, shared wind,
// AO-prepass twins for every foliage/bark material.
// r3b: true leaf geometry near the visitor paths (one InstancedMesh: blades + twigs + petioles + litter, swapped with
// the cards by camera distance), rain drops at leaf tips, hierarchical gust wind, library SSS sheet translucency,
// de-perfection (broken limbs, dead twigs, dead leaves, bark wounds, capped pruning cuts, fallen leaves).
import * as THREE from 'three';
import { buildLeafAtlas, buildBladeAtlas } from './trees/leaf_atlas.js';
import { markTrueLeaves, deperfectTree, buildTrueLeaves, makeTLPagedMesh, makeTLDataTexture, PAGE, TL_TREES } from './trees/leaves3d.js';
import { makeLeafProxy } from './trees/pm_proxy.js';
import { buildBarkTextures } from './trees/bark_tex.js';
import { makeBarkMaterial, makeLeafMaterial, makePrepass, LOD, TL_U, SCARS } from './trees/tree_mats.js';
import { BLADE } from './trees/leaf_atlas.js';
import { Buf, appendBark, appendLeaves, splatLeaves, COMP } from './trees/mesh.js';
import { SPECIES_CFG, WIND_CLASSES, speciesClass, growTree } from './trees/species.js';
import { planBackground, growBackgroundTree } from './trees/background.js';
import { FoliageGrid } from './trees/crown_ao.js';
import { windShadows } from '../core/wind.js';
import { distToPolyline, pointInPolygon } from '../core/util.js';
import { loadGeoPack, freeAfterUpload } from '../core/baked.js';

export const meta = { name: 'trees', label: '嘉木', order: 40 };

// r3b: leaf translucency through the library's thin-sheet SSS (transmittance = albedo x colour x strength x per-leaf mask)
const LEAF_SSS = { color: 0xe4f28c, strength: 1.3, forward: 0.65, power: 5 };

// Extra trees chosen for composition (framing, backdrop masses, depth layering).
const FILL = [
  { sp: 'camphor', pos: [-16.6, -19.3], height: 12.5, note: 'evergreen mass rising behind the west end of the hall roof' },
  { sp: 'zelkova', pos: [1.8, -18.2], height: 11.0, note: '榉 backdrop behind the study / north wall' },
  { sp: 'pine', pos: [4.7, -19.9], height: 5.6, lean: [-0.45, 0.3], avoid: [9.0, -20.6], avoidR: 3.6, firstLimb: 0.42, note: '听松: pine beside the half-pavilion, leaning away so the pavilion stays open' },
  { sp: 'camphor', pos: [25.4, 2.6], height: 10.5, note: 'dark evergreen backdrop behind the hill pavilion' },
  { sp: 'zelkova', pos: [24.6, 18.4], height: 8.0, note: 'SE corner mass (kept low: it sits right under the default overview camera)' },
  { sp: 'hackberry', pos: [-24.4, 17.6], height: 11.0, note: 'SW corner, frames the water pavilion from the south' },
  { sp: 'maple', pos: [-26.0, 3.4], height: 3.6, variant: 'green', note: 'west court, against the white wall' },
  { sp: 'maple', pos: [20.4, 1.8], height: 3.4, variant: 'orange', note: 'hill north slope, beside the stone steps' },
];

/**
 * Volumes where branches/leaves must not grow (gardeners keep these clear): head room over paths,
 * the courtyard and bridges; building bodies (hall, pavilions, corridor); the faces of walls; and the
 * sightlines from the default overview camera to the hall, pond, bridge and water pavilion.
 * Returns fn(x, y, z, groundY) -> true if blocked.
 */
function makeBlockFn(layout) {
  const { HALL, WATER_PAVILION: WP, WALL_PAVILION: HP, PAVILION, CORRIDOR, WALLS, PATHS, COURTYARD, BRIDGES, GARDEN, POIS, SHOT_VIEWS } = layout;
  const boxes = [[WP.minX - 0.9, WP.maxX + 0.9, WP.minZ - 0.9, WP.maxZ + 0.9, 5.0], [HP.minX - 0.8, HP.maxX + 0.8, HP.minZ - 0.5, HP.maxZ + 1.0, 4.6]];
  const paths = PATHS.map((p) => ({ pts: p.pts, r: p.width / 2 + 0.25, bb: bbox(p.pts, p.width / 2 + 0.3) }));
  const bridges = Object.values(BRIDGES).map((b) => ({ pts: b.path, r: b.width / 2 + 0.3, bb: bbox(b.path, b.width / 2 + 0.4) }));
  const corr = { pts: CORRIDOR.path, bb: bbox(CORRIDOR.path, 1.4) };
  const inner = { pts: WALLS.inner.path, bb: bbox(WALLS.inner.path, 0.6) };
  function bbox(pts, m) { let a = 1e9, b = -1e9, c = 1e9, d = -1e9; for (const [x, z] of pts) { a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, z); d = Math.max(d, z); } return [a - m, b + m, c - m, d + m]; }
  const inBB = (bb, x, z) => x > bb[0] && x < bb[1] && z > bb[2] && z < bb[3];
  const eaveY = HALL.floorY + HALL.eave.edgeY, ridgeY = HALL.floorY + HALL.purlins[3].y + 0.35;
  // view corridors (cones from the overview cameras to the key elements)
  const cams = [POIS.overview.pos, SHOT_VIEWS.overviewHigh?.pos].filter(Boolean);
  const targets = [
    [[(WP.minX + WP.maxX) / 2, 1.6, (WP.minZ + WP.maxZ) / 2], 3.0],   // 临漪榭
    [[-10.5, 0.0, 4.6], 2.6], [[-11.0, 0.0, 8.4], 2.0],                // 曲桥
    [[-13.0, -0.5, 6.2], 3.0],                                          // west bay
    [[2.0, -0.5, 4.0], 4.5], [[7.5, -0.5, 5.5], 3.0],                  // pond, lotus
    [[HALL.center[0], 2.4, HALL.center[1] + 5.5], 4.2], [[HALL.center[0], 5.0, HALL.center[1]], 5.5],   // hall front + roof
    [[-5.2, 1.6, -5.0], 2.4],                                           // courtyard / feature stone
    [[CORRIDOR.path[CORRIDOR.path.length - 1][0], 2.0, 0.5], 2.0],     // corridor south end
  ];
  const cones = [];
  for (const c of cams) for (const [t, R] of targets) {
    const ax = [t[0] - c[0], t[1] - c[1], t[2] - c[2]]; const L = Math.hypot(...ax);
    cones.push({ c, d: ax.map((v) => v / L), L, R });
  }
  const inCone = (x, y, z) => {
    for (const k of cones) {
      const px = x - k.c[0], py = y - k.c[1], pz = z - k.c[2];
      const t = px * k.d[0] + py * k.d[1] + pz * k.d[2];
      if (t < k.L * 0.12 || t > k.L * 0.985) continue;
      const qx = px - k.d[0] * t, qy = py - k.d[1] * t, qz = pz - k.d[2] * t;
      const rr = 0.4 + (k.R - 0.4) * (t / k.L);
      if (qx * qx + qy * qy + qz * qz < rr * rr) return true;
    }
    return false;
  };
  return (x, y, z, gy, lvl = 99) => {
    const xr = x - HALL.center[0], zr = z - HALL.center[1];
    if (Math.abs(xr) < 7.0 && Math.abs(zr) < 5.7) {
      const roofY = ridgeY + (eaveY - ridgeY) * Math.min(1, Math.abs(zr) / HALL.eave.edgeZ);
      if (y < roofY + 0.45) return true;
    }
    for (const b of boxes) if (x > b[0] && x < b[1] && z > b[2] && z < b[3] && y < b[4]) return true;
    const dp = Math.hypot(x - PAVILION.center[0], z - PAVILION.center[1]);   // 攒尖 roof: eave tips ~2.9 m out at y~7.2-7.7, finial ~10.6
    if (dp < 3.2 && y < 10.95 - (10.95 - 7.75) * Math.min(1, dp / 2.9)) return true;
    if (y < WALLS.height + 0.35) {
      if (Math.abs(x - GARDEN.minX) < 0.45 || Math.abs(x - GARDEN.maxX) < 0.45 || Math.abs(z - GARDEN.minZ) < 0.45 || Math.abs(z - GARDEN.maxZ) < 0.45) return true;
    }
    if (y < WALLS.inner.height + 0.35 && inBB(inner.bb, x, z) && distToPolyline(x, z, inner.pts) < 0.5) return true;
    if (y < CORRIDOR.floorY + CORRIDOR.height + 1.3 && inBB(corr.bb, x, z) && distToPolyline(x, z, corr.pts) < CORRIDOR.width / 2 + 0.45) return true;
    const head = y - gy;
    if (head < 2.15) {
      if (pointInPolygon(x, z, COURTYARD.poly)) return true;
      for (const p of paths) if (inBB(p.bb, x, z) && distToPolyline(x, z, p.pts) < p.r) return true;
      for (const b of bridges) if (inBB(b.bb, x, z) && distToPolyline(x, z, b.pts) < b.r) return true;
    }
    if (lvl >= 1 && y > 2.5 && inCone(x, y, z)) return true;     // view corridors: limbs stop at the corridor edge (no bare sticks)
    return false;
  };
}

export async function build(ctx, root) {
  const { layout } = ctx;
  const T0 = performance.now();
  const timing = {};
  // r5 (CONTRACT 11.9): give the main thread back every ~80 ms of synchronous work (cold loads froze the page)
  let tY = performance.now();
  const breathe = async (force = false) => { if (ctx.yield && (force || performance.now() - tY > 80)) { await ctx.yield(); tY = performance.now(); } };
  const atlasP = buildLeafAtlas();                     // painting starts in workers right away
  const useTL = ctx.params.has('treeTL') ? ctx.params.get('treeTL') !== '0' : (ctx.quality?.trueLeaves ?? false);
  const bladeP = useTL ? buildBladeAtlas() : Promise.resolve(null);
  COMP.on = !!ctx.post?.gtao;
  // Fast path: load pre-baked tree bark & leaf-card geometries (0s CPU growth / voxel AO!)
  if (!useTL && ctx.params?.get('nobake') !== '1') {
    const packId = ctx.quality?.geoPack || 'lo';
    const barkNames = [...new Set(Object.values(SPECIES_CFG).map((c) => c.bark))];
    const [tg, atlas, barkTex] = await Promise.all([
      loadGeoPack(`./baked/geo/trees_${packId}.bin.gz`),
      atlasP,
      buildBarkTextures(ctx.renderer, barkNames),
    ]);
    if (tg) {
      const tG0 = performance.now();
      const barkMats = {}, leafMats = {};
      const nrmOpt = ctx.params.has('treeNrm') ? { nrmScale: parseFloat(ctx.params.get('treeNrm')) } : {};
      const getBarkMat = (type, cls) => {
        const k = type + '|' + cls;
        if (!barkMats[k]) {
          const W = WIND_CLASSES[cls] || WIND_CLASSES.canopy;
          barkMats[k] = makeBarkMaterial(ctx, barkTex[type] || barkTex.fine, { name: k, amp: W.amp, freq: W.freq });
          barkMats[k].userData.prepass = makePrepass(ctx, barkMats[k]);
        }
        return barkMats[k];
      };
      const getLeafMat = (cls) => {
        if (!leafMats[cls]) {
          const W = WIND_CLASSES[cls] || WIND_CLASSES.canopy;
          leafMats[cls] = makeLeafMaterial(ctx, atlas, { name: cls, amp: W.amp, flutter: W.flutter, freq: W.freq, specOcc: W.specOcc, sss: LEAF_SSS, ...nrmOpt });
          leafMats[cls].userData.prepass = makePrepass(ctx, leafMats[cls], atlas.color);
        }
        return leafMats[cls];
      };
      let nTris = 0;
      for (const mName of (tg.meta.meshes || [])) {
        const g = tg.geos[mName]; if (!g) continue;
        // Guard against pre-baked windBr=(0,0,0,0) from upstream stem._br NaN sanitization
        const _wb = g.getAttribute('windBr');
        if (_wb) { const _wa = _wb.array; for (let _k = 3; _k < _wa.length; _k += 4) if (_wa[_k] === 0) _wa[_k] = -1; }
        if (ctx.quality?.zeroLossOpt) freeAfterUpload(g);
        nTris += (g.index ? g.index.count : g.attributes.position.count) / 3;
        if (mName === 'bark_background') {
          const bm = makeBarkMaterial(ctx, barkTex.fine, { name: 'background', amp: 0.05, freq: 0.5 });
          const m = new THREE.Mesh(g, bm); m.name = mName;
          ctx.tag(m, { noRainOcc: true, noCastShadow: true, noAO: true, noPointShadow: true });
          root.add(m);
        } else if (mName === 'leaves_background') {
          const lm = makeLeafMaterial(ctx, atlas, { name: 'background', translAmb: 0.12, amp: 0.12, flutter: 0.0, freq: 0.45, nrmScale: 0.6, dirAO: 0.3, sss: LEAF_SSS });
          const m = new THREE.Mesh(g, lm); m.name = mName; windShadows(m);
          ctx.tag(m, { foliage: true, noPointShadow: true, noCastShadow: true });
          root.add(m);
        } else if (mName.startsWith('bark_')) {
          const rest = mName.slice(5);
          const sep = rest.lastIndexOf('_');
          const type = rest.slice(0, sep), cls = rest.slice(sep + 1);
          const bm = getBarkMat(type, cls);
          const m = new THREE.Mesh(g, bm); m.name = mName; windShadows(m);
          ctx.tag(m, { noRainOcc: true }); m.userData.prepassMaterial = bm.userData.prepass;
          root.add(m);
        } else if (mName.startsWith('leaves_')) {
          const cls = mName.slice(7);
          const lm = getLeafMat(cls);
          const m = new THREE.Mesh(g, lm); m.name = mName; windShadows(m);
          ctx.tag(m, { foliage: true }); m.userData.prepassMaterial = lm.userData.prepass;
          root.add(m);
        }
      }
      for (const d of (tg.meta.drips || [])) {
        ctx.addDripPoints?.(d.pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), d.opts);
      }
      for (const c of (tg.meta.trunks || [])) ctx.collision.addCylinder(c[0], c[1], c[2], c[3], c[4]);
      LOD.uTreeCam.value.copy(ctx.camera.position);
      ctx.onUpdate(() => {
        LOD.uTreeCam.value.copy(ctx.camera.position);
        TL_U.uTLWet.value = ctx.env.uniforms.uWetness.value;
      });
      console.log(`[trees] loaded pre-baked ${packId} geo (${(tg.meta.meshes||[]).length} meshes, ${Math.round(nTris)} tris) in ${Math.round(performance.now() - tG0)} ms`);
      return;
    }
  }
  const blockFn = makeBlockFn(layout);
  let t = performance.now();
  const barkTypes = [...new Set(Object.values(SPECIES_CFG).map((c) => c.bark))];
  if (!barkTypes.includes('fine')) barkTypes.push('fine');
  const barkTexP = buildBarkTextures(ctx.renderer, barkTypes, { w: 1024, h: 2048, precompile: ctx.precompile, yieldFn: ctx.yield, gpuIdle: ctx.gpuIdle });   // r3b: 1707 px/m (0.59 mm / px) for 0.6 m close-ups

  // ---------------------------------------------------------------- plan
  const plan = [];
  for (const s of layout.SPECIMENS) {
    if (s.sp === 'banana') continue;
    const p = { ...s };
    if (s.sp === 'maple') p.variant = s.pos[0] > 12 && s.pos[1] < 5 ? 'red' : s.pos[0] < 0 ? 'red' : 'orange';
    if (s.sp === 'pine' && s.lean && Math.hypot(s.lean[0], s.lean[1]) > 0.6) { // cliff pine: root it in the cliff face, lean over the water
      p.cliff = true; p.baseY = layout.groundHeight(p.pos[0], p.pos[1]) - 0.05;
      if (p.baseY < 0.6) { p.pos = [s.pos[0] + 0.5, s.pos[1]]; p.baseY = layout.groundHeight(p.pos[0], p.pos[1]) - 0.05; }
    }
    if (s.sp === 'pine' && !p.cliff) { p.lean = [-0.15, -0.35]; p.avoid = layout.PAVILION.center; p.avoidR = 3.0; }
    plan.push(p);
  }
  for (const f of FILL) {
    const p = { ...f };
    if (!layout.isClear(p.pos[0], p.pos[1], 0.6)) {
      let best = null;
      for (let r = 0.4; r < 3 && !best; r += 0.4) for (let a = 0; a < 6.28; a += 0.5) {
        const x = f.pos[0] + Math.cos(a) * r, z = f.pos[1] + Math.sin(a) * r;
        if (layout.isClear(x, z, 0.6)) { best = [x, z]; break; }
      }
      if (best) p.pos = best; else continue;
    }
    plan.push(p);
  }

  // ---------------------------------------------------------------- grow
  t = performance.now();
  const trees = [];
  await breathe(true);
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i];
    try { const T = growTree(ctx, { ...p, blockFn }, i); T.spec = p; trees.push(T); }
    catch (e) { console.error('[trees] failed to grow', p.sp, p.pos, e); }
    await breathe();
  }
  timing.grow = Math.round(performance.now() - t);
  // r3b de-perfection: broken limbs, dead twigs / leaf clusters, bark wounds (before any geometry is built)
  const dp = { broken: 0, deadTwigs: 0, scars: 0 };
  if (ctx.params.get('treeDeperf') !== '0') trees.forEach((T, i) => { try { const d = deperfectTree(T, 9100 + i * 31); dp.broken += d.broken; dp.deadTwigs += d.deadTwigs; dp.scars += d.scars; } catch (e) { console.warn('[trees] deperfect failed', T.sp, e); } });
  { // wound table (<= 48) + per-stem codes (two wounds per stem at most)
    let k = 0;
    for (const T of trees) for (const q of T.scars || []) {
      if (k >= 48) break;
      SCARS.uScarA.value[k].set(q.c.x, q.c.y, q.c.z, q.w); SCARS.uScarB.value[k].set(q.ax.x, q.ax.y, q.ax.z, q.h);
      const st = q.stem, c = st.scarCode || 0;
      if (c < 64) st.scarCode = c ? c + (k + 1) * 64 : k + 1;
      k++;
    }
    dp.scarTable = k;
  }
  if (ctx.params.has('treeDpDbg')) window.__treesDbg = trees;   // fix2: stem inspection from tools (debug only)
  if (ctx.params.has('treeDpDbg')) for (const T of trees) for (const q of T.scars || []) console.log('[trees] scar', T.sp, q.c.x.toFixed(2), q.c.y.toFixed(2), q.c.z.toFixed(2), 'out', q.out.x.toFixed(2), q.out.z.toFixed(2), 'h', q.h.toFixed(2), 'w', q.w.toFixed(3));
  await breathe(true);
  let bgTrees = [];
  try { if (!ctx.params.has('treeNoBg')) bgTrees = planBackground(layout).map((p) => growBackgroundTree(layout, p, { cards: ctx.params.has('treeBgCards') || !useTL })); /* fix1: true-leaf crowns (cards only for A/B) */ } catch (e) { console.error('[trees] background failed', e); }

  t = performance.now();
  const atlas = await atlasP;
  timing.atlasWait = Math.round(performance.now() - t); timing.atlas = Math.round(atlas.ms); timing.atlasWorkers = atlas.workerMs;
  if (ctx.params.has('treeAtlas')) {
    const c = atlas.debugCanvas(ctx.params.get('treeAtlas') === 'n' ? 'normal' : 'color'); c.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:900px;z-index:99;background:#7a8a8a';
    document.body.appendChild(c);
  }

  // ---------------------------------------------------------------- crown occlusion grid (all garden trees)
  await breathe(true);
  t = performance.now();
  let grid = null;
  try {
    const mn = new THREE.Vector3(1e9, 1e9, 1e9), mx = new THREE.Vector3(-1e9, -1e9, -1e9);
    for (const T of trees) {
      for (const lf of T.leaves) if (!lf.added) { mn.min(lf.p); mx.max(lf.p); }   // fix2: bare-tail shoots (lf.added) do not occlude: every
      // pre-existing leaf keeps its AO and with it its random draws (the drop test reads the AO)
      for (const rb of T.ribbons) for (const p of rb.pts) { mn.min(p); mx.max(p); }
    }
    if (mn.x < mx.x) {
      grid = new FoliageGrid(mn, mx, 0.3);
      for (const T of trees) { splatLeaves(grid, T, atlas.coverage); await breathe(); }
      grid.build(5);
      await breathe(true);
      grid.buildField(1, 0.3);
    }
  } catch (e) { console.error('[trees] crown AO failed', e); grid = null; }
  timing.ao = Math.round(performance.now() - t);
  if (grid && ctx.params.has('treeAOdbg')) {
    const line = []; for (let y = 2; y <= 14; y += 1) line.push(grid.field(5.8, y, 17.2).toFixed(2) + '/' + grid.sample(5.8, y, 17.2, 0).toFixed(1));
    let sum = 0, n = 0; const h = new Array(10).fill(0);
    for (const T of trees) for (const lf of T.leaves) { const v = grid.field(lf.p.x, lf.p.y, lf.p.z); sum += v; n++; h[Math.min(9, Math.floor(v * 10))]++; }
    console.log('[trees] aoDbg line', line.join(' '), 'mean', (sum / n).toFixed(3), 'hist', JSON.stringify(h.map((v) => Math.round(v / n * 100))), 'dims', grid.nx, grid.ny, grid.nz);
  }

  await breathe(true);
  const barkTex = await barkTexP;
  t = performance.now();
  const blades = await bladeP;
  timing.bladeWait = Math.round(performance.now() - t); if (blades) timing.blades = Math.round(blades.paintMs);
  let tlSel = null;
  // (r6: tlChunks is declared with the true-leaf build below)
  if (blades) {
    // r6: EVERY garden card with a blade species becomes true leaves (no near-path / hero / POI selection any more)
    tlSel = markTrueLeaves(trees);
    const tw = blades.twig;
    TL_U.uTwigUV.value.set((tw.x0 + BLADE.CELL / 2) / blades.W, (tw.y0 + BLADE.CELL - 8) / blades.H, BLADE.CELL * 0.4 / blades.W, (BLADE.CELL - 16) / blades.H);
  }
  if (ctx.params.has('treeBands')) { const v = ctx.params.get('treeBands').split(',').map(Number); if (v.length >= 2 && v.every(Number.isFinite)) TL_U.uTLlod.value.set(v[0], v[1], TL_U.uTLlod.value.z, v[2] ?? TL_U.uTLlod.value.w); }   // ?treeBands=B0,B1[,P0]
  if (ctx.params.has('treeNeedle')) TL_U.uTLneedle.value = parseFloat(ctx.params.get('treeNeedle')) || 0;   // fix1 A/B
  if (ctx.params.has('treeThin')) { const v = parseFloat(ctx.params.get('treeThin')); if (Number.isFinite(v)) TL_U.uTLlod.value.w = v; }   // ?treeThin=P0 px (0 = never thin)
  if (blades && ctx.params.has('treeBlade')) {
    const c = document.createElement('canvas'); c.width = blades.W; c.height = blades.H;
    const L0 = blades.color.mipmaps[0]; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(L0.data.buffer.slice(0)), L0.width, L0.height), 0, 0);
    c.style.cssText = 'position:fixed;left:0;top:0;height:100vh;z-index:99;background:#7a8a8a'; document.body.appendChild(c);
  }
  timing.bark = Math.round(barkTex._ms); timing.barkCompile = Math.round(barkTex._compileMs);

  // ---------------------------------------------------------------- materials: shared per wind class (leaves) and per
  // bark type x wind class (bark); species colour / moss / lichen / translucency / roughness ride on vertex attributes
  const col3 = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  const barkMats = {}, leafMats = {};
  const nrmOpt = ctx.params.has('treeNrm') ? { nrmScale: parseFloat(ctx.params.get('treeNrm')) } : {};
  const getBarkMat = (type, cls) => {
    const k = type + '|' + cls;
    if (!barkMats[k]) {
      const W = WIND_CLASSES[cls];
      barkMats[k] = makeBarkMaterial(ctx, barkTex[type], { name: k, amp: W.amp, freq: W.freq });
      barkMats[k].userData.prepass = makePrepass(ctx, barkMats[k]);
    }
    return barkMats[k];
  };
  const getLeafMat = (cls) => {
    if (!leafMats[cls]) {
      const W = WIND_CLASSES[cls];
      leafMats[cls] = makeLeafMaterial(ctx, atlas, { name: cls, amp: W.amp, flutter: W.flutter, freq: W.freq, specOcc: W.specOcc, sss: LEAF_SSS, ...nrmOpt });
      leafMats[cls].userData.prepass = makePrepass(ctx, leafMats[cls], atlas.color);
    }
    return leafMats[cls];
  };
  const speciesParams = (sp) => {
    const c = SPECIES_CFG[sp], cls = speciesClass(sp), W = WIND_CLASSES[cls], L = c.leaf || {};
    const lc = L.color !== undefined ? new THREE.Color(L.color).r : 1;
    return {
      cls,
      bark: { tint: col3(c.barkColor), mix: [c.moss, c.lichen], young: col3(c.young), ws: c.barkWind.amp / W.amp },
      leaf: { param: [L.transl ?? 0.55, L.under ?? 0.16, L.roughness ?? 0.55, L.sheen ?? 1], color: lc, ws: c.wind.amp / W.amp },
    };
  };

  // ---------------------------------------------------------------- meshes: one leaf mesh per wind class, one bark mesh
  // per (bark type, class): the whole garden draws in ~19 meshes (draw calls are the one hard constraint)
  t = performance.now();
  const barkBufs = {}, leafBufs = {};
  const stats = { meshes: 0, barkTris: 0, leafTris: 0, cards: 0, ribbons: 0, per: {} };
  for (const T of trees) {
    const P = speciesParams(T.sp), c = SPECIES_CFG[T.sp];
    const bk = c.bark + '|' + P.cls;
    const bb = barkBufs[bk] || (barkBufs[bk] = new Buf());
    const lb = leafBufs[P.cls] || (leafBufs[P.cls] = new Buf());
    appendBark(bb, T, grid, P.bark); await breathe(); appendLeaves(lb, T, grid, { ...P.leaf, tlSkip: !!blades });
    stats.cards += T.leaves.length; stats.ribbons += T.ribbons.length;
    const ps = stats.per[T.sp] || (stats.per[T.sp] = { n: 0, cards: 0, stems: 0, ribbons: 0 });
    ps.n++; ps.cards += T.leaves.length; ps.stems += T.stems.length; ps.ribbons += T.ribbons.length;
    await breathe();
  }
  for (const [k, bb] of Object.entries(barkBufs)) {
    if (!bb.n) continue;
    const [type, cls] = k.split('|'); const bm = getBarkMat(type, cls);
    const mesh = new THREE.Mesh(bb.geometry(), bm); mesh.name = `bark_${type}_${cls}`;
    windShadows(mesh); ctx.tag(mesh, { noRainOcc: true }); mesh.userData.prepassMaterial = bm.userData.prepass; root.add(mesh);
    stats.meshes++; stats.barkTris += bb.idx.length / 3;
  }
  for (const [cls, lb] of Object.entries(leafBufs)) {
    if (!lb.n) continue;
    const lm = getLeafMat(cls);
    const mesh = new THREE.Mesh(lb.geometry(), lm); mesh.name = `leaves_${cls}`;
    windShadows(mesh); ctx.tag(mesh, { foliage: true }); mesh.userData.prepassMaterial = lm.userData.prepass; root.add(mesh);
    stats.meshes++; stats.leafTris += lb.idx.length / 3;
  }
  timing.mesh = Math.round(performance.now() - t);
  // ---------------------------------------------------------------- r6: true leaf geometry for every garden tree
  // (+ willow whips, + litter, + tip drops). r6 g7 PAGED INSTANCES: one RGBA32UI data texture of 64-byte records in
  // 2.5 m blocks (leaves3d.js); FIVE meshes draw the whole garden from per-frame page lists (tlUpdate below):
  // b0 / b1 / b2 = the three LOD templates for the main camera (frustum-culled blocks, front to back), cast = band-2
  // quads of every block for shadow maps, planar reflections and probes (thinned harder), drops = tip drops < 6 m.
  const tlChunks = [];   // (r6 g7: no chunks any more; kept empty for old probes)
  const _cp = new THREE.Vector3();
  let tm = null, tlCarrier = null, tlCarrierGeo = null, TLS = null;
  if (blades) {
    t = performance.now();
    try {
      await breathe(true);
      let t1 = performance.now();
      const tl = await buildTrueLeaves(ctx, trees.concat(bgTrees.filter((T) => T.bgClumps)), blades, grid, { bgFrom: trees.length, yieldFn: ctx.yield ? () => ctx.yield() : null, maxPerCard: parseInt(ctx.params.get('treeTLmax') || '56', 10), litter: ctx.params.get('treeLitter') !== '0', coverage: atlas.coverage, drops: ctx.params.get('treeDrops') !== '0' });
      timing.tlBuild = Math.round(performance.now() - t1); t1 = performance.now();
      const tb = tl.tables;
      tb.cells.forEach((c, i) => { if (c) TL_U.uTLcell.value[i].set(c[0], c[1], c[2], c[3]); });
      tb.trees.forEach((c, i) => { if (i < TL_TREES) TL_U.uTLtree.value[i].set(c[0], c[1], c[2], c[3]); });
      tb.crowns.forEach((c, i) => { if (i < TL_TREES) TL_U.uTLcrown.value[i].set(c[0], c[1], c[2], c[3]); });
      if (tb.trees.length > TL_TREES) console.warn('[trees] tree table overflow', tb.trees.length);
      tb.params.forEach((c, i) => { if (i < 24) TL_U.uTLprm.value[i].set(c[0], c[1], c[2], c[3]); });
      TL_U.uSunDir = ctx.env.uniforms.uSunDir;
      // the record texture: uploaded one 16 MB layer at a time with a yield in between (CONTRACT 11.9)
      const tex = makeTLDataTexture(tl.data);
      TL_U.uTLdata.value = tex;
      // r6 h8: each layer waits for the GPU (fence) before the next one is queued: the GPU process needs seconds for
      // the 17 x 16 MB integer layers and the next synchronous GL call (a program link in the background groves)
      // otherwise blocked the main thread for ~4.4 s (CONTRACT 11.9)
      let gpuMs = 0;
      for (let L = 0; L < tl.data.layers; L++) {
        tex.addLayerUpdate(L); tex.needsUpdate = true;
        try { ctx.renderer.initTexture(tex); } catch (e) { console.warn('[trees] tlData upload', e); }
        if (ctx.gpuIdle) gpuMs += await ctx.gpuIdle(); else await breathe(true);
        await breathe(true);
      }
      timing.tlUpload = Math.round(performance.now() - t1); timing.tlUploadGpu = Math.round(gpuMs); t1 = performance.now();
      tm = makeLeafMaterial(ctx, { color: blades.color, normal: blades.normal, W: blades.W, H: blades.H }, { name: 'true', trueLeaf: true, amp: 0.1, flutter: 0.02, freq: 0.6, specOcc: 0.6, nrmScale: 0.8, sss: LEAF_SSS, dbg: ctx.params.has('treeTLdbg') });
      tm.userData.prepass = makePrepass(ctx, tm, blades.color);
      await breathe(true);
      const capL = tl.stats.pages + 4;
      const isMain = (cam) => { _cp.setFromMatrixPosition(cam.matrixWorld); return _cp.distanceToSquared(LOD.uTreeCam.value) <= 0.25; };
      const mkList = (tpl, name, opt) => {
        const mesh = makeTLPagedMesh(tpl, capL, tm, name);
        const L = { mesh, geo: mesh.geometry, attr: mesh.geometry.getAttribute('tlPage'), A: mesh.geometry.getAttribute('tlPage').array, n: 0 };
        windShadows(mesh);
        if (opt.cast) {
          // shadow maps / planar reflections / probes (cameras other than the main one); nothing in main-camera passes
          ctx.tag(mesh, { foliage: true, noPointShadow: true });
          // a prepass twin too: the core prepass HIDES foliage without one, and the shadow map is rendered inside that
          // first renderer.render call of the frame (it then drew no leaves at all); in the prepass it draws nothing
          mesh.userData.prepassMaterial = tm.userData.prepass;
          mesh.onBeforeRender = (r_, s_, cam) => { L.geo.instanceCount = isMain(cam) ? 0 : L.n * PAGE; };
          mesh.onBeforeShadow = () => { L.geo.instanceCount = (L.nSh ?? L.n) * PAGE; };   // fix1: background-grove pages (listed last) cast no shadow
        } else {
          ctx.tag(mesh, { foliage: true, noCastShadow: true, noPointShadow: true });
          mesh.userData.prepassMaterial = tm.userData.prepass;
          mesh.onBeforeRender = (r_, s_, cam) => { L.geo.instanceCount = isMain(cam) ? L.n * PAGE : 0; };
        }
        mesh.userData.pmProxy = () => ({ hide: true });   // the photo proxy carrier below stands in for every leaf mesh
        root.add(mesh);
        stats.meshes++;
        return L;
      };
      TLS = {
        blocks: tl.blocks, drops: tl.drops, data: tl.data, tex,
        b0: mkList(0, 'leaves_true_b0', {}), b1: mkList(1, 'leaves_true_b1', {}), b2: mkList(2, 'leaves_true_b2', {}),
        cast: mkList(2, 'leaves_true_cast', { cast: true }), dr: mkList(3, 'leaf_drops', {}),
        D: new Float32Array(tl.blocks.length), vis: [], sig: new Float64Array(24).fill(NaN), frames: 0,
      };
      timing.tlMeshes = Math.round(performance.now() - t1);
      // photo / video path tracing: one carrier mesh (never drawn: culled empty geometry) hands the tracer the final
      // world-space leaves the photo cameras see (trees/pm_proxy.js, spec in trees/LEAVES_r6.md)
      const carrier = new THREE.Mesh(new THREE.BufferGeometry(), tm);
      carrier.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, -1000, 0], 3));
      carrier.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1], 3)); carrier.geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0], 2));   // same program as the leaves (no FLAT_SHADED variant)
      carrier.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, -1000, 0), 0.01);
      carrier.name = 'leaves_true_pm'; carrier.frustumCulled = true;
      ctx.tag(carrier, { foliage: true, noCastShadow: true, noPointShadow: true, noReceiveShadow: true });
      // pmProxy stripped (path-tracer only)
      root.add(carrier);
      tlCarrier = carrier; tlCarrierGeo = carrier.geometry;
      stats.tl = { ...tl.stats, sel: tlSel };
    } catch (e) { console.error('[trees] true leaves failed', e); TLS = null; }
    timing.trueLeaves = Math.round(performance.now() - t);
  }
  stats.deperf = dp;
  if (ctx.params.has('treeAOdbg')) { // debug: AO histogram of leaf vertices
    const h = new Array(10).fill(0); let n = 0;
    root.traverse((o) => { if (o.isMesh && o.name.startsWith('leaves_')) { const a = o.geometry.attributes.leafAO.array; for (let i = 0; i < a.length; i += 3) { h[Math.min(9, Math.floor(a[i] * 10))]++; n++; } } });
    console.log('[trees] leafAO hist', JSON.stringify(h.map((v) => Math.round(v / n * 100))));
  }

  // ---------------------------------------------------------------- leaf-tip drip sources for the weather module
  // (rain collects on the exposed lower leaves of the crown shell and drips from their tips; willow: whip ends).
  // Sources are named by species (never the bare word 'trees', which weather reads as 'all species covered').
  try {
    const rnd = ctx.rand(9191), bySp = {};
    const N = { willow: 18, hackberry: 14, camphor: 14, zelkova: 12, wingnut: 10, ginkgo: 10, maple: 9, magnolia: 8, osmanthus: 7, loquat: 7, pine: 6, crapemyrtle: 5, crabapple: 5, pomegranate: 4, plum: 4, wintersweet: 4, podocarpus: 3 };
    for (const T of trees) {
      const want = N[T.sp] ?? 4, pts = bySp[T.sp] || (bySp[T.sp] = []);
      if (T.ribbons.length) {
        for (let k = 0; k < want; k++) { const rb = T.ribbons[Math.floor(rnd() * T.ribbons.length)]; pts.push(rb.pts[rb.pts.length - 1].clone()); }
        continue;
      }
      const cy = T.env ? T.env.c.y : T.base.y + T.H * 0.5;
      const lo = T.base.y + Math.min(1.6, T.H * 0.3), hi = cy + T.H * 0.08;
      let cand = T.leaves.filter((lf) => lf.p.y < hi && lf.p.y > lo && (!grid || grid.field(lf.p.x, lf.p.y, lf.p.z) > 0.55));
      if (cand.length < want) cand = T.leaves.filter((lf) => lf.p.y < hi && lf.p.y > lo);
      for (let k = 0; k < want && cand.length; k++) {
        const lf = cand[Math.floor(rnd() * cand.length)];
        pts.push(new THREE.Vector3(lf.p.x + lf.ax.x * lf.h * 0.9, lf.p.y + lf.ax.y * lf.h * 0.9 - lf.droop * lf.h, lf.p.z + lf.ax.z * lf.h * 0.9));
      }
    }
    for (const [sp, pts] of Object.entries(bySp)) if (pts.length) ctx.addDripPoints?.(pts, { rate: sp === 'willow' ? 0.45 : 0.32, source: sp + ' leaf tips (' + (SPECIES_CFG[sp]?.label || '') + ')' });
    stats.dripPoints = Object.values(bySp).reduce((a, p) => a + p.length, 0);
  } catch (e) { console.warn('[trees] drip points failed', e); }

  // ---------------------------------------------------------------- collision: trunks
  for (const T of trees) {
    if (!T.collide) continue;
    const b = T.base;
    if (layout.isInPond(b.x, b.z)) continue;
    ctx.collision.addCylinder(b.x, b.z, T.trunkR + 0.06, b.y - 0.2, b.y + 2.4);
  }

  // ---------------------------------------------------------------- debug: bark swatch board (?treeBark=1)
  if (ctx.params.has('treeBark')) {
    const sps = Object.keys(SPECIES_CFG);
    sps.forEach((sp, i) => {
      const P = speciesParams(sp), bm = getBarkMat(SPECIES_CFG[sp].bark, P.cls);
      const g = new THREE.PlaneGeometry(0.9, 1.6, 1, 1);
      const uv = g.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * 0.9 / 0.5, uv.getY(k) * 1.6);
      const n = uv.count, rep = (arr) => new Array(n).fill(0).flatMap(() => arr);
      g.setAttribute('barkInfo', new THREE.Float32BufferAttribute(rep([1, 1, 0.35]), 3));
      g.setAttribute('barkTint', new THREE.Float32BufferAttribute(rep(P.bark.tint), 3));
      g.setAttribute('barkMix', new THREE.Float32BufferAttribute(rep(P.bark.mix), 2));
      g.setAttribute('barkYoung', new THREE.Float32BufferAttribute(rep(P.bark.young), 3));
      g.setAttribute('windWeight', new THREE.Float32BufferAttribute(rep([0]), 1));
      g.setAttribute('treeBase', new THREE.Float32BufferAttribute(rep([0, -5, 0]), 3));
      g.setAttribute('windBr', new THREE.Float32BufferAttribute(rep([0, 0, 0, -1]), 4));
      g.setAttribute('barkScar', new THREE.Float32BufferAttribute(rep([0, 0]), 2));
      const m = new THREE.Mesh(g, bm); m.position.set(-6 + (i % 9) * 1.0, 0.9 + (i < 9 ? 1.7 : 0), 2); root.add(m);
    });
  }

  // ---------------------------------------------------------------- borrowed scenery beyond the walls
  await breathe(true);
  t = performance.now();
  try {
    const bm = makeBarkMaterial(ctx, barkTex.fine, { name: 'background', amp: 0.05, freq: 0.5 });
    const lm = makeLeafMaterial(ctx, atlas, { name: 'background', translAmb: 0.12, amp: 0.12, flutter: 0.0, freq: 0.45, nrmScale: 0.6, dirAO: 0.3, sss: LEAF_SSS });   // same program as the garden cards
    const bb = new Buf(), lb = new Buf();
    const bP = { tint: col3(0xb8b0a6), mix: [0.3, 0.06], young: col3(0x4a4436), ws: 1 }, lP = { param: [0.35, 0.1, 0.7, 0.8], color: 1, ws: 1, noLod: true };
    for (const T of bgTrees) { appendBark(bb, T, null, bP); if (T.leaves.length) appendLeaves(lb, T, null, lP); }
    const m1 = new THREE.Mesh(bb.geometry(), bm); m1.name = 'bark_background'; ctx.tag(m1, { noRainOcc: true, noCastShadow: true, noAO: true, noPointShadow: true }); root.add(m1);
    const m2 = new THREE.Mesh(lb.geometry(), lm); m2.name = 'leaves_background'; windShadows(m2); ctx.tag(m2, { foliage: true, noPointShadow: true, ...(ctx.params.has('treeBgShadow') ? {} : { noCastShadow: true }) });
    // r3: prepass twins (CONTRACT 11.2: volumetric depth, SSR, DOF, contact shadows and GTAO only see prepass depth).
    // The round-2 'black blob' problem came from away-facing crown normals in the prepass (fixed in makePrepass).
    if (ctx.params.get('treeBgPre') !== '0') {
      m1.userData.prepassMaterial = makePrepass(ctx, bm);
      m2.userData.prepassMaterial = makePrepass(ctx, lm, atlas.color);
    }
    m2.customDistanceMaterial = undefined; if (lb.n) root.add(m2); else stats.meshes--;   // fix1: no card mesh (true-leaf crowns)   // noPointShadow: core finalize swaps in its NULL_DISTANCE (only matters with ?treeBgShadow)
    stats.meshes += 2; stats.bgTris = (bb.idx.length + lb.idx.length) / 3; stats.bgTrees = bgTrees.length; stats.bgCards = lb.idx.length / 24;
  } catch (e) { console.error('[trees] background failed', e); }
  timing.bg = Math.round(performance.now() - t);
  // far LOD of leaf cards follows the main camera (beauty, shadow and prepass programs read the same uniform)
  if (ctx.params.has('treeLod')) { const v = ctx.params.get('treeLod').split(',').map(Number); if (v.length === 3 && v.every(Number.isFinite)) LOD.uLodRange.value.set(v[0], v[1], v[2]); }
  LOD.uTreeCam.value.copy(ctx.camera.position);
  TL_U.uTLWet.value = ctx.env.uniforms.uWetness.value;
  const _db = new THREE.Vector2();
  // ---------------------------------------------------------------- r6 g7: per-frame page lists of the paged leaf meshes
  const _fr = new THREE.Frustum(), _pv = new THREE.Matrix4(), _iv = new THREE.Matrix4(), _sph = new THREE.Sphere();
  // leaf pages of a block that can survive the sub-pixel thinning at distance d (rank-sorted leaves: a prefix; the cut
  // keeps every rank the shader can keep there, plus a margin: it never changes the picture)
  const leafPages = (bl, d, sec) => {
    const L = TL_U.uTLlod.value, P0 = sec ? L.w * TL_U.uTLlod3.value.x : L.w;
    if (!(P0 > 0) || !(L.z > 0)) return bl.nLP;
    const px = bl.Lmax / (Math.max(d, 0.05) * L.z);
    let f = Math.min(1, Math.max(sec ? TL_U.uTLlod3.value.y : TL_U.uTLlod2.value.w, (px * px) / (P0 * P0)));
    if (bl.bg) f = Math.min(f, sec ? 0.3 : Math.max(0.3, Math.min(1, 1600 / Math.max(d * d, 1))));   // fix1: background sprigs (shader rule, at the block's nearest point)
    if (f >= 0.999) return bl.nLP;
    return Math.min(bl.nLP, Math.ceil(bl.rankCum[Math.min(256, Math.ceil((f + 0.05) * 256) + 1)] / PAGE));
  };
  const flush = (L, n) => {
    L.n = n; L.geo.instanceCount = n * PAGE;
    if (n) { L.attr.clearUpdateRanges(); L.attr.addUpdateRange(0, n); L.attr.needsUpdate = true; }
    L.mesh.visible = n > 0 || TLS.frames < 4;
  };
  const tlLists = () => {
    const S = TLS, cam = ctx.camera, P = cam.position;
    const L = TL_U.uTLlod.value, L2 = TL_U.uTLlod2.value, L3 = TL_U.uTLlod3.value;
    // nothing to do when neither the camera nor the LOD constants changed (TAA jitter is inside the frustum margin)
    const g = S.sig, me = cam.matrixWorld.elements, pe = cam.projectionMatrix.elements;
    let same = true;
    const chk = (i, v) => { if (g[i] !== v) { g[i] = v; same = false; } };
    for (let i = 0; i < 16; i++) chk(i, me[i]);
    chk(16, pe[0]); chk(17, pe[5]); chk(18, L.x); chk(19, L.y); chk(20, L.z); chk(21, L.w); chk(22, L3.x + L3.y * 7.1); chk(23, L2.z + L2.w * 3.3);
    if (same) return;
    const B0 = L.x, B1 = L.y, dropR = L2.z;
    _iv.copy(cam.matrixWorld).invert(); _pv.multiplyMatrices(cam.projectionMatrix, _iv); _fr.setFromProjectionMatrix(_pv);
    const blocks = S.blocks, D = S.D, vis = S.vis; vis.length = 0;
    // shadow / reflection / probe caster: every block (no view culling: casters behind the camera shade the view)
    // fix1: garden blocks first, background-grove blocks after them (S.cast.nSh = the pages the shadow pass draws)
    const AC = S.cast.A; let nc = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let b = 0; b < blocks.length; b++) {
        const bl = blocks[b];
        if (!!bl.bg !== (pass === 1) || (bl.bg && S.noBg)) continue;   // S.noBg: perf A/B probe only
        const d = P.distanceTo(bl.c); D[b] = d;
        const dmin = d - bl.r, np = leafPages(bl, dmin, true);
        for (let q = 0; q < np; q++) AC[nc++] = bl.lp0 + q;
        _sph.center.copy(bl.c); _sph.radius = bl.r + 0.75;
        if (_fr.intersectsSphere(_sph)) vis.push(b);
      }
      if (pass === 0) S.cast.nSh = nc;
    }
    vis.sort((p, q) => D[p] - D[q]);   // front to back (early depth rejection inside the crowns)
    const A0 = S.b0.A, A1 = S.b1.A, A2 = S.b2.A; let n0 = 0, n1 = 0, n2 = 0;
    for (const b of vis) {
      const bl = blocks[b], d = D[b], dmin = d - bl.r, dmax = d + bl.r;
      if (dmin < B0 + 0.05) {
        const tw = bl.nTwP, np = tw + leafPages(bl, dmin, false), p0 = bl.p0;
        for (let q = 0; q < np; q++) A0[n0++] = p0 + q;
      }
      if (dmin < B1 + 0.05 && dmax > B0 - 0.05) {
        const tw = dmin < B1 - 0.5 ? bl.nTwP : 0, np = tw + leafPages(bl, Math.max(dmin, B0 - 0.05), false), p0 = tw ? bl.p0 : bl.lp0;
        for (let q = 0; q < np; q++) A1[n1++] = p0 + q;
      }
      if (dmax > B1 - 0.05) {
        const np = leafPages(bl, Math.max(dmin, B1 - 0.05), false);
        for (let q = 0; q < np; q++) A2[n2++] = bl.lp0 + q;
      }
    }
    const AD = S.dr.A; let nd = 0;
    for (const bl of S.drops) {
      const d = P.distanceTo(bl.c);
      if (d - bl.r > dropR + 0.05) continue;
      _sph.center.copy(bl.c); _sph.radius = bl.r + 0.75;
      if (!_fr.intersectsSphere(_sph)) continue;
      for (let q = 0; q < bl.nLP; q++) AD[nd++] = bl.lp0 + q;
    }
    flush(S.b0, n0); flush(S.b1, n1); flush(S.b2, n2); flush(S.cast, nc); flush(S.dr, nd);
    S.last = { blocks: blocks.length, vis: vis.length, pages: { b0: n0, b1: n1, b2: n2, cast: nc, drops: nd } };
  };
  const tlUpdate = () => {
    const cam = ctx.camera, P = cam.position;
    LOD.uTreeCam.value.copy(P);
    TL_U.uTLWet.value = ctx.env.uniforms.uWetness.value;
    // metres per pixel per metre of distance (sub-pixel thinning): from the live projection (any lens / zoom / film camera)
    ctx.renderer.getDrawingBufferSize(_db);
    const p5 = cam.projectionMatrix.elements[5];
    if (p5 > 0 && _db.y > 0) TL_U.uTLlod.value.z = 2 / (p5 * _db.y);
    if (!TLS) return;
    TLS.frames++;
    // photo / film path tracing: while the carrier holds the proxy geometry (or was hidden by the tracer) the proxy
    // stands in for every leaf: keep all paged meshes hidden, whatever camera the offline render moves
    if (tlCarrier && (tlCarrier.geometry !== tlCarrierGeo || !tlCarrier.visible)) {
      for (const k of ['b0', 'b1', 'b2', 'cast', 'dr']) TLS[k].mesh.visible = false;
      TLS.sig.fill(NaN);
      return;
    }
    try { tlLists(); } catch (e) { if (!TLS.err) { TLS.err = 1; console.error('[trees] tlLists', e); } }
  };
  ctx.onUpdate(tlUpdate);
  if (ctx.params.has('treeHide')) { // debug: hide mesh groups by name prefix, e.g. ?treeHide=bark_,leaves_true
    const pre = ctx.params.get('treeHide').split(',').filter(Boolean);
    root.traverse((o) => { if (o.isMesh && pre.some((p) => o.name.startsWith(p))) o.visible = false; });
    if (TLS) for (const k of ['b0', 'b1', 'b2', 'cast', 'dr']) { const m = TLS[k].mesh; if (pre.some((p) => m.name.startsWith(p))) m.layers.disableAll(); }   // stays hidden (per-frame visibility toggles .visible)
  }
  timing.total = Math.round(performance.now() - T0);
  ctx.registry.trees = { trees, stats, timing, TL_U, LOD, tlChunks, TLS };   // r6: live LOD state (debug / perf probes)
  console.log('[trees] built', JSON.stringify({ n: trees.length, ...stats, timing, aoVox: grid?.fieldCount }));
}
