// 亭榭廊 — the hill pavilion 留雲亭, the water pavilion 臨漪榭 and the covered corridor 游廊.
// Construction follows Suzhou practice (营造法原): real timber members (columns on 鼓磴, 枋/夹堂板/连机,
// round 桁, 扒梁/童柱/坐斗, 老戗 + 嫩戗 on 菱角木/箴木/扁担木, 摔网椽 + 立脚飞椽 under whitewashed 望砖),
// 蝴蝶瓦 roofs built from REAL instanced tile shells (底瓦, 盖瓦, 滴水, 花边, 黄瓜环, 斜沟), 万川 挂落,
// 吴王靠 benches, lattice leaves, 2200 K silk lanterns.
// Static geometry is merged per material into two batches: outdoor (B) and under-roof (BU, tagged interior so
// sheltered timber only sees a fraction of the sky IBL). Tiles: one InstancedMesh per template and structure.
import * as THREE from 'three';
import { Batch, makeMaterials } from './pavilions/kit.js';
import { CT_PAVGY } from './contact/apron.js';
import { applyJunctionLib } from './rockery/material.js';
import { wangZhuanTexture, silkTexture, silkGlowTexture, mossTexture, paperGlowTexture } from './pavilions/textures.js';
import { buildTemplates } from './pavilions/tiles.js';
import { buildHexPavilion } from './pavilions/hexpavilion.js';
import { buildWaterPavilion } from './pavilions/waterpavilion.js';
import { buildCorridor } from './pavilions/corridor.js';
import { Webs, cobwebMaterial } from './pavilions/cobweb.js';
import { noise } from '../core/util.js';
import { freeAfterUpload } from '../core/baked.js';

const sst = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** r4 lived-in traces baked into the vertex colours (world-space noise, positions are world coordinates):
 *  望砖 'wz': tea-coloured leak stains with darker tide rims + grey-green mildew toward the damp eaves;
 *  'ridge' (plastered ridges, 竖带, bedding): the dark 青灰 wash weathered off in patches, darker damp blotches. */
function weatherColors(key, geo) {
  if (key !== 'wz' && key !== 'ridge' && key !== 'plaster') return;
  const P = geo.attributes.position, C = geo.attributes.color;
  if (!P || !C) return;
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i);
    let r = 1, g = 1, b = 1;
    if (key === 'wz') {
      const n1 = noise.fbm3(x * 0.9 + 3.1, y * 0.9, z * 0.9, 3);
      const stain = sst(0.12, 0.24, n1), rim = sst(0.06, 0.12, n1) * (1 - sst(0.18, 0.27, n1));
      r *= 1 - 0.2 * stain - 0.26 * rim; g *= 1 - 0.28 * stain - 0.34 * rim; b *= 1 - 0.45 * stain - 0.5 * rim;
      const m = sst(0.2, 0.45, noise.fbm3(x * 2.7 + 11, y * 2.7, z * 2.7, 2));
      r *= 1 - 0.22 * m; g *= 1 - 0.17 * m; b *= 1 - 0.23 * m;
      const v = 0.93 + 0.1 * noise.noise3(x * 4.3, y * 4.3, z * 4.3);
      r *= v; g *= v; b *= v;
    } else if (key === 'plaster') {
      // low bench walls: scuffed / dirtier toward the brick plinth, uneven limewash
      const k = (0.84 + 0.16 * sst(0.4, 0.75, y < 2 ? y : 9)) * (0.95 + 0.06 * noise.noise3(x * 2.1, y * 2.1, z * 2.1));
      r *= k; g *= k * 0.995; b *= k * 0.98;
    } else {
      const wash = sst(0.18, 0.42, noise.fbm3(x * 1.7 + 7, y * 1.7, z * 1.7, 3));
      const damp = sst(0.15, 0.45, noise.fbm3(x * 0.6 - 4, y * 0.6, z * 0.6, 2));
      const k = (1 + 0.75 * wash) * (1 - 0.22 * damp) * (0.94 + 0.08 * noise.noise3(x * 5.1, y * 5.1, z * 5.1));
      r *= k; g *= k * 1.005; b *= k * (1 - 0.03 * wash);
    }
    C.setXYZ(i, C.getX(i) * r, C.getY(i) * g, C.getZ(i) * b);
  }
  C.needsUpdate = true;
}

export const meta = { name: 'pavilions', label: '亭榭廊', order: 30 };

