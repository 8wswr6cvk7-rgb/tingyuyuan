// GLSL for the SSR feature (see ../ssr.js for the pipeline overview).
// All passes are full-screen triangles (FullScreenQuad) rendering into private half-float targets.

export const VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

// shared helpers: perspective depth linearisation / view-position reconstruction
const COMMON = /* glsl */`
uniform vec4 uRes;          // w, h, 1/w, 1/h (drawing-buffer pixels)
uniform vec2 uNF;           // camera near, far
uniform mat4 uProj, uInvProj;
float linZ( float d ) {     // depth [0,1] -> positive view distance along -z
  float z = d * 2.0 - 1.0;
  return 2.0 * uNF.x * uNF.y / ( uNF.y + uNF.x - z * ( uNF.y - uNF.x ) );
}
vec3 viewPos( vec2 uv, float d ) {
  vec4 v = uInvProj * vec4( uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0 );
  return v.xyz / v.w;
}
float ign( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
`;

// ---------------------------------------------------------------------------------------------- capture
// HDR beauty (post-GTAO, pre-bloom) -> colour pyramid level 0; alpha = linear view depth of THIS frame
// (used next frame to validate reprojected hits against disocclusion).
export const CAPTURE = /* glsl */`
${COMMON}
uniform sampler2D tColor;
uniform sampler2D tDepth;
varying vec2 vUv;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec3 c = texelFetch( tColor, px, 0 ).rgb;
  if ( any( isnan( c ) ) || any( isinf( c ) ) ) c = vec3( 0.0 );
  c = clamp( c, 0.0, 3000.0 );
  float d = texelFetch( tDepth, px, 0 ).x;
  gl_FragColor = vec4( c, d >= 0.999999 ? 60000.0 : linZ( d ) );
}`;

// ---------------------------------------------------------------------------------------------- downsample
// 13-tap dual-box filter (Jimenez 2014): every level is a smooth, alias-free Gaussian-like blur of the last.
export const DOWN = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uTexel;        // 1 / source size
varying vec2 vUv;
vec3 S( vec2 o ) { return textureLod( tSrc, vUv + o * uTexel, 0.0 ).rgb; }
void main() {
  vec3 a = S( vec2( - 2.0, 2.0 ) ), b = S( vec2( 0.0, 2.0 ) ), c = S( vec2( 2.0, 2.0 ) );
  vec3 d = S( vec2( - 2.0, 0.0 ) ), e = S( vec2( 0.0 ) ), f = S( vec2( 2.0, 0.0 ) );
  vec3 g = S( vec2( - 2.0, - 2.0 ) ), h = S( vec2( 0.0, - 2.0 ) ), i = S( vec2( 2.0, - 2.0 ) );
  vec3 j = S( vec2( - 1.0, 1.0 ) ), k = S( vec2( 1.0, 1.0 ) ), l = S( vec2( - 1.0, - 1.0 ) ), m = S( vec2( 1.0, - 1.0 ) );
  vec3 o = e * 0.125 + ( a + c + g + i ) * 0.03125 + ( b + d + f + h ) * 0.0625 + ( j + k + l + m ) * 0.125;
  gl_FragColor = vec4( o, 1.0 );
}`;

// ---------------------------------------------------------------------------------------------- hi-z
// Min/max depth pyramid (r = nearest, g = farthest depth-buffer value per cell) packed into ONE RG32F atlas:
// level 0 at (0,0) W x H, levels 1.. stacked in a column at x = W (offsets/sizes in uniform uHiz[]).
export const HIZ0 = /* glsl */`
uniform sampler2D tDepth;
void main() { float d = texelFetch( tDepth, ivec2( gl_FragCoord.xy ), 0 ).x; gl_FragColor = vec4( d, d, 0.0, 1.0 ); }`;
export const HIZ1 = /* glsl */`
uniform sampler2D tDepth;
uniform ivec2 uSrcSize;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) * 2, m = uSrcSize - 1;
  float a = texelFetch( tDepth, min( p, m ), 0 ).x, b = texelFetch( tDepth, min( p + ivec2( 1, 0 ), m ), 0 ).x;
  float c = texelFetch( tDepth, min( p + ivec2( 0, 1 ), m ), 0 ).x, d = texelFetch( tDepth, min( p + ivec2( 1, 1 ), m ), 0 ).x;
  gl_FragColor = vec4( min( min( a, b ), min( c, d ) ), max( max( a, b ), max( c, d ) ), 0.0, 1.0 );
}`;
export const HIZDOWN = /* glsl */`
uniform highp sampler2D tSrc;
uniform ivec2 uSrcSize;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) * 2, m = uSrcSize - 1;
  vec2 a = texelFetch( tSrc, min( p, m ), 0 ).rg, b = texelFetch( tSrc, min( p + ivec2( 1, 0 ), m ), 0 ).rg;
  vec2 c = texelFetch( tSrc, min( p + ivec2( 0, 1 ), m ), 0 ).rg, d = texelFetch( tSrc, min( p + ivec2( 1, 1 ), m ), 0 ).rg;
  gl_FragColor = vec4( min( min( a.x, b.x ), min( c.x, d.x ) ), max( max( a.y, b.y ), max( c.y, d.y ) ), 0.0, 1.0 );
}`;
export const HIZCOPY = /* glsl */`
uniform highp sampler2D tSrc;
uniform ivec2 uOff;
void main() { gl_FragColor = texelFetch( tSrc, ivec2( gl_FragCoord.xy ) - uOff, 0 ); }`;

// ---------------------------------------------------------------------------------------------- trace
// Per pixel: view position (current-frame prepass depth), view normal + smoothness (prepass; rain wetness
// applied when the material carries the wet flag packed into the smoothness LSB by ssr.js), GGX dominant
// reflection direction. The ray is a straight line in (screen px, depth-buffer value) space; it is traversed
// through the min/max pyramid: a cell is skipped (and the level raised) when the ray segment inside it is in
// front of its nearest surface or behind its farthest surface by more than the thickness (so rays pass behind
// thin chair legs instead of stretching them); otherwise the level is lowered; at level 0 the pixel is an exact,
// thickness-tested hit. Hits are reprojected into the PREVIOUS frame's colour pyramid (disocclusion-checked)
// and sampled with a GGX-like two-lobe footprint (roughness x hit distance -> contact hardening).
// Output (RGBA32F): rgb = radiance, a = conf8 + 256 * ( rough6 + 64 * hitDist10 ); a < 0 = not traced.
export const TRACE = /* glsl */`
${COMMON}
uniform sampler2D tDepth, tNormal;
uniform highp sampler2D tHiz;
uniform ivec4 uHiz[ 8 ];
uniform int uHizMax;
uniform sampler2D tL0, tC1, tC2, tC3, tC4, tC5, tC6, tC7;
uniform mat4 uReproj;       // current view -> previous clip
uniform mat4 uViewToWorld;
uniform float uFrame, uValid, uMaxRough, uMaxDist, uMinThick, uThickScale, uPxScale, uConeK, uLodBias, uWhy;
uniform float uJitter, uDirJit, uThin;   // sub-pixel receiver jitter (0/1), direction jitter (fraction of the GGX alpha)
uniform sampler2D uRainOccMap;
uniform vec4 uRainOccBounds;
uniform float uRainOccValid, uWetness, uRain, uWetModel;
varying vec2 vUv;

