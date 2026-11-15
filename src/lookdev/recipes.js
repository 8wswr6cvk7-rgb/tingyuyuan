// lookdev/recipes.js — the three prototype materials, height first (r7 stage-3 material prototype).
// Each recipe: { name, tile (m), seed, base (GLSL), steps [ scatter | fines | field ], ao, look (GLSL), ball }.
// Class codes (state.g):   0 humus fines   1 clod   2 crumb   3 mineral grain   4 leaf bit   5 twig   6 rootlet
//   7 black humus / charcoal bit   8 stone   9 compacted soil   10 sand / silt fines   11 moss crumb
//   20 bark plate   21 furrow wall (inner bark)   22 cross crack   23 furrow debris   24 lichen
// state.a for pieces placed before a fines step = extra (0..1) + floor(fines thickness in 0.1 mm) (see FOLD).

// ---------------------------------------------------------------------------------------------- shared GLSL
export const F = (v) => { const t = String(+v); return /[.e]/.test(t) ? t : t + '.0'; };   // JS number -> GLSL float literal
export const SOIL_LIB = /* glsl */`
float finesOf( float a ) { return floor( a ) * 1e-4; }
float extraOf( float a ) { return fract( a ); }
`;
// scatter-only helpers (need El / CELLS from the scatter pass)
export const SC_LIB = /* glsl */`
// centre jitter, size distribution skewed to small (pow), random orientation
void place( ivec2 cell, inout El e, float rlo, float rhi, float skew ) {
  e.c = 0.5 + ( rnd2( cell, 2u ) - 0.5 ) * 0.84;
  e.r = mix( rlo, rhi, pow( rnd( cell, 3u ), skew ) );
  e.rot = rnd( cell, 5u ) * TAU;
}
vec2 cellUv( ivec2 cell, vec2 c ) { return ( vec2( cell ) + c ) / float( CELLS ); }
`;

