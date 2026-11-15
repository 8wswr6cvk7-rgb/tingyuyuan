// photomode/groundpt.js — r7 s3 GROUND step 2 (PT side, r7_s3_parity): per-hit ground material for the path tracer.
//
// The photomode bake (bake.js) captures the real-time ground shader top-down (camera bands ~1-9 mm/texel near the camera, fixed tiles
// ~8-10 mm): every low-frequency term of the live shader (contact tint, dirt, wetness, puddle rims, litter) is in it, but the sub-texel
// relief of the ground layers is not, and there is no height: the traced ground reads as a decal / a glazed shell (client 11-09).
// Here, at a PT hit on a terrain stand-in whose tile carries GROUND INPUT tiles (bake.js: camera-band layer sets only = the near field):
//   DETAIL TRANSFER  matint's own layer stack (terrain/ground.js MT_LAYER_GLSL -> mtPtGround: the SAME tiling / height blend / stochastic
//                    tiling / wet remap as RT, from the bake's pre-blend weights) at the ray footprint (HI) and at the bake texel (LO):
//                    albedo x HI / LO, roughness + (HI - LO), normal (+) the HI - LO slope. What the bake holds stays; only sub-texel
//                    detail is added (mean-neutral: LO is the mip average of HI).
//   PARALLAX         primary rays: the LOOKUP point is marched into the detail height (mtPtHeight, m, MID convention) along the ray;
//                    the hit point, the NEE origin and the bake map fetch stay (deperf q1).
//   SUN SELF-SHADOW  primary rays: a short march (3 cm) toward the sun in the same height -> a factor on the sun NEE (pmGSunK).
//   CAVITY AO        HI / LO of the layer AO -> a factor on the sky NEE + bounce throughput (pmGAoK), mean-neutral.
// Planner checks (G2): (1) no halos at layer borders / puddle rims: the transfer is trusted only where the bake and LO agree in chroma,
// and fades out on water films (baked roughness < .45, wet > .6); (2) far field identical: the model is OFF (exact early return) where
// the ray footprint reaches the bake texel, beyond pmGFade.w m from the camera, and on tiles without inputs; it fades out toward the
// camera bands' coarsest texel (texMax), so there is no seam where the bands end.
//   WATER FILM       (plan V2, ?mtfilm pages) matint's mtPtFilm coverage -> deperf's per-hit clearcoat lobe (IOR 1.33); near field only so far.
// Switch: ?pmgroundpt=1 (DEFAULT OFF: nothing is compiled into the default program; groundPtOn() is false unless prepared).
//
// INTERFACE (11-09, NOTES): ptshader.js (deperf) imports { groundPtOn, PM_GROUND_GLSL }; session.js (mine) calls groundPtPrepare(ctx)
// BEFORE patchPathTracingShader, groundPtUniforms(mat) next to the other pm uniforms, groundPtBind(mat, ctx, texArrays) after the texture
// arrays are built. PM_GROUND_GLSL goes after the library's uniforms and ptshader HELPERS (it uses pmTex and cameraWorldMatrix), e.g.
// right before 'void main()'. The hook (deperf D1, after getSurfaceRecord, terrain sentinel kind 0) calls
//   pmGroundHit( surf.color, surf.roughness, surf.normal, P, surf.faceNormal, tileUv, material.map, material.sheenColorMap,
//                material.sheenRoughnessMap, ray.direction, i, state.firstRay, pix, kind, cls, pmGSunK, pmGAoK )
// with sheenColorMap = the tile's texGI1, sheenRoughnessMap = texGI2 (materials.js, from bake.tiles[k].texGI1 / texGI2; -1 = none).
// Samplers: ONE new (pmGAB = matint's 10-layer layer array A 0-4 / B 5-9, the unit deperf frees on ?pmgroundpt pages); the live noise
// (tNoise, 256² repeat) rides the pm arrays as one small layer (pmGNoiseL); the input tiles ride the small array (2 x 1024² per band set).

import * as THREE from 'three';
// (the junction GLSL - contact/junction.js - is handed to groundPtPrepare by the session on ?gtarget pages; this file does not import it)

const params = (P) => { try { return typeof P === 'string' ? new URLSearchParams(P) : P; } catch { return null; } };
// The group as a DEFAULT FOR PHOTOS (planner 11-11). false = opt-in (?pmgroundpt=1), as before. true = on unless the page says
// ?pmgroundpt=0; ?pmgrounddef=1 behaves as if it were true (test switch, so the default path can be rendered before the flip).
export const GROUND_DEFAULT = false;
const want = (P) => { const p = params(P), v = p?.get?.('pmgroundpt'); return v != null ? v === '1' : (GROUND_DEFAULT || p?.get?.('pmgrounddef') === '1'); };
/**
 * Per build (session.js): { on, explicit, byDefault, active, target }. Explicit switches win. Under the default rule (no ?pmgroundpt on
 * the page) the patch places itself (?gtarget=auto unless the page gives one) and FILMS (o.headless) stay as they are: active false, no
 * target. `on` alone decides what is compiled into the PT program (once per page, whatever the first build is).
 */
