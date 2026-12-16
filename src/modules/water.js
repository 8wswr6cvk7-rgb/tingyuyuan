// 理水 — the pond: planar-reflective, rain-rippled, turbid jade water; koi; a few floating leaves.
// Also owns the GROUND planar reflection (plane y = 0) that the materials library samples in puddles.
//
//  * Surface: ShaderMaterial in the OPAQUE list (renderOrder 10, premultiplied custom blending,
//    no depth write) so it draws after every opaque object and before all transparent ones (rain,
//    mist): pond floor / lotus stems / koi show through near the banks, particles stay on top.
//  * Reflections (water/reflection.js): mirrored camera + oblique clip (no clip-plane program
//    variants), half-res MSAA mipmapped RTs, rendered from this module's per-frame update only when
//    the plane is really on screen (water/visibility.js: tight frustum tiles + ray-grid coverage with
//    BVH line-of-sight probes when the eye is under a roof). A shared scene catalog keeps interiors'
//    small props, groundcover/moss cards, particles, noReflect objects and sub-pixel details out.
//    With a still camera each reflection refreshes every 2nd frame (pond and ground alternate).
//  * Ripples: tileable rain-ring + wind-wave slope field (render-to-texture, mipmapped, with slope
//    variance so distant rain reads as a softened reflection), world-space impulse rings
//    (ctx.water.addRipple: eave/leaf drips from weather, koi), rain masked under roofs/bridges.
//  * Body: depth-baked absorption (WATER_Y - groundHeight), sky-lit in-scatter, Schlick F0 0.02.
//  * Pass order (opaque list): body (renderOrder 10, premultiplied over) -> koi (11) -> reflection
//    (12, additive), so fish are seen through the water body but never dim the surface reflection.
//  Published for puddles (ctx.env.uniforms): uGroundReflMap (half-float, mipmapped), uGroundReflMatrix
//    (world -> projective UV of the rendered window: uv = (M * vec4(wp, 1)).xy / w; outside [0,1] =
//    not rendered -> use the IBL), uGroundReflY (0.03 = paving-stone top, the puddle water level) and
//    uGroundReflValid (0/1, per frame: 0 indoors / looking up / no open wet ground on screen / eye
//    higher than 10 m). The map is swapped for a 1x1 black texture (Valid=0) while either reflection
//    itself renders, so puddles never sample the target being drawn.
//  Round 4 (de-perfection): a floating film / scum line with mm specks hugs every bank, rock base and solid piercing
//    the surface (contact field: field.js bakeContactField, + scene-depth contact), wider on the downwind shores;
//    slicks damp ripples in patches; ~800 floating leaves / petals / fine debris (water/leaves.js); the dark wet band on
//    the bank / rock / pier faces just above the water is a screen-space multiply decal (water/shoreband.js).
//    A/B: ?waterscum=0 ?waterslick=0 ?waterlitter=0 ?watershoreband=0 ?watercontact=0.
//  Ripple API: ctx.water.addRipple(x, z, strength) into a 96-slot ring (2.6 s life);
//    ctx.water.ripples = { capacity, life, suggestedRate } tells emitters how many rings/s fit.
//  Debug URL params: ?waterdebug=1 normals | 2 reflection | 3 depth | 4 roughness footprint,
//    ?waterripple=x,z[,strength] periodic test drips, ?waterstats=1 log pass costs,
//    ?nopondrefl=1 / ?nogroundrefl=1 disable a reflection, ?waterthrottle=0 render every frame.
import * as THREE from 'three';
import { RAIN_OCC_GLSL } from '../core/rainocc.js';
import { pointInPolygon } from '../core/util.js';
import { bakePondField, bakeContactField } from './water/field.js';
import { createRippleField, createImpulses } from './water/ripples.js';
import { createCatalog, createPlanarReflector } from './water/reflection.js';
import { createPondTiles, planeCoverage } from './water/visibility.js';
import { createKoi } from './water/koi.js';
import { createLeaves } from './water/leaves.js';
import { createShoreBand } from './water/shoreband.js';

export const meta = { name: 'water', label: '理水', order: 20 };

// furnishings of the side rooms (书房/卧房) sit behind paper-covered lattice windows and solid walls:
// a reflection can never show them, so they are skipped (only the 堂屋 is seen through the open doors)
const SIDE_ROOMS = ['interior_rooms'];
// NDC margins around the visible plane region: ripple-perturbed lookups reach a little outside it
const PAD_POND = 0.22, PAD_GROUND = 0.14;
const GROUND_MAX_H = 10.0;
// r5 (art#5, ULTRA): the ground mirror RT was half the drawing buffer; at grazing eye heights the lit 槅扇 lattice
// in the forecourt puddles needs ~0.75 for its 2-3 cm bars to stay crisp (fill cost only; calls / tris unchanged)
const GROUND_SCALE = 0.75;   // eye height above the puddle plane beyond which the ground pass is skipped
const N_IMP = 96;          // live ripple rings (2.6 s each): ~37 drips/s sustained before eviction
const IMP_LIFE = 2.6;

const WATER_VS = /* glsl */`
varying vec3 vWorld;
varying vec4 vScr; varying float vVZ; varying float vPk;
#include <common>
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4( position, 1.0 );
  vWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  vScr = gl_Position; vVZ = - mvPosition.z; vPk = projectionMatrix[ 1 ][ 1 ];
  #include <fog_vertex>
}`;

