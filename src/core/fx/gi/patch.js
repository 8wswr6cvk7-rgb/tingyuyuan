// Material patch: replaces the sky-IBL diffuse term with probe irradiance (multi-bounce sky + sun/moon + lamps),
// tempers env reflections with GI-derived specular occlusion, applies box-projected local reflection probes
// inside the rooms, and keeps the engine's soft (partial) sun shadow only where the sky is actually open
// (indoors / under eaves the directional shadow becomes complete: GI supplies the fill there instead).
//
// Composition with the material library's sky-visibility patch (src/materials/patch.js): that patch scales
// iblIrradiance / radiance before lights_fragment_end; this patch runs after it (chained later) and, inside the
// GI volumes, overrides the term (the probes already contain sky occlusion + bounce) instead of multiplying twice.
// Interior variants: the probe irradiance is absolute (independent of envMapIntensity), so the engine's
// interior x0.2 on envMapIntensity does not scale bounce light down.
// Cost: one sampler (sampler2DArray giTex), 8 probes x 4 texel fetches per fragment (+8 in grid blend zones).
//
// Fix round (shots/_orch/briefs/fx_fix_gi.md):
//  * order: the LATE block is inserted BEFORE the material library's puddle mirror (PUDREFL), so the chain is
//    SKYVIS -> GI -> PUDREFL -> SSR and GI no longer overwrites the planar puddle reflection.
//  * screen inputs (gi/screen.js, one more sampler 'giScr', packed right after the prepass): GTAO of this frame,
//    prepass view distance (to match this fragment to its prepass surface) and the rain-occlusion cover height
//    above the surface. Used for:
//      - GTAO on the INDIRECT terms only (irradiance x ao, specular occlusion from ao). post.js 'material' AO
//        mode skips the stock GTAO multiply over the whole beauty (it darkened direct sun / lamp light too).
//      - the roof side test of the hall-grid probe gather (gi/glsl.js): no sky / sun leak through thin roof boards.
//      - giShadowI(): complete sun shadow under any cover (leak-free height map), no per-pixel switching on
//        the trilinear probe sky openness inside rooms (its iso-contours drew curved edges on walls).
//
// Fix round 2 (shots/_orch/briefs/fx_fix2_gi.md):
//  * outdoor AO on the sun's FILL part (giSunFill): the engine lights the open garden mostly through the sun with a
//    partial (overcast) shadow si: (1 - si) of it reaches every point whatever the shadow map says, i.e. skylight
//    in disguise, which the indirect-only material AO never touched (canopies / rock cavities / dusk mid-distance
//    went flat). getShadow() returns r = 1 - si + si vis; the loop now uses r' = (1 - si) ao + si vis, so only the
//    true directional part (si vis) stays un-occluded. Under any cover giShadowI() already makes si = 1 (complete
//    shadow, GI supplies the fill): there is no fill left to occlude, so interiors keep indirect-only AO and the
//    outdoor / indoor split follows the existing per-pixel cover rule continuously (no new edge at drip lines).
//    Every light term is occluded once: fill in the light loop, indirect in LATE, true sun / lamps never.
//  * sky-IBL irradiance fetched by material code AFTER the LATE block (tree leaves' ambient back translucency,
//    getIBLIrradiance( - N ) in their aomap block: raw sky, un-occluded, as large as a leaf's whole front indirect
//    diffuse) is redirected by a macro to the probe irradiance x the same multi-bounce AO (giIBLLate).
//  * translucent sheets (window paper, 纱槅 gauze, silk) read a copy of the probe atlas combined WITHOUT the
//    deep-interior assist (gi.js sheet layer; patch variant `sheet`): they are lit from both rooms and transmit,
//    so the x2 assist blew them out (bedroom gauze); lamps and the regular lift are unchanged for them.
//
// Fix 3 (shots/_orch/briefs/r3_fx_gi.md): the cover channel of the screen inputs comes from the GI cover map without
// rocks (gi/cover.js); the hall-grid gather weights its wrap term from the unbiased surface point (giFix.y, gi/glsl.js);
// optional micro-shadow of the true directional sun in the open (giMicroK, giAOx.w, default 0 = off).
//
// Round 5 (shots/_orch/briefs/r5_fx_gi.md): the cover channel is a SOFT fraction (gi/screen.js A channel, gi/cover.js
// giCovSoft: penumbra grows with the cover height; thin members dropped; covers count fully from 30 cm up) — no toothed
// band along drip lines, no black wedges under stair-slab overhangs; GTAO also scales the fog in-scatter of matched
// fragments (giFix.z, default 1: the stock beauty-AO look of crevices and near shadows).
//
// Round 6 (r6_wet): LATE anchors on the library marker '// @MLIB_PUDREFL' (planar mirrors survive); near-mirror lobes of
// library materials in the open keep the SKYVIS reflected-ray visibility; the probe normal bias uses the smooth vertex
// normal (no per-facet jumps of the lookup point on lathed / curved stone: the 鼓磴 foot notches) - see also the
// solid-volume probe invalidation in gi/config.js + gi/probes.js.
import * as THREE from 'three';
import { gridGLSL, SH_GLSL, gatherGLSL, volGLSL } from './glsl.js';

