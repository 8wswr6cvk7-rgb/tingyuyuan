// lookdev/terrain_recipes.js — r7 s3 matint (M2): the GAME variants of the prototype soils (recipes.js), generated at load by
// src/modules/terrain/matpack.js into the terrain ground arrays (?mtsoil=1). Same element / fines / AO / look pipeline as the
// prototype (matgen.js), with the prototype's open gaps closed (shots/r7/s3/matproto/review.txt, gaps.json):
//   humus  : finer and more fibrous, lower lump contrast (smaller flatter crumbs, more fines in the gaps, more fibres / flakes,
//            gap colour lifted: the prototype's p10 was 0.009 vs the reference 0.023)
//   gravel : grit clumped into patches (no 'sandpaper' carpet), stones less dusted and less buried (distinct, own shadows),
//            about a third darker (prototype median 0.198 vs reference 0.147), more twigs / organic bits / damp patches
//   silt   : NEW pond-floor / bank mud (silted rounded pebbles, sunk leaves, algal film) for layer 2
//   litter : NEW whole fallen leaves (SH_LEAF) piled on humus, for the wind / water drifts of the layer logic (array layer 4)
// Class codes as recipes.js. Every recipe: tile 0.8 m, seamless.
import { F, SOIL_LIB, SC_LIB, leafBits, twigs, rootlets, STONE_LOOK } from './recipes.js';

// look 4 (client 11-04: the 'shell' is one smooth uniform BRDF): per-component reflectance in the roughness channel of the same texel
// stack whose normal is the composite of every component. RG( look-3 value, component value ): matpack.js defines MT_REFL_GEN on
// ?mtrefl pages (default with ?mtsoil, =0 = the look-3 roughness). Dry crumb tops matte, fines satin, quartz / grit sparkle, leaf
// bits / litter waxy, fibres in between; the WET gloss (water held in the micro-hollows) is added by the ground shader.
export const RG_LIB = '#ifdef MT_REFL_GEN\n#define RG( a, b ) ( b )\n#else\n#define RG( a, b ) ( a )\n#endif\n';

