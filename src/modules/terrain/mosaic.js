// terrain/mosaic.js — 花街铺地 pebble-mosaic material: parallax-occlusion-mapped baked patterns,
// per-panel pattern choice (courtyard grid) or ribbon UVs (path strips), mossy mortar, water held in the
// mortar lows when wet, library wetness on top.
import * as THREE from 'three';
import { occGlsl } from './occ.js';
import { PUD_POST } from './stone.js';

// court and strip share ONE program (uStrip selects the mapping), so the two materials cost a single compile
const VERT_PARS = /* glsl */`
varying vec3 vMW;
attribute vec4 aTB;
varying vec2 vMUv;
varying vec4 vMTB;
`;
const VERT_MAIN = /* glsl */`
vMW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vMUv = uv; vMTB = aTB;
`;
const FRAG_PARS = /* glsl */`
varying vec3 vMW;
varying vec2 vMUv;
varying vec4 vMTB;
uniform float uStrip;
uniform highp sampler2DArray tMA, tMB;
uniform sampler2D tMNoise;
uniform float uMotif, uDepth, uStripW, uMossy, uSelfWet, uPatA;
uniform vec2 uGridOrigin, uPitch;
uniform vec4 uWalk[ 4 ];
uniform vec4 uWalkW;
uniform vec4 uPools[ 6 ];      // r5: authored settled low spots (x, z, rx, rz) where the rain stands as a pool
__RAINOCC__
float mosSeg( vec2 p, vec4 s ) { vec2 a = s.xy, ab = s.zw - s.xy; float t = clamp( dot( p - a, ab ) / max( dot( ab, ab ), 1e-6 ), 0.0, 1.0 ); return length( p - a - ab * t ); }
float mosH( vec2 uv, float pat, vec2 dx, vec2 dy ) { return textureGrad( tMA, vec3( uv, pat ), dx, dy ).a; }
`;
const FRAG_MAP = /* glsl */`
vec3 mAlb; float mRough, mAO; vec3 mNW; float mFloor = 0.0; float mPoolK = 0.0, mPudB = 0.0;
{
  vec3 V = normalize( cameraPosition - vMW );
  vec2 uv; vec3 T, B; float pat; float edgeD;
if ( uStrip > 0.5 ) {
  uv = vMUv; T = normalize( vec3( vMTB.x, 0.0, vMTB.y ) ); B = normalize( vec3( vMTB.z, 0.0, vMTB.w ) ); pat = uPatA;
  edgeD = 1.0;
} else {
  vec2 g = ( vMW.xz - uGridOrigin ) / uPitch;
  vec2 cell = floor( g );
  vec2 local = vMW.xz - uGridOrigin - cell * uPitch - uStripW * 0.5;
  vec2 inner = uPitch - uStripW;
  T = vec3( 1.0, 0.0, 0.0 ); B = vec3( 0.0, 0.0, 1.0 );
  pat = step( 0.5, fract( sin( dot( cell, vec2( 12.9898, 78.233 ) ) + 0.37 ) * 43758.5453 ) );
  // r5 (detail#22): every panel was laid by hand: mirrored in x and / or z per panel (a panel spans whole motifs, so
  // the flip is seamless at its granite frame), plus a gentle drift of the rows (+-1.2 cm) — no repeat on the seams
  vec2 hp = fract( sin( vec2( dot( cell, vec2( 41.3, 17.9 ) ), dot( cell, vec2( 7.7, 63.1 ) ) ) ) * 43758.5453 );
  vec2 lm = local;
  if ( hp.x > 0.5 ) { lm.x = inner.x - local.x; T = - T; }
  if ( hp.y > 0.5 ) { lm.y = inner.y - local.y; B = - B; }
  vec2 drift = vec2( texture2D( tMNoise, vMW.xz * 0.21 + 0.13 ).r, texture2D( tMNoise, vMW.xz * 0.21 + 0.57 ).g ) - 0.5;
  uv = ( lm + drift * 0.024 ) / uMotif;
  edgeD = min( min( local.x, inner.x - local.x ), min( local.y, inner.y - local.y ) );
}
  vec3 Vt = vec3( dot( V, T ), dot( V, B ), V.y );
  vec2 dx = dFdx( uv ), dy = dFdy( uv );
  // parallax occlusion mapping (relief ~1.3 cm)
  float nSteps = mix( 22.0, 8.0, clamp( Vt.z, 0.0, 1.0 ) );
  float layerD = 1.0 / nSteps;
  vec2 P = Vt.xy / max( Vt.z, 0.22 ) * ( uDepth / uMotif );
  vec2 dUV = P / nSteps;
  vec2 cuv = uv; float cl = 0.0;
  float hh = 1.0 - mosH( cuv, pat, dx, dy );
  for ( int i = 0; i < 24; i ++ ) {
    if ( cl >= hh || float( i ) >= nSteps ) break;
    cuv -= dUV; hh = 1.0 - mosH( cuv, pat, dx, dy ); cl += layerD;
  }
  vec2 puv = cuv + dUV;
  float after = hh - cl, before = ( 1.0 - mosH( puv, pat, dx, dy ) ) - cl + layerD;
  cuv = mix( cuv, puv, clamp( after / ( after - before + 1e-5 ), 0.0, 1.0 ) );
  vec4 a = textureGrad( tMA, vec3( cuv, pat ), dx, dy );
  vec4 b = textureGrad( tMB, vec3( cuv, pat ), dx, dy );
  mAlb = pow( a.rgb, vec3( 2.2 ) ); float h = a.a;
  vec2 tn = b.xy * 2.0 - 1.0; mRough = b.z; mAO = b.w;
  // mortar: dirt and moss, more of it close to the granite frames and in damp corners
  float n1 = texture2D( tMNoise, vMW.xz * 0.37 ).g, n2 = texture2D( tMNoise, vMW.xz * 1.9 + 0.3 ).b, n3 = texture2D( tMNoise, vMW.xz * 0.09 ).r;
  float low = smoothstep( 0.30, 0.16, h );
  float nearFrame = 1.0 - smoothstep( 0.0, 0.16 + 0.2 * n1, edgeD );
  float mossAmt = clamp( low * ( 0.25 + 0.75 * nearFrame ) * uMossy * ( 0.4 + 0.9 * n3 ) * ( 0.6 + 0.6 * n2 ), 0.0, 1.0 );
  // r3b walked lines (court: from the hall steps to the exits and the terrace; strips: the centre): pebble
  // crowns worn smooth and glossy, mortar eroded lower (holds water), darker with trodden dirt, no moss
  float worn = 0.0;
  if ( uStrip > 0.5 ) { float q = ( vMUv.y - 1.0 ) / 0.6; worn = 0.75 * exp( - q * q ); }
  else for ( int i = 0; i < 4; i ++ ) { float q = mosSeg( vMW.xz, uWalk[ i ] ) / ( 0.36 + 0.12 * n1 ); worn = max( worn, uWalkW[ i ] * exp( - q * q ) ); }
  worn *= 0.75 + 0.25 * n2;
  mossAmt *= 1.0 - 0.85 * worn;
  // procedural moss (no extra sampler)
  float mf = texture2D( tMNoise, vMW.xz * 7.3 + 0.21 ).a, mc = texture2D( tMNoise, vMW.xz * 2.1 + 0.6 ).b;
  vec3 mossC = mix( vec3( 0.016, 0.03, 0.008 ), vec3( 0.07, 0.105, 0.022 ), smoothstep( 0.25, 0.8, mc * 0.6 + mf * 0.4 ) ) * ( 0.8 + 0.4 * mf );
  mAlb = mix( mAlb * ( 0.85 + 0.3 * n2 ), mossC, mossAmt );
  mRough = mix( mRough, 0.85, mossAmt );
  // pebble tops slightly lighter where trodden, grimier at panel rims
  mAlb *= mix( 1.0, 0.82, nearFrame * smoothstep( 0.3, 0.6, h ) * 0.6 );
  mAlb *= 0.9 + 0.2 * n3;
  float crown = smoothstep( 0.4, 0.7, h );
  mAlb = mix( mAlb, mAlb * 0.72, worn * low );                 // trodden dirt in the eroded mortar
  mAlb = mix( mAlb, vec3( dot( mAlb, vec3( 0.33 ) ) ) * 1.05, worn * crown * 0.25 );
  mRough = mix( mRough, mRough * 0.55, worn * crown );
  // rain: water held in the mortar lows
  float expo = rainExposure( vMW, 0.5 );
  float wetM = uWetness * expo;
  // r5 (art#5 / detail#4): a few settled low spots of the forecourt hold a shallow pool: the pebble crowns drown in
  // the core and break the surface toward the rim (irregular, noise-warped outline). Fed into the library puddle
  // depth (mPudB, mPoolK: library puddles + ground planar reflection = the lit lattice mirrored at night); noise
  // puddles are suppressed everywhere else (the mortar film below carries the general wetness).
  if ( uStrip < 0.5 ) {
    vec2 wq = vMW.xz + ( vec2( n1, n2 ) - 0.5 ) * 0.16;
    for ( int i = 0; i < 6; i ++ ) {
      vec4 pl = uPools[ i ];
      if ( pl.z <= 0.0 ) continue;
      float d = length( ( wq - pl.xy ) / pl.zw );
      mPoolK = max( mPoolK, 1.0 - smoothstep( 0.55, 1.05, d ) );
    }
  }
  mPudB = mPoolK * 0.5 - 0.3 * ( 1.0 - mPoolK );
  float lvl = wetM * ( 0.14 + 0.12 * smoothstep( 0.45, 0.8, n1 ) + 0.08 * worn + 0.75 * mPoolK );
  float water = smoothstep( lvl, lvl - 0.04, h ) * step( 0.02, lvl );
  mAlb *= mix( 1.0, 0.5, water );
  mAlb *= mix( 1.0, 0.75, wetM * uSelfWet );
  mRough = mix( mRough, mRough * mix( 1.0, 0.45, uSelfWet ), wetM );
  // r5 (art#4): wet pebbles are glossy (a film over every crown: water-polished quartz / slate), the pale ones lose
  // most of their brightness under it (the library porous darkening + film darkening act on top)
  mRough = mix( mRough, min( mRough, 0.26 + 0.08 * n2 ), smoothstep( 0.1, 0.7, wetM ) * crown );   // satin-wet (detail#22: not glossy beans)
  mAlb *= 1.0 - 0.18 * smoothstep( 0.1, 0.7, wetM ) * crown * smoothstep( 0.2, 0.55, dot( mAlb, vec3( 0.33 ) ) );
  mRough = mix( mRough, 0.03, water );
  mFloor = ( mossAmt * 0.55 + smoothstep( 0.35, 0.15, h ) * 0.3 ) * ( 1.0 - water );
  tn = mix( tn, vec2( 0.0 ), water * 0.9 );
  float nz = sqrt( max( 0.0, 1.0 - dot( tn, tn ) ) );
  mNW = normalize( T * tn.x + B * tn.y + vec3( 0.0, 1.0, 0.0 ) * nz );
  diffuseColor.rgb = mAlb;
#ifdef MLIB_WET
  mlHeight = h;      // the library film / puddle depth follow the real pebble relief (crowns break a pool's surface)
#endif
}
`;

