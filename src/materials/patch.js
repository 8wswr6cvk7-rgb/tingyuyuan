// Runtime shader patches for MeshStandard/MeshPhysical materials (onBeforeCompile).
// Fragment-only: world position / normal are reconstructed from vViewPosition + viewMatrix, so the
// patches work unchanged with InstancedMesh, BatchedMesh, skinning, vertex wind, fog and shadows.
//
// Features (cfg flags):
//   wet      rain wetness: exposure from the rain-occlusion map (sheltered = dry) + a soft splash band 0.1-0.25 m
//            inside drip lines; porous darkening capped ~40 % (albedo x (1 - 0.55 soak porosity^0.8)); satin damp
//            roughness (~0.25-0.45 on stone) with the low wet roughness only in hollows (height map) / puddles;
//            per-stone variation (mlWetVar, else world patches); a drying ramp after the rain (uWetness 1 -> 0.74:
//            crowns and vertical faces dry first); splash zone at the foot of walls, vertical water-film runnels, optional puddles
//            (up-facing only) with animated rain ripples that MIRROR the ground planar reflection
//            (ctx.env.uniforms.uGroundRefl*, falls back to the sky env when invalid / off-plane).
//   macro    world-space low-frequency albedo/roughness variation (kills visible texture tiling).
//   tri      world-space triplanar sampling (rocks: no UVs needed), whiteout normal blend.
//   rockMoss moss in up-facing crevices (triplanar rocks), wide eroded edges.
//   algae    by WORLD height above material.userData.groundY (default 0): green-black algae / splash grime
//            band on vertical faces, damp ramp, pond waterline band (WATER_Y), efflorescence above the band
//            (plaster), rain streaks below material.userData.streakTop (wall top, m).
//   roof     roof-tile growth: moss / lichen clustered by large world masks (eave & ridge proximity from the
//            rain-occlusion height map, north-facing slopes, broad patches) x the texture's growth potential
//            (ORM.b: pans, under-lap shadows, cover-tile edges).
//   toksvig  roughness increase from mip-averaged normal length (anti specular shimmer).
//   transl   emissive modulated by ORM.a translucency (window paper, lantern silk).
//   skyVis   SKY VISIBILITY: the sky IBL diffuse term is scaled by the visible-sky ratio from the baked
//            sky-visibility volume (skyvis.js) -> shade under eaves / porches / indoors; sky reflections are
//            attenuated by a reflected-ray march through the rain-occlusion height map x the volume.
//
// STABLE INTERNAL NAMES (other modules read them — keep them when editing this file):
//   mlWP (vec3 world position), mlWN (vec3 world geometric normal), mlGN (view geometric normal),
//   mlHeight (texture height 0..1), and for triplanar entries (#ifdef MLIB_TRI):
//   mlTriMap / mlTriNrm / mlTriOrm (samplers), mlUX / mlUY / mlUZ (vec2 projections for X / Y / Z facing),
//   mlTW (vec3 blend weights), mlTA (vec4 blended albedo sample), mlTO (vec4 blended ORM sample),
//   uniform vec4 mlTri = (1/scale u, 1/scale v, blend sharpness, rock-moss amount)  -> mlTri.w = library moss.
//   Defines: MLIB_WET, MLIB_PUDDLES, MLIB_TRI, MLIB_HEIGHT, MLIB_SKYVIS, MLIB_ROOF (+ r4 MLIB_EDGE, MLIB_GRIME, MLIB_ORM: deperf.js). Key prefix 'ml:' and
//   'W' in customProgramCacheKey() marks a wet-patched material.
import * as THREE from 'three';
import { RAIN_OCC_GLSL } from '../core/rainocc.js';
import { SKYVIS_GLSL } from './skyvis.js';
import { R3_PARS, R3_PRE_MAIN, POM_MAIN, POM_NORMAL, DETAIL, WEAR, SSS_T, SSS_INDIRECT, detailParams, pomParams, sssParams, wearParams } from './patch_r3.js';
import { DEPERF_PARS, EDGE, GRIME, edgeParams, grimeParams, grimeHasLitter } from './deperf.js';

// Core snippet with renamed functions (modules may paste RAIN_OCC_GLSL too); uniform names are kept and their
// declarations are de-duplicated in the final source (see occDedup) so the occlusion map uses ONE sampler unit.
const OCC = RAIN_OCC_GLSL.replace(/rainOccHeight/g, 'mlRainOccHeight').replace(/rainExposure/g, 'mlRainExposure')
  .replace(/texture2D\(\s*uRainOccMap\s*,\s*uv\s*\)/g, 'textureLod( uRainOccMap, uv, 0.0 )');   // r3b: no implicit gradients in loops (X3595)
const OCC_DECL = /uniform\s+(?:(?:highp|mediump|lowp)\s+)?(?:sampler2D\s+uRainOccMap|vec4\s+uRainOccBounds|float\s+uRainOccValid)\s*;/g;
function occDedup(src) {
  if (!src.includes('uRainOccMap')) return src;
  return 'uniform sampler2D uRainOccMap;\nuniform vec4 uRainOccBounds;\nuniform float uRainOccValid;\n' + src.replace(OCC_DECL, '');
}