export function groundGroup(P, o = {}) {
  const p = params(P), ex = p?.get?.('pmgroundpt') != null, on = want(p), byDefault = on && !ex, tv = p?.get?.('gtarget');
  const active = on && !(byDefault && o.headless);
  const target = tv != null ? (tv !== '0' ? tv : null) : (byDefault && active ? 'auto' : null);
  return { on, explicit: ex, byDefault, active, target };
}

/** options (URL, per build) */
export function groundPtOpts(P) {
  P = params(P);
  const num = (k, d) => { const v = parseFloat(P?.get?.(k) ?? ''); return Number.isFinite(v) ? v : d; };
  const fd = String(P?.get?.('pmgfade') ?? '').split(',').map(parseFloat);
  const fade = [0.0055, 0.009, 8, 10].map((d, i) => (Number.isFinite(fd[i]) ? fd[i] : d));
  return {
    on: want(P),
    pomSteps: Math.max(0, Math.min(32, Math.round(num('pmgpom', 8)))),       // parallax steps (0 = off)
    shadowSteps: Math.max(0, Math.min(16, Math.round(num('pmgshadow', 6)))), // sun self-shadow steps (0 = off)
    shadowLen: Math.max(0.005, Math.min(0.2, num('pmgshadowlen', 0.03))),   // m
    aoK: Math.max(0, Math.min(2, num('pmgao', 1))),                          // cavity AO detail strength
    detK: Math.max(0, Math.min(2, num('pmgdet', 1))),                        // detail-transfer strength
    fade,   // bake texel fade start / end (m; end = the camera bands' texMax), camera distance fade start / end (m)
    // GROUND V1 / V3 (displaced ground, photomode/gtarget.js + grounddisp.js): mesh spacing per hit class (m): 1 = the target patch,
    // 2 / 3 = the camera rings; patch = the page builds a target patch (?gtarget): the patch tiles + the junction branch are compiled
    sp: [Math.max(0.001, num('gtsp', 0.005)), Math.max(0.001, num('pmgsp2', 0.008)), Math.max(0.001, num('pmgsp3', 0.02))],
    patch: (() => { const tv = P?.get?.('gtarget'); return tv != null ? tv !== '0' : want(P) && P?.get?.('pmgroundpt') == null; })(),   // an explicit ?gtarget, or the group on by default (the patch then places itself)
    jnWanted: !!P?.get?.('ctjunction') && P.get('ctjunction') !== '0' && P?.get?.('gtjn') !== '0',
    jnMask: (() => { const v = parseInt(P?.get?.('pmgjn') ?? '', 10); return Number.isFinite(v) ? Math.max(0, Math.min(255, v)) : 15; })(),   // junction classes ON (bit = contact's class id; default 15 = classes 0-3, NO tree: class 4 smears the ground colours up the bark, ticket C camphor 11-11; 31 = with the tree, 0 = none)
    unAO: Math.max(0, Math.min(1, num('pmgunao', 0))),   // displaced hits: take this share of the bake's cavity AO back out of the albedo (the mesh occludes for real)
  };
}

// defines the PT side sets itself (or that belong to the live / bake shader only): never copied from the registry
const OWN = new Set(['MT_TEX_LOD', 'MT_TEX_FP', 'MT_PT_GROUND', 'MT_TEXN', 'MT_BAKE_WT', 'MT_PTLOD', 'MT_PTLOD_K']);
const f4 = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(+v.toFixed(6)));

/**
 * GLSL for deperf's terrain hook. `L` = ctx.registry.terrainLayers (matint: glsl = MT_LAYER_GLSL, defines {NAME: value}, texN);
 * `o` = groundPtOpts. matint's layer code is included verbatim: its sampler fetches (textureLod on tGA / tGB, or on tGAB with B at
 * + MT_GBO when ?pmgroundpt pages define MT_GAB, and on tNoise, in the MT_TEX_LOD path) are redirected by object-like macros to
 * pmGAB (= terrainLayers.AB) / the noise layer, and its helper names are prefixed so
 * they cannot collide with the tracer's own (all macros are #undef'd right after).
 */
