// Terrain, pond basin, paths & paving, bridges, hill stone steps, outer neighbourhood ground
export const meta = { name: 'terrain', label: '相地筑基', order: 10 };

import { bakeTerrainTextures } from './terrain/bake.js';
const mtOptions = () => null;
import { loadGeoPack } from '../core/baked.js';
import { buildTerrainMeshes, makeGroundMaterial, buildTerrainProxy, ScalarGrid, TILE } from './terrain/ground.js';
import { MeshBuilder, addStone } from './terrain/geom.js';
import { makeStoneMaterial } from './terrain/stone.js';
import { preparePaths, prepareSteps, buildPaths } from './terrain/paths.js';
import { prepareCourt, buildCourt, COURT } from './terrain/court.js';
import { makeMosaicMaterial } from './terrain/mosaic.js';
import { buildBridges, prepareBridges } from './terrain/bridges.js';
import { buildLanes, LANE } from './terrain/outer.js';
import { TopRaster, buildLeaves, paintAtlas } from './terrain/leaves.js';
import { buildStoneLanterns, STONE_LANTERNS } from './terrain/lantern.js';
import { makeTrodden, buildMarginTexture } from './terrain/wear.js';
import { buildShoreRevetment } from './terrain/shore.js';
import { distToPolyline, smoothPolyline, smoothstep, clamp, pointInPolygon, signedDistPolygon, rng, noise } from '../core/util.js';