const WATER_FS = /* glsl */`
#include <common>
#include <packing>
#include <fog_pars_fragment>
${RAIN_OCC_GLSL}
uniform sampler2D tRefl; uniform mat4 uReflMatrix; uniform vec2 uReflPix; uniform vec2 uReflSize; uniform float uReflValid;
uniform sampler2D tSlope; uniform sampler2D tVar; uniform float uTile, uTileRes;
uniform sampler2D tField; uniform vec4 uFieldBounds;
uniform sampler2D tNoise;
uniform vec4 uImp[ ${N_IMP} ]; uniform int uImpCount;
uniform float uTime, uRain, uDay, uNight, uWaterY;
uniform vec4 uWind;
uniform vec3 uSkyZenith, uSkyHorizon;
uniform vec3 uSigma, uAlbedo;
uniform float uRainAmp, uWindAmp, uReflDist, uRoughK, uDebug;
uniform sampler2D uSceneDepth; uniform vec2 uCameraNearFar; uniform float uDepthOK; uniform vec4 uMainCam;
uniform float uScum, uSlick, uFilmLight;
uniform sampler2D tContact; uniform float uContactOK; uniform vec2 uContactTexel;
varying vec3 vWorld;
varying vec4 vScr; varying float vVZ; varying float vPk;

float wHash( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
vec2 rot2( vec2 v, float c, float s ) { return vec2( c * v.x - s * v.y, s * v.x + c * v.y ); }

// ---- round 4: the pond is not clinically clean. A thin floating film (pollen, dust, broken leaf litter, fine
// rain bubbles) collects against everything that meets the water: the real waterline of the banks (field A) and
// any solid piercing the surface (rocks, piers, revetment faces: the scene-depth path th is much shorter than the
// path to the floor). Wider and denser on the downwind shores, lacy further out, with mm-size specks.
// Returns the film albedo (rgb, linear) and its cover (a).
float contactDist( vec2 fuv, float fieldA ) { return uContactOK > 0.5 ? texture2D( tContact, fuv ).r : fieldA; }
vec4 scumFilm( vec3 wp, float wl, vec2 fuv, float th, float Lf, float fw ) {
  if ( uScum < 0.01 ) return vec4( 0.0 );        // (uniform branch; no early-out on varying data: implicit-lod fetches below)
  float cd = wl;
  if ( th >= 0.0 && th < 0.6 * Lf ) cd = min( cd, th );
  vec2 g = uContactOK > 0.5
    ? ( vec2( texture2D( tContact, fuv + vec2( uContactTexel.x, 0.0 ) ).r, texture2D( tContact, fuv + vec2( 0.0, uContactTexel.y ) ).r ) - wl ) * ( 0.1 / ( uContactTexel.x * uFieldBounds.z ) )
    : vec2( texture2D( tField, fuv + vec2( 0.1 / uFieldBounds.z, 0.0 ) ).a, texture2D( tField, fuv + vec2( 0.0, 0.1 / uFieldBounds.w ) ).a ) - wl;
  vec2 wdir = uWind.xy / max( length( uWind.xy ), 1e-3 );
  float down = mix( 0.4, clamp( - dot( g / max( length( g ), 1e-4 ), wdir ) * 1.2, 0.0, 1.0 ), smoothstep( 0.02, 0.06, length( g ) ) );
  float nLow = texture2D( tNoise, wp.xz * 0.11 + 0.37 ).r;
  float nMid = texture2D( tNoise, wp.xz * 0.23 ).b;
  float nFine = texture2D( tNoise, wp.xz * 0.35 + vec2( 0.11, 0.53 ) ).a;
  float w0 = ( 0.03 + 0.06 * down ) * ( 0.5 + 1.0 * nLow ) * ( 0.55 + 0.9 * nMid );
  // film: dense at the contact, breaking into lace and islands further out
  float x = cd / max( w0, 1e-3 );
  float lace = nFine * 0.75 + nMid * 0.35;
  float film = ( 1.0 - smoothstep( 0.3, 1.0, x ) ) * smoothstep( 0.42, 0.72, lace + 0.25 * ( 1.0 - x ) );
  film = max( film, ( 1.0 - smoothstep( 1.0, 2.6, x ) ) * smoothstep( 0.66, 0.80, lace ) * 0.6 );   // drifting islands
  film = max( film, ( 1.0 - smoothstep( 0.0, 0.35, x ) ) * smoothstep( 0.38, 0.52, lace + 0.1 ) * 0.7 );   // the contact line, broken
  // granular texture (cm grain): a film of particles, not paint
  float grain = texture2D( tNoise, wp.xz * 1.7 + vec2( 0.31, 0.77 ) ).a * 0.6 + texture2D( tNoise, wp.xz * 4.1 ).a * 0.4;
  film *= ( 0.35 + 0.35 * nMid ) * ( 0.45 + 0.75 * grain );
  // specks: seed coats, pollen clumps, soot, tiny bubbles (pale). Two jittered layers (0.9 cm and 2.3 cm cells, the
  // second rotated) so they never line up on a grid; sub-pixel specks fade to their area instead of aliasing
  float pNear = 1.0 - smoothstep( 0.6, 3.0, x ), pFar = 1.0 - smoothstep( 0.2, 0.7, wl );
  float speck = 0.0, h2 = 0.0;
  for ( int L = 0; L < 2; L ++ ) {
    float cs = L == 0 ? 0.009 : 0.023;
    vec2 pp = L == 0 ? wp.xz : rot2( wp.xz, 0.8, 0.6 ) + 3.7;
    vec2 q = pp / cs, ci = floor( q );
    float h = wHash( ci + float( L ) * 41.0 ), hb = wHash( ci + 17.3 + float( L ) * 7.0 ), hc = wHash( ci.yx + 5.1 );
    float pS = ( L == 0 ? 0.16 * pNear + 0.012 * pFar : 0.10 * pNear + 0.02 * pFar ) * ( 0.4 + 1.2 * nMid );
    float r = L == 0 ? 0.0005 + 0.0011 * hb * hb : 0.0009 + 0.0022 * hb * hb * hb;
    float re = max( r, 0.6 * fw );
    vec2 o = ( fract( q ) - 0.5 - 0.8 * ( vec2( hb, hc ) - 0.5 ) ) * cs;
    o *= vec2( 1.0, 1.0 + 0.8 * hc );                                       // slightly elongated grains
    float sp = step( h, pS ) * ( 1.0 - smoothstep( re * 0.6, re, length( o ) ) ) * ( r * r ) / ( re * re );
    if ( sp > speck ) { speck = sp; h2 = hc; }
  }
  vec3 filmAlb = mix( vec3( 0.14, 0.13, 0.10 ), vec3( 0.06, 0.052, 0.034 ), smoothstep( 0.3, 0.75, nMid * 0.7 + nFine * 0.45 ) );
  vec3 speckAlb = h2 < 0.22 ? vec3( 0.24, 0.23, 0.20 ) : h2 < 0.6 ? vec3( 0.045, 0.035, 0.022 ) : vec3( 0.09, 0.07, 0.04 );
  float cov = max( film, speck );
  vec3 alb = mix( filmAlb, speckAlb, speck / max( cov, 1e-3 ) );
  // at distance the lace and gaps fall below a pixel and would average into a continuous pale rim (reads as a halo):
  // fade the film toward a faint line once its width spans only a few pixels
  float far = 0.35 + 0.65 * smoothstep( 1.5, 7.0, w0 / fw );
  return vec4( alb, max( film * far, speck ) * uScum * ( 1.0 - smoothstep( 0.55, 0.7, min( cd, wl ) ) ) );
}

// water path length (m) along the view ray down to the first opaque surface behind the water (current-frame
// prepass depth; the water itself is not in it). Exact at revetment walls, piers, rocks standing in the
// water and shallow banks, which the 10 cm depth field cannot resolve. -1 = not available (other cameras:
// GI / reflection probes render this material too, but the depth belongs to the main camera only).
float sceneThick( float dist ) {
  if ( uDepthOK < 0.5 || distance( cameraPosition, uMainCam.xyz ) > 0.3 || abs( vPk - uMainCam.w ) > 0.02 * uMainCam.w ) return - 1.0;
  vec2 suv = vScr.xy / vScr.w * 0.5 + 0.5;
  float zb = texture2D( uSceneDepth, suv ).x;
  if ( zb >= 0.99999 ) return 1e4;
  float vz = - perspectiveDepthToViewZ( zb, uCameraNearFar.x, uCameraNearFar.y );
  return ( vz - vVZ ) * dist / max( vVZ, 1e-3 );
}


#ifdef WATER_REFL
// world-space impulse rings (drips, koi gulps): expanding capillary wave packets, ${IMP_LIFE} s life.
// The CPU packs only the live rings to the front of uImp.
vec2 impulseSlope( vec2 p ) {
  vec2 sl = vec2( 0.0 );
  for ( int i = 0; i < ${N_IMP}; i ++ ) {
    if ( i >= uImpCount ) break;
    vec4 im = uImp[ i ];
    float age = uTime - im.z;
    if ( age < 0.0 || age > ${IMP_LIFE.toFixed(2)} ) continue;
    vec2 d = p - im.xy;
    float r = length( d ) + 1e-4;
    float st = im.w;
    float R = ( 0.20 + 0.10 * st ) * age;
    float lam0 = 0.018 + 0.022 * st;
    if ( r > R + 3.0 * lam0 + 0.03 ) continue;
    float a = age / ${IMP_LIFE.toFixed(2)};
    float lam = lam0 * ( 1.0 + 1.4 * a );
    float k = 6.2831853 / lam;
    float x = r - R;
    // a dominant leading crest with two or three fading trailers (capillary drip rings)
    float w = x < 0.0 ? 2.0 * lam : 0.6 * lam;
    float sx = x / w;
    float env = exp( - sx * sx ) * ( x < 0.0 ? 0.75 + 0.25 * exp( 1.5 * x / lam ) : 1.0 );
    float A = ( 0.30 + 0.22 * min( st, 1.0 ) ) * smoothstep( 0.0, 0.05, age ) * pow( 1.0 - a, 1.8 ) / k;
    float dhdr = A * env * ( - 2.0 * sx / w * cos( k * x ) - k * sin( k * x ) );
    float rc = lam * 1.2;
    float ab = A * 2.0 * ( 1.0 - smoothstep( 0.0, 0.22, age ) );
    dhdr += ab * exp( - r * r / ( rc * rc ) ) * ( - 2.0 * r / ( rc * rc ) );
    sl += dhdr * d / r;
  }
  return sl;
}
// reflection when the planar pass was skipped (pond a sliver of the screen / hidden behind walls):
// overcast sky over the dark band of garden walls and trees, like the scene's IBL
vec3 fallbackRefl( vec3 R ) {
  float h = clamp( R.y, 0.0, 1.0 );
  vec3 sky = mix( uSkyHorizon, uSkyZenith, sqrt( h ) );
  return mix( uSkyHorizon * 0.09, sky, smoothstep( 0.10, 0.32, h ) );
}
#endif

void main() {
  vec3 wp = vec3( vWorld.x, uWaterY, vWorld.z );
  vec2 fuv = ( wp.xz - uFieldBounds.xy ) / uFieldBounds.zw;
  vec4 fld = texture2D( tField, fuv );
  float depth = fld.r;
  if ( depth < -0.02 ) discard;                      // under the bank
  vec3 toCam = cameraPosition - wp;
  float dist = length( toCam );
  vec3 V = toCam / dist;

  // ---- ripple field: two decorrelated samples of the tile (2nd: x1.25 larger, rotated 35 deg)
  const float C2 = 0.81965, S2 = 0.57287, K2 = 0.80, W2 = 1.0;
  vec2 uv1 = wp.xz / uTile;
  vec2 uv2 = rot2( wp.xz, C2, S2 ) * ( K2 / uTile ) + vec2( 0.37, 0.71 );
  vec4 sA = texture2D( tSlope, uv1 ), sB = texture2D( tSlope, uv2 );
  vec4 vA = texture2D( tVar, uv1 ), vB = texture2D( tVar, uv2 );
  float kb = K2 * W2;
  vec2 rB = rot2( sB.xy, C2, - S2 ) * kb;
  vec2 wB = rot2( sB.zw, C2, - S2 ) * kb;
  // residual (filtered-away) slope variance; only meaningful once the tile is minified (lod > 0),
  // and floored against half-float cancellation noise
  vec2 dx1 = dFdx( uv1 ) * uTileRes, dy1 = dFdy( uv1 ) * uTileRes;
  float fMax = max( length( dx1 ), length( dy1 ) ), fMin = min( length( dx1 ), length( dy1 ) );
  float lodT = log2( max( max( fMin, fMax / 8.0 ), 1e-4 ) );
  float resolved = smoothstep( 0.3, 2.0, lodT );
  float resolvedB = smoothstep( 0.3, 2.0, lodT + log2( K2 ) );
  float rVar = max( vA.x * 0.985 - dot( sA.xy, sA.xy ) - 2e-4, 0.0 ) * resolved + max( vB.x * 0.985 - dot( sB.xy, sB.xy ) - 2e-4, 0.0 ) * kb * kb * resolvedB;
  float wVar = max( vA.y * 0.985 - dot( sA.zw, sA.zw ) - 2e-4, 0.0 ) * resolved + max( vB.y * 0.985 - dot( sB.zw, sB.zw ) - 2e-4, 0.0 ) * kb * kb * resolvedB;

  // ---- masks: rain only where the sky is open; wind patches (cat's paws), calmer in the lee of banks
  // rain-occlusion cover, filtered over ~10 cm: the 3 cm height-map texels would otherwise print a
  // staircase along the diagonal edges of bridge slabs / pavilion floors in the reflection
  vec3 op = vec3( wp.x, uWaterY + 0.02, wp.z );
  float open = 0.2 * ( rainExposure( op, 0.3 ) + rainExposure( op + vec3( 0.06, 0.0, 0.025 ), 0.3 ) + rainExposure( op + vec3( - 0.025, 0.0, 0.06 ), 0.3 )
                     + rainExposure( op + vec3( - 0.06, 0.0, - 0.025 ), 0.3 ) + rainExposure( op + vec3( 0.025, 0.0, - 0.06 ), 0.3 ) );
  float shoreCalm = smoothstep( 0.0, 2.0, - fld.g );
  float n1 = texture2D( tNoise, wp.xz * 0.021 - uWind.xy * uTime * 0.010 ).r;
  float n2 = texture2D( tNoise, wp.xz * 0.047 + vec2( uWind.y, - uWind.x ) * uTime * 0.004 - uWind.xy * uTime * 0.016 ).g;
  float paw = smoothstep( 0.40, 0.80, n1 * 0.62 + n2 * 0.5 );
  // slicks (round 4): surface films (pollen, organics) damp the capillary waves, so long wind-aligned patches and the
  // lee of the shores stay glassier; the drizzle rings there are weaker and die sooner
  vec2 wd = uWind.xy / max( length( uWind.xy ), 1e-3 );
  vec2 sp = vec2( dot( wp.xz, wd ), dot( wp.xz, vec2( - wd.y, wd.x ) ) );
  float ns = texture2D( tNoise, vec2( sp.x * 0.018 - uTime * 0.0015, sp.y * 0.075 ) + 0.21 ).g;
  float cw = contactDist( fuv, fld.a );              // distance to the banks / rocks at the water level
  float slick = uSlick * ( smoothstep( 0.52, 0.72, ns ) * 0.55 + 0.45 * ( 1.0 - smoothstep( 0.1, 1.4, max( cw, 0.0 ) ) ) * ( 1.0 - shoreCalm * 0.5 ) );
  float windK = uWindAmp * uWind.z * ( 0.55 + 0.45 * uWind.w ) * ( 0.08 + 1.45 * paw ) * ( 0.3 + 0.7 * shoreCalm ) * ( 0.35 + 0.65 * open ) * ( 1.0 - 0.7 * slick );
  float rainK = uRainAmp * open * ( 1.0 - 0.45 * slick );
  vec2 slope = rainK * ( sA.xy + rB ) + windK * ( sA.zw + wB );
  #ifdef WATER_REFL
    slope += impulseSlope( wp.xz );
  #endif
  float var = rainK * rainK * rVar + windK * windK * wVar;

  vec3 N = normalize( vec3( - slope.x, 1.0, - slope.y ) );
  float NdV = clamp( dot( N, V ), 0.0, 1.0 );
  float F = 0.02 + 0.98 * pow( 1.0 - NdV, 5.0 );
  F *= 1.0 - clamp( var * 2.0, 0.0, 0.15 );          // rough-surface fresnel softening

  float e = smoothstep( -0.005, 0.05, depth );        // soft contact with the banks
  float fogF = 0.0;
  #ifdef USE_FOG
    fogF = heightFogAmount( vFogWorldPos );
  #endif
  // the true path to the first solid thing behind the surface (main camera only, else -1) and the floor path
  float th = sceneThick( dist );
  float cosT = sqrt( 1.0 - ( 1.0 - NdV * NdV ) / 1.7689 );
  float Lf = max( depth, 0.0 ) / max( cosT, 0.3 );
  vec4 sc = scumFilm( wp, cw, fuv, th, Lf, max( length( fwidth( vWorld.xz ) ), 1e-5 ) );
  float sCov = sc.a * smoothstep( -0.006, 0.006, depth + ( th >= 0.0 && th < 0.6 * Lf ? 1.0 : 0.0 ) ) * smoothstep( -0.012, 0.0, cw );

  #ifdef WATER_REFL
    // ---- planar reflection: perturbed reflected ray, projected into the mirrored camera
    vec3 R = reflect( - V, N );
    R.y = max( R.y, 0.012 ); R = normalize( R );
    float D = clamp( uReflDist * ( 0.7 + 0.025 * dist ), 3.0, 30.0 );
    vec4 rc = uReflMatrix * vec4( wp + R * D, 1.0 );
    vec2 ruv0 = rc.xy / max( rc.w, 1e-4 );
    vec2 ruv = clamp( ruv0, vec2( 0.001 ), vec2( 0.999 ) );
    // lookups leaving the rendered window (strong ripple tilts at its border) fade to the sky fallback
    vec2 eg = min( ruv0, 1.0 - ruv0 );
    float inWin = smoothstep( -0.002, 0.03, min( eg.x, eg.y ) );
    // unresolved micro-slopes spread the reflected rays: tilt along the plane of incidence moves the
    // reflected ray vertically by 2a, tilt across it only by 2a*sin(grazing) -> anisotropic footprint
    // (vertical streaks of lamps/windows on rain-roughened water) via hardware anisotropic filtering.
    float sigAxis = sqrt( 0.5 * var );
    float ang = uRoughK * 2.0 * sigAxis * D / ( dist + D );                         // radians
    float fv = min( ang / uReflPix.y, 160.0 );                                       // texels, vertical
    float fh = ang * max( V.y, 0.06 ) / uReflPix.x;                                  // texels, horizontal
    vec2 gx = vec2( max( fh, 0.75 ) / uReflSize.x, 0.0 ), gy = vec2( 0.0, max( fv, 0.75 ) / uReflSize.y );
    vec3 refl = fallbackRefl( R );
    if ( uReflValid > 0.5 ) refl = mix( textureGrad( tRefl, ruv, gx, gy ).rgb, refl, 0.5 * ( 1.0 - inWin ) );
    float lod = log2( max( fv, 1.0 ) );
    // under the pavilion floor / bridge deck the steep reflected rays see the unlit underside
    // (the reflection pass has no AO): darken them using the rain-occlusion cover above this point
    refl *= 1.0 - 0.7 * ( 1.0 - open ) * smoothstep( 0.12, 0.5, R.y );
    // pass 2 (additive, after the koi): surface reflection
    vec3 col = ( 1.0 - fogF ) * F * refl + fogF * fogColor * F;
    // the floating film is matte: it keeps only a faint wet sheen of the reflection
    gl_FragColor = vec4( col * e * ( 1.0 - 0.85 * sCov ), 0.0 );
    if ( uDebug > 0.5 ) {
      if ( uDebug < 1.5 ) gl_FragColor = vec4( N * 0.5 + 0.5, 0.0 );
      else if ( uDebug < 2.5 ) gl_FragColor = vec4( refl, 0.0 );
      else if ( uDebug < 3.5 ) gl_FragColor = vec4( vec3( depth ), 0.0 );
      else if ( uDebug < 4.5 ) gl_FragColor = vec4( vec3( lod / 6.0 ), 0.0 );
      else if ( uDebug < 5.5 ) gl_FragColor = vec4( sCov, sc.a, 0.0, 0.0 );                                   // 5: film cover
      else if ( uDebug < 6.5 ) gl_FragColor = vec4( th < 0.0 ? 1.0 : 0.0, clamp( th / 0.3, 0.0, 1.0 ), clamp( cw / 0.3, 0.0, 1.0 ), 0.0 );  // 6: scene path / waterline dist
      else gl_FragColor = vec4( vec3( slick ), 0.0 );                                                          // 7: slicks
    }
  #else
    // ---- pass 1 (premultiplied over): the turbid water body over the pond floor.
    // absorption along the refracted path to the floor, sky-lit turbid in-scatter
    float L = Lf;
    // the true path to the first solid thing behind the surface: submerged revetment faces, pier feet and rock
    // bases stay visible a little way down and fade into the murk (no clean CG line at the waterline)
    if ( th >= 0.0 ) L = min( L, th * mix( 0.75, 1.0, NdV ) );
    vec3 Tr = exp( - uSigma * L );
    float tr = dot( Tr, vec3( 0.3, 0.45, 0.25 ) );
    vec3 E = mix( uSkyHorizon, uSkyZenith, 0.55 ) * ( 0.45 + 0.55 * open );
    vec3 S = uAlbedo * E;
    vec3 col = ( 1.0 - fogF ) * ( 1.0 - F ) * ( 1.0 - Tr ) * S + fogF * fogColor * ( 1.0 - F ) * ( 1.0 - tr );
    // floating film over the water (premultiplied over-composite of film on top of the water body)
    vec3 sCol = ( 1.0 - fogF ) * sc.rgb * uFilmLight * mix( uSkyHorizon, uSkyZenith, 0.6 ) * ( 0.15 + 0.85 * open ) + fogF * fogColor;
    gl_FragColor = vec4( mix( col * e, sCol, sCov ), 1.0 - ( 1.0 - sCov ) * ( 1.0 - ( 1.0 - ( 1.0 - F ) * tr ) * e ) );
    if ( uDebug > 0.5 ) gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 );
  #endif
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function offsetPolygon(P, d) {
  const n = P.length, out = [];
  for (let i = 0; i < n; i++) {
    const a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n];
    let e1x = b[0] - a[0], e1z = b[1] - a[1], e2x = c[0] - b[0], e2z = c[1] - b[1];
    const l1 = Math.hypot(e1x, e1z) || 1, l2 = Math.hypot(e2x, e2z) || 1;
    e1x /= l1; e1z /= l1; e2x /= l2; e2z /= l2;
    let nx = -(e1z + e2z), nz = e1x + e2x;              // perpendicular of the averaged tangent
    const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
    if (pointInPolygon(b[0] + nx * 0.05, b[1] + nz * 0.05, P)) { nx = -nx; nz = -nz; }
    const cosHalf = Math.max(0.5, nx * -e1z + nz * e1x) || 1;
    const k = d / Math.max(0.5, Math.abs(cosHalf));
    out.push([b[0] + nx * k, b[1] + nz * k]);
  }
  return out;
}

export async function build(ctx, root) {
  const { layout, camera, renderer } = ctx;
  const WY = layout.WATER_Y;
  const U = ctx.env.uniforms;
  const P = ctx.params;
  // puddle water level: paving stones sit 2-5 cm proud of the y=0 datum (terrain), so the mirror (and its
  // clip plane) is put at their typical top; slab joints/edges below it are not reflected
  const GY = 0.03;
  // r5 (core 11.9): no synchronous stretch > ~200 ms: give the main thread back between the heavy build steps
  const Y = typeof ctx.yield === 'function' ? () => ctx.yield() : () => Promise.resolve();
  const tB = performance.now(), tSteps = {};
  const step = (k, t0) => { tSteps[k] = Math.round(performance.now() - t0); };

  // ---------------------------------------------------------------- public API (first!)
  const impulses = createImpulses(N_IMP, IMP_LIFE);
  let field = null;
  ctx.water = {
    level: WY,
    /** world-space ripple ring (strength ~0.2 tiny drip .. 1 big drip/fish splash) */
    addRipple(x, z, strength = 0.5) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;
      impulses.add(x, z, U.uTime.value, Math.max(0.05, Math.min(1.5, strength || 0.5)));
    },
    /** ring buffer capacity: callers may emit up to ~capacity/life rings per second in total */
    ripples: { capacity: N_IMP, life: IMP_LIFE, suggestedRate: Math.floor(N_IMP / IMP_LIFE * 0.75) },
    isWater(x, z) { return field ? field.depthAt(x, z) > 0.005 : layout.isInPond(x, z); },
    /** water depth (m) at x,z (0 on land) */
    depthAt(x, z) { return field ? Math.max(0, field.depthAt(x, z)) : 0; },
  };

  // ---------------------------------------------------------------- data
  let t0 = performance.now();
  field = bakePondField(THREE, layout, { res: 0.1, margin: 0.8 });
  step('field', t0); await Y(); t0 = performance.now();
  const ripple = createRippleField(ctx, { size: 1024 });
  const catalog = createCatalog(ctx);
  const OUTSIDE = { minX: layout.GARDEN.minX - 0.6, maxX: layout.GARDEN.maxX + 0.6, minZ: layout.GARDEN.minZ - 0.6, maxZ: layout.GARDEN.maxZ + 0.6, maxY: 12.0 };
  const pondLean = !!ctx.quality?.pondReflLean;
  const pondRefl = createPlanarReflector(ctx, catalog, {
    planeY: WY, scale: ctx.quality?.pondReflScale ?? 0.5, samples: ctx.quality?.pondReflSamples ?? 0, name: 'water.pondReflection', fogScale: 0.7,   // full res: no blocky mosaics at 1-6 m (r3)
    belowMargin: 0.08, interiorMinR: 2.0, minPixels: pondLean ? 5.5 : 2.5, instMaxR: pondLean ? 0.55 : 0.3, interiorSkipRoots: SIDE_ROOMS, lean: pondLean,
    // reflected rays that clear the 4 m garden walls run far above the low town roofs beyond them;
    // only tall borrowed landmarks (pagoda, big trees) can appear in the pond
    outside: OUTSIDE,
  });
  const groundRefl = createPlanarReflector(ctx, catalog, {
    planeY: GY, scale: ctx.quality?.groundReflScale || GROUND_SCALE, samples: ctx.quality?.pondReflSamples ?? 0, name: 'water.groundReflection', fogScale: 0.85,
    belowMargin: 0.3, interiorMinR: 2.0, minPixels: 4, instMaxR: 0.75, interiorSkipRoots: SIDE_ROOMS,
    // the borrowed town beyond the 4 m garden walls only shows in puddles at grazing angles: skip it
    // (tall landmarks -- pagoda, big trees -- stay)
    outside: OUTSIDE,
  });
  const tiles = createPondTiles(THREE, field, WY, 3.0);
  step('ripple+refl', t0); await Y(); t0 = performance.now();

  // turbid jade water of a Jiangnan garden pond (algae + silt + dissolved organics): extinction per metre
  // and single-scatter albedo (linear). Blue is absorbed as strongly as red (organics), so white koi
  // and pale stones fade to olive-jade with depth, not to swimming-pool teal.
  const sigma = new THREE.Vector3(2.9, 2.05, 3.2);
  const albedo = new THREE.Vector3(0.0095, 0.020, 0.0125);
  // optics for offline renderers (photo mode, CONTRACT 11.7): the same body colour / turbidity / ripples as the
  // real-time shader. attenuationColor / attenuationDistance map 1:1 onto MeshPhysicalMaterial (T = exp(-sigma d)).
  const AD = 0.5;
  ctx.water.optics = {
    ior: 1.333, surfaceRoughness: 0.03, waterY: WY,
    sigma: sigma.toArray(),                                   // extinction 1/m, linear RGB
    scatterAlbedo: albedo.toArray(),                          // single-scatter in-scatter albedo (linear RGB)
    attenuationDistance: AD,
    attenuationColor: [Math.exp(-sigma.x * AD), Math.exp(-sigma.y * AD), Math.exp(-sigma.z * AD)],
    /** ripple slope field (RGBA half-float, mipmapped, RepeatWrapping): .xy rain-ring slope, .zw wind slope (dh/dx, dh/dz);
     *  world uv = xz / tile; normal = normalize(-(rainAmp*xy + windAmp*zw), 1); impulse rings are analytic (not in it) */
    get ripple() { return { texture: ripple.slopeTex, tile: ripple.tile, rainAmp: uniforms.uRainAmp.value, windAmp: uniforms.uWindAmp.value * (U.uWind.value.z || 0),
      // r7 s3 W1 (photomode/water.js): the wave set + the live gust / wind direction and the cat's-paw / slick inputs
      waves: ripple.waves, windAmpBase: uniforms.uWindAmp.value, wind: U.uWind.value, time: U.uTime.value, slick: uniforms.uSlick.value,
      noise: ctx.noiseTexture, field, contact: uniforms.uContactOK.value > 0.5 ? uniforms.tContact.value : null }; },
    depthAt: (x, z) => Math.max(0, field.depthAt(x, z)),
    /** round 4: floating film at the banks (photo mode may reproduce it): contact distance (m, + over water) to the
     *  banks / rocks at the water level, film width ~3-9 cm (wider on downwind shores), film albedo (linear) pale..organic,
     *  dark wet band 8-20 cm above waterY on bank faces (albedo x ~0.52) */
    film: { contactAt: (x, z) => (ctx.water.contactAt ? ctx.water.contactAt(x, z) : field.waterlineAt(x, z)), width: [0.03, 0.09], albedo: [[0.14, 0.13, 0.10], [0.06, 0.052, 0.034]], wetBand: { height: [0.08, 0.2], albedoScale: 0.52 } },
  };

  // ---------------------------------------------------------------- surface
  const outline = offsetPolygon(layout.POND, 0.3);
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, -z)));
  const geo = new THREE.ShapeGeometry(shape, 1);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, WY, 0);
  geo.computeBoundingSphere(); geo.computeBoundingBox();

  const uniforms = THREE.UniformsUtils.clone(THREE.UniformsLib.fog);
  Object.assign(uniforms, {
    tRefl: { value: pondRefl.texture }, uReflMatrix: { value: pondRefl.texMatrix },
    uReflPix: { value: new THREE.Vector2(0.002, 0.002) }, uReflSize: { value: new THREE.Vector2(800, 450) }, uReflValid: { value: 0 },
    tSlope: { value: ripple.slopeTex }, tVar: { value: ripple.varTex }, uTile: { value: ripple.tile }, uTileRes: { value: ripple.size },
    tField: { value: field.texture }, uFieldBounds: { value: field.bounds },
    tNoise: { value: ctx.noiseTexture },
    uImp: { value: impulses.data }, uImpCount: impulses.count,
    uWaterY: { value: WY },
    uSigma: { value: sigma }, uAlbedo: { value: albedo },
    uRainAmp: { value: 1.0 }, uWindAmp: { value: 0.42 }, uReflDist: { value: 7.0 }, uRoughK: { value: 0.6 },
    uDebug: { value: parseFloat(P.get('waterdebug') || '0') || 0 },
    // shared env uniforms, by reference
    uTime: U.uTime, uRain: U.uRain, uDay: U.uDay, uNight: U.uNight, uWind: U.uWind,
    uSkyZenith: U.uSkyZenith, uSkyHorizon: U.uSkyHorizon,
    uRainOccMap: U.uRainOccMap, uRainOccBounds: U.uRainOccBounds, uRainOccValid: U.uRainOccValid,
    // current-frame scene depth (core prepass) for the true water path length; valid for the main camera only
    uSceneDepth: U.uSceneDepth || { value: null }, uCameraNearFar: U.uCameraNearFar || { value: new THREE.Vector2(0.05, 4000) },
    uDepthOK: { value: 0 }, uMainCam: { value: new THREE.Vector4(0, -1e5, 0, 1) },
    // round 4 de-perfection A/B: ?waterscum=0 (floating film + specks at the banks), ?waterslick=0 (ripple-damping films)
    uScum: { value: P.get('waterscum') === '0' ? 0 : 1 }, uFilmLight: { value: 1.8 }, uSlick: { value: P.get('waterslick') === '0' ? 0 : 1 },
    // contact field (banks + rocks at the water level), baked once the rain-occlusion map exists (see onUpdate)
    tContact: { value: null }, uContactOK: { value: 0 }, uContactTexel: { value: new THREE.Vector2(1, 1) },
  });
  const useSceneDepth = P.get('waterdepth') !== '0';

  // two passes sharing one geometry: body (premultiplied over) -> koi -> reflection (additive)
  const common = {
    uniforms, vertexShader: WATER_VS, fragmentShader: WATER_FS, fog: true,
    transparent: false, depthWrite: false, depthTest: true,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  };
  const matBody = new THREE.ShaderMaterial({ ...common, name: 'pond-water-body', blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
  const matRefl = new THREE.ShaderMaterial({ ...common, name: 'pond-water-reflection', defines: { WATER_REFL: 1 }, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
  const body = new THREE.Mesh(geo, matBody);
  body.name = 'pond-body';
  body.renderOrder = 10;
  const water = new THREE.Mesh(geo, matRefl);
  water.name = 'pond-surface';
  water.renderOrder = 12;
  for (const m of [body, water]) {
    ctx.tag(m, { noAO: true, noRainOcc: true, noCastShadow: true, noReceiveShadow: true, noReflect: true });
    root.add(m);
    catalog.addOwn(m);
  }

  // ---------------------------------------------------------------- life
  step('surface', t0); await Y(); t0 = performance.now();
  const koi = createKoi(ctx, root, { field, ripple, waterY: WY, sigma, addRipple: ctx.water.addRipple, reflection: catalog });
  step('koi', t0); await Y(); t0 = performance.now();
  const leaves = createLeaves(ctx, root, { field, waterY: WY, reflection: catalog, count: P.get('waterlitter') === '0' ? 11 : 110, stranded: P.get('waterlitter') === '0' ? 96 : 130, fine: P.get('waterlitter') === '0' ? 0 : 560, contactAt: () => ctx.water.contactAt });
  // (tree drips over the pond now come from the weather module's visible leaf drips via addRipple)
  // dark wet band on whatever meets the water (screen-space decal over the prepass depth; ?watershoreband=0 A/B)
  step('leaves', t0); await Y(); t0 = performance.now();
  const shore = createShoreBand(ctx, root, { field, waterY: WY, contactUniforms: uniforms, catalog });

  // ---------------------------------------------------------------- ground reflection publishing
  const dummy = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  dummy.needsUpdate = true;
  const pubGround = () => {
    if (U.uGroundReflMap) U.uGroundReflMap.value = groundRefl.texture;
    if (U.uGroundReflY) U.uGroundReflY.value = GY;
  };
  pubGround();
  let groundValid = 0;
  if (P.has('groundrefltest')) {   // DEBUG ONLY: a perfect mirror "puddle" sampling the published ground reflection
    const [tx, tz, ts] = (P.get('groundrefltest') || '-6,-5,3').split(',').map(Number);
    const tm = new THREE.ShaderMaterial({
      uniforms: { uGroundReflMap: U.uGroundReflMap, uGroundReflMatrix: U.uGroundReflMatrix, uGroundReflValid: U.uGroundReflValid },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: 'uniform sampler2D uGroundReflMap; uniform mat4 uGroundReflMatrix; uniform float uGroundReflValid; varying vec3 vW;\n' +
        'void main(){ vec4 c = uGroundReflMatrix * vec4(vW,1.0); vec3 r = texture2D(uGroundReflMap, c.xy / c.w).rgb;\n' +
        ' gl_FragColor = vec4(uGroundReflValid > 0.5 ? r * 0.9 : vec3(0.5, 0.0, 0.5), 1.0); }',
    });
    const tp = new THREE.Mesh(new THREE.PlaneGeometry(ts || 3, ts || 3).rotateX(-Math.PI / 2), tm);
    tp.position.set(tx, GY + 0.07, tz);
    ctx.tag(tp, { noAO: true, noRainOcc: true, noShadow: true, noReflect: true });
    root.add(tp);
  }
  // while rendering a reflection, puddles must not sample the ground RT (feedback loop / wrong camera)
  const swapGround = (on) => {
    if (!U.uGroundReflMap) return;
    U.uGroundReflMap.value = on ? dummy : groundRefl.texture;
    U.uGroundReflValid.value = on ? 0 : groundValid;
  };

  // ---------------------------------------------------------------- shader pre-compile
  // Once every module has built and the lamp shadow slots are final (report.lights is set right after
  // lights.finalize()), compile the whole scene with our reflection RT bound: render targets select
  // the linear / no-tone-mapping program variant -- the same keys the HDR composer pass uses -- so the
  // reflection passes (and the main pass) find their programs ready instead of compiling serially in
  // the first frames.
  const report = window.__report;
  let precompiled = false;
  const tryPrecompile = () => {
    if (precompiled || P.get('waterprecompile') === '0') return;
    if (!(report && report.lights)) { setTimeout(tryPrecompile, 25); return; }
    precompiled = true;
    const t0 = performance.now();
    try {
      catalog.scan();
      Promise.all([pondRefl.compile(camera), ripple.compile()]).then(() => {
        if (report?.modules) report.modules['water:precompile'] = { ms: Math.round(performance.now() - t0) };
      }).catch(() => {});
    } catch (e) { console.warn('[water] precompile failed', e); }
  };
  setTimeout(tryPrecompile, 0);

  // ---------------------------------------------------------------- per frame
  const slopeAt = () => [0, 0];
  const usePond = P.has('nopondrefl') ? false : (ctx.quality?.pondRefl ?? true), useGround = P.has('nogroundrefl') ? false : (ctx.quality?.groundRefl ?? false);
  const throttle = P.get('waterthrottle') !== '0';
  const G = layout.GARDEN;
  const camPos = new THREE.Vector3(), camQ = new THREE.Quaternion();
  const prevPos = new THREE.Vector3(1e9, 0, 0), prevQ = new THREE.Quaternion();     // last frame (stillness)
  const lastPos = new THREE.Vector3(1e9, 0, 0), lastQ = new THREE.Quaternion();     // last visibility estimate
  let stillFrames = 0, frameNo = 0, scanTimer = 0, scans = 0;
  // Refresh policy per reflection: re-render when the view turned/moved beyond what the narrowed window
  // margin and parallax tolerate, otherwise every 2nd frame (every 3rd when the eye is high above the
  // plane), pond and ground on alternate frames. Stale frames are sampled with the matrix they were
  // rendered with, so they stay registered on the plane.
  const camDir = new THREE.Vector3();
  const sched = (phase) => ({ valid: false, last: -100, dir: new THREE.Vector3(), pos: new THREE.Vector3(), phase });
  const sPond = sched(0), sGround = sched(1);
  const needRender = (st, height) => {
    if (!st.valid || !throttle) return true;
    const high = height > 8;      // model-view heights: soft, distant reflections tolerate a frame of lag
    const age = frameNo - st.last;
    const ang = THREE.MathUtils.radToDeg(Math.acos(Math.min(1, camDir.dot(st.dir))));
    const dp = camPos.distanceTo(st.pos);
    if (ctx.quality?.zeroLossOpt) {
      const baseEvery = ctx.quality.pondReflEvery ?? 3;
      const stillEvery = ctx.quality.pondReflStillEvery ?? 8;
      if (high ? (age >= 3 && (ang > 4.0 || dp > 0.04 * height)) : (age >= 2 && (ang > 1.8 || dp > 0.05))) return true;
      const maxAge = stillFrames > 4 ? stillEvery : (high ? Math.max(baseEvery, 4) : baseEvery);
      return age >= maxAge;
    }
    if (high ? (age >= 2 && (ang > 3.0 || dp > 0.03 * height)) : (ang > 1.2 || dp > 0.03)) return true;
    const maxAge = high ? 3 : 2;
    return age > maxAge || (age === maxAge && (maxAge === 3 || (frameNo & 1) === st.phase));
  };
  const markRendered = (st) => { st.valid = true; st.last = frameNo; st.dir.copy(camDir); st.pos.copy(camPos); };
  let pondValid = false, lastCovFrame = -100, sheltered = false;
  const pondCov = { cov: 0, x0: 1, x1: -1, y0: 1, y1: -1 }, groundCov = { cov: 0, x0: 1, x1: -1, y0: 1, y1: -1 };
  let lastFov = 0, lastAspect = 0;
  const decisions = { pondTiles: 0, pondCov: 0, groundCov: 0, sheltered: false, pondRendered: 0, groundRendered: 0, pondSkipped: 0, groundSkipped: 0 };
  const acceptWater = (x, z) => field.depthAt(x, z) > 0.0;
  const acceptGround = (x, z) => {
    if (x < G.minX || x > G.maxX || z < G.minZ || z > G.maxZ) return false;
    if (x > field.minX && x < field.maxX && z > field.minZ && z < field.maxZ && field.sdAt(x, z) < 0.25) return false;   // pond / bank
    const occ = ctx.rainOcc;
    return !occ || occ.heightAt(x, z) < GY + 0.4;       // open sky above: wet, puddled ground
  };
  const dbgRipple = P.has('waterripple') ? P.get('waterripple').split(',').map(Number) : null; let dbgAcc = 0.69;
  const dr = ctx.rand(4040);

  let contact = null, contactTries = 0;
  ctx.onUpdate((dt, t, env) => {
    frameNo++;
    // contact field (rocks + banks at the water level): needs the late-phase rocks-only rain-occlusion channel
    if (!contact && (ctx.rainOcc || ++contactTries > 900)) {
      contact = bakeContactField(THREE, field, ctx.rainOcc, WY, { res: 0.04 });
      uniforms.tContact.value = contact.texture; uniforms.uContactOK.value = P.get('watercontact') === '0' ? 0 : 1;
      uniforms.uContactTexel.value.set(1 / contact.nx, 1 / contact.nz);
      ctx.water.contactAt = contact.distAt;
      if (ctx.isShot || P.has('waterstats')) console.log(`[water] contact field ${contact.nx}x${contact.nz} (${contact.rockCells} rock cells, occ ${!!ctx.rainOcc}) ${contact.ms.toFixed(0)} ms`);
    }
    // catalog refresh: frequently while late modules finish, then rarely
    scanTimer -= dt;
    if (scanTimer <= 0) { catalog.scan(); scans++; scanTimer = scans < 6 ? 1.0 : 6.0; }
    pondRefl.resize(); groundRefl.resize();

    // camera motion (still camera -> reflections refresh every 2nd frame, alternating)
    camera.updateMatrixWorld();
    camPos.setFromMatrixPosition(camera.matrixWorld); camQ.setFromRotationMatrix(camera.matrixWorld);
    const moved = camPos.distanceToSquared(prevPos) > 1e-8 || Math.abs(camQ.dot(prevQ)) < 0.9999999 || camera.fov !== lastFov || camera.aspect !== lastAspect;
    const bigMove = camPos.distanceToSquared(lastPos) > 0.0025 || Math.abs(camQ.dot(lastQ)) < 0.99995 || camera.fov !== lastFov || camera.aspect !== lastAspect;
    if (moved) stillFrames = 0; else stillFrames++;
    prevPos.copy(camPos); prevQ.copy(camQ);
    camDir.set(0, 0, -1).applyQuaternion(camQ);
    // visibility estimates: on view changes, else every 12 frames; under a roof (BVH line-of-sight
    // probes) position-only changes are re-evaluated at most every 4th frame
    const rotBig = Math.abs(camQ.dot(lastQ)) < 0.9997;
    if (frameNo - lastCovFrame > 12 || (bigMove && (!sheltered || rotBig || frameNo - lastCovFrame >= 4))) {
      const tc0 = performance.now();
      const occ = ctx.rainOcc;
      sheltered = !!occ && occ.heightAt(camPos.x, camPos.z) > camPos.y + 0.15;
      decisions.pondTiles = tiles.count(camera);
      if (decisions.pondTiles > 0) planeCoverage(camera, WY, { accept: acceptWater, collision: ctx.collision, occlusion: sheltered, maxDist: 90, maxProbes: 24, out: pondCov });
      else pondCov.cov = 0;
      if (env.wetness > 0.25) planeCoverage(camera, GY, { accept: acceptGround, collision: ctx.collision, occlusion: sheltered, maxDist: 45, maxProbes: 24, out: groundCov });
      else groundCov.cov = 0;
      decisions.pondCov = +pondCov.cov.toFixed(3); decisions.groundCov = +groundCov.cov.toFixed(3); decisions.sheltered = sheltered;
      decisions.pondWin = [pondCov.x0, pondCov.x1, pondCov.y0, pondCov.y1].map((v) => +v.toFixed(2));
      decisions.groundWin = [groundCov.x0, groundCov.x1, groundCov.y0, groundCov.y1].map((v) => +v.toFixed(2));
      lastPos.copy(camPos); lastQ.copy(camQ); lastFov = camera.fov; lastAspect = camera.aspect;
      lastCovFrame = frameNo;
      decisions.covMs = +(performance.now() - tc0).toFixed(3);
    }
    const pondOnScreen = decisions.pondTiles > 0;
    uniforms.uDepthOK.value = useSceneDepth && U.uSceneDepth?.value ? 1 : 0;
    uniforms.uMainCam.value.set(camPos.x, camPos.y, camPos.z, camera.projectionMatrix.elements[5]);
    for (const m of [body, water, koi.mesh, leaves.mesh]) m.visible = pondOnScreen;
    shore.update(camera);

    // ---- pond reflection
    const wantPond = usePond && pondOnScreen && pondCov.cov >= 0.012;
    if (wantPond) {
      if (needRender(sPond, camPos.y - WY) && pondRefl.setup(camera, pondCov, PAD_POND)) {
        pondRefl.render(camera, { swap: swapGround });
        markRendered(sPond); decisions.pondRendered++;
      }
    } else { sPond.valid = false; if (pondOnScreen) decisions.pondSkipped++; }
    pondValid = sPond.valid;
    uniforms.uReflValid.value = pondValid ? 1 : 0;

    // ---- ground reflection (puddles)
    // from the model-view heights (> ~10 m) puddles are a few pixels across: they keep the sky/dark-band
    // IBL and the analytic lamp glints, the planar pass is saved for eye-level views
    const wantGround = useGround && groundCov.cov >= 0.02 && camPos.y - GY < GROUND_MAX_H && U.uGroundReflMap;
    if (wantGround) {
      if (needRender(sGround, camPos.y - GY) && groundRefl.setup(camera, groundCov, PAD_GROUND)) {
        groundRefl.render(camera, { swap: swapGround });
        U.uGroundReflMatrix.value.copy(groundRefl.texMatrix);
        markRendered(sGround); decisions.groundRendered++;
      }
    } else { sGround.valid = false; decisions.groundSkipped++; }
    groundValid = sGround.valid ? 1 : 0;
    if (U.uGroundReflValid) U.uGroundReflValid.value = groundValid;

    // ---- water life
    if (pondOnScreen || frameNo < 5) ripple.update();     // pond off-screen: skip the ripple pass
    impulses.pack(t);
    { // angular size of one reflection texel (the RT covers only the narrowed window)
      const w = pondRefl.window, tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / (camera.zoom || 1);
      uniforms.uReflPix.value.set(tanH * camera.aspect * (w.x1 - w.x0) / Math.max(1, pondRefl.rt.width), tanH * (w.y1 - w.y0) / Math.max(1, pondRefl.rt.height));
    }
    uniforms.uReflSize.value.set(pondRefl.rt.width, pondRefl.rt.height);
    koi.update(dt, t);
    leaves.update(dt, t, U.uWind.value, slopeAt);
    if (dbgRipple) { // DEBUG ONLY (?waterripple=x,z,strength): a drip every 0.7 s
      dbgAcc += dt; if (dbgAcc > 0.7) { dbgAcc = 0; ctx.water.addRipple(dbgRipple[0] + (dr() - 0.5) * 0.6, dbgRipple[1] + (dr() - 0.5) * 0.6, dbgRipple[2] ?? 0.5); }
    }

    if ((frameNo === 20 || frameNo === 60) && (ctx.isShot || P.has('waterstats'))) {
      const ps = pondRefl.stats, gs = groundRefl.stats;
      console.log(`[water] f${frameNo} pond refl: ${wantPond ? 'on' : 'off'} ${ps.calls} calls ${ps.triangles} tris (${ps.culledSmall} small culled, ${ps.ms.toFixed(2)} ms) | ground refl: ${wantGround ? 'on' : 'off'} ${gs.calls} calls ${gs.triangles} tris (${gs.culledSmall} small culled, ${gs.ms.toFixed(2)} ms) | cov pond ${decisions.pondCov} ground ${decisions.groundCov} sheltered ${sheltered} tiles ${decisions.pondTiles} rt ${pondRefl.rt.width}x${pondRefl.rt.height} imp ${impulses.count.value}`);
      if (report?.modules) {
        report.modules['water:reflectionPass'] = { on: !!wantPond, calls: wantPond ? ps.calls : 0, triangles: wantPond ? ps.triangles : 0, hidden: ps.hidden, culledSmall: ps.culledSmall, cpuMs: +ps.ms.toFixed(2) };
        report.modules['water:groundPass'] = { on: !!wantGround, calls: wantGround ? gs.calls : 0, triangles: wantGround ? gs.triangles : 0, hidden: gs.hidden, culledSmall: gs.culledSmall, cpuMs: +gs.ms.toFixed(2) };
        report.modules['water:decisions'] = { ...decisions, liveRipples: impulses.count.value };
      }
    }
  });

  window.__water = { pondRefl, groundRefl, catalog, tiles, ripple, field, koi, leaves, shore, uniforms, impulses, decisions, materials: [matBody, matRefl], get contact() { return contact; } };
  step('rest', t0);
  if (report?.modules) report.modules['water:build'] = { ms: Math.round(performance.now() - tB), steps: tSteps };
  void renderer;
}