export function makePatch(cfg, shared, refl, sheet = false) {
  const W = shared.texW;
  const GLOBALS = /* glsl */`
uniform highp sampler2DArray giTex;
uniform vec4 giParams;   // x enabled, y debug view, z reflection probes valid, w gain
uniform highp sampler2D giScr;   // screen inputs (gi/screen.js): ao, view distance, cover height above surface, -
uniform vec4 giScrP;     // x screen inputs valid this frame, y AO strength (0 = off), z specular occlusion amount, w roof side test
uniform vec4 giFix;      // x 1 = cover-based sun shadow rule (0 = old sky-openness rule, A/B only), y 1 = unbiased wrap (fix 3),
                         // z (r5) AO strength on the fog in-scatter of matched fragments (0 = off)
uniform vec4 giAOx;      // x sun-fill AO strength (0 = off), y probe-atlas layer of translucent sheets (0 = shared),
                         // z late sky-IBL mode, w micro-shadow strength on the true sun outdoors (fix 3, 0 = off)
uniform mat4 giScrView;  // view matrix of the camera the screen inputs were made for (main view of this frame)
${refl ? refl.uniformsGLSL : ''}
${gridGLSL(cfg)}
${SH_GLSL}
vec4 giF_mat( int t ) { return texelFetch( giTex, ivec3( t % ${W}, t / ${W}, ${sheet ? 'int( giAOx.y )' : '0'} ), 0 ); }
${gatherGLSL('mat', 'gi', [0], 'giFix.y > 0.5')}
${volGLSL(cfg)}
// probe SH (cover-weighted), coverage (0 outside every grid) and sky openness at world point wp
void giEvalSH( vec3 wp, vec3 gn, vec3 n, vec3 v, vec4 side, out vec4 sh[ 3 ], out float cover, out float sky ) {
  sh[ 0 ] = vec4( 0.0 ); sh[ 1 ] = vec4( 0.0 ); sh[ 2 ] = vec4( 0.0 ); cover = 0.0; sky = 1.0;
  int ga, gb; float fa, fb;
  giPick( wp, ga, fa, gb, fb );
  if ( ga < 0 ) return;
  vec4 s[ 3 ]; float ex;
  // visibility-weighted gather (leak-proof) in the hall grid; elsewhere, and for alpha-tested foliage (overdraw),
  // the hardware-filtered volume (8 fetches)
#ifdef USE_ALPHATEST
  giGatherVol( ga, wp + gn * GI_NB[ ga ], s, ex );
#else
  if ( ga == 0 ) giGather_mat( ga, wp + gn * GI_NB[ ga ] + v * GI_VB[ ga ], n, side, s, ex );
  else giGatherVol( ga, wp + gn * GI_NB[ ga ] + v * GI_VB[ ga ], s, ex );
#endif
  sh[ 0 ] = s[ 0 ] * fa; sh[ 1 ] = s[ 1 ] * fa; sh[ 2 ] = s[ 2 ] * fa;
  cover = fa; float skyAcc = ex * fa;
  if ( gb >= 0 && fa < 0.999 ) {
    float k = ( 1.0 - fa ) * fb;
    giGatherVol( gb, wp + gn * GI_NB[ gb ] + v * GI_VB[ gb ], s, ex );
    sh[ 0 ] += s[ 0 ] * k; sh[ 1 ] += s[ 1 ] * k; sh[ 2 ] += s[ 2 ] * k;
    cover += k; skyAcc += ex * k;
  }
  sky = skyAcc + ( 1.0 - cover );
}
float giSkyOpen = 1.0;
float giFogAO = 1.0;     // r5 (art#2): AO on the fog in-scatter of this fragment (giFix.z strength; 1 = none)
float giCov = - 1.0;     // 1 = under cover (roof / eave above this surface, rain-occlusion map), -1 = unknown
// The engine's partial (soft overcast) sun shadow is kept only in the open: under any cover the shadow is
// complete and the GI probes supply the fill. The cover test is leak-free and per pixel (top-down height map,
// gi/screen.js), so no iso-contour of the 0.5 m probe field can cut across the sun-shadow edges any more. Only
// fragments without a prepass match (glass, paper, alpha foliage) fall back to the probe sky-openness ramp.
float giShadowI( float si ) {
  float open = giFix.x > 0.5 && giCov >= 0.0 ? 1.0 - giCov : smoothstep( 0.15, 0.6, giSkyOpen );
  return mix( 1.0, si, open );
}
// sun fill AO (fix round 2, see the header): c = shadowed light colour, c0 = unshadowed, si = effective intensity
float giAOFill = 1.0;    // multi-bounce AO for the fill part of the sun (1 = none), set per fragment in EARLY
// fix 3: micro-shadowing of the TRUE directional part outdoors (si vis): the 8192 shadow map cannot resolve rock
// crevices, and the stock GTAO beauty multiply that used to darken the direct sun there is gone (material AO
// mode). AO as a visibility cone (Chan 2018, 'Material advances in Call of Duty: WWII'): the sun is visible
// while it lies inside the cone, ms = saturate( |n.l| + 2 ao^2 - 1 ) -> no effect on open surfaces facing the
// sun, crevices lit at grazing angles go dark. Only where the fragment is open (cover map, gi/cover.js), never
// under cover (interiors, porches: complete shadow + GI there), never on alpha-tested foliage, never on lamps.
float giMicroAO = 1.0;   // GTAO of this fragment for the micro-shadow (1 = off), set per fragment in EARLY
float giMicroK( float nl ) {
  if ( giMicroAO > 0.9999 || giCov < 0.0 ) return 1.0;
  // only real pockets: screen-space AO of 0.85+ is mostly a nearby surface on the far side of the hemisphere
  // (a deck below a rail face, the ground below a wall) and the cone test would wrongly darken grazing sun there
  float a = mix( giMicroAO, 1.0, smoothstep( 0.5, 0.85, giMicroAO ) );
  float ms = clamp( abs( nl ) + 2.0 * a * a - 1.0, 0.0, 1.0 );
  return mix( 1.0, ms, ( 1.0 - giCov ) * giAOx.w );
}
vec3 giSunFill( vec3 c, vec3 c0, float si, float nl ) {
  float ms = giMicroK( nl );
  if ( giAOFill > 0.9999 && ms > 0.9999 ) return c;
  float l0 = max( max( c0.r, c0.g ), c0.b );
  if ( l0 < 1e-8 ) return c;
  float r = max( max( c.r, c.g ), c.b ) / l0;                       // 1 - si + si vis (any kernel / contact mask)
  float d = max( r - ( 1.0 - si ), 0.0 );                           // true directional part si vis
  float r2 = max( r - ( 1.0 - si ) * ( 1.0 - giAOFill ) - d * ( 1.0 - ms ), 0.0 );   // (1 - si) ao + si vis ms
  return c * ( r2 / max( r, 1e-6 ) );
}
#ifdef USE_ENVMAP
// late sky-IBL irradiance (see LATE): probe irradiance where GI covers (n = view-space direction), times AO
vec3 giIBLLate( vec3 n, vec4 s0, vec4 s1, vec4 s2, float cover, float ao ) {
  vec3 e = getIBLIrradiance( n );
  if ( giAOx.z < 0.5 ) return e;
  if ( giAOx.z > 1.5 && cover > 0.0 ) e = giIrr3( s0, s1, s2, normalize( ( vec4( n, 0.0 ) * viewMatrix ).xyz ) ) * giParams.w + ( 1.0 - cover ) * e;
  return e * ao;
}
#endif
// screen inputs of the prepass surface this fragment belongs to: (ao, soft cover fraction (r5), cover height, matched)
vec4 giScrAt( float z, float dz ) {
  ivec2 lim = textureSize( giScr, 0 ) - 1;
  ivec2 px = min( ivec2( gl_FragCoord.xy ), lim );
  vec4 s = texelFetch( giScr, px, 0 );
  float tol = 0.004 * z + 0.6 * dz;
  if ( abs( s.g - z ) <= tol ) return vec4( s.r, s.a, s.b, 1.0 );
  // MSAA edge samples: the surface that owns the sample usually owns a neighbouring pixel
  float best = 1e9; vec4 bs = s;
  for ( int k = 0; k < 9; k ++ ) {
    if ( k == 4 ) continue;
    vec4 q = texelFetch( giScr, clamp( px + ivec2( k % 3 - 1, k / 3 - 1 ), ivec2( 0 ), lim ), 0 );
    float e = abs( q.g - z );
    if ( e < best ) { best = e; bs = q; }
  }
  // no match: transparent / prepass-hidden surface (glass, paper, foliage) -> no AO, unknown cover
  return best <= tol + dz ? vec4( bs.r, bs.a, bs.b, 1.0 ) : vec4( 1.0, 0.0, 0.0, 0.0 );
}
${refl ? refl.functionsGLSL : ''}
`;

  // early: evaluate the probes once per fragment (needs the final shading normal)
  const EARLY = /* glsl */`
vec4 giSH[ 3 ]; float giCover = 0.0; float giSky = 1.0;
vec3 giWP = transpose( mat3( viewMatrix ) ) * ( - vViewPosition - viewMatrix[ 3 ].xyz );
vec3 giV = normalize( cameraPosition - giWP );
vec3 giNw = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
vec3 giDbg = vec3( 0.0 );
vec4 giS = vec4( 1.0, 0.0, 0.0, 0.0 );
{
  float gz = vViewPosition.z;
  float gdz = abs( dFdx( gz ) ) + abs( dFdy( gz ) );
  // main view only: the planar puddle mirror and the reflection-probe captures render these programs into other
  // targets, where gl_FragCoord does not address the main view's screen inputs
  vec3 gdt = viewMatrix[ 3 ].xyz - giScrView[ 3 ].xyz;
  if ( giScrP.x > 0.5 && dot( gdt, gdt ) < 1e-6 && dot( viewMatrix[ 2 ].xyz, giScrView[ 2 ].xyz ) > 0.99999 ) giS = giScrAt( gz, gdz );
  // sun fill AO: same multi-bounce fit as the indirect AO below (scalar, albedo luminance)
  if ( giAOx.x > 0.0 && giScrP.y > 0.0 && giS.w > 0.5 ) {
    float ga = mix( 1.0, giS.r, giScrP.y );
    float gl = clamp( dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0, 1.0 );
    float gma = 2.0404 * gl - 0.3324, gmb = - 4.7951 * gl + 0.6417, gmc = 2.7552 * gl + 0.6903;
    giAOFill = mix( 1.0, max( ga, ( ( ga * gma + gmb ) * ga + gmc ) * ga ), giAOx.x );
  }
#ifndef USE_ALPHATEST
  if ( giAOx.w > 0.0 && giScrP.y > 0.0 && giS.w > 0.5 ) giMicroAO = mix( 1.0, giS.r, giScrP.y );
#endif
}
if ( giParams.x > 0.5 ) {
  vec3 gGN = cross( dFdx( giWP ), dFdy( giWP ) );
  gGN = dot( gGN, gGN ) > 1e-20 ? normalize( gGN ) : giNw;
  if ( dot( gGN, giV ) < 0.0 ) gGN = - gGN;
  /*@GI_SMOOTHN*/
  vec4 gSide = vec4( giWP, giS.w > 0.5 && giScrP.w > 0.5 ? giWP.y + giS.b : - 1e4 );
  giEvalSH( giWP, gGN, giNw, giV, gSide, giSH, giCover, giSky );
  giSkyOpen = giSky;
  // r5 (detail#5): soft cover fraction (disc average with a height-dependent penumbra, gi/cover.js) instead of the
  // per-texel height test: no toothed band of rafter tails / tile ends along the drip lines
  if ( giS.w > 0.5 ) giCov = giS.g * giCover;
}
`;

  const LATE = /* glsl */`
if ( giCover > 0.0 ) {
  vec3 giE = giIrr3( giSH[ 0 ], giSH[ 1 ], giSH[ 2 ], giNw ) * giParams.w;
  #if defined( RE_IndirectDiffuse )
  iblIrradiance = giE + ( 1.0 - giCover ) * iblIrradiance;
  #endif
  giDbg = giE;
  #if defined( RE_IndirectSpecular ) && defined( USE_ENVMAP )
  {
    vec3 rv = reflect( - geometryViewDir, geometryNormal );
    rv = normalize( mix( rv, geometryNormal, pow4( material.roughness ) ) );
    vec3 rw = normalize( ( vec4( rv, 0.0 ) * viewMatrix ).xyz );
    vec3 eR = giIrr3( giSH[ 0 ], giSH[ 1 ], giSH[ 2 ], rw ) * giParams.w / giCover;
    vec3 envIrrR = getIBLIrradiance( rv );
    float occ = clamp( dot( eR, vec3( 0.2126, 0.7152, 0.0722 ) ) / max( dot( envIrrR, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-6 ), 0.0, 1.0 );
    vec3 envRad = getIBLRadiance( geometryViewDir, geometryNormal, material.roughness );
    vec3 radGI = mix( envRad * occ, eR * RECIPROCAL_PI, smoothstep( 0.3, 0.85, material.roughness ) );
    #ifdef MLIB_SKYVIS
    // r6 (a5-detail#2): near-mirror lobes in the OPEN keep the library's sharp reflected-ray sky visibility (SKYVIS:
    // a march through the rain-occlusion height map, already applied to 'radiance' above). The L1 probe ratio is a
    // cosine-wide estimate: beside the hall it darkened the sky mirror of the wet landing / rain film even where the
    // reflected ray clears the eave (fx=none and the ground planar map show sky there). Under cover the probes rule.
    {
      float giL0 = dot( envRad, vec3( 0.2126, 0.7152, 0.0722 ) );
      float giSv = giL0 > 1e-6 ? clamp( dot( radiance, vec3( 0.2126, 0.7152, 0.0722 ) ) / giL0, 0.0, 1.0 ) : 0.0;
      float giSharp = ( 1.0 - smoothstep( 0.1, 0.35, material.roughness ) ) * ( giCov >= 0.0 ? 1.0 - giCov : 0.0 ) * smoothstep( 0.55, 0.9, giSv );
      radGI = mix( radGI, envRad * max( occ, giSv ), giSharp );
    }
    #endif
    radiance = mix( radiance, radGI, giCover );
    #ifdef USE_CLEARCOAT
    clearcoatRadiance = mix( clearcoatRadiance, getIBLRadiance( geometryViewDir, geometryClearcoatNormal, material.clearcoatRoughness ) * occ, giCover );
    #endif
    ${refl ? refl.applyGLSL : ''}
  }
  #endif
}
// GTAO on the indirect terms only (post.js 'material' AO mode). The puddle mirror and SSR follow this block:
// they are traced reflections and carry their own visibility.
// Diffuse: GTAO multi-bounce fit (Jimenez et al. 2016): bright albedo loses less light in crevices.
if ( giScrP.y > 0.0 && giS.w > 0.5 ) {
  float giAO = mix( 1.0, giS.r, giScrP.y );
  giFogAO = mix( 1.0, giAO, giFix.z );
  #if defined( RE_IndirectDiffuse )
  {
    vec3 alb = clamp( diffuseColor.rgb, 0.0, 1.0 );
    vec3 ma = 2.0404 * alb - 0.3324, mb = - 4.7951 * alb + 0.6417, mc = 2.7552 * alb + 0.6903;
    vec3 giAOd = max( vec3( giAO ), ( ( giAO * ma + mb ) * giAO + mc ) * giAO );
    irradiance *= giAOd; iblIrradiance *= giAOd;
  }
  #endif
  #if defined( RE_IndirectSpecular )
  float giNV = saturate( dot( geometryNormal, geometryViewDir ) );
  float giSO = mix( 1.0, saturate( pow( giNV + giAO, exp2( - 16.0 * material.roughness - 1.0 ) ) - 1.0 + giAO ), giScrP.z );
  radiance *= giSO;
  #ifdef USE_CLEARCOAT
  clearcoatRadiance *= giSO;
  #endif
  #endif
}
// Fix round 2: sky-IBL irradiance fetched by material code AFTER this point (tree leaves: ambient back translucency
// getIBLIrradiance( - geometryNormal ), added in their aomap block) goes through the GI probes and the AO too —
// it was the largest un-occluded term inside canopies (flat, lime crowns). giAOx.z: 0 stock, 1 AO only, 2 GI + AO.
#ifdef USE_ENVMAP
float giAOb = 1.0;
if ( giAOx.z > 0.5 && giScrP.y > 0.0 && giS.w > 0.5 ) {
  float ga = mix( 1.0, giS.r, giScrP.y );
  float gl = clamp( dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0, 1.0 );
  float gma = 2.0404 * gl - 0.3324, gmb = - 4.7951 * gl + 0.6417, gmc = 2.7552 * gl + 0.6903;
  giAOb = max( ga, ( ( ga * gma + gmb ) * ga + gmc ) * ga );
}
#define getIBLIrradiance( n ) giIBLLate( n, giSH[ 0 ], giSH[ 1 ], giSH[ 2 ], giCover, giAOb )
#endif
`;
  const DEBUG = /* glsl */`
if ( giParams.y > 0.5 ) {
  if ( giParams.y > 9.5 ) {                                     // 10: micro-shadow factor of the sun (red = covered / off)
    float gms = 1.0;
    #if NUM_DIR_LIGHTS > 0
    gms = giMicroK( dot( geometryNormal, directionalLights[ 0 ].direction ) );
    #endif
    outgoingLight = giCov < 0.0 || giMicroAO > 0.9999 ? vec3( 0.15, 0.0, 0.0 ) : vec3( 0.2 * gms );
  }
  else if ( giParams.y > 8.5 ) outgoingLight = giS.w > 0.5 ? vec3( 0.2 * giAOFill ) : vec3( 0.0, 0.0, 0.2 );   // 9: sun fill AO
  else if ( giParams.y > 7.5 ) outgoingLight = giS.w > 0.5 ? vec3( 0.0, 0.15, 0.0 ) : vec3( 0.2, 0.0, 0.0 );  // 8: screen match
  else if ( giParams.y > 6.5 ) outgoingLight = giCov < 0.0 ? vec3( 0.15, 0.0, 0.15 ) : vec3( 0.2 * giCov, 0.2 * giCov, 0.02 );  // 7: cover
  else if ( giParams.y > 5.5 ) outgoingLight = giS.w > 0.5 ? vec3( 0.2 * giS.r ) : vec3( 0.0, 0.0, 0.2 );    // 6: AO
  else outgoingLight = ( giParams.y < 1.5 || giParams.y > 4.5 ) ? giDbg * 0.3183 * 0.25 : ( giParams.y < 2.5 ? reflectedLight.indirectDiffuse : ( giParams.y < 3.5 ? vec3( giSkyOpen ) : reflectedLight.indirectSpecular ) );
}
`;

  return function patch(shader) {
    let fs = shader.fragmentShader;
    const mi = fs.lastIndexOf('void main()');
    if (mi < 0) return;
    // the light loop may already be expanded by an earlier patch (e.g. hall_frame) -> anchor on its first line
    let early = fs.indexOf('#include <lights_fragment_begin>');
    const expandedBegin = early < 0;
    if (expandedBegin) early = fs.indexOf('vec3 geometryPosition = - vViewPosition;');
    let late = fs.indexOf('#include <lights_fragment_end>');
    if (late < 0) {
      const k = fs.indexOf('RE_IndirectDiffuse( irradiance');
      if (k >= 0) late = fs.lastIndexOf('#if defined( RE_IndirectDiffuse )', k);
    }
    if (early < mi || late < early) return;            // not a lit material template we understand
    // r6 (r6_joinery NOTES l.14 / client 'stepped notches at the column plinths'): the probe normal bias (0.13 m in
    // the hall grid) used the FACETED derivative normal: on a curved surface (the 鼓磴 drum's bottom curl, any lathe)
    // the biased probe lookup point jumped per triangle, and where the facets turn down it jumped under the slab ->
    // a dark staircase of facet blocks at every drum foot. The smooth (un-normal-mapped) vertex normal moves the
    // lookup point continuously; the face normal stays the fallback (flat-shaded / no vertex normals / inverted).
    const SMOOTHN = (fs.includes('#include <normal_fragment_begin>') || fs.includes('vec3 nonPerturbedNormal'))
      ? '#if ! defined( FLAT_SHADED ) && ! defined( USE_ALPHATEST )' + String.fromCharCode(10)   // foliage cards keep the face normal (bent card normals)
        + '{ vec3 gSN = normalize( ( vec4( nonPerturbedNormal, 0.0 ) * viewMatrix ).xyz ); if ( dot( gSN, gGN ) > 0.0 ) gGN = gSN; }'
        + String.fromCharCode(10) + '#endif'
      : '';
    // the material library's puddle mirror (materials/patch.js PUDREFL, inserted right before lights_fragment_end)
    // must come AFTER the GI override of `radiance`: SKYVIS -> GI -> PUDREFL -> SSR
    // r6: anchor on the library's stable marker comment ('// @MLIB_PUDREFL', materials/patch.js). The r5 PUDREFL rewrite
    // broke the old literal anchor ('#ifdef MLIB_PUDDLES' + NL + 'if ( mlPud'), so LATE landed AFTER the mirror and
    // overwrote every library puddle / rain-film planar reflection (terrain carried a PUD_POST workaround).
    let pud = fs.indexOf('// @MLIB_PUDREFL');
    if (pud < 0) pud = fs.indexOf('#ifdef MLIB_PUDDLES' + String.fromCharCode(10) + 'if ( mlPud');
    if (pud > early && pud < late) late = pud;
    Object.assign(shader.uniforms, shared.uniforms);
    // (indices shift as code is inserted: insert from the back)
    const NL = String.fromCharCode(10);
    fs = fs.slice(0, late) + LATE + NL + fs.slice(late);
    // The light loop is inlined (so the directional shadow intensity below can be rewritten) from the chunk
    // as it is NOW, at compile time: other FX (contact) edit the global chunk after this FX was created, and a
    // snapshot taken earlier would reference uniforms they removed (dfgLUT).
    const early1 = EARLY.replace('/*@GI_SMOOTHN*/', () => SMOOTHN);
    if (expandedBegin) fs = fs.slice(0, early) + early1 + NL + fs.slice(early);
    else fs = fs.replace('#include <lights_fragment_begin>', () => early1 + NL + THREE.ShaderChunk.lights_fragment_begin);
    // complete sun shadow where the sky is closed (GI supplies the fill there instead of the partial shadow)
    fs = fs.split('directionalLightShadow.shadowIntensity,').join('giShadowI( directionalLightShadow.shadowIntensity ),');
    // fix round 2: AO on the fill part of the sun, right before the directional loop's BRDF call (after every
    // shadow rewrite: stock kernel, contact-shadow mask, roof gates), so leaf translucency etc. follow it too
    const dl = fs.indexOf('directionalLight = directionalLights[ i ];', early);
    const rd = dl >= 0 ? fs.indexOf('RE_Direct(', dl) : -1;
    if (rd > dl && dl >= 0) {
      fs = fs.slice(0, rd) + '#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )' + NL
        + 'if ( directLight.visible && receiveShadow ) directLight.color = giSunFill( directLight.color, directionalLight.color, giShadowI( directionalLightShadow.shadowIntensity ), dot( geometryNormal, directLight.direction ) );' + NL
        + '#endif' + NL + fs.slice(rd);
    }
    fs = fs.slice(0, mi) + GLOBALS + NL + fs.slice(mi);
    if (fs.indexOf('#include <opaque_fragment>') >= 0) fs = fs.replace('#include <opaque_fragment>', DEBUG + NL + '#include <opaque_fragment>');
    // r5 (art#2): the stock pipeline (fx=none / GI off) multiplied GTAO over the whole beauty, fog in-scatter
    // included, which is what kept crevices and near shadows black in the reference look; in the material AO
    // mode the fog veil sat un-occluded on top of them. giFix.z (?gifogao) applies the same AO to the fog colour
    // of matched fragments (macro around the chunk: later patches that anchor on the include keep working).
    const fi = fs.lastIndexOf('#include <fog_fragment>');
    if (fi >= 0) {
      const fe = fi + '#include <fog_fragment>'.length;
      fs = fs.slice(0, fi) + '#define fogColor ( fogColor * giFogAO )' + NL + fs.slice(fi, fe) + NL + '#undef fogColor' + fs.slice(fe);
    }
    shader.fragmentShader = fs;
  };
}
