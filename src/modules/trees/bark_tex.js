// GPU-generated, tileable bark textures (albedo sRGB, tangent normal, ORM = AO/roughness).
// One fragment shader, several bark "types". Rendered once into mip-mapped render targets.
// Texture tile = 0.6 m around (U) x 1.2 m along the stem (V), 768 x 1536 px  (~0.78 mm / px).
import * as THREE from 'three';
import { fetchJSON, loadKTX2 } from '../../core/baked.js';

export const BARK_TYPES = { fissured: 0, fine: 1, plated: 2, smooth: 3, mottled: 4, gnarled: 5, strips: 6, willow: 7, warty: 8 };
export const BARK_TILE = { u: 0.6, v: 1.2 };

const VS = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const FS = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform int uMode;      // 0 albedo, 1 height+roughness
uniform vec2 uRes;
uniform vec2 uTile;
uniform float uSeed;

vec2 hash2( vec2 p ) {
  p = vec2( dot( p, vec2( 127.1, 311.7 ) ), dot( p, vec2( 269.5, 183.3 ) ) ) + uSeed;
  return fract( sin( p ) * 43758.5453 );
}
float hash1( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) + uSeed * 1.37 ) * 43758.5453 ); }
// periodic gradient noise: p in lattice units, per = integer period
float gnoise( vec2 p, vec2 per ) {
  vec2 i = floor( p ), f = fract( p );
  vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  vec2 a = mod( i, per ), b = mod( i + vec2( 1.0, 0.0 ), per ), c = mod( i + vec2( 0.0, 1.0 ), per ), d = mod( i + vec2( 1.0, 1.0 ), per );
  float va = dot( hash2( a ) * 2.0 - 1.0, f );
  float vb = dot( hash2( b ) * 2.0 - 1.0, f - vec2( 1.0, 0.0 ) );
  float vc = dot( hash2( c ) * 2.0 - 1.0, f - vec2( 0.0, 1.0 ) );
  float vd = dot( hash2( d ) * 2.0 - 1.0, f - vec2( 1.0, 1.0 ) );
  return mix( mix( va, vb, u.x ), mix( vc, vd, u.x ), u.y ) * 1.45;
}
float fbm( vec2 uv, vec2 freq, int oct ) {
  float s = 0.0, a = 0.5; vec2 f = freq;
  for ( int i = 0; i < 7; i ++ ) { if ( i >= oct ) break; s += a * gnoise( uv * f, f ); f *= 2.0; a *= 0.5; }
  return s;
}
// periodic Worley with anisotropic metric m: returns F1, F2, cell id
vec3 worley( vec2 uv, vec2 freq, vec2 m ) {
  vec2 p = uv * freq; vec2 i = floor( p ), f = fract( p );
  float F1 = 9.0, F2 = 9.0, id = 0.0;
  for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
    vec2 o = vec2( float( x ), float( y ) );
    vec2 c = mod( i + o, freq );
    vec2 r = ( o + 0.1 + 0.8 * hash2( c ) - f ) * m;
    float d = length( r );
    if ( d < F1 ) { F2 = F1; F1 = d; id = hash1( c ); } else if ( d < F2 ) F2 = d;
  }
  return vec3( F1, F2, id );
}

// periodic Voronoi with true border distance (two-pass), anisotropic metric m (metres per lattice unit)
// returns (border distance in metres, cell id, distance to cell point in metres)
// Periodic Voronoi: cells computed in isotropic LATTICE space (so a frequency like (13,3) gives cells
// stretched 1:8 on the bark), while the border distance is measured in PHYSICAL metres: each bisector
// distance d (lattice units, unit normal n) maps to d / |n / m| with m = metres per lattice unit.
// returns (border distance in metres, cell id, normalised distance to the cell point)
vec3 voronoiB( vec2 uv, vec2 freq, vec2 m, vec2 jit ) {
  vec2 x = uv * freq; vec2 n = floor( x ), f = fract( x );
  vec2 mr = vec2( 0.0 ), mg = vec2( 0.0 ); float md = 1e9; float id = 0.0;
  for ( int j = - 1; j <= 1; j ++ ) for ( int i = - 1; i <= 1; i ++ ) {
    vec2 g = vec2( float( i ), float( j ) );
    vec2 o = 0.5 + ( hash2( mod( n + g, freq ) ) - 0.5 ) * jit;
    vec2 r = g + o - f;
    float d = dot( r, r );
    if ( d < md ) { md = d; mr = r; mg = g; id = hash1( mod( n + g, freq ) ); }
  }
  float bd = 1e9;
  for ( int j = - 2; j <= 2; j ++ ) for ( int i = - 2; i <= 2; i ++ ) {
    vec2 g = mg + vec2( float( i ), float( j ) );
    vec2 o = 0.5 + ( hash2( mod( n + g, freq ) ) - 0.5 ) * jit;
    vec2 r = g + o - f;
    vec2 dr = r - mr;
    if ( dot( dr, dr ) > 1e-8 ) {
      vec2 nn = normalize( dr );
      float d = dot( 0.5 * ( mr + r ), nn );
      bd = min( bd, d / length( nn / m ) );
    }
  }
  return vec3( bd, id, sqrt( md ) );
}
vec2 M( vec2 freq ) { return uTile / freq; }        // metres per lattice unit for a frequency
vec2 warp( vec2 uv, vec2 fq, vec2 amp ) { return uv + vec2( fbm( uv, fq, 3 ), fbm( uv + 0.37, fq, 3 ) ) * amp; }