/** cap direct (punctual) light on a material: radiance from lights closer than a lamp should ever be is clamped */
function capDirect(m, base, cap) {
  const obc = base.onBeforeCompile, key = base.customProgramCacheKey;
  m.onBeforeCompile = function (shader, r) {
    if (obc) obc.call(this, shader, r);
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      { // hue-preserving clamp (a per-channel min turned the 2200 K candle light on the silk into neutral white)
        vec3 dd = reflectedLight.directDiffuse, ds = reflectedLight.directSpecular;
        reflectedLight.directDiffuse = dd * min( 1.0, ${cap.toFixed(3)} / max( max( dd.r, dd.g ), max( dd.b, 1e-5 ) ) );
        reflectedLight.directSpecular = ds * min( 1.0, ${(cap * 0.4).toFixed(3)} / max( max( ds.r, ds.g ), max( ds.b, 1e-5 ) ) ); }`);
  };
  m.customProgramCacheKey = function () { return (key ? key.call(this) : '') + '|pavCap' + cap; };
  m.needsUpdate = true;
  return m;
}

/** daylight bounce on down-facing faces (lantern undersides under a roof see the lit floor, which the sky IBL from
 *  below does not carry): emissive += albedo * k * max(-N.y, 0) * sky * day. A real-time trick (nonPhysicalEmissive). */
function groundBounce(m, ctx, k) {
  const obc = m.onBeforeCompile, key = m.customProgramCacheKey;
  const U = ctx.env.uniforms;
  m.onBeforeCompile = function (shader, r) {
    if (obc) obc.call(this, shader, r);
    shader.uniforms.pavBncDay = U.uDay; shader.uniforms.pavBncZ = U.uSkyZenith; shader.uniforms.pavBncH = U.uSkyHorizon;
    shader.fragmentShader = 'uniform float pavBncDay;' + String.fromCharCode(10) + 'uniform vec3 pavBncZ;' + String.fromCharCode(10) + 'uniform vec3 pavBncH;' + String.fromCharCode(10) + shader.fragmentShader.replace('#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      { vec3 pavWN = inverseTransformDirection( normal, viewMatrix );
        totalEmissiveRadiance += diffuseColor.rgb * ${k.toFixed(3)} * max( -pavWN.y, 0.0 ) * mix( pavBncH, pavBncZ, 0.25 ) * pavBncDay; }`);
  };
  m.customProgramCacheKey = function () { return (key ? key.call(this) : '') + '|pavBnc' + k; };
  m.userData.nonPhysicalEmissive = true;
  m.needsUpdate = true;
  return m;
}

const PV_FLOOR = (ctx) => ctx.layout.PAVILION?.floorY ?? 4.5;
// geometries that get the library's soft-arris / crease attribute (mats.edges): everything seen at 0.6-2 m
const EDGE_KEYS = new Set(['frame', 'ext', 'extH', 'lattice', 'panel', 'granite', 'graniteHex', 'floor', 'brick', 'plaster', 'rafter', 'ridge']);   // r6: + graniteHex (r6_wet)

