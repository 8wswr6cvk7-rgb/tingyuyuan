// 接地 CONTACT FIELD (r7 s3 contact, track M5): where things meet the ground, as a texture every ground / object shader
// can read. DEFAULT OFF: built only on pages with ?ctfield (=1); otherwise the texture is a 1x1 'no contact anywhere'.
//
// Built ONCE, on the first frames after the scene is complete (module updaters run before the first render), in slices:
//   1. three top-down renders at the field resolution (~5 cm): the rendered ground (terrain_fine, highest surface) and the
//      LOWEST surface of every natural object (rocks, tree trunks) and of every built object (plinths, steps, walls,
//      lanterns, kerbs, the stone table) seen from below. A texel is a footprint where that lowest surface lies below the
//      ground (+2 cm): the object really enters the soil there (an overhang or a roof never counts).
//   2. exact Euclidean distance transforms (Felzenszwalb) of both footprint masks; eave drip lines (ctx.registry.eaves)
//      rasterised as a distance; the slope side from the ground gradient.
//   3. RGBA16F texture over the garden:
//        R  distance (m) to the nearest NATURAL contact (rock / trunk), 0 on the footprint, capped 3
//        G  distance (m) to the nearest BUILT contact (plinth, step, wall, kerb, lantern, table), capped 3
//        B  slope side of the nearest contact, -1..1: +1 = this texel lies UPSLOPE of the object (soil and leaves pile up
//           against it), -1 = downslope (rain washes grit out into a fan); 0 on flat ground
//        A  distance (m) to the nearest eave drip line (where roof / coping water lands), capped 1.5
// Shaders: uniform sampler2D tContact; uniform vec4 uCtB (minX, minZ, 1/sizeX, 1/sizeZ); uniform float uCtOn (0 = ignore).
//   vec4 ct = texture2D( tContact, ( wp.xz - uCtB.xy ) * uCtB.zw );   (+z = +v: the texture's row 0 is minZ)
// CPU: CONTACT.at(x, z) -> { nat, built, side, drip } (bilinear), window.__contact (stats, set({ on }), at, dump()).
// Also: CONTACT.albedo = the rendered GROUND ALBEDO seen from above (terrain_fine with its own material cut before the
// lighting, like the photo-mode capture): RGBA16F linear, a = 1 where valid. Object shaders blend their foot into the real
// ground colour with it (rock: material.js ?ctrock).
import * as THREE from 'three';
import { FILLET_ON } from './fillet.js';   // the fillet's foot darkening in contactGround (only emitted with it)
import { POCKET_ON, POCKET_CHEAP, PQ } from './pockets.js';

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
// 11-05 CLIENT DECISION ('都按建议来'): DEFAULT ON; '=0' restores the old default (all off: ?ctfield=0&ctrock=0&ctrubble=0&ctapron=0&ctpavgy=0&ctpocket=0)
const ON = PARAMS.get('ctfield') !== '0';
const CAP = 3.0;
const BX0 = -30, BZ0 = -24, BSX = 60, BSZ = 48;            // garden (+-28 x +-22) + 2 m
const RES = 0.05;                                         // m per texel
const FW = ON ? Math.round(BSX / RES) : 1, FH = ON ? Math.round(BSZ / RES) : 1;   // 1200 x 960