export function groundPtGLSL(L, o) {
  const defs = Object.entries(L.defines || {}).filter(([k]) => /^MT_\w+$/.test(k) && !OWN.has(k)).map(([k, v]) => `#define ${k} ${v === true ? '1' : v}`).join('\n');
  const texN = Number.isFinite(+L.texN) && +L.texN > 0 ? +L.texN : 4096;
  const gbo = Number.isFinite(+L.gabOff) && +L.gabOff > 0 ? Math.round(+L.gabOff) : 5;   // matint: B layers at + gabOff in AB
  return /* glsl */`
// ---- r7 s3 GROUND step 2 (photomode/groundpt.js, ?pmgroundpt) ----
#define MT_TEX_LOD 1
#define MT_TEX_FP 1
#define MT_PT_GROUND 1
#define MT_TEXN ${f4(texN)}
${defs}
uniform highp sampler2DArray pmGAB;   // matint's layer array, A = layers 0-4, B = 5-9 (mipmapped, linear data)
uniform float pmGNoiseL;              // global pm-array layer of the live 256² noise (tNoise), -1 = none
uniform vec3 pmGSun;                  // unit vector TO the sun (world)
uniform vec4 pmGFade;                 // bake texel fade start, end (m); camera distance fade start, end (m)
uniform float pmGTexK;                // the albedo tile's texel / the input tile's texel (small / big array size)
uniform float pmGK;                   // strength of the whole group for this picture 0..1 (gtarget.js nearK; 0 = the bake exactly, hook returns at once)
#define PMG_POM ${o.pomSteps}
#define PMG_SH ${o.shadowSteps}
#define PMG_SHLEN ${o.shadowLen.toFixed(4)}
#define PMG_AOK ${o.aoK.toFixed(3)}
#define PMG_DETK ${o.detK.toFixed(3)}
#define PMG_SP1 ${o.sp[0].toFixed(5)}
#define PMG_SP2 ${o.sp[1].toFixed(5)}
#define PMG_SP3 ${o.sp[2].toFixed(5)}
#define PMG_UNAO ${o.unAO.toFixed(3)}
${o.unAO > 0 ? '#define PMG_UNAO_ON 1' : ''}
${o.patch ? '#define PMG_PATCH 1' : ''}
${o.patch && o.jn ? '#define PMG_JN 1' : ''}
${o.patch && o.jn && /float\s+ctWetUp\s*\(/.test(o.jn.glsl) ? '#define PMG_WETUP 1' : ''}
#define PMG_WY ${f4(Number.isFinite(o.waterY) ? o.waterY : -1000)}
vec4 pmGTexLod( int off, vec3 c, float l ) { return textureLod( pmGAB, vec3( c.xy, c.z + float( off ) ), l ); }
vec4 pmGTexLod( int off, vec2 c, float l ) { return pmGNoiseL >= 0.0 ? pmTex( vec3( c, pmGNoiseL ) ) : vec4( 0.5 ); }   // no mips: level 0 = the live textureLod( tNoise, c, 0.0 )
#define textureLod pmGTexLod
#define tGA 0
#define tGB ${gbo}
#define tGAB 0
#define tNoise ( -1 )
#define dec pmG_dec
#define trot pmG_trot
#define layer pmG_layer
#define sideLayer pmG_sideLayer
${L.glsl}
#undef textureLod
#undef tGA
#undef tGB
#undef tGAB
#undef tNoise
#undef dec
#undef trot
#undef layer
#undef sideLayer

// relief (m) of the present layers = the march bound (MID convention: the detail surface lies within +-H / 2 of the mesh); the same
// MT_R* defines mtPtGround uses (matint: ctx.registry.terrainLayers.relief = the recipes' measured relief)
#ifdef MT_RS
const vec4 PMG_REL = vec4( float( MT_RS ), 0.02, float( MT_RU ), float( MT_RG ) );
#else
const vec4 PMG_REL = vec4( 0.016, 0.02, 0.022, 0.012 );
#endif
float pmGRelief( vec4 wPre, vec4 aux ) {
  vec4 r = PMG_REL * step( vec4( 0.02 ), wPre );
  float H = max( max( r.x, r.y ), max( r.z, r.w ) );
#ifdef MT_RL
  if ( aux.x > 0.02 ) H = max( H, float( MT_RL ) );
#endif
  return H;
}

// primary rays: march the LOOKUP point along the ray from where the ray is H / 2 above the mesh to H / 2 below; first crossing of the
// detail height (linear refine). No crossing -> the hit itself.
vec3 pmGParallax( vec3 P, vec3 D, vec3 N, vec4 wPre, vec4 aux, float H, float fpM ) {
#if PMG_POM > 0
  float cosI = max( - dot( D, N ), 0.12 ), span = H / cosI;
  vec3 Q0 = P - D * ( 0.5 * span ), Qp = Q0;
  float gp = dot( Qp - P, N ) - mtPtHeight( Qp, N, wPre, aux, fpM );   // ray height above the detail surface (> 0 = above)
  if ( gp <= 0.0 ) return P;
  for ( int i = 1; i <= PMG_POM; i ++ ) {
    vec3 Q = Q0 + D * ( span * float( i ) / float( PMG_POM ) );
    float g = dot( Q - P, N ) - mtPtHeight( Q, N, wPre, aux, fpM );
    if ( g <= 0.0 ) return mix( Qp, Q, clamp( gp / max( gp - g, 1e-6 ), 0.0, 1.0 ) );
    Qp = Q; gp = g;
  }
#endif
  return P;
}

// sun self-shadow inside the detail height, from the parallax point (height hP above the mesh): 1 = lit
float pmGSunShadow( vec3 P, vec3 N, vec4 wPre, vec4 aux, float fpM, float hP ) {
#if PMG_SH > 0
  float sN = dot( pmGSun, N );
  if ( sN <= 0.02 ) return 1.0;   // sun behind the local surface: the tracer's own shadow ray handles it
  float occ = 0.0;
  for ( int j = 1; j <= PMG_SH; j ++ ) {
    float s = PMG_SHLEN * float( j ) / float( PMG_SH );
    float over = mtPtHeight( P + pmGSun * s, N, wPre, aux, fpM ) - ( hP + sN * s );
    occ = max( occ, clamp( over / 0.0015, 0.0, 1.0 ) * ( 1.0 - 0.5 * float( j - 1 ) / float( PMG_SH ) ) );
  }
  return 1.0 - occ;
#else
  return 1.0;
#endif
}

#ifdef PMG_PATCH
// ---- GROUND V1 target patch (photomode/gtarget.js): three 1024² layers over the patch rectangle ----
uniform vec3 pmGPatchA, pmGPatchB;   // world (x, z, 1) -> patch uv
uniform vec4 pmGPatchY;              // y0 (m), y range (m) of the 16-bit height, 1 texel (uv), 1 texel (m)
uniform ivec4 pmGPatchL;             // global layers: height + puddle mask, ground albedo, ground ORM (-1 = none); w = junction class mask
bool pmGPatchUv( vec3 P, out vec2 uv ) {
  uv = vec2( dot( pmGPatchA, vec3( P.xz, 1.0 ) ), dot( pmGPatchB, vec3( P.xz, 1.0 ) ) );
  return pmGPatchL.x >= 0 && uv.x > 0.002 && uv.x < 0.998 && uv.y > 0.002 && uv.y < 0.998;
}
// the FINAL displaced ground height (m) and matint's standing-water mask: r = lo byte, a = hi byte (alpha is stored linear = exact),
// g = puddle mask, b = valid weight (bilinear: every channel is linear in the stored value)
float pmGPatchH( vec2 uv, out float pud ) {
  vec4 t = pmTex( vec3( uv, float( pmGPatchL.x ) ) );
  float v = max( t.b, 1e-3 );
  pud = clamp( t.g / v, 0.0, 1.0 );
  return pmGPatchY.x + ( t.a * 65280.0 + t.r * 255.0 ) / v * ( pmGPatchY.y / 65535.0 );
}
#ifdef PMG_JN
${o.jn ? o.jn.glsl : ''}
// kind 1 = a material marked userData.pmJunction { cls } (rock / plinth / bark) standing in the patch: contact's junction weight from
// h = hit y - the displaced ground under it, blended toward the ground's own colour / roughness / normal there (RT: rockery/material.js)
void pmGJunctionGround( inout vec3 albedo, inout float rough, inout vec3 Ns, vec3 P, vec3 Ng, int cls ) {
  if ( cls < 0 || cls >= ${o.jn ? o.jn.n : 5} || ( ( pmGPatchL.w >> cls ) & 1 ) == 0 || pmGPatchL.y < 0 ) return;
  vec2 uv;
  if ( ! pmGPatchUv( P, uv ) ) return;
  float pud, gh = pmGPatchH( uv, pud );
  vec2 eb = min( uv, 1.0 - uv );
  float a = ctJunction( P.y - gh, Ng.y, P, cls, 0.0 ) * smoothstep( 0.0, 0.04, min( eb.x, eb.y ) )   // fades out over the patch's border strip
          * smoothstep( PMG_WY + 0.04, PMG_WY + 0.2, gh ) * pmGK;   // and toward the water line, as the real-time rock shader (rockery/material.js jnK); x the group's strength
  if ( a <= 0.0 ) return;
  vec3 gA = pmTex( vec3( uv, float( pmGPatchL.y ) ) ).rgb * mix( 0.86, 1.08, ctJnNoise( P * 16.0 + 2.3 ) );
  float gR = pmGPatchL.z >= 0 ? pmTex( vec3( uv, float( pmGPatchL.z ) ) ).g : 0.9;
  float p2, t = pmGPatchY.z;
  float hx = pmGPatchH( uv + vec2( t, 0.0 ), p2 ) - pmGPatchH( uv - vec2( t, 0.0 ), p2 );
  float hy = pmGPatchH( uv + vec2( 0.0, t ), p2 ) - pmGPatchH( uv - vec2( 0.0, t ), p2 );
  vec2 g = ( pmGPatchA.xy * hx + pmGPatchB.xy * hy ) / ( 2.0 * pmGPatchY.z );   // world (x, z) slope of the ground (any rectangle: A.xy = U / su, B.xy = -V / sv)
  vec3 gN = normalize( vec3( - g.x, 1.0, - g.y ) );
  albedo = mix( albedo, gA, a );
  rough = mix( rough, gR, a );
  Ns = normalize( mix( Ns, gN, a ) );
  float c = dot( Ns, Ng );
  if ( c < 0.05 ) Ns = normalize( Ns + Ng * ( 0.05 - c ) );
}
// kind-1 hits: the WET-UP band at the pond line (contact's ctWetUp: soaked stone 3-10 cm above the water, RT rockery/material.js jnW;
// stone classes 0-2, no patch tiles needed), then the ground junction inside the patch. Order as in RT: albedo before the junction,
// roughness after it.
void pmGJunction( inout vec3 albedo, inout float rough, inout vec3 Ns, vec3 P, vec3 Ng, int cls ) {
#ifdef PMG_WETUP
  float pmW = ( cls >= 0 && cls <= 2 ? ctWetUp( P, Ng.y, PMG_WY ) : 0.0 ) * pmGK;
  albedo *= 1.0 - 0.45 * pmW;
#endif
  pmGJunctionGround( albedo, rough, Ns, P, Ng, cls );
#ifdef PMG_WETUP
  rough = mix( rough, max( 0.35, rough * 0.5 ), pmW );
#endif
}
#endif
#endif

// the terrain hook (deperf D1): baked albedo / roughness / shading normal in, detailed out; sunK -> sun NEE, aoK -> sky NEE + throughput.
// pix = the ray footprint at the hit (m). kind 0 = terrain stand-in; i1Layer / i2Layer = the tile's ground input layers (-1 = none).
// film (deperf ptshader 43): x = water-film coverage 0..1, y = PERCEPTUAL coat roughness; filmN = the film's normal. Left as passed in
// (0 / the shading normal) unless the page has matint's two-layer wetness (?mtfilm -> MT_FILM): then the library clearcoat lobe at IOR 1.33.
void pmGroundHit( inout vec3 albedo, inout float rough, inout vec3 Ns, vec3 P, vec3 Ng, vec2 tileUv, int tileLayer, int i1Layer, int i2Layer,
                  vec3 rayDir, int bounce, bool primary, float pix, int kind, int cls, inout float sunK, inout float aoK,
                  inout vec2 film, inout vec3 filmN ) {
  if ( pmGK <= 0.0 ) return;   // the group is off for this picture (nearest visible ground out of range): the bake as it is
#ifdef PMG_JN
  if ( kind == 1 ) { pmGJunction( albedo, rough, Ns, P, Ng, cls ); return; }
#endif
  if ( kind != 0 || i1Layer < 0 || i2Layer < 0 ) return;
  vec4 I1 = pmTex( vec3( tileUv, float( i1Layer ) ) ), I2 = pmTex( vec3( tileUv, float( i2Layer ) ) );
  if ( I1.x + I1.y + I1.z + I1.w + I2.x < 1e-3 ) return;   // not ground (court mosaic, paving ...): the bake as today
  float bakeM = max( I2.z * 0.064 * pmGTexK, 1e-4 );       // the albedo tile's texel here (m; bake.js mode 8 writes the input texel / 0.064)
  float fpM = max( pix, 1e-5 );
  float dist = distance( P, cameraWorldMatrix[ 3 ].xyz );
  float wDist0 = 1.0 - smoothstep( pmGFade.z, pmGFade.w, dist );
  float wDist = pmGK * wDist0;   // the per-hit detail transfer fades with the group's strength
  float wNear = ( 1.0 - smoothstep( pmGFade.x, pmGFade.y, bakeM ) ) * wDist
              * ( 1.0 - smoothstep( 0.5 * bakeM, bakeM, fpM ) );
  // DISPLACED ground (GROUND V1 / V3; the triangle lies on a clone tile, cls 1 = the 5 mm target patch, 2 / 3 = the camera rings): the
  // MESH carries the relief down to its spacing and the clone has no baked normal map -> no parallax, no sun march, and the normal
  // detail is HI - LO at the MESH SPACING (wN), whatever the bake texel is. Albedo / roughness / cavity detail stay HI / LO at the bake.
  float dispM = cls == 1 ? PMG_SP1 : cls == 2 ? PMG_SP2 : cls == 3 ? PMG_SP3 : 0.0;
  bool disp = dispM > 0.0;
  float wN = disp ? wDist0 * ( 1.0 - smoothstep( 0.5 * dispM, dispM, fpM ) ) : 0.0;   // NOT x pmGK: a displaced clone tile has no baked normal map, this is its only fine normal
  bool pmNeed = wNear > 0.0 || wN > 0.0;
#ifdef MT_FILM
  pmNeed = pmNeed || disp;   // the water film of displaced ground does not stop at the bake texel
#endif
  if ( ! pmNeed ) return;   // far field / footprint at the bake texel: exactly the bake (planner check 2)
  vec4 wPre = I1 * 1.25, aux = vec4( I2.x * 1.25, I2.y, 0.0, I2.w );   // matint's decoded inputs (aux.z 'under' is not read per hit)
  float H = pmGRelief( wPre, aux );
  vec3 Pq = P;
  if ( primary && H > 0.0 && ! disp ) Pq = pmGParallax( P, rayDir, Ng, wPre, aux, H * wNear, fpM );
  vec3 Nm = disp ? normalize( Ns + vec3( 0.0, 1.0, 0.0 ) ) : Ng;   // matint's side-layer frame: the coarse normal (displaced: the mesh normal, damped)
  vec3 aH, aL; float rH, rL, hH, hL, oH, oL; vec2 nH, nL;
#ifdef MT_FILM
  float pmFilmCov = 0.0, pmFilmPud = 0.0;
  vec3 pmFilmN0 = disp ? Ns : Ng;   // the film's base normal: the smooth mesh normal (displaced) / the geometric normal
#endif
  mtPtGround( Pq, Nm, wPre, aux, bakeM, aL, rL, nL, hL, oL );   // LO first: matint's mtPtFilm reads the globals of the LAST mtPtGround call
  mtPtGround( Pq, Nm, wPre, aux, fpM, aH, rH, nH, hH, oH );
#ifdef PMG_PATCH
  float pmWater = 0.0; bool pmOnPatch = false;   // displaced patch: the UNDER-WATER mask of the height tile (1 = the geometry is level water)
  { vec2 pmPu; if ( disp && pmGPatchUv( P, pmPu ) ) { pmGPatchH( pmPu, pmWater ); pmOnPatch = true; } }
#endif
#ifdef MT_FILM
  {   // GROUND V2 two-layer wetness: the water film in the micro hollows (matint: coverage from the wetness level vs the micro height)
    float pmCov, pmCr;
#ifdef PMG_PATCH
    if ( pmOnPatch ) mtPtFilm( aux, pmWater, pmCov, pmCr );   // standing water: matint's 4-argument film (no puddle planes on the patch)
    else mtPtFilm( aux, pmCov, pmCr );
#else
    mtPtFilm( aux, pmCov, pmCr );
#endif
    film = vec2( clamp( pmCov, 0.0, 1.0 ) * ( disp ? 1.0 : wNear ), pmCr );
    pmFilmCov = clamp( pmCov, 0.0, 1.0 );
#ifdef PMG_PATCH
    pmFilmPud = pmWater;
#endif
  }
#endif
  // planner check 1: the transfer is trusted only where the bake and LO agree in chroma (a grey tint passes), none on water films
  vec3 lr = log2( max( albedo, vec3( 1e-3 ) ) / max( aL, vec3( 1e-3 ) ) );
  float agree = 1.0 - smoothstep( 0.35, 0.9, length( lr - dot( lr, vec3( 1.0 / 3.0 ) ) ) );
  float wDry = smoothstep( 0.25, 0.45, rough ) * ( 1.0 - smoothstep( 0.6, 0.95, aux.y ) );   // 0 on baked water films (not the film OUTPUT below)
  float k = PMG_DETK * wNear * agree * wDry;
  albedo *= mix( vec3( 1.0 ), clamp( aH / max( aL, vec3( 1e-3 ) ), vec3( 0.25 ), vec3( 4.0 ) ), k );
  rough = clamp( rough + ( rH - rL ) * k, 0.02, 1.0 );
#ifdef PMG_PATCH
  // displaced patch: the bake's puddle gloss (roughness below .25 .. .45) stays only where the GEOMETRY is level water; on the sloped
  // shore beside it the ground takes its own roughness back (a mirror on tilted 5 mm facets = teeth along the shoreline, 11-10)
  if ( pmOnPatch ) {
    float pmGloss = 1.0 - smoothstep( 0.25, 0.45, rough );   // the bake's puddle look at this texel
    float pmNew = pmWater * ( 1.0 - pmGloss );               // level water the bake does not know (the flood beyond the mask raster)
    rough = mix( rough, max( rough, rL ), pmGloss * ( 1.0 - pmWater ) );
    albedo *= mix( 1.0, 0.6, pmNew ); rough = mix( rough, 0.16, pmNew );   // = bake.js PM_BAKE_PUD (albedo x .6, roughness .16)
  }
#endif
#ifdef PMG_UNAO_ON
  if ( disp ) albedo = min( albedo * pow( clamp( oL, 0.05, 1.0 ), - PMG_UNAO ), vec3( 1.0 ) );   // ?pmgunao: the bake's cavity AO, taken back out where the mesh occludes for real
#endif
  // matint's frame (RT tNW): T = world x, B = world z, both projected on the geometric normal (displaced: on the mesh's shading normal)
  vec3 Nf = disp ? Ns : Ng;
  vec3 T = vec3( 1.0, 0.0, 0.0 ) - Nf * Nf.x, B = vec3( 0.0, 0.0, 1.0 ) - Nf * Nf.z;
  T = dot( T, T ) > 1e-6 ? normalize( T ) : normalize( cross( Nf, vec3( 0.0, 0.0, 1.0 ) ) );
  B = dot( B, B ) > 1e-6 ? normalize( B ) : normalize( cross( T, Nf ) );
  // displaced hits have NO baked normal map: the band below the mesh spacing is their only fine normal, so it is not gated by wDry
  // (rain: wDry ~ 0 on most soil -> plasticine, 11-10); only level water stays smooth
  float pmDispK = 1.0;
#ifdef PMG_PATCH
  if ( pmOnPatch ) pmDispK = 1.0 - pmWater;
#endif
  // displaced: matint's FULL normal on top of the mesh normal (planner 11-11: constant; the mesh's few mm of relief shade too gently
  // at 0.5-3 cm - soil-only contrast 1.08 / 1.00 x default with only the band below the mesh spacing, 1.18 / 1.11 with all of it)
  vec2 dn = disp ? nH * ( PMG_DETK * wN * pmDispK ) : ( nH - nL ) * k;
  Ns = normalize( Ns + T * dn.x + B * dn.y );
  float c = dot( Ns, Ng );
  if ( c < 0.05 ) Ns = normalize( Ns + Ng * ( 0.05 - c ) );   // unit and on Ng's side
#ifdef MT_FILM
  // the COAT normal (matint 11-10, one rule for RT and PT): a film is smoother than its ground (15 % of the detail, none where it is
  // closed), and standing water lies level
  float pmFilmLvl = max( smoothstep( 0.3, 0.8, pmFilmPud ), smoothstep( 0.7, 0.95, pmFilmCov ) * smoothstep( 0.90, 0.98, pmFilmN0.y ) );   // standing water, or a joined film on near-level ground
  filmN = normalize( mix( mix( pmFilmN0, Ns, 0.15 * ( 1.0 - pmFilmCov ) ), vec3( 0.0, 1.0, 0.0 ), pmFilmLvl ) );
#endif
  if ( primary && ! disp ) sunK *= mix( 1.0, pmGSunShadow( Pq, Ng, wPre, aux, fpM, hH ), wNear * wDry );
  aoK *= mix( 1.0, clamp( oH / max( oL, 1e-3 ), 0.25, 2.0 ), clamp( PMG_AOK * k, 0.0, 1.0 ) );
}
// ---- end GROUND ----
`;
}