export async function build(ctx, root) {
  const { mats } = ctx;
  // r5 core 11.9: no synchronous stretch > ~200 ms - one task per heavy step
  const yieldStep = async () => { try { if (ctx.yield) await ctx.yield(); } catch (e) { /* */ } };
  const M = makeMaterials(ctx);
  // Shader-program budget: only FOUR material configurations are used by the whole module -
  //   wood (all timber, plaque, lantern frames) / stone (granite, 方砖, brick, plaster, ridges, 望砖, moss)
  //   / roof tiles (roof_tile + vertex colours, shared with the hall roof) / silk (lantern silk + window paper).
  // Variants differ only in textures / uniforms, so they share programs.
  const white = new THREE.Color(1, 1, 1);
  M.wz = M._mk('plaster_white', { map: wangZhuanTexture(), color: white });          // 望砖 (whitewashed, joints on the rafters)
  M.wz.name = 'pav_wangzhuan';
  M.ridge = M._mk('plaster_white', { colorK: 0.13 });                                 // dark lime mortar, plastered ridges, bedding
  M.moss = M._mk('plaster_white', { map: mossTexture(), color: white });            // cushion moss at plinth / pier bases
  M.moss.name = 'pav_moss';
  M.tileM = mats.clone('roof_tile', { vertexColors: true });                         // real tile shells (merged)
  M.tileM.name = 'pav_tile';
  // lantern frame / silk / window paper: the candle's point light sits 10-15 cm from these surfaces (irradiance of
  // a few hundred) - cap their direct light so only the emissive core reads as the glow (no blown silk, no specks)
  M.lanternFrame = capDirect(M.frame.clone(), M.frame, 0.35);
  M.lanternFrame.roughness = 1.9;
  groundBounce(M.lanternFrame, ctx, 0.35);
  // shared prepass stand-in for the lantern shells (hidden from the core prepass by their noAO tag)
  M.prepassNormal = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  M.iron = M.frame;
  M.silkProto = mats.clone('silk_lantern', { map: silkTexture(5), side: THREE.DoubleSide, transparent: false, opacity: 1, depthWrite: true });
  M.silkProto.emissiveMap = silkGlowTexture(5);
  M.silkProto.color = new THREE.Color(0.86, 0.8, 0.68);
  capDirect(M.silkProto, M.silkProto, 0.4);
  M.silkProto.name = 'pav_silk';
  // window paper: same program as the silk (paper map + soft glow map), opaque, both faces
  M.paper = M.silkProto.clone();
  M.paper.onBeforeCompile = M.silkProto.onBeforeCompile; M.paper.customProgramCacheKey = M.silkProto.customProgramCacheKey;
  try { const pt = mats.textures('paper_window'); if (pt && pt.map) M.paper.map = pt.map; } catch (e) { /* */ }
  M.paper.emissiveMap = paperGlowTexture(9);
  M.paper.color = new THREE.Color(0.96, 0.93, 0.86);
  M.paper.name = 'pav_paper';

  // ---- r4 de-perfection / library adoption (CONTRACT 11.8): per-piece variation, ground heights for the
  // hand / splash bands, an open-air 方砖 (matte, dusty, leaves blown in against the bench bases and kerbs)
  M.ext.userData.groundY = 0.33;                                                    // corridor + 臨漪榭 floors
  M.extH = M._mk('wood_exterior', { userData: { groundY: PV_FLOOR(ctx) } });        // 留雲亭 benches (hand band)
  M.extH.name = 'pav_wood_exterior_hex';
  M.floor.roughness = (M.floor.roughness ?? 1) * 2.3;      // outdoor pavilion 方砖: unpolished, matte (not oiled 金砖)
  M.floor.color.multiplyScalar(1.3);
  Object.assign(M.floor.userData, { avgRoughness: 0.62, slabVar: 0.14, wear: { edge: 0, footAmt: 0, scratch: 0.15, polish: 0.25 } });
  try { mats.upgrade(M.floor, { grime: { preset: 'paving', streak: 0, splash: 0.25, cavity: 0.8, moss: 0.35, dust: 0.3, litter: 1.0, density: 2.2 } }); } catch (e) { console.warn('[pavilions] floor grime', e); }
  M.granite.userData.slabVar = 0.1;
  // r6 (r6_wet, a5-art#2 / detail#2): the 留雲亭 plinth, its steps and the apron kerbs use their own granite clone (bucket
  // 'graniteHex', same library program, name kept for photo mode). The shared pavilion granite (colour 1.0 x tint 0.84-1)
  // read near-white beside the hall / terrain 金山石 (0.64-0.8): weathered, grimier stone under the hex eave.
  M.graniteHex = M._mk('stone_granite', { colorK: 0.7 });
  Object.assign(M.graniteHex.userData, { slabVar: 0.16, grime: { preset: 'paving', splash: 1.0, cavity: 1.0, moss: 0.6, dust: 0.5 } });
  // r7 s3 contact (?ctpavgy): graniteHex has no groundY -> the library damp / algae band and the deperf splash fallback were
  // referenced to y = 0, 4.2 m below the hill plinth (clean foot, hard line). The apron top is the plinth's real ground.
  if (CT_PAVGY) M.graniteHex.userData.groundY = ctx.layout.PAVILION.groundY + 0.022;
  // GROUND step 3 (?ctjunction, DEFAULT OFF; contact): the plinth / step / kerb stone takes on the ground's material where it meets the soil
  applyJunctionLib(M.graniteHex, ctx, 'granite');
  if (M.graniteHex.userData.ctJnLib) (ctx.registry.ctJnMats ||= []).push({ mat: M.graniteHex, vertexOnly: ['uRkGround', 'uCtAlb'] });
  M.plaster.userData.groundY = 0.3;                        // bench walls stand on the corridor floor: damp foot band

  M.webs = ctx.params.has('pavnowebs') ? null : new Webs();
  await yieldStep();
  const T = buildTemplates();
  const B = new Batch(), BU = new Batch();
  const sets = [];
  const only = ctx.params.get('pav');   // debug: build one structure (hex|water|corridor)
  if (!only || only === 'hex') { await yieldStep(); sets.push(buildHexPavilion(ctx, root, M, ctx.rand(101), B, BU, T).ts); }
  if (!only || only === 'water') { await yieldStep(); sets.push(buildWaterPavilion(ctx, root, M, ctx.rand(202), B, BU, T).ts); }
  if (!only || only === 'corridor') { await yieldStep(); sets.push(buildCorridor(ctx, root, M, ctx.rand(303), B, BU, T).ts); }
  await yieldStep();

  const g = new THREE.Group(); g.name = 'pavilions-static';
  const gu = new THREE.Group(); gu.name = 'pavilions-under-roof';
  const gt = new THREE.Group(); gt.name = 'pavilions-tiles';
  root.add(g, gu, gt);
  // 'ridge' (tile bedding + ridges) is the roofs' sun-shadow caster: it is continuous under the tile shells, so the
  // 540k-triangle tile meshes stay out of the shadow pass (their own corrugation shading comes from GTAO)
  const noCast = ['paper', 'lattice', 'rafter', 'wz', 'ext', 'extH', 'iron', 'panel', 'moss'];
  const eStat = { ms: 0, tris: 0 };
  const prep = (key, geo) => {
    if (!ctx.params.has('pavnoweather')) weatherColors(key, geo);
    if (!EDGE_KEYS.has(key) || !mats.edges || ctx.params.has('pavnoedge') || ctx.quality?.edge === false) return geo;
    const t0 = performance.now();
    const out = mats.edges(geo, { angle: 32 });
    eStat.ms += performance.now() - t0; eStat.tris += out.attributes.position.count / 3;
    return out;
  };
  B.flush(g, M, (key, mesh) => { if (noCast.includes(key)) mesh.userData.noCastShadow = true; }, prep);
  await yieldStep();
  // under-roof timber / 望砖: same programs, but a duller sky reflection on top of the interior IBL scale
  // (no plastic white streaks on purlins and 戗 that only see the sky at grazing angles)
  const MU = { ...M };
  for (const k of ['frame', 'rafter', 'wz']) {
    const m = M[k].clone();
    m.onBeforeCompile = M[k].onBeforeCompile; m.customProgramCacheKey = M[k].customProgramCacheKey;
    m.envMapIntensity = (M[k].envMapIntensity ?? 1) * 0.5;
    // the core sun shadow only darkens to ~40-55%: keep its specular off sheltered timber (factor > 1 is clamped
    // after the roughness map, so this just pushes the grain toward matte)
    m.roughness = k === 'wz' ? 1.4 : 1.75;
    MU[k] = m;
  }
  BU.flush(gu, MU, (key, mesh) => { if (key !== 'wz') mesh.userData.noCastShadow = true; }, prep);
  await yieldStep();
  ctx.tag(gu, { interior: true });
  if (M.webs) {     // r4: corner cobwebs (one transparent mesh, sheltered: interior IBL)
    const wm = M.webs.mesh(cobwebMaterial());
    if (wm) { gu.add(wm); ctx.tag(wm, { interior: true, noShadow: true, noAO: true }); wm.userData.noReflect = true; }
  }
  let nTiles = 0;
  for (const ts of sets) { if (!ts) continue; nTiles += ts.count; ts.flush(gt, M.tileM, T); await yieldStep(); }
  ctx.tag(gt, { noPointShadow: true, noCastShadow: true, ...(ctx.quality?.pondReflLean ? { noReflect: true } : {}) });
  if (ctx.quality?.zeroLossOpt) {
    gt.traverse((o) => { if (o.isMesh && o.geometry) freeAfterUpload(o.geometry); });
  }
  if (ctx.quality?.roofLodDist > 0) {
    const lodTiles = [];
    gt.updateMatrixWorld(true);
    for (const ch of gt.children) {
      if (!ch.isMesh || !ch.geometry) continue;
      if (!ch.geometry.boundingSphere) ch.geometry.computeBoundingSphere();
      const bs = ch.geometry.boundingSphere;
      lodTiles.push({ mesh: ch, cx: bs.center.x, cy: bs.center.y, cz: bs.center.z, r: bs.radius, vis: true });
    }
    if (lodTiles.length) {
      ctx.onUpdate(() => {
        const p = ctx.camera.position;
        const base = ctx.quality.roofLodDist * (ctx.lodScale || 1);
        for (const it of lodTiles) {
          const d = Math.hypot(p.x - it.cx, p.y - it.cy, p.z - it.cz) - it.r;
          if (it.vis && d > base + 1.0) { it.vis = false; it.mesh.visible = false; }
          else if (!it.vis && d < base - 1.0) { it.vis = true; it.mesh.visible = true; }
        }
      });
    }
  }
  g.traverse((o) => {
    if (!o.isMesh || (o.name !== 'moss' && o.name !== 'paper')) return;
    o.userData.noPointShadow = true;
    // window paper: kept out of GTAO's own darkening (noAO) but still in the depth prepass via its own normal material
    if (o.name === 'paper') { o.userData.noAO = true; o.userData.prepassMaterial = M.prepassNormal; }
  });
  M.paper.userData.translucency = 0.5;
  ctx.lights.addEmissive(M.paper, { color: 0xffc890, intensity: 0.34, flicker: 0.08, dayIntensity: 0.12 });
  console.log(`[pavilions] ${nTiles} tile shells; edges ${Math.round(eStat.tris / 1000)}k tris in ${Math.round(eStat.ms)} ms`);
}
