// lookdev/glsl.js — shared GLSL for the procedural material generator (r7 stage-3 prototype).
// Everything is PERIODIC over one tile (uv 0..1) so the generated maps tile seamlessly.
// Heights are in METRES throughout (physical relief, not 0..1), texel size = uTile / N.

export const VS = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

export const LIB = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
layout( location = 0 ) out highp vec4 pc_fragColor;   // three declares no output for GLSL3 materials
#define gl_FragColor pc_fragColor
varying vec2 vUv;
uniform float uSeed;     // recipe seed
uniform float uTile;     // tile size (m)
uniform int uN;          // texels per tile side
#define PI 3.14159265
#define TAU 6.2831853
uint hashu( uint x ) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
uint seedU() { return uint( uSeed ) * 0x9E3779B1u; }
float rndu( uint h ) { return float( hashu( h ) & 0xffffffu ) / 16777216.0; }
// cell hash (cells must be wrapped to >= 0 by the caller)
uint chash( ivec2 c, uint s ) { return hashu( uint( c.x ) * 0x8da6b343u ^ hashu( uint( c.y ) * 0xd8163841u ^ ( s * 0xcb1ab31fu + seedU() ) ) ); }
float rnd( ivec2 c, uint s ) { return float( chash( c, s ) & 0xffffffu ) / 16777216.0; }
vec2 rnd2( ivec2 c, uint s ) { return vec2( rnd( c, s ), rnd( c, s + 7919u ) ); }
float erand( uint sd, uint k ) { return rndu( sd ^ ( k * 0x27d4eb2du + 0x165667b1u ) ); }   // per-element stream
ivec2 wrapc( ivec2 c, ivec2 n ) {   // floor-mod (GLSL % is undefined for negatives; the float divide may be off by 1 ulp)
  ivec2 r = c - n * ivec2( floor( vec2( c ) / vec2( n ) ) );
  r += n * ivec2( lessThan( r, ivec2( 0 ) ) ); r -= n * ivec2( greaterThanEqual( r, n ) );
  return r;
}
ivec2 wrapc( ivec2 c, int n ) { return wrapc( c, ivec2( n ) ); }
ivec2 wrapPx( ivec2 p ) { return wrapc( p, uN ); }
float texM() { return uTile / float( uN ); }   // metres per texel

// ---- periodic gradient noise / fbm (period = per cells over the tile)
vec2 grad2( ivec2 c, ivec2 per, uint s ) { float a = rnd( wrapc( c, per ), s ) * TAU; return vec2( cos( a ), sin( a ) ); }
float gnoise( vec2 p, ivec2 per, uint s ) {
  ivec2 i = ivec2( floor( p ) ); vec2 f = fract( p ); vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  float a = dot( grad2( i, per, s ), f ), b = dot( grad2( i + ivec2( 1, 0 ), per, s ), f - vec2( 1, 0 ) );
  float c = dot( grad2( i + ivec2( 0, 1 ), per, s ), f - vec2( 0, 1 ) ), d = dot( grad2( i + ivec2( 1, 1 ), per, s ), f - vec2( 1, 1 ) );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y ) * 1.4142;
}
// uv in tile units, f0 = base frequency (cells per tile, per axis), oct octaves, gain per octave
float fbmA( vec2 uv, ivec2 f0, int oct, uint s, float gain ) {
  float sum = 0.0, amp = 1.0, nrm = 0.0; ivec2 f = f0;
  for ( int i = 0; i < 10; i ++ ) { if ( i >= oct ) break; sum += amp * gnoise( uv * vec2( f ), f, s + uint( i ) * 31u ); nrm += amp; amp *= gain; f *= 2; }
  return sum / nrm;
}
float fbm( vec2 uv, int f0, int oct, uint s ) { return fbmA( uv, ivec2( f0 ), oct, s, 0.5 ); }
// non-periodic local noise (element-local patterns), large period
float lnoise( vec2 p, uint s ) { return gnoise( p, ivec2( 4096 ), s ); }