const PARS = /* glsl */`
uniform float mlTime;
uniform float mlWetness;
uniform float mlRain;
uniform float mlWetGlobal;
uniform float mlLodDist;
// hash without sine (D. Hoskins) + smooth value noise: replaces a noise texture so the patch costs no sampler unit
float mlH( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
float mlVN( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mlH( i ), mlH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( mlH( i + vec2( 0.0, 1.0 ) ), mlH( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
float mlN( vec2 p, float cells ) { return mlVN( p * cells + cells * 1.37 ); }
uniform vec4 mlWet;      // exposure (<0 => auto), porosity, puddle amount, wet roughness
uniform vec4 mlWet2;     // r5 rain film on exposed flat tops: x strength (0 off), y extra film darkening, z top roughness, w film roughness
uniform vec4 mlMacro;    // albedo amount, roughness amount, 1/scale (1/m), unused
uniform vec4 mlAlgae;    // strength, band height (m), efflorescence strength, streakTop (m, <=0 off)
uniform float mlGroundY;
uniform float mlWaterY;
uniform vec4 mlSkyCfg;   // x bounce floor, y interior variant (0/1), z interior normaliser, w interior max
#ifdef MLIB_AGING
uniform vec4 mlAge;      // x soot amount, y height above the floor where soot is full (m), z skirting grime, w hand marks
uniform float mlFloorY;
#endif
#ifdef MLIB_SLAB
varying float vMlSlab;
uniform vec2 mlSlabK;    // x albedo value amplitude (+-), y roughness amplitude (+-)
#endif
#ifdef MLIB_TRI
uniform sampler2D mlTriMap, mlTriNrm, mlTriOrm;
uniform vec4 mlTri;      // 1/scale u, 1/scale v, blend sharpness, moss amount
uniform vec4 mlTriB;     // x = mip bias of the top (Y) projection (bedding planes read as mottled surfaces)
#endif
#if defined( MLIB_WET ) || defined( MLIB_SKYVIS ) || defined( MLIB_ROOF ) || defined( MLIB_GRIME )
${OCC}
#endif
#ifdef MLIB_SKYVOL
${SKYVIS_GLSL}
#endif
#ifdef MLIB_PUDDLES
uniform sampler2D mlReflMap;
uniform mat4 mlReflMat;
uniform float mlReflY, mlReflValid;
#endif
#ifdef MLIB_WET
// r3b: exposure filtered bilinearly AFTER the threshold (the occluder outline is a 3 cm staircase in the height map; a
// filtered height still jumps metres within one texel), so wet / dry edges under arches and eaves are smooth ramps.
float mlRainExpBL( vec3 wp, float soft ) {
  vec2 uv = vec2( ( wp.x - uRainOccBounds.x ) / uRainOccBounds.z, 1.0 - ( wp.z - uRainOccBounds.y ) / uRainOccBounds.w );
  if ( uRainOccValid < 0.5 || any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return 1.0;
  vec2 sz = vec2( textureSize( uRainOccMap, 0 ) );
  vec2 t = uv * sz - 0.5, i = floor( t ), f = t - i;
  ivec2 a = ivec2( clamp( i, vec2( 0.0 ), sz - 1.0 ) ), b = ivec2( clamp( i + 1.0, vec2( 0.0 ), sz - 1.0 ) );
  vec4 h = vec4( texelFetch( uRainOccMap, a, 0 ).r, texelFetch( uRainOccMap, ivec2( b.x, a.y ), 0 ).r,
                 texelFetch( uRainOccMap, ivec2( a.x, b.y ), 0 ).r, texelFetch( uRainOccMap, b, 0 ).r ) - 100.0;
  vec4 e = 1.0 - smoothstep( vec4( 0.05 ), vec4( 0.05 + soft ), h - wp.y );
  return mix( mix( e.x, e.y, f.x ), mix( e.z, e.w, f.x ), f.y );
}
float mlExposure( vec3 wp, vec3 n, float viewDist ) {
  vec3 p = wp + n * mix( 0.05, 0.4, 1.0 - abs( n.y ) );
#ifdef MLIB_FAST_WET
  return mlRainExpBL( p, 0.3 );
#else
  float e = mlRainExpBL( p + vec3( 0.08, 0.0, 0.03 ), 0.3 ) + mlRainExpBL( p + vec3( - 0.03, 0.0, 0.08 ), 0.3 )
          + mlRainExpBL( p + vec3( - 0.08, 0.0, - 0.03 ), 0.3 ) + mlRainExpBL( p + vec3( 0.03, 0.0, - 0.08 ), 0.3 );
  e *= 0.25;
  // r3: drip-line splash band. A sheltered point within ~0.1-0.25 m of rained-on ground (the eave drip line, the
  // edge of a porch) catches splash-back and wind-blown drizzle: a soft wet band, not a hard dry/wet cut.
  if ( e < 0.97 && ( mlLodDist < 0.5 || viewDist < mlLodDist ) ) {
    float r1 = max( max( mlRainExpBL( p + vec3( 0.12, 0.0, 0.0 ), 0.3 ), mlRainExpBL( p + vec3( - 0.12, 0.0, 0.0 ), 0.3 ) ),
                    max( mlRainExpBL( p + vec3( 0.0, 0.0, 0.12 ), 0.3 ), mlRainExpBL( p + vec3( 0.0, 0.0, - 0.12 ), 0.3 ) ) );
    float r2 = max( max( mlRainExpBL( p + vec3( 0.17, 0.0, 0.17 ), 0.3 ), mlRainExpBL( p + vec3( - 0.17, 0.0, 0.17 ), 0.3 ) ),
                    max( mlRainExpBL( p + vec3( 0.17, 0.0, - 0.17 ), 0.3 ), mlRainExpBL( p + vec3( - 0.17, 0.0, - 0.17 ), 0.3 ) ) );
    e = max( e, max( r1 * 0.8, r2 * 0.5 ) );
    // r6 (a5-detail#2 / a5-art#2): wind-drifted drizzle. Fine drizzle never falls plumb: ~7 deg of drift (0.13 m per
    // metre of drop) carries it 0.3-0.45 m in under an eave 2.5-3.5 m above - the outer half of the hall 阶沿石 (platform
    // edge only 0.1 m inside the 滴水 line, eave 3.3 m up) and the rim of a pavilion plinth are wet in steady rain, the
    // porch floor behind stays dry. Reach scales with the height of the cover above the point (low covers: the band
    // above only); interior variants never drift, and the open sample must have ground near this level (no drift
    // through a garden wall / over the pond).
    // Exposure of the ring samples is thresholded per texel at THIS point's height (mlRainExpBL, no staircase along the
    // eave outline); the reach is jittered by value noise (~30 cm undulation + fine fray) so the wet edge wanders like a real drying line.
    // r6 fix 1 (I3): wind exposure. Inside the walled garden (walls 3.4-4.2 m) the air is calm and the drift stays ~7 deg;
    // the 留云亭 summit (floor 4.5 m) stands ABOVE the wall line in the free wind, where drizzle drifts ~19 deg (0.35 m
    // per metre): its 2.6 m eave throws the band ~0.9 m in, across the outer kerb and the steps (0.07-0.77 m inside the
    // 滴水 line), the tile floor stays dry. Below y 2 m (hall, corridor, water pavilion, hill stairs) nothing changes.
    float hillK = smoothstep( 2.0, 4.0, p.y );
    float R = clamp( mix( 0.13, 0.35, hillK ) * ( mlRainOccHeight( p.xz ) - p.y ), 0.0, mix( 0.5, 1.0, hillK ) );
    // Profile: from the weighted open fraction F of 3 rings x 8 directions (F <= ~0.5 beside a straight drip line):
    // 0.9 x F / 0.25 -> ~0.9 within ~0.15 m of the line, ~0.4 at mid reach, 0 at R - a continuous fade.
    if ( R > 0.26 && mlSkyCfg.y < 0.5 && e < 0.8 ) {
      R *= 0.8 + 0.3 * mlVN( p.xz * 3.3 + 3.1 ) + 0.1 * mlVN( p.xz * 13.0 + 1.7 );   // ~30 cm undulation + fine fray
      float dr = 0.0;
      for ( int j = 2; j >= 0; j -- ) {                            // outer ring first: all closed -> nothing nearer
        float d = R * ( 0.34 + 0.33 * float( j ) );
        float w = j == 0 ? 1.0 : ( j == 1 ? 0.8 : 0.45 );          // farther rings weigh less: a soft tail
        for ( int k = 0; k < 8; k ++ ) {
          float a = float( k ) * 0.785398 + 0.39 * float( j );
          vec2 q = p.xz + vec2( cos( a ), sin( a ) ) * d;
          dr += w * mlRainExpBL( vec3( q.x, p.y, q.y ), 0.3 ) * step( p.y - 1.2, mlRainOccHeight( q ) );
        }
        if ( dr < 1e-4 ) break;                                    // deep under cover (porch / pavilion floor): 8 taps
      }
      e = max( e, 0.9 * clamp( dr * ( 1.0 / ( 8.0 * 2.25 * 0.25 ) ), 0.0, 1.0 ) );
    }
  }
  return e;
#endif
}
vec3 mlH3( vec2 id, float s ) {
  return fract( sin( vec3( dot( id, vec2( 127.1, 311.7 ) ), dot( id, vec2( 269.5, 183.3 ) ), dot( id, vec2( 419.2, 371.9 ) ) ) + s ) * 43758.5453 );
}
// one layer of expanding rain rings; returns height gradient (cell units)
vec2 mlRippleLayer( vec2 p, float t, float dens, float seed ) {
  vec2 id = floor( p ); vec2 f = fract( p ) - 0.5;
  vec3 h = mlH3( id, seed );
  float tt = t * ( 0.75 + 0.5 * h.z ) + h.x * 9.0;
  float cyc = floor( tt ), ph = fract( tt );
  vec3 h2 = mlH3( vec2( cyc, h.y * 113.0 ), seed + 1.7 );
  if ( h2.x > dens ) return vec2( 0.0 );
  vec2 d = f - ( h2.yz - 0.5 ) * 0.36;
  float r = length( d );
  float x = ( r - ph * 0.46 ) * 22.0;
  float env = ( 1.0 - ph ); env *= env * smoothstep( 0.5, 0.3, r );
  float w = - sin( clamp( x, - 3.14159, 3.14159 ) * 1.0 ) * exp( - x * x * 0.35 ) * env;
  return d / max( r, 1e-4 ) * w;
}
vec2 mlRipples( vec2 xz, float t, float dens ) {
  vec2 g = mlRippleLayer( xz * 4.3, t, dens, 0.0 )
         + mlRippleLayer( xz * 5.7 + 0.37, t * 1.09, dens, 3.1 )
         + mlRippleLayer( xz * 3.3 + 0.71, t * 0.91, dens * 0.8, 7.7 );
  return g;
}
#endif
`;

const WORLD = /* glsl */`
vec3 mlWP = transpose( mat3( viewMatrix ) ) * ( - vViewPosition - viewMatrix[ 3 ].xyz );
#ifdef FLAT_SHADED
vec3 mlGN = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
#else
vec3 mlGN = normalize( vNormal );
#ifdef DOUBLE_SIDED
mlGN *= gl_FrontFacing ? 1.0 : - 1.0;
#endif
#endif
vec3 mlWN = normalize( ( vec4( mlGN, 0.0 ) * viewMatrix ).xyz );
float mlHeight = 0.5;
float mlWetVar = -1.0;   // r3: per-stone wetness / drying variation 0..1 (modules may set it; < 0 = world patches)
#ifdef MLIB_SLAB
mlWetVar = vMlSlab;      // r3: geometry attribute 'mlSlab' (0..1 per stone / slab / board), opt-in userData.slabVar
#endif
float mlMacroR = 1.0; float mlAlgaeMask = 0.0; float mlPud = 0.0; vec2 mlRip = vec2( 0.0 ); float mlGrowth = 0.0; float mlFilm = 0.0;
vec3 mlDbg = vec3( 0.0 );
`;

