// FROZEN v4 TILE SET v4d (r7_s3_matint, tools/freeze_v4.py, 2026-11-11 07:16:30Z): DO NOT EDIT. Pinned by ?mtv4=d (terrain/matpack.js);
// the working set is lookdev/terrain_v4.js (?mtv4=1). Source: src/lookdev/terrain_v4.js (sha256 24b61343586182d0 of the text below this header).
// lookdev/terrain_v4.js — r7 s3 matint GROUND V2 / V4 'virtual scan' upgrade of the game soil recipes (brief r7_s3_ground_v2.md).
// NEW recipes next to terrain_recipes.js (nothing imports this file until the client flips a look switch; the T_* recipes stay as they are).
// What V4 adds per layer, all from the SAME element field (height -> normal / cavity / albedo / per-component reflectance):
//   - a wider element set: more size classes, EMBEDDED (flush, worn) and PERCHED (loose, on top) pieces, freshly BROKEN faces
//   - CARVED elements (negative shapes placed like the scattered ones, not noise): stone sockets, wash runnels, scour moats at stone feet
//   - fines that settle into the carved lows (the lag deposit of a rain-washed path)
// Class codes as recipes.js (8 stone, 9 compacted soil, 10 sand / silt fines, 3 mineral grain, 4 leaf bit, 5 twig, 6 rootlet).
// Every recipe: tile 0.8 m, seamless (all element lattices and noises are periodic over the tile).
import { F, SOIL_LIB, SC_LIB, leafBits, twigs, rootlets, STONE_LOOK } from './recipes.js';
import { RG_LIB, T_HUMUS, T_SILT, T_LITTER, T_MOSS } from './terrain_recipes.js';