#ifndef ITERS
#define ITERS 96
#endif

vec3 bspline( sampler2D t, vec2 uv ) {
  vec2 sz = vec2( textureSize( t, 0 ) );
  vec2 p = uv * sz - 0.5; vec2 i = floor( p ); vec2 f = p - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = ( - f3 + 3.0 * f2 - 3.0 * f + 1.0 ) / 6.0;
  vec2 w1 = ( 3.0 * f3 - 6.0 * f2 + 4.0 ) / 6.0;
  vec2 w2 = ( - 3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0 ) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 a = ( i - 1.0 + w1 / g0 + 0.5 ) / sz, b = ( i + 1.0 + w3 / g1 + 0.5 ) / sz;
  return g0.y * ( g0.x * textureLod( t, vec2( a.x, a.y ), 0.0 ).rgb + g1.x * textureLod( t, vec2( b.x, a.y ), 0.0 ).rgb )
       + g1.y * ( g0.x * textureLod( t, vec2( a.x, b.y ), 0.0 ).rgb + g1.x * textureLod( t, vec2( b.x, b.y ), 0.0 ).rgb );
}
vec3 sampLevel( int l, vec2 uv ) {
  if ( l <= 0 ) return textureLod( tL0, uv, 0.0 ).rgb;
  if ( l == 1 ) return textureLod( tC1, uv, 0.0 ).rgb;
  if ( l == 2 ) return bspline( tC2, uv );
  if ( l == 3 ) return bspline( tC3, uv );
  if ( l == 4 ) return bspline( tC4, uv );
  if ( l == 5 ) return bspline( tC5, uv );
  if ( l == 6 ) return bspline( tC6, uv );
  return bspline( tC7, uv );
}
vec3 sampleLod( vec2 uv, float lod ) {
  lod = clamp( lod, 0.0, 7.0 );
  int l0 = int( floor( lod ) ); float f = lod - float( l0 );
  vec3 c = sampLevel( l0, uv );
  if ( f > 0.01 && l0 < 7 ) c = mix( c, sampLevel( l0 + 1, uv ), f );
  return c;
}
vec2 hiz( int l, vec2 cell ) {
  ivec4 o = uHiz[ l ];
  return texelFetch( tHiz, o.xy + clamp( ivec2( cell ), ivec2( 0 ), o.zw - 1 ), 0 ).rg;
}
float thickAt( float z ) { return uMinThick + uThickScale * z; }
// 1 px wide in the depth buffer (qin strings, wires, distant bars): both neighbours along x or y are far behind.
// Such features are only as thick as they are wide -> rays passing behind them must not hit their front face
// (that turned the strings' dotted rasterisation into a hatched pattern on the lacquer under them).
bool isThin( vec2 c, float zs ) {
  float g = 0.002 + 3.0 * zs / uPxScale;          // a few pixel footprints: thin relative to its own width
  float zb = zs + g;
  // 1 or 2 px wide across any of 4 directions (rasterised thin cylinders are 1-2 px wide and often diagonal)
  for ( int k = 0; k < 4; k ++ ) {
    vec2 d = k == 0 ? vec2( 1.0, 0.0 ) : k == 1 ? vec2( 0.0, 1.0 ) : k == 2 ? vec2( 1.0, 1.0 ) : vec2( 1.0, - 1.0 );
    float p1 = linZ( hiz( 0, c + d ).x ), m1 = linZ( hiz( 0, c - d ).x );
    if ( min( p1, m1 ) > zb ) return true;
    if ( p1 > zb && linZ( hiz( 0, c - 2.0 * d ).x ) > zb ) return true;
    if ( m1 > zb && linZ( hiz( 0, c + 2.0 * d ).x ) > zb ) return true;
  }
  return false;
}