const TRI_MAP = /* glsl */`
vec3 mlTW = pow( abs( mlWN ), vec3( mlTri.z ) ); mlTW /= dot( mlTW, vec3( 1.0 ) );
vec2 mlUX = mlWP.zy * mlTri.xy + vec2( 0.13, 0.0 ), mlUY = mlWP.xz * mlTri.xy + vec2( 0.37, 0.61 ), mlUZ = mlWP.xy * mlTri.xy + vec2( 0.71, 0.0 );
vec4 mlTA = texture2D( mlTriMap, mlUX ) * mlTW.x + texture2D( mlTriMap, mlUY, mlTriB.x ) * mlTW.y + texture2D( mlTriMap, mlUZ ) * mlTW.z;
vec4 mlTO = texture2D( mlTriOrm, mlUX ) * mlTW.x + texture2D( mlTriOrm, mlUY, mlTriB.x ) * mlTW.y + texture2D( mlTriOrm, mlUZ ) * mlTW.z;
diffuseColor *= mlTA;
mlHeight = mlTO.a;
`;

const TRI_NORMAL = /* glsl */`
{
  vec3 tX = texture2D( mlTriNrm, mlUX ).xyz * 2.0 - 1.0;
  vec3 tY = texture2D( mlTriNrm, mlUY, mlTriB.x ).xyz * 2.0 - 1.0;
  vec3 tZ = texture2D( mlTriNrm, mlUZ ).xyz * 2.0 - 1.0;
  tX = vec3( tX.xy + mlWN.zy, abs( tX.z ) * mlWN.x );
  tY = vec3( tY.xy + mlWN.xz, abs( tY.z ) * mlWN.y );
  tZ = vec3( tZ.xy + mlWN.xy, abs( tZ.z ) * mlWN.z );
  vec3 wn = tX.zyx * mlTW.x + tY.xzy * mlTW.y + tZ.xyz * mlTW.z;
  float nl = length( wn );
  wn /= max( nl, 1e-4 );
  normal = normalize( mat3( viewMatrix ) * wn );
}
`;

// r3 interior ageing (cfg.aging; plaster_interior): smoke / soot darkening toward the roof, grime at the 踢脚 (skirting),
// faint hand / rubbing marks 0.8-1.6 m above the floor. Floor height = userData.floorY (default cfg.aging.floorY = 0.45).
const AGING = /* glsl */`
#ifdef MLIB_AGING
{
  float yy = mlWP.y - mlFloorY;
  float vert = 1.0 - smoothstep( 0.55, 0.9, abs( mlWN.y ) );
  vec2 tg = normalize( vec2( - mlWN.z, mlWN.x ) + vec2( 1e-4, 0.0 ) );
  float hc = dot( mlWP.xz, tg ) + ( 1.0 - vert ) * dot( mlWP.xz, vec2( 0.37, 0.61 ) );
  float n1 = mlN( vec2( hc * 0.45, yy * 0.25 ), 32.0 ), n2 = mlN( vec2( hc * 1.6, yy * 0.8 + 0.3 ), 64.0 );
  float soot = smoothstep( mlAge.y * 0.4, mlAge.y, yy + ( n1 - 0.5 ) * 0.7 ) * mlAge.x;
  diffuseColor.rgb *= vec3( 1.0 ) - soot * vec3( 0.34, 0.36, 0.40 ) * ( 0.8 + 0.4 * n2 );
  float sk = ( 1.0 - smoothstep( 0.04, 0.2 + 0.1 * n1, yy ) ) * step( - 0.05, yy ) * vert * mlAge.z;
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.7, 0.68, 0.64 ), clamp( sk * ( 0.6 + 0.5 * n2 ), 0.0, 1.0 ) );
  float hm = smoothstep( 0.75, 0.95, yy ) * ( 1.0 - smoothstep( 1.4, 1.7, yy ) ) * smoothstep( 0.64, 0.84, mlN( vec2( hc * 2.2, yy * 1.4 ), 64.0 ) ) * vert * mlAge.w;
  diffuseColor.rgb *= 1.0 - 0.12 * hm;
}
#endif
`;

// r3 per-slab variation (opt-in: material.userData.slabVar = true | amount, geometry attribute 'mlSlab' 0..1 per piece)
const SLAB = /* glsl */`
#ifdef MLIB_SLAB
{
  float s1 = vMlSlab, s2 = fract( vMlSlab * 7.131 + 0.373 ), s3 = fract( vMlSlab * 13.37 + 0.71 );
  diffuseColor.rgb *= ( 1.0 + mlSlabK.x * ( s1 - 0.5 ) * 2.0 ) * ( 1.0 + mlSlabK.x * 0.25 * vec3( s2 - 0.5, 0.0, 0.5 - s2 ) );
  mlMacroR *= 1.0 + mlSlabK.y * ( s3 - 0.5 ) * 2.0;
}
#endif
`;

const MACRO = /* glsl */`
{
  vec3 w = abs( mlWN ); w *= w; w /= ( w.x + w.y + w.z );
  float k = mlMacro.z;
  float a = mlN( mlWP.zy * k, 16.0 ) * w.x + mlN( mlWP.xz * k + 0.31, 16.0 ) * w.y + mlN( mlWP.xy * k + 0.67, 16.0 ) * w.z;
  float b = mlN( mlWP.zy * k * 2.7 + 0.5, 32.0 ) * w.x + mlN( mlWP.xz * k * 2.7 + 0.13, 32.0 ) * w.y + mlN( mlWP.xy * k * 2.7 + 0.29, 32.0 ) * w.z;
  float m = a * 0.65 + b * 0.35;
  diffuseColor.rgb *= 1.0 + mlMacro.x * ( m - 0.5 ) * 2.4;
  mlMacroR = 1.0 + mlMacro.y * ( b - 0.5 ) * 2.0;
}
`;

// ground-referenced weathering (walls, plinths, steps, bridge slabs): algae / splash grime / damp ramp,
// pond waterline band, efflorescence above the damp band, streaks below a wall top
const ALGAE = /* glsl */`
{
  float yy = mlWP.y - mlGroundY;
  float vert = 1.0 - smoothstep( 0.55, 0.9, abs( mlWN.y ) );
  vec2 tg = normalize( vec2( - mlWN.z, mlWN.x ) + vec2( 1e-4, 0.0 ) );
  float hc = dot( mlWP.xz, tg ) + ( 1.0 - vert ) * dot( mlWP.xz, vec2( 0.37, 0.61 ) );
  float n1 = mlN( vec2( hc * 0.11, yy * 0.05 ), 16.0 );
  float n2 = mlN( vec2( hc * 0.37, yy * 0.37 + 0.5 ), 32.0 );
  float n3 = mlN( vec2( hc * 0.61, yy * 0.47 + 0.2 ), 64.0 ) * 0.5 + mlN( vec2( hc * 0.23 + 0.5, yy * 0.19 ), 64.0 ) * 0.3 + mlN( vec2( hc * 1.7, yy * 1.3 ), 32.0 ) * 0.2;
  float top = mlAlgae.y * ( 0.45 + 0.8 * n1 );
  // rising damp: darker, wider than the algae itself, eroded upper edge
  float dampB = 1.0 - smoothstep( top * 0.4, top * 1.9, yy + ( n2 - 0.5 ) * 0.2 + ( n3 - 0.5 ) * 0.08 );
  dampB *= smoothstep( - 0.4, - 0.02, yy ) * mix( 0.35, 1.0, vert ) * mlAlgae.x;
  diffuseColor.rgb *= 1.0 - 0.28 * dampB;
  float band = 1.0 - smoothstep( top * 0.15, top, yy + ( n2 - 0.5 ) * 0.14 + ( n3 - 0.5 ) * 0.06 );
  band *= 0.45 + 0.55 * smoothstep( 0.25, 0.65, n3 * 0.6 + n2 * 0.4 );
  float fing = mlN( vec2( hc * 0.8, yy * 0.035 ), 64.0 );
  band = max( band, ( 1.0 - smoothstep( 0.0, top * 2.0, yy ) ) * smoothstep( 0.68, 0.88, fing ) * 0.5 );
  band *= smoothstep( - 0.3, - 0.02, yy ) * vert * mlAlgae.x;
  // pond waterline: wet dark-green skin from just below the water up ~0.3 m, on any vertical stone face
  float hw = mlWP.y - mlWaterY;
  float wl = ( 1.0 - smoothstep( 0.06, 0.32 + 0.12 * n1, hw ) ) * smoothstep( - 0.6, - 0.05, hw ) * vert * step( 0.001, mlAlgae.x );
  band = max( band, wl * ( 0.6 + 0.4 * n2 ) );
  float nf = mlN( vec2( hc * 3.7, yy * 1.1 ), 64.0 ) * 0.6 + mlN( vec2( hc * 9.0, yy * 3.0 ), 64.0 ) * 0.4;
  band *= 0.55 + 0.45 * smoothstep( 0.3, 0.7, nf );
  vec3 alg = mix( vec3( 0.014, 0.017, 0.011 ), vec3( 0.05, 0.058, 0.032 ), smoothstep( 0.3, 0.8, nf * 0.7 + n2 * 0.3 ) );
  diffuseColor.rgb = mix( diffuseColor.rgb, alg * ( 0.75 + 0.6 * n1 ), clamp( band, 0.0, 1.0 ) * 0.85 );
  mlAlgaeMask = band;
  float spl = ( 1.0 - smoothstep( 0.05, 1.0 + 0.35 * n1, yy ) ) * vert * mlAlgae.x;
  diffuseColor.rgb *= 1.0 - 0.18 * spl * ( 0.6 + 0.4 * n3 );
  // efflorescence: pale salt bloom just above the damp band (plaster / brick)
  if ( mlAlgae.z > 0.0 ) {
    float ef = smoothstep( top * 0.8, top * 1.4, yy ) * ( 1.0 - smoothstep( top * 1.5, top * 2.6 + 0.3 * n1, yy ) );
    ef *= smoothstep( 0.42, 0.75, n2 * 0.55 + nf * 0.45 ) * vert * mlAlgae.z;
    vec3 salt = vec3( dot( diffuseColor.rgb, vec3( 0.33 ) ) ) * 1.12 + 0.02;
    diffuseColor.rgb = mix( diffuseColor.rgb, salt, clamp( ef, 0.0, 1.0 ) * 0.55 );
  }
  // long vertical run-off streaks below a wall top / coping
  if ( mlAlgae.w > 0.0 ) {
    float dt = mlAlgae.w - mlWP.y;
    // sparse, irregular 'curtains' of run-off (0.1-0.4 m wide) rather than pinstripes
    float st = mlN( vec2( hc * 0.75, mlWP.y * 0.03 ), 32.0 ) * 0.6 + mlN( vec2( hc * 2.3, mlWP.y * 0.07 ), 32.0 ) * 0.28 + mlN( vec2( hc * 7.0, mlWP.y * 0.15 ), 64.0 ) * 0.12;
    float len = 0.35 + 2.6 * mlN( vec2( hc * 0.45, 3.7 ), 32.0 );
    float streak = ( 1.0 - smoothstep( 0.0, len, dt ) ) * smoothstep( 0.56, 0.82, st ) * step( 0.0, dt );
    streak += ( 1.0 - smoothstep( 0.0, 0.16, dt ) ) * step( 0.0, dt ) * 0.28;          // grimy lip right under the coping
    diffuseColor.rgb *= 1.0 - 0.16 * clamp( streak, 0.0, 1.0 ) * vert;
    diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.93, 0.97, 0.9 ), clamp( streak, 0.0, 1.0 ) * vert * 0.4 );
  }
}
`;