let PREP = { ok: false, why: 'not prepared' };
/** the GLSL ptshader.js compiles in when groundPtOn(): '' unless groundPtPrepare(ctx) succeeded on a ?pmgroundpt page (ES live binding) */
export let PM_GROUND_GLSL = '';

/** compile gate for ptshader.js: true only after a successful groundPtPrepare (and, when given, lq asks for it) */
export function groundPtOn(lq) { return PREP.ok && (lq == null || want(lq)); }
export function groundPtState() { return PREP; }

/** session.js, BEFORE patchPathTracingShader: builds PM_GROUND_GLSL from ctx.registry.terrainLayers (fails closed: off + reason) */
export function groundPtPrepare(ctx, ext = null) {   // ext.junction = { glsl, uniforms, n } (contact/junction.js, handed in by the session on ?gtarget pages)
  PM_GROUND_GLSL = ''; PREP = { ok: false, why: 'off' };
  const P = ctx?.params;
  if (!want(P)) return PREP;
  const L = ctx?.registry?.terrainLayers;
  const why = !L ? 'no ctx.registry.terrainLayers' : !L.glsl || !/\bmtPtGround\b/.test(L.glsl) ? 'MT_LAYER_GLSL without mtPtGround'
    : !(L.AB && L.AB.isTexture) ? 'no merged layer array (terrainLayers.AB)' : !L.noise ? 'no noise texture' : null;
  if (why) { PREP = { ok: false, why }; console.warn('[photomode] groundpt OFF:', why); return PREP; }
  const o = groundPtOpts(P);
  o.jn = o.patch && o.jnWanted && ext?.junction?.glsl && ext.junction.uniforms ? ext.junction : null;
  o.waterY = Number.isFinite(ctx?.layout?.WATER_Y) ? ctx.layout.WATER_Y : NaN;
  PM_GROUND_GLSL = groundPtGLSL(L, o);
  PREP = { ok: true, opts: o, texN: L.texN, relief: L.relief, glslLen: PM_GROUND_GLSL.length, patch: o.patch, junction: !!o.jn };
  return PREP;
}

