// Shared GLSL (ES 3.00) library for the procedural texture baker.
// Everything here is PERIODIC over the unit tile uv in [0,1): every noise takes a lattice period
// `per` (integer cells per tile) so baked textures tile seamlessly. Helper *M variants take a
// feature size in METRES and derive the period from uScale (metres covered by one tile).
export const BAKE_LIB = /* glsl */`
precision highp float;
precision highp int;
uniform vec2 uRes;      // texture size in texels
uniform vec2 uScale;    // metres covered by one tile (u, v)
uniform vec2 uTexel;    // metres per texel (u, v)
uniform float uSeed;
uniform int uK;         // always 1: dynamic loop bound so the D3D compiler cannot unroll (fast compiles)
#define PI 3.14159265
#define TAU 6.28318531

struct Surf { vec3 albedo; float height; float rough; float ao; float metal; float alpha; float aux; };

// ------------------------------------------------------------------ hashing (integer PCG)
uint pcg( uint v ) { uint s = v * 747796405u + 2891336453u; uint w = ( ( s >> ( ( s >> 28u ) + 4u ) ) ^ s ) * 277803737u; return ( w >> 22u ) ^ w; }
uint seedOf( float s ) { return pcg( uint( s * 131.0 + 0.5 ) + uint( uSeed * 7919.0 + 0.5 ) ); }
float hsh( vec2 p, float s ) {
  uvec2 q = uvec2( ivec2( floor( p ) ) + 1048576 );
  return float( pcg( q.x ^ pcg( q.y ^ seedOf( s ) ) ) ) * ( 1.0 / 4294967295.0 );
}
vec2 hsh2( vec2 p, float s ) {
  uvec2 q = uvec2( ivec2( floor( p ) ) + 1048576 );
  uint a = pcg( q.x ^ pcg( q.y ^ seedOf( s ) ) );
  uint b = pcg( a ^ 0x9e3779b9u );
  return vec2( float( a ), float( b ) ) * ( 1.0 / 4294967295.0 );
}
vec3 hsh3( vec2 p, float s ) {
  uvec2 q = uvec2( ivec2( floor( p ) ) + 1048576 );
  uint a = pcg( q.x ^ pcg( q.y ^ seedOf( s ) ) );
  uint b = pcg( a ^ 0x9e3779b9u ); uint c = pcg( b ^ 0x85ebca6bu );
  return vec3( float( a ), float( b ), float( c ) ) * ( 1.0 / 4294967295.0 );
}

// ------------------------------------------------------------------ colour
vec3 srgb( vec3 c ) { return mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( 0.04045, c ) ); }
vec3 C( float r, float g, float b ) { return srgb( vec3( r, g, b ) ); }
float luma( vec3 c ) { return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); }
vec3 sat( vec3 c, float k ) { float l = luma( c ); return max( mix( vec3( l ), c, k ), 0.0 ); }
float s01( float x ) { return clamp( x, 0.0, 1.0 ); }
float lin01( float a, float b, float x ) { return clamp( ( x - a ) / ( b - a ), 0.0, 1.0 ); }

// ------------------------------------------------------------------ periodic noises
vec2 cellsOf( vec2 featM ) { return max( vec2( 1.0 ), floor( uScale / featM + 0.5 ) ); }
// value noise [0,1]
float vn( vec2 x, vec2 per, float s ) {
  vec2 i = floor( x ), f = fract( x ); vec2 u = f * f * ( 3.0 - 2.0 * f );
  vec2 i0 = mod( i, per ), i1 = mod( i + 1.0, per );
  float a = hsh( i0, s ), b = hsh( vec2( i1.x, i0.y ), s ), c = hsh( vec2( i0.x, i1.y ), s ), d = hsh( i1, s );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
// gradient noise ~[-1,1]
vec2 gdir( vec2 ip, float s ) { float a = hsh( ip, s ) * TAU; return vec2( cos( a ), sin( a ) ); }
float gn( vec2 x, vec2 per, float s ) {
  vec2 i = floor( x ), f = fract( x );
  vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  vec2 i0 = mod( i, per ), i1 = mod( i + 1.0, per );
  float va = dot( gdir( i0, s ), f );
  float vb = dot( gdir( vec2( i1.x, i0.y ), s ), f - vec2( 1.0, 0.0 ) );
  float vc = dot( gdir( vec2( i0.x, i1.y ), s ), f - vec2( 0.0, 1.0 ) );
  float vd = dot( gdir( i1, s ), f - vec2( 1.0 ) );
  return 1.45 * mix( mix( va, vb, u.x ), mix( vc, vd, u.x ), u.y );
}
float fbm( vec2 x, vec2 per, int oct, float gain, float s ) {
  float sum = 0.0, amp = 1.0, nrm = 0.0;
  for ( int i = 0; i < 8 * uK; i ++ ) {
    if ( i >= oct ) break;
    sum += amp * gn( x, per, s + float( i ) * 17.0 ); nrm += amp;
    x = x * 2.0 + vec2( 0.37, 0.71 ); per *= 2.0; amp *= gain;
  }
  return sum / nrm;
}
float fbmv( vec2 x, vec2 per, int oct, float gain, float s ) { // fbm remapped to ~[0,1] (gradient noise: isotropic masks)
  return clamp( 0.5 + 0.62 * fbm( x, per, oct, gain, s + 101.0 ), 0.0, 1.0 );
}
float ridged( vec2 x, vec2 per, int oct, float gain, float s ) { // [0,1], sharp crests
  float sum = 0.0, amp = 1.0, nrm = 0.0;
  for ( int i = 0; i < 8 * uK; i ++ ) {
    if ( i >= oct ) break;
    float r = 1.0 - abs( gn( x, per, s + float( i ) * 13.0 ) );
    sum += amp * r * r; nrm += amp;
    x = x * 2.0 + vec2( 0.19, 0.83 ); per *= 2.0; amp *= gain;
  }
  return sum / nrm;
}
// metre-sized wrappers (feature size f in metres per axis)
float vnM( vec2 uv, vec2 f, float s ) { vec2 p = cellsOf( f ); return vn( uv * p, p, s ); }
float gnM( vec2 uv, vec2 f, float s ) { vec2 p = cellsOf( f ); return gn( uv * p, p, s ); }
float fbmM( vec2 uv, vec2 f, int oct, float gain, float s ) { vec2 p = cellsOf( f ); return fbm( uv * p, p, oct, gain, s ); }
float fbmvM( vec2 uv, vec2 f, int oct, float gain, float s ) { vec2 p = cellsOf( f ); return fbmv( uv * p, p, oct, gain, s ); }
float ridgedM( vec2 uv, vec2 f, int oct, float gain, float s ) { vec2 p = cellsOf( f ); return ridged( uv * p, p, oct, gain, s ); }
vec2 warpM( vec2 uv, vec2 f, float amtM, float s ) { // periodic domain warp, amplitude in metres
  vec2 p = cellsOf( f );
  return uv + amtM / uScale * vec2( fbm( uv * p, p, 3, 0.5, s ), fbm( uv * p + 5.2, p, 3, 0.5, s + 41.0 ) );
}

// ------------------------------------------------------------------ periodic voronoi
struct VR { float f1; float f2; float edge; vec2 id; vec2 rel; vec2 cellM; };
VR vor( vec2 x, vec2 per, float jit, float s ) {
  vec2 n = floor( x ), f = fract( x );
  vec2 mg = vec2( 0.0 ), mr = vec2( 0.0 ); float md = 8.0, md2 = 8.0;
  for ( int j = - uK; j <= uK; j ++ ) for ( int i = - uK; i <= uK; i ++ ) {
    vec2 g = vec2( float( i ), float( j ) );
    vec2 o = 0.5 + ( hsh2( mod( n + g, per ), s ) - 0.5 ) * jit;
    vec2 r = g + o - f; float d = dot( r, r );
    if ( d < md ) { md2 = md; md = d; mr = r; mg = g; } else if ( d < md2 ) { md2 = d; }
  }
  float ed = 8.0;
  for ( int j = - uK; j <= uK; j ++ ) for ( int i = - uK; i <= uK; i ++ ) {
    vec2 g = mg + vec2( float( i ), float( j ) );
    vec2 o = 0.5 + ( hsh2( mod( n + g, per ), s ) - 0.5 ) * jit;
    vec2 r = g + o - f;
    vec2 dd = r - mr;
    if ( dot( dd, dd ) > 1e-6 ) ed = min( ed, dot( 0.5 * ( mr + r ), normalize( dd ) ) );
  }
  VR v; v.f1 = sqrt( md ); v.f2 = sqrt( md2 ); v.edge = ed; v.id = mod( n + mg, per ); v.rel = mr; v.cellM = uScale / per;
  return v;
}
VR vorM( vec2 uv, vec2 f, float jit, float s ) { vec2 p = cellsOf( f ); return vor( uv * p, p, jit, s ); }

// ------------------------------------------------------------------ shapes
float aaStep( float edge, float x, float w ) { return smoothstep( edge - w, edge + w, x ); }
float lineMask( float d, float halfW, float aa ) { return 1.0 - smoothstep( halfW - aa, halfW + aa, abs( d ) ); }
mat2 rot( float a ) { float c = cos( a ), s = sin( a ); return mat2( c, s, - s, c ); }
`;