// ---------------------------------------------------------------------------------------
// crack network helper: two voronoi scales (secondary cracks split some ridges), border distance in metres
vec3 crackNet( vec2 q, vec2 f1, vec2 f2, float splitP, float sel ) {
  vec3 a = voronoiB( q, f1, M( f1 ), vec2( 0.95 ) );
  vec3 b = voronoiB( q + 0.37, f2, M( f2 ), vec2( 0.95 ) );
  float use = sel * step( 1.0 - splitP, fract( b.y * 7.13 + a.y ) );
  float d = min( a.x, mix( 1e3, b.x * 1.15, use ) );
  return vec3( d, a.y, b.y );
}
void bark( vec2 uv, out float h, out vec3 col, out float rough ) {
  h = 0.5; col = vec3( 0.1 ); rough = 0.9;
  #if BARK_TYPE == 0 || BARK_TYPE == 7 || BARK_TYPE == 5
  {   // fissured barks from anisotropic |noise| fields: narrow V fissures, broad rounded corky ridges,
      // interlacing secondary fissures, occasional cross-checks. 7 willow (coarse), 0 ginkgo/wingnut, 5 ancient plum
    #if BARK_TYPE == 7
    vec2 F1 = vec2( 14.0, 3.0 ), F2 = vec2( 27.0, 5.0 ); float wq = 0.06, sharp = 0.42, cross = 0.55;
    vec3 topA = vec3( 0.27, 0.25, 0.22 ), topB = vec3( 0.42, 0.4, 0.36 ); vec3 gro = vec3( 0.06, 0.046, 0.034 );
    #elif BARK_TYPE == 0
    vec2 F1 = vec2( 18.0, 3.0 ), F2 = vec2( 33.0, 6.0 ); float wq = 0.045, sharp = 0.5, cross = 0.4;
    vec3 topA = vec3( 0.23, 0.215, 0.19 ), topB = vec3( 0.36, 0.34, 0.31 ); vec3 gro = vec3( 0.045, 0.035, 0.027 );
    #else
    vec2 F1 = vec2( 17.0, 8.0 ), F2 = vec2( 29.0, 15.0 ); float wq = 0.08, sharp = 0.4, cross = 1.0;    // ancient plum: broken dark blocks
    vec3 topA = vec3( 0.11, 0.1, 0.09 ), topB = vec3( 0.22, 0.21, 0.19 ); vec3 gro = vec3( 0.025, 0.02, 0.017 );
    #endif
    vec2 q = warp( uv, vec2( 3.0, 2.0 ), vec2( wq, wq * 0.9 ) );
    q = warp( q, vec2( 9.0, 5.0 ), vec2( wq * 0.25, wq * 0.35 ) );
    float n1 = gnoise( q * F1, F1 );
    float n2 = gnoise( q * F2 + 3.7, F2 );
    float sel = smoothstep( -0.2, 0.4, gnoise( uv * vec2( 4.0, 3.0 ) + 1.3, vec2( 4.0, 3.0 ) ) );
    float f1 = pow( abs( n1 ), sharp );
    float f2 = pow( clamp( abs( n2 ) * 1.25 + 0.12 + 0.6 * ( 1.0 - sel ), 0.0, 1.0 ), sharp );
    float fis = min( f1, f2 );                                          // 0 in fissures, ~1 on ridge tops
    // ridges bridge across fissures here and there: fissures end, merge and restart (no endless cables)
    float bridge = smoothstep( 0.1, 0.45, fbm( q + 5.1, vec2( F1.x * 0.6, F1.y * 4.0 ), 3 ) );
    fis = mix( fis, max( fis, 0.85 ), bridge );
    // cross-checks: short horizontal breaks across the ridges (broken plates, never a full net)
    vec2 FC = vec2( floor( F1.x * 0.35 ), F1.y * 7.0 );
    float hc = abs( gnoise( q * FC + 7.7, FC ) );                       // horizontal checks (zero lines run across)
    float brk = smoothstep( 0.06, 0.0, hc ) * smoothstep( 0.1, 0.4, gnoise( q * vec2( F1.x, F1.y * 2.0 ) + 2.2, vec2( F1.x, F1.y * 2.0 ) ) ) * cross;
    vec3 v = vec3( 0.0, fract( floor( q.x * F1.x ) * 0.618 + floor( q.y * F1.y * 2.0 ) * 0.37 ), 0.0 );
    fis *= 1.0 - 0.75 * brk;
    float cork = fbm( uv, vec2( 70.0, 34.0 ), 5 );
    float fib = fbm( uv, vec2( 110.0, 6.0 ), 3 );
    float big = fbm( uv, vec2( 3.0, 2.0 ), 4 );
    h = 0.08 + 0.72 * fis + 0.1 * cork * fis + 0.04 * fib * fis + 0.06 * big;
    float t = smoothstep( 0.12, 0.95, fis );
    vec3 top = mix( topA, topB, clamp( cork * 0.6 + 0.5 + big * 0.3, 0.0, 1.0 ) ) * ( 0.9 + 0.14 * fib );
    col = mix( gro, top, t ) * ( 0.86 + 0.28 * fract( v.y * 3.7 ) * t );
    col = mix( col, vec3( 0.12, 0.15, 0.09 ), ( 1.0 - t ) * 0.3 * smoothstep( 0.0, 0.6, big + 0.3 ) );   // algae in the fissures
    col = mix( col, col * 1.18 + vec3( 0.02 ), smoothstep( 0.55, 0.9, cork ) * t * 0.5 );                // weathered pale crests
    #if BARK_TYPE == 5
    { // plum: pits and grey crustose lichen on the blocks
      vec3 Pw = worley( uv, vec2( 40.0, 80.0 ), vec2( 1.0, 0.5 ) );
      float pit = ( 1.0 - smoothstep( 0.05, 0.16, Pw.x ) ) * step( 0.7, Pw.z );
      h -= 0.1 * pit;
      col = mix( col, vec3( 0.34, 0.36, 0.31 ) * ( 0.85 + 0.3 * cork ), smoothstep( 0.1, 0.3, fbm( uv + 4.0, vec2( 6.0, 4.0 ), 4 ) ) * 0.55 * t );
      col *= 1.0 - 0.5 * pit;
    }
    #endif
    rough = mix( 0.98, 0.9, t );
  }
  #elif BARK_TYPE == 1
  {   // camphor 香樟 / crabapple: long, wandering, DEEP longitudinal fissures (polygonal ridges 3-5 cm wide) that
      // horizontal breaks cut into oblong blocks (5-13 cm, staggered from ridge to ridge, each block at its own
      // height / tilt / tone); fissure walls a brown gradient, not a drawn line
    vec2 q = warp( uv, vec2( 3.0, 2.0 ), vec2( 0.03, 0.06 ) );
    q = warp( q, vec2( 9.0, 6.0 ), vec2( 0.008, 0.016 ) );
    q = warp( q, vec2( 26.0, 18.0 ), vec2( 0.004, 0.004 ) );        // ragged ridge edges
    vec2 fA = vec2( 14.0, 4.0 ), fW = vec2( 9.0, 3.0 );                    // narrow and broad ridge regions
    vec3 a = voronoiB( q, fA, M( fA ), vec2( 0.92 ) );
    vec3 aw = voronoiB( q + 0.17, fW, M( fW ), vec2( 0.92 ) );
    if ( fbm( uv + 6.1, vec2( 3.0, 2.0 ), 2 ) > 0.05 ) a = aw;
    float n = floor( mix( 9.0, 22.0, fract( a.y * 13.7 ) ) );               // blocks per 1.2 m on this ridge
    float x = q.y * n + a.y * 7.0 + 0.25 * sin( 6.2832 * q.x * 3.0 + a.y * 6.0 );
    float dB = min( fract( x ), 1.0 - fract( x ) ) * uTile.y / n;          // distance to the ridge's next break (m)
    float brkOn = step( 0.2, fract( floor( x ) * 0.618 + a.y * 3.1 ) );    // a few breaks are missing: longer blocks
    float wv = smoothstep( -0.6, 0.6, fbm( uv + 1.3, vec2( 5.0, 3.0 ), 3 ) );
    float wA = mix( 0.005, 0.012, wv ), wB = wA * mix( 0.4, 0.75, fract( a.y * 5.3 ) );
    float edge = smoothstep( 0.0, wA, a.x ) * mix( 1.0, smoothstep( 0.0, wB, dB ), brkOn );
    // depth profile: V-shaped fissure walls (sloped, visible) rising to a flat-ish block top
    float sh = smoothstep( 0.0, wA * 3.2, a.x ) * mix( 1.0, smoothstep( 0.0, wB * 3.0, dB ), brkOn );
    float pid = fract( a.y * 3.7 + floor( x ) * 0.381 );
    float tilt = fbm( uv + pid * 9.0, vec2( 6.0, 3.0 ), 2 );
    float fibr = fbm( uv, vec2( 130.0, 16.0 ), 4 );
    float scal = fbm( uv + 3.3, vec2( 60.0, 40.0 ), 3 );
    h = 0.02 + sh * ( 0.5 + 0.3 * pid + 0.14 * tilt ) + 0.05 * fibr * sh + 0.045 * scal * sh;
    vec3 top = mix( vec3( 0.13, 0.115, 0.1 ), vec3( 0.26, 0.235, 0.205 ), clamp( pid * 0.8 + 0.35 * tilt + 0.15, 0.0, 1.0 ) ) * ( 0.86 + 0.24 * fibr ) * ( 0.92 + 0.14 * scal );
    top = mix( top, top * vec3( 1.15, 1.13, 1.08 ) + 0.015, smoothstep( 0.65, 0.95, pid ) * 0.45 );      // weathered pale blocks
    vec3 wall = vec3( 0.13, 0.085, 0.062 ) * ( 0.85 + 0.3 * fibr );                                      // reddish-brown inner bark
    col = mix( vec3( 0.06, 0.045, 0.036 ), wall, smoothstep( 0.0, 0.3, sh ) );
    col = mix( col, top, smoothstep( 0.3, 0.85, sh ) );
    col = mix( col, vec3( 0.1, 0.12, 0.08 ), ( 1.0 - sh ) * 0.2 );                                        // algae in the fissures
    rough = mix( 0.97, 0.87, edge );
  }
  #elif BARK_TYPE == 2
  {   // r5 black pine 黑松: irregular plates 3-15 cm wide (1.5-3x taller), NOT a cellular net. A strong 3-octave domain
      // warp stretches / squeezes the cells (plate sizes vary ~3x) and bends every border; the borders are steep, deep,
      // near-black fissures whose width and depth change along their length (some die out inside a plate, some merge into
      // a shallow groove); the plate edges are ragged (flaking); the plate tops are dark charcoal and scaly: stacked flakes
      // with ragged risers and shadow lips, paler weathered top flakes, red-brown under-bark only where a flake has fallen.
    vec2 q = warp( uv, vec2( 2.0, 2.0 ), vec2( 0.11, 0.17 ) );
    q = warp( q, vec2( 6.0, 5.0 ), vec2( 0.026, 0.036 ) );
    vec2 qr = warp( q, vec2( 23.0, 19.0 ), vec2( 0.0065, 0.006 ) );     // ragged, flaking plate edges
    vec2 fA = vec2( 5.0, 5.0 ), fB = vec2( 11.0, 9.0 );
    vec3 a = voronoiB( qr, fA, M( fA ), vec2( 1.0 ) );
    vec3 b = voronoiB( qr + 0.41, fB, M( fB ), vec2( 1.0 ) );
    float sB = step( 0.3, fract( a.y * 5.31 ) );                        // ~70 % of the big plates are split (sizes 5-15 cm)
    float fsA = smoothstep( -0.45, 0.1, fbm( q + 2.9, vec2( 7.0, 3.0 ), 3 ) );                 // fissure strength along borders
    float fsB = smoothstep( -0.1, 0.4, fbm( q + 6.3, vec2( 9.0, 4.0 ), 3 ) ) * sB;           // splits die out
    float wv = smoothstep( -0.6, 0.6, fbm( uv + 1.1, vec2( 4.0, 3.0 ), 3 ) );
    float jag = fbm( uv + 3.7, vec2( 60.0, 45.0 ), 2 ) * 0.5 + 0.5;    // flake bites along the edges
    float wA = mix( 0.009, 0.022, wv ) * mix( 0.45, 1.0, fsA ) * ( 0.75 + 0.5 * jag );   // wide, deep main fissures (1-4 cm)
    float wB = mix( 0.004, 0.011, wv ) * fsB * ( 0.7 + 0.6 * jag );
    float pA = smoothstep( wA * 0.45, wA * 1.15, a.x );                  // r6: steeper walls (the plates read bevelled, like carved rubber)
    float pB = mix( 1.0, smoothstep( max( wB, 1e-4 ) * 0.3, max( wB, 1e-4 ) * 1.5, b.x ), smoothstep( 0.05, 0.35, fsB ) );
    float dpA = mix( 0.4, 1.0, fsA );
    float plate = min( mix( 1.0 - dpA, 1.0, pA ), mix( 1.0 - 0.6 * fsB, 1.0, pB ) );
    // horizontal breaks across the plates (blocky, not long shields): short, partial, at irregular heights
    vec2 FC = vec2( 3.0, 13.0 );
    float hc = abs( gnoise( qr * FC + 7.7, FC ) );
    float brk = smoothstep( 0.07, 0.0, hc ) * smoothstep( 0.05, 0.4, gnoise( q * vec2( 7.0, 11.0 ) + 2.2, vec2( 7.0, 11.0 ) ) );
    plate = min( plate, 1.0 - 0.75 * brk );
    float onPlate = smoothstep( 0.6, 0.97, plate );
    float pid = fract( a.y * 2.3 + sB * step( 0.2, fsB ) * b.y * 0.71 );
    float tilt = fbm( uv + pid * 11.0, vec2( 3.0, 3.0 ), 2 );
    float lift = 0.38 + 0.36 * fract( pid * 7.13 );
    // scaly flakes: terraces of a warped fbm, horizontally stretched -> ragged step edges ~1.5-4 cm apart
    vec2 qf = warp( q, vec2( 23.0, 31.0 ), vec2( 0.005, 0.004 ) );
    float tf = ( fbm( qf + pid * 3.0, vec2( 15.0, 26.0 ), 4 ) * 0.5 + 0.5 ) * 4.0;
    float fr = fract( tf );
    float riser = smoothstep( 0.0, 0.08, fr ) * smoothstep( 1.0, 0.92, fr );   // 0 on a flake edge
    float layer = ( floor( tf ) + smoothstep( 0.88, 1.0, fr ) ) / 4.0;
    float rg = fbm( uv, vec2( 80.0, 50.0 ), 5 );
    float grit = fbm( uv + 5.5, vec2( 170.0, 120.0 ), 3 );
    h = 0.02 + plate * lift + onPlate * ( 0.18 * layer + 0.1 * tilt ) + 0.1 * rg * onPlate + 0.08 * grit * onPlate - 0.04 * ( 1.0 - riser ) * onPlate;   // r6: rougher plate tops, sharper flake risers
    float exposed = onPlate * smoothstep( 0.42, 0.12, layer + 0.2 * tilt ) * step( 0.55, fract( pid * 3.1 + floor( tf ) * 0.37 ) ) * smoothstep( -0.15, 0.3, rg + 0.1 );
    float ptone = fract( pid * 5.7 );
    vec3 grey = mix( vec3( 0.04, 0.037, 0.034 ), mix( vec3( 0.11, 0.104, 0.096 ), vec3( 0.12, 0.1, 0.082 ), step( 0.6, ptone ) ), clamp( ptone * 0.5 + 0.3 * tilt + 0.45 * layer, 0.0, 1.0 ) );
    grey *= ( 0.78 + 0.36 * rg ) * ( 0.85 + 0.3 * grit );
    grey = mix( grey, vec3( 0.17, 0.165, 0.155 ) * ( 0.8 + 0.4 * grit ), smoothstep( 0.55, 0.95, layer ) * smoothstep( 0.0, 0.5, rg + 0.3 ) * 0.55 );   // weathered pale top flakes
    vec3 red = mix( vec3( 0.13, 0.058, 0.032 ), vec3( 0.22, 0.1, 0.05 ), clamp( rg + 0.5, 0.0, 1.0 ) ) * ( 0.85 + 0.3 * grit );
    col = mix( grey, red, clamp( exposed, 0.0, 1.0 ) * 0.85 );
    col *= mix( 0.55, 1.0, riser );                                     // shadow lip under every flake edge
    // fissures: steep charcoal walls, near-black floors (no coloured outline)
    vec3 fis = mix( vec3( 0.012, 0.009, 0.007 ), vec3( 0.075, 0.045, 0.03 ) * ( 0.75 + 0.5 * rg ) * ( 0.8 + 0.4 * jag ), smoothstep( 0.1, 0.62, plate ) );   // warm-brown flaky walls, black floors
    col = mix( fis, col, onPlate );
    float lp = fbm( uv + 7.7, vec2( 6.0, 5.0 ), 4 ) + 0.35 * fbm( uv + 2.2, vec2( 23.0, 19.0 ), 3 );
    float lich = smoothstep( 0.38, 0.52, lp ) * onPlate;
    col = mix( col, vec3( 0.27, 0.29, 0.25 ) * ( 0.8 + 0.3 * grit ) * mix( 1.0, 0.85, smoothstep( 0.52, 0.72, lp ) ), lich * 0.55 );
    h += 0.012 * lich;
    rough = mix( 0.99, mix( 0.93, 0.97, grit * 0.5 + 0.5 ), onPlate );
  }
  #elif BARK_TYPE == 3 || BARK_TYPE == 8
  {   // smooth grey bark (magnolia, osmanthus, maple, loquat, wintersweet) / 8: hackberry with corky warts
    float b = fbm( uv, vec2( 3.0, 2.0 ), 5 );
    float f = fbm( uv, vec2( 28.0, 14.0 ), 4 );
    float stri = fbm( uv, vec2( 70.0, 4.0 ), 3 );
    vec3 L = worley( uv, vec2( 13.0, 80.0 ), vec2( 2.6, 0.45 ) );              // small horizontal lenticel dashes
    float lent = ( 1.0 - smoothstep( 0.1, 0.3, L.x ) ) * step( 0.68, L.z ) * smoothstep( -0.3, 0.3, gnoise( uv * vec2( 6.0, 9.0 ), vec2( 6.0, 9.0 ) ) );
    float wr = smoothstep( 0.62, 0.92, abs( fbm( uv, vec2( 2.0, 16.0 ), 2 ) ) );         // growth rings / folds
    float wrf = smoothstep( 0.75, 0.95, abs( fbm( uv + 1.7, vec2( 5.0, 40.0 ), 2 ) ) );   // fine wrinkles
    float streak = smoothstep( 0.15, 0.85, fbm( uv, vec2( 16.0, 1.0 ), 3 ) * 0.5 + 0.5 );
    float lich = smoothstep( 0.08, 0.2, fbm( uv + 7.3, vec2( 4.0, 3.0 ), 5 ) );
    float lich2 = smoothstep( 0.18, 0.26, fbm( uv + 3.1, vec2( 7.0, 5.0 ), 4 ) );
    h = 0.5 + 0.06 * b + 0.025 * f + 0.02 * stri + 0.1 * lent - 0.05 * wr - 0.025 * wrf + 0.03 * lich;
    vec3 base = vec3( 0.34, 0.33, 0.3 ) * ( 0.8 + 0.36 * ( b * 0.5 + 0.5 ) ) * ( 0.94 + 0.1 * f ) * ( 0.96 + 0.06 * stri );
    base *= 1.0 - 0.2 * streak;
    base = mix( base, base * vec3( 0.62, 0.6, 0.56 ), wr * 0.7 + wrf * 0.4 );
    base = mix( base, vec3( 0.44, 0.4, 0.34 ), lent * 0.55 );
    base = mix( base, vec3( 0.16, 0.2, 0.12 ), smoothstep( 0.1, 0.6, fbm( uv + 3.0, vec2( 3.0, 2.0 ), 4 ) ) * 0.35 );   // green algae film
    vec3 lc = mix( vec3( 0.47, 0.51, 0.43 ), vec3( 0.62, 0.62, 0.58 ), lich2 );
    col = mix( base, lc * ( 0.85 + 0.25 * f ), lich * 0.72 );
    rough = mix( 0.6 + 0.12 * streak, 0.92, lich );
    #if BARK_TYPE == 8
    // hackberry 朴树: smooth PALE grey with a crisp fine grain (no blur at 1 m), less algae, corky warts in two sizes
    // (single and in short horizontal rows) and short corky ridges
    col = mix( col, vec3( 0.52, 0.51, 0.48 ) * ( 0.86 + 0.24 * ( b * 0.5 + 0.5 ) ) * ( 0.95 + 0.08 * f ), 0.74 );   // r5: paler, little algae (Celtis is light grey)
    float fine = fbm( uv, vec2( 170.0, 120.0 ), 4 );
    float pore = ( 1.0 - smoothstep( 0.02, 0.12, worley( uv + 0.9, vec2( 60.0, 160.0 ), vec2( 2.0, 0.6 ) ).x ) ) * 0.6;
    h += 0.035 * fine - 0.03 * pore;
    col *= ( 0.93 + 0.14 * fine ) * ( 1.0 - 0.25 * pore );
    vec3 Wt = worley( uv, vec2( 11.0, 20.0 ), vec2( 1.0, 1.0 ) );
    float wart = ( 1.0 - smoothstep( 0.04, 0.36, Wt.x ) ) * step( 0.62, Wt.z );
    vec3 Ws = worley( uv + 0.53, vec2( 27.0, 50.0 ), vec2( 1.0, 1.0 ) );
    float wart2 = ( 1.0 - smoothstep( 0.03, 0.3, Ws.x ) ) * step( 0.68, Ws.z ) * smoothstep( -0.1, 0.4, gnoise( uv * vec2( 5.0, 11.0 ) + 4.0, vec2( 5.0, 11.0 ) ) );
    vec3 Rg = worley( uv + 0.21, vec2( 7.0, 30.0 ), vec2( 2.2, 0.6 ) );
    float cr = ( 1.0 - smoothstep( 0.05, 0.3, Rg.x ) ) * step( 0.7, Rg.z );    // short corky ridges
    float wk = max( max( wart, wart2 * 0.9 ), cr * 0.8 ) * ( 0.75 + 0.25 * f );
    float wkT = fbm( uv, vec2( 150.0, 150.0 ), 3 );
    h += 0.45 * wk + 0.14 * wk * wkT;
    col = mix( col, vec3( 0.33, 0.305, 0.27 ) * ( 0.72 + 0.5 * ( wkT * 0.5 + 0.5 ) ), wk * 0.85 );
    rough = mix( rough, 0.95, wk );
    #endif
  }
  #elif BARK_TYPE == 4
  {   // exfoliating mottled (crape myrtle, zelkova): soft patches of fresh / older bark, faint flake edges
    vec2 q = warp( uv, vec2( 3.0, 2.0 ), vec2( 0.1, 0.12 ) );
    vec3 v = voronoiB( q, vec2( 5.0, 4.0 ), M( vec2( 5.0, 4.0 ) ), vec2( 0.9 ) );
    vec3 v2 = voronoiB( q + 0.5, vec2( 9.0, 7.0 ), M( vec2( 9.0, 7.0 ) ), vec2( 0.9 ) );
    float id = fract( v.y + v2.y * 0.37 );
    vec3 c0 = vec3( 0.5, 0.4, 0.31 ), c1 = vec3( 0.42, 0.36, 0.3 ), c2 = vec3( 0.36, 0.35, 0.32 ), c3 = vec3( 0.3, 0.25, 0.2 );
    vec3 pc = id < 0.3 ? c0 : id < 0.55 ? c1 : id < 0.85 ? c2 : c3;
    float s1 = fbm( uv + id * 5.0, vec2( 8.0, 5.0 ), 4 );
    pc *= 0.86 + 0.24 * s1;
    float e = min( v.x, v2.x * 1.4 );
    float edge = smoothstep( 0.0, 0.006, e );
    float f = fbm( uv, vec2( 40.0, 18.0 ), 3 );
    float stri = fbm( uv, vec2( 64.0, 5.0 ), 3 );
    col = mix( pc * 0.86, pc, edge ) * ( 0.95 + 0.08 * f ) * ( 0.97 + 0.05 * stri );
    h = 0.5 + 0.03 * id + 0.02 * f + 0.025 * edge + 0.015 * s1 + 0.01 * stri;
    rough = 0.5 + 0.12 * f;
  }
  #elif BARK_TYPE == 6
  {   // podocarpus / pomegranate: long fibrous strips peeling in thin ribbons
    vec2 q = warp( uv, vec2( 4.0, 2.0 ), vec2( 0.03, 0.0 ) );
    vec3 v = voronoiB( q, vec2( 16.0, 2.0 ), M( vec2( 16.0, 2.0 ) ), vec2( 0.85 ) );
    vec3 v2 = voronoiB( q + 0.4, vec2( 28.0, 5.0 ), M( vec2( 28.0, 5.0 ) ), vec2( 0.85 ) );
    float e = min( v.x, v2.x * 1.5 );
    float strip = smoothstep( 0.0012, 0.005, e );
    float fib = fbm( uv, vec2( 90.0, 6.0 ), 3 );
    float f = fbm( uv, vec2( 26.0, 10.0 ), 3 );
    float peel = smoothstep( 0.3, 0.6, fbm( uv + v.y, vec2( 6.0, 3.0 ), 3 ) * 0.5 + 0.5 );
    h = strip * ( 0.55 + 0.25 * v.y + 0.1 * peel ) + 0.1 * fib + 0.1 * f;
    col = mix( vec3( 0.06, 0.035, 0.022 ), vec3( 0.19, 0.12, 0.08 ) * ( 0.85 + 0.3 * v.y ), strip );
    col = mix( col, vec3( 0.2, 0.185, 0.17 ), smoothstep( 0.1, 0.6, f ) * strip * 0.6 );
    col = mix( col, col * vec3( 1.25, 1.05, 0.9 ), peel * 0.4 );
    col *= 0.82 + 0.36 * ( fib * 0.5 + 0.5 );
    rough = 0.88;
  }
  #endif
}
void main() {
  float h; vec3 col; float rough;
  bark( vUv, h, col, rough );
  if ( uMode == 0 ) gl_FragColor = vec4( col, 1.0 );
  else gl_FragColor = vec4( h, rough, 0.0, 1.0 );
}`;

const DERIVE_FS = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D uH;
uniform int uMode;      // 0 normal, 1 ORM
uniform vec2 uRes, uTile;
uniform float uDepth;
float H( vec2 o ) { return texture2D( uH, vUv + o / uRes ).r; }
void main() {
  float h = H( vec2( 0.0 ) );
  if ( uMode == 0 ) {
    float hx = H( vec2( 1.0, 0.0 ) ) - H( vec2( - 1.0, 0.0 ) );
    float hy = H( vec2( 0.0, 1.0 ) ) - H( vec2( 0.0, - 1.0 ) );
    vec2 texel = uTile / uRes;
    vec3 n = normalize( vec3( - hx * uDepth / ( 2.0 * texel.x ), - hy * uDepth / ( 2.0 * texel.y ), 1.0 ) );
    gl_FragColor = vec4( n * 0.5 + 0.5, 1.0 );
  } else {
    float avg = 0.0;   // cavity: height relative to the local neighbourhood
    for ( int i = 0; i < 8; i ++ ) { float a = float( i ) * 0.785398; avg += H( vec2( cos( a ), sin( a ) ) * 6.0 ) + H( vec2( cos( a + 0.39 ), sin( a + 0.39 ) ) * 14.0 ); }
    avg /= 16.0;
    float cav = smoothstep( -0.25, 0.1, h - avg );
    float ao = mix( 0.32, 1.0, smoothstep( 0.0, 0.6, h ) ) * mix( 0.55, 1.0, cav );
    gl_FragColor = vec4( ao, texture2D( uH, vUv ).g, 0.0, 1.0 );
  }
}`;
const DEPTH = { 0: 0.02, 7: 0.024, 1: 0.016, 2: 0.05, 3: 0.005, 4: 0.004, 5: 0.022, 6: 0.01, 8: 0.012 };