/** session.js, next to the other pm uniforms (only when groundPtOn()) */
export function groundPtUniforms(mat) {
  mat.uniforms.pmGAB = { value: null };
  mat.uniforms.pmGNoiseL = { value: -1 };
  mat.uniforms.pmGSun = { value: new THREE.Vector3(0, 1, 0) };
  mat.uniforms.pmGFade = { value: new THREE.Vector4(...(PREP.opts?.fade || [0.0055, 0.009, 8, 10])) };
  mat.uniforms.pmGTexK = { value: 0.5 };
  mat.uniforms.pmGK = { value: 1 };
  if (PREP.opts?.patch) {   // GROUND V1 target patch (?gtarget): bound per build by groundPtBind
    mat.uniforms.pmGPatchA = { value: new THREE.Vector3() }; mat.uniforms.pmGPatchB = { value: new THREE.Vector3() };
    mat.uniforms.pmGPatchY = { value: new THREE.Vector4(0, 1, 1 / 1024, 0.002) };
    mat.uniforms.pmGPatchL = { value: [-1, -1, -1, 0] };
    if (PREP.opts.jn) { mat.uniforms.uJnP = PREP.opts.jn.uniforms.uJnP; mat.uniforms.uJnQ = PREP.opts.jn.uniforms.uJnQ; }
  }
}