// woven gauze: opacity rises toward grazing angles (projected holes close up), so folds read as fabric, not glass
const GAUZE = /* glsl */`
{
  float mlNV = abs( dot( normalize( vNormal ), normalize( vViewPosition ) ) );
  diffuseColor.a = mix( diffuseColor.a, 1.0, pow( 1.0 - mlNV, 1.6 ) * 0.85 );
}
`;

const TOKSVIG = /* glsl */`
#if defined( USE_NORMALMAP_TANGENTSPACE ) && ! defined( USE_PACKED_NORMALMAP )
{
  vec3 rn = vec3( mapN.xy / max( abs( normalScale ), vec2( 1e-4 ) ), mapN.z );
  float nl = length( rn );
  float v = max( ( 1.0 - nl ) / max( nl, 0.05 ) - 0.004, 0.0 );
  roughnessFactor = sqrt( clamp( roughnessFactor * roughnessFactor + 1.6 * v, 0.0, 1.0 ) );
}
#endif
`;

const ROCKMOSS = /* glsl */`
{
  vec3 nW = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
  float up = smoothstep( 0.25, 0.85, nW.y );
  float n = mlN( mlWP.xz * 0.21, 32.0 ) * 0.55 + mlN( mlWP.xz * 0.93 + 0.3, 64.0 ) * 0.45;
  float ero = mlN( mlWP.xz * 4.1 + mlWP.y * 1.3, 64.0 ) * 0.6 + mlN( mlWP.xz * 11.0, 64.0 ) * 0.4;
  float m = up * smoothstep( 0.36, 0.78, n + ( 0.5 - mlHeight ) * 0.9 + ( ero - 0.5 ) * 0.22 ) * mlTri.w;
  float n2 = mlN( mlWP.xz * 3.7, 64.0 );
  vec3 mossC = mix( vec3( 0.022, 0.04, 0.008 ), vec3( 0.075, 0.11, 0.022 ), n2 );
  mossC = mix( mossC * 0.7, mossC, smoothstep( 0.2, 0.8, m ) );                 // thin margins are darker, sparse
  diffuseColor.rgb = mix( diffuseColor.rgb, mossC, m * ( 0.75 + 0.25 * ero ) );
  roughnessFactor = mix( roughnessFactor, 0.92, m );
  normal = normalize( mix( normal, mlGN, m * 0.6 ) );
  mlGrowth = m;
}
`;

// roof-tile growth masks. Library roof_tile: ORM.b = growth potential (pans / under-laps / cover edges);
// other materials (applyWetness({ roofGrowth: true })): potential from the height map / a constant
const ROOF = /* glsl */`
{
#if defined( MLIB_ROOFPOT ) && defined( USE_ROUGHNESSMAP )
  float pot = texelRoughness.b;
#else
  float pot = clamp( 0.42 + 0.6 * ( 0.5 - mlHeight ), 0.0, 1.0 );
#endif
  vec3 n = mlWN;
  vec2 dn = normalize( n.xz + vec2( 1e-4 ) );                    // horizontal down-slope direction
  float tanS = length( n.xz ) / max( n.y, 0.2 );
  float north = smoothstep( 0.15, - 0.55, n.z );                 // north (-Z) slopes stay shaded and damp
  // eave & ridge proximity from the rain-occlusion height map
  float e1 = smoothstep( 0.35, 1.0, ( mlWP.y - 0.45 * tanS ) - mlRainOccHeight( mlWP.xz + dn * 0.45 ) );
  float e2 = smoothstep( 0.35, 1.0, ( mlWP.y - 1.1 * tanS ) - mlRainOccHeight( mlWP.xz + dn * 1.1 ) );
  float eave = e1 * 0.65 + e2 * 0.35;
  float ridge = smoothstep( 0.12, 0.4, mlRainOccHeight( mlWP.xz - dn * 0.7 ) - ( mlWP.y + 0.7 * tanS ) );
  float big = mlN( mlWP.xz * 0.23 + mlWP.y * 0.05, 16.0 ) * 0.6 + mlN( mlWP.xz * 0.61, 32.0 ) * 0.4;
  float mid = mlN( mlWP.xz * 1.7 + mlWP.y * 0.4, 64.0 );
  float fine = mlN( mlWP.xz * 6.3 + mlWP.y * 2.1, 64.0 );
  float site = 0.15 + 0.45 * north + 0.55 * eave + 0.4 * ridge;
  float moss = smoothstep( 0.5, 0.9, pot * site * 1.25 + ( big - 0.5 ) * 0.7 + ( mid - 0.5 ) * 0.25 + ( fine - 0.5 ) * 0.12 );
  vec3 mc = mix( vec3( 0.020, 0.032, 0.010 ), vec3( 0.068, 0.085, 0.026 ), smoothstep( 0.3, 0.8, mid * 0.6 + fine * 0.4 ) );
  mc = mix( mc, vec3( 0.075, 0.068, 0.04 ), smoothstep( 0.6, 0.9, big ) * 0.4 );       // some dried, brownish
  // crustose lichen: clustered colonies on exposed cover crests, not polka dots
  float colony = smoothstep( 0.55, 0.85, big * 0.55 + mid * 0.45 + 0.25 * ( 1.0 - north ) * ( 1.0 - pot ) - 0.15 * eave );
  float ros = smoothstep( 0.5, 0.75, mlN( mlWP.xz * 9.0 + 3.0, 64.0 ) * 0.6 + fine * 0.4 );
  float lich = colony * ros * ( 1.0 - pot * 0.6 ) * ( 1.0 - moss );
  vec3 lc = mix( vec3( 0.20, 0.205, 0.18 ), vec3( 0.24, 0.21, 0.14 ), step( 0.82, mlN( mlWP.xz * 3.1, 32.0 ) ) );
  diffuseColor.rgb = mix( diffuseColor.rgb, lc, lich * 0.45 );
  diffuseColor.rgb = mix( diffuseColor.rgb, mc, moss * 0.92 );
  // soot / water run-off: darker toward the eave on exposed courses
  diffuseColor.rgb *= 1.0 - 0.12 * eave * ( 1.0 - moss );
  mlGrowth = max( moss, lich * 0.5 );
  mlRoofMoss = moss;
}
`;