/**
 * Render all requested bark types (async: shader programs compile in parallel off the main thread).
 * Returns { typeName: { map, normalMap, ormMap } }.
 */
export async function buildBarkTextures(renderer, names, { w = 768, h = 1536, precompile = null, yieldFn = null, gpuIdle = null } = {}) {
  const t0 = performance.now();
  const manifest = await fetchJSON('./baked/trees/bark_manifest.json');
  if (manifest) {
    const out = {};
    await Promise.all(names.map(async (name) => {
      const [map, normalMap, ormMap] = await Promise.all([
        loadKTX2(renderer, `./baked/trees/bark_${name}__map.ktx2`, { srgb: true, anisotropy: 8 }),
        loadKTX2(renderer, `./baked/trees/bark_${name}__normalMap.ktx2`, { srgb: false, anisotropy: 8 }),
        loadKTX2(renderer, `./baked/trees/bark_${name}__ormMap.ktx2`, { srgb: false, anisotropy: 8 }),
      ]);
      map.name = `bark_${name}_map`; normalMap.name = `bark_${name}_normalMap`; ormMap.name = `bark_${name}_ormMap`;
      out[name] = { map, normalMap, ormMap };
    }));
    out._ms = performance.now() - t0; out._compileMs = 0;
    console.log(`[trees] loaded ${names.length} pre-baked KTX2/BC7 bark sets in ${Math.round(out._ms)} ms`);
    return out;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const res = new THREE.Vector2(w, h), tile = new THREE.Vector2(BARK_TILE.u, BARK_TILE.v);
  const quads = {};
  let seed = 3.1;
  for (const name of names) {
    const mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, depthTest: false, depthWrite: false, defines: { BARK_TYPE: BARK_TYPES[name] },
      uniforms: { uMode: { value: 0 }, uRes: { value: res }, uTile: { value: tile }, uSeed: { value: (seed += 1.7) } } });
    const q = new THREE.Mesh(geo, mat); q.frustumCulled = false; scene.add(q); quads[name] = q;
  }
  const dmat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: DERIVE_FS, depthTest: false, depthWrite: false,
    uniforms: { uH: { value: null }, uMode: { value: 0 }, uRes: { value: res }, uTile: { value: tile }, uDepth: { value: 0.01 } } });
  const dq = new THREE.Mesh(geo, dmat); dq.frustumCulled = false; scene.add(dq);
  const mk = (cs, mips = true, type = THREE.UnsignedByteType) => new THREE.WebGLRenderTarget(w, h, {
    type, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: mips, minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
    magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, colorSpace: cs, anisotropy: mips ? 8 : 1 });
  const hRT = mk(THREE.NoColorSpace, false, THREE.HalfFloatType);
  // r5 (CONTRACT 11.9): compile every program variant the bake will use (sRGB albedo target AND linear height / normal /
  // ORM targets: the output colour space is part of the program) off the main thread BEFORE the first render; the
  // round-4 compileAsync only covered the canvas (sRGB) variant, the linear ones linked synchronously on first use
  try {
    if (precompile) {
      const aProbe = mk(THREE.SRGBColorSpace, false);
      await precompile(scene, cam, { target: aProbe, scene });
      await precompile(scene, cam, { target: hRT, scene });
      aProbe.dispose();
    } else if (renderer.compileAsync) await renderer.compileAsync(scene, cam);
  } catch (e) { /* fall back to sync compile */ }
  const tCompile = performance.now() - t0;

  const solo = (obj) => { for (const c of scene.children) c.visible = c === obj; };
  const out = {};
  for (const name of names) {
    if (yieldFn) await yieldFn();
    // renderer state is taken and restored per type (other modules run between the awaits)
    const prevRT = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
    renderer.autoClear = true;
    const q = quads[name]; solo(q);
    const rec = {};
    const aRT = mk(THREE.SRGBColorSpace);
    q.material.uniforms.uMode.value = 0; renderer.setRenderTarget(aRT); renderer.render(scene, cam);
    q.material.uniforms.uMode.value = 1; renderer.setRenderTarget(hRT); renderer.render(scene, cam);
    solo(dq); dmat.uniforms.uH.value = hRT.texture; dmat.uniforms.uDepth.value = DEPTH[BARK_TYPES[name]];
    const nRT = mk(THREE.NoColorSpace), oRT = mk(THREE.NoColorSpace);
    dmat.uniforms.uMode.value = 0; renderer.setRenderTarget(nRT); renderer.render(scene, cam);
    dmat.uniforms.uMode.value = 1; renderer.setRenderTarget(oRT); renderer.render(scene, cam);
    rec.map = aRT.texture; rec.normalMap = nRT.texture; rec.ormMap = oRT.texture;
    for (const [k, v] of Object.entries(rec)) v.name = `bark_${name}_${k}`;
    out[name] = rec;
    renderer.setRenderTarget(prevRT); renderer.autoClear = prevAuto;
    if (gpuIdle) await gpuIdle(5000);   // let the GPU finish this type before the next
  }
  hRT.dispose();
  for (const q of Object.values(quads)) q.material.dispose();
  dmat.dispose(); geo.dispose();
  // r7 s3 matint (M3): ?mtbark=1 replaces the maps of the types that have a generator family (trees/barkgen.js); off = unchanged

  out._ms = performance.now() - t0; out._compileMs = tCompile;
  return out;
}