// ------------------------------------------------------------------------------------------------------- shared steps
// stones: one size class. o = { bury [lo, hi], h [lo, hi] (height / radius), angular, clump, cseed, cfreq, broken (share of freshly broken
// pieces: sharper, rougher, extra >= 0.85 -> the look gives them clean pale faces), skew, asp }
export const stonesV4 = (name, cells, per, prob, rlo, rhi, o = {}) => {
  const { bury = [0.2, 0.4], h = [0.55, 0.95], angular = 0.6, clump = 0.8, cseed = 61, cfreq = 5, broken = 0.12, skew = 1.5, asp = 1.7, inv = false, offStone = 0 } = o;
  return { name, scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k;
  vec2 cu = cellUv( cell, vec2( 0.5 ) );
  float cl = smoothstep( - 0.15, 0.4, fbm( cu, ${cfreq}, 3, ${cseed}u ) );
  float dens = mix( 1.0, ${inv ? '1.0 - cl' : 'cl'}, ${F(clump)} );
  if ( rnd( c2, 1u ) > ${F(prob)} * dens ) return false;
  ${offStone > 0 ? `if ( abs( texelFetch( tS, wrapPx( ivec2( floor( cu * float( uN ) ) ) ), 0 ).g - 8.0 ) < 0.5 && rnd( c2, 21u ) < ${F(offStone)} ) return false;   // rain keeps the stone tops clean` : ''}
  place( c2, e, ${F(rlo)}, ${F(rhi)}, ${F(skew)} );
  bool brk = rnd( c2, 14u ) < ${F(broken)};
  bool ang = brk || rnd( c2, 12u ) < ${F(angular)};
  e.shape = ang ? SH_FACET : SH_ROUND;
  e.sharp = brk ? mix( 1.3, 2.0, rnd( c2, 11u ) ) : ang ? mix( 0.9, 1.8, rnd( c2, 11u ) ) : mix( 0.35, 0.6, rnd( c2, 11u ) );
  e.asp = mix( 1.0, ${F(asp)}, rnd( c2, 6u ) ); e.hgt = e.r * mix( ${F(h[0])}, ${F(h[1])}, rnd( c2, 4u ) );
  e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 7u ) ); e.cls = 8.0; e.tone = rnd( c2, 8u );
  e.extra = brk ? 0.86 + 0.13 * rnd( c2, 9u ) : 0.8 * rnd( c2, 9u ); e.rough = brk ? 1.1 : 0.5;
  return true;
}` } };
};

// CARVED elements on the compacted bed (before anything is scattered, so stones bridge them and fines settle in them):
//   sockets  = the void a kicked-out stone leaves: flat floor, steep wall, a pushed-up lip on one side
//   runnels  = short rain-wash channels: a bent tapering line, U section; loosely aligned (they are short: the long rills toward the
//              pond are the terrain's meso relief, in world space)
//   rain pits = 1.5 - 3.5 mm splash craters with a faint rim, in patches (drip lines)
// state: r lowered (lip raised), tone darkened on the floors (damp), a = 0.5 + 0.49 * carve depth share (the look: damp, silted)
export const carveStep = (o = {}) => {
  const { sockets = 0.2, sockC = 16, sr = [0.004, 0.011], runnels = 0.16, runC = 5, rdir = 0.6, rdepth = [0.0015, 0.0026], pits = 0.4, pitC = 200, seed = 300, lip = 0.14, sdepth = [0.3, 0.6], mark = true, name = 'carve',
    rw = [0.009, 0.016], rbend = 0.012, rwig = 0.0035, rlen = [0.35, 0.62], kref = 0.002, only = -1, setCls = -1 } = o;
  return { name, field: /* glsl */`
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy ); vec4 s = texelFetch( tS, px, 0 );
  vec2 uv = ( vec2( px ) + 0.5 ) / float( uN );
  ${only >= 0 ? `if ( abs( s.g - ${F(only)} ) > 0.5 ) { gl_FragColor = s; return; }   // only through this class` : ''}
  float dep = 0.0, lip = 0.0;
  {
    const int C = ${sockC}; ivec2 ic = ivec2( floor( uv * float( C ) ) );
    for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
      ivec2 cu = ic + ivec2( x, y ), cell = wrapc( cu, C );
      if ( rnd( cell, ${seed + 1}u ) > ${F(sockets)} ) continue;
      vec2 c = 0.5 + ( rnd2( cell, ${seed + 2}u ) - 0.5 ) * 0.8;
      float r = mix( ${F(sr[0])}, ${F(sr[1])}, pow( rnd( cell, ${seed + 3}u ), 1.5 ) );
      vec2 d = rot2( rnd( cell, ${seed + 4}u ) * TAU ) * ( ( uv - ( vec2( cu ) + c ) / float( C ) ) * uTile );
      d.x /= mix( 1.0, 1.6, rnd( cell, ${seed + 5}u ) );
      float ang = atan( d.y, d.x );
      float wob = 1.0 + 0.18 * sin( ang * 3.0 + rnd( cell, ${seed + 6}u ) * TAU ) + 0.1 * sin( ang * 5.0 + rnd( cell, ${seed + 7}u ) * TAU );
      float rho = length( d ) / ( r * wob );
      float dd = mix( ${F(sdepth[0])}, ${F(sdepth[1])}, rnd( cell, ${seed + 8}u ) ) * r;
      dep = max( dep, dd * ( 1.0 - smoothstep( 0.5, 1.0, rho ) ) );
      float lp = exp( - pow( ( rho - 1.2 ) / 0.22, 2.0 ) ) * max( 0.0, cos( ang - rnd( cell, ${seed + 9}u ) * TAU ) );
      lip = max( lip, ${F(lip)} * r * lp );
    }
  }
  {
    const int C = ${runC}; ivec2 ic = ivec2( floor( uv * float( C ) ) );
    for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
      ivec2 cu = ic + ivec2( x, y ), cell = wrapc( cu, C );
      if ( rnd( cell, ${seed + 21}u ) > ${F(runnels)} ) continue;
      vec2 c = 0.5 + ( rnd2( cell, ${seed + 22}u ) - 0.5 ) * 0.8;
      float a = 0.7 + ( rnd( cell, ${seed + 23}u ) - 0.5 ) * 2.0 * ${F(rdir)};
      vec2 q = rot2( a ) * ( ( uv - ( vec2( cu ) + c ) / float( C ) ) * uTile );
      float L = uTile / float( C ) * mix( ${F(rlen[0])}, ${F(rlen[1])}, rnd( cell, ${seed + 24}u ) );
      float t = clamp( q.x, - L, L ), tn = t / L;
      float yc = mix( - ${F(rbend)}, ${F(rbend)}, rnd( cell, ${seed + 25}u ) ) * ( 1.0 - tn * tn ) + ${F(rwig)} * sin( tn * 6.0 + rnd( cell, ${seed + 26}u ) * TAU );
      float dist = length( vec2( q.x - t, q.y - yc ) );
      float w = mix( ${F(rw[0])}, ${F(rw[1])}, rnd( cell, ${seed + 27}u ) ) * ( 1.0 - 0.55 * tn * tn );
      float pr = 1.0 - smoothstep( 0.15 * w, w, dist ); pr = pr * pr * ( 3.0 - 2.0 * pr );   // dished section, soft banks
      dep = max( dep, mix( ${F(rdepth[0])}, ${F(rdepth[1])}, rnd( cell, ${seed + 28}u ) ) * pr * ( 1.0 - tn * tn * tn * tn ) );
    }
  }
  float pit = 0.0, prim = 0.0;
  {
    const int C = ${pitC}; ivec2 ic = ivec2( floor( uv * float( C ) ) );
    for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
      ivec2 cu = ic + ivec2( x, y ), cell = wrapc( cu, C );
      float pd = smoothstep( - 0.1, 0.3, fbm( ( vec2( cell ) + 0.5 ) / float( C ), 6, 3, ${seed + 40}u ) );
      if ( rnd( cell, ${seed + 41}u ) > ${F(pits)} * pd ) continue;
      vec2 c = 0.5 + ( rnd2( cell, ${seed + 42}u ) - 0.5 ) * 0.9;
      float r = mix( 0.0007, 0.0018, rnd( cell, ${seed + 43}u ) );
      float rho = length( ( uv - ( vec2( cu ) + c ) / float( C ) ) * uTile ) / r;
      pit = max( pit, 0.35 * r * ( 1.0 - smoothstep( 0.0, 1.0, rho ) ) );
      prim = max( prim, 0.07 * r * exp( - pow( ( rho - 1.15 ) / 0.25, 2.0 ) ) );
    }
  }
  float k = clamp( dep / ${F(kref)}, 0.0, 1.0 );
  s.r += ( lip + prim ) * ( 1.0 - k ) - dep - pit * ( 1.0 - k );
  s.b = mix( s.b, s.b * 0.45, k );
  ${mark ? 's.a = k > 0.02 ? 0.5 + 0.49 * k : s.a;' : ''}
  ${setCls >= 0 ? `if ( k > 0.5 ) s.g = ${F(setCls)};` : ''}
  gl_FragColor = s;
}` };
};

// scour moat: the soil right at the foot of a piece that stands >= 1.5 mm proud is washed / shrunk away a little (a dark gap line:
// the stone reads as embedded, not painted on). Soil texels only; radii in metres (resolution independent).
export const moatStep = (depth = 0.0006, r = 0.0026) => ({ name: 'moat', field: /* glsl */`
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy ); vec4 s = texelFetch( tS, px, 0 );
  if ( abs( s.g - 9.0 ) < 0.5 ) {
    float up = 0.0;
    for ( int i = 0; i < 8; i ++ ) {
      float a = float( i ) * 0.785398 + 0.2;
      vec2 o = vec2( cos( a ), sin( a ) ) * ${F(r)} / texM();
      up = max( up, texelFetch( tS, wrapPx( px + ivec2( round( o ) ) ), 0 ).r - s.r );
      up = max( up, 0.7 * ( texelFetch( tS, wrapPx( px + ivec2( round( o * 0.5 ) ) ), 0 ).r - s.r ) );
    }
    float m = smoothstep( 0.0012, 0.0035, up );
    s.r -= ${F(depth)} * m;
    s.b = mix( s.b, s.b * 0.6, m );
  }
  gl_FragColor = s;
}` });

// wear: trodden stones lose their arrises - convex edges / peaks of the WORN pieces (class 8, extra < 0.85) are ground down toward the
// local ring mean; freshly broken pieces (extra >= 0.85) keep crisp edges. Radii in metres; repeat = how round.
export const wearStep = (k = 0.55, r = 0.0011, repeat = 2) => ({ name: 'wear', repeat, field: /* glsl */`
uniform float uPass;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy ); vec4 s = texelFetch( tS, px, 0 );
  if ( abs( s.g - 8.0 ) < 0.5 && fract( s.a ) < 0.85 ) {
    float m = 0.0, mx = - 1e9;
    for ( int i = 0; i < 8; i ++ ) {
      float a = float( i ) * 0.785398 + 0.2 + uPass;
      float h = texelFetch( tS, wrapPx( px + ivec2( round( vec2( cos( a ), sin( a ) ) * ${F(r)} / texM() ) ) ), 0 ).r;
      m += h; mx = max( mx, h );
    }
    m /= 8.0;
    s.r -= ${F(k)} * max( s.r - m - 0.00004, 0.0 ) * step( s.r, mx + 0.0002 );   // only where this texel is not far above everything round it
    s.r -= ${F(k)} * 0.6 * max( s.r - m - 0.00004, 0.0 ) * ( 1.0 - step( s.r, mx + 0.0002 ) );
  }
  gl_FragColor = s;
}` });

// ============================================================================================ GRAVEL / PATH SOIL v4 (layer 3)
export const T_GRAVEL_V4 = {
  name: 'mt_gravel_v4', label: '砾石土 v4 (虚拟扫描)', tile: 0.8, seed: 19,
  meanK: 0.68,
  lib: RG_LIB + SOIL_LIB + STONE_LOOK, scLib: SC_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  h = 0.004 * fbm( uv, 3, 4, 1u ) + 0.0008 * fbm( uv, 36, 3, 2u );
  cls = 9.0; tone = fbm( uv, 24, 3, 3u ) * 0.5 + 0.5; extra = 0.0;
}`,
  steps: [
    carveStep(),
    // EMBEDDED set (trodden in: flush, flat worn tops), biggest first
    stonesV4('cobbles', 8, 1, 0.24, 0.016, 0.03, { bury: [0.55, 0.8], h: [0.35, 0.6], angular: 0.45, clump: 0.5, cseed: 57, cfreq: 3, broken: 0.0, asp: 1.5 }),
    stonesV4('stones L', 14, 1, 0.55, 0.009, 0.022, { bury: [0.3, 0.7], h: [0.5, 0.9], angular: 0.55, clump: 0.85, cseed: 61, broken: 0.1 }),
    stonesV4('stones M', 44, 2, 0.72, 0.003, 0.008, { bury: [0.15, 0.55], angular: 0.6, clump: 0.85, cseed: 61, broken: 0.14 }),
    wearStep(),
    moatStep(),
    stonesV4('stones S', 130, 2, 0.72, 0.0011, 0.0028, { bury: [0.15, 0.4], angular: 0.65, clump: 0.7, cseed: 71, cfreq: 7, broken: 0.1 }),
    stonesV4('grit', 330, 1, 0.85, 0.0004, 0.0012, { bury: [0.1, 0.35], angular: 0.75, clump: 0.8, cseed: 73, cfreq: 9, broken: 0.0, offStone: 0.8 }),
    stonesV4('grit 2', 520, 1, 0.45, 0.00025, 0.0007, { bury: [0.1, 0.35], angular: 0.8, clump: 0.85, cseed: 79, cfreq: 11, broken: 0.0, offStone: 0.8 }),
    twigs(8, 0.35),
    leafBits(10, 0.3),
    rootlets(9, 0.4, 2),
    { name: 'fines', fines: { f0: 0.00045, concave: 0.3, talus: 0.42, rate: 0.12, cls: 10, cover: 0.0006, passes: [[8, 40], [4, 50], [2, 60], [1, 90]] } },
    // PERCHED set (loose on the surface, after the fines): chips and a few freshly broken pieces
    stonesV4('loose chips', 40, 1, 0.25, 0.0018, 0.006, { bury: [0.0, 0.2], angular: 0.75, clump: 0.6, cseed: 83, broken: 0.3 }),
    stonesV4('perched', 22, 1, 0.12, 0.005, 0.011, { bury: [0.0, 0.12], h: [0.45, 0.8], angular: 0.7, clump: 0.3, cseed: 87, broken: 0.45 }),
    { name: 'sand', scatter: { cells: 420, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.38 ) return false;
  if ( abs( texelFetch( tS, wrapPx( ivec2( floor( cellUv( cell, vec2( 0.5 ) ) * float( uN ) ) ) ), 0 ).g - 8.0 ) < 0.5 && rnd( cell, 21u ) < 0.85 ) return false;   // clean stone tops
  place( cell, e, 0.0002, 0.00055, 1.3 );
  e.shape = SH_ROUND; e.sharp = 0.6; e.hgt = e.r * 0.8; e.bury = 0.3; e.rough = 0.0;
  e.cls = rnd( cell, 13u ) < 0.25 ? 3.0 : 8.0; e.tone = rnd( cell, 8u ) * 0.8 + 0.2; e.extra = rnd( cell, 9u ) * 0.8;
  return true;
}` } },
  ],
  ao: { rMicro: 0.0016, rMax: 0.02 },
  look: /* glsl */`
// mean height on a ring of radius r (m) minus the height here: + = this texel lies below its surroundings
float lowAt( vec2 uv, float h, float r ) {
  ivec2 px = ivec2( floor( uv * float( uN ) ) ); float m = 0.0;
  for ( int i = 0; i < 8; i ++ ) { float a = float( i ) * 0.785398 + 0.4; m += texelFetch( tS, wrapPx( px + ivec2( round( vec2( cos( a ), sin( a ) ) * r / texM() ) ) ), 0 ).r; }
  return m / 8.0 - h;
}
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a ), F = finesOf( s.a );
  float v = 0.5 + 0.5 * fbm( uv, 120, 2, 41u );
  // damp where the SAME height field is low at the cm scale (water stands / dries last there) + a broad drift
  float low = smoothstep( - 0.0004, 0.0022, 0.6 * lowAt( uv, s.r, 0.014 ) + 0.4 * lowAt( uv, s.r, 0.04 ) );
  float damp = clamp( 0.75 * low + 0.45 * smoothstep( - 0.05, 0.35, fbm( uv, 7, 4, 43u ) + 0.35 * fbm( uv, 3, 2, 45u ) ), 0.0, 1.0 );
  vec3 col; rough = 0.93;
  vec3 soilA = vec3( 0.043, 0.034, 0.023 ), soilB = vec3( 0.072, 0.057, 0.038 );
  float mm = 0.5 + 0.5 * fbm( uv, 700, 2, 49u );
  float steep = smoothstep( 0.25, 0.7, 1.0 - n.z );                       // side / broken faces
  if ( c == 9 ) {
    col = mix( soilA, soilB, t ) * ( 0.85 + 0.3 * v ) * ( 0.8 + 0.4 * mm ); rough = 0.95;
    float cz = smoothstep( 0.5, 0.75, x );                                  // carved floor (socket / runnel): damp, silted
    col = mix( col, soilA * 0.7, cz * 0.6 ); rough = mix( rough, RG( 0.92, 0.82 ), cz );
  }
  else if ( c == 10 ) {
    col = mix( soilA * 1.05, soilB * 1.08, t ) * ( 0.9 + 0.2 * v ) * ( 0.8 + 0.4 * mm ); rough = 0.96;
    float lag = smoothstep( 0.0009, 0.003, F );                              // thick settled fines = washed sand lag: a little paler, grainy
    col = mix( col, vec3( 0.08, 0.068, 0.05 ) * ( 0.7 + 0.6 * mm ), lag * 0.38 );   // matte like the matrix: the sparkle is the sand grains' own
  }
  else if ( c == 8 ) {
    col = stoneCol( t, min( x, 0.8 ) / 0.8, uv ) * 0.7;
    float brk = smoothstep( 0.84, 0.86, x );
    col = mix( col, col * 1.45 + 0.012, brk * ( 0.35 + 0.65 * steep ) );    // fresh break: clean pale faces
    // worn tops (trodden) smoother than the sides; a fresh break is matte
    rough = RG( 0.7 + 0.2 * x, mix( mix( 0.5, 0.74, steep ) + 0.32 * min( x, 0.8 ), 0.88, brk ) );   // tops .5 - .76 (the accepted recipe: .45 - .85), sides rougher
  }
  else if ( c == 3 ) { col = t < 0.5 ? vec3( 0.084, 0.07, 0.053 ) : vec3( 0.063, 0.06, 0.055 ); col *= 0.75 + 0.5 * x; rough = RG( 0.82, 0.25 + 0.15 * x ); }
  else if ( c == 4 ) { col = t < 0.5 ? vec3( 0.04, 0.027, 0.016 ) : t < 0.85 ? vec3( 0.08, 0.057, 0.03 ) : vec3( 0.11, 0.09, 0.06 ); col *= 0.75 + 0.5 * v; rough = RG( 0.85, 0.5 ); }
  else if ( c == 5 ) { col = mix( vec3( 0.03, 0.024, 0.019 ), vec3( 0.062, 0.05, 0.037 ), t ) * ( 0.8 + 0.4 * v ); rough = RG( 0.9, 0.75 ); }
  else if ( c == 6 ) { col = mix( vec3( 0.045, 0.031, 0.02 ), vec3( 0.08, 0.058, 0.036 ), t ) * ( 0.8 + 0.4 * x ); rough = RG( 0.87, 0.7 ); }
  else { col = vec3( 0.07, 0.06, 0.05 ); }
  if ( c == 8 || c == 3 ) {
    float brk = smoothstep( 0.84, 0.86, x );
    col = mix( col, soilB * 1.1, ( 0.05 + 0.35 * ( 1.0 - ao.g ) + 0.25 * smoothstep( 0.0003, 0.0008, F ) ) * ( 1.0 - 0.7 * brk ) );
  }
  float dry = smoothstep( 0.1, 0.5, fbm( uv + 0.31, 5, 3, 44u ) );
  if ( c == 9 || c == 10 ) { col *= mix( vec3( 1.0 ), vec3( 0.5, 0.45, 0.38 ), damp ); col = mix( col, col * vec3( 1.18, 1.14, 1.08 ), dry * ( 1.0 - damp ) ); }
  else col *= mix( 1.0, 0.86, damp );
  float cf = ao.a;
  col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.18 - clamp( cf / 0.0006, 0.0, 1.0 ) * 0.14;
  col *= pow( ao.r, 1.1 );
  alb = col;
}`,
};

// ============================================================================================ HUMUS v4 (layer 0)
// the accepted wet humus (terrain_recipes.js T_HUMUS: the same steps and look branches) plus
//   - soft clods 14 - 26 mm (few), embedded pebbles 2 - 7 mm (few), decayed wood chips
//   - LATE carved elements, punched through the finished bed: worm holes (their casts heaped beside them: pellets placed on the same
//     cell lattice and hashes as the holes), rain pits in drip patches
//   - damp in the cm-scale lows of the same height field (albedo only: the roughness of the lows stays the accepted one)
const HOLES = { sockets: 0.05, sockC: 40, sr: [0.0012, 0.0026], sdepth: [0.7, 1.3], lip: 0.0, runnels: 0.0, pits: 0.45, pitC: 200, seed: 500, mark: false, name: 'holes + pits' };
const wormCasts = { name: 'worm casts', scatter: { cells: HOLES.sockC, per: 12, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, ${HOLES.seed + 1}u ) > ${F(HOLES.sockets)} || rnd( cell, 531u ) > 0.75 ) return false;   // the cells that have a hole; not every hole has a fresh cast
  vec2 hc = 0.5 + ( rnd2( cell, ${HOLES.seed + 2}u ) - 0.5 ) * 0.8;
  float hr = mix( ${F(HOLES.sr[0])}, ${F(HOLES.sr[1])}, pow( rnd( cell, ${HOLES.seed + 3}u ), 1.5 ) );
  ivec2 c2 = cell * PER + k;
  float a = rnd( cell, 534u ) * TAU + ( rnd( c2, 532u ) - 0.5 ) * 2.2;                                       // heaped on one side
  float d = hr * mix( 0.9, 2.8, pow( rnd( c2, 533u ), 1.3 ) );
  e.c = hc + vec2( cos( a ), sin( a ) ) * d / ( uTile / float( CELLS ) );
  e.r = hr * mix( 0.28, 0.6, pow( rnd( c2, 535u ), 1.4 ) ); e.rot = rnd( c2, 5u ) * TAU;
  e.shape = SH_ROUND; e.sharp = mix( 0.5, 0.8, rnd( c2, 11u ) ); e.asp = mix( 1.0, 1.4, rnd( c2, 6u ) );
  e.hgt = e.r * mix( 0.9, 1.4, rnd( c2, 4u ) ); e.bury = mix( 0.0, 0.2, rnd( c2, 7u ) ); e.rough = 0.6; e.stiff = 0.3;
  e.cls = 2.0; e.tone = 0.3 * rnd( c2, 8u ); e.extra = rnd( c2, 9u );                                        // fresh casts: dark, moist
  return true;
}` } };
// CLODS (client 11-10, the 'worst ground' frames: the soil read as a smooth skin with a printed crumb pattern; under an overcast sky only
// occlusion and silhouette show relief): lumps 12 - 26 mm that STAND 5 - 12 mm proud of the bed with a steep foot (the contact crease), in
// loose groups with flat crumbly ground between them; lumpy fractured tops (rough 2). o.k scales how many.
const proudClods = (k = 1, name = 'clods', bury = [0.12, 0.42], seed = 23, per = 3, { r = [0.007, 0.026], skew = 2.0, h = [0.42, 0.66], win = [-0.25, 0.3], facet = 0.6, rough = 2.0 } = {}) => ({ name, scatter: { cells: 9, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * PER + k;
  vec2 cu = cellUv( cell, vec2( 0.5 ) );
  if ( rnd( c2, ${seed + 100}u ) > ${F(k)} * smoothstep( ${F(win[0])}, ${F(win[1])}, fbm( cu, 4, 3, ${seed}u ) ) ) return false;   // loose groups, bare bed between
  place( c2, e, ${F(r[0])}, ${F(r[1])}, ${F(skew)} );
  e.shape = rnd( c2, 12u ) < ${F(facet)} ? SH_FACET : SH_ROUND; e.asp = mix( 1.0, 1.9, rnd( c2, 6u ) );
  e.hgt = e.r * mix( ${F(h[0])}, ${F(h[1])}, rnd( c2, 4u ) ); e.sharp = e.shape == SH_FACET ? mix( 0.7, 1.1, rnd( c2, 11u ) ) : mix( 0.3, 0.5, rnd( c2, 11u ) );
  e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 7u ) ); e.rough = ${F(rough)}; e.cls = 1.0; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u ) * 0.85;
  return true;
}` } });
// the accepted 8 - 16 mm aggregates, less sunk (hgt .22-.4 r, bury .5-.8 -> .36-.58 r, .22-.5): the second clod size
const proudAggregates = (st) => {
  const a = 'e.hgt = e.r * mix( 0.22, 0.4, rnd( cell, 4u ) );', b = 'e.bury = mix( 0.5, 0.8, rnd( cell, 7u ) );';
  const g = st.scatter.glsl;
  if (g.split(a).length !== 2 || g.split(b).length !== 2) console.warn('[terrain_v4] aggregates anchors not found once');
  return { ...st, scatter: { ...st.scatter, glsl: g.replace(a, 'e.hgt = e.r * mix( 0.36, 0.58, rnd( cell, 4u ) );').replace(b, 'e.bury = mix( 0.22, 0.5, rnd( cell, 7u ) );') } };
};
const woodChips = { name: 'wood chips', scatter: { cells: 26, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.2 ) return false;
  place( cell, e, 0.0035, 0.009, 1.5 );
  e.shape = SH_FLAT; e.asp = mix( 1.4, 3.0, rnd( cell, 6u ) ); e.sharp = 3.0;
  e.hgt = mix( 0.0005, 0.0012, rnd( cell, 4u ) ); e.bend = mix( - 0.0003, 0.0006, rnd( cell, 7u ) );
  e.stiff = 0.6; e.bury = mix( 0.2, 0.8, rnd( cell, 8u ) ); e.rough = 0.8;
  e.cls = 5.0; e.tone = rnd( cell, 9u ); e.extra = rnd( cell, 10u );
  return true;
}` } };
const HS = T_HUMUS.steps, hix = (n) => HS.findIndex((s) => s.name === n);
const NL = String.fromCharCode(10);
const lookV4 = (s) => {
  const a = 'void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {', b = '  else { col = vec3( 0.014, 0.012, 0.011 ) * ( 0.8 + 0.6 * t ); rough = 0.9; }', c = '  alb = col;';
  for (const k of [a, b, c]) if (s.split(k).length !== 2) console.warn('[terrain_v4] humus look anchor not found once:', k.slice(0, 50));
  return s.replace(a, /* glsl */`float lowAt( vec2 uv, float h, float r ) {
  ivec2 px = ivec2( floor( uv * float( uN ) ) ); float m = 0.0;
  for ( int i = 0; i < 8; i ++ ) { float a = float( i ) * 0.785398 + 0.4; m += texelFetch( tS, wrapPx( px + ivec2( round( vec2( cos( a ), sin( a ) ) * r / texM() ) ) ), 0 ).r; }
  return m / 8.0 - h;
}
` + a)
    .replace(b, '  else if ( c == 8 ) { col = stoneCol( t, x, uv ) * 0.5; col = mix( col, vec3( 0.04, 0.026, 0.017 ), 0.35 + 0.4 * ( 1.0 - ao.g ) ); rough = RG( 0.8, 0.55 + 0.3 * x ); }' + NL + b)
    .replace(c, '  col *= 1.0 - 0.14 * smoothstep( - 0.0004, 0.0024, 0.6 * lowAt( uv, s.r, 0.014 ) + 0.4 * lowAt( uv, s.r, 0.04 ) );   // damp in the cm-scale lows (albedo only)' + NL
      + '  col *= 1.0 + 0.12 * smoothstep( 0.0005, 0.004, - ( 0.6 * lowAt( uv, s.r, 0.014 ) + 0.4 * lowAt( uv, s.r, 0.04 ) ) );   // the crowns dry first: a little paler' + NL
      + '  col *= mix( 1.0, ao.g, 0.4 );   // part of the cm-scale occlusion in the albedo: the clod feet read under a flat sky, in the tracer too' + NL + c);
};
// v4b (planner 11-11): CALM FINES between the clod groups. The clod-group field (proudClods: fbm( cell centre, 4, 3, 23u )) also thins the
// base recipe's aggregates / crumbs where it is low: keep = the share of them that still spawns in the calm zone
const CALM = -0.05;
const calmGate = (st, keep) => {
  const a = 'bool spawn( ivec2 cell, int k, inout El e ) {', gl = st.scatter.glsl;
  if (gl.split(a).length !== 2) console.warn('[terrain_v4] calmGate anchor not found once:', st.name);
  return { ...st, scatter: { ...st.scatter, glsl: gl.replace(a, a + NL + '  if ( fbm( cellUv( cell, vec2( 0.5 ) ), 4, 3, 23u ) < ' + F(CALM) + ' && rnd( cell * 37 + k, 97u ) > ' + F(keep) + ' ) return false;   // v4b calm fines') } };
};
export const T_HUMUS_V4 = {
  ...T_HUMUS, name: 'mt_humus_v4', label: '湿腐殖土 v4 (虚拟扫描)',
  lib: T_HUMUS.lib + STONE_LOOK,
  ao: { rMicro: 0.0016, rMax: 0.03 },   // the occlusion reaches across a clod's foot (was 2 cm)
  steps: [
    // round S2 (planner (5): distinct clods, smoother fines, no leaf-shaped dents): more and larger clods standing higher, over a wider share of the tile;
    // the flat angular 'leaf bits' / 'litter flakes' polygons are filtered out of the soil tile (their raised outline = the leaf-shaped dents)
    proudClods(1.0, 'clods', [0.15, 0.4], 23, 3, { r: [0.009, 0.03], skew: 1.5, h: [0.5, 0.75], win: [CALM, 0.3], facet: 0.25, rough: 1.5 }),   // S2b: mostly rounded lumps (60 % faceted at rough 2 read as broken rock)
    calmGate(proudAggregates(HS[hix('aggregates')]), 0.15),
    ...HS.slice(hix('aggregates') + 1, hix('small crumbs') + 1).map((s) => calmGate(s, s.name === 'crumbs' ? 0.3 : 0.6)),   // v4b: 'crumbs', 'small crumbs'
    stonesV4('pebbles', 30, 1, 0.14, 0.002, 0.007, { bury: [0.3, 0.7], angular: 0.4, clump: 0.5, cseed: 91, broken: 0.0 }),
    woodChips,
    ...HS.slice(hix('small crumbs') + 1, hix('fines') + 1).filter((s) => s.name !== 'leaf bits'),
    proudClods(0.8, 'perched clods', [0.04, 0.2], 23, 2, { r: [0.006, 0.02], skew: 1.6, h: [0.5, 0.72], win: [CALM, 0.3], facet: 0.25, rough: 1.5 }),   // the same groups as the embedded ones
    carveStep(HOLES),
    wormCasts,
    ...HS.slice(hix('fines') + 1).filter((s) => s.name !== 'litter flakes'),
  ],
  look: lookV4(T_HUMUS.look),
};