/** session.js, after the texture arrays are built (per build): live textures / layer indices / sun -> uniforms; returns stats */
export function groundPtBind(mat, ctx, tex, gt = null, k = 1) {   // gt = the target patch of this build (gtarget.js buildTarget), or null; k = the group's strength for this picture
  if (!PREP.ok || !mat.uniforms.pmGAB) return null;
  const L = ctx.registry.terrainLayers, U = mat.uniforms;
  if (U.pmGK) U.pmGK.value = Number.isFinite(k) ? Math.min(1, Math.max(0, k)) : 1;
  U.pmGAB.value = L.AB;
  U.pmGNoiseL.value = Number.isInteger(tex?.groundNoiseLayer) && tex.groundNoiseLayer >= 0 ? tex.groundNoiseLayer : -1;
  U.pmGTexK.value = tex?.small && tex?.big ? tex.small / tex.big : 0.5;
  if (ctx.env?.lightDir) U.pmGSun.value.copy(ctx.env.lightDir).normalize();
  const inputs = (tex?.list || []).filter((t) => t.userData?.pmGroundIn).length;
  let patch = null;
  if (U.pmGPatchL) {
    const T = gt?.tiles || null, lay = (t) => (t && tex?.layerOf ? tex.layerOf(t) : -1);
    const L3 = T ? [lay(T.texH), lay(T.texAlbedo), lay(T.texOrm)] : [-1, -1, -1];
    const mk = parseInt(ctx.params?.get?.('pmgjn') ?? '', 10);   // per build (in-page ablations): junction classes ON, bit = contact's class id
    U.pmGPatchL.value = [L3[0], L3[1], L3[2], T && PREP.opts.jn ? (Number.isFinite(mk) ? Math.max(0, Math.min(255, mk)) : 15) : 0];   // default: contact's classes 0-3 (4 = tree: off until its look is fixed, ?pmgjn=31; 5 = crevice is not a ground junction)
    if (T) {
      U.pmGPatchA.value.set(T.aff[0], T.aff[1], T.aff[2]); U.pmGPatchB.value.set(T.aff[3], T.aff[4], T.aff[5]);
      U.pmGPatchY.value.set(T.y0, T.yRange, 1 / T.size, T.texelM);
    }
    patch = { layers: L3, mask: U.pmGPatchL.value[3], y0: T ? +T.y0.toFixed(4) : null, yRange: T ? +T.yRange.toFixed(4) : null };
  }
  return { ...PREP, k: U.pmGK ? U.pmGK.value : 1, opts: { ...PREP.opts, jn: !!PREP.opts.jn }, noiseL: U.pmGNoiseL.value, texK: U.pmGTexK.value, inputLayers: inputs, sun: U.pmGSun.value.toArray().map((v) => +v.toFixed(3)), patchBind: patch };
}
