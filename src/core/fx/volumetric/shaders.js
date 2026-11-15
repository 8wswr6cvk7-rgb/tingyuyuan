// GLSL for the volumetric FX (all passes are full-screen quads, GLSL3 via three's ShaderMaterial).
import { OCT_GLSL } from './occlusion.js';

export const MAX_LAMPS = 24;
export const MAX_ROOMS = 8;     // r5: interior volumes the march clears of mist / drizzle

export const QUAD_VS = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const LINEAR_DEPTH = /* glsl */`
uniform vec2 uNearFar;
float vfxViewZ( float d ) {             // perspective depth [0,1] -> positive view-space z
  float n = uNearFar.x, f = uNearFar.y;
  return 2.0 * n * f / ( f + n - ( d * 2.0 - 1.0 ) * ( f - n ) );
}`;

// ------------------------------------------------------------------ 1. depth downsample (checkerboard min/max)
export const DEPTH_FS = /* glsl */`
${LINEAR_DEPTH}
uniform sampler2D tDepth, tShell;
uniform vec2 uFullRes;
uniform float uShell;                   // 1 = the shell-depth layer (lantern housings missing from the prepass) is bound
float vfxD( ivec2 q ) {
  float d = texelFetch( tDepth, q, 0 ).r;
  return uShell > 0.5 ? min( d, texelFetch( tShell, q, 0 ).r ) : d;
}
void main() {
  ivec2 o = ivec2( gl_FragCoord.xy ) * 2;
  ivec2 mx = ivec2( uFullRes ) - 1;
  float a = vfxD( min( o, mx ) );
  float b = vfxD( min( o + ivec2( 1, 0 ), mx ) );
  float c = vfxD( min( o + ivec2( 0, 1 ), mx ) );
  float d = vfxD( min( o + ivec2( 1, 1 ), mx ) );
  // alternate farthest / nearest so every 2x2 half-res neighbourhood holds both sides of a depth edge
  bool chk = ( ( int( gl_FragCoord.x ) + int( gl_FragCoord.y ) ) & 1 ) == 0;
  float z = chk ? max( max( a, b ), max( c, d ) ) : min( min( a, b ), min( c, d ) );
  gl_FragColor = vec4( z >= 0.9999999 ? uNearFar.y : vfxViewZ( z ), 0.0, 0.0, 1.0 );
}`;