// ---- periodic voronoi with anisotropic cell counts (N.x cells across, N.y along); distances in cell units of x
float vF1, vF2, vEdge; ivec2 vId; vec2 vRel; vec2 vEdgeN;   // vEdgeN: unit normal of the nearest border (metric space)
void voronoiA( vec2 uv, ivec2 N, float jit, uint s ) {
  vec2 p = uv * vec2( N ); ivec2 i = ivec2( floor( p ) ); vec2 f = fract( p );
  float asp = float( N.x ) / float( N.y );   // cells are asp times longer in y (metric in x-cell units)
  vF1 = 1e9; vF2 = 1e9; vec2 mr = vec2( 0 ); ivec2 mo = ivec2( 0 );
  for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
    ivec2 o = ivec2( x, y ); ivec2 w = wrapc( i + o, N );
    vec2 r = vec2( o ) + 0.5 + ( rnd2( w, s ) - 0.5 ) * jit - f; r.y *= asp;
    float d = dot( r, r );
    if ( d < vF1 ) { vF2 = vF1; vF1 = d; vId = w; vRel = r; mo = o; } else if ( d < vF2 ) vF2 = d;
  }
  vF1 = sqrt( vF1 ); vF2 = sqrt( vF2 );
  // exact distance to the cell border (second pass, IQ)
  float md = 1e9; vEdgeN = vec2( 1.0, 0.0 );
  for ( int y = - 2; y <= 2; y ++ ) for ( int x = - 2; x <= 2; x ++ ) {
    ivec2 o = mo + ivec2( x, y ); if ( o == mo ) continue;
    ivec2 w = wrapc( i + o, N );
    vec2 r = vec2( o ) + 0.5 + ( rnd2( w, s ) - 0.5 ) * jit - f; r.y *= asp;
    vec2 dd = r - vRel; float l2 = dot( dd, dd ); if ( l2 < 1e-8 ) continue;
    float bd = dot( 0.5 * ( vRel + r ), dd / sqrt( l2 ) );
    if ( bd < md ) { md = bd; vEdgeN = dd / sqrt( l2 ); }
  }
  vEdge = md;
}
// smooth 1D value noise along y for stream 'id' (F cells per tile, periodic)
float vn1( int id, float y, int F, uint s ) {
  float p = y * float( F ); float i = floor( p ); float f = p - i; f = f * f * ( 3.0 - 2.0 * f );
  int a = int( mod( i, float( F ) ) ), b = int( mod( i + 1.0, float( F ) ) );
  return mix( rnd( ivec2( id, a ), s ), rnd( ivec2( id, b ), s ), f );
}
mat2 rot2( float a ) { float c = cos( a ), s = sin( a ); return mat2( c, s, - s, c ); }
float smin( float a, float b, float k ) { float h = clamp( 0.5 + 0.5 * ( b - a ) / k, 0.0, 1.0 ); return mix( b, a, h ) - k * h * ( 1.0 - h ); }
float smax( float a, float b, float k ) { return - smin( - a, - b, k ); }
vec3 srgb2lin( vec3 c ) { return pow( c, vec3( 2.2 ) ); }
`;

// ----------------------------------------------------------------------------------------------- scatter
// One scatter pass places ONE layer of discrete elements (clods, crumbs, pebbles, leaf bits, twigs, rootlets, lichen
// rosettes) on top of the current height field. Each element RESTS on the field: its base is the mean field height
// under its centre, minus a burial fraction, so small pieces dropped after big ones fall into the gaps between them.
// State texture (RGBA32F): r = height (m), g = class code, b = per-element tone 0..1, a = per-element extra 0..1.
// The recipe supplies   bool spawn( ivec2 cell, int k, inout El e )   plus #defines CELLS, PER, REACH.
export const SCATTER = /* glsl */`
uniform sampler2D tS;
struct El {
  vec2 c;        // centre inside its cell (0..1 cell units)
  float r;       // footprint radius (m)
  float hgt;     // height of the piece (m)
  float rot;     // orientation (rad)
  float asp;     // elongation (>= 1: longer along local x)
  int shape;     // 0 FACET (fractured clod / angular stone), 1 ROUND (pebble / crumb), 2 FLAT (leaf bit, flake), 3 CAPSULE (twig, rootlet)
  float cls, tone, extra;
  float bury;    // fraction of hgt sunk below the surface it rests on
  float sharp;   // FACET: side steepness multiplier; ROUND: profile exponent
  float stiff;   // 0 = drapes over the local surface, 1 = rigid at the centre height
  float bend;    // CAPSULE: sideways bend (m) ; FLAT: curl (m)
  float rough;   // relative surface fracture noise on the top (0..1)
  uint sd;       // per-element random stream
};
#define SH_FACET 0
#define SH_ROUND 1
#define SH_FLAT 2
#define SH_CAPSULE 3
#define SH_LEAF 4      // r7 s3 matint: a whole fallen leaf (pointed blade, midrib, cupped / curled), asp = length / width
float fieldAt( vec2 uv ) { return texelFetch( tS, wrapPx( ivec2( floor( uv * float( uN ) ) ) ), 0 ).r; }
// polygonal footprint + faceted top: min over random side planes and a few gently tilted top planes
float facetZ( vec2 q, El e, float rnd0 ) {
  float z = e.hgt * ( 1.0 + 0.25 * ( erand( e.sd, 40u ) - 0.5 ) );
  float sl = e.hgt / max( e.r, 1e-5 );
  for ( int j = 0; j < 7; j ++ ) {
    float a = ( float( j ) + 0.75 * erand( e.sd, uint( j ) ) ) * ( TAU / 7.0 ) + rnd0;
    vec2 u = vec2( cos( a ), sin( a ) );
    float rj = e.r * ( 0.72 + 0.5 * erand( e.sd, uint( j ) + 10u ) );
    float mj = sl * ( 1.3 + 2.4 * erand( e.sd, uint( j ) + 20u ) ) * e.sharp;
    z = min( z, mj * ( rj - dot( u, q ) ) );
  }
  for ( int j = 0; j < 3; j ++ ) {   // fractured top: shallow facets
    float a = erand( e.sd, uint( j ) + 30u ) * TAU; vec2 u = vec2( cos( a ), sin( a ) );
    float off = e.hgt * ( 0.9 + 0.35 * erand( e.sd, uint( j ) + 33u ) );
    z = min( z, off - sl * ( 0.25 + 0.5 * erand( e.sd, uint( j ) + 36u ) ) * dot( u, q ) );
  }
  return z;
}
float roundZ( vec2 q, El e ) {
  float ang = atan( q.y, q.x );
  float wob = 1.0 + 0.16 * sin( ang * 2.0 + erand( e.sd, 50u ) * TAU ) + 0.09 * sin( ang * 3.0 + erand( e.sd, 51u ) * TAU ) + 0.05 * sin( ang * 5.0 + erand( e.sd, 52u ) * TAU );
  float rho2 = dot( q, q ) / ( e.r * e.r * wob * wob );
  if ( rho2 >= 1.0 ) return - 1.0;
  return e.hgt * pow( 1.0 - rho2, e.sharp );
}
// returns the absolute top height of element e at offset d (m) from its centre, or -1e9 outside
float elemTop( vec2 d, El e, float Hloc, vec2 cuv ) {
  vec2 q = rot2( e.rot ) * d; q.x /= e.asp;
  if ( e.shape == SH_CAPSULE ) {
    // bent stick along local x, half length = r*asp (q.x was divided by asp: param t in [-r, r])
    float L = e.r; float t = clamp( q.x, - L, L );
    float tn = t / L;
    float yc = e.bend * ( 1.0 - tn * tn ) + e.bend * 0.35 * sin( tn * 5.0 + erand( e.sd, 60u ) * TAU );
    vec2 dd = vec2( ( q.x - t ) * e.asp, q.y - yc );
    float rr = e.hgt * ( 1.0 - 0.35 * abs( tn ) );
    float dist2 = dot( dd, dd );
    if ( dist2 >= rr * rr ) return - 1e9;
    // follow the ground along the stick (sample under the centre line), rigid-ish across it
    vec2 lp = vec2( t * e.asp, yc ); vec2 wl = rot2( - e.rot ) * lp;
    float Hl = fieldAt( cuv + wl / uTile );
    float bur = clamp( e.bury + 0.4 * lnoise( vec2( tn * 1.6, erand( e.sd, 61u ) * 50.0 ), e.sd ), 0.0, 1.2 );   // emerges and dips along its length
    float base = mix( Hl, Hloc, 0.25 ) - bur * 2.0 * rr;
    return base + rr + sqrt( rr * rr - dist2 );
  }
  float rnd0 = erand( e.sd, 70u ) * TAU;
  float z;
  if ( e.shape == SH_FACET ) z = facetZ( q, e, rnd0 );
  else if ( e.shape == SH_ROUND ) z = roundZ( q, e );
  else if ( e.shape == SH_LEAF ) {   // r7 s3 matint: q.x / asp in [-r, r] along the blade, half-width r
    float xx = q.x / e.r; if ( abs( xx ) >= 1.0 ) return - 1e9;
    float hw = e.r * pow( 1.0 - xx * xx, 0.7 ) * ( 1.0 + 0.22 * xx ) * ( 1.0 + 0.06 * lnoise( vec2( xx * 5.0, 3.0 ), e.sd ) );
    if ( abs( q.y ) >= hw ) return - 1e9;
    float yn = q.y / max( hw, 1e-6 );
    z = e.hgt + e.bend * ( yn * yn + 0.5 * ( xx + 0.3 ) * ( xx + 0.3 ) ) - e.hgt * 0.6 * exp( - yn * yn * 300.0 );   // cupped, tip / base curl, midrib groove
    z += e.hgt * 0.5 * lnoise( q / e.r * 2.5, e.sd );
  }
  else {   // FLAT: polygonal leaf bit / flake: steep cut edges, constant thickness, curl
    float edge = facetZ( q, e, rnd0 );
    if ( edge <= 0.0 ) return - 1e9;
    z = e.hgt + e.bend * dot( q, q ) / ( e.r * e.r );
    z += e.hgt * 0.4 * lnoise( q / e.r * 3.0, e.sd );
  }
  if ( z <= 0.0 ) return - 1e9;
  if ( e.rough > 0.0 ) z += e.hgt * e.rough * ( 0.10 * lnoise( q / e.r * 2.5, e.sd ) + 0.05 * lnoise( q / e.r * 6.0, e.sd + 3u ) + 0.025 * lnoise( q / e.r * 14.0, e.sd + 5u ) ) * smoothstep( 0.0, 0.25 * e.hgt, z );
  float Hc = 0.0;   // mean field height under the centre region
  Hc += fieldAt( cuv ); Hc += fieldAt( cuv + vec2( e.r, 0.0 ) * 0.5 / uTile ); Hc += fieldAt( cuv - vec2( e.r, 0.0 ) * 0.5 / uTile );
  Hc += fieldAt( cuv + vec2( 0.0, e.r ) * 0.5 / uTile ); Hc += fieldAt( cuv - vec2( 0.0, e.r ) * 0.5 / uTile );
  Hc *= 0.2;
  float base = mix( Hloc, Hc, e.stiff ) - e.bury * e.hgt;
  return base + z;
}
bool spawn( ivec2 cell, int k, inout El e );
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec4 s = texelFetch( tS, px, 0 );
  vec2 uv = ( vec2( px ) + 0.5 ) / float( uN );
  vec2 p = uv * float( CELLS ); ivec2 ic = ivec2( floor( p ) );
  vec4 best = s; float bestH = s.r;
  for ( int y = - REACH; y <= REACH; y ++ ) for ( int x = - REACH; x <= REACH; x ++ ) {
    ivec2 cu = ic + ivec2( x, y );
    ivec2 cell = wrapc( cu, CELLS );
    for ( int k = 0; k < PER; k ++ ) {
      El e;
      e.asp = 1.0; e.shape = 0; e.extra = 0.0; e.bury = 0.3; e.sharp = 1.0; e.stiff = 1.0; e.bend = 0.0; e.rough = 1.0; e.rot = 0.0;
      e.sd = chash( cell, uint( k ) * 977u + 13u );
      if ( ! spawn( cell, k, e ) ) continue;
      vec2 cuv = ( vec2( cu ) + e.c ) / float( CELLS );
      vec2 d = ( uv - cuv ) * uTile;
      float reach = e.r * e.asp * 1.6 + abs( e.bend );
      if ( dot( d, d ) > reach * reach ) continue;
      float z = elemTop( d, e, s.r, cuv );
      if ( z > bestH ) { bestH = z; best = vec4( z, e.cls, e.tone, e.extra ); }
    }
  }
  gl_FragColor = best;
}`;

// ----------------------------------------------------------------------------------------------- base field
// recipe supplies   void base( vec2 uv, out float h, out float cls, out float tone, out float extra )
export const BASE = /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra );
void main() {
  vec2 uv = ( floor( gl_FragCoord.xy ) + 0.5 ) / float( uN );
  float h, c, t, x; base( uv, h, c, t, x );
  gl_FragColor = vec4( h, c, t, x );
}`;