const ROOF_ROUGH = /* glsl */`
roughnessFactor = mix( roughnessFactor, 0.93, mlRoofMoss );
normal = normalize( mix( normal, mlGN, mlRoofMoss * 0.5 ) );
`;

const WET = /* glsl */`
{
  float mlVDist = length( vViewPosition );
  // r6: no occlusion taps at all while the garden is dry (uniform branch)
  float expo = mlWet.x >= 0.0 ? mlWet.x : ( mlWetness * mlWetGlobal < 0.002 ? 0.0 : mlExposure( mlWP, mlWN, mlVDist ) );
  float vertF = 1.0 - smoothstep( 0.35, 0.85, mlWN.y );
  // drizzle falls near-vertically: sides get wet from run-off and splash, less than tops
  float splash = 1.0 - smoothstep( 0.05, 0.7, mlWP.y - mlGroundY );
#ifdef MLIB_TRI
  float faceW = mix( 1.0, mix( 0.8, 1.0, splash ), vertF );                // rock faces: run-off keeps them wet
#else
  float faceW = mix( 1.0, mix( 0.5, 1.0, splash ), vertF );
#endif
  faceW *= mix( 0.3, 1.0, smoothstep( - 0.75, - 0.2, mlWN.y ) );          // undersides stay drier
  float wet = clamp( mlWetness * mlWetGlobal, 0.0, 1.0 ) * expo * faceW;
  if ( wet > 0.002 ) {
    float por = mlWet.y;
    vec3 aw = abs( mlWN ); aw /= ( aw.x + aw.y + aw.z );
    float fn = mlN( mlWP.zy * 0.29, 32.0 ) * aw.x + mlN( mlWP.xz * 0.29 + 0.21, 32.0 ) * aw.y + mlN( mlWP.xy * 0.29 + 0.43, 32.0 ) * aw.z;
    float fn2 = mlN( mlWP.zy * 1.13, 64.0 ) * aw.x + mlN( mlWP.xz * 1.13 + 0.7, 64.0 ) * aw.y + mlN( mlWP.xy * 1.13 + 0.1, 64.0 ) * aw.z;
    // r3 wet model (detail_ext #1: no more black glass). Per-stone variation: modules may set mlWetVar (0..1, e.g. a
    // hash of the slab id) before this block; otherwise slab-sized world patches.
    float wv = mlWetVar >= 0.0 ? mlWetVar : clamp( mlN( mlWP.xz * 1.1 + mlWP.y * 0.37, 16.0 ) * 0.75 + fn * 0.25, 0.0, 1.0 );
    float raining = smoothstep( 0.05, 0.5, mlRain );
    // drying ramp after the rain (uWetness 1 -> 0.74): crowns, well-drained stones and vertical faces dry first
    float dryAmt = 1.0 - smoothstep( 0.76, 0.97, mlWetness );
    // r5: flat-top masks first (the drying ramp uses them: dished centres / joints stay wet, crowns and arrises dry first)
    float flatTop = smoothstep( 0.8, 0.96, mlWN.y );
    float settle = smoothstep( 0.44, 0.72, mlN( mlWP.xz * 0.24 + 0.29, 16.0 ) * 0.62 + fn * 0.18 + ( 1.0 - wv ) * 0.2 );   // ~25 cm settled patches
    float joint = 0.0;
#ifdef MLIB_EDGE
    // dished centre of a tread / slab (away from every convex arris) and the wet line of a concave joint
    settle = max( settle, smoothstep( 0.05, 0.16, mlEdgeDX ) * smoothstep( 0.3, 0.7, mlN( mlWP.xz * 0.15 + 0.7, 32.0 ) * 0.5 + 0.5 * wv ) );
    joint = 1.0 - smoothstep( 0.004, 0.02, mlEdgeDK );
#endif
    float dryP = clamp( 0.55 * wv + mix( 1.1, 0.75, flatTop ) * ( mlHeight - 0.5 ) + 0.35 * ( fn2 - 0.5 ) + 0.3 * vertF + 0.15
                       + flatTop * mlWet2.x * ( 0.22 - 0.45 * settle - 0.4 * joint ), 0.0, 1.0 );
    float dried = dryAmt * smoothstep( 0.3, 0.85, dryP );
    float soak = smoothstep( 0.0, 0.75, wet ) * ( 1.0 - 0.75 * dried ) * ( 0.86 + 0.14 * ( 1.0 - wv ) );
    float gl = smoothstep( 0.05, 0.7, wet ) * ( 1.0 - 0.8 * dried );
    // standing film only in low relief / hollows of flat tops (height map), never a continuous sheet
    float flatF = smoothstep( 0.72, 0.97, mlWN.y );
    // (r3 W2: driven by the texture's own micro relief only: the old 10 cm world-noise term made stain blotches)
    float low = smoothstep( 0.42, 0.15, mlHeight + ( fn2 - 0.5 ) * 0.06 );
    float film = low * flatF * mix( 0.4, 0.85, raining ) * ( 1.0 - dried );
    // r5 (detail #3 / art #4-5): an exposed flat top in steady rain carries a thin water film. The r3 model kept every
    // top satin-damp (~0.4) with the same porous darkening as a riser: wet granite and paving read pale, dry and matte
    // in rain. Now (per material, mlWet2): tops soak fully, lose a little more albedo under the film, go to the top
    // roughness (granite 0.25, bluestone 0.16, full Fresnel) and hold a near-mirror film in the hollows of the
    // tooling, in dished / settled centres away from every arris and in the joints. Drying (rain 0) keeps the r3 ramp.
    // r6 (a5-art#2): the standing film needs active rain - on exposed tops it drains / evaporates within minutes once the
    // rain stops (0.62 -> 0.3 at rain 0); the soaked-damp darkening stays with the r3 drying ramp (soak below)
    float topK = mlWet2.x * flatTop * smoothstep( 0.35, 0.85, wet ) * mix( 0.3, 1.0, raining ) * ( 1.0 - 0.85 * dried );
    film = max( film, topK * clamp( 0.75 * settle + 0.6 * low + 0.6 * joint, 0.0, 1.0 ) * ( 1.0 - mlGrowth ) );
    soak = max( soak, topK );
    vec3 c = diffuseColor.rgb;
    float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
    c = max( mix( vec3( l ), c, 1.0 + 0.25 * soak * por ), 0.0 );
    // porous darkening capped at ~45 % (dark-damp stone, not obsidian)
    c *= 1.0 - 0.63 * soak * pow( por, 0.8 ) * ( 1.0 - 0.6 * mlGrowth );   // r3b: 0.55 -> 0.63 (wet granite read pale in rain; still satin, never black glass)
    // r5: the film traps diffuse light (Lekner & Dorf): light stone loses more than the porous term gives; water collects in
    // the micro-relief pits and joints (darker)
    c *= 1.0 - mlWet2.y * topK * ( 0.55 + 0.45 * clamp( l * 2.5, 0.0, 1.0 ) ) - 0.14 * soak * ( low * flatF + joint ) * ( 1.0 - mlGrowth );
    diffuseColor.rgb = c;
    // wet but un-puddled: satin (~0.25-0.45 on stone); the material's low wet roughness only in film / hollows
    float rDamp = max( mlWet.w + 0.2, 0.26 ) + 0.08 * ( wv - 0.5 );
    float damp = min( roughnessFactor, mix( roughnessFactor, rDamp, 0.8 ) );
    damp = mix( damp, min( damp, mlWet2.z + 0.06 * ( wv - 0.5 ) ), topK );             // r5: exposed tops in rain
    float wetR = mix( damp, min( mlWet.w, mlWet2.w ), film * ( 1.0 - mlGrowth ) );
    roughnessFactor = mix( roughnessFactor, min( roughnessFactor, wetR ), gl );
#if defined( MLIB_DEBUG ) && MLIB_DEBUG == 1
    mlDbg = vec3( wet, film, roughnessFactor );
#elif defined( MLIB_DEBUG ) && MLIB_DEBUG >= 4 && MLIB_DEBUG <= 6
    // r6: grey-scale debug views ?matdebug=4 rain-film top weight topK, 5 soak, 6 film
    mlDbg = vec3( MLIB_DEBUG == 4 ? topK : ( MLIB_DEBUG == 5 ? soak : film ) ) * 0.25;
#endif
    normal = normalize( mix( normal, mlGN, gl * film * ( 0.5 + 0.4 * topK ) * ( 1.0 - mlGrowth ) ) );
    mlFilm = gl * film * topK;
    // r5: rain rings in the film (active rain only, near the camera: they alias beyond ~6 m)
    float rf = film * topK * raining * ( 1.0 - smoothstep( 4.0, 7.0, length( vViewPosition ) ) );
    if ( rf > 0.05 ) {
      vec2 rg = mlRipples( mlWP.xz, mlTime, 0.05 + 0.6 * mlRain ) * 0.07 * rf;
      normal = normalize( normal + mat3( viewMatrix ) * vec3( - rg.x, 0.0, - rg.y ) );
    }
    // thin water-film runnels on vertical faces (subtle, slowly sliding)
    if ( vertF > 0.4 && !( mlLodDist > 0.5 && mlVDist > mlLodDist ) ) {
      vec2 tg = normalize( vec2( - mlWN.z, mlWN.x ) + vec2( 1e-4, 0.0 ) );
      float hc = dot( mlWP.xz, tg );
      float r1 = mlN( vec2( hc * 3.1, mlWP.y * 0.09 + mlTime * 0.01 ), 64.0 );
      float r2 = mlN( vec2( hc * 0.7, mlWP.y * 0.05 ), 16.0 );
      float runnel = smoothstep( 0.68, 0.9, r1 ) * smoothstep( 0.35, 0.7, r2 ) * smoothstep( 0.4, 0.8, vertF ) * gl * mix( 0.4, 1.0, raining );
      roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.16 ), runnel * 0.7 );
      diffuseColor.rgb *= 1.0 - 0.1 * runnel * por;
    }
#ifdef MLIB_PUDDLES
    float flatUp = smoothstep( 0.94, 0.985, mlWN.y );
    if ( flatUp > 0.001 ) {
      vec2 pq = mlWP.xz;
      float pn = mlN( mat2( 0.8, 0.6, - 0.6, 0.8 ) * pq * 0.061 + 0.13, 16.0 ) * 0.58
               + mlN( mat2( 0.28, - 0.96, 0.96, 0.28 ) * pq * 0.19 + 0.41, 32.0 ) * 0.3
               + mlN( mat2( - 0.5, 0.87, - 0.87, - 0.5 ) * pq * 0.5, 64.0 ) * 0.12;
      float ero = mlN( pq * 2.3, 64.0 ) * 0.55 + mlN( pq * 6.7 + 0.3, 64.0 ) * 0.3 + mlN( pq * 17.0, 64.0 ) * 0.15;
      float lvl = mlWet.z * smoothstep( 0.35, 1.0, wet ) * ( 1.0 - 0.3 * dryAmt );
      // r3: the damp halo follows the smooth puddle field only (no micro-relief streaks / stain blotches); the
      // standing-water core fills the hollows of the height map
      float depthB = ( pn - 0.64 ) * 1.7 + lvl * 0.16 + ( ero - 0.5 ) * 0.06 - mlGrowth * 0.2;
      float depth = depthB + ( 0.5 - mlHeight ) * 0.5 + ( ero - 0.5 ) * 0.06;
      float pud = smoothstep( 0.0, 0.11, depth ) * flatUp;
      float halo = smoothstep( - 0.12, 0.04, depthB ) * flatUp;
      diffuseColor.rgb *= mix( 1.0, 0.9, halo * por );
      roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.2 ), halo * 0.5 );
      if ( pud > 0.001 ) {
        vec2 rg = ( mlLodDist > 0.5 && mlVDist > mlLodDist ) ? vec2( 0.0 ) : mlRipples( mlWP.xz, mlTime, 0.08 + 0.92 * mlRain ) * 0.14;
        vec3 pW = normalize( vec3( - rg.x, 1.0, - rg.y ) );
        normal = normalize( mix( normal, normalize( mat3( viewMatrix ) * pW ), pud ) );
        roughnessFactor = mix( roughnessFactor, 0.03 + 0.03 * mlRain, pud );
        diffuseColor.rgb *= mix( 1.0, 0.62, pud );
        mlPud = pud; mlRip = rg;
      }
    }
#endif
  }
}
`;