// p1g (11-05 diag: ?mtcontact + ?ctpocket put the terrain at 17 fragment samplers > MAX_TEXTURE_IMAGE_UNITS 16 on D3D11 -> the
// terrain program failed to link and the RT ground vanished in the pockets): on ?ctpocket pages the contact texture is TWICE as
// wide - left half the contact field, right half the pocket map (R weight, G crease, B steepness) - so pockets need no sampler
const TW = POCKET_ON && ON ? FW * 2 : FW;
function makeTexture() {
  const n = TW * FH, d = new Uint16Array(n * 4);
  const far = THREE.DataUtils.toHalfFloat(CAP), zero = THREE.DataUtils.toHalfFloat(0);
  const farD = THREE.DataUtils.toHalfFloat(1.5);
  for (let i = 0; i < n; i++) {
    if (TW !== FW && i % TW >= FW) { d[i * 4] = zero; d[i * 4 + 1] = zero; d[i * 4 + 2] = zero; d[i * 4 + 3] = zero; continue; }
    d[i * 4] = far; d[i * 4 + 1] = far; d[i * 4 + 2] = zero; d[i * 4 + 3] = farD;
  }
  const t = new THREE.DataTexture(d, TW, FH, THREE.RGBAFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false; t.colorSpace = THREE.NoColorSpace; t.name = 'contact_field'; t.needsUpdate = true;
  return t;
}

export const CONTACT = {
  enabled: ON,
  texture: makeTexture(),
  bounds: new THREE.Vector4(BX0, BZ0, 1 / BSX, 1 / BSZ),
  on: { value: 0 },          // shared uniform object: 1 once the field is valid (and not switched off in-page)
  albedo: { value: null },   // shared uniform object: ground albedo texture (1x1 placeholder until the field is built)
  // p1 (?ctpocket): pockets between stacked stones, RGBA8 over the same grid: R weight, G crease, B steepness (pockets.js)
  pocket: { value: (() => { const t = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat); t.needsUpdate = true; t.name = 'contact_pocket_placeholder'; return t; })() },
  pocketOn: { value: 0 },    // shared uniform object: 1 once the pocket texture is valid (and not switched off in-page)
  ready: false,
  stats: { enabled: ON, w: FW, h: FH },
  setters: [],               // other modules' in-page switches: fn(o) for window.__contact.set(o)
  data: null,                // Float32Array FW*FH*4 (CPU copy, same layout as the texture)
  at(x, z) {
    if (!this.data) return { nat: CAP, built: CAP, side: 0, drip: 1.5 };
    const fx = (x - BX0) / RES - 0.5, fz = (z - BZ0) / RES - 0.5;
    const i0 = Math.max(0, Math.min(FW - 2, Math.floor(fx))), j0 = Math.max(0, Math.min(FH - 2, Math.floor(fz)));
    const tx = Math.max(0, Math.min(1, fx - i0)), tz = Math.max(0, Math.min(1, fz - j0));
    const D = this.data, o = [0, 0, 0, 0];
    for (const [di, dj, w] of [[0, 0, (1 - tx) * (1 - tz)], [1, 0, tx * (1 - tz)], [0, 1, (1 - tx) * tz], [1, 1, tx * tz]]) {
      const k = ((j0 + dj) * FW + i0 + di) * 4;
      for (let c = 0; c < 4; c++) o[c] += D[k + c] * w;
    }
    return { nat: o[0], built: o[1], side: o[2], drip: o[3] };
  },
};
{
  const t = new THREE.DataTexture(new Uint16Array([0.05, 0.04, 0.03, 0].map((v) => THREE.DataUtils.toHalfFloat(v))), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  t.needsUpdate = true; t.colorSpace = THREE.NoColorSpace; t.name = 'contact_albedo_placeholder';
  CONTACT.albedo.value = t;
}
/** Uniforms to merge into a material's shader.uniforms (the objects are shared: values update in place). */
// p1g: tCtPocket is kept in this object only as the presence flag terrain/ground.js tests for MT_CTPOCKET (no shader declares it
// any more, so three.js binds no texture unit for it); the pocket data is the right half of tContact
export const CONTACT_UNIFORMS = { tContact: { value: CONTACT.texture }, uCtB: { value: CONTACT.bounds }, uCtOn: CONTACT.on, ...(POCKET_ON ? { tCtPocket: CONTACT.pocket, uCtPk: CONTACT.pocketOn } : {}) };
const CT_EU = (0.5 / FW).toFixed(8);   // half a texel of one half, in that half's 0..1 u
// p1: the pocket GLSL (one more sampler) is compiled ONLY on ?ctpocket pages - every other page keeps the exact v11 shader text
const POCKET_GLSL = POCKET_ON ? /* glsl */`
// p1 (?ctpocket): the soil pockets between stacked stones (pockets.js). Cells: x = F1, y = F2 - F1 (0 on a cell border)
uniform float uCtPk;
vec2 ctHash2( vec2 p ) { p = vec2( dot( p, vec2( 127.1, 311.7 ) ), dot( p, vec2( 269.5, 183.3 ) ) ); return fract( sin( p ) * 43758.5453 ); }
vec2 ctCells( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); float d1 = 8.0, d2 = 8.0;
  for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    vec2 g = vec2( float( x ), float( y ) ), o = ctHash2( i + g ) * 0.8 + 0.1;
    float d = length( g + o - f );
    if ( d < d1 ) { d2 = d1; d1 = d; } else if ( d < d2 ) d2 = d;
  }
  return vec2( d1, d2 - d1 );
}
/**
 * pocket between stacked stones: x weight 0..1 (0 = not a pocket), y crease (the stone / soil junction line), z cushion:
 * 0 = dark damp humus GAP .. 1 = the middle of a moss cushion (cushions ~6-12 cm, grouped in ~25 cm clumps, wider gaps between
 * clumps), w steepness (0 flat .. 1 = slope 2). For the ground layers (contactGround folds it in) and the moss carpet (matint):
 * carpet coverage *= mix( 1.0, z, x ) breaks the carpet into cushions inside the pockets and leaves it unchanged elsewhere.
 */
float contactPocketCushion( vec2 xz, vec4 pk ) {
  vec2 c1 = ctCells( xz * 11.0 ), c2 = ctCells( xz * 4.0 + vec2( 7.13, 3.71 ) );
  float cushion = smoothstep( 0.03, 0.16, c1.y ) * smoothstep( 0.0, 0.22, c2.y + 0.04 ) * ( 1.0 - smoothstep( 0.62, 0.95, c2.x ) );
  return cushion * ( 1.0 - 0.8 * pk.y );
}
${POCKET_CHEAP ? `vec4 contactPocket( vec2 xz ) {   // ?ctpkcheap: texture only (z = 1: no cushion term here; contactGround adds it once)
  if ( uCtPk < 0.5 || uCtOn < 0.5 ) return vec4( 0.0, 0.0, 1.0, 0.0 );
  vec4 pk = texture2D( tContact, ctUV( xz, 0.5 ) );
  return vec4( pk.x, pk.y, 1.0, pk.z );
}` : `vec4 contactPocket( vec2 xz ) {
  if ( uCtPk < 0.5 || uCtOn < 0.5 ) return vec4( 0.0, 0.0, 1.0, 0.0 );
  vec4 pk = texture2D( tContact, ctUV( xz, 0.5 ) );
  if ( pk.x < 0.004 ) return vec4( 0.0, 0.0, 1.0, 0.0 );
  return vec4( pk.x, pk.y, contactPocketCushion( xz, pk ), pk.z );
}`}
` : '';
export const CONTACT_GLSL = /* glsl */`
uniform sampler2D tContact;
uniform vec4 uCtB;
uniform float uCtOn;
${POCKET_ON ? `vec2 ctUV( vec2 xz, float h ) { vec2 u = ( xz - uCtB.xy ) * uCtB.zw; return vec2( h + 0.5 * clamp( u.x, ${CT_EU}, 1.0 - ${CT_EU} ), u.y ); }
vec4 contactAt( vec2 xz ) { return uCtOn > 0.5 ? texture2D( tContact, ctUV( xz, 0.0 ) ) : vec4( 3.0, 3.0, 0.0, 1.5 ); }` : `vec4 contactAt( vec2 xz ) { return uCtOn > 0.5 ? texture2D( tContact, ( xz - uCtB.xy ) * uCtB.zw ) : vec4( 3.0, 3.0, 0.0, 1.5 ); }`}
${POCKET_GLSL}`;
// p1: folded into contactGround on ?ctpocket pages only
const POCKET_GROUND = /* glsl */`
  // p1 (?ctpocket): a pocket between stacked stones is damp humus with moss CUSHIONS and dark gaps (not one smooth sheet)
  vec4 pk = contactPocket( xz );
  if ( pk.x > 0.001 ) {
    ${POCKET_CHEAP ? 'pk.z = contactPocketCushion( xz, pk );' : ''}
    float gap = 1.0 - pk.z;
    damp = max( damp, pk.x * ( 0.45 + 0.55 * max( gap, pk.y ) ) );
    heap = max( heap * ( 1.0 - pk.x ), pk.x * max( gap, 0.7 * pk.y ) );
    moss = max( moss * ( 1.0 - pk.x ), pk.x * pk.z * 0.95 );
    grit *= 1.0 - pk.x; leaf *= 1.0 - 0.6 * pk.x;
  }
`;
/**
 * Reference ground-side chunk (for the terrain owner to copy / adapt inside its own layer logic; needs CONTACT_GLSL).
 * nB / nC / nE: any three 0..1 value noises at 0.2-1 m scale. Outputs 0..1 weights, physically ordered outward from the object:
 *   ctW.x DAMP band (darker, wetter fines: albedo x.75, roughness -.15), ctW.y HEAP (humus backfill, wider on the uphill side),
 *   ctW.z GRIT ring / downslope fan (gravel layer), ctW.w MOSS ring (shaded, undisturbed), ctL.x LEAF trap (uphill side),
 *   ctL.y DRIP line (washed grit strip where eave / coping water lands)
 */
export const CONTACT_GROUND_GLSL = /* glsl */`
void contactGround( vec2 xz, float nB, float nC, float nE, out vec4 ctW, out vec2 ctL ) {
  vec4 ct = contactAt( xz );
  float d = min( ct.r, ct.g ), up = max( ct.b, 0.0 ), dn = max( - ct.b, 0.0 );
  float damp = 1.0 - smoothstep( 0.0, 0.08 + 0.06 * nC, d );
  // heap: the humus backfill, ~6-22 cm (wider uphill), patchy - a 40 cm heap turned the moss pockets between stacked stones into
  // one dark soil sheet (c2)
  float heap = ( 1.0 - smoothstep( 0.0, 0.06 + 0.12 * up + 0.04 * nC, ct.r ) ) * mix( 0.45, 1.0, smoothstep( 0.35, 0.65, nB * 0.6 + nC * 0.4 ) );
  // grit: a NARROW, patchy foot band (8-16 cm, fanned to ~40 cm only downslope) - a wide even ring read as a pale cobble halo
  // (v10f: fan 0.28 -> 0.14 m and sparser - a wide gravel fan bakes into a pale smooth sheet in the path tracer, c2 c_rockRing)
  float grit = smoothstep( 0.015, 0.04, d ) * ( 1.0 - smoothstep( 0.05 + 0.04 * nE, 0.12 + 0.14 * dn + 0.05 * nB, d ) )
             * smoothstep( 0.55, 0.8, nE * 0.6 + nB * 0.4 + 0.1 * dn ) * ( 1.0 - 0.75 * up );   // washed grit lies downhill, not uphill (c2)
  // moss ring: cushions, not a film - at full weight the moss layer is one smooth pale sage sheet (c3 c_rockRing / c_rock4):
  // 5-12 cm out to 18-44 cm, patchy, at most .75
  float moss = smoothstep( 0.05, 0.12, ct.r ) * ( 1.0 - smoothstep( 0.18 + 0.1 * nB, 0.32 + 0.12 * nC, ct.r ) ) * ( 1.0 - heap )
             * smoothstep( 0.45, 0.7, nB * 0.55 + nE * 0.45 ) * 0.75;
  // leaf trap: a narrow, patchy drift against the uphill face (10-40 cm), not a 50 cm carpet (c2)
  float leaf = smoothstep( 0.3, 0.7, ct.b ) * ( 1.0 - smoothstep( 0.08, 0.26 + 0.12 * nE, ct.r ) ) * smoothstep( 0.35, 0.6, nE * 0.6 + nC * 0.4 );
  float drip = 1.0 - smoothstep( 0.05, 0.22 + 0.06 * nE, ct.a );
${POCKET_ON ? POCKET_GROUND : ''}${FILLET_ON ? `#ifdef CT_FILLET
  // the soil fillet (?ctjunction): its mound is damp, darker humus right at the foot - occlusion the screen-space AO misses
  damp = max( damp, smoothstep( 0.004, 0.035, ctFillet( xz ) ) * 0.85 );
#endif
` : ''}  ctW = vec4( damp, heap, grit, moss ); ctL = vec2( leaf, drip );
}
`;

// ------------------------------------------------------------------ footprint renders
const VS = /* glsl */`
varying float vY;
void main() {
  vec4 p = vec4( position, 1.0 );
  #ifdef USE_INSTANCING
    p = instanceMatrix * p;
  #endif
  vec4 wp = modelMatrix * p;
  vY = wp.y;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const FS = /* glsl */`
varying float vY;
void main() { gl_FragColor = vec4( vY + 100.0, 0.0, 0.0, 1.0 ); }`;

// cut a fragment shader before its lighting (same anchors as photomode/capture.js truncateAtLighting) and emit `tail`
function cutAtLighting(fs, tail) {
  fs = fs.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin).replace(/gl_FrontFacing/g, 'true');
  let i = -1;
  for (const a of ['#include <lights_physical_fragment>', '#include <lights_fragment_begin>']) { const k = fs.indexOf(a); if (k >= 0 && (i < 0 || k < i)) i = k; }
  const m = fs.lastIndexOf('void main()');
  if (i < 0 || m < 0 || i < m) return null;
  return fs.slice(0, i) + tail + '\n}\n';
}
/** the ground's own albedo from above (terrain_fine material cut before the lights), as a GPU texture (no readback) */
function renderGroundAlbedo(ctx) {
  const { renderer, scene } = ctx;
  let fine = null;
  scene.traverse((o) => { if (!fine && o.isMesh && o.name === 'terrain_fine') fine = o; });
  if (!fine || Array.isArray(fine.material)) return null;
  const src = fine.material, prevOBC = src.onBeforeCompile, prevKey = src.customProgramCacheKey;
  const m2 = src.clone(); m2.userData = src.userData; m2.name = (src.name || 'terrain') + '_ctalb';
  m2.side = THREE.DoubleSide;   // the mirrored frustum below flips the winding: a FrontSide terrain was culled entirely (empty map)
  let cutOK = false;
  m2.onBeforeCompile = function (sh, r) {
    if (prevOBC && prevOBC !== THREE.Material.prototype.onBeforeCompile) prevOBC.call(this, sh, r);
    const f = cutAtLighting(sh.fragmentShader, '\n  gl_FragColor = vec4( max( diffuseColor.rgb, vec3( 0.0 ) ), 1.0 );\n');
    if (f) { sh.fragmentShader = f; cutOK = true; }
  };
  m2.customProgramCacheKey = function () { return (prevKey && prevKey !== THREE.Material.prototype.customProgramCacheKey ? prevKey.call(this) : '') + '|ctalb'; };
  const rt = new THREE.WebGLRenderTarget(FW, FH, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true, generateMipmaps: false });
  rt.texture.name = 'contact_ground_albedo'; rt.texture.colorSpace = THREE.NoColorSpace;
  const cam = new THREE.OrthographicCamera(BSX / 2, -BSX / 2, BSZ / 2, -BSZ / 2, 0.1, 200);
  cam.position.set(BX0 + BSX / 2, 80, BZ0 + BSZ / 2); cam.up.set(0, 0, 1); cam.lookAt(BX0 + BSX / 2, 0, BZ0 + BSZ / 2);
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  const changed = [];
  scene.traverse((o) => {
    if (o === scene || !(o.isMesh || o.isInstancedMesh || o.isPoints || o.isLine || o.isSprite)) return;
    const want = o === fine;
    if (o.visible !== want) { changed.push([o, o.visible]); o.visible = want; }
    if (want) for (let p = o.parent; p && p !== scene; p = p.parent) if (!p.visible) { changed.push([p, false]); p.visible = true; }
  });
  const prev = { bg: scene.background, fog: scene.fog, ov: scene.overrideMaterial, rt: renderer.getRenderTarget(), cc: renderer.getClearColor(new THREE.Color()), ca: renderer.getClearAlpha(), as: renderer.shadowMap.autoUpdate };
  scene.background = null; scene.fog = null; scene.overrideMaterial = null; renderer.shadowMap.autoUpdate = false;
  fine.material = m2;
  renderer.setClearColor(new THREE.Color(0, 0, 0), 0);
  try { renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam); }
  finally {
    fine.material = src;
    renderer.setRenderTarget(prev.rt); renderer.setClearColor(prev.cc, prev.ca);
    scene.background = prev.bg; scene.fog = prev.fog; scene.overrideMaterial = prev.ov; renderer.shadowMap.autoUpdate = prev.as;
    for (let i = changed.length - 1; i >= 0; i--) changed[i][0].visible = changed[i][1];
    m2.dispose();
  }
  if (!cutOK) { rt.dispose(); return null; }
  return rt;
}

function moduleRoot(o, scene) { while (o.parent && o.parent !== scene) o = o.parent; return o; }
const isFoliage = (o) => o.userData.foliage || o.userData.noRainOcc || o.isPoints || o.isLine || o.isSprite;
// parity 11-10 site C: tree BARK carries noRainOcc (trees.js), which isFoliage() read as foliage -> no trunk was ever a natural foot.
// Fixed for the FINE windows (CONTACT.refine: PT ground / fillet); the garden field keeps its old classes unless ?cttrunk=1 (look test)
// ?cttrunk absent: fine windows only; =1: the garden field too; =0: neither (the old classes, a same-page restore for parity)
const CT_TRUNK_Q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('cttrunk') : null, CT_TRUNK = CT_TRUNK_Q === '1', CT_TRUNK_FINE = CT_TRUNK_Q !== '0';
// the fine windows' natural class leaves out the loose / soil props of the rockery root (pebble bed, planter soil): not contacts
const FOOT_VIS = typeof location === 'undefined' || new URLSearchParams(location.search).get('ctfootv') !== '0';
function classify(o, root, fine = false) {
  if (fine && FOOT_VIS && root.name === 'rockery' && /^(featurePebbles|planterSoil)$/.test(o.name)) return null;
  if (((fine && CT_TRUNK_FINE) || CT_TRUNK) && root.name === 'trees' && (o.isMesh || o.isInstancedMesh) && !o.userData.foliage && !o.isPoints && !/^contact_/.test(o.name)) return 'natural';
  if (!(o.isMesh || o.isInstancedMesh) || isFoliage(o)) return null;
  if (/^contact_/.test(o.name)) return null;   // our own rubble / trench / berm lie ON the ground: not contacts
  const r = root.name, mn = Array.isArray(o.material) ? '' : (o.material?.name || '');
  if (r === 'terrain') {
    if (o.name === 'terrain_fine') return 'ground';
    if (/^paving_(step|granite|graniteLow)$/.test(o.name)) return 'built';   // steps, lantern / kerb granite
    if (fine && /^paving_/.test(o.name)) return 'built';   // FINE windows only (CONTACT.refine): stepping stones / slabs are feet too
    return null;                                                              // paving / mosaic / lanes: tMargin knows them
  }
  if (r === 'rockery') return mn === 'stone_granite_rk' ? 'built' : 'natural';
  if (r === 'trees') return 'natural';
  if (/^(pavilions|hall_frame|hall_joinery|walls)$/.test(r)) return 'built';
  return null;
}
/** One render of the chosen class: highest (from above, ground) or lowest (from below) surface y; NaN = nothing. */
function renderClass(ctx, cls) {
  const { renderer, scene } = ctx;
  const rt = new THREE.WebGLRenderTarget(FW, FH, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, generateMipmaps: false });
  const below = cls !== 'ground';
  const cam = new THREE.OrthographicCamera(-BSX / 2, BSX / 2, BSZ / 2, -BSZ / 2, 0.1, 200);
  // from below: up = +z -> image right = +x, image up = +z (row 0 = minZ). From above: up = +z flips x, so look from
  // above with up = -z ... instead keep ONE mapping: from above with up = +z the image right is -x, mirror the camera
  // horizontally via a negative-width frustum (left > right) so both renders share the +x / +z texel mapping.
  if (below) { cam.position.set(BX0 + BSX / 2, -60, BZ0 + BSZ / 2); cam.up.set(0, 0, 1); cam.lookAt(BX0 + BSX / 2, 0, BZ0 + BSZ / 2); }
  else { cam.left = BSX / 2; cam.right = -BSX / 2; cam.position.set(BX0 + BSX / 2, 80, BZ0 + BSZ / 2); cam.up.set(0, 0, 1); cam.lookAt(BX0 + BSX / 2, 0, BZ0 + BSZ / 2); }
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  const mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide });
  const changed = [];
  scene.traverse((o) => {
    if (o === scene) return;
    const root = moduleRoot(o, scene);
    const want = (o.isMesh || o.isInstancedMesh || o.isPoints || o.isLine || o.isSprite) ? classify(o, root) === cls : null;
    if (want === null) return;
    if (o.visible !== want) { changed.push([o, o.visible]); o.visible = want; }
    if (want) for (let p = o.parent; p && p !== scene; p = p.parent) if (!p.visible) { changed.push([p, false]); p.visible = true; }
  });
  // instanced LOD pairs (rockery hi / lo): both halves are drawn, together they hold every instance
  const prev = { bg: scene.background, fog: scene.fog, ov: scene.overrideMaterial, rt: renderer.getRenderTarget(), cc: renderer.getClearColor(new THREE.Color()), ca: renderer.getClearAlpha(), as: renderer.shadowMap.autoUpdate };
  scene.background = null; scene.fog = null; scene.overrideMaterial = mat; renderer.shadowMap.autoUpdate = false;
  renderer.setClearColor(new THREE.Color(0, 0, 0), 0);
  renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam);
  renderer.setRenderTarget(prev.rt); renderer.setClearColor(prev.cc, prev.ca);
  scene.background = prev.bg; scene.fog = prev.fog; scene.overrideMaterial = prev.ov; renderer.shadowMap.autoUpdate = prev.as;
  for (let i = changed.length - 1; i >= 0; i--) changed[i][0].visible = changed[i][1];
  const buf = new Float32Array(FW * FH * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, FW, FH, buf);
  rt.dispose(); mat.dispose();
  const y = new Float32Array(FW * FH);
  for (let i = 0; i < FW * FH; i++) y[i] = buf[i * 4] > 1 ? buf[i * 4] - 100 : NaN;
  return y;
}

// ------------------------------------------------------------------ exact EDT (Felzenszwalb & Huttenlocher), squared texels
function edt1(f, n, d, v, z) {
  let k = 0; v[0] = 0; z[0] = -1e20; z[1] = 1e20;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const dq = q - v[k]; d[q] = dq * dq + f[v[k]]; }
}
function* edt2(mask, out) {   // mask: Uint8 1 = feature; out: Float32 squared distance in texels
  const INF = 1e10, n = Math.max(FW, FH);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < FW; x++) {
    for (let y = 0; y < FH; y++) f[y] = mask[y * FW + x] ? 0 : INF;
    edt1(f, FH, d, v, z);
    for (let y = 0; y < FH; y++) out[y * FW + x] = d[y];
    if ((x & 63) === 63) yield 0;
  }
  for (let y = 0; y < FH; y++) {
    const o = y * FW;
    for (let x = 0; x < FW; x++) f[x] = out[o + x];
    edt1(f, FW, d, v, z);
    for (let x = 0; x < FW; x++) out[o + x] = d[x];
    if ((y & 63) === 63) yield 0;
  }
}

// ------------------------------------------------------------------ GROUND V2 (V1 target patch): a FINE local field
// The garden field is 5 cm per texel, one sample per texel: thin surface roots (2-4 cm) drop out or turn dotted. CONTACT.refine(rect)
// renders the same three classes (ground from above, natural / built from below) over rect + margin at `res` (default 1 cm), takes
// the same 2 cm footprint test and EDT, and keeps fine natural / built distances; CONTACT.atFine(x, z) returns them inside that
// window (the slope side still from the garden field) and the garden field outside. Nothing else reads it (filletHeight does).
// Bounded twins of renderClass / edt2, generated from the same text (the garden build keeps its own functions unchanged).
function renderClassB(ctx, cls, B, above) {
  const { renderer, scene } = ctx;
  const rt = new THREE.WebGLRenderTarget(B.w, B.h, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, generateMipmaps: false });
  const below = above === undefined ? cls !== 'ground' : !above;   // above = true: the class's TOP surface (G9 visible footprint)
  const cam = new THREE.OrthographicCamera(-B.sx / 2, B.sx / 2, B.sz / 2, -B.sz / 2, 0.1, 200);
  // from below: up = +z -> image right = +x, image up = +z (row 0 = minZ). From above: up = +z flips x, so look from
  // above with up = -z ... instead keep ONE mapping: from above with up = +z the image right is -x, mirror the camera
  // horizontally via a negative-width frustum (left > right) so both renders share the +x / +z texel mapping.
  if (below) { cam.position.set(B.x0 + B.sx / 2, -60, B.z0 + B.sz / 2); cam.up.set(0, 0, 1); cam.lookAt(B.x0 + B.sx / 2, 0, B.z0 + B.sz / 2); }
  else { cam.left = B.sx / 2; cam.right = -B.sx / 2; cam.position.set(B.x0 + B.sx / 2, 80, B.z0 + B.sz / 2); cam.up.set(0, 0, 1); cam.lookAt(B.x0 + B.sx / 2, 0, B.z0 + B.sz / 2); }
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  const mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide });
  const changed = [];
  scene.traverse((o) => {
    if (o === scene) return;
    const root = moduleRoot(o, scene);
    const c0 = (o.isMesh || o.isInstancedMesh || o.isPoints || o.isLine || o.isSprite) ? classify(o, root, true) : undefined;
    const want = c0 === undefined ? null : cls === 'tree' ? c0 === 'natural' && root.name === 'trees' : c0 === cls;   // 'tree': the natural trees only
    if (want === null) return;
    if (o.visible !== want) { changed.push([o, o.visible]); o.visible = want; }
    if (want) for (let p = o.parent; p && p !== scene; p = p.parent) if (!p.visible) { changed.push([p, false]); p.visible = true; }
  });
  // instanced LOD pairs (rockery hi / lo): both halves are drawn, together they hold every instance
  const prev = { bg: scene.background, fog: scene.fog, ov: scene.overrideMaterial, rt: renderer.getRenderTarget(), cc: renderer.getClearColor(new THREE.Color()), ca: renderer.getClearAlpha(), as: renderer.shadowMap.autoUpdate };
  scene.background = null; scene.fog = null; scene.overrideMaterial = mat; renderer.shadowMap.autoUpdate = false;
  renderer.setClearColor(new THREE.Color(0, 0, 0), 0);
  renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam);
  renderer.setRenderTarget(prev.rt); renderer.setClearColor(prev.cc, prev.ca);
  scene.background = prev.bg; scene.fog = prev.fog; scene.overrideMaterial = prev.ov; renderer.shadowMap.autoUpdate = prev.as;
  for (let i = changed.length - 1; i >= 0; i--) changed[i][0].visible = changed[i][1];
  const buf = new Float32Array(B.w * B.h * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, B.w, B.h, buf);
  rt.dispose(); mat.dispose();
  const y = new Float32Array(B.w * B.h);
  for (let i = 0; i < B.w * B.h; i++) y[i] = buf[i * 4] > 1 ? buf[i * 4] - 100 : NaN;
  return y;
}

/** separable square max filter, radius r texels (van Herk / Gil-Werman blocks: O(N) whatever r) */
function maxFilter2(src, W, H, r) {
  const K = 2 * r + 1, n = Math.max(W, H) + 2 * r, tmp = new Float32Array(W * H), out = new Float32Array(W * H), g = new Float32Array(n), h = new Float32Array(n), a = new Float32Array(n);
  const line = (get, set, len) => {   // padded by r on both sides with -inf: every window is exactly K long (two blocks at most)
    const L = len + 2 * r;
    for (let i = 0; i < L; i++) a[i] = i < r || i >= r + len ? -Infinity : get(i - r);
    for (let i = 0; i < L; i++) g[i] = i % K === 0 ? a[i] : Math.max(g[i - 1], a[i]);
    for (let i = L - 1; i >= 0; i--) h[i] = (i === L - 1 || (i + 1) % K === 0) ? a[i] : Math.max(h[i + 1], a[i]);
    for (let i = 0; i < len; i++) set(i, Math.max(h[i], g[i + 2 * r]));
  };
  for (let y = 0; y < H; y++) line((i) => src[y * W + i], (i, v) => { tmp[y * W + i] = v; }, W);
  for (let x = 0; x < W; x++) line((i) => tmp[i * W + x], (i, v) => { out[i * W + x] = v; }, H);
  return out;
}
/** enclosed holes of mask (4-connected to no window edge through non-mask cells): a hole joins the mask (mask[k] = 1) when more than
 *  half its cells pass covered(k) and it has <= maxCells cells. Returns { filled, holes } */
function fillHoles(mask, W, H, covered, maxCells) {
  const N = W * H, seen = new Uint8Array(N), st = new Int32Array(N); let sp = 0;
  const push = (k) => { if (!mask[k] && !seen[k]) { seen[k] = 1; st[sp++] = k; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (sp) { const k = st[--sp], x = k % W; if (x > 0) push(k - 1); if (x < W - 1) push(k + 1); if (k >= W) push(k - W); if (k < N - W) push(k + W); }
  let filled = 0, holes = 0; const cells = [];
  for (let k0 = 0; k0 < N; k0++) {
    if (mask[k0] || seen[k0]) continue;
    cells.length = 0; sp = 0; seen[k0] = 1; st[sp++] = k0; let cov = 0;
    while (sp) { const k = st[--sp], x = k % W; cells.push(k); if (covered(k)) cov++;
      for (const q of [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, k >= W ? k - W : -1, k < N - W ? k + W : -1]) if (q >= 0 && !mask[q] && !seen[q]) { seen[q] = 1; st[sp++] = q; } }
    holes++;
    if (cells.length <= maxCells && cov > 0.5 * cells.length) { for (const k of cells) mask[k] = 1; filled += cells.length; }
  }
  return { filled, holes };
}
/** connected components (8-neighbour) of mask: { id: Int32 (-1 off the mask), n } */
function components(mask, W, H) {
  const id = new Int32Array(W * H).fill(-1), st = new Int32Array(W * H); let n = 0;
  for (let k0 = 0; k0 < W * H; k0++) {
    if (!mask[k0] || id[k0] >= 0) continue;
    let sp = 0; st[sp++] = k0; id[k0] = n;
    while (sp) {
      const k = st[--sp], x = k % W, y = (k - x) / W;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const q = yy * W + xx; if (mask[q] && id[q] < 0) { id[q] = n; st[sp++] = q; }
      }
    }
    n++;
  }
  return { id, n };
}
/** nearest mask texel (index) per texel: 8-neighbour two-pass propagation of the source, Euclidean compare; -1 where none */
function nearestIdx(mask, W, H) {
  const S = new Int32Array(W * H).fill(-1), D = new Float64Array(W * H).fill(Infinity);
  for (let k = 0; k < W * H; k++) if (mask[k]) { S[k] = k; D[k] = 0; }
  const tryN = (k, x, y, n) => { const s = S[n]; if (s < 0) return; const sx = s % W, dx = x - sx, dy = y - (s - sx) / W, d = dx * dx + dy * dy; if (d < D[k]) { D[k] = d; S[k] = s; } };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = y * W + x;
    if (x > 0) tryN(k, x, y, k - 1);
    if (y > 0) { tryN(k, x, y, k - W); if (x > 0) tryN(k, x, y, k - W - 1); if (x < W - 1) tryN(k, x, y, k - W + 1); }
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const k = y * W + x;
    if (x < W - 1) tryN(k, x, y, k + 1);
    if (y < H - 1) { tryN(k, x, y, k + W); if (x < W - 1) tryN(k, x, y, k + W + 1); if (x > 0) tryN(k, x, y, k + W - 1); }
  }
  return S;
}
export const _fieldTest = { components, nearestIdx, maxFilter2, fillHoles };   // node tests (tools/cone_test.mjs)
function edt2B(mask, out, W, H) {   // mask: Uint8 1 = feature; out: Float32 squared distance in texels
  const INF = 1e10, n = Math.max(W, H);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = mask[y * W + x] ? 0 : INF;
    edt1(f, H, d, v, z);
    for (let y = 0; y < H; y++) out[y * W + x] = d[y];
  }
  for (let y = 0; y < H; y++) {
    const o = y * W;
    for (let x = 0; x < W; x++) f[x] = out[o + x];
    edt1(f, W, d, v, z);
    for (let x = 0; x < W; x++) out[o + x] = d[x];
  }
}

// ------------------------------------------------------------------ the build (generator: sliced over frames)
function* buildSteps(ctx) {
  const t0 = performance.now(), S = CONTACT.stats;
  const g = renderClass(ctx, 'ground'); yield 0;
  const yn = renderClass(ctx, 'natural'); yield 0;
  const yb = renderClass(ctx, 'built'); yield 0;
  S.renderMs = Math.round(performance.now() - t0);
  try {
    const art = renderGroundAlbedo(ctx);
    if (art) { CONTACT.albedoRT = art; CONTACT.albedo.value = art.texture; S.albedo = 'ok'; } else S.albedo = 'no terrain_fine / cut failed';
  } catch (e) { S.albedo = 'error ' + e; }
  yield 0;
  const N = FW * FH;
  // ground: fill holes (texels without terrain_fine, e.g. under the pond?) with the analytic datum
  const gh = ctx.layout.groundHeight;
  let holes = 0;
  for (let j = 0; j < FH; j++) {
    for (let i = 0; i < FW; i++) { const k = j * FW + i; if (Number.isNaN(g[k])) { g[k] = gh(BX0 + (i + 0.5) * RES, BZ0 + (j + 0.5) * RES); holes++; } }
    if ((j & 31) === 31) yield 0;
  }
  S.groundHoles = holes;
  const mN = new Uint8Array(N), mB = new Uint8Array(N);
  let nN = 0, nB = 0;
  const EPS = 0.02;
  for (let k = 0; k < N; k++) {
    if (yn[k] < g[k] + EPS) { mN[k] = 1; nN++; }
    if (yb[k] < g[k] + EPS) { mB[k] = 1; nB++; }
  }
  S.footN = nN; S.footB = nB; S.footArea = [+(nN * RES * RES).toFixed(1), +(nB * RES * RES).toFixed(1)];
  yield 0;
  const dN = new Float32Array(N), dB = new Float32Array(N);
  yield* edt2(mN, dN);
  yield* edt2(mB, dB);
  const t1 = performance.now();
  for (let k = 0; k < N; k++) { dN[k] = Math.min(CAP, Math.sqrt(dN[k]) * RES); dB[k] = Math.min(CAP, Math.sqrt(dB[k]) * RES); }
  // drip lines: ctx.registry.eaves (world points along each drip edge; consecutive points < 0.8 m apart = one line)
  const R = 1.5, rT = Math.ceil(R / RES);
  const dD = new Float32Array(N).fill(R);
  let nSeg = 0;
  const seg = (ax, az, bx, bz) => {
    nSeg++;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - BX0) / RES) - rT), i1 = Math.min(FW - 1, Math.ceil((Math.max(ax, bx) - BX0) / RES) + rT);
    const j0 = Math.max(0, Math.floor((Math.min(az, bz) - BZ0) / RES) - rT), j1 = Math.min(FH - 1, Math.ceil((Math.max(az, bz) - BZ0) / RES) + rT);
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-9;
    for (let j = j0; j <= j1; j++) {
      const pz = BZ0 + (j + 0.5) * RES;
      for (let i = i0; i <= i1; i++) {
        const px = BX0 + (i + 0.5) * RES;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2));
        const d = Math.hypot(px - ax - dx * t, pz - az - dz * t), k = j * FW + i;
        if (d < dD[k]) dD[k] = d;
      }
    }
  };
  for (const line of ctx.registry.eaves || []) {
    const P = line.points;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[i + 1];
      if (b && Math.hypot(b.x - a.x, b.z - a.z) < 0.8) seg(a.x, a.z, b.x, b.z); else if (!b || i === 0 || Math.hypot(a.x - P[i - 1].x, a.z - P[i - 1].z) >= 0.8) seg(a.x, a.z, a.x, a.z);
    }
    yield 0;
  }
  S.dripSegs = nSeg;
  // slope side: direction to the nearest contact (-grad d of the nearer field) . downhill (-grad g), x steepness
  const side = new Float32Array(N);
  for (let j = 1; j < FH - 1; j++) {
    for (let i = 1; i < FW - 1; i++) {
      const k = j * FW + i;
      const useN = dN[k] <= dB[k], D = useN ? dN : dB;
      if (D[k] >= CAP || D[k] <= 0) continue;
      const gx = (D[k + 1] - D[k - 1]) / (2 * RES), gz = (D[k + FW] - D[k - FW]) / (2 * RES);
      const gl = Math.hypot(gx, gz); if (gl < 1e-4) continue;
      // ground gradient over +-3 texels (15 cm: no 5 cm terrain facets)
      const i3 = Math.min(FW - 1, i + 3), i_3 = Math.max(0, i - 3), j3 = Math.min(FH - 1, j + 3), j_3 = Math.max(0, j - 3);
      const sx = (g[j * FW + i3] - g[j * FW + i_3]) / ((i3 - i_3) * RES), sz = (g[j3 * FW + i] - g[j_3 * FW + i]) / ((j3 - j_3) * RES);
      const sl = Math.hypot(sx, sz); if (sl < 1e-3) continue;
      // toward the contact = -grad D; downhill = -grad g  ->  dot > 0: the contact lies downhill = this texel is UPSLOPE
      const c = ((-gx / gl) * (-sx / sl) + (-gz / gl) * (-sz / sl));
      // steep banks (> ~35 deg) have no 'side': soil, leaves and washed grit do not settle on them (c2: the stacked-stone gaps on
      // the hill turned into one stretched leaf / soil sheet) - fades to 0 between slope .7 and 1.2
      const steep = Math.min(1, Math.max(0, (sl - 0.04) / 0.3)) * (1 - Math.min(1, Math.max(0, (sl - 0.7) / 0.5)));
      side[k] = c * steep;
    }
    if ((j & 63) === 63) yield 0;
  }
  // surface distance: the EDT is measured in PLAN; on a steep bank (stacked stones: a 50 cm face only 10-20 cm wide in plan) the
  // whole bank counted as 'the foot' (c3: dark damp / heap sheet in the hill's stone gaps) -> x sqrt(1 + slope^2), local slope
  // over +-2 texels (10 cm), at most x3
  const sfAt = (k) => {
    const i = k % FW, j = (k - i) / FW, i2 = Math.min(FW - 1, i + 2), i_2 = Math.max(0, i - 2), j2 = Math.min(FH - 1, j + 2), j_2 = Math.max(0, j - 2);
    const sx = (g[j * FW + i2] - g[j * FW + i_2]) / ((i2 - i_2) * RES), sz = (g[j2 * FW + i] - g[j_2 * FW + i]) / ((j2 - j_2) * RES);
    const s2 = sx * sx + sz * sz, sl = Math.sqrt(s2);
    return [Math.min(3, Math.sqrt(1 + s2)), 0.6 * Math.min(1, Math.max(0, sl - 0.9))];
  };
  // pack
  const F = new Float32Array(N * 4), H = CONTACT.texture.image.data;
  for (let k = 0; k < N; k++) {
    // (v10h) + an offset on near-vertical banks (slope > .9 = 42 deg, full .6 m by 62 deg): no damp / heap / grit / moss ring on a bank
    // between stacked stones at all (c3 hill 512: the gap stayed a wet, streaky grey-brown face - it is only a few cm wide in plan)
    if ((dN[k] > 0 && dN[k] < CAP) || (dB[k] > 0 && dB[k] < CAP)) { const [f, o] = sfAt(k); if (dN[k] > 0) dN[k] = Math.min(CAP, dN[k] * f + o); if (dB[k] > 0) dB[k] = Math.min(CAP, dB[k] * f + o); }
    F[k * 4] = dN[k]; F[k * 4 + 1] = dB[k]; F[k * 4 + 2] = side[k]; F[k * 4 + 3] = dD[k];
    const hk = TW === FW ? k * 4 : (((k / FW) | 0) * TW + (k % FW)) * 4;
    H[hk] = THREE.DataUtils.toHalfFloat(dN[k]); H[hk + 1] = THREE.DataUtils.toHalfFloat(dB[k]);
    H[hk + 2] = THREE.DataUtils.toHalfFloat(side[k]); H[hk + 3] = THREE.DataUtils.toHalfFloat(dD[k]);
    if ((k & 262143) === 262143) yield 0;
  }
  CONTACT.data = F; CONTACT.ground = g;
  CONTACT.texture.needsUpdate = true;
  // p1 (?ctpocket): the pocket map (rubble.js / pockets.js, from the stones' contact rings) resampled onto the field grid
  const pm = POCKET_ON ? ctx.registry?.ctPocket : null;
  if (pm) {
    const HP = CONTACT.texture.image.data, h16 = THREE.DataUtils.toHalfFloat, one = h16(1);
    let nP = 0;
    for (let j = 0; j < FH; j++) {
      const z = BZ0 + (j + 0.5) * RES, pj = Math.round((z - pm.z0) / pm.res);
      if (pj < 0 || pj >= pm.nz) continue;
      for (let i = 0; i < FW; i++) {
        const x = BX0 + (i + 0.5) * RES, pi = Math.round((x - pm.x0) / pm.res);
        if (pi < 0 || pi >= pm.nx) continue;
        const q = pj * pm.nx + pi, w = Math.min(1, pm.W[q] * PQ[0]); if (w <= 0) continue;
        const k = (j * TW + FW + i) * 4;
        HP[k] = h16(w); HP[k + 1] = h16(pm.C[q]); HP[k + 2] = h16(Math.min(1, pm.SL[q] / 2)); HP[k + 3] = one;
        if (w > 0.3) nP++;
      }
      if ((j & 63) === 63) yield 0;
    }
    CONTACT.texture.needsUpdate = true; CONTACT.pocketReady = true; CONTACT.pocketOn.value = 1; S.pocketTexels = nP; S.pocketPacked = 'tContact right half';
  }
  CONTACT.ready = true; CONTACT.on.value = 1;
  S.packMs = Math.round(performance.now() - t1); S.totalMs = Math.round(performance.now() - t0);
  console.log('[contact] field ' + JSON.stringify(S));
}

CONTACT.fine = null;   // the last window (compat)
CONTACT.fines = [];    // every window: the V1 patch site + the secondary rects (planner 11-10: stepping stones, pond bank, hill summit)
CONTACT.refine = function (rect, res = 0.01, margin = 0.4) {
  const ctx = CONTACT._ctx; if (!ctx || !CONTACT.ready) return null;
  const t0 = performance.now();
  const x0 = rect.x0 - margin, z0 = rect.z0 - margin, sx = rect.x1 - rect.x0 + 2 * margin, sz = rect.z1 - rect.z0 + 2 * margin;
  const B = { x0, z0, sx, sz, w: Math.round(sx / res), h: Math.round(sz / res) }, N = B.w * B.h;
  const g = renderClassB(ctx, 'ground', B), yn = renderClassB(ctx, 'natural', B), yb = renderClassB(ctx, 'built', B);
  const gh = ctx.layout.groundHeight;
  for (let j = 0; j < B.h; j++) for (let i = 0; i < B.w; i++) { const k = j * B.w + i; if (Number.isNaN(g[k])) g[k] = gh(x0 + (i + 0.5) * res, z0 + (j + 0.5) * res); }
  const mN = new Uint8Array(N), mB = new Uint8Array(N); let nN = 0, nB = 0;
  // VISIBLE natural footprint (parity 11-10 site B): a rock part buried under the bank soil has its lowest surface under the ground
  // too, and became 'footprint' where the SOIL is what we see (a 0.6-1 m band along the pond bank). A texel counts only where the
  // natural class's TOP also stands > 2 cm above the ground (the rock is really there, visible). ?ctfootv=0 restores the old mask
  let nAll = 0, yt = null, nHoleFill = 0;
  if (FOOT_VIS) {
    yt = renderClassB(ctx, 'natural', B, true);
    for (let k = 0; k < N; k++) if (yn[k] < g[k] + 0.02) { nAll++; if (yt[k] > g[k] + 0.02) { mN[k] = 1; nN++; } }
    for (let k = 0; k < N; k++) if (yb[k] < g[k] + 0.02) { mB[k] = 1; nB++; }
    // G10 (parity 11-11 camphor): a hollow bark tube left its INSIDE as open ground (footprint = the shell). Enclosed holes whose cells
    // mostly have natural above them (> 30 cm: the trunk, a rock overhang) join the footprint; open soil pockets between rocks stay
    const hf = fillHoles(mN, B.w, B.h, (k) => yt[k] > g[k] + 0.3, Math.round(3 / (res * res)));
    nN += hf.filled; nHoleFill = hf.filled;
  } else
  for (let k = 0; k < N; k++) { if (yn[k] < g[k] + 0.02) { mN[k] = 1; nN++; } if (yb[k] < g[k] + 0.02) { mB[k] = 1; nB++; } }
  const dN = new Float32Array(N), dB = new Float32Array(N);
  edt2B(mN, dN, B.w, B.h); edt2B(mB, dB, B.w, B.h);
  for (let k = 0; k < N; k++) { dN[k] = Math.min(CAP, Math.sqrt(dN[k]) * res); dB[k] = Math.min(CAP, Math.sqrt(dB[k]) * res); }
  // THICKNESS of the natural pieces (parity 11-10, site C): the inside distance of the footprint (half thickness at its middle), then
  // a max filter over the fillet's reach carries the thickest piece within 40 cm outward. dT = 2 x that (m): a 3 cm root -> ~.03
  const mO = new Uint8Array(N); for (let k = 0; k < N; k++) mO[k] = mN[k] ? 0 : 1;
  const dI = new Float32Array(N); edt2B(mO, dI, B.w, B.h);
  for (let k = 0; k < N; k++) dI[k] = mN[k] ? Math.sqrt(dI[k]) * res : 0;
  let dT, dH = null, treePieces = 0;
  if (FOOT_VIS && yt) {
    // G10 (parity 11-11, pond bank cone): PER PIECE, not the thickest within 40 cm - a 10-15 cm rock beside a big one inherited the
    // big one's thickness and got a 9 cm mound over it. Every texel takes the piece of its NEAREST footprint texel: thickness = that
    // connected piece's max, height = the natural top above the ground within 5 cm of that texel (the fillet caps at half of it)
    const comp = components(mN, B.w, B.h), nC = comp.n, cMax = new Float32Array(nC);
    for (let k = 0; k < N; k++) if (comp.id[k] >= 0 && dI[k] > cMax[comp.id[k]]) cMax[comp.id[k]] = dI[k];
    const hI = new Float32Array(N); for (let k = 0; k < N; k++) hI[k] = mN[k] ? Math.max(0, yt[k] - g[k]) : 0;
    const hM = maxFilter2(hI, B.w, B.h, Math.max(1, Math.round(0.05 / res)));
    const S = nearestIdx(mN, B.w, B.h);
    dT = new Float32Array(N); dH = new Float32Array(N);
    // trees: pieces mostly tree hold the height cap at 4 cm (the fillet's 0.5 x -> a 2 cm mound, planner 11-11: the root flare shows)
    const yTr = renderClassB(ctx, 'tree', B), cTr = new Float32Array(nC), cN = new Float32Array(nC);
    for (let k = 0; k < N; k++) { const c = comp.id[k]; if (c < 0 || !(yn[k] < g[k] + 0.02)) continue; cN[c]++; if (yTr[k] < g[k] + 0.02) cTr[c]++; }   // over the piece's own (unfilled) texels
    for (let k = 0; k < N; k++) { const s = S[k]; if (s < 0) continue; const c = comp.id[s], t = cMax[c]; dT[k] = t > 0 ? 2 * t - res : 0; dH[k] = cTr[c] > 0.5 * cN[c] ? Math.min(hM[s], 0.04) : hM[s]; }
    treePieces = 0; for (let c = 0; c < nC; c++) if (cTr[c] > 0.5 * cN[c]) treePieces++;
  } else {
    dT = maxFilter2(dI, B.w, B.h, Math.round(0.4 / res));
    for (let k = 0; k < N; k++) dT[k] = dT[k] > 0 ? 2 * dT[k] - res : 0;   // texel centres: a w-texel band reads (w + 1) / 2 inside
  }
  CONTACT.fine = { x0, z0, res, w: B.w, h: B.h, dN, dB, dT, dH, rect: { ...rect } };
  const same = (q) => q.rect.x0 === rect.x0 && q.rect.z0 === rect.z0 && q.rect.x1 === rect.x1 && q.rect.z1 === rect.z1;
  CONTACT.fines = CONTACT.fines.filter((q) => !same(q)).concat([CONTACT.fine]);   // a repeated rect replaces its window
  const st = { w: B.w, h: B.h, res, footN: nN, footB: nB, ...(FOOT_VIS ? { footNburied: nAll - (nN - nHoleFill), holeFill: nHoleFill, treePieces } : {}), ms: Math.round(performance.now() - t0) };
  console.log('[contact] fine field ' + JSON.stringify(st));
  // ?ctmicro pages: the live twin of gtarget's loose pieces in this rect (micro.js; absent on every other page)
  if (typeof CONTACT._microRefine === 'function') { try { st.micro = CONTACT._microRefine({ ...rect }); } catch (e) { console.warn('[contact] micro v1', e); } }
  return st;
};
CONTACT.atFine = function (x, z) {
  const c = CONTACT.at(x, z);
  let F = null, fx = 0, fz = 0;
  for (const q of CONTACT.fines) {   // the first window that holds (x, z)
    const ax = (x - q.x0) / q.res - 0.5, az = (z - q.z0) / q.res - 0.5;
    if (ax >= 0 && az >= 0 && ax <= q.w - 1 && az <= q.h - 1) { F = q; fx = ax; fz = az; break; }
  }
  if (!F) return c;
  const i0 = Math.min(F.w - 2, Math.floor(fx)), j0 = Math.min(F.h - 2, Math.floor(fz)), tx = fx - i0, tz = fz - j0;
  const L = (A) => { const k = j0 * F.w + i0; return (A[k] * (1 - tx) + A[k + 1] * tx) * (1 - tz) + (A[k + F.w] * (1 - tx) + A[k + F.w + 1] * tx) * tz; };
  return { nat: L(F.dN), built: L(F.dB), side: c.side, drip: c.drip, fine: true, thick: F.dT ? L(F.dT) : undefined, hgt: F.dH ? L(F.dH) : undefined };
};

let started = false;
/** Called once by a module build (rockery). With ?ctfield the field is built on the first frames (< ~60 ms per frame). */
export function startContactField(ctx) {
  if (started) return; started = true;
  CONTACT._ctx = ctx;   // GROUND V2: CONTACT.refine() renders with it
  if (typeof window !== 'undefined') {
    window.__contact = {
      stats: CONTACT.stats, at: (x, z) => CONTACT.at(x, z),
      set(o = {}) {
        if ('on' in o) CONTACT.on.value = o.on && CONTACT.ready ? 1 : 0;
        if ('pocket' in o) CONTACT.pocketOn.value = +o.pocket && CONTACT.pocketReady ? 1 : 0;
        const r = { on: CONTACT.on.value, ready: CONTACT.ready };
        for (const f of CONTACT.setters) { try { Object.assign(r, f(o) || {}); } catch (e) { r.error = String(e); } }
        return r;
      },
      /** debug: the ground albedo map at world (x, z) (linear rgba; a = 1 where the terrain was rendered) */
      albedoAt(x, z) {
        const rt = CONTACT.albedoRT; if (!rt) return null;
        const i = Math.max(0, Math.min(FW - 1, Math.floor((x - BX0) / RES))), j = Math.max(0, Math.min(FH - 1, Math.floor((z - BZ0) / RES)));
        const b = new Uint16Array(4); ctx.renderer.readRenderTargetPixels(rt, i, j, 1, 1, b);
        return Array.from(b, (v) => +THREE.DataUtils.fromHalfFloat(v).toFixed(4));
      },
      /** debug image of the field (R natural, G built, B drip; side as red / blue tint), dataURL */
      dump(max = 1.0) {
        if (!CONTACT.data) return null;
        const c = document.createElement('canvas'); c.width = FW; c.height = FH;
        const x2 = c.getContext('2d'), im = x2.createImageData(FW, FH), D = CONTACT.data;
        for (let j = 0; j < FH; j++) for (let i = 0; i < FW; i++) {
          const k = (j * FW + i) * 4, o = ((FH - 1 - j) * FW + i) * 4;   // image top = +z max (north up = -z ... flipped for reading)
          const a = (v) => Math.round(255 * Math.max(0, 1 - v / max));
          im.data[o] = Math.min(255, a(D[k]) + Math.max(0, D[k + 2]) * 120); im.data[o + 1] = a(D[k + 1]); im.data[o + 2] = Math.min(255, a(D[k + 3]) * 0.6 + Math.max(0, -D[k + 2]) * 120); im.data[o + 3] = 255;
        }
        x2.putImageData(im, 0, 0); return c.toDataURL('image/png');
      },
    };
  }
  if (!ON) return;
  let it = null, frames = 0;
  ctx.onUpdate(() => {
    if (CONTACT.ready || it === false) return;
    if (++frames < 2) return;   // the first frame: every module updater has run once (LOD sets, late planting)
    try {
      if (!it) it = buildSteps(ctx);
      const t = performance.now();
      while (performance.now() - t < 40) {
        const r = it.next();
        if (r.done) {
          it = false;
          // GROUND step 5 (?ctmicro, DEFAULT OFF): micro-detail scatter right after the field (it places by the field)
          if (PARAMS.has('ctmicro') && PARAMS.get('ctmicro') !== '0') {
            import('./micro.js').then((m) => m.buildMicro(ctx, CONTACT, () => new Promise((res) => setTimeout(res, 0))))
              .then((st) => { CONTACT.stats.micro = st || { skipped: true }; })
              .catch((e) => { console.error('[contact] micro failed', e); CONTACT.stats.micro = { error: String(e) }; });
          }
          break;
        }
      }
    } catch (e) { console.error('[contact] field build failed', e); CONTACT.stats.error = String(e); it = false; }
  });
}