// leaf bits, twigs and rootlets are the same for both soils (densities differ)
export const leafBits = (cells, prob, per = 2) => ({ name: 'leaf bits', scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * 3 + k;
  if ( rnd( c2, 1u ) > ${F(prob)} ) return false;
  place( c2, e, 0.004, 0.014, 1.6 );
  e.shape = SH_FLAT; e.asp = mix( 1.0, 2.4, rnd( c2, 6u ) );
  e.hgt = mix( 0.00022, 0.0005, rnd( c2, 4u ) ); e.bend = mix( - 0.0006, 0.0022, rnd( c2, 7u ) );
  e.sharp = 5.0; e.stiff = 0.35; e.bury = mix( 0.4, 3.0, rnd( c2, 8u ) );   // thin: 'bury' in thicknesses -> partly under the crumbs
  e.cls = 4.0; e.tone = rnd( c2, 9u ); e.extra = rnd( c2, 10u ); e.rough = 0.0;
  return true;
}` } });
export const twigs = (cells, prob) => ({ name: 'twigs', scatter: { cells, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > ${F(prob)} ) return false;
  e.c = 0.5 + ( rnd2( cell, 2u ) - 0.5 ) * 0.6; e.rot = rnd( cell, 5u ) * TAU;
  e.shape = SH_CAPSULE; e.r = 0.012; e.asp = mix( 1.8, 4.2, rnd( cell, 6u ) );
  e.hgt = mix( 0.0009, 0.0024, rnd( cell, 4u ) ); e.bend = mix( - 0.003, 0.003, rnd( cell, 7u ) );
  e.bury = mix( 0.15, 0.5, rnd( cell, 8u ) ); e.cls = 5.0; e.tone = rnd( cell, 9u ); e.extra = rnd( cell, 10u );
  return true;
}` } });
export const rootlets = (cells, prob, per = 3) => ({ name: 'rootlets', scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * 4 + k;
  if ( rnd( c2, 1u ) > ${F(prob)} ) return false;
  e.c = 0.5 + ( rnd2( c2, 2u ) - 0.5 ) * 0.7; e.rot = rnd( c2, 5u ) * TAU;
  e.shape = SH_CAPSULE; e.r = 0.01; e.asp = mix( 2.0, 4.6, rnd( c2, 6u ) );
  e.hgt = mix( 0.00015, 0.00045, pow( rnd( c2, 4u ), 1.5 ) ); e.bend = mix( - 0.008, 0.008, rnd( c2, 7u ) );
  e.bury = mix( 0.2, 0.55, rnd( c2, 8u ) ); e.cls = 6.0; e.tone = rnd( c2, 9u ); e.extra = rnd( c2, 10u );
  return true;
}` } });

// ============================================================================================ 1. WET HUMUS SOIL
export const SOIL_WET = {
  name: 'soil_wet', label: '湿腐殖土', tile: 0.8, seed: 7,
  lib: SOIL_LIB, scLib: SC_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  h = 0.005 * fbm( uv, 3, 4, 1u ) + 0.0016 * fbm( uv, 20, 3, 2u );
  cls = 0.0; tone = fbm( uv, 40, 2, 3u ) * 0.5 + 0.5; extra = 0.0;
}`,
  steps: [
    // big aggregates: sparse, half sunk -> gentle mounds the crumbs pile on
    { name: 'aggregates', scatter: { cells: 26, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  vec2 cu = cellUv( cell, vec2( 0.5 ) );
  if ( rnd( cell, 1u ) > 0.55 + 0.3 * fbm( cu, 4, 2, 21u ) ) return false;
  place( cell, e, 0.009, 0.018, 1.5 );
  e.shape = rnd( cell, 12u ) < 0.5 ? SH_FACET : SH_ROUND; e.asp = mix( 1.0, 1.5, rnd( cell, 6u ) );
  e.hgt = e.r * mix( 0.4, 0.7, rnd( cell, 4u ) ); e.sharp = e.shape == SH_FACET ? mix( 0.7, 1.2, rnd( cell, 11u ) ) : mix( 0.5, 0.8, rnd( cell, 11u ) );
  e.bury = mix( 0.4, 0.7, rnd( cell, 7u ) ); e.rough = 1.6; e.cls = 1.0; e.tone = rnd( cell, 8u ); e.extra = rnd( cell, 9u );
  return true;
}` } },
    // the main crumb packing (6 - 14 mm): dense, lumpy (rounded clumps, some faceted)
    { name: 'crumbs', scatter: { cells: 52, per: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * 2 + k;
  if ( rnd( c2, 1u ) > 0.9 ) return false;
  place( c2, e, 0.0045, 0.0095, 1.2 );
  bool fac = rnd( c2, 12u ) < 0.4;
  e.shape = fac ? SH_FACET : SH_ROUND; e.sharp = fac ? mix( 0.8, 1.4, rnd( c2, 11u ) ) : mix( 0.45, 0.75, rnd( c2, 11u ) );
  e.asp = mix( 1.0, 1.5, rnd( c2, 6u ) ); e.hgt = e.r * mix( 0.6, 1.0, rnd( c2, 4u ) );
  e.bury = mix( 0.1, 0.4, rnd( c2, 7u ) ); e.rough = 2.4;
  e.cls = rnd( c2, 13u ) < 0.01 ? 7.0 : 2.0; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u );
  return true;
}` } },
    // small crumbs drop into the gaps of the packing
    { name: 'small crumbs', scatter: { cells: 200, per: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * 2 + k;
  if ( rnd( c2, 1u ) > 0.75 ) return false;
  place( c2, e, 0.0009, 0.0022, 1.3 );
  e.shape = rnd( c2, 12u ) < 0.5 ? SH_FACET : SH_ROUND; e.sharp = e.shape == SH_FACET ? 1.2 : 0.6;
  e.asp = mix( 1.0, 1.4, rnd( c2, 6u ) ); e.hgt = e.r * mix( 0.6, 1.0, rnd( c2, 4u ) );
  e.bury = mix( 0.15, 0.45, rnd( c2, 7u ) ); e.rough = 1.4;
  e.cls = rnd( c2, 13u ) < 0.01 ? 7.0 : 13.0; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u );   // gap crumbs: humus-dark
  return true;
}` } },
    leafBits(18, 0.3),
    twigs(7, 0.22),
    rootlets(9, 0.38),
    // short pale organic fibres (decayed plant matter): many, thin, curved
    { name: 'fibres', scatter: { cells: 64, per: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * 2 + k;
  if ( rnd( c2, 1u ) > 0.45 ) return false;
  e.c = 0.5 + ( rnd2( c2, 2u ) - 0.5 ) * 0.8; e.rot = rnd( c2, 5u ) * TAU;
  e.shape = SH_CAPSULE; e.r = 0.002; e.asp = mix( 1.0, 3.0, rnd( c2, 6u ) );
  e.hgt = mix( 0.00012, 0.00028, rnd( c2, 4u ) ); e.bend = mix( - 0.0015, 0.0015, rnd( c2, 7u ) );
  e.bury = mix( 0.1, 0.45, rnd( c2, 8u ) ); e.cls = 12.0; e.tone = rnd( c2, 9u ); e.extra = rnd( c2, 10u );
  return true;
}` } },
    { name: 'fines', fines: { f0: 0.0003, concave: 0.2, talus: 0.5, rate: 0.12, cls: 0, cover: 0.0006, passes: [[8, 40], [4, 50], [2, 60], [1, 90]] } },
    { name: 'loose crumbs', scatter: { cells: 150, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.4 ) return false;
  place( cell, e, 0.0007, 0.002, 1.5 );
  e.shape = rnd( cell, 12u ) < 0.5 ? SH_FACET : SH_ROUND; e.sharp = e.shape == SH_FACET ? 1.3 : 0.6;
  e.asp = mix( 1.0, 1.4, rnd( cell, 6u ) ); e.hgt = e.r * mix( 0.6, 1.0, rnd( cell, 4u ) );
  e.bury = mix( 0.15, 0.4, rnd( cell, 7u ) ); e.rough = 1.2;
  e.cls = rnd( cell, 13u ) < 0.01 ? 7.0 : 13.0; e.tone = rnd( cell, 8u ); e.extra = rnd( cell, 9u );
  return true;
}` } },
    { name: 'litter flakes', scatter: { cells: 240, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.55 ) return false;
  place( cell, e, 0.0006, 0.0016, 1.4 );
  e.shape = SH_FLAT; e.asp = mix( 1.0, 2.2, rnd( cell, 6u ) ); e.sharp = 4.0;
  e.hgt = mix( 0.00012, 0.0003, rnd( cell, 4u ) ); e.bend = mix( - 0.0002, 0.0005, rnd( cell, 7u ) );
  e.stiff = 0.2; e.bury = mix( 0.0, 1.5, rnd( cell, 8u ) ); e.rough = 0.0;
  e.cls = rnd( cell, 13u ) < 0.7 ? 13.0 : 4.0; e.tone = rnd( cell, 9u ); e.extra = rnd( cell, 10u );
  return true;
}` } },
    { name: 'grains', scatter: { cells: 420, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.08 ) return false;
  place( cell, e, 0.00022, 0.0006, 1.3 );
  e.shape = SH_ROUND; e.sharp = 0.6; e.hgt = e.r * 0.8; e.bury = 0.35; e.rough = 0.0;
  float t = rnd( cell, 13u );
  e.cls = t < 0.04 ? 3.0 : t < 0.06 ? 7.0 : 2.0; e.tone = rnd( cell, 8u ); e.extra = rnd( cell, 9u );
  return true;
}` } },
  ],
  ao: { rMicro: 0.0016, rMax: 0.02 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a ), F = finesOf( s.a );
  float v = 0.5 + 0.5 * fbm( uv, 160, 2, 41u );                  // in-piece mottling
  float big = fbm( uv, 6, 3, 42u );                               // patches: a little drier / redder here and there
  vec3 col; rough = 0.93;
  if ( c == 0 ) {          // wet humus fines filling the gaps
    col = mix( vec3( 0.024, 0.0135, 0.009 ), vec3( 0.040, 0.023, 0.015 ), t ); rough = 0.84;
  } else if ( c == 1 ) {   // aggregates: dark brown, a few greyer clay lumps
    col = mix( vec3( 0.042, 0.023, 0.014 ), vec3( 0.074, 0.042, 0.026 ), t );
    if ( x > 0.9 ) col = mix( col, vec3( 0.06, 0.045, 0.034 ), 0.5 );
    col *= 0.85 + 0.3 * v; rough = 0.95;
  } else if ( c == 2 ) {   // crumbs: reddish dark brown, each its own tone
    col = mix( vec3( 0.044, 0.023, 0.0135 ), vec3( 0.095, 0.052, 0.031 ), t );
    col *= 0.85 + 0.3 * v; rough = 0.94;
  } else if ( c == 3 ) {   // mineral grains: pale sand, grey, a few quartz
    col = t < 0.6 ? vec3( 0.12, 0.09, 0.07 ) : t < 0.95 ? vec3( 0.085, 0.075, 0.068 ) : vec3( 0.25, 0.23, 0.2 );
    col *= 0.75 + 0.5 * x; rough = 0.75;
  } else if ( c == 4 ) {   // decaying leaf bits: black-brown, rust, a few pale skeletons
    col = t < 0.5 ? vec3( 0.026, 0.016, 0.01 ) : t < 0.8 ? vec3( 0.06, 0.032, 0.016 ) : t < 0.95 ? vec3( 0.085, 0.055, 0.028 ) : vec3( 0.12, 0.095, 0.06 );
    col *= 0.75 + 0.5 * v; rough = 0.92;
  } else if ( c == 5 ) {   // twigs: grey-brown bark
    col = mix( vec3( 0.045, 0.034, 0.026 ), vec3( 0.085, 0.066, 0.05 ), t ) * ( 0.8 + 0.4 * v ); rough = 0.88;
  } else if ( c == 6 ) {   // rootlets: tan / ochre, some dark
    col = t < 0.5 ? vec3( 0.085, 0.055, 0.032 ) : vec3( 0.05, 0.032, 0.02 ); col *= 0.8 + 0.4 * x; rough = 0.8;
  } else if ( c == 13 ) {  // small crumbs in the gaps: close to the humus, a little lighter
    col = mix( vec3( 0.026, 0.015, 0.0095 ), vec3( 0.05, 0.029, 0.019 ), t ) * ( 0.85 + 0.3 * v ); rough = 0.92;
  } else if ( c == 12 ) {  // pale decayed plant fibres
    col = mix( vec3( 0.07, 0.045, 0.027 ), vec3( 0.12, 0.08, 0.048 ), t ) * ( 0.85 + 0.3 * x ); rough = 0.85;
  } else {                 // black humus / charcoal
    col = vec3( 0.013, 0.011, 0.010 ) * ( 0.8 + 0.6 * t ); rough = 0.9;
  }
  col *= 1.0 + 0.12 * big;
  // thin fines film on a piece tints it toward the humus colour
  if ( c != 0 ) col = mix( col, vec3( 0.03, 0.019, 0.013 ), smoothstep( 0.0, 0.0004, F ) * 0.7 );
  // curvature: convex edges drier = lighter, concave = darker; micro AO (pores below the mesh)
  float cv = ao.b, cf = ao.a;
  col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.16 - clamp( cf / 0.0006, 0.0, 1.0 ) * 0.15;
  col *= 1.0 + clamp( - cv / 0.0015, 0.0, 1.0 ) * 0.25;           // tops of the lumps drier, lighter
  col *= pow( ao.r, 1.1 );
  // wet: lows hold water (darker, satin); a few wet grains glint
  float low = smoothstep( 0.0, 0.003, cv );
  col *= 1.0 - 0.18 * low;
  rough = mix( rough, 0.62, low * 0.6 );
  if ( ( c == 2 || c == 1 ) && x > 0.96 ) rough = 0.62;     // faint wet satin on a few crumbs
  alb = col;
}`,
  ball: { mapping: 'triplanar', R: 0.25 },
};