// ------------------------------------------------------------------ 2. raymarch (half res)
export const MARCH_FS = /* glsl */`
precision highp sampler3D;
precision highp sampler2DShadow;
${OCT_GLSL}
#define MAX_LAMPS ${MAX_LAMPS}
uniform sampler2D tDepthHalf;
uniform vec2 uHalfRes, uNearFar;
uniform mat4 uInvProj, uCamWorld;
uniform vec3 uCamPos;
uniform float uFrame;
// medium
uniform float uFogDens, uFogFall;
uniform vec3 uAmbient;                 // ambient radiance the extra mist scatters (fog colour)
uniform float uMistDens, uWaterY, uMistH, uMistWater;
uniform vec3 uWindOff;
uniform sampler3D tNoise;
uniform sampler2D tGround; uniform vec4 uGroundBounds;
uniform sampler2D uRainOccMap; uniform vec4 uRainOccBounds; uniform float uRainOccValid;
// sun / moon
uniform sampler2DShadow uSunShadow; uniform mat4 uSunMatrix; uniform float uSunValid, uSunShadowI;
uniform vec3 uSunDir, uSunCol;
// lamps
uniform vec4 uLampPos[ MAX_LAMPS ];    // xyz world, w = range (m)
uniform vec4 uLampCol[ MAX_LAMPS ];    // rgb = colour * current intensity, w = occlusion tile (-1 none)
// x = emitter radius (soft core of the 1/r^2: an extended silk/paper shell has no singularity), y = halo cap
// (max-channel radiance: the in-scatter of one lamp stays below the brightness of the lamp's own glowing face),
// z = room bounce gain (>1 for room lamps: air outside the room also sees the lit room's bounce light),
// w = radius of the glowing shell for soft occlusion (0 = point light)
uniform vec4 uLampExt[ MAX_LAMPS ];
// forward-halo scale (<= 1): the forward-peaked scattering (drizzle, forward lobe of the mist) shows the glowing shell
// through the air and follows its face-consistent intensity; the broad lobe keeps the lamp's full intensity
uniform float uLampHalo[ MAX_LAMPS ];

uniform int uLampCount;
uniform sampler2D tOcc; uniform vec3 uOcc;   // cols, rows, tile res
uniform float uPaperT;
// controls
uniform float uSteps, uLampSteps, uMaxDist, uSkyDist;
uniform vec3 uPhase;                   // lamps in fog/mist: g forward, g broad, forward weight
uniform vec3 uSunPhase;                // sun/moon behind the overcast deck: diffused beam -> broad lobe
uniform float uSunGain, uLampGain, uLampCap;
uniform float uRainSigma, uRainG;      // drizzle droplets: in-scatter only, strongly forward (diffraction lobe)
uniform float uRainShelter;            // fraction of the drizzle removed under roofs (no rain falls there)
// r5 (arch#12): enclosed rooms (env.interiorVolumes: the hall incl. its rear passage, + module rooms): no drifting
// mist or drizzle in there, and the air in a room sees the sun only through real openings (full shadow)
#define MAX_ROOMS ${MAX_ROOMS}
uniform vec4 uRoomMin[ MAX_ROOMS ];    // xyz world min, w = soft edge (m, inside the box)
uniform vec4 uRoomMax[ MAX_ROOMS ];    // xyz world max, w = weight
uniform int uRoomCount;

float vfxIGN( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
float vfxHG( float c, float g ) { float g2 = g * g; return ( 1.0 - g2 ) / ( 12.566371 * pow( max( 1.0 + g2 - 2.0 * g * c, 1e-4 ), 1.5 ) ); }
float vfxPhase( float c ) { return mix( vfxHG( c, uPhase.y ), vfxHG( c, uPhase.x ), uPhase.z ); }
// transmittance of the core height fog from p toward the sun/moon (slant path to the top of the atmosphere)
float vfxSunTrans( vec3 p ) {
  float k = max( uFogFall, 1e-4 );
  return exp( - uFogDens * exp( - k * max( p.y, -1.0 ) ) / ( k * max( uSunDir.y, 0.05 ) ) );
}

// optical depth of the core height fog from the camera along rd to distance t (same law as core/fog.js)
float vfxFogTau( vec3 rd, float t ) {
  float k = max( uFogFall, 1e-4 );
  float camH = max( uCamPos.y, -1.0 );
  float ry = rd.y * t;
  float integ = abs( ry ) > 1e-3 ? ( 1.0 - exp( - k * ry ) ) / ( k * ry ) : 1.0;
  return uFogDens * exp( - k * camH ) * integ * t;
}
float vfxFogSigma( vec3 p ) { return uFogDens * exp( - uFogFall * max( p.y, -1.0 ) ); }

float vfxShelter( vec3 p ) {           // 1 = under a roof (rooms, porches): little mist there
  vec2 uv = vec2( ( p.x - uRainOccBounds.x ) / uRainOccBounds.z, 1.0 - ( p.z - uRainOccBounds.y ) / uRainOccBounds.w );
  if ( uRainOccValid < 0.5 || any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return 0.0;
  float h = texture2D( uRainOccMap, uv ).r - 100.0;
  return smoothstep( 0.15, 0.7, h - p.y );
}
// ground map: r = surface height, g = open water, b = low ground, a = openness (see noise.js)
vec4 vfxGround( vec3 p ) {
  vec2 guv = ( p.xz - uGroundBounds.xy ) / uGroundBounds.zw;
  bool inMap = all( greaterThan( guv, vec2( 0.0 ) ) ) && all( lessThan( guv, vec2( 1.0 ) ) );
  return inMap ? texture2D( tGround, guv ) : vec4( 0.0, 0.0, 0.25, 1.0 );
}
// drifting low mist: thick over open water and hollows, thin up high; drifts under open porches, not into rooms
float vfxMist( vec3 p, vec4 g, bool lite, float encl ) {
  float hs = p.y - g.r;
  float H = uMistH * mix( 1.0, 1.6, g.g );
  float prof = exp( - max( hs, 0.0 ) / H ) * smoothstep( -0.4, 0.05, hs );
  // over open water the weather module's mist slab (weather/mist.js, also drawn with fx off) is the bank: only a thin
  // breath of this mist stays there, so the two media do not stack into a grey veil
  float base = ( 0.18 + 0.35 * g.b ) * ( 1.0 - uMistWater * g.g );
  vec3 q = p * vec3( 0.055, 0.11, 0.055 ) + uWindOff;
  float n = texture( tNoise, q ).r;
  if ( ! lite ) {
    float w = texture( tNoise, p * vec3( 0.17, 0.3, 0.17 ) + uWindOff * 2.3 + vec3( 0.0, uWindOff.x * 0.4, 0.0 ) ).g;
    n = n * 0.7 + w * 0.45;
  } else n = n * 0.7 + 0.2;
  float dens = smoothstep( 0.28, 0.78, n );
  return uMistDens * base * prof * dens * ( 1.0 - 0.9 * encl );
}
// enclosure: under a roof AND far from open sky (rooms ~1, open porch ~0.6, courtyard 0)
float vfxEnclosure( vec3 p, vec4 g ) { return vfxShelter( p ) * ( 1.0 - g.a ); }

float vfxIndoor( vec3 p ) {
  float r = 0.0;
  for ( int i = 0; i < MAX_ROOMS; i ++ ) {
    if ( i >= uRoomCount ) break;
    vec4 a = uRoomMin[ i ], b = uRoomMax[ i ];
    vec3 f = smoothstep( a.xyz, a.xyz + a.w, p ) * ( 1.0 - smoothstep( b.xyz - a.w, b.xyz, p ) );
    r = max( r, f.x * f.y * f.z * b.w );
  }
  return r;
}
float vfxSunVis( vec3 p, float ind ) {
  if ( uSunValid < 0.5 ) return 1.0;
  vec4 sc = uSunMatrix * vec4( p, 1.0 );
  vec3 c = sc.xyz / sc.w;
  if ( any( lessThan( c, vec3( 0.0 ) ) ) || any( greaterThan( c, vec3( 1.0 ) ) ) ) return 1.0;
  float s = texture( uSunShadow, vec3( c.xy, c.z - 0.0004 ) );
  return mix( 1.0, s, mix( uSunShadowI, 1.0, ind ) );
}

float vfxLampVis( float tile, vec3 d, float dist, float range, vec2 jit ) {
  if ( tile < 0.0 ) return 1.0;
  float res = uOcc.z;
  vec2 o = vfxOctEncode( d / dist ) * 0.5 + 0.5;
  vec2 tc = vec2( mod( tile, uOcc.x ), floor( tile / uOcc.x ) );
  vec2 px = clamp( o * res + jit, vec2( 0.5 ), vec2( res - 0.5 ) );
  vec2 occ = texelFetch( tOcc, ivec2( tc * res + px ), 0 ).rg;
  float dn = ( dist - 0.04 ) / range;
  float v = dn < occ.r ? 1.0 : 0.0;
  return v * ( dn < occ.g ? 1.0 : uPaperT );
}

void main() {
  ivec2 ip = ivec2( gl_FragCoord.xy );
  vec2 uv = gl_FragCoord.xy / uHalfRes;
  float viewZ = texelFetch( tDepthHalf, ip, 0 ).r;
  vec4 vv = uInvProj * vec4( uv * 2.0 - 1.0, 1.0, 1.0 );
  vec3 dv = normalize( vv.xyz / vv.w );
  vec3 rd = normalize( mat3( uCamWorld ) * dv );
  bool sky = viewZ >= uNearFar.y * 0.999;
  float tScene = sky ? 1e6 : viewZ / max( - dv.z, 1e-4 );
  // the pond surface is transparent (not in the depth): air ends at the water
  if ( rd.y < -1e-4 && uCamPos.y > uWaterY ) tScene = min( tScene, ( uWaterY - uCamPos.y ) / rd.y );
  float tMax = min( tScene, sky ? uSkyDist : uMaxDist );

  float j = fract( vfxIGN( gl_FragCoord.xy + 5.588238 * mod( uFrame, 64.0 ) ) );
  float j2 = fract( vfxIGN( gl_FragCoord.yx * 1.37 + 3.1 + 7.13 * mod( uFrame, 61.0 ) ) );

  // ---- sun / moon + mist ambient: quadratic step distribution (dense near the camera)
  vec3 S = vec3( 0.0 );
  float T = 1.0;                                   // extra transmittance of the drifting mist
  float cosS = dot( rd, uSunDir );
  vec3 sunL = uSunCol * mix( vfxHG( cosS, uSunPhase.y ), vfxHG( cosS, uSunPhase.x ), uSunPhase.z ) * uSunGain;
  int N = int( uSteps );
  float invN = 1.0 / uSteps;
  float tPrev = 0.0;
  for ( int i = 0; i < 128; i ++ ) {
    if ( i >= N ) break;
    float fb = float( i + 1 ) * invN;
    float tb = tMax * fb * fb;
    float ts = mix( tPrev, tb, j );
    float dt = tb - tPrev;
    tPrev = tb;
    vec3 p = uCamPos + rd * ts;
    float sF = vfxFogSigma( p );
    vec4 g = vfxGround( p );
    float ind = vfxIndoor( p );
    float sM = vfxMist( p, g, false, vfxEnclosure( p, g ) ) * ( 1.0 - ind );
    float Tf = exp( - vfxFogTau( rd, ts ) );
    // indoors the shadow map is trusted fully (uSunShadowI < 1 leaked a share of the beam into closed rooms)
    float sv = vfxSunVis( p, ind );
    vec3 Lin = ( sF + sM ) * sunL * ( sv * vfxSunTrans( p ) ) + sM * uAmbient;
    float Tseg = exp( - sM * dt );
    float integ = sM > 1e-5 ? ( 1.0 - Tseg ) / sM : dt;
    S += T * Tf * Lin * integ;
    T *= Tseg;
  }

  // ---- lamps: equi-angular sampling inside each lamp's range (Kulla & Fajardo)
  vec3 SL = vec3( 0.0 );
  int K = int( uLampSteps );
  float invK = 1.0 / uLampSteps;
  float tLampEnd = min( tScene, 400.0 );
  for ( int i = 0; i < MAX_LAMPS; i ++ ) {
    if ( i >= uLampCount ) break;
    vec4 lp = uLampPos[ i ];
    vec3 oc = lp.xyz - uCamPos;
    float t0 = dot( oc, rd );
    float h2 = max( dot( oc, oc ) - t0 * t0, 0.0 );
    float R = lp.w, R2 = R * R;
    if ( h2 >= R2 ) continue;
    float c = sqrt( R2 - h2 );
    float ta = max( t0 - c, 0.0 ), tb = min( t0 + c, tLampEnd );
    if ( tb <= ta ) continue;
    vec4 ext = uLampExt[ i ];
    float hh = sqrt( h2 + ext.x * ext.x );
    float thA = atan( ( ta - t0 ) / hh ), thB = atan( ( tb - t0 ) / hh );
    float tile = uLampCol[ i ].w;
    float room = ext.z;
    // forward-halo scale; a ray that ends on the lamp's own glowing shell gets no forward lobe: on the source's own disc
    // the forward-scattered light only replaces what the (unmodelled) extinction removed from the face, so the face is
    // seen unveiled and the halo starts at its rim (the narrow lobe has no net effect on the source itself)
    float kH = uLampHalo[ i ] * ( ext.w > 0.0 ? smoothstep( 0.85 * ext.w, 1.3 * ext.w, sqrt( h2 ) ) : 1.0 );
    float sum = 0.0;
    for ( int k = 0; k < 32; k ++ ) {
      if ( k >= K ) break;
      float u = ( float( k ) + fract( j2 + float( i ) * 0.618034 ) ) * invK;
      float th = mix( thA, thB, u );
      float t = t0 + hh * tan( th );
      vec3 p = uCamPos + rd * t;
      vec3 d = p - lp.xyz;
      float r2 = dot( d, d );
      float r = sqrt( r2 );
      float win = clamp( 1.0 - ( r2 * r2 ) / ( R2 * R2 ), 0.0, 1.0 ); win *= win;
      vec4 g = vfxGround( p );
      float sh = vfxShelter( p );
      float en = sh * ( 1.0 - g.a );
      float cs = dot( d / max( r, 1e-4 ), - rd );
      // drizzle only where it falls: none under roofs (a little wind-blown drift at the eaves), none in rooms
      float ind = vfxIndoor( p );
      float rainS = uRainSigma * ( 1.0 - uRainShelter * sh ) * ( 1.0 - en ) * ( 1.0 - ind );
      // extended source: the phase-weighted solid angle of the glowing shell cannot exceed 1, i.e. the phase is capped
      // at 1 / Omega(r) (Omega = solid angle of a sphere of radius rs seen from p). A point light would put the whole
      // forward peak (1/r^2 * HG(0) ~ 60/sr) onto the air right in front of the lantern face and veil it.
      float rs2 = max( ext.w * ext.w, 0.0036 );
      float om = 6.2831853 * ( 1.0 - sqrt( max( 1.0 - rs2 / max( r2, rs2 ), 0.0 ) ) );
      float pmax = ext.w < 0.0 ? 1e9 : 1.0 / max( om, 1e-6 );
      float sFM = vfxFogSigma( p ) + vfxMist( p, g, true, en ) * ( 1.0 - ind );
      float pB = ( 1.0 - uPhase.z ) * vfxHG( cs, uPhase.y ), pF = uPhase.z * vfxHG( cs, uPhase.x );
      float ph = sFM * min( pB, pmax ) + kH * ( sFM * min( pF, pmax ) + rainS * min( vfxHG( cs, uRainG ), pmax ) );
      vec2 jit = vec2( fract( u * 7.31 + j ), fract( u * 3.17 + j2 ) ) - 0.5;
      // extended emitter: occlusion seen from a random point of the glowing shell (radius ext.w), so occluders near a
      // lantern (the post it hangs from, fretwork) cast soft penumbrae instead of hard point-light cones
      vec3 eo = max( ext.w, 0.0 ) * ( vec3( fract( u * 13.37 + j * 7.11 ), fract( u * 5.71 + j2 * 3.31 ), fract( u * 9.13 + j * 2.71 + j2 ) ) * 2.0 - 1.0 );
      vec3 dvis = d - eo;
      float vis = vfxLampVis( tile, dvis, length( dvis ), R, jit );
      sum += ph * win * vis * exp( - vfxFogTau( rd, t ) ) * mix( room, 1.0, en );
    }
    // f/pdf = sigma*phase*I*win*vis*Tf * (thB-thA)/hh   (1/(h^2+(t-t0)^2) cancels with the pdf);
    // mist transmittance up to the lamp ~ T^(t0/tMax) (mean mist extinction along this ray)
    float Tl = pow( max( T, 1e-4 ), clamp( t0 / max( tMax, 1e-3 ), 0.0, 1.0 ) );
    vec3 Li = uLampCol[ i ].rgb * ( sum * invK * ( thB - thA ) / hh * Tl );
    // per-lamp soft knee: a halo never outshines the lamp's own face (the lamp intensity drives surfaces metres away;
    // the lantern face is authored much dimmer than a physically consistent emitter of that intensity would be)
    float mi = max( Li.r, max( Li.g, Li.b ) );
    if ( mi > 1e-6 ) Li *= ext.y * ( 1.0 - exp( - mi / ext.y ) ) / mi;
    SL += Li;
  }
  SL *= uLampGain;
  // soft knee: a lamp halo never turns into a flat white disc (bloom takes the core)
  float m = max( SL.r, max( SL.g, SL.b ) );
  if ( m > 1e-5 ) SL *= uLampCap * ( 1.0 - exp( - m / uLampCap ) ) / m;
  S += SL;

  gl_FragColor = vec4( S, T );
}`;