/**
 * mode 'court' (world grid panels) or 'strip' (needs uv in motif units + aTB attribute).
 */
export function makeMosaicMaterial(ctx, tex, mode = 'court', opts = {}) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, name: 'terrain_mosaic_' + mode });
  const env = ctx.env.uniforms;
  const U = {
    tMA: { value: tex.arrays.mosaicA }, tMB: { value: tex.arrays.mosaicB },
    tMNoise: { value: ctx.noiseTexture }, uPatA: { value: opts.pattern === 'coins' ? 1 : 0 },
    uMotif: { value: opts.motif ?? 0.6 }, uDepth: { value: 0.013 }, uStripW: { value: opts.stripW ?? 0.14 },
    uGridOrigin: { value: new THREE.Vector2(...(opts.origin || [0, 0])) }, uPitch: { value: new THREE.Vector2(...(opts.pitch || [1.94, 1.34])) },
    uMossy: { value: opts.mossy ?? 1.0 }, uSelfWet: { value: 1 }, uStrip: { value: mode === 'strip' ? 1 : 0 },
    // walked lines across the forecourt (segments x0, z0, x1, z1; weights): hall steps -> E exit / W exit / terrace
    uWalk: { value: (opts.walk || [[-8.0, -6.5, -7.6, -5.1], [-7.6, -5.1, -2.8, -4.95], [-7.6, -5.1, -13.2, -4.5], [-7.6, -5.1, -5.4, -3.7]]).map((q) => new THREE.Vector4(...q)) },
    uWalkW: { value: new THREE.Vector4(...(opts.walkW || [1.0, 0.85, 0.6, 0.5])) },
    uPools: { value: Array.from({ length: 6 }, (_, i) => new THREE.Vector4(...((opts.pools || [])[i] || [0, 0, 0, 0]))) },
  };
  const before = m.onBeforeCompile;
  // r5: puddles on (library puddle + ground planar reflection), biased to the authored pools (uPools); porosity
  // 0.6 + the library film darkening take the pale pebbles to ~0.5x when soaked (white ~0.33)
  try { ctx.mats.applyWetness(m, { exposure: 'auto', puddles: true, porosity: 0.6, wetRough: 0.16, puddleAmount: 0.4 }); } catch (e) { /* stub */ }
  const libPatch = m.onBeforeCompile !== before ? m.onBeforeCompile : null;
  U.uSelfWet.value = libPatch ? 0.0 : 1.0;
  const libKey = m.customProgramCacheKey;
  m.onBeforeCompile = (sh, r) => {
    if (libPatch) libPatch.call(m, sh, r);
    Object.assign(sh.uniforms, U);
    for (const k of ['uWetness', 'uRainOccMap', 'uRainOccBounds', 'uRainOccValid']) if (!sh.uniforms[k]) sh.uniforms[k] = env[k];
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + VERT_PARS).replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_MAIN);
    let fs = sh.fragmentShader;
    const pars = FRAG_PARS.replace('__RAINOCC__', occGlsl(fs));
    fs = fs.replace('#include <common>', '#include <common>\n' + pars)
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + FRAG_MAP)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mRough;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize( ( viewMatrix * vec4( mNW, 0.0 ) ).xyz );')
      .replace('#include <lights_physical_fragment>', 'roughnessFactor = max( roughnessFactor, mFloor );\n#include <lights_physical_fragment>')
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= mAO; reflectedLight.indirectSpecular *= mix( 1.0, mAO, 0.7 );');
    // r5: pools steer the library puddle depth (guarded: no-op if the library line changes)
    const pudA = 'float depthB = ( pn - 0.64 ) * 1.7';
    if (fs.includes(pudA)) fs = fs.replace(pudA, 'float depthB = ( pn - 0.64 ) * 1.7 * ( 1.0 - 0.85 * mPoolK ) + mPudB');
    if (fs.includes('#include <lights_fragment_end>')) fs = fs.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + PUD_POST);
    sh.fragmentShader = fs;
  };
  m.customProgramCacheKey = () => (libKey ? libKey.call(m) : '') + '|terrainMosaic9';
  return m;
}
