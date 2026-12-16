// Main hall 听雨堂 — 大木作 timber frame, roof, gable (观音兜) & rear walls.
// Structure is literal: columns on 鼓磴 carry beams and purlins (柱承梁、梁架檩、檩承椽);
// see hall_frame/frame.js (frame), roof.js (rafters/望砖/轩), tiles.js (every roof tile as an instance,
// ridge, coping), walls.js (masonry), details.js (山尖 infill, 棹木, ironwork).
// Materials: library wood/plaster (shared with other modules) + ONE custom instanced shader family (hfmat.js)
// for clay tiles, 望砖, 砖细, brick, granite and iron -> few shader programs.
import { makeSpec } from './hall_frame/spec.js';
import { Buckets, tessX, sagGeo } from './hall_frame/geom.js';
import { buildFrameSteps } from './hall_frame/frame.js';
import { buildRoof, eaveZoneFillets } from './hall_frame/roof.js';
import { buildWalls } from './hall_frame/walls.js';
import { buildDetails, nailGeo } from './hall_frame/details.js';
import { panGeo, coverGeo, flatGeo, dishuiGeo, huabianGeo, layRoofTiles, layRidge, layCoping, leafGeo, scatterLeaves } from './hall_frame/tiles.js';
import { hfMaterial, hfInstanced, KIND, chestnutLacquer } from './hall_frame/hfmat.js';
import { wangzhuanTextures, zhuanxiTextures, clayTextures, ironTextures, plaqueTextures } from './hall_frame/tex.js';
import { loadGeoPack, freeAfterUpload } from '../core/baked.js';

export const meta = { name: 'hall_frame', label: '大木构架', order: 30 };