// ------------------------------------------------------------------ 3. temporal accumulation (half res)
export const TEMPORAL_FS = /* glsl */`
uniform sampler2D tCur, tHist, tDepthHalf, tDepthPrev;
uniform vec2 uHalfRes, uNearFar;
uniform mat4 uInvProj, uCamWorld, uPrevViewProj;
uniform vec3 uCamPos;
uniform float uAlpha, uGamma, uHistValid, uMaxDist, uSpatial, uFirefly;
void main() {
  ivec2 ip = ivec2( gl_FragCoord.xy );
  ivec2 mx = ivec2( uHalfRes ) - 1;
  vec4 cur = texelFetch( tCur, ip, 0 );
  float zc = texelFetch( tDepthHalf, ip, 0 ).r;
  float tol = 0.05 * zc + 0.05;
  vec4 m1 = vec4( 0.0 ), m2 = vec4( 0.0 ); float msum = 0.0;
  vec4 fsum = vec4( 0.0 ); float wsum = 0.0;
  for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    ivec2 q = clamp( ip + ivec2( x, y ), ivec2( 0 ), mx );
    vec4 s = texelFetch( tCur, q, 0 );
    // depth-aware 3x3 binomial prefilter (volumetric light is low frequency; edges stay crisp)
    float dz = ( texelFetch( tDepthHalf, q, 0 ).r - zc ) / tol;
    float wd = exp( - dz * dz );
    float w = ( x == 0 ? 2.0 : 1.0 ) * ( y == 0 ? 2.0 : 1.0 ) * wd;
    fsum += s * w; wsum += w;
    // neighbourhood moments of the SAME surface only: a foreground texel's history may not be clamped toward a
    // bright halo behind its silhouette (TAA jitter moves the half-res samples across edges every frame)
    m1 += s * wd; m2 += s * s * wd; msum += wd;
  }
  m1 /= msum; m2 /= msum;
  vec4 sd = sqrt( max( m2 - m1 * m1, 0.0 ) );
  // firefly clamp: a sample may not exceed 4x its (same-surface) neighbourhood mean (rgb only; alpha = transmittance)
  cur.rgb = min( cur.rgb, max( uFirefly * m1.rgb, vec3( 1e-5 ) ) );
  cur = mix( cur, fsum / wsum, uSpatial );
  if ( uHistValid < 0.5 ) { gl_FragColor = cur; return; }
  vec2 uv = gl_FragCoord.xy / uHalfRes;
  float viewZ = texelFetch( tDepthHalf, ip, 0 ).r;
  vec4 vv = uInvProj * vec4( uv * 2.0 - 1.0, 1.0, 1.0 );
  vec3 dv = normalize( vv.xyz / vv.w );
  float t = min( viewZ / max( - dv.z, 1e-4 ), uMaxDist );
  vec3 wp = uCamPos + normalize( mat3( uCamWorld ) * dv ) * t;
  vec4 pc = uPrevViewProj * vec4( wp, 1.0 );
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  if ( pc.w <= 0.0 || any( lessThan( puv, vec2( 0.0 ) ) ) || any( greaterThan( puv, vec2( 1.0 ) ) ) ) { gl_FragColor = cur; return; }
  vec4 hist = texture2D( tHist, puv );
  // disocclusion: the surface we reproject onto was not there last frame
  float pz = texture2D( tDepthPrev, puv ).r;
  float ez = min( pc.w, uNearFar.y );
  float rel = abs( pz - ez ) / max( ez, 1e-3 );
  // beyond the march range the reprojected point is capped: never treat far vs far as a disocclusion
  bool farBoth = zc > uMaxDist * 0.7 && pz > uMaxDist * 0.7;
  float a = uAlpha;
  if ( rel > 0.08 && ! farBoth ) a = max( a, 0.6 );
  vec4 lo = m1 - uGamma * sd, hi = m1 + uGamma * sd;
  hist = clamp( hist, lo, hi );
  gl_FragColor = mix( hist, cur, a );
}`;