// ------------------------------------------------------------------------------------------------------- shared steps
export const crumbStep = (name, cells, per, prob, rlo, rhi, hlo, hhi, bury, rough, cls) => ({ name, scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k;
  if ( rnd( c2, 1u ) > ${F(prob)} ) return false;
  place( c2, e, ${F(rlo)}, ${F(rhi)}, 1.3 );
  bool fac = rnd( c2, 12u ) < 0.4;
  e.shape = fac ? SH_FACET : SH_ROUND; e.sharp = fac ? mix( 0.7, 1.2, rnd( c2, 11u ) ) : mix( 0.45, 0.7, rnd( c2, 11u ) );
  e.asp = mix( 1.0, 1.5, rnd( c2, 6u ) ); e.hgt = e.r * mix( ${F(hlo)}, ${F(hhi)}, rnd( c2, 4u ) );
  e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 7u ) ); e.rough = ${F(rough)};
  e.cls = rnd( c2, 13u ) < 0.01 ? 7.0 : ${F(cls)}; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u );
  return true;
}` } });
// thin curved decayed-plant fibres (the 'fibrous' humus of the reference)
export const fibres = (cells, per, prob, alo, ahi) => ({ name: 'fibres', scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k;
  if ( rnd( c2, 1u ) > ${F(prob)} ) return false;
  e.c = 0.5 + ( rnd2( c2, 2u ) - 0.5 ) * 0.8; e.rot = rnd( c2, 5u ) * TAU;
  e.shape = SH_CAPSULE; e.r = mix( 0.0014, 0.0024, rnd( c2, 3u ) ); e.asp = mix( ${F(alo)}, ${F(ahi)}, rnd( c2, 6u ) );
  e.hgt = mix( 0.0001, 0.00024, rnd( c2, 4u ) ); e.bend = mix( - 0.0018, 0.0018, rnd( c2, 7u ) );
  e.bury = mix( 0.15, 0.55, rnd( c2, 8u ) ); e.cls = 12.0; e.tone = rnd( c2, 9u ); e.extra = rnd( c2, 10u );
  return true;
}` } });
export const flakes = (cells, prob, rlo, rhi) => ({ name: 'litter flakes', scatter: { cells, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > ${F(prob)} ) return false;
  place( cell, e, ${F(rlo)}, ${F(rhi)}, 1.4 );
  e.shape = SH_FLAT; e.asp = mix( 1.0, 2.4, rnd( cell, 6u ) ); e.sharp = 4.0;
  e.hgt = mix( 0.0001, 0.00026, rnd( cell, 4u ) ); e.bend = mix( - 0.0002, 0.0005, rnd( cell, 7u ) );
  e.stiff = 0.2; e.bury = mix( 0.0, 1.6, rnd( cell, 8u ) ); e.rough = 0.0;
  e.cls = rnd( cell, 13u ) < 0.7 ? 13.0 : 4.0; e.tone = rnd( cell, 9u ); e.extra = rnd( cell, 10u );
  return true;
}` } });

// ============================================================================================ 1. HUMUS (layer 0)
export const T_HUMUS = {
  name: 'mt_humus', label: '湿腐殖土 (园内)', tile: 0.8, seed: 7,
  lib: RG_LIB + SOIL_LIB, scLib: SC_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  h = 0.004 * fbm( uv, 3, 4, 1u ) + 0.0012 * fbm( uv, 20, 3, 2u );
  cls = 0.0; tone = fbm( uv, 40, 2, 3u ) * 0.5 + 0.5; extra = 0.0;
}`,
  steps: [
    { name: 'aggregates', scatter: { cells: 22, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  vec2 cu = cellUv( cell, vec2( 0.5 ) );
  if ( rnd( cell, 1u ) > 0.35 + 0.3 * fbm( cu, 4, 2, 21u ) ) return false;
  place( cell, e, 0.008, 0.016, 1.5 );
  e.shape = rnd( cell, 12u ) < 0.5 ? SH_FACET : SH_ROUND; e.asp = mix( 1.0, 1.6, rnd( cell, 6u ) );
  e.hgt = e.r * mix( 0.22, 0.4, rnd( cell, 4u ) ); e.sharp = e.shape == SH_FACET ? mix( 0.6, 1.0, rnd( cell, 11u ) ) : mix( 0.5, 0.8, rnd( cell, 11u ) );
  e.bury = mix( 0.5, 0.8, rnd( cell, 7u ) ); e.rough = 1.6; e.cls = 1.0; e.tone = rnd( cell, 8u ); e.extra = rnd( cell, 9u );
  return true;
}` } },
    // finer, flatter crumb packing (3 - 6.5 mm, was 4.5 - 9.5): less 'lumpy'
    crumbStep('crumbs', 72, 2, 0.88, 0.003, 0.0065, 0.42, 0.75, [0.15, 0.45], 2.2, 2),
    crumbStep('small crumbs', 220, 2, 0.75, 0.0008, 0.002, 0.5, 0.9, [0.15, 0.45], 1.4, 13),
    leafBits(22, 0.42),
    twigs(7, 0.24),
    rootlets(10, 0.5),
    fibres(90, 2, 0.75, 2.0, 5.0),
    { name: 'fines', fines: { f0: 0.00042, concave: 0.25, talus: 0.5, rate: 0.12, cls: 0, cover: 0.0006, passes: [[8, 40], [4, 50], [2, 60], [1, 90]] } },
    crumbStep('loose crumbs', 150, 1, 0.35, 0.0007, 0.0018, 0.6, 1.0, [0.15, 0.4], 1.2, 13),
    flakes(260, 0.75, 0.0006, 0.0018),
    fibres(140, 1, 0.5, 1.5, 3.5),
    { name: 'grains', scatter: { cells: 420, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.06 ) return false;
  place( cell, e, 0.00022, 0.0006, 1.3 );
  e.shape = SH_ROUND; e.sharp = 0.6; e.hgt = e.r * 0.8; e.bury = 0.35; e.rough = 0.0;
  float t = rnd( cell, 13u );
  e.cls = t < 0.03 ? 3.0 : t < 0.05 ? 7.0 : 2.0; e.tone = rnd( cell, 8u ); e.extra = rnd( cell, 9u );
  return true;
}` } },
  ],
  ao: { rMicro: 0.0016, rMax: 0.02 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a ), F = finesOf( s.a );
  float v = 0.5 + 0.5 * fbm( uv, 160, 2, 41u );
  float big = fbm( uv, 6, 3, 42u );
  vec3 col; rough = 0.93;
  if ( c == 0 ) { col = mix( vec3( 0.031, 0.019, 0.0125 ), vec3( 0.047, 0.029, 0.019 ), t ); rough = RG( 0.86, 0.8 ); }   // gap fines lifted (p10)
  else if ( c == 1 ) { col = mix( vec3( 0.042, 0.025, 0.016 ), vec3( 0.066, 0.039, 0.025 ), t ); if ( x > 0.9 ) col = mix( col, vec3( 0.058, 0.045, 0.034 ), 0.5 ); col *= 0.9 + 0.2 * v; rough = 0.95; }
  else if ( c == 2 ) { col = mix( vec3( 0.042, 0.024, 0.015 ), vec3( 0.078, 0.045, 0.028 ), t ); col *= 0.9 + 0.2 * v; rough = RG( 0.94, 0.96 ); }
  else if ( c == 3 ) { col = t < 0.6 ? vec3( 0.11, 0.085, 0.066 ) : t < 0.95 ? vec3( 0.08, 0.071, 0.064 ) : vec3( 0.2, 0.185, 0.16 ); col *= 0.75 + 0.5 * x; rough = RG( 0.8, t < 0.6 ? 0.55 : 0.28 ); }
  else if ( c == 4 ) { col = t < 0.5 ? vec3( 0.028, 0.018, 0.011 ) : t < 0.8 ? vec3( 0.058, 0.032, 0.017 ) : t < 0.95 ? vec3( 0.08, 0.052, 0.027 ) : vec3( 0.105, 0.083, 0.053 ); col *= 0.8 + 0.4 * v; rough = RG( 0.92, 0.5 ); }
  else if ( c == 5 ) { col = mix( vec3( 0.045, 0.034, 0.026 ), vec3( 0.08, 0.062, 0.047 ), t ) * ( 0.8 + 0.4 * v ); rough = RG( 0.9, 0.75 ); }
  else if ( c == 6 ) { col = t < 0.5 ? vec3( 0.075, 0.049, 0.029 ) : vec3( 0.048, 0.031, 0.02 ); col *= 0.8 + 0.4 * x; rough = RG( 0.85, 0.7 ); }
  else if ( c == 13 ) { col = mix( vec3( 0.03, 0.018, 0.012 ), vec3( 0.052, 0.031, 0.02 ), t ) * ( 0.9 + 0.2 * v ); rough = 0.92; }
  else if ( c == 12 ) { col = mix( vec3( 0.052, 0.034, 0.021 ), vec3( 0.088, 0.06, 0.037 ), t ) * ( 0.85 + 0.3 * x ); rough = RG( 0.88, 0.65 ); }   // fibres: less pale than the prototype
  else { col = vec3( 0.014, 0.012, 0.011 ) * ( 0.8 + 0.6 * t ); rough = 0.9; }
  col *= 1.0 + 0.1 * big;
  if ( c != 0 ) col = mix( col, vec3( 0.034, 0.021, 0.014 ), smoothstep( 0.0, 0.0004, F ) * 0.7 );
  float cv = ao.b, cf = ao.a;
  col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.1 - clamp( cf / 0.0006, 0.0, 1.0 ) * 0.1;   // lower lump contrast (.16 / .15)
  col *= 1.0 + clamp( - cv / 0.0015, 0.0, 1.0 ) * 0.14;                                         // (.25)
  col *= pow( ao.r, 0.8 );                                                                       // (1.1)
  float low = smoothstep( 0.0, 0.003, cv );
  col *= 1.0 - 0.1 * low;
  rough = mix( rough, 0.66, low * 0.5 );
  alb = col;
}`,
};

// ============================================================================================ 2. GRAVEL / PATH SOIL (layer 3)
// chips(): as recipes.js plus its OWN clump field per size class (cseed) and a clump contrast, so grit gathers in patches
// (wheel / foot pushed, washed) instead of an even carpet, and the stones sit in other patches than the grit
export const chipsG = (name, cells, per, prob, rlo, rhi, bury, angular, clump, cseed, cfreq = 5) => ({ name, scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k;
  vec2 cu = cellUv( cell, vec2( 0.5 ) );
  float dens = mix( 1.0, smoothstep( - 0.15, 0.4, fbm( cu, ${cfreq}, 3, ${cseed}u ) ), ${F(clump)} );
  if ( rnd( c2, 1u ) > ${F(prob)} * dens ) return false;
  place( c2, e, ${F(rlo)}, ${F(rhi)}, 1.5 );
  bool ang = rnd( c2, 12u ) < ${F(angular)};
  e.shape = ang ? SH_FACET : SH_ROUND; e.sharp = ang ? mix( 1.0, 2.0, rnd( c2, 11u ) ) : mix( 0.35, 0.6, rnd( c2, 11u ) );
  e.asp = mix( 1.0, 1.7, rnd( c2, 6u ) ); e.hgt = e.r * mix( 0.55, 0.95, rnd( c2, 4u ) );
  e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 7u ) ); e.cls = 8.0; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u ); e.rough = 0.5;
  return true;
}` } });
export const T_GRAVEL = {
  name: 'mt_gravel', label: '砾石土 / 夯实路面土 (园内)', tile: 0.8, seed: 19,
  meanK: 0.68,   // game pack: x the old gravel layer mean (brief: gravel ~ a third darker; the mean match would cancel the recipe's own 0.7)
  lib: RG_LIB + SOIL_LIB + STONE_LOOK, scLib: SC_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  h = 0.004 * fbm( uv, 3, 4, 1u ) + 0.0008 * fbm( uv, 36, 3, 2u );
  cls = 9.0; tone = fbm( uv, 24, 3, 3u ) * 0.5 + 0.5; extra = 0.0;
}`,
  steps: [
    chipsG('stones L', 14, 1, 0.55, 0.009, 0.022, [0.2, 0.42], 0.55, 0.85, 61),
    chipsG('stones M', 44, 2, 0.72, 0.003, 0.008, [0.12, 0.32], 0.6, 0.85, 61),
    chipsG('stones S', 130, 2, 0.72, 0.0011, 0.0028, [0.15, 0.4], 0.65, 0.7, 71, 7),
    chipsG('grit', 330, 1, 0.85, 0.0004, 0.0012, [0.1, 0.35], 0.75, 0.8, 73, 9),
    chipsG('grit 2', 520, 1, 0.45, 0.00025, 0.0007, [0.1, 0.35], 0.8, 0.85, 79, 11),
    twigs(8, 0.6),
    leafBits(10, 0.3),
    rootlets(9, 0.4, 2),
    { name: 'fines', fines: { f0: 0.00045, concave: 0.25, talus: 0.42, rate: 0.12, cls: 10, cover: 0.0006, passes: [[8, 40], [4, 50], [2, 60], [1, 90]] } },
    chipsG('loose chips', 40, 1, 0.25, 0.0018, 0.006, [0.0, 0.2], 0.75, 0.6, 83),
    { name: 'sand', scatter: { cells: 420, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.38 ) return false;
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
  float damp = smoothstep( - 0.05, 0.35, fbm( uv, 7, 4, 43u ) + 0.35 * fbm( uv, 3, 2, 45u ) );   // more / larger damp organic patches
  vec3 col; rough = 0.93;
  vec3 soilA = vec3( 0.043, 0.034, 0.023 ), soilB = vec3( 0.072, 0.057, 0.038 );                  // ~0.7 x prototype
  float mm = 0.5 + 0.5 * fbm( uv, 700, 2, 49u );
  if ( c == 9 ) { col = mix( soilA, soilB, t ) * ( 0.85 + 0.3 * v ) * ( 0.8 + 0.4 * mm ); rough = 0.95; }
  else if ( c == 10 ) { col = mix( soilA * 1.05, soilB * 1.08, t ) * ( 0.9 + 0.2 * v ) * ( 0.8 + 0.4 * mm ); rough = 0.96; }
  else if ( c == 8 ) { col = stoneCol( t, x, uv ) * 0.7; rough = RG( 0.7 + 0.2 * x, 0.45 + 0.4 * x ); }
  else if ( c == 3 ) { col = t < 0.5 ? vec3( 0.084, 0.07, 0.053 ) : vec3( 0.063, 0.06, 0.055 ); col *= 0.75 + 0.5 * x; rough = RG( 0.82, 0.25 + 0.15 * x ); }
  else if ( c == 4 ) { col = t < 0.5 ? vec3( 0.04, 0.027, 0.016 ) : t < 0.85 ? vec3( 0.08, 0.057, 0.03 ) : vec3( 0.11, 0.09, 0.06 ); col *= 0.75 + 0.5 * v; rough = RG( 0.85, 0.5 ); }
  else if ( c == 5 ) { col = mix( vec3( 0.03, 0.024, 0.019 ), vec3( 0.062, 0.05, 0.037 ), t ) * ( 0.8 + 0.4 * v ); rough = RG( 0.9, 0.75 ); }
  else if ( c == 6 ) { col = mix( vec3( 0.045, 0.031, 0.02 ), vec3( 0.08, 0.058, 0.036 ), t ) * ( 0.8 + 0.4 * x ); rough = RG( 0.87, 0.7 ); }
  else { col = vec3( 0.07, 0.06, 0.05 ); }
  // dust film: crevices only, the stone tops stay clean (distinct stones; prototype 0.12 + 0.55 (1 - macroAO) + 0.3 fines)
  if ( c == 8 || c == 3 ) col = mix( col, soilB * 1.1, 0.05 + 0.35 * ( 1.0 - ao.g ) + 0.25 * smoothstep( 0.0003, 0.0008, F ) );
  float dry = smoothstep( 0.1, 0.5, fbm( uv + 0.31, 5, 3, 44u ) );
  if ( c == 9 || c == 10 ) { col *= mix( vec3( 1.0 ), vec3( 0.5, 0.45, 0.38 ), damp ); col = mix( col, col * vec3( 1.18, 1.14, 1.08 ), dry * ( 1.0 - damp ) ); }
  else col *= mix( 1.0, 0.86, damp );
  float cf = ao.a;
  col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.18 - clamp( cf / 0.0006, 0.0, 1.0 ) * 0.14;
  col *= pow( ao.r, 1.1 );
  alb = col;
}`,
};