// Vertex shader for all bake passes: one oversized triangle covering the viewport.
export const BAKE_VERT = /* glsl */`
precision highp float;
in vec3 position;
void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }
`;

// Wood helpers shared by the timber family. Requires BAKE_LIB.
export const WOOD_LIB = /* glsl */`
// Knot field: returns smooth influence (for ring deflection); core = knot body mask.
float knots( vec2 uv, vec2 cellM, float prob, float sizeM, float s, out float core, out float ringD ) {
  vec2 per = cellsOf( cellM ); vec2 x = uv * per; vec2 n = floor( x ), f = fract( x );
  vec2 cm = uScale / per;
  float infl = 0.0; core = 0.0; ringD = 1e3;
  for ( int j = - uK; j <= uK; j ++ ) for ( int i = - uK; i <= uK; i ++ ) {
    vec2 g = vec2( float( i ), float( j ) ); vec2 id = mod( n + g, per );
    if ( hsh( id, s ) > prob ) continue;
    vec2 h = hsh2( id, s + 1.0 );
    vec2 r = ( g + 0.2 + 0.6 * h - f ) * cm;
    float sz = sizeM * ( 0.55 + 0.9 * hsh( id, s + 2.0 ) );
    r.x /= 1.0 + 1.4 * hsh( id, s + 3.0 );      // knots elongate along the grain
    float d = length( r );
    infl += sz * sz * 3.0 / ( d * d + sz * sz * 3.0 );
    core = max( core, 1.0 - smoothstep( sz * 0.75, sz * 1.05, d ) );
    ringD = min( ringD, d / sz );
  }
  return infl;
}
// Fine checks (drying cracks) along the grain, in grain space G (period 1).
float checks( vec2 G, vec2 cellM, float prob, float widthM, float s ) {
  vec2 per = cellsOf( cellM ); vec2 x = G * per; vec2 n = floor( x ), f = fract( x );
  vec2 cm = uScale / per;
  float c = 0.0;
  for ( int j = - uK; j <= uK; j ++ ) {
    vec2 g = vec2( 0.0, float( j ) ); vec2 id = mod( n + g, per );
    if ( hsh( id, s ) > prob ) continue;
    float yc = g.y + 0.5 + 0.7 * ( hsh( id, s + 1.0 ) - 0.5 );
    float x0 = 0.05 + 0.25 * hsh( id, s + 2.0 ), x1 = 0.95 - 0.25 * hsh( id, s + 3.0 );
    float wob = 0.10 * gn( vec2( x.x * 2.0, id.y * 3.17 + 0.5 ), vec2( per.x * 2.0, 4096.0 ), s + 4.0 )
              + 0.03 * gn( vec2( x.x * 9.0, id.y * 1.91 + 0.5 ), vec2( per.x * 9.0, 4096.0 ), s + 5.0 );
    float dy = ( f.y - yc - wob ) * cm.y;
    float t = ( f.x - x0 ) / max( x1 - x0, 1e-3 );
    float taper = smoothstep( 0.0, 0.35, t ) * ( 1.0 - smoothstep( 0.65, 1.0, t ) );
    float w = widthM * taper * ( 0.4 + 0.9 * hsh( id, s + 6.0 ) );
    c = max( c, 1.0 - smoothstep( w * 0.35, w + uTexel.y * 0.8, abs( dy ) ) );
  }
  return c;
}

// Long-member grain phase (rings stacked across V, running along U). Smooth long waves + irregular ring spacing.
float grainPhase( vec2 uv, float rings, float waveAmp, vec2 waveCell, float s ) {
  float ph = uv.y * rings;
  vec2 pA = vec2( 1.0, max( 1.0, floor( uScale.y / 0.11 + 0.5 ) ) );
  ph += 2.2 * fbm( uv * pA, pA, 3, 0.5, s );
  vec2 pB = cellsOf( waveCell );
  ph += waveAmp * fbm( uv * pB, pB, 3, 0.45, s + 7.0 );
  vec2 pC = cellsOf( vec2( 0.35, 0.05 ) );
  ph += 0.22 * gn( uv * pC, pC, s + 13.0 );
  return ph;
}
// Growth ring profile: earlywood -> latewood ramps up, abrupt return at the ring boundary.
float latewood( float ph, float start, float rings, float s ) {
  float rid = mod( floor( ph ), rings );
  float rv = hsh( vec2( rid, 7.0 ), s );
  float f = fract( ph );
  float st = start + 0.25 * ( rv - 0.5 );
  float l = smoothstep( st, min( st + 0.3, 0.97 ), f );
  l *= 1.0 - smoothstep( 0.965, 1.0, f );
  return l * ( 0.65 + 0.5 * rv );
}
`;