float occH( vec2 xz ) {
  vec2 uv = vec2( ( xz.x - uRainOccBounds.x ) / uRainOccBounds.z, 1.0 - ( xz.y - uRainOccBounds.y ) / uRainOccBounds.w );
  if ( any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return - 100.0;
  return textureLod( uRainOccMap, uv, 0.0 ).r - 100.0;
}
float exposure( vec3 wp, vec3 n ) {   // mirrors the material library's mlExposure (4 taps, soft 0.3 m)
  vec3 p = wp + n * mix( 0.05, 0.4, 1.0 - abs( n.y ) );
  float e = 0.0;
  e += 1.0 - smoothstep( 0.05, 0.35, occH( p.xz + vec2( 0.08, 0.03 ) ) - p.y );
  e += 1.0 - smoothstep( 0.05, 0.35, occH( p.xz + vec2( - 0.03, 0.08 ) ) - p.y );
  e += 1.0 - smoothstep( 0.05, 0.35, occH( p.xz + vec2( - 0.08, - 0.03 ) ) - p.y );
  e += 1.0 - smoothstep( 0.05, 0.35, occH( p.xz + vec2( 0.03, - 0.08 ) ) - p.y );
  return e * 0.25;
}
float packA( float conf, float rough, float hitDist ) {
  float c8 = floor( clamp( conf, 0.0, 1.0 ) * 255.0 + 0.5 );
  float r6 = floor( clamp( rough, 0.0, 1.0 ) * 63.0 + 0.5 );
  float h10 = floor( sqrt( clamp( hitDist / uMaxDist, 0.0, 1.0 ) ) * 1023.0 + 0.5 );
  return c8 + 256.0 * ( r6 + 64.0 * h10 );
}

void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  float d = texelFetch( tDepth, px, 0 ).x;
  if ( d >= 0.999999 || uValid < 0.5 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, - 1.0 ); return; }
  if ( uWhy > 1.5 && uWhy < 2.5 ) {
    vec2 z0 = hiz( 0, vec2( px ) ), z3 = hiz( 3, floor( vec2( px ) / 8.0 ) );
    gl_FragColor = vec4( abs( z0.x - d ) * 1e4, abs( z3.x - d ) * 30.0, float( uHiz[ 3 ].z ) / 400.0, 1.0 );
    return;
  }
  vec4 nt = texelFetch( tNormal, px, 0 );
  // smoothness packed by ssr.js as (q + 0.5 * wet) / 64
  float n2 = floor( nt.a * 128.0 + 0.5 );
  float wetF = mod( n2, 2.0 );
  float rough = 1.0 - floor( n2 * 0.5 ) / 64.0;
  vec3 N = normalize( nt.rgb * 2.0 - 1.0 );
  vec2 uv = ( vec2( px ) + 0.5 ) * uRes.zw;
  vec3 P = viewPos( uv, d );
  vec3 V = normalize( P );
  // per-frame decorrelated sequences: interleaved gradient noise + additive R2 / golden-ratio offsets
  float fr = mod( uFrame, 1024.0 );
  vec4 rnd = fract( vec4( ign( gl_FragCoord.xy ), ign( gl_FragCoord.xy + vec2( 37.0, 11.0 ) ),
                          ign( gl_FragCoord.xy + vec2( 11.0, 67.0 ) ), ign( gl_FragCoord.xy + vec2( 79.0, 23.0 ) ) )
                  + fr * vec4( 0.7548777, 0.5698403, 0.6180340, 0.4142136 ) );
  vec3 Pc = P;
  if ( uJitter > 0.5 ) {
    // sub-pixel receiver jitter: slide P on its own tangent plane to the view ray through a jittered point of the
    // pixel -> thin hit geometry (qin strings, lattice bars) is supersampled over frames instead of aliasing
    vec3 rj = normalize( viewPos( uv + ( rnd.xy - 0.5 ) * uRes.zw, 0.5 ) );
    float dn = dot( rj, N ), dc = dot( Pc, N );
    if ( dn < - 0.03 && dc < 0.0 ) { P = rj * ( dc / dn ); V = rj; }
  }
  if ( wetF > 0.5 && uRainOccValid > 0.5 && uWetness > 0.01 ) {
    vec3 wp = ( uViewToWorld * vec4( P, 1.0 ) ).xyz;
    vec3 wn = normalize( mat3( uViewToWorld ) * N );
    float vertF = 1.0 - smoothstep( 0.35, 0.85, wn.y );
    float faceW = mix( 1.0, 0.6, vertF ) * mix( 0.3, 1.0, smoothstep( - 0.75, - 0.2, wn.y ) );
    float wet = clamp( uWetness, 0.0, 1.0 ) * exposure( wp, wn ) * faceW;
    float flatF = smoothstep( 0.72, 0.97, wn.y );
    if ( uWetModel > 0.5 ) {
      // mirrors the material library's r3 wet model (materials/patch.js, 'no more black glass'): wet stone / tile /
      // timber is SATIN (damp roughness max( wetRough + 0.2, 0.26 ) = 0.34..0.52 by porosity, 0.8 of the way from
      // dry); the low wet roughness exists only as a standing film in the hollows of flat tops, sub-pixel here ->
      // its average coverage. Tracing the old continuous film (~0.2) fed satin paving a near-mirror reflection of
      // the lit doors (warm smear on the courtyard mosaic at dusk, polish 2026-10-14).
      float dryAmt = 1.0 - smoothstep( 0.76, 0.97, uWetness );
      float gl = smoothstep( 0.05, 0.7, wet ) * ( 1.0 - 0.4 * dryAmt );
      float film = 0.3 * flatF * mix( 0.4, 0.85, smoothstep( 0.05, 0.5, uRain ) ) * ( 1.0 - 0.5 * dryAmt );
      float damp = min( rough, mix( rough, 0.42, 0.8 ) );
      float wetR = mix( damp, 0.2, film );
      rough = mix( rough, min( rough, wetR ), gl );
    } else {   // pre-r3 model (continuous film on flat tops), ?ssrwet=0 for A/B
      float gl = smoothstep( 0.05, 0.7, wet );
      float film = mix( 0.15, 1.0, flatF ) * mix( 0.45, 0.85, smoothstep( 0.1, 0.6, uRain ) );
      float damp = min( rough, mix( rough, 0.36, 0.65 ) );
      float wetR = mix( damp, 0.14, film );
      rough = mix( rough, min( rough, wetR ), gl );
    }
  }
  if ( rough > uMaxRough || dot( N, normalize( Pc ) ) > 0.0 ) { gl_FragColor = uWhy > 0.5 ? vec4( 0.1, 0.1, 0.1, 1.0 ) : vec4( 0.0, 0.0, 0.0, - 1.0 ); return; }
  float miss = packA( 0.0, rough, 0.0 );

  // GGX dominant direction (Lagarde & de Rousiers 2014): rough lobes lean toward the normal
  float a = rough * rough;
  vec3 R = reflect( V, N );
  R = normalize( mix( N, R, ( 1.0 - a ) * ( sqrt( 1.0 - a ) + a ) ) );
  if ( uDirJit > 0.0 ) {
    // jitter inside the core of the lobe (uniform disk of radius uDirJit * alpha around the dominant direction);
    // the colour pyramid footprint below still supplies the full GGX width, so this only softens hit / miss
    // boundaries over frames (no added noise floor once accumulated)
    vec3 t1 = normalize( cross( abs( R.y ) < 0.99 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 ), R ) );
    vec3 t2 = cross( R, t1 );
    vec2 dk = sqrt( rnd.z ) * vec2( cos( 6.2831853 * rnd.w ), sin( 6.2831853 * rnd.w ) ) * ( uDirJit * a );
    vec3 Rj = normalize( R + t1 * dk.x + t2 * dk.y );
    if ( dot( Rj, N ) > 0.03 ) R = Rj;
  }

  float zd = - P.z;
  vec3 P0 = P + N * ( 0.002 + 0.001 * zd );
  float len = uMaxDist;
  if ( R.z > 0.0 ) len = min( len, ( - uNF.x * 1.05 - P0.z ) / R.z );
  if ( len <= 0.0 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, miss ); return; }
  vec3 P1 = P0 + R * len;
  vec4 H0 = uProj * vec4( P0, 1.0 ), H1 = uProj * vec4( P1, 1.0 );
  float k0 = 1.0 / H0.w, k1 = 1.0 / H1.w;
  vec3 A = vec3( ( H0.xy * k0 * 0.5 + 0.5 ) * uRes.xy, H0.z * k0 * 0.5 + 0.5 );
  vec3 B = vec3( ( H1.xy * k1 * 0.5 + 0.5 ) * uRes.xy, H1.z * k1 * 0.5 + 0.5 );
  vec3 D = B - A;
  if ( abs( D.x ) < 1e-4 ) D.x = D.x < 0.0 ? - 1e-4 : 1e-4;
  if ( abs( D.y ) < 1e-4 ) D.y = D.y < 0.0 ? - 1e-4 : 1e-4;
  float tMax = 1.0;
  if ( B.x > uRes.x - 0.5 ) tMax = min( tMax, ( uRes.x - 0.5 - A.x ) / D.x );
  if ( B.x < 0.5 ) tMax = min( tMax, ( 0.5 - A.x ) / D.x );
  if ( B.y > uRes.y - 0.5 ) tMax = min( tMax, ( uRes.y - 0.5 - A.y ) / D.y );
  if ( B.y < 0.5 ) tMax = min( tMax, ( 0.5 - A.y ) / D.y );
  if ( length( D.xy ) * tMax < 1.5 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, miss ); return; }

  float eps = 0.01 / length( D.xy );
  vec2 st = step( 0.0, D.xy );
  vec2 b0 = ( floor( A.xy ) + st - A.xy ) / D.xy;
  float t = min( b0.x, b0.y ) + eps;          // leave the receiver's own pixel
  int level = 0;
  float tHit = - 1.0, thickHit = 0.0, tOcc = - 1.0;
  for ( int i = 0; i < ITERS; i ++ ) {
    if ( t >= tMax ) break;
    vec3 p = A + D * t;
    float cs = exp2( float( level ) );
    vec2 cell = floor( p.xy / cs );
    vec2 zz = hiz( level, cell );
    vec2 tb2 = ( ( cell + st ) * cs - A.xy ) / D.xy;
    float tb = min( min( tb2.x, tb2.y ), tMax );
    float zIn = p.z, zOut = A.z + D.z * tb;
    float zLo = min( zIn, zOut ), zHi = max( zIn, zOut );
    bool skip = zHi < zz.x;                                   // in front of every surface in the cell
    if ( ! skip ) {                                           // behind all of them (by more than the thickness)?
      float zf = linZ( zz.y ), dz = linZ( zLo ) - zf;
      skip = dz > thickAt( zf );
      // went behind an object but close to it: probably hit its hidden side (underside of a table top, back of
      // a leg) -> remembered as a fallback if no strict hit follows
      if ( skip && tOcc < 0.0 && dz < 0.35 + 0.04 * zf && zz.y < 0.999999 && ( level > 0 || uThin < 0.5 || ! isThin( cell, zf ) ) ) tOcc = t;
    }
    if ( skip ) { t = tb + eps; level = min( level + 1, uHizMax ); continue; }
    if ( level == 0 ) {
      float tz = D.z > 0.0 ? max( t, ( zz.x - A.z ) / D.z ) : t;
      float zs = linZ( zz.x ), dz = linZ( A.z + D.z * tz ) - zs;
      if ( zz.x < 0.999999 ) {
        float th = thickAt( zs );
        bool thinF = uThin > 0.5 && dz > 0.0 && dz < 0.35 + 0.04 * zs && isThin( cell, zs );
        if ( thinF ) th = max( 0.003, 2.0 * zs / uPxScale );
        if ( dz < th ) { tHit = tz; thickHit = max( dz, 0.0 ) / th; break; }
        if ( tOcc < 0.0 && ! thinF && dz < 0.35 + 0.04 * zs ) tOcc = tz;
      }
      t = tb + eps; continue;
    }
    if ( D.z > 0.0 && zIn < zz.x ) t = max( t, ( zz.x - A.z ) / D.z );   // nothing is nearer than zz.x here
    level --;
  }
  float occK = 1.0;
  if ( tHit < 0.0 && tOcc >= 0.0 ) { tHit = tOcc; occK = 0.0; }
  if ( tHit < 0.0 ) { gl_FragColor = uWhy > 0.5 ? vec4( 1.0, 0.0, 1.0, 1.0 ) : vec4( 0.0, 0.0, 0.0, miss ); return; }

  ivec2 hpx = clamp( ivec2( A.xy + D.xy * tHit ), ivec2( 0 ), ivec2( uRes.xy ) - 1 );
  float dh = texelFetch( tDepth, hpx, 0 ).x;
  vec2 huv = ( vec2( hpx ) + 0.5 ) * uRes.zw;
  vec3 Ph = viewPos( huv, dh );
  vec3 Nh = normalize( texelFetch( tNormal, hpx, 0 ).rgb * 2.0 - 1.0 );
  float conf = occK > 0.5 ? smoothstep( 0.3, 0.0, dot( Nh, R ) ) : 0.65;  // back-face hits are invalid
  float whyBack = conf;
  float hitDist = length( Ph - P );
  vec4 pc = uReproj * vec4( Ph, 1.0 );
  if ( pc.w <= 0.0 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, miss ); return; }
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  vec2 e1 = min( huv, 1.0 - huv ), e2 = min( puv, 1.0 - puv );
  conf *= smoothstep( 0.0, 0.08, e1.x ) * smoothstep( 0.0, 0.06, e1.y );  // screen-edge fade
  conf *= smoothstep( 0.0, 0.02, e2.x ) * smoothstep( 0.0, 0.02, e2.y );
  if ( conf <= 0.0 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, miss ); return; }
  // disocclusion: the hit point must have been visible at that pixel last frame
  float prevZ = texelFetch( tL0, clamp( ivec2( puv * uRes.xy ), ivec2( 0 ), ivec2( uRes.xy ) - 1 ), 0 ).a;
  float whyOcc = 1.0 - smoothstep( 0.02, 0.06, abs( prevZ - pc.w ) / pc.w );
  conf *= whyOcc;
  conf *= 1.0 - smoothstep( 0.7, 1.0, hitDist / uMaxDist );
  conf *= 1.0 - smoothstep( 0.6, 0.95, R.z );                            // rays toward the camera: little data
  conf *= 1.0 - smoothstep( uMaxRough * 0.6, uMaxRough, rough );
  conf *= 1.0 - 0.5 * smoothstep( 0.5, 1.0, thickHit );                    // uncertain (thick) hits
  // GGX is far more peaked than a Gaussian of the same half-width: sharp core + long tail (two pyramid taps)
  float rPx = hitDist * uConeK * a / max( - Ph.z, 0.05 ) * uPxScale;
  float lod = log2( max( rPx, 1.0 ) ) + uLodBias;
  vec3 col = sampleLod( puv, lod - 1.0 ) * 0.62 + sampleLod( puv, lod + 1.3 ) * 0.38;
  col *= mix( 0.5, 1.0, occK );                                             // hidden sides receive less light
  gl_FragColor = vec4( col, packA( conf, rough, hitDist ) );
  if ( uWhy > 0.5 ) gl_FragColor = occK > 0.5 ? vec4( 1.0 - whyBack, 1.0 - whyOcc, conf, 1.0 ) : vec4( 0.0, conf, conf, 1.0 );
  if ( uWhy > 2.5 ) gl_FragColor = vec4( clamp( hitDist / 0.05, 0.0, 1.0 ), clamp( hitDist / 0.5, 0.0, 1.0 ), occK, 1.0 );   // debug 7: hit distance
  if ( uWhy > 3.5 ) gl_FragColor = vec4( Ph, ( float( hpx.x ) + 4096.0 * float( hpx.y ) ) * ( occK > 0.5 ? 1.0 : - 1.0 ) );   // debug 8: read back (view hit, pixel)
}`;

// ---------------------------------------------------------------------------------------------- spatial resolve
// Glossy reflections need soft hit/miss boundaries: gather 12 neighbours on a rotated Vogel disk whose radius is
// the receiver-space footprint of this pixel's lobe (roughness x hit distance / (camera distance + hit distance)),
// weighted by Gaussian falloff, receiver-plane distance, normal and roughness similarity. Colour is averaged by
// confidence; confidence itself is averaged (soft edges). Contact points (tiny hit distance) stay sharp.
export const SPATIAL = /* glsl */`
${COMMON}
uniform highp sampler2D tTrace;
uniform sampler2D tDepth, tNormal;
uniform float uFrame, uPxScale, uConeK, uMaxDist, uRadScale;
varying vec2 vUv;
void decode( float a, out float c, out float r, out float h ) {
  float hh = floor( a / 16384.0 ); float rest = a - hh * 16384.0;
  float rr = floor( rest / 256.0 );
  c = ( rest - rr * 256.0 ) / 255.0; r = rr / 63.0; h = hh / 1023.0; h = h * h * uMaxDist;
}
// output alpha: conf8 + 256 * hitDist16 (sqrt-encoded) -> the temporal pass reprojects through the mirror image
float packCH( float c, float h ) { return floor( clamp( c, 0.0, 1.0 ) * 255.0 + 0.5 ) + 256.0 * floor( sqrt( clamp( h / uMaxDist, 0.0, 1.0 ) ) * 65535.0 + 0.5 ); }
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec4 c0 = texelFetch( tTrace, px, 0 );
  if ( c0.a < 0.0 ) { gl_FragColor = vec4( 0.0 ); return; }
  float cc, rc, hc; decode( c0.a, cc, rc, hc );
  float d = texelFetch( tDepth, px, 0 ).x;
  vec2 uv = ( vec2( px ) + 0.5 ) * uRes.zw;
  vec3 P = viewPos( uv, d );
  vec3 N = normalize( texelFetch( tNormal, px, 0 ).rgb * 2.0 - 1.0 );
  float a = rc * rc;
  float hd = cc > 0.0 ? hc : 0.5;
  float dist = length( P );
  float R = clamp( hd * uConeK * a / ( dist + hd ) * uPxScale * uRadScale, 0.0, 40.0 );
  if ( R < 0.7 ) { gl_FragColor = vec4( c0.rgb * cc, packCH( cc, cc > 0.0 ? hc : 0.0 ) ); return; }
  float ang = ign( gl_FragCoord.xy + mod( uFrame, 32.0 ) * vec2( 2.083, 4.867 ) ) * 6.2831853;
  vec4 acc = vec4( c0.rgb * cc, cc ); float wsum = 1.0, hsum = hc * cc;
  float tol = 0.006 + 0.004 * dist;
  for ( int i = 0; i < 12; i ++ ) {
    float fi = ( float( i ) + 0.5 ) / 12.0;
    float th = float( i ) * 2.39996323 + ang;
    vec2 o = vec2( cos( th ), sin( th ) ) * sqrt( fi ) * R;
    ivec2 q = clamp( px + ivec2( floor( o + 0.5 ) ), ivec2( 0 ), ivec2( uRes.xy ) - 1 );
    vec4 s = texelFetch( tTrace, q, 0 );
    if ( s.a < 0.0 ) continue;
    float cs, rs, hs; decode( s.a, cs, rs, hs );
    float dq = texelFetch( tDepth, q, 0 ).x;
    vec3 Pq = viewPos( ( vec2( q ) + 0.5 ) * uRes.zw, dq );
    vec3 Nq = normalize( texelFetch( tNormal, q, 0 ).rgb * 2.0 - 1.0 );
    float w = exp( - 3.0 * fi ) * pow( max( dot( N, Nq ), 0.0 ), 16.0 )
            * exp( - abs( dot( N, Pq - P ) ) / tol ) * ( 1.0 - smoothstep( 0.08, 0.2, abs( rs - rc ) ) );
    acc += vec4( s.rgb * cs, cs ) * w; wsum += w; hsum += hs * cs * w;
  }
  // premultiplied by confidence: frames / taps that miss average in as "no reflection", not as black
  gl_FragColor = vec4( acc.rgb / wsum, packCH( acc.a / wsum, acc.a > 1e-5 ? hsum / acc.a : 0.0 ) );
}`;

// ---------------------------------------------------------------------------------------------- temporal
// Reproject last frame's accumulated reflection (receiver motion), clip to the current 3x3 neighbourhood
// (variance box in a luminance-compressed space, so bright flames do not flicker), exponential blend.
export const TEMPORAL = /* glsl */`
${COMMON}
uniform highp sampler2D tCur;
uniform sampler2D tHist, tDepth, tNormal;
uniform mat4 uReproj;
uniform float uAlpha, uReset, uMaxDist, uStill;
varying vec2 vUv;
vec4 tm( vec4 c ) { return vec4( c.rgb / ( 1.0 + max( max( c.r, c.g ), c.b ) ), c.a ); }
vec4 itm( vec4 c ) { return vec4( c.rgb / max( 1.0 - max( max( c.r, c.g ), c.b ), 1e-4 ), c.a ); }
vec4 fetchCur( ivec2 q, out float h ) {
  vec4 c = texelFetch( tCur, q, 0 );
  float hh = floor( c.a / 256.0 );
  h = hh / 65535.0; h = h * h * uMaxDist;
  return tm( vec4( c.rgb, ( c.a - hh * 256.0 ) / 255.0 ) );
}
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  float d = texelFetch( tDepth, px, 0 ).x;
  if ( d >= 0.999999 ) { gl_FragColor = vec4( 0.0 ); return; }
  float hd, hq;
  vec4 cur = fetchCur( px, hd );
  vec4 m1 = cur, m2 = cur * cur, mn = cur, mx = cur;
  for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
    if ( x == 0 && y == 0 ) continue;
    vec4 c = fetchCur( clamp( px + ivec2( x, y ), ivec2( 0 ), ivec2( uRes.xy ) - 1 ), hq );
    m1 += c; m2 += c * c; mn = min( mn, c ); mx = max( mx, c );
  }
  m1 /= 9.0; m2 /= 9.0;
  vec4 sig = sqrt( max( m2 - m1 * m1, 0.0 ) );
  vec4 lo = max( mn, m1 - 1.5 * sig ), hi = min( mx, m1 + 1.5 * sig );
  vec2 uv = ( vec2( px ) + 0.5 ) * uRes.zw;
  vec3 P = viewPos( uv, d );
  // glossy reflections move with their mirror image (the hit seen through the receiver), rough ones with the surface
  float rough = 1.0 - floor( floor( texelFetch( tNormal, px, 0 ).a * 128.0 + 0.5 ) * 0.5 ) / 64.0;
  float kv = ( 1.0 - smoothstep( 0.15, 0.5, rough ) ) * step( 0.004, cur.a ) * step( 1e-3, hd );
  vec3 Pr = P + normalize( P ) * hd * kv;
  vec4 pc = uReproj * vec4( Pr, 1.0 );
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  bool inb = pc.w > 0.0 && all( greaterThan( puv, vec2( 0.0 ) ) ) && all( lessThan( puv, vec2( 1.0 ) ) );
  // resting camera: same texel (no bilinear re-filtering of the history every frame -> no creeping blur, even
  // when the temporal FX jitters the projection by sub-pixel offsets)
  vec4 h = uStill > 0.5 ? tm( texelFetch( tHist, px, 0 ) ) : ( inb ? tm( textureLod( tHist, puv, 0.0 ) ) : cur );
  inb = inb || uStill > 0.5;
  h = clamp( h, lo, hi );
  float a = ( uReset > 0.5 || ! inb ) ? 1.0 : uAlpha;
  gl_FragColor = itm( mix( h, cur, a ) );
}`;

// ---------------------------------------------------------------------------------------------- pack
// Materials get ONE sampler (texture units are scarce: up to 16 with 4 point shadows): RGBA32F with
// rgb = reflection, a = round(conf * 255) + 256 * round(65535 * log2(z / near) / log2(far / near)),
// i.e. confidence + the receiver's exact view depth for the fragment-side surface match (exact in float32).
export const PACK = /* glsl */`
${COMMON}
uniform sampler2D tAcc, tDepth;
uniform float uLogRange;
varying vec2 vUv;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec4 a = texelFetch( tAcc, px, 0 );
  float d = texelFetch( tDepth, px, 0 ).x;
  if ( d >= 0.999999 || a.a < 0.004 ) { gl_FragColor = vec4( 0.0 ); return; }
  float dc = floor( clamp( log2( linZ( d ) / uNF.x ) / uLogRange, 0.0, 1.0 ) * 65535.0 + 0.5 );
  // history is premultiplied by confidence; materials blend un-premultiplied colour by confidence
  float cq = floor( clamp( a.a, 0.0, 1.0 ) * 255.0 + 0.5 );
  gl_FragColor = vec4( max( a.rgb, 0.0 ) / max( cq / 255.0, 1e-3 ), cq + 256.0 * dc );
}`;

// ---------------------------------------------------------------------------------------------- debug view
export const DEBUG = /* glsl */`
uniform highp sampler2D tSsr;
uniform sampler2D tNormal, tLevel;
uniform float uMode;
varying vec2 vUv;
void main() {
  vec4 s = texelFetch( tSsr, ivec2( gl_FragCoord.xy ), 0 );
  s.a = mod( s.a, 256.0 ) / 255.0;
  vec3 c;
  if ( uMode < 1.5 ) c = s.rgb / ( 1.0 + s.rgb ) * 1.6;
  else if ( uMode < 2.5 ) c = vec3( s.a );
  else if ( uMode < 3.5 ) { float n2 = floor( texture2D( tNormal, vUv ).a * 128.0 + 0.5 ); c = vec3( floor( n2 * 0.5 ) / 64.0, mod( n2, 2.0 ), 0.0 ); }
  else if ( uMode < 4.5 ) { c = textureLod( tLevel, vUv, 0.0 ).rgb; c = c / ( 1.0 + c ) * 1.6; }
  else { c = textureLod( tLevel, vUv, 0.0 ).rgb; }
  gl_FragColor = vec4( pow( c, vec3( 1.0 / 2.2 ) ), 1.0 );
}`;

// ---------------------------------------------------------------------------------------------- roughness map averaging
// Renders one roughness/ORM texture into a 16x16 tile, each pixel averaging a 4x4 sub-grid -> 64x64 samples.
export const AVG = /* glsl */`
uniform sampler2D tMap;
uniform vec2 uTile;         // tile origin in pixels
varying vec2 vUv;
void main() {
  vec2 p = gl_FragCoord.xy - uTile;     // 0..16
  vec4 acc = vec4( 0.0 );
  for ( int y = 0; y < 4; y ++ ) for ( int x = 0; x < 4; x ++ ) {
    vec2 uv = ( floor( p ) + ( vec2( x, y ) + 0.5 ) / 4.0 ) / 16.0;
    vec4 t = textureLod( tMap, uv, 0.0 );
    acc += vec4( t.g, t.g * t.g, t.b, t.r );
  }
  gl_FragColor = acc / 16.0;
}`;

// ---------------------------------------------------------------------------------------------- material patch
// Inserted into every lit MeshStandard/MeshPhysical material: where this fragment is the surface the prepass
// saw at this pixel (depth match) and the beauty pass is running, the sky-IBL radiance (already attenuated by
// the library's sky visibility) is replaced by the screen-space reflection, weighted by its confidence and by
// how well the lobe it was filtered for matches this layer's own roughness. The material's own BRDF then
// applies Fresnel, multi-scatter energy, specular occlusion, metal F0 tint and clearcoat layering.
export const MAT_PARS = /* glsl */`
uniform highp sampler2D uSsrTex;
uniform vec2 uSsrNF;        // near, log2( far / near )
uniform float uSsrOn;
uniform vec2 uSsrMat;       // x = roughness the reflection was traced/filtered for, y = enable
`;
export const MAT_APPLY = /* glsl */`
#if defined( RE_IndirectSpecular )
if ( uSsrOn > 0.5 && uSsrMat.y > 0.5 ) {
  vec4 ssrS = texelFetch( uSsrTex, ivec2( gl_FragCoord.xy ), 0 );
  float ssrDc = floor( ssrS.a / 256.0 );
  float ssrW = ( ssrS.a - ssrDc * 256.0 ) / 255.0;
  float ssrZ = uSsrNF.x * exp2( ssrDc / 65535.0 * uSsrNF.y );
  ssrW *= 1.0 - smoothstep( 0.004, 0.015, abs( ssrZ - vViewPosition.z ) / max( vViewPosition.z, 0.05 ) );
#ifdef MLIB_PUDDLES
  // r5: the library mirrors the ground planar reflection in puddles AND (weaker, 0.7) in the rain film on flat tops
  // near the plane, inside the rendered planar window only (outside it mlPud is cleared and SSR serves the puddle).
  // The planar mirror is exact and sharper than SSR: leave those pixels to it (the film was overwritten by a softer,
  // darker SSR copy of the lit lattice in the forecourt pools, r5 art#5)
  {
    float ssrPl = max( mlPud, 0.7 * mlFilm ) * step( 0.5, mlReflValid ) * ( 1.0 - smoothstep( 0.07, 0.15, abs( mlWP.y - mlReflY ) ) );
    if ( ssrPl > 0.001 ) {
      vec4 ssrRc = mlReflMat * vec4( mlWP, 1.0 );
      vec2 ssrRuv = ssrRc.xy / ssrRc.w;
      if ( ! ( ssrRc.w > 0.0 && all( greaterThan( ssrRuv, vec2( 0.002 ) ) ) && all( lessThan( ssrRuv, vec2( 0.998 ) ) ) ) ) ssrPl = mlPud;
      ssrW *= 1.0 - clamp( ssrPl, 0.0, 1.0 );
    }
  }
#endif
  if ( ssrW > 0.002 ) {
    radiance = mix( radiance, ssrS.rgb, ssrW * ( 1.0 - smoothstep( 0.12, 0.35, material.roughness - uSsrMat.x ) ) );
#ifdef USE_CLEARCOAT
    clearcoatRadiance = mix( clearcoatRadiance, ssrS.rgb, ssrW * ( 1.0 - smoothstep( 0.12, 0.35, material.clearcoatRoughness - uSsrMat.x ) ) );
#endif
  }
}
#endif
`;
