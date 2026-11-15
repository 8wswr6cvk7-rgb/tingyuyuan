// Shared GLSL for the GI bake passes (GLSL ES 3.0, RawShaderMaterial) and the material patch.
// Generated from the config so grid / volume constants are compile-time constants (structural, identical
// for every material -> one program-cache key).

const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const v3 = (a) => `vec3( ${f(a[0])}, ${f(a[1])}, ${f(a[2])} )`;
const iv3 = (a) => `ivec3( ${a[0]}, ${a[1]}, ${a[2]} )`;

/** grid tables + probe position + grid fade + grid pick */
export function gridGLSL(cfg) {
  const G = cfg.grids, n = G.length;
  return /* glsl */`
#define GI_NG ${n}
#define GI_P ${cfg.P}
const vec3 GI_O[ GI_NG ] = vec3[]( ${G.map((g) => v3(g.origin)).join(', ')} );
const float GI_S[ GI_NG ] = float[]( ${G.map((g) => f(g.s)).join(', ')} );
const ivec3 GI_N[ GI_NG ] = ivec3[]( ${G.map((g) => iv3(g.n)).join(', ')} );
const int GI_OFF[ GI_NG ] = int[]( ${G.map((g) => g.offset).join(', ')} );
const float GI_NB[ GI_NG ] = float[]( ${G.map((g) => f(+g.nb.toFixed(4))).join(', ')} );
const float GI_VB[ GI_NG ] = float[]( ${G.map((g) => f(+g.vb.toFixed(4))).join(', ')} );
const float GI_FADE[ GI_NG ] = float[]( ${G.map((g) => f(+g.fade.toFixed(4))).join(', ')} );
const float GI_MAXD[ GI_NG ] = float[]( ${G.map((g) => f(+g.maxD.toFixed(4))).join(', ')} );
int giGridOf( int g ) {
  for ( int i = GI_NG - 1; i > 0; i -- ) if ( g >= GI_OFF[ i ] ) return i;
  return 0;
}
vec3 giProbePos( int g, out int gi ) {
  gi = giGridOf( g );
  ivec3 N = GI_N[ gi ]; int l = g - GI_OFF[ gi ];
  ivec3 c = ivec3( l % N.x, ( l / N.x ) % N.y, l / ( N.x * N.y ) );
  return GI_O[ gi ] + vec3( c ) * GI_S[ gi ];
}
// 1 deep inside grid gi, 0 outside; fades over GI_FADE at the boundary
float giGridFade( int gi, vec3 p ) {
  vec3 lo = GI_O[ gi ], hi = GI_O[ gi ] + vec3( GI_N[ gi ] - 1 ) * GI_S[ gi ];
  vec3 d = min( p - lo, hi - p );
  vec3 w = clamp( d / GI_FADE[ gi ], 0.0, 1.0 );
  // vertical: the lowest probe plane lies below the ground, so only fade out just below it and at the top
  w.y = min( clamp( ( hi.y - p.y ) / GI_FADE[ gi ], 0.0, 1.0 ), clamp( ( p.y - lo.y ) / 0.4 + 1.0, 0.0, 1.0 ) );
  w = w * w * ( 3.0 - 2.0 * w );
  return w.x * w.y * w.z;
}
// finest grid covering p (ga, weight fa) and the next one below it (gb, fb) for the blend zone
void giPick( vec3 p, out int ga, out float fa, out int gb, out float fb ) {
  ga = - 1; fa = 0.0; gb = - 1; fb = 0.0;
  for ( int i = 0; i < GI_NG; i ++ ) {
    float w = giGridFade( i, p );
    if ( w <= 0.0 ) continue;
    if ( ga < 0 ) { ga = i; fa = w; if ( w >= 0.999 ) break; }
    else { gb = i; fb = w; break; }
  }
}
`;
}