// Sky visibility (inserted right before lights_fragment_end): scales the sky IBL irradiance and radiance.
const SKYVIS = /* glsl */`
{
  vec3 mlNw = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
#ifdef MLIB_SKYVOL
  vec4 mlSH = mlSkySH( mlWP + mlWN * 0.3 );
  float dv = mlSkyDiff( mlSH, mlNw );
  float dvUp = mlSkyDiff( mlSH, vec3( 0.0, 1.0, 0.0 ) );
  // upper hemisphere: visible sky; lower hemisphere: the ground / floor below is only as bright as the sky it sees
  float dvis = mix( mlSkyCfg.x + ( 1.0 - mlSkyCfg.x ) * dvUp, mlSkyCfg.x + ( 1.0 - mlSkyCfg.x ) * dv, smoothstep( - 0.65, 0.35, mlNw.y ) );
  dvis = mix( dvis, clamp( dvis / mlSkyCfg.z, 0.25, mlSkyCfg.w ), mlSkyCfg.y );   // interior variants: core already scales env
  iblIrradiance *= dvis;
#ifdef MLIB_SSS
  mlBackVis = mlSkyCfg.x + ( 1.0 - mlSkyCfg.x ) * mlSkyDiff( mlSH, - mlNw );
  mlBackVis = mix( mlBackVis, clamp( mlBackVis / mlSkyCfg.z, 0.25, mlSkyCfg.w ), mlSkyCfg.y );
#endif
#ifdef MLIB_DEBUG
#if MLIB_DEBUG == 2
  mlDbg = vec3( dv, dvis, 0.0 );
#endif
#endif
#endif
  // reflections: march the reflected ray through the height map (sharp) x directional volume term (soft)
  vec3 mlRw = normalize( ( vec4( reflect( - geometryViewDir, normal ), 0.0 ) * viewMatrix ).xyz );
  vec3 mlP0 = mlWP + mlWN * 0.05;
  vec2 mlSide = normalize( vec2( - mlRw.z, mlRw.x ) + vec2( 1e-4, 0.0 ) ) * 0.3;
  float mlVis = 0.0;
  for ( int k = 0; k < 3; k ++ ) {
    float d = k == 0 ? 0.7 : ( k == 1 ? 1.6 : 2.8 );
    vec3 p = mlP0 + mlRw * d;
    mlVis += 1.0 - smoothstep( 0.05, 0.8, mlRainOccHeight( p.xz + mlSide ) - p.y );
    mlVis += 1.0 - smoothstep( 0.05, 0.8, mlRainOccHeight( p.xz - mlSide ) - p.y );
  }
  float sv = mix( 0.3, 1.0, mlVis / 6.0 );
#ifdef MLIB_SKYVOL
  sv *= mix( 1.0, 0.15 + 0.85 * mlSkyDir( mlSH, mlRw ), 0.6 );
#endif
  sv = mix( sv, clamp( sv / mlSkyCfg.z, 0.3, 1.0 ), mlSkyCfg.y );
  radiance *= sv;
#ifdef USE_CLEARCOAT
  clearcoatRadiance *= sv;
#endif
}
`;

// puddles mirror the ground planar reflection (water module) near the reflection plane
const PUDREFL = /* glsl */`
// @MLIB_PUDREFL r6: stable anchor - fx gi (core/fx/gi/patch.js) inserts its LATE radiance override right before this
// line (SKYVIS -> GI -> PUDREFL -> SSR). Keep this marker as the first line of the block when editing it.
#ifdef MLIB_PUDDLES
// r5: the rain film on flat tops (near the plane) mirrors it too, a little weaker (thin film, rain-broken)
if ( max( mlPud, mlFilm ) > 0.001 && mlReflValid > 0.5 ) {
  float nearP = 1.0 - smoothstep( 0.07, 0.15, abs( mlWP.y - mlReflY ) );
  if ( nearP > 0.001 ) {
    vec4 rc = mlReflMat * vec4( mlWP, 1.0 );
    vec2 ruv = rc.xy / rc.w + mlRip * 0.035;
    if ( rc.w > 0.0 && all( greaterThan( ruv, vec2( 0.002 ) ) ) && all( lessThan( ruv, vec2( 0.998 ) ) ) ) {
      vec3 rr = texture2D( mlReflMap, ruv ).rgb;
      radiance = mix( radiance, rr, max( mlPud, 0.7 * mlFilm ) * nearP );
    } else {
      // r5: outside the rendered planar window: leave the puddle to fx ssr (its resolve skips puddles only while mlPud
      // says the planar reflection serves them) instead of mirroring the dark env (black puddles at night)
      mlPud = 0.0;
    }
  }
}
#endif
`;

