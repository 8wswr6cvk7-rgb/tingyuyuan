// 听雨堂 小木作 + 台基 + 地面: platform, floors, front 长窗/半窗/横风窗, interior 落地罩/纱槅/横披/屏门/板壁,
// rear door + 和合窗, porch 挂落. Fills the openings hall_frame leaves (see layout.HALL.openings).
// Geometry is generated procedurally and merged per material (one draw call per bucket).
// Window paper / gauze glow: lamp light transmitted through the sheets is baked per vertex on the first
// frame (when every room is furnished and lit) — see hall_joinery/glow.js.
import * as THREE from 'three';
import { Bucket, Builder } from './hall_joinery/geo.js';
import { buildPlatform } from './hall_joinery/platform.js';
import { buildJoinery } from './hall_joinery/joinery.js';
import { createPaperAtlas, createGauzeAtlas } from './hall_joinery/textures.js';
import { bakeGlow } from './hall_joinery/glow.js';
import { buildLitter } from './hall_joinery/litter.js';
import { noise } from '../core/util.js';

export const meta = { name: 'hall_joinery', label: '小木装修', order: 30 };

const PAPER_NIGHT = 0.82;     // outside paper: emissive scale of the baked lamp transmission (glow.x)
const GAUZE_NIGHT = 0.42;     // 纱槅 silk lit through from the room behind (night)
const GAUZE_DAY = 0.065;      // ... and by daylight from the neighbouring room
const PAPER_DAY = 0.62;       // daylight glow of the paper seen from inside

/**
 * Transmission patch: emissive *= glow.x * uHJNight + glow.y * uHJDay (per-vertex baked light from behind).
 * Optional condition map (outside paper): albedo *= cond.rgb, transmission *= cond.a.
 */
function patchTransmit(m, U, condTex) {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (sh, r) {
    prev?.call(this, sh, r);
    sh.uniforms.uHJNight = U.night; sh.uniforms.uHJDay = U.day;
    if (condTex) sh.uniforms.uHJCond = { value: condTex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 glow;
varying vec2 vGlowHJ;
${condTex ? '#ifndef USE_UV1\nattribute vec2 uv1;\n#endif\nvarying vec2 vCondUvHJ;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vGlowHJ = glow;${condTex ? '\nvCondUvHJ = uv1;' : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uHJNight; uniform float uHJDay;
varying vec2 vGlowHJ;
${condTex ? 'uniform sampler2D uHJCond;\nvarying vec2 vCondUvHJ;' : ''}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
${condTex ? `vec4 hjCond = texture2D( uHJCond, vCondUvHJ );
diffuseColor.rgb *= mix( vec3( 1.0 ), hjCond.r * 1.2 * mix( vec3( 1.0 ), vec3( 1.0, 0.9, 0.72 ), hjCond.g ), 1.0 - vGlowHJ.y );   // outside face only (glow.y = 0 there)
float hjT = hjCond.b * 1.18;` : 'float hjT = 1.0;'}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance *= ( vGlowHJ.x * uHJNight + vGlowHJ.y * uHJDay ) * hjT;`);
  };
  const pk = m.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : null;
  m.customProgramCacheKey = () => (pk ? pk() : '') + (condTex ? '|hjtrC' : '|hjtr');
  m.needsUpdate = true;
}

/**
 * Floor polish patch: roughness *= hjPol.x (per vertex: per-tile 桐油 sheen, waxed traffic paths < 1, dust > 1).
 * Chains after the library patch (which defines roughnessFactor from the ORM texel).
 */
function patchPolish(m, o = {}) {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (sh, r) {
    prev?.call(this, sh, r);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 hjPol;\nvarying float vHJPol;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHJPol = hjPol.x;');
    let fs = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vHJPol;');
    const lib = 'float roughnessFactor = roughness * mlTO.g;';
    let mod = '\nroughnessFactor = clamp( roughnessFactor * vHJPol, 0.04, 1.0 );';
    // r5 art#4: the foot-worn dish of a tread / 阶沿石 (hjPol < 1) is a real hollow: tell the library wet model (mlHeight =
    // texture height, read by its film term) so a shallow rain film stands there instead of draining like a crown
    if (o.film && fs.includes('float mlHeight')) mod += '\nmlHeight = mix( mlHeight, min( mlHeight, 0.06 ), clamp( ( 1.0 - vHJPol ) * 2.6 - 0.08, 0.0, 1.0 ) );';
    if (fs.includes(lib)) fs = fs.replace(lib, lib + mod);
    else fs = fs.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>' + mod);
    if (o.despeck) {
      // r5 detail#21: the library 金砖 recipe sprinkles 6 mm specks / pits evenly over every tile (read as a porcelain dot
      // field at 1 m): keep the albedo within +-9 % of its own 8-texel average (clay cloud, stains, firing tone survive)
      // and read the normal map one mip softer so the pits stop sparkling
      fs = fs.replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
{ vec3 hjB = diffuse * texture2D( map, vMapUv, 3.0 ).rgb; diffuseColor.rgb = clamp( diffuseColor.rgb, hjB * 0.91, hjB * 1.09 ); }
#endif`);
      fs = fs.replace('texture2D( normalMap, vNormalMapUv )', 'texture2D( normalMap, vNormalMapUv, 1.5 )');
    }
    sh.fragmentShader = fs;
  };
  const pk = m.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : null;
  m.customProgramCacheKey = () => (pk ? pk() : '') + (o.film ? '|hjpolF' : o.despeck ? '|hjpolD' : '|hjpol');
  m.needsUpdate = true;
}