/** hashing + per-probe ray directions (stratified Fibonacci sphere, random rotation per probe) */
export function rayGLSL(cfg) {
  return /* glsl */`
#define GI_RAYS ${cfg.RAYS}
#define GI_PPR ${cfg.PPR}
uint giHashU( uint x ) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float giHashF( uint x ) { return float( giHashU( x ) >> 8 ) * ( 1.0 / 16777216.0 ); }
mat3 giProbeRot( int g ) {
  uint s = uint( g ) * 3u + 911u;
  float u1 = giHashF( s ), u2 = giHashF( s + 1u ), u3 = giHashF( s + 2u );
  float a = sqrt( 1.0 - u1 ), b = sqrt( u1 );
  vec4 q = vec4( a * sin( 6.2831853 * u2 ), a * cos( 6.2831853 * u2 ), b * sin( 6.2831853 * u3 ), b * cos( 6.2831853 * u3 ) );
  float x = q.x, y = q.y, z = q.z, w = q.w;
  return mat3( 1.0 - 2.0 * ( y * y + z * z ), 2.0 * ( x * y + w * z ), 2.0 * ( x * z - w * y ),
               2.0 * ( x * y - w * z ), 1.0 - 2.0 * ( x * x + z * z ), 2.0 * ( y * z + w * x ),
               2.0 * ( x * z + w * y ), 2.0 * ( y * z - w * x ), 1.0 - 2.0 * ( x * x + y * y ) );
}
vec3 giFib( int r ) {
  float z = 1.0 - ( 2.0 * float( r ) + 1.0 ) / float( GI_RAYS );
  float rr = sqrt( max( 0.0, 1.0 - z * z ) ), ph = float( r ) * 2.39996323;
  return vec3( rr * cos( ph ), z, rr * sin( ph ) );
}
ivec2 giRayTexel( int g, int r ) { return ivec2( ( g % GI_PPR ) * GI_RAYS + r, g / GI_PPR ); }
`;
}