export async function build(ctx, root) {
  const { THREE, layout } = ctx;
  const T = { start: performance.now() };
  const site = makeSite(layout);

  // ---------------------------------------------------------------- plan: paths, steps, adjusters
  // (synchronous, before the first await, so ctx.registry.terrain.heightAt exists before any other
  //  module's build() starts running)
  const paths = preparePaths(layout);
  const court = prepareCourt(layout);
  const adjusters = [];
  // soften the 25 cm vertical cut at the shoreline into a steep, natural earthen bank
  // (never more than 8 cm away from layout.groundHeight, which other modules plant/place by)
  adjusters.push((x, z, h) => {
    if (x < -18.5 || x > 18.5 || z < -9.5 || z > 12.5) return h;
    const sd0 = layout.shoreDistance(x, z);
    if (sd0 > 0.75 || sd0 < -1.0) return h;
    // irregular natural shoreline: small bays, silt spits and slumps (the waterline wanders ±10-15 cm
    // instead of following the layout contour like a cast channel)
    const sd = sd0 + 0.09 * noise.noise2(x * 0.9 + 3.1, z * 0.9 - 1.7) + 0.05 * noise.noise2(x * 2.6 - 7.3, z * 2.6 + 2.2)
      + 0.04 * Math.sin(x * 2.3 + z * 1.7);
    const target = -0.235 - 0.63 * smoothstep(0.35, -0.7, sd) + 0.018 * noise.noise2(x * 4.1 + 11.0, z * 4.1 - 5.0);
    const w = (1 - smoothstep(0.35, 0.6, sd)) * (1 - smoothstep(-0.6, -0.9, sd));
    return Math.max(h - 0.08, h + (Math.min(h, target) - h) * w);
  });
  if (court.adjust) adjusters.push(court.adjust);
  const bridgePrep = prepareBridges(layout);
  adjusters.push(bridgePrep.adjust);
  for (const p of paths) if (p.type === 'steps') { p.steps = prepareSteps(p, layout.groundHeight, rng('steps-' + p.id)); adjusters.push(p.steps.adjust); }
  // r3b: trodden soil (cut junction corners, stepping-stone bands, the stone table) sits 1-2.5 cm lower
  // r5 (art#22): a worn bank walk along the NW bay between the 水榭 and the 曲桥's north landing (bare trodden soil)
  const BANK_WALKS = [{ pts: [[-13.25, 0.02], [-12.6, -0.02], [-11.9, 0.12], [-11.25, 0.3]], hw: 0.38, k: 0.7 }];
  const trodden = makeTrodden(layout, paths, (x, z) => site.blocked(x, z), BANK_WALKS);
  adjusters.push(trodden.adjust);
  const heightFn = (x, z) => { let h = layout.groundHeight(x, z); for (const a of adjusters) h = a(x, z, h); return h; };
  // exact rendered ground (incl. graded hill steps, terrace, softened banks) for modules that want contact
  ctx.registry.terrain = { heightAt: heightFn, trodden: (x, z) => trodden.at(x, z) };   // r3b: trodden 0..1 (keep groundcover off)

  // r5 (core 11.9): bake programs precompiled in parallel, and the build yields between heavy steps so a cold
  // first visit never blocks the main thread for seconds ('页面无响应' with the share package)
  const spans = []; let tSpan = performance.now();
  const Y = async (tag = '') => { spans.push(tag + Math.round(performance.now() - tSpan)); if (ctx.yield) await ctx.yield(); tSpan = performance.now(); };
  const tex = await bakeTerrainTextures(ctx.renderer, { precompile: ctx.precompile, yield: ctx.yield, mt: mtOptions(ctx.params) });   // r7 s3 matint: ?mtsoil
  T.bake = performance.now();
  if (ctx.params.has('tbake')) debugBake(ctx, root, tex);
  if (ctx.params.has('tlayout')) debugLayout(ctx, root, heightFn);

  // Fast path: load pre-baked static terrain, paving, mosaic, walkables, margin & tiered leaf litter
  const tGeoPack = ctx.params?.get('nobake') === '1' ? null : await loadGeoPack('./baked/geo/terrain.bin.gz');
  if (tGeoPack) {
    const tG0 = performance.now();
    const groundMat = makeGroundMaterial(ctx, tex);
    if (tGeoPack.blobs.margin && tGeoPack.meta.margin) {
      const mm = tGeoPack.meta.margin;
      const mTex = new THREE.DataTexture(tGeoPack.blobs.margin, mm.w, mm.h, THREE.RGBAFormat);
      mTex.minFilter = THREE.LinearFilter; mTex.magFilter = THREE.LinearFilter; mTex.needsUpdate = true;
      groundMat.userData.terrainUniforms.tMargin.value = mTex;
      groundMat.userData.terrainUniforms.uMarginB.value.fromArray(mm.bounds);
    }
    for (const [k, tags] of [['terrain_fine', { noPointShadow: true }], ['terrain_near', { noCastShadow: true, noPointShadow: true }], ['terrain_far', { noShadow: true, noPointShadow: true, noReflect: true }]]) {
      if (!tGeoPack.geos[k]) continue;
      const m = new THREE.Mesh(tGeoPack.geos[k], groundMat); m.name = k; ctx.tag(m, tags); root.add(m);
    }
    const MAT_SPECS = {
      blue: ['stone_bluestone', { mossiness: 1.0, lichen: 0.8, polish: 0.75, slabVar: 0.12 }],
      granite: ['stone_granite', { mossiness: 0.7, lichen: 1.0, polish: 0.85, slabVar: 0.08 }],
      graniteLow: ['stone_granite', { name: 'granite_low', mossiness: 0.5, lichen: 0.6, polish: 0.85, slabVar: 0.08, wet: true, porosity: 0.65, wetRough: 0.12, topDark: 0.6, topRough: 0.22, puddles: true, puddleAmount: 0.6, pudBias: 0.6, pools: [COURT.landingPool, COURT.terracePool] }],
      step: ['stone_granite', { name: 'step', mossiness: 1.35, lichen: 0.45, polish: 0.92, cleft: 1.0 }],
      yellow: ['stone_yellow', { mossiness: 1.1, lichen: 1.2, polish: 0.9, cleft: 1.0, tool: 0.0 }],
      brick: ['brick_grey', { name: 'brick_paver', mossiness: 0.12, lichen: 0.2, polish: 0.9, joint: 1.0, slabVar: 0.1 }],
      lane: ['stone_granite', { name: 'lane', mossiness: 1.5, lichen: 0.7, polish: 0.7 }],
    };
    const mats = {};
    const matFor = (k) => { const kk = k === 'shore' ? 'granite' : k; return (mats[kk] ??= makeStoneMaterial(ctx, MAT_SPECS[kk][0], tex, MAT_SPECS[kk][1])); };
    for (const k of (tGeoPack.meta.paving || [])) {
      if (k === 'shore' && ctx.quality?.id === 'low') continue;
      const g = tGeoPack.geos['paving_' + k]; if (!g) continue;
      const m = new THREE.Mesh(g, matFor(k)); m.name = 'paving_' + k; root.add(m);
      ctx.tag(m, { noPointShadow: true, ...(ctx.quality?.trueLeaves === false ? { noCastShadow: true, noReflect: true } : {}) });
      if (k === 'lane') ctx.tag(m, { noCastShadow: true, noReflect: true });
      else if (k === 'shore') ctx.tag(m, { noCastShadow: true });
      else if (k === 'yellow') ctx.tag(m, { terrainFeature: true });
    }
    const stripMat = makeMosaicMaterial(ctx, tex, 'strip', { pattern: 'haitang', motif: 0.43, mossy: 1.2 });
    for (const sn of (tGeoPack.meta.strips || [])) {
      if (!tGeoPack.geos[sn]) continue;
      const m = new THREE.Mesh(tGeoPack.geos[sn], stripMat); m.name = sn; ctx.tag(m, { noCastShadow: true, noPointShadow: true }); root.add(m);
    }
    if (tGeoPack.geos.court_mosaic) {
      const mosaicMat = makeMosaicMaterial(ctx, tex, 'court', { origin: COURT.origin, pitch: COURT.pitch, stripW: COURT.stripW, motif: COURT.motif, walk: COURT.walk, walkW: COURT.walkW, pools: COURT.pools });
      const m = new THREE.Mesh(tGeoPack.geos.court_mosaic, mosaicMat); m.name = 'court_mosaic'; ctx.tag(m, { noCastShadow: true, noPointShadow: true }); root.add(m);
    }
    for (let i = 0; i < (tGeoPack.meta.walkCount || 0); i++) {
      if (tGeoPack.geos['walk_' + i]) ctx.collision.addWalkable(new THREE.Mesh(tGeoPack.geos['walk_' + i]));
    }
    for (let i = 0; i < (tGeoPack.meta.obstCount || 0); i++) {
      if (tGeoPack.geos['obst_' + i]) ctx.collision.addObstacle(new THREE.Mesh(tGeoPack.geos['obst_' + i]));
    }
    for (const b of (tGeoPack.meta.boxes || [])) ctx.collision.addBox(b[0], b[1]);
    for (const c of (tGeoPack.meta.cylinders || [])) ctx.collision.addCylinder(c[0], c[1], c[2], c[3], c[4]);
    // Live stone lanterns (5 tiny lamps, <5ms)
    const lmb = { granite: new MeshBuilder(), blue: new MeshBuilder(), yellow: new MeshBuilder(), brick: new MeshBuilder() };
    buildStoneLanterns(ctx, root, { mb: lmb, gh: heightFn, rand: rng });
    for (const [k, b] of Object.entries(lmb)) { const g = b.build(); if (g) { const m = new THREE.Mesh(g, matFor(k)); m.name = 'lantern_stone_' + k; ctx.tag(m, { noPointShadow: true }); root.add(m); } }
    ctx.registry.stoneLanterns = STONE_LANTERNS.map((l) => ({ id: l.id, x: l.pos[0], z: l.pos[1], r: 0.3 }));
    // Tiered ground leaf litter from baked matrices
    if (tGeoPack.geos.leaves_geo && tGeoPack.blobs.leaves_mat && tGeoPack.meta.leaves?.count) {
      const fullN = tGeoPack.meta.leaves.count;
      const wantN = Math.max(100, Math.round(fullN * (ctx.quality?.litterScale ?? 1.0)));
      const gL = tGeoPack.geos.leaves_geo;
      if (tGeoPack.blobs.leaves_cell) gL.setAttribute('aCell', new THREE.InstancedBufferAttribute(tGeoPack.blobs.leaves_cell.subarray(0, wantN * 2), 2));
      const mapL = paintAtlas();
      const matL = new THREE.MeshStandardMaterial({ map: mapL, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.62, metalness: 0, name: 'terrain_leaves' });
      matL.onBeforeCompile = (sh) => {
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec2 aCell;')
          .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = ( mapTransform * vec3( uv * 0.25 + aCell, 1.0 ) ).xy;\n#endif');
      };
      matL.customProgramCacheKey = () => 'terrainLeaves1';
      try { ctx.mats.applyWetness(matL, { exposure: 'auto', puddles: false, porosity: 0.3, wetRough: 0.16 }); } catch {}
      const im = new THREE.InstancedMesh(gL, matL, wantN);
      im.instanceMatrix.array.set(tGeoPack.blobs.leaves_mat.subarray(0, wantN * 16));
      im.instanceMatrix.needsUpdate = true;
      if (tGeoPack.blobs.leaves_col) {
        im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(tGeoPack.blobs.leaves_col.subarray(0, wantN * 3)), 3);
      }
      im.name = 'terrain_leaf_litter'; im.frustumCulled = false;
      ctx.tag(im, { noCastShadow: true, noPointShadow: true, noAO: true, noReflect: true, noRainOcc: true });
      root.add(im);
    }
    console.log(`[terrain] loaded pre-baked static geo in ${Math.round(performance.now() - tG0)} ms`);
    return;
  }
  // ---------------------------------------------------------------- masks
  const smPaths = layout.PATHS.map((p) => ({ ...p, sm: p.pts.length > 2 ? smoothPolyline(p.pts, 5, false) : p.pts }));
  const shoreGrid = new ScalarGrid(TILE.minX, TILE.maxX, TILE.minZ, TILE.maxZ, 0.25, (x, z) => clamp(layout.shoreDistance(x, z), -4, 8));
  const paveGrid = new ScalarGrid(TILE.minX, TILE.maxX, TILE.minZ, TILE.maxZ, 0.2, (x, z) => {
    let d = Math.min(signedDistPolygon(x, z, court.O.contour), signedDistPolygon(x, z, layout.COURTYARD.terrace));
    for (const p of smPaths) d = Math.min(d, distToPolyline(x, z, p.sm) - p.width / 2);
    return d;
  });
  const W = layout.WALLS;
  const dampGrid = new ScalarGrid(TILE.minX - 4, TILE.maxX + 4, TILE.minZ - 4, TILE.maxZ + 4, 0.5, (x, z) => {
    const dWall = Math.min(Math.abs(Math.abs(x) - 28), Math.abs(Math.abs(z) - 22), distToPolyline(x, z, W.inner.path));
    let d = 1 - smoothstep(0.25, 1.8, dWall);
    for (const s of layout.SPECIMENS) {
      const r = Math.hypot(x - s.pos[0], z - s.pos[1]);
      d = Math.max(d, (1 - smoothstep(s.height * 0.15, s.height * 0.42, r)) * 0.65);
    }
    return d;
  });
  const maskFn = (x, z) => {
    const out = Math.max(0, Math.abs(x) - 28.2, Math.abs(z) - 22.2);
    const inTile = x >= TILE.minX && x <= TILE.maxX && z >= TILE.minZ && z <= TILE.maxZ;
    const shore = inTile ? shoreGrid.at(x, z) : 8;
    const laneD = Math.max(Math.abs(x) - LANE.inner, Math.abs(z) - LANE.innerZ);
    const pave = inTile && out <= 0 ? 1 - smoothstep(-0.12, 0.75, paveGrid.at(x, z)) : 1 - smoothstep(LANE.width - 0.1, LANE.width + 1.4, laneD);
    const damp = dampGrid.at(x, z);
    return [shore, pave, damp, smoothstep(0.0, 0.4, out)];
  };
  T.masks = performance.now();
  await Y('masks:');

  // ---------------------------------------------------------------- terrain
  const groundMat = makeGroundMaterial(ctx, tex);
  const tm = await buildTerrainMeshes(ctx, groundMat, heightFn, maskFn);
  root.add(tm.fine, tm.near, tm.far);
  ctx.tag(tm.fine, { noPointShadow: true });
  ctx.tag(tm.far, { noShadow: true, noPointShadow: true, noReflect: true });
  ctx.tag(tm.near, { noCastShadow: true, noPointShadow: true });
  await Y('tmesh:');
  ctx.collision.addWalkable(buildTerrainProxy(heightFn, 0.4));
  T.terrain = performance.now();
  await Y('tproxy:');

  // ---------------------------------------------------------------- paving
  const mb = { blue: new MeshBuilder(), granite: new MeshBuilder(), graniteLow: new MeshBuilder(), step: new MeshBuilder(), yellow: new MeshBuilder(), brick: new MeshBuilder(), lane: new MeshBuilder(), shore: new MeshBuilder() };
  // stone materials are created only for builders that received geometry (an unused catalog entry would
  // otherwise bake its textures and compile a program for nothing)
  // r5 (detail#3 / art#4): terrain granite keeps the LIBRARY wet model (r5 rain film on exposed tops, tuned by the
  // materials owner, same look as the hall steps) + the terrain ALU film (joint wick line, dished walked centre).
  // Settled / dished slabs that must hold standing water (forecourt landing, a few court frames) go to 'graniteLow':
  // the same granite with library puddles on (+ ground planar reflection), biased away from every stone that does
  // not sit low (uPudBias), so steps, rails and proud slabs still drain.
  // r6 (a5-art#2): + the library granite's rain-top darkening / roughness (applyWetness defaults were topDark 0.14 / 0.18)
  const MAT_SPECS = {
    blue: ['stone_bluestone', { mossiness: 1.0, lichen: 0.8, polish: 0.75, slabVar: 0.12 }],
    granite: ['stone_granite', { mossiness: 0.7, lichen: 1.0, polish: 0.85, slabVar: 0.08 }],
    graniteLow: ['stone_granite', { name: 'granite_low', mossiness: 0.5, lichen: 0.6, polish: 0.85, slabVar: 0.08, wet: true, porosity: 0.65, wetRough: 0.12, topDark: 0.6, topRough: 0.22, puddles: true, puddleAmount: 0.6, pudBias: 0.6, pools: [COURT.landingPool, COURT.terracePool] }],
    // hill 蹬道 split slabs: same program as granite (uniform values only), mossier risers, cleft relief
    step: ['stone_granite', { name: 'step', mossiness: 1.35, lichen: 0.45, polish: 0.92, cleft: 1.0 }],
    // r5: 黄石 驳岸 blocks (shore.js): split fracture faces (cleft relief), never tooled
    yellow: ['stone_yellow', { mossiness: 1.1, lichen: 1.2, polish: 0.9, cleft: 1.0, tool: 0.0 }],
    // 青砖 pavers: each brick's UVs land exactly on one brick face of the library 青砖 texture
    brick: ['brick_grey', { name: 'brick_paver', mossiness: 0.12, lichen: 0.2, polish: 0.9, joint: 1.0, slabVar: 0.1 }],
    lane: ['stone_granite', { name: 'lane', mossiness: 1.5, lichen: 0.7, polish: 0.7 }],
  };
  const mats = {};
  const matFor = (k) => {
    if (k === 'shore') k = 'granite';   // bank pebbles share the granite program & material (own mesh: not walkable)
    return (mats[k] ??= makeStoneMaterial(ctx, MAT_SPECS[k][0], tex, MAT_SPECS[k][1]));
  };
  const stripMat = makeMosaicMaterial(ctx, tex, 'strip', { pattern: 'haitang', motif: 0.43, mossy: 1.2 });
  const strip = (p, F, halfW, topFn, blockedFn) => {
    const g = ribbon(THREE, F, halfW, topFn, blockedFn);
    if (!g) return;
    stripMat.userData.stoneUniforms = null;
    const m = new THREE.Mesh(g, stripMat); m.name = 'strip_' + p.id; ctx.tag(m, { noCastShadow: true, noPointShadow: true });
    root.add(m); ctx.collision.addWalkable(new THREE.Mesh(g));
    stripGeos.push(g);
  };
  const stripGeos = [];
  // root plates of the big specimen trees (a few slabs heaved and tipped there)
  const trees = layout.SPECIMENS.filter((sp) => (sp.height ?? 0) > 4.5).map((sp) => ({ x: sp.pos[0], z: sp.pos[1], R: 0.7 + 0.2 * sp.height }));
  const pstats = await buildPaths(paths, { rand: rng, gh: heightFn, blocked: site.blocked, mb, strip, trees, yield: ctx.yield });
  await Y('paths:');
  const mosaicMat = makeMosaicMaterial(ctx, tex, 'court', { origin: COURT.origin, pitch: COURT.pitch, stripW: COURT.stripW, motif: COURT.motif, walk: COURT.walk, walkW: COURT.walkW, pools: COURT.pools });
  buildCourt(ctx, { rand: rng, mb, mosaicMat, root }, court);
  await Y('court:');
  buildBridges(ctx, { rand: rng, mb, gh: heightFn }, bridgePrep);
  buildLanes(ctx, { rand: rng, mb });
  await Y('bridges:');
  const shoreStats = scatterShorePebbles(layout, heightFn, mb.shore, rng('shore-pebbles'));
  // r5 (detail#13): terrain's own stacked 黄石 驳岸 runs (shore.js) are OFF by default: the rockery module lines the
  // whole natural shore this round (lake rock, 黄石 revetment on the south shore) and two owners' stones mixed badly
  // (final/south_shore_14, final/d08_north_shore_14). ?tshore=1 builds them for A/B.
  const revStats = ctx.params.has('tshore') ? buildShoreRevetment(layout, heightFn, mb.yellow, rng) : { stones: 0 };
  const lanterns = buildStoneLanterns(ctx, root, { mb, gh: heightFn, rand: rng });
  // r5: other modules (plants, trees) can keep their planting clear of the stone lanterns
  ctx.registry.stoneLanterns = STONE_LANTERNS.map((l) => ({ id: l.id, x: l.pos[0], z: l.pos[1], r: 0.3 }));
  for (const [k, b] of Object.entries(mb)) {
    await Y('mb' + k + ':');
    const g = b.build(); if (!g) continue;
    const mesh = new THREE.Mesh(g, matFor(k)); mesh.name = 'paving_' + k;
    root.add(mesh);
    // big merged paving meshes never go into lamp cube shadows (the ground shadow is all they would cast)
    ctx.tag(mesh, { noPointShadow: true });
    if (k === 'lane') { ctx.tag(mesh, { noCastShadow: true, noReflect: true }); continue; }
    if (k === 'shore') { ctx.tag(mesh, { noCastShadow: true }); continue; }
    if (k === 'yellow') ctx.tag(mesh, { terrainFeature: true });   // r5: shore revetment = rocks (water contact / scum line)
    const proxy = b.buildTopProxy(0.5);
    if (proxy) ctx.collision.addWalkable(new THREE.Mesh(proxy));
  }
  T.paving = performance.now();

  // ---------------------------------------------------------------- paving top raster: margin texture + leaf litter
  {
    const ras = new TopRaster(TILE.minX, TILE.maxX, TILE.minZ, TILE.maxZ, 0.05);
    for (const k of ['blue', 'granite', 'graniteLow', 'step', 'yellow', 'brick']) { const b = mb[k]; if (b.n) ras.add(b.P, b.I, b.N, b.S, 0.75, b.X); }
    root.traverse((o) => { if (o.isMesh && o.name === 'court_mosaic') { const g = o.geometry; ras.add(g.attributes.position.array, g.index.array, null, null); } });
    for (const g of stripGeos) ras.add(g.attributes.position.array, g.index.array, null, null);
    // r3b: the ground's wet / gritty margin hugs the built stone outlines; trodden soil
    await Y('raster:');
    const mg = buildMarginTexture(ras, trodden.at);
    groundMat.userData.terrainUniforms.tMargin.value = mg.texture;
    groundMat.userData.terrainUniforms.uMarginB.value.copy(mg.bounds);
    T.margin = performance.now();
    await Y('margin:');
    const leaves = await buildLeaves(ctx, ras, { rand: rng, count: 15000, ground: 14000, gh: heightFn, trodden: trodden.at });
    if (leaves) root.add(leaves);
  }
  T.leaves = performance.now();

  const tris = Object.values(mb).reduce((a, b) => a + b.triCount, 0);
  let nMesh = 0, nTri = 0;
  root.traverse((o) => { if (o.isMesh && !o.userData.debug) { nMesh++; const g = o.geometry; nTri += (g.index ? g.index.count : g.attributes.position.count) / 3; } });
  ctx.registry.terrainStats = { meshes: nMesh, triangles: Math.round(nTri) };
  console.log(`[terrain] ${nMesh} meshes, ${Math.round(nTri)} triangles`);
  if (pstats.heavedAt?.length) console.log('[terrain] heaved stones at ' + JSON.stringify(pstats.heavedAt.slice(0, 16)));
  spans.push('leaves2+end:' + Math.round(performance.now() - tSpan));
  console.log(`[terrain] sync stretches ms: ${spans.join(' ')} | slow paths ${(pstats.slow || []).join(' ')}`);
  console.log(`[terrain] bake ${(T.bake - T.start).toFixed(0)}ms masks ${(T.masks - T.bake).toFixed(0)}ms terrain ${(T.terrain - T.masks).toFixed(0)}ms paving ${(T.paving - T.terrain).toFixed(0)}ms margin ${(T.margin - T.paving).toFixed(0)}ms leaves ${(T.leaves - T.margin).toFixed(0)}ms (${trodden.blobs.length} trodden corners) (${pstats.stones} stones, ${pstats.heaved} heaved, ${pstats.lowStones} low/wet, ${shoreStats.pebbles} bank pebbles, ${revStats.stones} revetment stones, ${lanterns.lamps.length} lantern lamps, ${tris} tris)`);
}