/**
 * r5 (detail#6 / arch#19): 栗壳色 chestnut lacquer on the joinery woods, matched to hall_frame's structural timber: the
 * library figure is pulled toward its own mip-blurred average (grain filled by the lacquer, figure only in the light),
 * desaturated and tinted to a deeper warm brown; fine 断纹 lacquer crazing in patches (transverse 蛇腹断 hairlines).
 * All parameters are uniforms: the frame / lattice / panel clones keep sharing their programs.
 * o: { grain (exponent: lower = flatter), sat, tint [r,g,b], craze (0..1 darkening), uvm (metres per vMapUv unit) }
 */
function lacquerJ(m, o = {}) {
  const U = {
    uHJLq: { value: new THREE.Vector4(o.grain ?? 0.45, o.sat ?? 0.82, o.craze ?? 0.12, o.uvm ?? 0.5) },
    uHJLqT: { value: new THREE.Vector3(...(o.tint || [0.74, 0.66, 0.63])) },
  };
  m.userData.hjLacquer = U;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (sh, r) {
    prev?.call(this, sh, r);
    if (!sh.fragmentShader.includes('#include <map_fragment>')) return;
    sh.uniforms.uHJLq = U.uHJLq; sh.uniforms.uHJLqT = U.uHJLqT;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec4 uHJLq; uniform vec3 uHJLqT;
float hjH1( float n ) { return fract( sin( n * 127.1 + 0.31 ) * 43758.5453 ); }
float hjN1( float x ) { float i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f ); return mix( hjH1( i ), hjH1( i + 1.0 ), f ); }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
{
  vec3 hjM = max( diffuse * texture2D( map, vMapUv, 8.0 ).rgb, vec3( 1e-4 ) );
  vec3 hjC = hjM * pow( max( diffuseColor.rgb, vec3( 1e-5 ) ) / hjM, vec3( uHJLq.x ) );
  float hjL = dot( hjC, vec3( 0.2126, 0.7152, 0.0722 ) );
  hjC = mix( vec3( hjL ), hjC, uHJLq.y ) * uHJLqT;
  // 断纹: transverse hairline lacquer cracks in wavy rows (~2 cm), only in patches, faded out before they alias
  vec2 hq = vMapUv * uHJLq.w;
  float hjB = hq.x * 52.0 + 0.6 * hjN1( hq.y * 13.0 );
  float hjId = floor( hjB ), hjF = fract( hjB ), hjFw = fwidth( hjB );
  float hjSeg = step( 0.55, hjN1( hq.y * 17.0 + hjId * 3.7 ) ) * step( 0.3, hjH1( hjId * 1.37 ) );
  float hjCz = ( 1.0 - smoothstep( 0.02, 0.02 + 1.2 * hjFw + 0.015, abs( hjF - 0.25 - 0.5 * hjH1( hjId ) ) ) ) * hjSeg;
  hjCz *= ( 1.0 - smoothstep( 0.08, 0.25, hjFw ) ) * smoothstep( 0.5, 0.75, hjN1( hq.x * 1.7 + 3.0 * hjN1( hq.y * 2.3 + 7.1 ) ) );
  diffuseColor.rgb = hjC * ( 1.0 - uHJLq.z * hjCz );
}
#endif`);
  };
  const pk = m.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : null;
  m.customProgramCacheKey = () => (pk ? pk() : '') + '|hjlq';
  m.needsUpdate = true;
}