// ------------------------------------------------------------------ 4. bilateral upsample + composite (full res)
export const COMPOSITE_FS = /* glsl */`
${LINEAR_DEPTH}
uniform sampler2D tDiffuse, tVol, tDepthHalf, tDepth, tShell, tOccDbg;
uniform vec2 uHalfRes;
uniform float uShell, uEdgeRel;
uniform float uDebug, uDebugOcc, uDebugTile; uniform vec3 uOccDbg;
varying vec2 vUv;
void main() {
  vec4 c = texture2D( tDiffuse, vUv );
  float d = texture2D( tDepth, vUv ).r;
  if ( uShell > 0.5 ) d = min( d, texture2D( tShell, vUv ).r );
  float z = d >= 0.9999999 ? uNearFar.y : vfxViewZ( d );
  vec2 hp = vUv * uHalfRes - 0.5;
  vec2 f = fract( hp );
  ivec2 i0 = ivec2( floor( hp ) );
  ivec2 mx = ivec2( uHalfRes ) - 1;
  vec4 acc = vec4( 0.0 ); float wsum = 0.0, tent = 0.0, esum = 0.0;
  vec4 best = vec4( 0.0, 0.0, 0.0, 1.0 ); float bestDz = 1e9;
  float tol = 0.035 * z + 0.02;
  for ( int y = -1; y <= 2; y ++ ) for ( int x = -1; x <= 2; x ++ ) {
    ivec2 q = clamp( i0 + ivec2( x, y ), ivec2( 0 ), mx );
    float zq = texelFetch( tDepthHalf, q, 0 ).r;
    vec4 vq = texelFetch( tVol, q, 0 );
    // separable tent over the 4x4 footprint (smooth, slightly wider than bilinear)
    float wx = max( 0.0, 1.0 - abs( float( x ) - f.x ) / 1.5 );
    float wy = max( 0.0, 1.0 - abs( float( y ) - f.y ) / 1.5 );
    float dz = abs( zq - z );
    float wd = exp( - ( dz * dz ) / ( tol * tol ) );
    float w = wx * wy * wd;
    acc += vq * w; wsum += w; tent += wx * wy; esum += w * dz;
    if ( dz < bestDz && wx * wy > 0.0 ) { bestDz = dz; best = vq; }
  }
  // joint-bilateral estimate, or the nearest-depth texel (min/max checkerboard: one of them is on this pixel's side
  // of the edge) when few texels match this surface or the matching ones still sit >~3% away in depth
  vec4 vol = wsum > 1e-4 ? acc / wsum : best;
  float zerr = wsum > 1e-4 ? esum / wsum / max( z, 1e-3 ) : 1.0;
  if ( uEdgeRel > 0.0 ) {
    float fb = max( 1.0 - smoothstep( 0.04, 0.2, wsum / max( tent, 1e-4 ) ), smoothstep( 0.5 * uEdgeRel, uEdgeRel, zerr ) );
    vol = mix( vol, best, fb );
  }
  if ( uDebug > 0.0 ) { gl_FragColor = vec4( vol.rgb * uDebug, 1.0 ); }
  else gl_FragColor = vec4( c.rgb * vol.a + vol.rgb, c.a );
  if ( uDebugOcc > 0.5 && uDebugTile < 0.0 && vUv.y < 0.375 ) { vec2 o = texture2D( tOccDbg, vec2( vUv.x, vUv.y / 0.375 ) ).rg; gl_FragColor = vec4( o.r, o.g * 0.5, 0.0, 1.0 ); }
  if ( uDebugOcc > 0.5 && uDebugTile >= 0.0 && vUv.x < 0.5625 ) {   // one tile, square, left of screen
    vec2 tc = vec2( mod( uDebugTile, uOccDbg.x ), floor( uDebugTile / uOccDbg.x ) );
    vec2 q = vec2( vUv.x / 0.5625, vUv.y );
    vec2 o = texture2D( tOccDbg, ( tc + q ) / uOccDbg.xy ).rg;
    gl_FragColor = vec4( o.r, o.g * 0.5, 0.0, 1.0 );
  }
  if ( uDebug > 0.0 || uDebugOcc > 0.5 ) return;
  gl_FragColor = vec4( c.rgb * vol.a + vol.rgb, c.a );
}`;