// ---------------------------------------------------------------- mosaic ribbon along a path frame
function ribbon(THREE, F, halfW, topFn, blockedFn) {
  const L = F.length, ns = Math.max(2, Math.ceil(L / 0.08)), motif = halfW;
  const pos = [], uv = [], tb = [], nrm = [], idx = [];
  const cols = 3;
  for (let i = 0; i <= ns; i++) {
    const s = (i / ns) * L, f = F.at(s);
    for (let k = 0; k < cols; k++) {
      const u = -halfW + (2 * halfW) * k / (cols - 1);
      const x = f.x + f.nx * u, z = f.z + f.nz * u;
      pos.push(x, topFn(s, u), z); nrm.push(0, 1, 0);
      uv.push(s / motif, (u + halfW) / motif);
      tb.push(f.tx, f.tz, f.nx, f.nz);
    }
  }
  for (let i = 0; i < ns; i++) for (let k = 0; k < cols - 1; k++) {
    const a = i * cols + k, b = a + 1, c = a + cols, d = c + 1;
    const cx = (pos[a * 3] + pos[d * 3]) / 2, cz = (pos[a * 3 + 2] + pos[d * 3 + 2]) / 2;
    if (blockedFn(cx, cz)) continue;
    // orient up
    const ux = pos[b * 3] - pos[a * 3], uz = pos[b * 3 + 2] - pos[a * 3 + 2], vx = pos[c * 3] - pos[a * 3], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    if (uz * vx - ux * vz > 0) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
  }
  if (!idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aTB', new THREE.Float32BufferAttribute(tb, 4));
  g.setIndex(idx);
  return g;
}

// ---------------------------------------------------------------- site rules
function makeSite(L) {
  const H = L.HALL, hc = H.center;
  const rect = (x0, x1, z0, z1) => (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1;
  const inPlatform = rect(hc[0] + H.platform.minXr - 0.05, hc[0] + H.platform.maxXr + 0.05, hc[1] + H.platform.minZr - 0.05, hc[1] + H.platform.maxZr + 0.05);
  const inFSteps = rect(hc[0] + H.frontSteps.xr[0] - 0.05, hc[0] + H.frontSteps.xr[1] + 0.05, hc[1] + H.frontSteps.fromZr, hc[1] + H.frontSteps.toZr + 0.02);
  const inRSteps = rect(hc[0] + H.rearSteps.xr[0] - 0.05, hc[0] + H.rearSteps.xr[1] + 0.05, hc[1] + H.rearSteps.toZr - 0.02, hc[1] + H.rearSteps.fromZr);
  const WP = L.WATER_PAVILION, inWP = rect(WP.minX - 0.05, WP.maxX + 0.05, WP.minZ - 0.05, WP.maxZ + 0.05);
  const BP = L.WALL_PAVILION, inBP = rect(BP.minX - 0.05, BP.maxX + 0.05, BP.minZ, BP.maxZ + 0.05);
  const inEastSteps = rect(-1.68, -0.84, -9.72, -8.28);      // hall east porch-end steps (hall_joinery)
  // the paved forecourt incl. the apron strip up to the platform face
  const apron = rect(-13.2, -2.8, hc[1] + H.platform.maxZr, -6.4);
  const inCourt = (x, z) => pointInPolygon(x, z, L.COURTYARD.poly) || apron(x, z) || pointInPolygon(x, z, L.COURTYARD.terrace);
  const blocked = (x, z) => {
    if (inCourt(x, z) || inPlatform(x, z) || inFSteps(x, z) || inRSteps(x, z) || inWP(x, z) || inBP(x, z)) return true;
    if (Math.hypot(x - L.PAVILION.center[0], z - L.PAVILION.center[1]) < 2.35) return true;
    if (distToPolyline(x, z, L.CORRIDOR.path) < L.CORRIDOR.width / 2 + 0.06) return true;
    if (Math.abs(x) > 27.76 || Math.abs(z) > 21.76) return true;
    if (distToPolyline(x, z, L.WALLS.inner.path) < L.WALLS.thickness / 2 + 0.04) return true;
    if (L.shoreDistance(x, z) < 0.06) return true;
    for (const b of Object.values(L.BRIDGES)) if (distToPolyline(x, z, b.path) < b.width / 2 + 0.12) return true;
    if (Math.hypot(x - L.ROCKS.featureStone.pos[0], z - L.ROCKS.featureStone.pos[1]) < 1.0) return true;
    if (inEastSteps(x, z)) return true;
    for (const pl of L.ROCKS.planters) if (Math.hypot(x - pl.pos[0], z - pl.pos[1]) < pl.radius + 0.05) return true;
    return false;
  };
  return { blocked, inCourt, apron };
}

function debugBake(ctx, root, tex) {
  const { THREE } = ctx;
  const names = ['soil', 'moss', 'silt', 'gravel', 'haitang', 'coins'];
  const mk = (n, mode) => new THREE.ShaderMaterial({
    uniforms: { t: { value: mode === 1 ? tex.arrays[tex[n].arr + 'B'] : tex.arrays[tex[n].arr + 'A'] }, L: { value: tex[n].layer }, mode: { value: mode } }, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform highp sampler2DArray t; uniform float mode, L; varying vec2 vUv; void main(){ vec4 c = texture(t, vec3(vUv, L)); vec3 o = mode < 0.5 ? c.rgb : mode < 1.5 ? vec3(c.xy, 1.0) : vec3(c.a); gl_FragColor = vec4(o, 1.0); }',
  });
  const g = new THREE.PlaneGeometry(1.08, 1.08);
  names.forEach((n, i) => {
    for (let r = 0; r < 3; r++) {
      const m = new THREE.Mesh(g, mk(n, r));
      m.position.set(-2.75 + i * 1.1, 101.1 - r * 1.1, -100);
      m.renderOrder = 1000; m.frustumCulled = false;
      ctx.tag(m, { noShadow: true, noAO: true, noRainOcc: true });
      root.add(m);
    }
  });
}

/** ?tlayout: draw the layout polygons the terrain must agree with (courtyard, apron, terrace, paths, pond) */
function debugLayout(ctx, root, gh) {
  const { THREE, layout: L } = ctx;
  const loop = (pts, color, closed = true, lift = 0.25) => {
    const v = pts.map(([x, z]) => new THREE.Vector3(x, Math.max(gh(x, z), L.WATER_Y) + lift, z));
    if (closed) v.push(v[0].clone());
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(v), new THREE.LineBasicMaterial({ color, depthTest: false }));
    line.renderOrder = 999; line.userData.debug = true; root.add(line);
  };
  loop(L.COURTYARD.poly, 0xff3030);
  const a = L.COURTYARD.apron; loop([[a[0], a[2]], [a[1], a[2]], [a[1], a[3]], [a[0], a[3]]], 0xffee30);
  loop(L.COURTYARD.terrace, 0x30ffff);
  loop(L.POND, 0x3080ff, true, 0.05);
  for (const p of L.PATHS) loop(p.pts, 0xffffff, false);
}

// ------------------------------------------------------------------ bank pebbles
/** Pebbles and grit along the natural earthen banks, from 12 cm under water to 30 cm above it: clustered,
 *  half-sunk in the silt, rounded and flattened (river cobbles), darker below the waterline. */
function scatterShorePebbles(layout, gh, mb, r) {
  const WY = layout.WATER_Y;
  let n = 0;
  for (let k = 0; k < 40000 && n < 2200; k++) {
    const x = -18.5 + r() * 37, z = -9.5 + r() * 22;
    const sd = layout.shoreDistance(x, z);
    if (sd > 0.9 || sd < -0.7) continue;
    const g = gh(x, z);
    if (g < WY - 0.12 || g > WY + 0.3) continue;
    const cl = 0.5 + 0.5 * noise.noise2(x * 0.8 + 4.2, z * 0.8 - 1.3);
    if (r() > cl * cl * 1.4) continue;
    if (!layout.isClear(x, z, 0.04, { water: true })) continue;
    const big = r();
    const rx = 0.014 + 0.05 * big * big * big + 0.008 * r(), rz = rx * (0.55 + 0.4 * r());
    const rot = r() * 6.28, c = Math.cos(rot), s = Math.sin(rot);
    const poly = [];
    const ph = r() * 6.28, a2 = 0.06 + 0.08 * r();
    for (let i = 0; i < 12; i++) {
      const t = i / 12 * Math.PI * 2, rr = 1 + a2 * Math.sin(2 * t + ph) + 0.04 * Math.sin(3 * t + ph * 1.7);
      const lx = Math.cos(t) * rx * rr, lz = Math.sin(t) * rz * rr;
      poly.push([x + lx * c - lz * s, z + lx * s + lz * c]);
    }
    const ht = rz * (0.5 + 0.45 * r()), sink = ht * (0.25 + 0.45 * r());
    // neutral grey-brown river cobbles (no blue / teal: wet bluestone tint + algae read as glass marbles)
    const kk = 0.42 + 0.4 * r() * r(), warm = 0.02 + 0.06 * r();
    const tint = [kk * (1 + warm), kk, kk * (1 - warm * 1.4)];
    // aStone.y (rand) chosen so the stone shader's per-stone tooling / pitting variants never land on a pebble
    const rnd = (Math.floor(r() * 13) + 0.72 + 0.26 * r()) / 13.7;
    addStone(mb, { poly, top: { y: g + ht - sink, gx: (r() - 0.5) * 0.4, gz: (r() - 0.5) * 0.4 }, bottom: g - sink - 0.01,
      bevel: rz * 0.42, segs: 3, dome: ht * 0.3, color: tint, edgeDark: 0.92, footDark: 0.45,
      uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: rnd });
    n++;
  }
  return { pebbles: n };
}