export async function build(ctx, root) {
  const { layout, mats } = ctx;
  const H = layout.HALL;
  root.position.set(H.center[0], H.floorY, H.center[1]);
  root.updateMatrixWorld(true);
  const W = (x, y, z) => [H.center[0] + x, H.floorY + y, H.center[1] + z];

  // ------------------------------------------------------------------ buckets
  const K = {
    latE: new Bucket('lattice_ext'), latI: new Bucket('lattice_int'),
    panE: new Bucket('panel_ext'), panI: new Bucket('panel_int'),
    frmE: new Bucket('frame_ext'), frmI: new Bucket('frame_int'),
    paperOut: new Bucket('paper_out', { uv1: true, glow: true }),
    paperIn: new Bucket('paper_in', { uv1: true, glow: true }),
    gauze: new Bucket('gauze', { glow: true }),
    tileE: new Bucket('tile_ext', { glow: true, glowName: 'hjPol' }), tileI: new Bucket('tile_int', { glow: true, glowName: 'hjPol' }),
    board: new Bucket('boards', { glow: true, glowName: 'hjPol' }), granite: new Bucket('granite', { glow: true, glowName: 'hjPol', slab: true }),
    brick: new Bucket('brick'), plasterI: new Bucket('plaster_int'), metal: new Bucket('metal'), brass: new Bucket('brass'),
    moss: new Bucket('moss'),   // r3: cushion moss in the step joints / at the foot of the platform
    leaves: new Bucket('litter'),   // r3b: fallen leaves in the porch corners / tread corners
  };
  const B = new Builder();
  B.all = Object.values(K);   // r3b: leaf warps deform every bucket

  const T = [performance.now()];
  const tick = () => T.push(performance.now());
  // ------------------------------------------------------------------ atlases
  const paper = createPaperAtlas();
  const gauze = createGauzeAtlas();
  const gauzeCache = new Map();
  let paperN = 0;
  const A = {
    // every papered field gets its own region: panes age, get re-papered and patched individually
    paperField(info) {
      const i = paperN++;
      const age = ((i * 0.618034) % 1) * 0.8 + 0.1;
      return { paper: paper.add(info.W, info.H, info.bw, info.pat, 17 + i * 31, { age, warm: age * 0.9 }) };
    },
    gauze(Wf, Hf, kind, clear) {
      const key = kind && kind.couplet !== undefined ? `c${kind.couplet}|${Wf.toFixed(3)}` : null;
      if (key && gauzeCache.has(key)) return gauzeCache.get(key);
      const uv = gauze.add(Wf, Hf, kind, clear);
      if (key) gauzeCache.set(key, uv);
      return uv;
    },
    gauzePlain(Wf, Hf) {
      if (!gauzeCache.has('plain')) gauzeCache.set('plain', gauze.add(2.0, 0.5, 'plain'));
      const uv = gauzeCache.get('plain');
      return (x, y) => uv((x / Wf) * 2.0, (y / Hf) * 0.5);
    },
  };

  // r5 (core rule 11.9): no synchronous stretch > ~200 ms while loading -> give the main thread back between steps
  const Y = typeof ctx.yield === 'function' ? () => ctx.yield() : () => Promise.resolve();
  tick();
  await Y();
  // ------------------------------------------------------------------ geometry
  const plat = buildPlatform(ctx, B, K, H);
  tick();
  await Y();
  const jit = buildJoinery(ctx, B, K, A);
  let jr;
  while (!(jr = jit.next()).done) await Y();
  const join = jr.value;
  B.shade = null; B.reset();
  await Y();
  const nLeaves = buildLitter(B, K.leaves, H);
  tick();
  await Y();

  // ------------------------------------------------------------------ materials
  // Program budget: materials are chosen so that they share shader programs — the 槛框 use the lattice
  // wood (joinery, not structural timber), iron and brass are one metal config with different colours,
  // and both paper faces run the same patched program (emissiveMap + condition map + baked glow).
  const vc = { vertexColors: true };
  const mLat = mats.clone('wood_lattice', vc);
  const mPan = mats.clone('wood_panel', vc);
  const mFrm = mats.clone('wood_lattice', { vertexColors: true, color: new THREE.Color(0.9, 0.88, 0.86) });
  // r3b library wear on the joinery lacquer: hairline scratches (roughness, < 2.5 m) and a darker scuffed band just above
  // the floor (userData.groundY = finished floor). The curvature edge / cavity terms stay off: our arrises are flat
  // chamfers (the worn arrises / hand zones are per-vertex, leaf.js). One shared config -> one program per base.
  const WEAR_J = { edge: 0, cavity: 0, foot: 0.05, footAmt: 0.75, scratch: 0.6 };
  for (const m of [mLat, mPan, mFrm]) {
    m.userData.groundY = H.floorY;
    m.userData.detailScale = 1.4;   // r3b: hero joinery seen at 0.6-1 m: stronger library micro-detail (uniform only)
    try { mats.upgrade?.(m, { wear: WEAR_J }); } catch (e) { console.warn('[hall_joinery] wear upgrade failed', e); }
  }
  // r5 detail#6 / arch#19: 栗壳色 lacquer (grain filled, deeper, less orange), duller (satin only where hands polish it:
  // the per-vertex hand zones), fine 断纹 in patches. Thin lattice strips get little crazing (it would read as segmenting).
  lacquerJ(mLat, { uvm: 0.5, craze: 0.05 });
  lacquerJ(mFrm, { uvm: 0.5, craze: 0.14 });
  lacquerJ(mPan, { uvm: 1.0, craze: 0.14, grain: 0.36 });   // flatten the bold cathedral figure of the boards most
  mLat.roughness = 1.15; mFrm.roughness = 1.2; mPan.roughness = 1.28;   // x library ORM (~0.42) -> ~0.5-0.55
  // r3 方砖: honed warm-grey clay (albedo ~0.12-0.13 linear, the library tile is a dark blue-grey ~0.04), roughness
  // ~0.55-0.7 with a per-tile 桐油 sheen and polish only along the traffic paths (glow.x, patchPolish)
  // r5 detail#21: dark oiled 金砖 ~0.12-0.13 linear warm grey (library tile ~0.03 x 4), satin (rough ~0.38-0.55 x per-tile
  // sheen): the r3 sheen ~0.3-0.45 mirrored the bright paper wall and read as pale porcelain near the façade
  const mTile = mats.clone('floor_tile', { vertexColors: true, color: new THREE.Color(4.0, 3.82, 3.5), roughness: 1.8 });
  mTile.userData.avgRoughness = 0.62;
  patchPolish(mTile, { despeck: true });
  const mBoard = mats.clone('wood_floor', { vertexColors: true, roughness: 1.1 });
  mBoard.userData.avgRoughness = 0.5;
  patchPolish(mBoard);
  const mGranite = mats.clone('stone_granite', vc);
  mGranite.userData.groundY = 0;   // r3b: explicit (terrain is at y 0 all round the 台基): damp ramp + algae band at the 土衬 / riser feet
  // r3 steps / 阶沿石: per-stone value + wet/dry variation (library slabVar, attribute mlSlab) and polished foot-wear dishes (hjPol)
  mGranite.userData.slabVar = 0.08;
  patchPolish(mGranite, { film: true });
  const mBrick = mats.clone('brick_grey', vc);
  const mPlaster = mats.clone('plaster_interior', vc);
  const mMetal = mats.clone('brass', { vertexColors: true, color: new THREE.Color(0.2, 0.19, 0.18), roughness: 1.15 });   // blackened wrought iron
  const mBrass = mats.clone('brass', vc);
  const mMoss = mats.clone('moss', vc);
  // r3b fallen leaves: plain curled polygons with vertex colours; library wetness (dry under the porch, wet outside)
  const mLeaf = new THREE.MeshStandardMaterial({ name: 'hj_litter', vertexColors: true, roughness: 0.74, metalness: 0, side: THREE.DoubleSide });
  try { mats.applyWetness(mLeaf, { exposure: 'auto', porosity: 0.45 }); } catch (e) { console.warn('[hall_joinery] litter wetness failed', e); }
  // outside paper: warm grey 桑皮纸 (albedo ~0.65), fibrous, a soft sheen; glows only where lamps behind it reach
  const UP = { night: { value: 0 }, day: { value: 0 } };
  const paperProps = { side: THREE.FrontSide, transparent: false, opacity: 1, emissiveMap: paper.texture, emissiveIntensity: 1 };
  const mPaperOut = mats.clone('paper_window', { ...paperProps, roughness: 0.8 });
  mPaperOut.color.multiply(new THREE.Color(0.58, 0.565, 0.535));   // r3 s4: 0.74 sat near white under the porch sky -> fibres / dust / repairs lost
  mPaperOut.emissive = new THREE.Color(0xffa95e);
  if (mPaperOut.normalScale) mPaperOut.normalScale.multiplyScalar(1.4);
  // r3 s4: opt OUT of the library's preset sheet-SSS (materials r3 ships paper_window with sss 'sheet', fed by the fx gi
  // probes). Our paper already carries its transmitted light (baked lamp glow + the daylight atlas with the lattice
  // silhouettes); the GI-fed sheet term doubled it and washed both faces out (it8/frontFromIn_14 vs _nosss_14).
  // Must run BEFORE patchTransmit (upgrade re-attaches the library patch over the clone's foreign hooks).
  const noSSS = (m) => { try { mats.upgrade?.(m, { sss: false }); } catch (e) { console.warn('[hall_joinery] sss opt-out failed', e); } };
  noSSS(mPaperOut);
  mPaperOut.userData.hjCond = paper.condTexture;   // debug / inspection handle (outside paper condition map)
  patchTransmit(mPaperOut, UP, paper.condTexture);
  // inside paper: the bright daylight view with lattice silhouettes (atlas), faint cool moonlight at night
  // (same program: glow = (0, 1) per vertex, its 'day' uniform carries the whole intensity)
  const UPI = { night: { value: 0 }, day: { value: 0 } };
  const mPaperIn = mats.clone('paper_window', { ...paperProps, roughness: 0.85 });
  mPaperIn.color.multiply(new THREE.Color(0.5, 0.485, 0.46));   // r3 s4: low diffuse (GI probes next to the paper already carry its own glow; 0.8 greyed the lattice silhouettes)
  mPaperIn.emissive = new THREE.Color(0xfff3e2);
  noSSS(mPaperIn);
  patchTransmit(mPaperIn, UPI, paper.condTexture);
  // r3: the room-side paper's daylight glow, exported so fx/gi can read it instead of duplicating the constant
  // (gi/probes.js PAPER_DAY). Radiance = color x paperAtlas(uv1) x uniform.value, uniform = PAPER_DAY x day x (1 - 0.2 rain).
  const dayGlow = { k: PAPER_DAY, rainK: 0.2, color: new THREE.Color(0xfff3e2), uniform: UPI.day, texture: paper.texture };
  mPaperIn.userData.dayGlow = dayGlow;
  mPaperIn.userData.translucency = 0.5;
  mPaperOut.userData.translucency = 0.5;
  if (ctx.registry) ctx.registry.hallJoinery = { ...(ctx.registry.hallJoinery || {}), paperDayGlow: dayGlow };
  // silk gauze 纱: lit by the rooms on both sides; transmits the light of the room behind it
  const UG = { night: { value: 0 }, day: { value: 0 } };
  const mGauze = new THREE.MeshStandardMaterial({ name: 'hj_gauze', map: gauze.texture, emissiveMap: gauze.texture, emissive: new THREE.Color(0xffd2a4), emissiveIntensity: 1, roughness: 0.88, metalness: 0, side: THREE.FrontSide });
  patchTransmit(mGauze, UG, null);

  await Y();
  const meshes = {};
  const add = (key, bucket, mat, flags = {}) => {
    if (!bucket.tris) return null;
    const m = new THREE.Mesh(bucket.geometry(), mat);
    m.name = 'hj_' + bucket.name;
    root.add(m);
    if (flags.interior) ctx.markInterior(m);
    const f = { ...flags }; delete f.interior;
    if (Object.keys(f).length) ctx.tag(m, f);
    meshes[key] = m;
    return m;
  };
  add('latE', K.latE, mLat);
  add('latI', K.latI, mLat, { interior: true });
  add('panE', K.panE, mPan);
  add('panI', K.panI, mPan, { interior: true });
  add('frmE', K.frmE, mFrm);
  add('frmI', K.frmI, mFrm, { interior: true });
  add('paperOut', K.paperOut, mPaperOut, { noCastShadow: true });
  add('paperIn', K.paperIn, mPaperIn, { interior: true, noCastShadow: true });
  add('gauze', K.gauze, mGauze, { interior: true, noCastShadow: true });
  add('tileE', K.tileE, mTile, { noCastShadow: true });
  add('tileI', K.tileI, mTile, { interior: true, noCastShadow: true });
  add('board', K.board, mBoard, { interior: true, noCastShadow: true });
  add('granite', K.granite, mGranite);
  add('brick', K.brick, mBrick);
  add('plasterI', K.plasterI, mPlaster, { interior: true });
  add('metal', K.metal, mMetal, { interior: true, noCastShadow: true });
  add('brass', K.brass, mBrass, { noCastShadow: true });
  add('moss', K.moss, mMoss, { noCastShadow: true });
  add('leaves', K.leaves, mLeaf, { noCastShadow: true });

  // ------------------------------------------------------------------ daylight portals
  // Light enters through the open doors and (attenuated) through the paper; it should visibly fall off
  // from the openings toward the 屏门 and the back walls. The front doorway also carries a faint cool
  // moonlight at night (counterpoint to the warm lamps).
  const portal = (o) => ctx.lights.addDaylightPortal(o);
  const maxP = ctx.quality?.maxPortals ?? 99;
  let dayFill = null;
  // (portals only matter with fx=none / gi off: fx gi removes them and carries the light itself. r3: front 5.2 -> 3.6)
  if (maxP >= 10) {
    portal({ position: W(0, 1.80, 2.69), normal: [0, 0, -1], width: 1.28, height: 3.4, intensity: 3.6, nightIntensity: 0.55, color: 0xdde6ee });   // open 长窗 pair + transom
    portal({ position: W(-1.40, 2.28, 2.70), normal: [0, 0, -1], width: 1.25, height: 2.5, intensity: 1.1 });   // closed 长窗 + 横风窗 (paper)
    portal({ position: W(1.40, 2.28, 2.70), normal: [0, 0, -1], width: 1.25, height: 2.5, intensity: 1.1 });
    portal({ position: W(4.06, 2.08, 2.66), normal: [0, 0, -1], width: 3.1, height: 2.95, intensity: 2.0 });     // study 半窗 + transoms
    portal({ position: W(-4.06, 2.08, 2.66), normal: [0, 0, -1], width: 3.1, height: 2.95, intensity: 1.6 });    // bedroom
    portal({ position: W(4.05, 1.66, -4.10), normal: [0, 0, 1], width: 1.36, height: 1.3, intensity: 2.2 });     // study rear 和合窗 (one sash open)
    portal({ position: W(-4.05, 1.66, -4.10), normal: [0, 0, 1], width: 1.36, height: 1.3, intensity: 1.2 });    // bedroom rear window
    portal({ position: W(0, 1.15, -3.97), normal: [0, 0, 1], width: 0.95, height: 2.15, intensity: 3.0, nightIntensity: 0.25, color: 0xdde6ee });   // rear door
    portal({ position: W(5.80, 1.25, 3.5), normal: [-1, 0, 0], width: 0.95, height: 2.3, intensity: 2.2 });       // gable porch doors light the porch
    portal({ position: W(-5.80, 1.25, 3.5), normal: [1, 0, 0], width: 0.95, height: 2.3, intensity: 2.2 });
  } else if (maxP >= 6) {
    // high tier: 6 consolidated portals covering every opening (saves 4 LTC RectAreaLight evals per pixel)
    portal({ position: W(0, 1.95, 2.69), normal: [0, 0, -1], width: 3.6, height: 3.2, intensity: 4.5, nightIntensity: 0.55, color: 0xdde6ee });
    portal({ position: W(4.06, 2.08, 2.66), normal: [0, 0, -1], width: 3.1, height: 2.95, intensity: 2.1 });
    portal({ position: W(-4.06, 2.08, 2.66), normal: [0, 0, -1], width: 3.1, height: 2.95, intensity: 1.7 });
    portal({ position: W(4.05, 1.66, -4.10), normal: [0, 0, 1], width: 1.36, height: 1.3, intensity: 2.2 });
    portal({ position: W(-4.05, 1.66, -4.10), normal: [0, 0, 1], width: 1.36, height: 1.3, intensity: 1.2 });
    portal({ position: W(0, 1.15, -3.97), normal: [0, 0, 1], width: 0.95, height: 2.15, intensity: 3.0, nightIntensity: 0.25, color: 0xdde6ee });
  } else if (maxP >= 3) {
    // medium tier: 3 consolidated bay portals (saves 7 LTC RectAreaLight evals per pixel across the whole garden)
    portal({ position: W(0, 1.95, 2.69), normal: [0, 0, -1], width: 3.6, height: 3.2, intensity: 4.6, nightIntensity: 0.55, color: 0xdde6ee });
    portal({ position: W(4.06, 2.08, 2.66), normal: [0, 0, -1], width: 3.1, height: 2.95, intensity: 2.6 });
    portal({ position: W(-4.06, 2.08, 2.66), normal: [0, 0, -1], width: 3.1, height: 2.95, intensity: 2.1 });
  } else {
    // low tier: 0 RectAreaLights (eliminates LTC shader cost entirely), replaced with 1 soft interior daylight fill PointLight
    dayFill = new THREE.PointLight(0xdde6ee, 0, 11, 1.5);
    dayFill.position.set(...W(0, 2.9, 0.4));
    dayFill.name = 'hall-daylight-fill';
    ctx.scene.add(dayFill);
  }

  // ------------------------------------------------------------------ collision
  const colRoot = new THREE.Group();
  colRoot.position.copy(root.position);
  const boxMesh = (b) => {
    const g = new THREE.BoxGeometry(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
    g.translate((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
    return new THREE.Mesh(g);
  };
  for (const b of [...plat.walk, ...join.walk]) colRoot.add(boxMesh(b));
  ctx.collision.addWalkable(colRoot);
  for (const b of join.obst) ctx.collision.addBox(W(b[0], b[1], b[2]), W(b[3], b[4], b[5]));

  // ------------------------------------------------------------------ runtime
  let bake = null, bakeT = 0;
  ctx.registry.hjGlowDone = false;
  const intLod = ctx.quality?.interiorLodDist || 0;
  let intJoinVis = true;
  const pIn = meshes.paperIn;
  const cDay = new THREE.Color(0xfff3e2), cMoon = new THREE.Color(0.55, 0.66, 1.0), cTmp = new THREE.Color();
  const nightFrom = (env) => THREE.MathUtils.smoothstep(env.lamps, 0.05, 0.6);
  const dbgPaper = ctx.params?.has('hjpaper') ? parseFloat(ctx.params.get('hjpaper')) : 1;   // debug A/B: ?hjpaper=0 (no lamp glow)
  ctx.onUpdate((dt, t, env) => {
    // bake on the first frames (all modules built, lamps placed), time-sliced so no frame stalls long
    if (bake !== false) {
      if (!bake) {
        const targets = [];
        // r5 art#12: near-linear transmission (soft knee 2), less uniform room bounce, 5 soft-shadow rays per lamp
        if (meshes.paperOut) targets.push({ mesh: meshes.paperOut, kind: 'paper', gain: 1.5, gamma: 1.35, knee: 2.0, bounce: 0.12, samples: 5 });
        if (meshes.gauze) targets.push({ mesh: meshes.gauze, kind: 'gauze', gain: 1.4, half: 0.35 });
        const floors = [];
        if (meshes.tileI) floors.push({ mesh: meshes.tileI, dark: 0.3, rough: 0.3 });
        if (meshes.tileE) floors.push({ mesh: meshes.tileE, dark: 0.22, rough: 0.2 });
        if (meshes.board) floors.push({ mesh: meshes.board, dark: 0.32, rough: 0.35 });
        bake = bakeGlow(ctx, root, targets, { floors, skip: [pIn], fallback: [{ p: [0, 3.0, -1.4], I: 7 }, { p: [4.8, 1.1, 2.0], I: 1.5 }, { p: [-4.0, 1.3, -0.2], I: 2.6 }] });
      }
      const t0 = performance.now(), tEnd = t0 + 70;
      try {
        while (performance.now() < tEnd) {
          const r = bake.next();
          if (r.done) {
            root.userData.hjGlow = { ...r.value, frameMs: Math.round(bakeT + performance.now() - t0) };
            if (ctx.params?.has('hjglow')) console.error('[hj] glow bake (debug ?hjglow)', JSON.stringify(root.userData.hjGlow));   // error channel: the shot tool keeps only the first 30 logs
            bake = false; ctx.registry.hjGlowDone = true; break;
          }
        }
      } catch (e) { console.error('[hall_joinery] glow bake failed', e); bake = false; ctx.registry.hjGlowDone = true; }
      bakeT += performance.now() - t0;
    } else if (intLod > 0) {
      const p = ctx.camera.position;
      const d = Math.hypot(p.x - H.center[0], p.y - (H.floorY + 1.8), p.z - H.center[1]);
      const lim = Math.max(12.5, intLod * (ctx.lodScale || 1));
      if (intJoinVis && d > lim + 0.75) {
        intJoinVis = false;
        if (meshes.panI) meshes.panI.visible = false;
        if (meshes.latI) meshes.latI.visible = false;
      } else if (!intJoinVis && d < lim - 0.75) {
        intJoinVis = true;
        if (meshes.panI) meshes.panI.visible = true;
        if (meshes.latI) meshes.latI.visible = true;
      }
    }
    if (dayFill) dayFill.intensity = 3.8 * env.day + 0.35 * env.night;
    const fl = 1 + 0.035 * noise.noise2(t * 6.3, 3.1) + 0.015 * noise.noise2(t * 17.0, 7.7);
    const lampsOn = nightFrom(env);
    UP.night.value = PAPER_NIGHT * dbgPaper * lampsOn * fl;
    UP.day.value = 0;
    UG.night.value = GAUZE_NIGHT * lampsOn * fl;
    UG.day.value = GAUZE_DAY * env.day;
    if (pIn) {
      const dayK = PAPER_DAY * env.day * (1 - 0.2 * env.rain);
      const moonK = 0.035 * env.night;
      UPI.day.value = dayK + moonK;
      cTmp.copy(cDay).multiplyScalar(dayK).add(cMoon.clone().multiplyScalar(moonK)).multiplyScalar(1 / Math.max(1e-4, dayK + moonK));
      pIn.material.emissive.copy(cTmp);
    }
  });

  tick();
  const tris = Object.values(K).reduce((s, b) => s + b.tris, 0);
  root.userData.hjStats = { tris, leaves: nLeaves, meshes: Object.keys(meshes).length, ms: { atlasInit: Math.round(T[1] - T[0]), platform: Math.round(T[2] - T[1]), joinery: Math.round(T[3] - T[2]), rest: Math.round(T[4] - T[3]), paperMs: Math.round(paper.ms || 0), gauzeMs: Math.round(gauze.ms || 0), silkMs: Math.round(gauze.silkMs || 0), joinery: join.prof } };
  if (ctx.params?.has('hjglow')) console.log('[hj] build', JSON.stringify(root.userData.hjStats));
}