/** voxel volume constants + DDA marcher (fine + coarse share one atlas per attribute) */
export function voxelGLSL(cfg) {
  const V = (p, v) => /* glsl */`
#define ${p}_MIN ${v3(v.min)}
#define ${p}_MAX ${v3(v.max)}
#define ${p}_H ${f(v.h)}
#define ${p}_N ${iv3(v.n)}
#define ${p}_TX ${v.tx}
#define ${p}_A ivec2( ${v.ax}, ${v.ay} )
`;
  return V('VF', cfg.fine) + V('VC', cfg.coarse) + /* glsl */`
ivec2 giVoxTexel( int vol, ivec3 c ) {
  if ( vol == 0 ) return VF_A + ivec2( ( c.y % VF_TX ) * VF_N.x + c.x, ( c.y / VF_TX ) * VF_N.z + c.z );
  return VC_A + ivec2( ( c.y % VC_TX ) * VC_N.x + c.x, ( c.y / VC_TX ) * VC_N.z + c.z );
}
bool giInFine( vec3 p ) { return all( greaterThan( p, VF_MIN + 0.001 ) ) && all( lessThan( p, VF_MAX - 0.001 ) ); }
vec3 giVoxCenter( int vol, ivec3 c ) { return vol == 0 ? VF_MIN + ( vec3( c ) + 0.5 ) * VF_H : VC_MIN + ( vec3( c ) + 0.5 ) * VC_H; }
// March volume 'vol' along ro + rd t, t in [tStart, tMax] (world units).
// mode 0: stochastic hit (probe rays) -> returns true on hit (tHit, cell).
// mode 1: transmittance (shadow rays) -> T accumulated, returns true when fully blocked.
bool giMarch( sampler2D VA, int vol, vec3 ro, vec3 rd, float tStart, float tMax, uint seed, int mode,
              inout float T, out float tHit, out ivec3 cell, out float tExit ) {
  vec3 vmin = vol == 0 ? VF_MIN : VC_MIN; float h = vol == 0 ? VF_H : VC_H; ivec3 n = vol == 0 ? VF_N : VC_N;
  tHit = 0.0; cell = ivec3( 0 ); tExit = tStart;
  vec3 o = ( ro - vmin ) / h;
  vec3 d = rd; d = sign( d + 1e-12 ) * max( abs( d ), vec3( 1e-6 ) );
  vec3 inv = 1.0 / d;
  vec3 t0 = - o * inv, t1 = ( vec3( n ) - o ) * inv;
  vec3 tmn = min( t0, t1 ), tmx = max( t0, t1 );
  float tEnter = max( max( tmn.x, tmn.y ), max( tmn.z, tStart / h ) );
  float tLeave = min( min( tmx.x, tmx.y ), min( tmx.z, tMax / h ) );
  tExit = max( tLeave, tEnter ) * h;
  if ( tEnter >= tLeave ) return false;
  vec3 p = o + d * ( tEnter + 1e-4 );
  ivec3 c = clamp( ivec3( floor( p ) ), ivec3( 0 ), n - 1 );
  ivec3 st = ivec3( sign( d ) );
  vec3 tDelta = abs( inv );
  vec3 tNext = ( vec3( c ) + max( vec3( st ), 0.0 ) - o ) * inv;
  float t = tEnter;
  int maxSteps = n.x + n.y + n.z;
  for ( int i = 0; i < 1024; i ++ ) {
    if ( i >= maxSteps ) break;
    float tn = min( min( tNext.x, tNext.y ), tNext.z );
    float seg = min( tn, tLeave ) - t;
    float a = texelFetch( VA, giVoxTexel( vol, c ), 0 ).a;
    if ( a > 0.004 ) {
      float pa = a * clamp( seg * 1.6, 0.0, 1.0 );
      if ( mode == 0 ) {
        if ( giHashF( seed + uint( i ) * 7919u ) < pa ) { tHit = t * h; cell = c; return true; }
      } else {
        T *= 1.0 - pa;
        if ( T < 0.01 ) { T = 0.0; return true; }
      }
    }
    t = tn;
    if ( t >= tLeave ) break;
    if ( tNext.x <= tNext.y && tNext.x <= tNext.z ) { c.x += st.x; tNext.x += tDelta.x; }
    else if ( tNext.y <= tNext.z ) { c.y += st.y; tNext.y += tDelta.y; }
    else { c.z += st.z; tNext.z += tDelta.z; }
    if ( any( lessThan( c, ivec3( 0 ) ) ) || any( greaterThanEqual( c, n ) ) ) break;
  }
  return false;
}
// transmittance from p along dir over maxDist (fine volume first when inside it, then the garden volume)
float giShadow( sampler2D VA, vec3 p, vec3 dir, float maxDist ) {
  float T = 1.0, tH, tE; ivec3 c;
  float ts = 0.0;
  if ( giInFine( p ) ) {
    if ( giMarch( VA, 0, p, dir, 0.0, maxDist, 0u, 1, T, tH, c, tE ) ) return 0.0;
    ts = tE;
  }
  if ( ts < maxDist ) giMarch( VA, 1, p, dir, ts, maxDist, 0u, 1, T, tH, c, tE );
  return T;
}
`;
}

/** Hazel's non-negative L1 SH irradiance reconstruction. sh = (a, b') with E/pi ~ a + b'.n */
export const SH_GLSL = /* glsl */`
float giHazel( vec4 sh, vec3 n ) {
  float R0 = sh.x;
  if ( R0 <= 1e-7 ) return 0.0;
  vec3 R1 = 0.5 * sh.yzw;
  float l = length( R1 );
  if ( l > 0.98 * R0 ) { R1 *= 0.98 * R0 / l; l = 0.98 * R0; }
  float q = 0.5 * ( 1.0 + dot( R1, n ) / max( l, 1e-8 ) );
  float rl = l / R0;
  float p = 1.0 + 2.0 * rl;
  float a = ( 1.0 - rl ) / ( 1.0 + rl );
  return R0 * ( a + ( 1.0 - a ) * ( p + 1.0 ) * pow( max( q, 0.0 ), p ) );
}
vec3 giIrr3( vec4 r, vec4 g, vec4 b, vec3 n ) { return 3.14159265 * vec3( giHazel( r, n ), giHazel( g, n ), giHazel( b, n ) ); }
`;