// ============================================================================================ 3. SILT / BANK MUD (layer 2)
export const T_SILT = {
  name: 'mt_silt', label: '塘泥 / 岸泥', tile: 0.8, seed: 31,
  lib: RG_LIB + SOIL_LIB + STONE_LOOK, scLib: SC_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  h = 0.005 * fbm( uv, 3, 4, 1u ) + 0.0009 * fbm( uv, 28, 3, 2u );
  cls = 10.0; tone = fbm( uv, 18, 3, 3u ) * 0.5 + 0.5; extra = 0.0;
}`,
  steps: [
    // rounded water-worn pebbles, mostly sunk in the mud (clumped: pebble beds and clean mud)
    { name: 'pebbles', scatter: { cells: 20, per: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * 2 + k; vec2 cu = cellUv( cell, vec2( 0.5 ) );
  float dens = smoothstep( - 0.2, 0.35, fbm( cu, 4, 3, 91u ) );
  if ( rnd( c2, 1u ) > 0.5 * dens ) return false;
  place( c2, e, 0.006, 0.02, 1.6 );
  e.shape = SH_ROUND; e.sharp = mix( 0.3, 0.55, rnd( c2, 11u ) ); e.asp = mix( 1.0, 1.7, rnd( c2, 6u ) );
  e.hgt = e.r * mix( 0.45, 0.75, rnd( c2, 4u ) ); e.bury = mix( 0.12, 0.5, rnd( c2, 7u ) ); e.rough = 0.4;
  e.cls = 8.0; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u );
  return true;
}` } },
    { name: 'small pebbles', scatter: { cells: 70, per: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * 2 + k; vec2 cu = cellUv( cell, vec2( 0.5 ) );
  float dens = smoothstep( - 0.3, 0.4, fbm( cu, 6, 3, 93u ) );
  if ( rnd( c2, 1u ) > 0.4 * dens ) return false;
  place( c2, e, 0.0015, 0.005, 1.4 );
  e.shape = SH_ROUND; e.sharp = 0.45; e.asp = mix( 1.0, 1.6, rnd( c2, 6u ) );
  e.hgt = e.r * mix( 0.5, 0.8, rnd( c2, 4u ) ); e.bury = mix( 0.15, 0.45, rnd( c2, 7u ) ); e.rough = 0.3;
  e.cls = 8.0; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u );
  return true;
}` } },
    leafBits(16, 0.35),
    twigs(6, 0.3),
    { name: 'fines', fines: { f0: 0.0005, concave: 0.5, talus: 0.35, rate: 0.12, cls: 10, cover: 0.0008, passes: [[8, 40], [4, 50], [2, 60], [1, 90]] } },
    flakes(200, 0.35, 0.0006, 0.0016),
  ],
  ao: { rMicro: 0.0016, rMax: 0.02 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a ), F = finesOf( s.a );
  float v = 0.5 + 0.5 * fbm( uv, 140, 2, 41u );
  float alg = smoothstep( 0.05, 0.5, fbm( uv, 6, 4, 47u ) );                 // olive algal film patches
  vec3 mud = mix( vec3( 0.04, 0.036, 0.026 ), vec3( 0.075, 0.068, 0.05 ), t ) * ( 0.88 + 0.24 * v );
  mud = mix( mud, vec3( 0.045, 0.055, 0.028 ), alg * 0.45 );
  vec3 col; rough = 0.6;
  if ( c == 10 || c == 0 || c == 9 ) { col = mud; rough = 0.58; }
  else if ( c == 8 ) { col = stoneCol( t, x, uv ) * 0.8; col = mix( col, mud * 1.1, 0.15 + 0.6 * smoothstep( 0.0002, 0.0012, F ) ); rough = RG( 0.5, 0.35 ); }
  else if ( c == 4 ) { col = t < 0.4 ? vec3( 0.032, 0.022, 0.012 ) : t < 0.75 ? vec3( 0.06, 0.035, 0.016 ) : vec3( 0.07, 0.06, 0.026 ); col = mix( col, mud, 0.35 ); rough = RG( 0.6, 0.45 ); }
  else if ( c == 5 ) { col = mix( vec3( 0.03, 0.024, 0.018 ), vec3( 0.055, 0.045, 0.033 ), t ); rough = 0.65; }
  else if ( c == 13 ) { col = mud * 0.85; rough = 0.62; }
  else col = mud;
  float cf = ao.a;
  col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.08 - clamp( cf / 0.0006, 0.0, 1.0 ) * 0.05;
  col *= pow( ao.r, 0.7 );
  alb = col;
}`,
};