// ----------------------------------------------------------------------------------------------- fines + settling
// Loose fines (silt / humus crumb dust / sand) are a separate layer F over the rigid bed B (state.r). Deposit pass:
// F = f0 (+ a little more where the bed is concave). Thermal erosion: fines slide to any neighbour lower than the
// talus slope, mass-conserving (the same pairwise flux is computed on both sides). Strides 8,4,2,1 texels give a
// multi-scale relaxation (cm-scale lows first, then the pores between crumbs). Only F moves; the bed is rigid.
export const DEPOSIT = /* glsl */`
uniform sampler2D tS;
uniform float uF0, uConcave;
float ring( ivec2 px, float r ) {
  float m = 0.0;
  for ( int i = 0; i < 8; i ++ ) { float a = float( i ) * 0.785398 + 0.3; m += texelFetch( tS, wrapPx( px + ivec2( round( vec2( cos( a ), sin( a ) ) * r ) ) ), 0 ).r; }
  return m / 8.0;
}
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  float b = texelFetch( tS, px, 0 ).r;
  float low = ( ring( px, 4.0 ) - b ) + 0.6 * ( ring( px, 14.0 ) - b );   // + in pores and lows, - on tops
  float F = uF0 * ( 0.12 + 1.8 * smoothstep( - 0.0008, 0.0012, low ) ) + uConcave * max( 0.0, low );
  gl_FragColor = vec4( F, 0.0, 0.0, 0.0 );
}`;
export const ERODE = /* glsl */`
uniform sampler2D tS, tF;
uniform int uStride; uniform float uTalus, uRate;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  float F = texelFetch( tF, px, 0 ).r;
  float Hc = texelFetch( tS, px, 0 ).r + F;
  float dF = 0.0;
  for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
    if ( x == 0 && y == 0 ) continue;
    ivec2 q = wrapPx( px + ivec2( x, y ) * uStride );
    float Fj = texelFetch( tF, q, 0 ).r;
    float Hj = texelFetch( tS, q, 0 ).r + Fj;
    float T = uTalus * length( vec2( x, y ) ) * float( uStride ) * texM();
    dF += min( Fj, max( 0.0, Hj - Hc - T ) ) * uRate - min( F, max( 0.0, Hc - Hj - T ) ) * uRate;
  }
  gl_FragColor = vec4( max( 0.0, F + dF ), 0.0, 0.0, 0.0 );
}`;
// fold the fines into the state: height += F; where F is thick enough the surface class becomes the fines class.
// the fines thickness is kept for the look (thin films tint a piece, thick fill hides it)
export const FOLD = /* glsl */`
uniform sampler2D tS, tF;
uniform float uFinesCls, uCover;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec4 s = texelFetch( tS, px, 0 ); float F = texelFetch( tF, px, 0 ).r;
  vec2 uv = ( vec2( px ) + 0.5 ) / float( uN );
  float cov = F > uCover ? 1.0 : 0.0;
  // a = extra (fract) + fines thickness in 0.1 mm (integer part)
  gl_FragColor = vec4( s.r + F, mix( s.g, uFinesCls, cov ), mix( s.b, 0.5 + 0.5 * fbm( uv, 48, 3, 9u ), cov ), fract( s.a ) + floor( F * 1e4 ) );
}`;