/**
 * 8-tap probe gather with Chebyshev visibility, wrap weighting and per-probe validity (DDGI-style).
 * Requires a function  vec4 giF_<name>( int t )  fetching texel index t of the layout:
 *   'ps' : probe state, stride 17: [3c+k] SH comp c channel k, [12..15] vis moments (2 octants / texel),
 *          [16] = (skyVis, valid, -, -). `comps` = component indices to gather.
 *   'gi' : material atlas, 8 octant blocks x 4 texels: [SH r, SH g, SH b, (mean, meanSq, skyVis, -)]
 * Defines  float giGather_<name>( int gi, vec3 p, vec3 n, vec4 side, out vec4 sh[NSH], out float extra ).
 * side = ( shaded point (unbiased, world), rain-occlusion height at it ) or side.w <= -1e3 to disable.
 *
 * Roof side test (fix round): thin roof boards (2-3 cm under ~20 cm of tiles) defeat the Chebyshev visibility of a
 * probe that sits just above the roof (its downward mean distance ~0.4 m ~ the distance to the board underside),
 * so sky / sun light leaked onto the boards. The top-down rain-occlusion height map knows which side of a roof a
 * point is on. Per probe the map height at its xz (hP) is stored ('ps': slot 16 .z, 'gi': texel 3 .w). A probe
 * and the shaded point are on opposite sides of the SAME cover when one is under it (more than 5 cm below the map)
 * and the other at / above its top, and the map heights at both xz belong to one continuous surface
 * (|hF - hP| < 1.5 x horizontal distance + 15 cm: roof slopes up to ~56 deg; an eave edge drops metres -> under
 * the eave the probes outside the drip line stay valid and vice versa). Such probes get no weight.
 *
 * Continuity (fix round, session 2): every decision is soft, so no iso-contour of the probe field can draw a hard
 * edge on a surface (the curved edges on the study wall / roof boards were the old `sumW > 1e-5` switch between the
 * visibility-weighted result and its fallback):
 *  - side test: covered / on-top and "same continuous cover" are smoothsteps (+-3 cm, +-5 cm), not booleans;
 *  - fallback: result = ( sum w sh + k F ) / ( sum w + k ), k = 0.03 x ( 1 - smoothstep( 0.02, 0.15, sum w ) ):
 *    where the visibility weights are healthy (sum w >= 0.15, typical 0.3-0.6) the result is exactly the weighted
 *    mean, where they die out it fades continuously into F. F = the plain trilinear mean (invalid probes x0.02,
 *    rejected ones x0.0005); for covered points F is first refined by the same weighted gather one probe plane
 *    lower (inside the room, under the roof boards), blended by the covered-ness of the point.
 */