export async function build(ctx, root) {
  const { THREE, layout, mats } = ctx;
  const H = layout.HALL;
  const S = makeSpec(H);
  const r = ctx.rand(1729);
  const B = new Buckets();

  const prof = ctx.params?.has('hfprof'), T = [performance.now()];
  const tick = (n) => { if (prof) { T.push(performance.now()); console.log(`[hall_frame] ${n} ${Math.round(T[T.length - 1] - T[T.length - 2])}ms`); } };
  // r5 core rule: no synchronous stretch > ~200 ms (a cold share-package load showed '页面无响应'): give the main thread
  // back between the heavy steps (each step is 60-600 ms of geometry / canvas work)
  const yieldNow = async () => { if (ctx.yield) await ctx.yield(); };
  // r6: the frame alone was a 250-330 ms synchronous stretch (syncMs 253): it now runs as 8 steps with yields between
  const hfGeo = ctx.params?.get('nobake') === '1' ? null : await loadGeoPack('./baked/geo/hall_frame.bin.gz');
  if (hfGeo) {
    const tH0 = performance.now();
    const aniso = Math.min(ctx.quality?.aniso ?? 8, ctx.renderer.capabilities.getMaxAnisotropy?.() || 4);
    const rep = (t, u, v = u) => { for (const k of ['map', 'normalMap', 'roughnessMap']) t[k].repeat.set(1 / u, 1 / v); return t; };
    const tWz = wangzhuanTextures(aniso); rep(tWz, tWz.repeatU, tWz.repeatV);
    const tZx = zhuanxiTextures(aniso); rep(tZx, tZx.repeat);
    const tClay = clayTextures(aniso); rep(tClay, tClay.repeat);
    const tIr = ironTextures(aniso); rep(tIr, tIr.repeat);
    const M = {};
    M.wood = mats.clone('wood_frame', { vertexColors: true, roughness: 1.3 });
    M.raf = mats.clone('wood_frame', { vertexColors: true, roughness: 1.35, color: new THREE.Color(0.8, 0.76, 0.72) });
    M.woodInt = mats.clone('wood_frame', { vertexColors: true, envMapIntensity: 0.62, roughness: 1.12 });
    M.rafInt = mats.clone('wood_frame', { vertexColors: true, envMapIntensity: 0.7, roughness: 1.2, color: new THREE.Color(0.8, 0.76, 0.72) });
    M.panel = mats.clone('wood_frame', { vertexColors: true, color: new THREE.Color(0.86, 0.82, 0.78) });
    chestnutLacquer(M.wood, M.raf, M.woodInt, M.rafInt, M.panel);
    M.lime = mats.clone('plaster_white', { color: new THREE.Color(0xa6a6a2), vertexColors: true });
    M.plExt = mats.clone('plaster_white', { vertexColors: true, userData: { groundY: -2, streakTop: H.floorY + 3.4 } });
    M.plGable = mats.clone('plaster_white', { vertexColors: true, userData: { groundY: H.floorY + 0.45, streakTop: H.floorY + S.hoodY(0) } });
    M.plRear = mats.clone('plaster_white', { vertexColors: true, userData: { groundY: H.floorY + 0.45, streakTop: 0, algaeHeight: 0.15 } });
    M.plInt = mats.clone('plaster_interior', { vertexColors: true, color: new THREE.Color(0.66, 0.645, 0.62), normalScale: [1.5, 1.5] });
    M.gran = mats.clone('stone_granite', { vertexColors: true, color: new THREE.Color(0.64, 0.63, 0.61), userData: { groundY: H.floorY - 0.3 } });
    M.brickL = mats.clone('brick_grey', { vertexColors: true, userData: { groundY: H.floorY } });
    M.granInt = mats.clone('stone_granite', { vertexColors: true, color: new THREE.Color(0.58, 0.57, 0.555), envMapIntensity: 0.8, userData: { groundY: -20 } });
    M.tile = hfMaterial(ctx, 'hall_tile', tClay, { normalScale: new THREE.Vector2(0.8, 0.8) }, {}, { detail: { preset: 'tile', scale: 0.5 }, pom: { depth: 0.002 } });
    M.wz = hfMaterial(ctx, 'hall_wangzhuan', tWz, { normalScale: new THREE.Vector2(0.7, 0.7) }, {}, { detail: { preset: 'brick', scale: 0.6 }, pom: { depth: 0.0012 } });
    M.wz.userData.avgRoughness = 0.8;
    M.zx = hfMaterial(ctx, 'hall_zhuanxi', tZx, { normalScale: new THREE.Vector2(0.7, 0.7) }, {}, { detail: { preset: 'brick', scale: 0.6 }, pom: { depth: 0.0015 } });
    M.iron = hfMaterial(ctx, 'hall_iron', tIr, { metalness: 0.55 }, {}, { detail: 'metal', pom: { depth: 0.0008, fade: 3 } });
    const libFor = (rawKey) => {
      if (rawKey === 'wood_int') return M.woodInt;
      if (rawKey === 'raf_int') return M.rafInt;
      if (rawKey === 'stone_int') return M.granInt;
      if (rawKey === 'pl_int') return M.plInt;
      if (rawKey.startsWith('brick')) return M.brickL;
      const k = rawKey.split('_')[0];
      return { wood: M.wood, raf: M.raf, panel: M.panel, lime: M.lime, pl: M.plExt, plg: M.plGable, plr: M.plRear, stone: M.gran }[k] || M.wood;
    };
    const famMatFor = (matKey) => {
      if (matKey === 'tile') return M.tile;
      if (matKey === 'iron' || matKey.startsWith('iron')) return M.iron;
      if (matKey.startsWith('wz')) return M.wz;
      if (matKey.startsWith('zx')) return M.zx;
      return M.tile;
    };
    const group = new THREE.Group(); group.name = 'hall_frame_local';
    group.position.set(H.center[0], H.floorY, H.center[1]);
    root.add(group);
    for (const item of (hfGeo.meta.merged || [])) {
      const g = hfGeo.geos[item.name]; if (!g) continue;
      if (ctx.quality?.zeroLossOpt) freeAfterUpload(g);
      const m = new THREE.Mesh(g, libFor(item.rawKey)); m.name = item.name; group.add(m);
      if (item.interior) ctx.markInterior(m);
      if (item.noCastShadow) ctx.tag(m, { noCastShadow: true });
    }
    const tileMeshes = [];
    for (const item of (hfGeo.meta.instanced || [])) {
      const g = hfGeo.geos[item.key]; if (!g) continue;
      const aTile = hfGeo.blobs[item.key + '_tile'];
      if (aTile) g.setAttribute('aTile', new THREE.InstancedBufferAttribute(aTile, 4));
      if (ctx.quality?.zeroLossOpt) freeAfterUpload(g);
      const im = new THREE.InstancedMesh(g, famMatFor(item.matKey), item.count);
      const matsArr = hfGeo.blobs[item.key + '_mat'];
      if (matsArr) { im.instanceMatrix.array.set(matsArr); im.instanceMatrix.needsUpdate = true; }
      const colArr = hfGeo.blobs[item.key + '_col'];
      if (colArr) { im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(colArr), 3); }
      im.name = item.name; group.add(im);
      const isRoofTile = item.name.startsWith('hall_tile_');
      if (isRoofTile) tileMeshes.push(im);
      if (item.interior) ctx.markInterior(im);
      const noCast = item.noCastShadow || (ctx.quality?.trueLeaves === false && isRoofTile);
      const noRefl = !!ctx.quality?.pondReflLean && isRoofTile;
      if (noCast || noRefl) ctx.tag(im, { ...(noCast ? { noCastShadow: true } : {}), ...(noRefl ? { noReflect: true } : {}) });
      if (item.noPointShadow) ctx.tag(im, { noPointShadow: true });
    }
    if (ctx.quality?.roofLodDist > 0 && tileMeshes.length) {
      // Lightweight curved double-slope Suzhou tile fallback roof (~320 tris) swapped in beyond roofLodDist
      const nx = 16, nz = 10, xMax = S.GW.hoodInner, zMax = S.TILE_END + 0.14;
      const pos = [], uvs = [], idx = [];
      for (const side of [-1, 1]) {
        const base = pos.length / 3;
        for (let iz = 0; iz <= nz; iz++) {
          const az = (iz / nz) * zMax, z = side * az;
          for (let ix = 0; ix <= nx; ix++) {
            const x = -xMax + (2 * xMax * ix) / nx;
            const y = S.G(az) + 0.06 - S.sag(x, z);
            pos.push(x, y, z);
            uvs.push(x, az);
          }
        }
        for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
          const a = base + iz * (nx + 1) + ix, b = a + 1, c = a + nx + 1, d = c + 1;
          if (side > 0) idx.push(a, c, b, b, c, d);
          else idx.push(a, b, c, b, d, c);
        }
      }
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      fg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      fg.setIndex(idx);
      fg.computeVertexNormals();
      freeAfterUpload(fg);
      const farMat = mats.clone('roof_tile');
      farMat.name = 'hall_roof_far_mat';
      const farRoof = new THREE.Mesh(fg, farMat);
      farRoof.name = 'hall_roof_far';
      farRoof.visible = false;
      ctx.tag(farRoof, { noCastShadow: true, noPointShadow: true });
      group.add(farRoof);
      const rcx = H.center[0], rcy = H.floorY + 4.5, rcz = H.center[1];
      let tilesVis = true;
      ctx.onUpdate(() => {
        const p = ctx.camera.position;
        const d = Math.hypot(p.x - rcx, p.y - rcy, p.z - rcz);
        const lim = ctx.quality.roofLodDist * (ctx.lodScale || 1) + 6.0;
        if (tilesVis && d > lim + 1.0) {
          tilesVis = false;
          for (const m of tileMeshes) m.visible = false;
          farRoof.visible = true;
        } else if (!tilesVis && d < lim - 1.0) {
          tilesVis = true;
          for (const m of tileMeshes) m.visible = true;
          farRoof.visible = false;
        }
      });
    }
    for (const e of (hfGeo.meta.eaves || [])) ctx.addEaveLine(e.pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), e.opts);
    for (const c of (hfGeo.meta.cylinders || [])) ctx.collision.addCylinder(c[0], c[1], c[2], c[3], c[4]);
    for (const b of (hfGeo.meta.boxes || [])) ctx.collision.addBox(b[0], b[1]);
    ctx.registry.hallFrame = { spec: S, stats: {}, eaveTips: hfGeo.meta.eaveTips || { front: 0, rear: 0 }, columns: hfGeo.meta.columns || [] };
    console.log(`[hall_frame] loaded pre-baked static geo (${(hfGeo.meta.merged||[]).length} merged + ${(hfGeo.meta.instanced||[]).length} inst) in ${Math.round(performance.now() - tH0)} ms`);
    return;
  }
  const frameIt = buildFrameSteps(ctx, S, B, r);
  let frameSt;
  while (!(frameSt = frameIt.next()).done) await yieldNow();
  const frame = frameSt.value; tick('frame'); await yieldNow();
  const roof = buildRoof(ctx, S, B, r, frame); tick('roof'); await yieldNow();
  const walls = await buildWalls(ctx, S, B, r); tick('walls'); await yieldNow();
  const tiles = layRoofTiles(S, r);
  // r3b: the tiles, the ridge and the lime under them ride on the sagging purlins / rafters (S.sag, spec.js)
  const sagM = (it) => { const e = it.m.elements; e[13] -= S.sag(e[12], e[14]); };
  for (const arr of [tiles.pans, tiles.covers, tiles.dishui, tiles.huabian]) for (const it of arr) sagM(it);
  for (const g of tiles.mortar) B.add('lime|ext', sagGeo(tessX(g, 0.3), S));
  eaveZoneFillets(S, B, tiles.xOuter);
  const ridge = layRidge(S, r);
  for (const arr of Object.values(ridge.items)) for (const it of arr) sagM(it);
  for (const g of ridge.lime) B.add('lime|ext', sagGeo(tessX(g, 0.3), S));
  const coping = layCoping(S, r, walls.coping, walls.crest);
  tick('tiles'); await yieldNow();
  const det = buildDetails(ctx, S, B, r, { ...roof, xuanY: frame.xuan.yBase - 0.075 });
  for (const n of det.iron.nails) n.p.y -= S.sag(n.p.x, n.p.z);    // roof nails (飞椽 heads, 里口木) follow the sag
  for (const g of det.iron.hoops) B.add('iron|ext', g);
  tick('details'); await yieldNow();

  // ---------------------------------------------------------------- materials
  const aniso = Math.min(8, ctx.renderer.capabilities.getMaxAnisotropy?.() || 4);
  const rep = (t, u, v = u) => { for (const k of ['map', 'normalMap', 'roughnessMap']) t[k].repeat.set(1 / u, 1 / v); return t; };
  const tWz = wangzhuanTextures(aniso); rep(tWz, tWz.repeatU, tWz.repeatV); await yieldNow();
  const tZx = zhuanxiTextures(aniso); rep(tZx, tZx.repeat); await yieldNow();
  const tClay = clayTextures(aniso); rep(tClay, tClay.repeat); await yieldNow();
  const tIr = ironTextures(aniso); rep(tIr, tIr.repeat);
  tick('textures'); await yieldNow();

  const M = {};
  // library (shared programs with the rest of the scene)
  // exterior timber is weathered and dull: rougher (no silvery grazing sheen from the open-sky IBL under the eaves)
  M.wood = mats.clone('wood_frame', { vertexColors: true, roughness: 1.3 });
  // rafters / boards share the wood_frame program (one fewer shader); darker, smokier tint, finer grain via UV x2
  M.raf = mats.clone('wood_frame', { vertexColors: true, roughness: 1.35, color: new THREE.Color(0.8, 0.76, 0.72) });
  // interior timber: the sky IBL cannot know the roof occludes it — temper grazing sky reflections indoors
  M.woodInt = mats.clone('wood_frame', { vertexColors: true, envMapIntensity: 0.62, roughness: 1.12 });
  M.rafInt = mats.clone('wood_frame', { vertexColors: true, envMapIntensity: 0.7, roughness: 1.2, color: new THREE.Color(0.8, 0.76, 0.72) });
  M.panel = mats.clone('wood_frame', { vertexColors: true, color: new THREE.Color(0.86, 0.82, 0.78) });
  // r3b: library curvature wear on all hall timber (one shared program): rounded arrises a touch lighter / smoother where
  // the chestnut lacquer is rubbed, dirt in concave recesses (斗 欹, carved boards), hairline scratches within ~2 m
  for (const m of [M.wood, M.woodInt, M.raf, M.rafInt, M.panel]) {
    try { mats.upgrade(m, { wear: { edge: 0.35, curv: 55, foot: 0, footAmt: 0, scratch: 0.3, polish: 0, tint: [1.1, 1.07, 1.03], cavity: 0.5, cavTone: 0.8, cavRough: 0.08 } }); } catch (e) { console.warn('[hall_frame] wear', e); }
    // r5 (detail#6 / arch#19): deeper 栗壳色 chestnut lacquer, grain filled, crazing + seasoning checks (one program)
    chestnutLacquer(m);
  }
  M.lime = mats.clone('plaster_white', { color: new THREE.Color(0xa6a6a2), vertexColors: true });
  M.plExt = mats.clone('plaster_white', { vertexColors: true, userData: { groundY: -2, streakTop: H.floorY + 3.4 } });  // sheltered porch faces
  M.plGable = mats.clone('plaster_white', { vertexColors: true, userData: { groundY: H.floorY + 0.45, streakTop: H.floorY + S.hoodY(0) } });
  // r5 (arch#6): the rear face is sheltered by the 1.1 m eave: no library run-off streaks from the wall top (streakTop off)
  // and only a low damp band over the plinth (algae band height 0.15 m instead of the library 0.6 m)
  M.plRear = mats.clone('plaster_white', { vertexColors: true, userData: { groundY: H.floorY + 0.45, streakTop: 0, algaeHeight: 0.15 } });
  // r3: interior lime plaster = library plaster_interior (sky-visibility volume -> light falls off with depth from the
  // lattice) on tessellated panels whose vertex colour carries soot, grime band, patches and smudges (walls.js)
  M.plInt = mats.clone('plaster_interior', { vertexColors: true, color: new THREE.Color(0.66, 0.645, 0.62), normalScale: [1.5, 1.5] });
  // r3: granite 鼓磴 / 磉石 / sills use the library 金山石 (fine low-contrast speckle, 剁斧 tooling, sky visibility,
  // wetness); per-vertex colour carries grime bands and worn arrises. Exterior: damp band at the porch floor.
  M.gran = mats.clone('stone_granite', { vertexColors: true, color: new THREE.Color(0.64, 0.63, 0.61), userData: { groundY: H.floorY - 0.3 } });
  // r3b: 勒脚 plinth brick = library 青砖 brick_grey (2K bake, parallax-occluded recessed joints, micro-detail, mossy
  // joints, world-height algae band from the platform top); the per-vertex moss mask is folded into vertex colour below
  M.brickL = mats.clone('brick_grey', { vertexColors: true, userData: { groundY: H.floorY } });
  M.granInt = mats.clone('stone_granite', { vertexColors: true, color: new THREE.Color(0.58, 0.57, 0.555), envMapIntensity: 0.8, userData: { groundY: -20 } });
  // custom family (one program): clay tiles, 望砖, 砖细, granite, brick, iron
  // r3b: + library micro-detail and parallax occlusion (height in roughnessMap.a, tex.js ormTex); depths = relief range
  M.tile = hfMaterial(ctx, 'hall_tile', tClay, {}, { wetRough: 0.16 }, { detail: 'roof', pom: { depth: 0.0012, fade: 4, layers: 8 } });
  M.wz = hfMaterial(ctx, 'hall_wangzhuan', tWz, { normalScale: new THREE.Vector2(0.7, 0.7) }, {}, { detail: 'plaster', pom: { depth: 0.003, fade: 7 } });
  // fx ssr decides its resolve patch from the measured roughness map: the matte 望砖 (0.86) would be the only family member
  // without it -> a second program. A module-specified avgRoughness just under the wet threshold keeps ONE program.
  M.wz.userData.avgRoughness = 0.8;
  M.zx = hfMaterial(ctx, 'hall_zhuanxi', tZx, { normalScale: new THREE.Vector2(0.7, 0.7) }, {}, { detail: { preset: 'brick', scale: 0.6 }, pom: { depth: 0.0015 } });
  M.iron = hfMaterial(ctx, 'hall_iron', tIr, { metalness: 0.55 }, {}, { detail: 'metal', pom: { depth: 0.0008, fade: 3 } });

  const libFor = (key) => {
    if (key === 'wood|int') return M.woodInt;
    if (key === 'raf|int') return M.rafInt;
    if (key === 'stone|int') return M.granInt;
    if (key === 'pl|int') return M.plInt;
    if (key.startsWith('brick')) return M.brickL;
    const [k] = key.split('|');
    return { wood: M.wood, raf: M.raf, panel: M.panel, lime: M.lime, pl: M.plExt, plg: M.plGable, plr: M.plRear, stone: M.gran }[k];
  };
  const famFor = (key) => {
    const [k] = key.split('|');
    return { wz: [M.wz, KIND.wz], zx: [M.zx, KIND.masonry], iron: [M.iron, KIND.iron] }[k];
  };

  // ---------------------------------------------------------------- meshes
  const group = new THREE.Group();
  group.name = 'hall_frame_local';
  group.position.set(H.center[0], H.floorY, H.center[1]);
  root.add(group);
  const stats = {};
  const I = new THREE.Matrix4();
  let tY = performance.now();
  for (const key of B.keys()) {
    const g = B.merged(key);
    if (!g) continue;
    const fam = famFor(key);
    let mesh;
    if (fam) {
      mesh = hfInstanced(THREE, g, fam[0], [{ m: I, c: 1, t: [fam[1], 0, 0, 0] }], 'hall_' + key.replace('|', '_'));
    } else {
      if (key.startsWith('stone') || key.startsWith('brick')) { // moss mask (aLoc.y, sills / plinths) -> vertex colour for the library stone
        const c = g.attributes.color, l = g.attributes.aLoc, br = key.startsWith('brick');
        for (let i = 0; i < c.count; i++) { const m = Math.min(1, l.getY(i)) * (br ? 0.7 : 0.85); c.setXYZ(i, c.getX(i) * (1 - 0.66 * m), c.getY(i) * (1 - 0.56 * m), c.getZ(i) * (1 - 0.76 * m)); }
      }
      g.deleteAttribute('aLoc');
      if (key.startsWith('raf') || key.startsWith('panel')) { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * 2); }
      // weathered exterior timber (porch, eaves) is sun-bleached a little lighter than the lacquered interior members
      if (key === 'wood|ext' || key === 'raf|ext') { const c = g.attributes.color; for (let i = 0; i < c.count; i++) c.setXYZ(i, c.getX(i) * 1.16, c.getY(i) * 1.15, c.getZ(i) * 1.14); }
      mesh = new THREE.Mesh(g, libFor(key));
      mesh.name = 'hall_' + key.replace('|', '_');
    }
    group.add(mesh);
    if (key.endsWith('|int')) ctx.markInterior(mesh);
    if (key.startsWith('iron')) ctx.tag(mesh, { noCastShadow: true });
    stats[key] = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    if (performance.now() - tY > 60) { await yieldNow(); tY = performance.now(); }
  }
  tick('merge'); await yieldNow();

  // ---------------------------------------------------------------- instanced tiles
  const dsh = dishuiGeo(), hbn = huabianGeo();
  const inst = (geo, items, name, tag) => {
    if (!items.length) return null;
    const im = hfInstanced(THREE, geo, M.tile, items, name);
    group.add(im);
    if (tag) ctx.tag(im, tag);
    stats[name] = items.length;
    return im;
  };
  inst(panGeo(false), tiles.pans, 'hall_tile_pan'); await yieldNow();
  inst(coverGeo(false), tiles.covers, 'hall_tile_cover'); await yieldNow();
  inst(dsh.geo, [...tiles.dishui, ...coping.dishui], 'hall_tile_dishui');
  inst(hbn.geo, [...tiles.huabian, ...coping.huabian], 'hall_tile_huabian');
  inst(panGeo(true), [...ridge.items.liwa, ...ridge.items.coin], 'hall_tile_ridge');
  inst(coverGeo(true), [...ridge.items.guntong, ...coping.guntong], 'hall_tile_roll');
  inst(flatGeo(), ridge.items.flat, 'hall_tile_flat', { noPointShadow: true });
  // r3b: fallen leaves caught in the pan troughs (eaves, gable lanes, ridge foot) — one instanced draw in the tile program
  inst(leafGeo(), scatterLeaves(tiles, S, r), 'hall_leaves', { noCastShadow: true, noPointShadow: true });
  // nails
  {
    const items = det.iron.nails.map((n) => {
      const y = n.n.clone().normalize();
      const x = Math.abs(y.y) < 0.9 ? new THREE.Vector3(0, 1, 0).cross(y).normalize() : new THREE.Vector3(1, 0, 0);
      const z = new THREE.Vector3().crossVectors(x, y);
      return { m: new THREE.Matrix4().makeBasis(x, y, z).setPosition(n.p), c: 0.8 + 0.3 * r(), t: [KIND.iron, 0, 0, 0] };
    });
    if (items.length) { const im = hfInstanced(THREE, nailGeo(), M.iron, items, 'hall_nails'); group.add(im); ctx.tag(im, { noCastShadow: true }); }
  }
  // 砖额 plaques (one material each: own inscription textures, same program)
  await yieldNow();
  for (const pq of walls.plaques) {
    const tx = plaqueTextures(pq.text, aniso, pq.text.charCodeAt(0) % 97, pq.opts || {});
    await yieldNow();
    const mat = hfMaterial(ctx, 'hall_plaque', tx, { normalScale: new THREE.Vector2(1.0, 1.0) }, {}, { detail: { preset: 'brick', scale: 0.5 }, pom: { depth: 0.012, layers: 24, fade: 8, shadow: 0.8 } });
    const h = pq.y1 - pq.y0, w = pq.w;
    const g = new THREE.BoxGeometry(0.03, h, w);
    // face UVs normalised so the inscription reads left-to-right for a viewer outside
    const uv = g.attributes.uv, pos = g.attributes.position;
    for (let i = 0; i < uv.count; i++) {
      const zz = pos.getZ(i), yy = pos.getY(i);
      let u = zz / w + 0.5; if (pq.s > 0) u = 1 - u;
      uv.setXY(i, u, yy / h + 0.5);
    }
    g.translate(pq.x - pq.s * 0.003, (pq.y0 + pq.y1) / 2, pq.z);
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.count * 3).fill(1), 3));
    const im = hfInstanced(THREE, g, mat, [{ m: I, c: 1, t: [KIND.masonry, 0, 0, 0] }], 'hall_plaque');
    group.add(im);
  }
  tick('instances');

  // ---------------------------------------------------------------- eave drip lines (world)
  group.updateMatrixWorld(true);
  const toWorld = (p) => p.clone().applyMatrix4(group.matrixWorld);
  const tipsFront = [], tipsRear = [];
  for (const it of tiles.dishui) (it.tipOf > 0 ? tipsFront : tipsRear).push(dsh.tip.clone().applyMatrix4(it.m));
  for (const tips of [tipsFront, tipsRear]) {
    tips.sort((a, b) => a.x - b.x);
    const pts = tips.filter((_, i) => i % 3 === 0 || i === tips.length - 1).map(toWorld);
    if (pts.length > 1) ctx.addEaveLine(pts, { rate: 1, source: 'hall_frame' });
  }
  for (const line of walls.copingDrip) ctx.addEaveLine(line.map((p) => toWorld(new THREE.Vector3(...p))), { rate: 0.25, source: 'hall_frame_coping' });

  // ---------------------------------------------------------------- collision (world)
  const [cx, cz] = H.center, fy = H.floorY;
  for (const c of frame.columns) if (c.visible) ctx.collision.addCylinder(cx + c.x, cz + c.z, c.r + 0.02, fy, fy + Math.min(c.top, 3.0));
  for (const [a, b] of walls.boxes) ctx.collision.addBox([cx + a[0], fy + a[1], cz + a[2]], [cx + b[0], fy + b[1], cz + b[2]]);

  tick('rest');
  const tileCount = tiles.pans.length + tiles.covers.length + tiles.dishui.length + tiles.huabian.length;
  if (prof) { let yy = 0; for (const t of tipsFront) yy += t.y; console.log(`[hall_frame] front drip tips ${tipsFront.length}, mean yr ${(yy / Math.max(1, tipsFront.length)).toFixed(3)}, zr ${(tipsFront[0]?.z ?? 0).toFixed(3)}`); }
  if (prof) { let tri = 0, n = 0; group.traverse((o) => { if (!o.isMesh) return; n++; const g = o.geometry; const t = g.index ? g.index.count / 3 : g.attributes.position.count / 3; tri += t * (o.isInstancedMesh ? o.count : 1); }); console.log(`[hall_frame] meshes ${n}, geometry triangles ${tri}`); }
  if (prof) console.log(`[hall_frame] roof tiles ${tileCount} (pans ${tiles.pans.length}, covers ${tiles.covers.length}), ridge ${ridge.items.liwa.length} 立瓦`);
  // r5: columns (hall-local x / z, shaft radius r, 鼓磴 drum radius drumR) so the joinery can scribe sills round the drums
  ctx.registry.hallFrame = { spec: S, stats, eaveTips: { front: tipsFront.length, rear: tipsRear.length }, columns: frame.columns };
  if (ctx.params?.has('hfprog')) { // debug: which programs do my materials use (main pass)
    let n = 0;
    ctx.onUpdate(() => {
      if (++n !== 20) return;
      const progs = new Map();
      root.traverse((o) => { if (!o.material) return; const p = ctx.renderer.properties.get(o.material).currentProgram; if (p) { const k = p.cacheKey; if (!progs.has(k)) progs.set(k, []); progs.get(k).push(o.name + '/' + o.material.name); } });
      console.log(`[hall_frame] programs total ${ctx.renderer.info.programs.length}; mine(main, per material) ${progs.size}: ` + [...progs.values()].map((v) => [...new Set(v.map((s) => s.split('/')[1]))].join('+') + '(' + v.length + ')').join(' | '));
    });
  }
}