// ============================================================================================ 4. LEAF LITTER (layer 4)
// whole fallen leaves 3 - 11 cm (camphor / osmanthus ovals, maple-ish broad, willow / bamboo slender), piled in three
// overlapping passes on wet humus, a few leaf bits and twigs; tone = species colour, extra = decay
const wholeLeaves = (name, cells, per, prob, rlo, rhi, bury) => ({ name, scatter: { cells, per, reach: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k;
  if ( rnd( c2, 1u ) > ${F(prob)} ) return false;
  e.c = 0.5 + ( rnd2( c2, 2u ) - 0.5 ) * 0.9; e.rot = rnd( c2, 5u ) * TAU;
  float sp = rnd( c2, 14u );
  e.shape = SH_LEAF;
  e.r = mix( ${F(rlo)}, ${F(rhi)}, pow( rnd( c2, 3u ), 1.3 ) ) * ( sp < 0.2 ? 0.55 : 1.0 );
  e.asp = sp < 0.2 ? mix( 3.5, 5.0, rnd( c2, 6u ) ) : sp < 0.75 ? mix( 1.7, 2.4, rnd( c2, 6u ) ) : mix( 1.2, 1.5, rnd( c2, 6u ) );
  e.hgt = mix( 0.00018, 0.0003, rnd( c2, 4u ) ); e.bend = mix( 0.0003, 0.0016, rnd( c2, 7u ) );
  e.stiff = 0.45; e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 8u ) ); e.rough = 0.0;
  e.cls = 4.0; e.tone = rnd( c2, 9u ); e.extra = rnd( c2, 10u );
  return true;
}` } });
export const T_LITTER = {
  name: 'mt_litter', label: '落叶堆积', tile: 0.8, seed: 43,
  lib: RG_LIB + SOIL_LIB, scLib: SC_LIB,
  base: T_HUMUS.base,
  steps: [
    crumbStep('crumbs', 60, 2, 0.8, 0.003, 0.006, 0.4, 0.7, [0.15, 0.45], 2.0, 2),
    wholeLeaves('leaves 1', 12, 3, 0.85, 0.012, 0.024, [0.2, 1.2]),
    leafBits(24, 0.5),
    { name: 'fines', fines: { f0: 0.0002, concave: 0.2, talus: 0.5, rate: 0.12, cls: 0, cover: 0.0004, passes: [[4, 30], [2, 40], [1, 50]] } },
    wholeLeaves('leaves 2', 12, 3, 0.75, 0.011, 0.022, [0.0, 0.6]),
    twigs(6, 0.35),
    wholeLeaves('leaves 3', 12, 2, 0.5, 0.01, 0.02, [0.0, 0.3]),
    flakes(120, 0.12, 0.0008, 0.002),
  ],
  ao: { rMicro: 0.002, rMax: 0.02 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a ), F = finesOf( s.a );
  float v = 0.5 + 0.5 * fbm( uv, 220, 2, 41u );
  vec3 col; rough = 0.9;
  if ( c == 4 ) {
    // wet fallen leaves: camphor / osmanthus olive-brown and yellow-brown, maple rust, decayed black-brown, a few yellow
    col = t < 0.34 ? vec3( 0.062, 0.044, 0.022 ) : t < 0.56 ? vec3( 0.082, 0.056, 0.026 ) : t < 0.68 ? vec3( 0.085, 0.045, 0.024 )
        : t < 0.9 ? vec3( 0.036, 0.026, 0.016 ) : t < 0.97 ? vec3( 0.055, 0.05, 0.028 ) : vec3( 0.11, 0.08, 0.03 );
    col = mix( col, vec3( 0.032, 0.022, 0.014 ), smoothstep( 0.45, 1.0, x ) * 0.7 );       // decay
    col = mix( col, vec3( dot( col, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.25 );            // wet, faded
    col *= 0.88 + 0.24 * v;
    rough = RG( 0.78, 0.5 );
  } else if ( c == 5 ) { col = mix( vec3( 0.04, 0.03, 0.022 ), vec3( 0.075, 0.058, 0.043 ), t ); rough = 0.88; }
  else if ( c == 2 || c == 13 ) { col = mix( vec3( 0.035, 0.021, 0.014 ), vec3( 0.06, 0.036, 0.023 ), t ); rough = 0.93; }
  else { col = mix( vec3( 0.03, 0.019, 0.0125 ), vec3( 0.045, 0.028, 0.018 ), t ); rough = 0.88; }
  if ( c != 4 ) col = mix( col, vec3( 0.033, 0.021, 0.014 ), smoothstep( 0.0, 0.0004, F ) * 0.6 );
  col *= pow( ao.r, 0.9 ) * ( 0.85 + 0.15 * ao.g );
  alb = col;
}`,
};