export function gatherGLSL(name, layout, comps = [0], wrapU = 'false') {
  const isPS = layout === 'ps';
  const slots = [];
  if (isPS) for (const c of comps) for (let k = 0; k < 3; k++) slots.push(3 * c + k); else slots.push(0, 1, 2);
  const NSH = slots.length;
  const shFetch = (s) => (isPS ? `giF_${name}( g * 17 + ${s} )` : `giF_${name}( ( g * 8 + oct ) * 4 + ${s} )`);
  const shAcc = slots.map((s, i) => `{ vec4 q = ${shFetch(s)}; sh[ ${i} ] += w * q; shT[ ${i} ] += wt * q; }`);
  return /* glsl */`
// one 8-probe pass at p: visibility-weighted sums (sh, ex; returns sum w) + trilinear sums (shT, exT, sumT)
float giPass_${name}( int gi, vec3 p, vec3 n, vec4 side, float covF, out vec4 sh[ ${NSH} ], out float ex0, out vec4 shT[ ${NSH} ], out float exT, out float sumT ) {
  for ( int k = 0; k < ${NSH}; k ++ ) { sh[ k ] = vec4( 0.0 ); shT[ k ] = vec4( 0.0 ); }
  ex0 = 0.0; exT = 0.0; sumT = 0.0;
  bool sideOn = side.w > - 1e3;
  ivec3 N = GI_N[ gi ]; float S = GI_S[ gi ];
  vec3 gp = clamp( ( p - GI_O[ gi ] ) / S, vec3( 0.0 ), vec3( N - 1 ) - 0.001 );
  ivec3 b = min( ivec3( floor( gp ) ), N - 2 );
  vec3 fr = gp - vec3( b );
  float sumW = 0.0;
  for ( int c = 0; c < 8; c ++ ) {
    ivec3 o = ivec3( c & 1, ( c >> 1 ) & 1, ( c >> 2 ) & 1 );
    ivec3 pc = b + o;
    int g = GI_OFF[ gi ] + pc.x + N.x * ( pc.y + N.y * pc.z );
    vec3 pp = GI_O[ gi ] + vec3( pc ) * S;
    vec3 tri = mix( 1.0 - fr, fr, vec3( o ) );
    float wt = tri.x * tri.y * tri.z;
    vec3 dv = p - pp; float r = length( dv );
    vec3 toP = - dv / max( r, 1e-4 );
    // fix 3 (wrapU): wrap weight from the UNBIASED shaded point side.xyz (DDGI). From the biased point p a surface
    // 10-20 cm in front of a probe plane lands just past the plane, the probe right in front of it gets wrap 0 and
    // the farther probes take over exactly at the probe's position (bright dots on walls).
    if ( ${wrapU} ) { vec3 dw = pp - side.xyz; float rw = length( dw ); if ( rw > 1e-4 ) toP = dw / rw; }
    float wrap = ( dot( toP, n ) + 1.0 ) * 0.5;
    float w = wt * ( wrap * wrap + 0.05 );
    int oct = ( o.x == 0 ? 1 : 0 ) | ( o.y == 0 ? 2 : 0 ) | ( o.z == 0 ? 4 : 0 );
    ${isPS
    ? `vec4 vt = giF_${name}( g * 17 + 12 + ( oct >> 1 ) ); vec2 mom = ( oct & 1 ) == 1 ? vt.zw : vt.xy; vec4 st = giF_${name}( g * 17 + 16 ); float ex = st.x, hP = st.z;`
    : `vec4 vt = giF_${name}( ( g * 8 + oct ) * 4 + 3 ); vec2 mom = vt.xy; float ex = vt.z, hP = vt.w;`}
    float cheb = 1.0;
    if ( r > mom.x ) { float var = abs( mom.y - mom.x * mom.x ) + 1e-5; float dd = r - mom.x; cheb = var / ( var + dd * dd ); cheb = cheb * cheb * cheb; }
    if ( mom.x <= 0.0 ) { cheb = 0.0; wt *= 0.02; }          // invalid probe (inside geometry)
    if ( sideOn && hP > - 50.0 ) {                            // roof side test (soft, see above)
      float covP = 1.0 - smoothstep( - 0.08, - 0.02, pp.y - hP );
      float opp = covF * ( 1.0 - covP ) + ( 1.0 - covF ) * covP;
      float cont = 1.0 - smoothstep( - 0.05, 0.05, abs( side.w - hP ) - 1.5 * length( side.xz - pp.xz ) - 0.15 );
      float rej = opp * cont;
      cheb *= 1.0 - rej; wt *= mix( 1.0, 0.0005, rej );
    }
    w *= cheb;
    if ( w < 0.02 ) w *= w / 0.02;
    ${shAcc.join('\n    ')}
    sumW += w; ex0 += w * ex; sumT += wt; exT += wt * ex;
  }
  return sumW;
}
float giGather_${name}( int gi, vec3 p, vec3 n, vec4 side, out vec4 sh[ ${NSH} ], out float extra ) {
  float covF = side.w > - 1e3 ? 1.0 - smoothstep( - 0.08, - 0.02, side.y - side.w ) : 0.0;   // shaded point under its cover
  vec4 shT[ ${NSH} ]; float exT, sumT;
  float W0 = giPass_${name}( gi, p, n, side, covF, sh, extra, shT, exT, sumT );
  float k0 = 0.03 * ( 1.0 - smoothstep( 0.02, 0.15, W0 ) );
  if ( k0 > 0.0 ) {
    float iT = 1.0 / max( sumT, 1e-6 );
    for ( int k = 0; k < ${NSH}; k ++ ) shT[ k ] *= iT;
    exT *= iT;
    if ( covF > 0.0 ) {                                         // covered point: refine F one plane lower
      vec4 s1[ ${NSH} ], t1[ ${NSH} ]; float e1, eT1, sT1;
      float W1 = giPass_${name}( gi, p - vec3( 0.0, GI_S[ gi ], 0.0 ), n, side, covF, s1, e1, t1, eT1, sT1 );
      float k1 = 0.03 * ( 1.0 - smoothstep( 0.02, 0.15, W1 ) );
      float i1 = 1.0 / ( W1 + k1 );
      for ( int k = 0; k < ${NSH}; k ++ ) shT[ k ] = mix( shT[ k ], ( s1[ k ] + k1 * shT[ k ] ) * i1, covF );
      exT = mix( exT, ( e1 + k1 * exT ) * i1, covF );
    }
    for ( int k = 0; k < ${NSH}; k ++ ) sh[ k ] += k0 * shT[ k ];
    extra += k0 * exT;
  }
  float iw = 1.0 / ( W0 + k0 );
  for ( int k = 0; k < ${NSH}; k ++ ) sh[ k ] *= iw;
  extra *= iw;
  return W0 >= 0.15 ? 1.0 : 0.5;
}
`;
}