// ----------------------------------------------------------------------------------------------- derived maps
// Horizon AO from the height field (the 'loose, not a shell' read): D directions (per-pixel rotated), S exponential
// steps out to uRmax metres; visibility of a cosine-weighted slice with horizon elevation a = cos^2(a).
// r = AO within ~uRmicro (cavities below the displacement mesh, multiplied into albedo), g = AO out to uRmax (RT use),
// b = signed curvature (blur(H) - H, m: + concave), a = fine curvature
export const AO = /* glsl */`
uniform sampler2D tS;
uniform float uRmicro, uRmax;
float Hs( ivec2 p ) { return texelFetch( tS, wrapPx( p ), 0 ).r; }
float horizon( ivec2 px, float hc, vec2 dir, float r0, float r1, int S ) {
  float m = 0.0;
  for ( int k = 0; k < 24; k ++ ) {
    if ( k >= S ) break;
    float r = r0 * pow( r1 / r0, ( float( k ) + 0.5 ) / float( S ) );   // metres
    vec2 o = dir * r / texM();
    float dh = Hs( px + ivec2( round( o ) ) ) - hc;
    m = max( m, dh / r );
  }
  float s2 = m * m / ( 1.0 + m * m );   // sin^2(atan m)
  return 1.0 - s2;
}
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  float hc = Hs( px );
  float j = rnd( px, 77u ) * TAU;
  float tm = texM();
  float aoS = 0.0, aoL = 0.0;
  for ( int i = 0; i < 12; i ++ ) {
    vec2 dir = vec2( cos( j + float( i ) * TAU / 12.0 ), sin( j + float( i ) * TAU / 12.0 ) );
    aoS += horizon( px, hc, dir, tm * 0.8, uRmicro, 8 );
    aoL += horizon( px, hc, dir, tm * 1.5, uRmax, 18 );
  }
  aoS /= 12.0; aoL /= 12.0;
  // curvature at two scales (ring means)
  float m1 = 0.0, m2 = 0.0;
  for ( int i = 0; i < 8; i ++ ) {
    float a = float( i ) * 0.785398 + 0.2;
    m1 += Hs( px + ivec2( round( vec2( cos( a ), sin( a ) ) * 2.5 ) ) );
    m2 += Hs( px + ivec2( round( vec2( cos( a ), sin( a ) ) * 10.0 ) ) );
  }
  m1 /= 8.0; m2 /= 8.0;
  gl_FragColor = vec4( aoS, aoL, m2 - hc, m1 - hc );
}`;

// final look pass: recipe supplies
//   void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough, out float wet )
// s = state (h, cls, tone, extra/fines), ao = AO pass, n = tangent normal. Output: rgb = linear albedo, a = roughness
export const LOOK = /* glsl */`
uniform sampler2D tS, tAO;
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough );
vec3 nrmAt( ivec2 px ) {
  float hl = texelFetch( tS, wrapPx( px - ivec2( 1, 0 ) ), 0 ).r, hr = texelFetch( tS, wrapPx( px + ivec2( 1, 0 ) ), 0 ).r;
  float hd = texelFetch( tS, wrapPx( px - ivec2( 0, 1 ) ), 0 ).r, hu = texelFetch( tS, wrapPx( px + ivec2( 0, 1 ) ), 0 ).r;
  return normalize( vec3( - ( hr - hl ), - ( hu - hd ), 2.0 * texM() ) );
}
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec2 uv = ( vec2( px ) + 0.5 ) / float( uN );
  vec4 s = texelFetch( tS, px, 0 ), ao = texelFetch( tAO, px, 0 );
  vec3 alb; float rough;
  look( uv, s, ao, nrmAt( px ), alb, rough );
  gl_FragColor = vec4( alb, rough );
}`;