// ============================================================================================ SILT / BANK MUD v4 (layer 2)
// the accepted pond-floor / bank mud (T_SILT: the same steps and look branches) plus
//   - a third pebble class: cobbles 18 - 32 mm sunk 60 - 85 % (only the crown shows through the mud)
//   - pale shell fragments (few), under a silt film like the pebbles
//   - LATE carved elements in the settled silt: snail / worm trails (thin meandering grooves, any direction), burrow holes with a lip
const TRAILS = { sockets: 0.05, sockC: 30, sr: [0.0015, 0.0035], sdepth: [0.6, 1.1], lip: 0.1, runnels: 0.5, runC: 6, rdir: 3.1416, rdepth: [0.0004, 0.0009],
  rw: [0.002, 0.004], rbend: 0.03, rwig: 0.008, rlen: [0.4, 0.62], pits: 0.0, seed: 700, kref: 0.001, mark: false, name: 'trails + burrows' };
const shells = { name: 'shell bits', scatter: { cells: 30, per: 1, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  if ( rnd( cell, 1u ) > 0.1 ) return false;
  place( cell, e, 0.0015, 0.004, 1.5 );
  e.shape = rnd( cell, 12u ) < 0.5 ? SH_FLAT : SH_ROUND; e.asp = mix( 1.0, 1.8, rnd( cell, 6u ) ); e.sharp = e.shape == SH_FLAT ? 3.0 : 0.6;
  e.hgt = e.shape == SH_FLAT ? mix( 0.0003, 0.0006, rnd( cell, 4u ) ) : e.r * mix( 0.3, 0.5, rnd( cell, 4u ) ); e.bend = mix( 0.0002, 0.0008, rnd( cell, 7u ) );
  e.stiff = 0.7; e.bury = mix( 0.2, 0.7, rnd( cell, 8u ) ); e.rough = 0.0;
  e.cls = 3.0; e.tone = rnd( cell, 9u ); e.extra = rnd( cell, 10u );
  return true;
}` } };
const SS = T_SILT.steps, six = (n) => SS.findIndex((s) => s.name === n);
const siltLook = (s) => {
  const b = '  else if ( c == 13 ) { col = mud * 0.85; rough = 0.62; }';
  if (s.split(b).length !== 2) console.warn('[terrain_v4] silt look anchor not found once');
  return s.replace(b, '  else if ( c == 3 ) { col = mix( vec3( 0.11, 0.1, 0.085 ), vec3( 0.17, 0.16, 0.13 ), t ); col = mix( col, mud * 1.1, 0.3 + 0.5 * smoothstep( 0.0002, 0.001, F ) ); rough = RG( 0.6, 0.45 ); }' + NL + b);
};
export const T_SILT_V4 = {
  ...T_SILT, name: 'mt_silt_v4', label: '塘泥 / 岸泥 v4 (虚拟扫描)',
  steps: [
    stonesV4('cobbles', 8, 1, 0.3, 0.018, 0.032, { bury: [0.6, 0.85], h: [0.4, 0.65], angular: 0.1, clump: 0.6, cseed: 95, cfreq: 3, broken: 0.0, asp: 1.5 }),
    ...SS.slice(0, six('fines') + 1),
    carveStep(TRAILS),
    shells,
    ...SS.slice(six('fines') + 1),
  ],
  look: siltLook(T_SILT.look),
};

// ============================================================================================ LEAF LITTER v4 (layer 4)
// the accepted leaf pile (T_LITTER: the same passes and look) plus
//   - pine needles in pairs (two thin bent sticks 3 - 6 cm joined at the base; the hill pines), between the leaf passes
//   - leaf damage as CARVED elements through the LEAF class only: insect holes that show the dark layer below
const needles = { name: 'pine needles', scatter: { cells: 12, per: 6, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 cp = cell * 3 + k / 2;                                            // one fascicle = two needles (k, k + 1) from the same base
  vec2 cu = cellUv( cell, vec2( 0.5 ) );
  if ( rnd( cp, 1u ) > 0.22 + 0.25 * fbm( cu, 3, 2, 131u ) ) return false;
  float a = rnd( cp, 5u ) * TAU + ( ( k % 2 ) == 0 ? 0.11 : - 0.11 ) * ( 0.5 + rnd( cp, 15u ) );
  e.shape = SH_CAPSULE; e.r = mix( 0.0035, 0.005, rnd( cp, 3u ) ); e.asp = mix( 4.5, 6.5, rnd( cp, 6u ) );
  float L = e.r * e.asp;                                                   // half length (m)
  e.c = 0.5 + ( rnd2( cp, 2u ) - 0.5 ) * 0.7 + vec2( cos( a ), - sin( a ) ) * L / ( uTile / float( CELLS ) );
  e.rot = a;
  e.hgt = mix( 0.00028, 0.00042, rnd( cp, 4u ) ); e.bend = mix( - 0.002, 0.002, rnd( cell * 7 + k, 7u ) );
  e.bury = mix( 0.05, 0.4, rnd( cp, 8u ) ); e.cls = 5.0; e.tone = 0.5 + 0.5 * rnd( cp, 9u ); e.extra = rnd( cp, 10u );
  return true;
}` } };
// v4b (planner 11-11, parity's ticket B frames: the litter near the stepping stones read as a mosaic of flat plates with dark outlines).
// T_LITTER's leaves are .2 - .3 mm thick and cupped UP, so the rim is a 1 - 2 mm cliff all round. Here 65 % lie DOMED (edges down on the
// ground: no cliff), the rest mildly cupped; all sunk partly into the bed; fewer of them, so soil shows between
const leavesV4 = (name, cells, per, prob, rlo, rhi, bury) => ({ name, scatter: { cells, per, reach: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k;
  if ( rnd( c2, 1u ) > ${F(prob)} ) return false;
  e.c = 0.5 + ( rnd2( c2, 2u ) - 0.5 ) * 0.9; e.rot = rnd( c2, 5u ) * TAU;
  float sp = rnd( c2, 14u );
  e.shape = SH_LEAF;
  e.r = mix( ${F(rlo)}, ${F(rhi)}, pow( rnd( c2, 3u ), 1.3 ) ) * ( sp < 0.2 ? 0.55 : 1.0 );
  e.asp = sp < 0.2 ? mix( 3.5, 5.0, rnd( c2, 6u ) ) : sp < 0.75 ? mix( 1.7, 2.4, rnd( c2, 6u ) ) : mix( 1.2, 1.5, rnd( c2, 6u ) );
  bool dome = rnd( c2, 16u ) < 0.65;
  e.hgt = dome ? mix( 0.0006, 0.0014, rnd( c2, 4u ) ) : mix( 0.00025, 0.0004, rnd( c2, 4u ) );
  e.bend = dome ? - e.hgt * mix( 0.6, 0.9, rnd( c2, 7u ) ) : mix( 0.0002, 0.0009, rnd( c2, 7u ) );
  e.stiff = 0.45; e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 8u ) ); e.rough = 0.0;
  e.cls = 4.0; e.tone = rnd( c2, 9u ); e.extra = rnd( c2, 10u );
  return true;
}` } });
// v4c (planner 11-11: the client approved the AMOUNT of litter; only the leaf shape was wrong): per-slot chances .60 / .50 / .35 (v4b had .36 / .28 / .22,
// T_LITTER has .85 / .75 / .50) = the 'q' amount of lookdev/litter_fix.js
const LEAVES_V4 = { 'leaves 1': leavesV4('leaves 1', 12, 3, 0.6, 0.012, 0.024, [0.3, 0.9]), 'leaves 2': leavesV4('leaves 2', 12, 3, 0.5, 0.011, 0.022, [0.1, 0.6]), 'leaves 3': leavesV4('leaves 3', 12, 2, 0.35, 0.01, 0.02, [0.0, 0.3]) };
const litterLookV4 = (s) => {
  const a = '    col *= 0.88 + 0.24 * v;', b = '  col *= pow( ao.r, 0.9 ) * ( 0.85 + 0.15 * ao.g );';
  for (const k of [a, b]) if (s.split(k).length !== 2) console.warn('[terrain_v4] litter look anchor not found once:', k.slice(0, 40));
  return s.replace(a, '    col *= ( 0.88 + 0.24 * v ) * mix( 0.78, 1.3, fract( t * 7.31 + x * 3.17 ) );   // v4b: leaves differ in value (one-tone plates)')
    .replace(b, '  col *= pow( ao.r, c == 4 ? 0.5 : 0.9 ) * ( 0.85 + 0.15 * ao.g );   // v4b: a soft foot under a leaf, no black rim');
};
// the litter BED (11-11): T_LITTER's 'crumbs' are a 3 - 6 mm lump in nearly every 13 mm cell, .4 - .7 r proud. Under the old leaf pavement they were
// hidden; between sparser leaves they read as a regular field of bumps, each with a dark crescent (parity's v4b frame at 3 x). Here: loose groups
// only (a low-frequency gate), lower and more sunk = a calm bed with a few crumb patches
const litterBed = (st) => {
  const a = 'bool spawn( ivec2 cell, int k, inout El e ) {', b = 'e.hgt = e.r * mix( 0.4, 0.7, rnd( c2, 4u ) );', c = 'e.bury = mix( 0.15, 0.45, rnd( c2, 7u ) );';
  const gl = st.scatter.glsl;
  for (const k of [a, b, c]) if (gl.split(k).length !== 2) console.warn('[litter] bed anchor not found once:', k.slice(0, 40));
  return { ...st, scatter: { ...st.scatter, glsl: gl.replace(a, a + NL + '  if ( fbm( cellUv( cell, vec2( 0.5 ) ), 5, 3, 57u ) < 0.08 && rnd( cell * 37 + k, 97u ) > 0.1 ) return false;   // crumbs in loose groups, calm fines between')
    .replace(b, 'e.hgt = e.r * mix( 0.25, 0.45, rnd( c2, 4u ) );').replace(c, 'e.bury = mix( 0.35, 0.75, rnd( c2, 7u ) );') } };
};
const LS = T_LITTER.steps.filter((s) => s.name !== 'leaf bits').map((s) => (s.name === 'crumbs' ? litterBed(s) : LEAVES_V4[s.name] || s)), lix = (n) => LS.findIndex((s) => s.name === n);
export const T_LITTER_V4 = {
  ...T_LITTER, name: 'mt_litter_v4', label: '落叶堆积 v4 (虚拟扫描)',
  look: litterLookV4(T_LITTER.look),
  steps: [
    ...LS.slice(0, lix('twigs') + 1),
    needles,
    ...LS.slice(lix('twigs') + 1),
    carveStep({ sockets: 0.45, sockC: 60, sr: [0.0008, 0.0022], sdepth: [0.25, 0.4], lip: 0.0, runnels: 0.0, pits: 0.0, seed: 900, kref: 0.0003, mark: false, only: 4, setCls: 13, name: 'leaf holes' }),
  ],
};

// ============================================================================================ MOSS ON SOIL v4 (layer 1)
// client 11-10 ('worst ground' frames): the moss read as a flat green stain with airbrushed edges. The terrain blends layers by
// weight + tile HEIGHT, so the tile itself must be TUFTS with real thickness and bare windows between them: where the moss weight
// runs out only the cushion tops survive -> the border breaks up into separate tufts instead of fading.
//   domes 22 - 40 mm (7 - 19 mm high, lumpy), cushions 8 - 22 mm, pioneer tufts 3 - 8 mm in the gaps and at the margin (their own
//   density field), flat feather mats, the ~1 mm shoot tips of T_MOSS on every cushion; bare humus windows (crumbs) ~ a third of the tile
// Classes as T_MOSS (14 cushion body, 15 shoot tip, 16 mat). The look is T_MOSS's + flank / crevice shading from the same height field.
const tuft = (name, cells, per, prob, rlo, rhi, o = {}) => {
  const { h = [0.3, 0.55], habs = null, bury = [0.1, 0.3], cls = 14, cseed = 101, cfreq = 4, win = [-0.25, 0.2], sharp = [0.32, 0.55], rough = 2.4, skew = 1.4, inv = 0, rk = 1 } = o;
  return { name, scatter: { cells, per, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k; vec2 cu = cellUv( cell, vec2( 0.5 ) );
  float dens = smoothstep( ${F(win[0])}, ${F(win[1])}, fbm( cu, ${cfreq}, 3, ${cseed}u ) );
  dens = mix( dens, 1.0 - dens, ${F(inv)} );
  if ( rnd( c2, 1u ) > ${F(prob)} * dens ) return false;
  place( c2, e, ${F(rlo)}, ${F(rhi)}, ${F(skew)} ); e.r *= ${F(rk)};
  e.shape = SH_ROUND; e.sharp = mix( ${F(sharp[0])}, ${F(sharp[1])}, rnd( c2, 11u ) ); e.asp = mix( 1.0, 1.5, rnd( c2, 6u ) );
  e.hgt = ${habs ? 'mix( ' + F(habs[0]) + ', ' + F(habs[1]) + ', rnd( c2, 4u ) )' : 'e.r * mix( ' + F(h[0]) + ', ' + F(h[1]) + ', rnd( c2, 4u ) )'}; e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 7u ) ); e.rough = ${F(rough)}; e.stiff = 0.3;
  e.cls = ${F(cls)}; e.tone = rnd( c2, 8u ); e.extra = rnd( c2, 9u );
  return true;
}` } };
};
const MS = T_MOSS.steps, mix_ = (n) => MS.findIndex((s) => s.name === n);
const mossLook = (s) => {
  const a = 'void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {', c = '  col *= pow( ao.r, 1.0 ) * ( 0.8 + 0.2 * ao.g );';
  for (const k of [a, c]) if (s.split(k).length !== 2) console.warn('[terrain_v4] moss look anchor not found once:', k.slice(0, 50));
  return s.replace(a, /* glsl */`float lowAt( vec2 uv, float h, float r ) {
  ivec2 px = ivec2( floor( uv * float( uN ) ) ); float m = 0.0;
  for ( int i = 0; i < 8; i ++ ) { float a = float( i ) * 0.785398 + 0.4; m += texelFetch( tS, wrapPx( px + ivec2( round( vec2( cos( a ), sin( a ) ) * r / texM() ) ) ), 0 ).r; }
  return m / 8.0 - h;
}
` + a)
    .replace(c, '  { float lw = 0.6 * lowAt( uv, s.r, 0.006 ) + 0.4 * lowAt( uv, s.r, 0.016 ), lwP = lowAt( uv, s.r, 0.034 );   // + in the crevices between cushions, - on the crowns' + NL
      + '    col *= 1.0 - 0.30 * smoothstep( 0.0003, 0.004, lw );   // round 4: soft dark creases (was - 38 %: black fissures)' + NL      + '    if ( c >= 14 && c <= 16 ) { col *= c == 16 ? 0.86 : ( 1.06 + 0.32 * smoothstep( 0.0003, 0.004, - lw ) ) * ( 1.0 + 0.22 * smoothstep( 0.0012, 0.009, - lwP ) - 0.16 * smoothstep( 0.0005, 0.006, lwP ) );   // round 7: VALUE steps - pillow tops clearly lighter than the thin mats (the dark step) and the creases; hue / saturation as round 5c' + NL
      + '      col = mix( col, col * vec3( 1.12, 1.09, 0.90 ), smoothstep( 0.0018, 0.0055, - lw ) );   // round 5: only the top crowns, as accents   // lighter, slightly yellower crowns (round 4b: 1.42 / 1.24 / .80 was lime)' + NL      + '      col = max( mix( vec3( dot( col, vec3( 0.2126, 0.7152, 0.0722 ) ) ), col, 0.92 ), vec3( 0.0 ) ) * vec3( 0.74, 0.82, 0.90 ); } else { col *= vec3( 0.72, 0.76, 0.68 ); } }   // round 5: deeper, slightly cooler, - 20 % saturation (garden carpet: hue 78-83, sat .46)   // a saturated MID green (round 4b: x 1.3 at full value was neon)' + NL
      + '  col *= pow( ao.r, 1.0 ) * ( 0.62 + 0.38 * ao.g );   // deeper cm-scale occlusion than T_MOSS (.8 + .2): thickness under a flat sky');
};
export const T_MOSS_V4 = {
  ...T_MOSS, name: 'mt_moss_v4', label: '土上苔藓 v4 (丛状, 虚拟扫描)',
  ao: { rMicro: 0.0016, rMax: 0.03 },
  steps: [
    MS[mix_('crumbs')],
    // round 3 (whole cushions): a HEIGHT HIERARCHY of pads - the blend is weight + height, so each dome crosses the threshold as a whole,
    // the tallest first; mats and pioneer tufts stay under every cushion and only close the carpet at a high weight
    // round 4 (soft pillows): each dome / cushion = a PAD (flat top, steep skirt: crosses the height blend as a whole) + a rounded CROWN on
    // it (same cell, same random stream -> the same place); smooth surfaces (rough .35 / .25: 2.6 put +- 7 mm of lumps on a 15 mm pad = rock)
    // round 7c: NO soil mounds under the pads (rounds 5 - 7b had 'mounds' r 60-125 mm, 3-7 mm, to merge pads into 12-25 cm cushions). Test 11-11: they raise the
    // tile relief 32.7 -> 37.1 mm and lift whole groups of pads together, so an isolated border pad crosses the height blend only partly = a dim olive
    // patch with a dark rim. Without them the border is separate bright pillows again (round 4b's form) in round 5c's colour
    tuft('domes', 10, 2, 0.85, 0.022, 0.045, { habs: [0.007, 0.013], bury: [0.02, 0.1], cseed: 101, cfreq: 3, win: [-0.3, 0.1], sharp: [0.30, 0.42], rough: 0.35 }),
    tuft('dome crowns', 10, 2, 0.85, 0.022, 0.045, { habs: [0.004, 0.008], bury: [0.0, 0.0], cseed: 101, cfreq: 3, win: [-0.3, 0.1], sharp: [0.75, 0.95], rough: 0.25, rk: 0.93 }),
    tuft('cushions', 26, 2, 0.9, 0.009, 0.022, { habs: [0.0035, 0.007], bury: [0.02, 0.12], cseed: 101, cfreq: 3, win: [-0.42, 0.02], sharp: [0.32, 0.45], rough: 0.35 }),
    tuft('cushion crowns', 26, 2, 0.9, 0.009, 0.022, { habs: [0.002, 0.0045], bury: [0.0, 0.0], cseed: 101, cfreq: 3, win: [-0.42, 0.02], sharp: [0.75, 0.95], rough: 0.25, rk: 0.93 }),
    tuft('mats', 60, 2, 0.95, 0.006, 0.016, { habs: [0.0008, 0.0022], cls: 16, cseed: 103, cfreq: 5, win: [-0.9, -0.3], rough: 0.8 }),   // round 5b: under 2.2 mm, so it only wins inside the closed carpet (2 - 4.5 mm smeared a dark olive film over the border soil); round 5: thin moss nearly everywhere (the bare windows read as punched holes)   // round 3b: denser and 2 - 4.5 mm, so the closed carpet has shallow valleys between the pads, not a crack network
    tuft('pioneer tufts', 70, 2, 0.42, 0.003, 0.008, { habs: [0.0008, 0.0045], cseed: 107, cfreq: 7, win: [-0.15, 0.35], sharp: [0.4, 0.65], rough: 1.8 }),
    MS[mix_('shoots')],
    // round 7d: no 'leaf bits' on the v4 moss tile. On the 2048 tile (v4/m7c_2k_view.jpg) they are flat ANGULAR dark-brown polygons up to ~6 cm lying on the
    // cushions = the 'punched holes' of the planner's note (c). Fallen leaves on moss come from the scene's litter layer and leaf instances
    ...MS.slice(mix_('shoots') + 1).filter((s) => s.name !== 'leaf bits'),
  ],
  look: mossLook(T_MOSS.look),
};

export const TERRAIN_V4 = { gravel: T_GRAVEL_V4, soil: T_HUMUS_V4, silt: T_SILT_V4, litter: T_LITTER_V4, moss: T_MOSS_V4 };