/** three's cubeUV sampling chunk for raw shaders (needs ENVMAP_TYPE_CUBE_UV + CUBEUV_* defines) */
export function cubeUVDefines(imageHeight) {
  const maxMip = Math.log2(imageHeight) - 2;
  const texelHeight = 1.0 / imageHeight;
  const texelWidth = 1.0 / (3 * Math.max(Math.pow(2, maxMip), 7 * 16));
  return `#define ENVMAP_TYPE_CUBE_UV\n#define CUBEUV_TEXEL_WIDTH ${texelWidth}\n#define CUBEUV_TEXEL_HEIGHT ${texelHeight}\n#define CUBEUV_MAX_MIP ${maxMip}.0\n`;
}

/**
 * Fast path (material patch): hardware-filtered probe volume of grid gi (layout: config.layoutVolumes), sampled
 * at p (already normal-offset). No visibility weighting: invalid probes were dilated from valid neighbours in the
 * combine pass. 8 bilinear fetches. Requires `uniform highp sampler2DArray giTex` declared before.
 */
export function volGLSL(cfg) {
  const G = cfg.grids;
  return /* glsl */`
const ivec4 GI_VL[ GI_NG ] = ivec4[]( ${G.map((g) => `ivec4( ${g.vx0}, ${g.vy0}, ${g.vspr}, ${g.vbw} )`).join(', ')} );
const int GI_VBH[ GI_NG ] = int[]( ${G.map((g) => g.vbh).join(', ')} );
const vec2 GI_TEXINV = vec2( ${f(1 / cfg.texW)}, ${f(1 / cfg.texH)} );
void giGatherVol( int gi, vec3 p, out vec4 sh[ 3 ], out float sky ) {
  ivec3 N = GI_N[ gi ];
  vec3 gp = clamp( ( p - GI_O[ gi ] ) / GI_S[ gi ], vec3( 0.0 ), vec3( N - 1 ) );
  int z0 = min( int( gp.z ), N.z - 2 );
  float fz = gp.z - float( z0 );
  ivec4 L = GI_VL[ gi ]; int bh = GI_VBH[ gi ];
  vec2 o0 = vec2( float( L.x + ( z0 % L.z ) * L.w ), float( L.y + ( z0 / L.z ) * bh ) ) + gp.xy + 0.5;
  int z1 = z0 + 1;
  vec2 o1 = vec2( float( L.x + ( z1 % L.z ) * L.w ), float( L.y + ( z1 / L.z ) * bh ) ) + gp.xy + 0.5;
  float cw = float( N.x + 1 );
  for ( int c = 0; c < 3; c ++ ) {
    vec2 dc = vec2( float( c ) * cw, 0.0 );
    sh[ c ] = mix( texture( giTex, vec3( ( o0 + dc ) * GI_TEXINV, 0.0 ) ), texture( giTex, vec3( ( o1 + dc ) * GI_TEXINV, 0.0 ) ), fz );
  }
  vec2 da = vec2( 3.0 * cw, 0.0 );
  sky = mix( texture( giTex, vec3( ( o0 + da ) * GI_TEXINV, 0.0 ) ).x, texture( giTex, vec3( ( o1 + da ) * GI_TEXINV, 0.0 ) ).x, fz );
}
`;
}