const ORM_AO = /* glsl */`
#ifdef USE_ROUGHNESSMAP
{
  float mlAO = texelRoughness.r;
  reflectedLight.indirectDiffuse *= mlAO;
  float mlNV = saturate( dot( geometryNormal, geometryViewDir ) );
  reflectedLight.indirectSpecular *= saturate( pow( mlNV + mlAO, exp2( - 16.0 * material.roughness - 1.0 ) ) - 1.0 + mlAO );
}
#endif
`;

const TRANSL = /* glsl */`
#if defined( USE_ROUGHNESSMAP )
totalEmissiveRadiance *= mix( 0.62, 1.3, texture2D( roughnessMap, vRoughnessMapUv ).a );
#endif
`;

function insertAfter(src, anchor, code) {
  const i = src.indexOf(anchor);
  if (i < 0) return null;
  return src.slice(0, i + anchor.length) + '\n' + code + src.slice(i + anchor.length);
}
function insertBefore(src, anchor, code) {
  const i = src.indexOf(anchor);
  if (i < 0) return null;
  return src.slice(0, i) + code + '\n' + src.slice(i);
}

// Texture-unit budget: three already binds ~8 samplers per lit fragment shader here (env map, sun shadow, up to 4
// static lamp cube shadows, 2 RectAreaLight LUTs) and WebGL guarantees 16. The library adds the rain-occlusion
// map and the sky-visibility volume (+ the ground reflection on puddle materials). A material that binds many
// map slots itself is "heavy": it keeps the reflected-ray sky visibility but skips the volume sampler.
const MAP_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'lightMap', 'bumpMap',
  'anisotropyMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap',
  'specularIntensityMap', 'specularColorMap', 'transmissionMap', 'thicknessMap', 'iridescenceMap', 'iridescenceThicknessMap'];
export function mapSlots(m) { let n = 0; for (const k of MAP_SLOTS) if (m && m[k]) n++; if (m && m.transmission > 0) n++; return n; }
export const heavyMaps = (m) => mapSlots(m) >= 6;

/**
 * r5 rain film on exposed flat tops (uniform values only, no program change). wet config fields (all optional):
 *   top (0..1 strength; default from wetRough: 1 for smooth-wetting stone / tile / timber, 0 for bark, moss, plaster,
 *   soil with wetRough >= 0.45), topDark (extra albedo loss under the film, default 0.14), topRough (roughness of an
 *   exposed tread / slab top in steady rain, default wetRough + 0.06 in 0.12..0.45), filmRough (standing film in
 *   hollows, dished tread centres and joints, default wetRough x 0.6 in 0.04..0.12).
 */
export function wetTopParams(w = {}) {
  const wr = w.wetRough ?? 0.2;
  const top = w.top ?? Math.min(1, Math.max(0, (0.45 - wr) / 0.15));
  return new THREE.Vector4(top, w.topDark ?? 0.14, w.topRough ?? Math.min(0.45, Math.max(0.12, wr + 0.06)), w.filmRough ?? Math.min(0.12, Math.max(0.04, wr * 0.6)));
}

/** Program-cache key: depends ONLY on shader structure (never on per-material values). */
export function cfgKey(cfg) {
  return 'ml2:' + [cfg.wet ? 'W' + (cfg.wet.puddles ? 'P' : '') : '',
    cfg.macro ? 'M' : '', cfg.tri ? 'T' : '', cfg.rockMoss ? 'R' : '', cfg.algae ? 'A' : '', cfg.toksvig ? 'K' : '',
    cfg.transl ? 'L' : '', cfg.heightTex ? 'H' : '', cfg.ormAO ? 'O' : '', cfg.ormMetal ? 'X' : '', cfg.skyVis ? 'S' : '', cfg.roof ? (cfg.roofPot ? 'F' : 'Fc') : '', cfg.gauze ? 'G' : '',
    cfg.detail ? 'D' : '', cfg.pom ? 'Q' : '', cfg.sss ? (cfg.sss.mode === 'volume' ? 'V' : 'T') : '', cfg.wear ? 'E' : '', cfg.aging ? 'Y' : '',
    cfg.edge ? 'B' : '', cfg.grime ? 'J' + (grimeHasLitter(cfg.grime) ? 'j' : '') : ''].join('');
}

/**
 * Build an onBeforeCompile function implementing cfg. `env` = ctx.env.uniforms, `shared` = library uniforms
 * (shared.sky = sky-visibility volume uniforms). Returns { obc, key, uniforms }.
 */