// ============================================================================================ 2. GRAVEL / PATH SOIL
// a compacted beige-grey path soil with graded, mostly pale angular limestone chips (a few grey / dark / buff / rust),
// partly buried by the silt that settled between them, a few loose chips on top, twigs.
export const STONE_LOOK = /* glsl */`
vec3 stoneCol( float t, float x, vec2 uv ) {
  vec3 c = t < 0.55 ? mix( vec3( 0.105, 0.098, 0.086 ), vec3( 0.165, 0.155, 0.137 ), x )   // pale limestone
         : t < 0.82 ? mix( vec3( 0.068, 0.064, 0.058 ), vec3( 0.1, 0.094, 0.084 ), x )     // mid grey
         : t < 0.92 ? vec3( 0.055, 0.054, 0.052 ) * ( 0.8 + 0.4 * x )                      // dark grey
         : t < 0.98 ? mix( vec3( 0.15, 0.12, 0.085 ), vec3( 0.2, 0.16, 0.11 ), x )          // buff sandstone
         : vec3( 0.13, 0.075, 0.045 ) * ( 0.8 + 0.4 * x );                                  // rust
  float sp = fbm( uv, 900, 2, 51u );                       // speckle / mineral grain inside a stone
  c *= 0.9 + 0.2 * sp;
  return c;
}`;
const chips = (name, cells, per, prob, rlo, rhi, bury, angular = 0.75, clump = 0.6) => ({ name, scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k;
  vec2 cu = cellUv( cell, vec2( 0.5 ) );
  float dens = mix( 1.0, smoothstep( -0.25, 0.35, fbm( cu, 5, 3, 61u ) ), ${F(clump)} );   // stone-rich and bare patches
  if ( rnd( c2, 1u ) > ${F(prob)} * dens ) return false;
  place( c2, e, ${F(rlo)}, ${F(rhi)}, 1.5 );
  bool ang = rnd( c2, 12u ) < ${F(angular)};
  e.shape = ang ? SH_FACET : SH_ROUND; e.sharp = ang ? mix( 1.0, 2.0, rnd( c2, 11u ) ) : mix( 0.35, 0.6, rnd( c2, 11u ) );
  e.asp = mix( 1.0, 1.7, rnd( c2, 6u ) ); e.hgt = e.r * mix( 0.55, 0.95, rnd( c2, 4u ) );
  e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 7u ) ); e.cls = 8.0; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u ); e.rough = 0.5;
  return true;
}` } });
export const SOIL_GRAVEL = {
  name: 'soil_gravel', label: '砾石土 / 夯实路面土', tile: 0.8, seed: 19,
  lib: SOIL_LIB + STONE_LOOK, scLib: SC_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  h = 0.004 * fbm( uv, 3, 4, 1u ) + 0.0008 * fbm( uv, 36, 3, 2u );
  cls = 9.0; tone = fbm( uv, 24, 3, 3u ) * 0.5 + 0.5; extra = 0.0;
}`,
  steps: [
    chips('stones L', 14, 1, 0.55, 0.009, 0.022, [0.3, 0.55], 0.55, 0.85),
    chips('stones M', 44, 2, 0.65, 0.003, 0.008, [0.25, 0.5], 0.6, 0.85),
    chips('stones S', 130, 2, 0.8, 0.0011, 0.0028, [0.2, 0.45], 0.65, 0.4),
    chips('grit', 330, 1, 0.92, 0.0004, 0.0012, [0.1, 0.35], 0.75, 0.15),
    chips('grit 2', 520, 1, 0.7, 0.00025, 0.0007, [0.1, 0.35], 0.8, 0.1),
    twigs(6, 0.55),
    rootlets(9, 0.35, 2),
    { name: 'fines', fines: { f0: 0.0005, concave: 0.25, talus: 0.42, rate: 0.12, cls: 10, cover: 0.0006, passes: [[8, 40], [4, 50], [2, 60], [1, 90]] } },
    chips('loose chips', 40, 1, 0.22, 0.0018, 0.006, [0.0, 0.2]),
    { name: 'sand', scatter: { cells: 420, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.65 ) return false;
  place( cell, e, 0.0002, 0.00055, 1.3 );
  e.shape = SH_ROUND; e.sharp = 0.6; e.hgt = e.r * 0.8; e.bury = 0.3; e.rough = 0.0;
  e.cls = rnd( cell, 13u ) < 0.25 ? 3.0 : 8.0; e.tone = rnd( cell, 8u ) * 0.8 + 0.2; e.extra = rnd( cell, 9u );
  return true;
}` } },
  ],
  ao: { rMicro: 0.0016, rMax: 0.02 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a ), F = finesOf( s.a );
  float v = 0.5 + 0.5 * fbm( uv, 120, 2, 41u );
  float damp = smoothstep( 0.0, 0.4, fbm( uv, 7, 4, 43u ) + 0.35 * fbm( uv, 3, 2, 45u ) );   // darker damp / organic patches
  vec3 col; rough = 0.93;
  vec3 soilA = vec3( 0.062, 0.048, 0.032 ), soilB = vec3( 0.102, 0.081, 0.054 );
  float mm = 0.5 + 0.5 * fbm( uv, 700, 2, 49u );
  if ( c == 9 ) { col = mix( soilA, soilB, t ) * ( 0.85 + 0.3 * v ) * ( 0.8 + 0.4 * mm ); rough = 0.95; }
  else if ( c == 10 ) { col = mix( soilA * 1.05, soilB * 1.08, t ) * ( 0.9 + 0.2 * v ) * ( 0.8 + 0.4 * mm ); rough = 0.96; }
  else if ( c == 8 ) { col = stoneCol( t, x, uv ); rough = 0.68 + 0.2 * x; }
  else if ( c == 3 ) { col = t < 0.5 ? vec3( 0.12, 0.1, 0.075 ) : vec3( 0.09, 0.085, 0.078 ); col *= 0.75 + 0.5 * x; rough = 0.8; }
  else if ( c == 4 ) { col = t < 0.5 ? vec3( 0.06, 0.04, 0.024 ) : t < 0.85 ? vec3( 0.12, 0.085, 0.045 ) : vec3( 0.17, 0.14, 0.09 ); col *= 0.75 + 0.5 * v; rough = 0.82; }
  else if ( c == 5 ) { col = mix( vec3( 0.04, 0.032, 0.025 ), vec3( 0.085, 0.068, 0.05 ), t ) * ( 0.8 + 0.4 * v ); rough = 0.88; }
  else if ( c == 6 ) { col = mix( vec3( 0.06, 0.042, 0.027 ), vec3( 0.11, 0.08, 0.05 ), t ) * ( 0.8 + 0.4 * x ); rough = 0.85; }
  else { col = vec3( 0.1, 0.085, 0.07 ); }
  // dust / silt film on stones and twigs that the fines nearly buried
  if ( c == 8 || c == 3 ) col = mix( col, soilB * 1.15, 0.12 + 0.55 * ( 1.0 - ao.g ) + 0.3 * smoothstep( 0.0003, 0.0008, F ) );   // dust in the crevices, tops cleaner
  float dry = smoothstep( 0.1, 0.5, fbm( uv + 0.31, 5, 3, 44u ) );
  if ( c == 9 || c == 10 ) { col *= mix( vec3( 1.0 ), vec3( 0.52, 0.47, 0.4 ), damp ); col = mix( col, col * vec3( 1.22, 1.18, 1.1 ), dry * ( 1.0 - damp ) ); }
  else col *= mix( 1.0, 0.9, damp );
  float cf = ao.a;
  col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.18 - clamp( cf / 0.0006, 0.0, 1.0 ) * 0.12;
  col *= pow( ao.r, 1.1 );
  alb = col;
}`,
  ball: { mapping: 'triplanar', R: 0.25 },
};