// ============================================================================================ 5. MOSS ON SOIL (layer 1, opt-in 'm')
// cushion moss clumps (6 - 30 mm) on humus, their tops covered by ~1 mm shoot tips (only where a cushion lies: the shoot pass
// reads the field), feather-moss mats between, bare humus gaps; colours from the stage-2 moss layer (bake.js MOSS) so the
// accepted carpet tone stays (the pack gain matches the old layer mean anyway). Classes: 14 cushion body, 15 shoot tip, 16 mat
const mossClump = (name, cells, per, prob, rlo, rhi, cls, cseed) => ({ name, scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k; vec2 cu = cellUv( cell, vec2( 0.5 ) );
  float dens = smoothstep( - 0.3, 0.3, fbm( cu, 5, 3, ${cseed}u ) );
  if ( rnd( c2, 1u ) > ${F(prob)} * dens ) return false;
  place( c2, e, ${F(rlo)}, ${F(rhi)}, 1.4 );
  e.shape = SH_ROUND; e.sharp = mix( 0.35, 0.6, rnd( c2, 11u ) ); e.asp = mix( 1.0, 1.5, rnd( c2, 6u ) );
  e.hgt = e.r * mix( 0.3, 0.55, rnd( c2, 4u ) ); e.bury = mix( 0.1, 0.3, rnd( c2, 7u ) ); e.rough = 2.0; e.stiff = 0.3;
  e.cls = ${F(cls)}; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u );
  return true;
}` } });
export const T_MOSS = {
  name: 'mt_moss', label: '土上苔藓', tile: 0.8, seed: 53,
  lib: RG_LIB + SOIL_LIB, scLib: SC_LIB,
  base: T_HUMUS.base,
  steps: [
    crumbStep('crumbs', 60, 2, 0.7, 0.003, 0.006, 0.4, 0.7, [0.15, 0.45], 2.0, 2),
    mossClump('cushions', 30, 2, 0.75, 0.008, 0.03, 14, 101),
    mossClump('mats', 80, 2, 0.55, 0.004, 0.012, 16, 103),
    { name: 'shoots', scatter: { cells: 520, per: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * 2 + k;
  vec2 cu = cellUv( cell, vec2( 0.5 ) );
  float under = texelFetch( tS, wrapPx( ivec2( floor( cu * float( uN ) ) ) ), 0 ).g;   // class under the cell centre
  if ( ( abs( under - 14.0 ) > 0.5 && abs( under - 16.0 ) > 0.5 ) || rnd( c2, 1u ) > 0.9 ) return false;   // shoots only on cushions / mats
  place( c2, e, 0.00035, 0.0008, 1.2 );
  e.shape = SH_ROUND; e.sharp = 0.8; e.hgt = e.r * mix( 1.0, 1.8, rnd( c2, 4u ) ); e.bury = 0.3; e.stiff = 0.0; e.rough = 0.0;
  e.cls = 15.0; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u );
  return true;
}` } },
    leafBits(14, 0.18),
    fibres(60, 1, 0.3, 1.5, 3.0),
  ],
  ao: { rMicro: 0.0016, rMax: 0.02 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a );
  float sp = smoothstep( - 0.25, 0.35, fbm( uv, 3, 3, 9u ) );                 // two species (bright cushion / darker feather)
  vec3 deep = vec3( 0.016, 0.032, 0.008 );
  vec3 mid = mix( vec3( 0.038, 0.058, 0.016 ), vec3( 0.05, 0.092, 0.018 ), sp ), tip = mix( vec3( 0.075, 0.092, 0.028 ), vec3( 0.115, 0.16, 0.03 ), sp );
  float dead = smoothstep( 0.62, 0.8, fbm( uv, 12, 3, 11u ) * 0.5 + 0.5 );
  vec3 col; rough = 0.82;
  if ( c == 15 ) { col = mix( mid, tip, 0.35 + 0.65 * t ); rough = 0.74; }
  else if ( c == 14 ) { col = mix( deep, mid, 0.4 + 0.5 * t ); rough = 0.8; }
  else if ( c == 16 ) { col = mix( deep, mid, 0.3 + 0.4 * t ) * vec3( 1.05, 0.95, 0.85 ); rough = 0.82; }
  else if ( c == 4 ) { col = t < 0.5 ? vec3( 0.03, 0.02, 0.012 ) : vec3( 0.06, 0.035, 0.018 ); rough = 0.9; }
  else if ( c == 12 ) { col = vec3( 0.06, 0.042, 0.026 ); rough = 0.88; }
  else { col = mix( vec3( 0.03, 0.022, 0.015 ), vec3( 0.045, 0.032, 0.021 ), t ); rough = 0.92; }   // humus in the gaps
  if ( c >= 14 && c <= 16 ) col = mix( col, vec3( 0.07, 0.055, 0.03 ) * ( 0.7 + 0.6 * x ), dead * 0.5 );
  col *= pow( ao.r, 1.0 ) * ( 0.8 + 0.2 * ao.g );
  alb = col;
}`,
};

export const TERRAIN_RECIPES = { soil: T_HUMUS, moss: T_MOSS, silt: T_SILT, gravel: T_GRAVEL, litter: T_LITTER };