export function makePatch(cfg, env, shared) {
  const w = cfg.wet || {};
  const U = {
    mlWet: { value: new THREE.Vector4(w.exposure === 'auto' || w.exposure === undefined ? -1 : +w.exposure, w.porosity ?? 0.5, w.puddleAmount ?? (w.puddles ? 1 : 0), w.wetRough ?? 0.2) },
    mlWet2: { value: wetTopParams(w) },
    mlMacro: { value: new THREE.Vector4(...(cfg.macro || [0, 0, 0.05]), 0) },
    mlTri: { value: new THREE.Vector4(1, 1, 4, cfg.rockMoss ?? 0) },
    mlTriB: { value: new THREE.Vector4(cfg.tri?.topBias ?? 0, 0, 0, 0) },
    mlTriMap: { value: null }, mlTriNrm: { value: null }, mlTriOrm: { value: null },
  };
  if (cfg.tri) {
    U.mlTri.value.set(1 / cfg.tri.scale[0], 1 / cfg.tri.scale[1], cfg.tri.sharp ?? 4, cfg.rockMoss ?? 0);
    U.mlTriMap.value = cfg.tri.map; U.mlTriNrm.value = cfg.tri.normalMap; U.mlTriOrm.value = cfg.tri.orm;
  }
  const r3 = {};
  if (cfg.detail) Object.assign(r3, detailParams(cfg.detail));
  if (cfg.pom) Object.assign(r3, pomParams(cfg.pom));
  if (cfg.sss) Object.assign(r3, sssParams(cfg.sss));
  if (cfg.wear) Object.assign(r3, wearParams(cfg.wear));
  if (cfg.edge) Object.assign(r3, edgeParams(cfg.edge));
  if (cfg.grime) Object.assign(r3, grimeParams(cfg.grime));
  for (const k of Object.keys(r3)) U[k] = { value: r3[k] };
  const key = cfgKey(cfg) + (shared.fastWet ? 'f' : '');
  const defs = (shared.debug ? `#define MLIB_DEBUG ${shared.debug}
` : '') + [shared.fastWet && 'MLIB_FAST_WET', cfg.skyVis && 'MLIB_SKYVIS', cfg.wet && 'MLIB_WET', cfg.wet?.puddles && 'MLIB_PUDDLES', cfg.tri && 'MLIB_TRI',
    cfg.heightTex && 'MLIB_HEIGHT', cfg.roof && 'MLIB_ROOF', cfg.roof && cfg.roofPot && 'MLIB_ROOFPOT',
    cfg.detail && 'MLIB_DETAIL', cfg.wear && 'MLIB_WEAR', cfg.aging && 'MLIB_AGING', cfg.sss && ('MLIB_SSS ' + (cfg.sss.mode === 'volume' ? 2 : 1)),
    cfg.edge && 'MLIB_EDGE', cfg.grime && 'MLIB_GRIME', grimeHasLitter(cfg.grime) && 'MLIB_LITTER', cfg.ormAO && !cfg.tri && 'MLIB_ORM']
    .filter(Boolean).map((d) => `#define ${d}\n`).join('');

  function obc(shader) {
    const ud = this?.userData || {};
    const interior = ud.isInteriorVariant ? 1 : 0;
    Object.assign(shader.uniforms, U, {
      mlTime: env.uTime, mlWetness: env.uWetness, mlRain: env.uRain,
      uRainOccMap: env.uRainOccMap, uRainOccBounds: env.uRainOccBounds, uRainOccValid: env.uRainOccValid,
      mlWetGlobal: shared.wetGlobal,
      mlLodDist: shared.lodDist || { value: 0 },
      // per-material values (uniform objects per material, so clones / interior variants can differ)
      mlGroundY: { value: ud.groundY ?? 0 },
      mlWaterY: { value: shared.waterY ?? -0.55 },
      mlAlgae: { value: new THREE.Vector4(ud.algaeStrength ?? cfg.algae?.strength ?? 0, ud.algaeHeight ?? cfg.algae?.height ?? 0.6, cfg.algae?.efflo ?? 0, ud.streakTop ?? cfg.algae?.streakTop ?? 0) },
      mlSkyCfg: { value: new THREE.Vector4(ud.skyFloor ?? 0.1, interior, 0.3, 2.0) },
    });
    // r3 per-material overrides (clones / module materials): userData.pomScale, detailScale, sss {..}, wear {..}, wearPaths [..]
    const pomOn = !!(cfg.pom && !cfg.tri && this?.roughnessMap && (ud.pomScale ?? 1) > 0);
    if (cfg.aging) {
      const a = { ...cfg.aging, ...(ud.aging || {}) };
      shader.uniforms.mlAge = { value: new THREE.Vector4(a.soot ?? 0.5, a.sootTop ?? 4.2, a.skirting ?? 1, a.hands ?? 0.6) };
      shader.uniforms.mlFloorY = { value: ud.floorY ?? a.floorY ?? 0.45 };
    }
    const handsOn = !!(cfg.grime && ((ud.handZones && ud.handZones.length) || (typeof cfg.grime === 'object' && cfg.grime.handZones && cfg.grime.handZones.length)));
    const slabOn = !!ud.slabVar;
    if (slabOn) {
      const k = typeof ud.slabVar === 'number' ? ud.slabVar : 0.1;
      shader.uniforms.mlSlabK = { value: new THREE.Vector2(k, k * 0.8) };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float mlSlab;\nvarying float vMlSlab;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMlSlab = mlSlab;');
    }
    if (cfg.pom && ud.pomScale !== undefined) shader.uniforms.mlPom = { value: U.mlPom.value.clone().setX(U.mlPom.value.x * ud.pomScale) };
    if (cfg.detail && ud.detailScale !== undefined) { const d = U.mlDet.value.clone(); d.x *= ud.detailScale; d.y *= ud.detailScale; d.z *= ud.detailScale; shader.uniforms.mlDet = { value: d }; }
    if (cfg.sss && ud.sss) for (const [k, v] of Object.entries(sssParams({ ...cfg.sss, ...ud.sss }))) shader.uniforms[k] = { value: v };
    if (cfg.wear && (ud.wear || ud.wearPaths)) for (const [k, v] of Object.entries(wearParams({ ...cfg.wear, ...(ud.wear || {}) }, ud.wearPaths || null))) shader.uniforms[k] = { value: v };
    // round-4 de-perfection overrides: userData.edge {..}, userData.grime {..}, userData.handZones [..]
    if (cfg.edge && ud.edge) for (const [k, v] of Object.entries(edgeParams({ ...(typeof cfg.edge === 'object' ? cfg.edge : { preset: cfg.edge }), ...ud.edge }))) shader.uniforms[k] = { value: v };
    if (cfg.grime && (ud.grime || ud.handZones)) for (const [k, v] of Object.entries(grimeParams({ ...(typeof cfg.grime === 'object' ? cfg.grime : { preset: cfg.grime }), ...(ud.grime || {}) }, ud.handZones || null))) shader.uniforms[k] = { value: v };
    if (cfg.edge) {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 mlEdge;\nvarying vec4 vMlEdge;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMlEdge = mlEdge;');
    }
    const vol = cfg.skyVis && shared.sky && !heavyMaps(this);
    if (vol) Object.assign(shader.uniforms, shared.sky.uniforms);
    if (cfg.wet?.puddles) Object.assign(shader.uniforms, { mlReflMap: env.uGroundReflMap, mlReflMat: env.uGroundReflMatrix, mlReflY: env.uGroundReflY, mlReflValid: env.uGroundReflValid });
    let fs = shader.fragmentShader;
    fs = insertAfter(fs, '#include <common>', defs + (vol ? '#define MLIB_SKYVOL\n' : '') + (pomOn ? '#define MLIB_POM\n' : '') + (slabOn ? '#define MLIB_SLAB\n' : '') + (handsOn ? '#define MLIB_HANDS\n' : '') + PARS + R3_PARS + DEPERF_PARS) ?? fs;
    // r3: globals / functions that sample roughnessMap or override RE_Direct, right before main()
    { const mi = fs.lastIndexOf('void main()'); if (mi >= 0) fs = fs.slice(0, mi) + R3_PRE_MAIN + '\n' + fs.slice(mi); }
    // world-space reconstruction early in main() (+ parallax occlusion, which shifts the UVs of every later map read)
    let r = insertAfter(fs, '#include <logdepthbuf_fragment>', WORLD + POM_MAIN);
    if (!r) r = insertBefore(fs, '#include <normal_fragment_begin>', WORLD + POM_MAIN);
    fs = r ?? fs;
    if (pomOn) fs = insertAfter(fs, '#include <normal_fragment_begin>', POM_NORMAL) ?? fs;
    if (cfg.tri) fs = fs.replace('#include <map_fragment>', TRI_MAP);
    let after = '';
    if (cfg.macro) after += MACRO;
    if (slabOn) after += SLAB;              // after MACRO (which assigns mlMacroR)
    if (cfg.aging) after += AGING;
    if (cfg.algae) after += ALGAE;
    if (after) fs = insertAfter(fs, '#include <color_fragment>', after) ?? fs;
    if (cfg.tri) {
      fs = fs.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * mlTO.g;');
      fs = fs.replace('#include <normal_fragment_maps>', TRI_NORMAL);
      fs = insertBefore(fs, '#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= mlTO.r; reflectedLight.indirectSpecular *= mix( 1.0, mlTO.r, 0.6 );') ?? fs;
    } else if (cfg.heightTex) {
      fs = insertAfter(fs, '#include <roughnessmap_fragment>', '#ifdef USE_ROUGHNESSMAP\nmlHeight = texelRoughness.a;\n#endif') ?? fs;
    }
    if (cfg.roof && !cfg.tri) fs = insertAfter(fs, '#include <roughnessmap_fragment>', 'float mlRoofMoss = 0.0;\n' + ROOF) ?? fs;
    if (cfg.sss && !cfg.tri) fs = insertAfter(fs, '#include <roughnessmap_fragment>', SSS_T) ?? fs;
    if (cfg.gauze) fs = insertAfter(fs, '#include <alphamap_fragment>', GAUZE) ?? fs;
    let post = '';
    if (cfg.toksvig && !cfg.tri) post += TOKSVIG;
    post += 'roughnessFactor = clamp( roughnessFactor * mlMacroR, 0.0, 1.0 );\n';
    if (cfg.roof && !cfg.tri) post += ROOF_ROUGH;
    if (cfg.rockMoss && cfg.tri) post += ROCKMOSS;
    if (cfg.detail) post += DETAIL;
    if (cfg.wear) post += WEAR;
    if (cfg.edge) post += EDGE;
    if (cfg.grime) post += GRIME;
    if (cfg.wet) post += WET;
    const anchor = cfg.tri ? 'normal = normalize( mat3( viewMatrix ) * wn );\n}' : '#include <normal_fragment_maps>';
    fs = insertAfter(fs, anchor, post) ?? fs;
    if (cfg.transl) fs = insertAfter(fs, '#include <emissivemap_fragment>', TRANSL) ?? fs;
    let lights = '';
    if (cfg.skyVis) lights += SKYVIS;
    if (cfg.wet?.puddles) lights += PUDREFL;
    if (lights) fs = insertBefore(fs, '#include <lights_fragment_end>', lights) ?? fs;
    if (shared.debug) fs = insertBefore(fs, '#include <opaque_fragment>', 'outgoingLight = mlDbg;') ?? fs;
    if (cfg.ormAO && !cfg.tri) fs = insertBefore(fs, '#include <aomap_fragment>', ORM_AO) ?? fs;
    if (cfg.sss) fs = insertBefore(fs, '#include <aomap_fragment>', SSS_INDIRECT) ?? fs;
    if (cfg.ormMetal && !cfg.tri) fs = insertAfter(fs, '#include <metalnessmap_fragment>', '#ifdef USE_ROUGHNESSMAP\nmetalnessFactor *= texelRoughness.b;\n#endif') ?? fs;
    // final source is read by three after every chained patch ran: de-duplicate occlusion uniforms there
    let raw = fs;
    Object.defineProperty(shader, 'fragmentShader', { configurable: true, enumerable: true, get() { return occDedup(raw); }, set(v) { raw = v; } });
  }
  // per-material key: only adds the structural 'heavy' flag (which map slots are bound), like three's USE_* defines
  const keyFor = (m) => key + (cfg.skyVis && heavyMaps(m) ? 'h' : '') + (cfg.pom && !(m?.roughnessMap && (m.userData?.pomScale ?? 1) > 0) ? 'q' : '')
    + (m?.userData?.slabVar ? 'v' : '')
    + (cfg.grime && ((m?.userData?.handZones?.length) || (typeof cfg.grime === 'object' && cfg.grime.handZones?.length)) ? 'k' : '');
  return { obc, key, keyFor, uniforms: U };
}