// ============================================================================================ 3. CAMPHOR BARK
// tile 0.6 m around (x) by 0.6 m along the stem (y). Deep irregular LONGITUDINAL furrows (an elongated voronoi
// network, so ridges split and merge), ridges cracked across into plates, flaky / fibrous plate tops, debris in the
// furrows, a little lichen. Matte.
const BARK_LIB = SOIL_LIB;
export const BARK_CAMPHOR = {
  name: 'bark_camphor', label: '樟树皮', tile: 0.6, seed: 5,
  lib: BARK_LIB + /* glsl */`
#define NR 36
// one ridge / furrow / plate evaluation, shared by base() and look()
float barkSp() { return uTile / float( NR ); }
`,
  scLib: SC_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  float sp = barkSp();                                     // ridge spacing (m), 17.6 mm
  // meandering LONGITUDINAL furrows: lines X = integer of a warped coordinate (warp varies mostly along the stem)
  float W = 1.05 * fbmA( uv, ivec2( 3, 3 ), 3, 5u, 0.5 ) + 0.3 * fbmA( uv, ivec2( 8, 7 ), 2, 6u, 0.5 )
          + 0.08 * fbmA( uv, ivec2( 34, 70 ), 3, 7u, 0.55 );
  float X = uv.x * float( NR ) + W;
  float i0 = floor( X + 0.5 ), dx = X - i0;               // nearest furrow line, ridge units from it
  int fi = int( mod( i0, float( NR ) ) );
  float j = floor( X ), fx = X - j;                        // ridge id, 0..1 across the ridge
  int ri = int( mod( j, float( NR ) ) );
  // each furrow fades out (two ridges merge) and comes back along the stem; width and depth vary along it
  float fstr = smoothstep( 0.3, 0.56, vn1( fi, uv.y, 5, 8u ) * 0.55 + vn1( fi, uv.y, 17, 9u ) * 0.45 );
  float fw = mix( 0.001, 0.0034, pow( vn1( fi, uv.y, 9, 10u ), 1.3 ) );   // half width at the top (m)
  float fd = mix( 0.006, 0.011, vn1( fi, uv.y, 7, 11u ) );       // depth (m)
  // ragged, chipped plate edges along the furrow
  float rag = 0.0016 * fbmA( uv, ivec2( 50, 110 ), 3, 12u, 0.55 ) + 0.0005 * fbmA( uv, ivec2( 200, 300 ), 2, 14u, 0.5 );
  float e = abs( dx ) * sp + rag;
  float cut = fd * fstr * pow( 1.0 - smoothstep( 0.0, fw, e ), 0.8 );   // steep furrow walls, sharp plate edges
  float X2 = X * 2.0 + 0.5 + 0.35 * fbmA( uv, ivec2( 12, 20 ), 2, 46u, 0.5 );
  float i2 = floor( X2 + 0.5 ); int fi2 = int( mod( i2, float( NR * 2 ) ) );
  float e2 = abs( X2 - i2 ) * sp * 0.5 + 0.5 * rag;
  float f2 = smoothstep( 0.55, 0.75, vn1( fi2 + 300, uv.y, 11, 47u ) ) * ( 1.0 - 0.7 * smoothstep( 0.0, 0.002, fw - e ) );
  cut = max( cut, fd * 0.45 * f2 * pow( 1.0 - smoothstep( 0.0, 0.0011, e2 ), 0.9 ) );
  // cross cracks: per ridge count (periodic), tilt, irregular course; partial or full across the ridge
  int NC = 20 + int( rnd( ivec2( ri, 0 ), 5u ) * 17.0 );       // 20 - 36 plates per 0.6 m: 17 - 30 mm long
  float tilt = ( rnd( ivec2( ri, 1 ), 6u ) - 0.5 ) * 0.7;
  float cy = uv.y * float( NC ) + rnd( ivec2( ri, 2 ), 7u ) + 1.1 * ( vn1( ri + 77, uv.y, NC / 2, 50u ) - 0.5 ) + ( fx - 0.5 ) * tilt
           + 0.22 * fbmA( uv, ivec2( 34, 60 ), 3, 13u, 0.55 ) + 0.06 * fbmA( uv, ivec2( 140, 90 ), 2, 41u, 0.5 );
  float ci = mod( floor( cy ), float( NC ) ), cf = fract( cy );
  ivec2 crk = ivec2( ri * 64 + int( ci ), 3 );
  float present = step( 0.2, rnd( crk, 14u ) );
  bool fromL = rnd( crk, 15u ) < 0.5;
  float L = mix( 0.35, 1.2, rnd( crk, 16u ) );
  float along = fromL ? fx : 1.0 - fx;
  float actv = present * smoothstep( L + 0.03, L - 0.03, along );
  float dcr = min( cf, 1.0 - cf ) * uTile / float( NC );
  float cw = mix( 0.0007, 0.0018, rnd( crk, 17u ) ) * ( 0.85 + 0.3 * fbmA( uv, ivec2( 120, 40 ), 2, 19u, 0.5 ) ) * ( rnd( crk, 40u ) < 0.15 ? 1.6 : 1.0 );
  float crack = actv * pow( 1.0 - smoothstep( 0.0, max( cw, 0.0002 ), dcr ), 1.2 );
  float cD = fd * mix( 0.5, 1.0, rnd( crk, 18u ) );
  // plates: rounded blocks (centre higher than the cracked ends), own thickness, shingle tilt (lower edge lifting)
  ivec2 pid = ivec2( ri * 64 + int( ci ), 4 );
  float pOff = ( rnd( pid, 20u ) - 0.5 ) * 0.0016;
  float block = 0.0009 * sin( 3.14159 * cf ) + 0.0005 * ( 1.0 - pow( 2.0 * fx - 1.0, 2.0 ) );
  float shing = rnd( pid, 21u ) < 0.3 ? ( 1.0 - cf ) * mix( 0.0003, 0.0012, rnd( pid, 22u ) ) : 0.0;
  vec2 pq = uv + vec2( rnd( pid, 23u ), rnd( pid, 24u ) );
  // flaky layered tops: thresholded noise terraces with ragged outlines + a bumpy, crumbly surface
  // flaky layers: thresholded noise islands (raised scales with sharp, ragged edges), two layers
  float fl1 = fbmA( pq, ivec2( 60, 30 ), 4, 25u, 0.6 ), fl2 = fbmA( pq + 0.37, ivec2( 110, 50 ), 3, 32u, 0.6 );
  float flake = 0.0005 * smoothstep( 0.02, 0.06, fl1 - 0.05 ) + 0.00035 * smoothstep( 0.02, 0.05, fl2 - 0.1 );
  float grain = fbmA( pq, ivec2( 520, 300 ), 3, 33u, 0.55 );   // granular cork roughness ~1 mm
  float bump = 0.0013 * fbmA( pq, ivec2( 70, 36 ), 4, 30u, 0.58 ) + 0.0004 * fbmA( pq, ivec2( 260, 140 ), 3, 31u, 0.5 );
  float fib = fbmA( uv, ivec2( 400, 24 ), 3, 26u, 0.6 );   // fibres along the stem
  // fibrous micro-fissures on the plate tops: short wandering lines along the stem (ridged noise), in segments
  float rf = 1.0 - abs( fbmA( pq, ivec2( 110, 20 ), 3, 36u, 0.5 ) );
  float fis = smoothstep( 0.9, 0.975, rf ) * smoothstep( 0.05, 0.4, fbmA( pq, ivec2( 36, 12 ), 2, 37u, 0.5 ) + 0.2 );
  float wall = 1.0 - smoothstep( fw * 0.5, fw * 1.3, e );      // inside the furrow
  h = 0.013 + block + pOff + shing + ( flake + bump - 0.0008 * fis + 0.0005 * grain ) * ( 1.0 - wall ) + 0.0001 * fib;
  h += 0.0002 * fib * wall;                                    // exposed fibres in the furrow walls
  h -= cut;
  h -= crack * cD * ( 1.0 - wall );
  h += 0.0007 * fbmA( uv, ivec2( 10, 10 ), 3, 28u, 0.5 );
  float depthF = clamp( cut / max( fd, 1e-4 ) + crack * 0.7 + fis * 0.35 * ( 1.0 - wall ), 0.0, 0.999 );
  cls = crack > 0.35 && wall < 0.5 ? 22.0 : depthF > 0.3 ? 21.0 : 20.0;
  tone = rnd( pid, 29u );
  extra = depthF;
}`,
  steps: [
    { name: 'debris', fines: { f0: 0.00025, concave: 0.5, talus: 0.8, rate: 0.1, cls: 23, cover: 0.0009, passes: [[4, 30], [2, 40], [1, 60]] } },
    // lichen crusts on exposed plate tops: organic outlines from thresholded noise, thin, drape the relief
    { name: 'lichen', field: /* glsl */`
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy ); vec4 s = texelFetch( tS, px, 0 );
  vec2 uv = ( vec2( px ) + 0.5 ) / float( uN );
  float patchv = fbmA( uv, ivec2( 3, 2 ), 3, 31u, 0.5 );
  float m = fbmA( uv, ivec2( 36, 24 ), 4, 32u, 0.55 ) + 0.7 * patchv - 0.62;
  float topx = 1.0 - smoothstep( 0.08, 0.3, fract( s.a ) );
  float lich = smoothstep( 0.0, 0.03, m ) * topx;
  if ( lich > 0.5 ) {
    s.r += 0.00012 + 0.00008 * fbm( uv, 300, 2, 33u );
    s.g = 24.0; s.b = 0.5 + 0.5 * fbmA( uv, ivec2( 60, 60 ), 2, 34u, 0.5 ); s.a = floor( s.a ) + clamp( m * 4.0, 0.0, 0.99 );
  }
  gl_FragColor = s;
}` },
  ],
  ao: { rMicro: 0.0016, rMax: 0.02 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a ), F = finesOf( s.a );
  float v = 0.5 + 0.5 * fbmA( uv, ivec2( 160, 30 ), 3, 41u, 0.55 );
  float big = fbmA( uv, ivec2( 4, 3 ), 3, 42u, 0.5 );
  vec3 col; rough = 0.95;
  // camphor outer bark (香樟: yellow-brown to grey-brown): weathered plate tops, warm brown flanks, dark reddish furrows
  vec3 top = mix( vec3( 0.185, 0.13, 0.064 ), vec3( 0.24, 0.18, 0.096 ), smoothstep( 0.2, 0.9, t ) );
  top = mix( top, vec3( 0.18, 0.155, 0.115 ), 0.25 * smoothstep( 0.65, 1.0, t ) );   // some greyer weathered plates
  top *= 0.78 + 0.44 * v; top *= 1.0 + 0.12 * big;
  top *= 0.82 + 0.36 * ( 0.5 + 0.5 * fbmA( uv, ivec2( 480, 300 ), 2, 49u, 0.5 ) );   // crusty mm-scale mottling
  // mottling of the outer bark: darker weathered spots, small pale flecks, a few rusty patches
  float spot = smoothstep( 0.15, 0.45, fbmA( uv, ivec2( 48, 30 ), 3, 43u, 0.55 ) );
  float fleck = smoothstep( 0.55, 0.75, fbmA( uv, ivec2( 220, 160 ), 2, 44u, 0.5 ) );
  float rust = smoothstep( 0.3, 0.6, fbmA( uv, ivec2( 20, 12 ), 3, 45u, 0.5 ) );
  float red = smoothstep( 0.6, 0.78, fbmA( uv, ivec2( 260, 120 ), 2, 48u, 0.5 ) );
  top *= 1.0 - 0.3 * spot; top = mix( top, top * 1.35 + 0.02, fleck * 0.6 ); top = mix( top, top * vec3( 1.15, 0.85, 0.7 ), rust * 0.5 );
  top = mix( top, vec3( 0.12, 0.055, 0.03 ), red * 0.55 );   // reddish inner-bark flecks where the outer flakes chipped off
  vec3 mid = vec3( 0.12, 0.076, 0.041 ) * ( 0.85 + 0.3 * v );
  vec3 deep = vec3( 0.095, 0.058, 0.031 ) * ( 0.85 + 0.3 * v );
  if ( c == 20 || c == 21 ) col = x < 0.5 ? mix( top, mid, smoothstep( 0.0, 0.5, x ) ) : mix( mid, deep, smoothstep( 0.5, 1.0, x ) );
  else if ( c == 22 ) col = vec3( 0.11, 0.06, 0.032 ) * ( 0.8 + 0.4 * v );          // fresh crack faces: reddish
  else if ( c == 23 ) col = vec3( 0.06, 0.04, 0.025 );                                // dark debris in the furrows
  else { col = mix( vec3( 0.16, 0.16, 0.085 ), vec3( 0.19, 0.19, 0.1 ), t ) * ( 0.85 + 0.3 * x ); rough = 0.97; }   // lichen crust (yellow-green)
  float cf = ao.a;
  col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.42 - clamp( cf / 0.0005, 0.0, 1.0 ) * 0.25;
  col *= pow( ao.r, 0.9 );
  alb = col;
}`,
  ball: { mapping: 'uv', R: 0.6 / Math.PI, repU: 2, repV: 1 },
};

export const RECIPES = { soil_wet: SOIL_WET, soil_gravel: SOIL_GRAVEL, bark_camphor: BARK_CAMPHOR };
