// GLSL for the temporal feature (TAA + static accumulation supersampling). See ../temporal.js for the design.
//
// Colour spaces used in here:
//   linear   scene-referred HDR straight from the composer (before bloom / grade / exposure / AgX)
//   T        reversible tone-map  T(c) = c / (1 + max3(c))   (bounded [0,1); HDR edges and lamp
//            highlights stop dominating the filter, the clip box and bicubic history ringing)
//   YCoCg    of T, for the neighbourhood clip box (luma/chroma decorrelated -> tighter boxes)

export const FS_COMMON = /* glsl */`
float max3( vec3 c ) { return max( c.r, max( c.g, c.b ) ); }
vec3 toT( vec3 c ) { c = max( c, 0.0 ); return c / ( 1.0 + max3( c ) ); }
vec3 fromT( vec3 t ) { t = clamp( t, 0.0, 0.9995 ); return t / ( 1.0 - max3( t ) ); }
vec3 rgb2ycocg( vec3 c ) { return vec3( 0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b ); }
vec3 ycocg2rgb( vec3 c ) { return vec3( c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z ); }
`;

export const VS_QUAD = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }
`;

// Transient-layer decomposition shared by resolve + output. The layer target holds the fast animated
// particles (rain streaks, splashes, eave drips) and koi / floating leaves, rendered alone over the
// completed depth (prepass + motion pass): rgb = their composited (premultiplied) radiance, a = their coverage. So the beauty pixel is
//   cur = bg * (1 - a) + L.rgb       ->      bg = (cur - L.rgb) / (1 - a)
// Only bg is accumulated; the transient layer is re-composited on top every frame (sharp, ghost-free).
// If cur cannot contain the layer (something the prepass depth lacks was in front of it), fall back.
export const FS_LAYER = /* glsl */`
uniform sampler2D tLayer;
uniform float uLayerOn;
// returns bg (linear); o.x = layer coverage actually removed, o.y = observability of bg (0 = hidden),
// o.z = 1 when the layer light was taken out (the output must add it back - also for coverage-free additive FX)
vec3 decompose( vec3 cur, ivec2 q, out vec3 o ) {
  cur = max( cur, 0.0 );
  o = vec3( 0.0, 1.0, 0.0 );
  if ( uLayerOn < 0.5 ) return cur;
  vec4 L = texelFetch( tLayer, q, 0 );
  float a = clamp( L.a, 0.0, 1.0 );
  if ( a < 1e-4 && max3( L.rgb ) < 1e-6 ) return cur;
  vec3 d = cur - L.rgb;
  // consistency: the beauty must contain at least ~the layer's light (else the layer was occluded)
  if ( any( lessThan( d, -0.12 * L.rgb - 2e-5 ) ) ) return cur;
  o.x = a;
  o.y = 1.0 - smoothstep( 0.8, 0.96, a );
  o.z = 1.0;
  return max( d, 0.0 ) / max( 1.0 - a, 0.04 );
}
`;

// ------------------------------------------------------------------------------------------------
// RESOLVE: reconstruct the current background at the (unjittered) pixel centre, reproject + clip the
// history, blend. MRT: 0 = history (LINEAR bg radiance, a = accumulated sample count),
//                     1 = aux (linear depth, signed-change EMA, motion memory, 1).
export const FS_RESOLVE = /* glsl */`
precision highp float;
precision highp sampler2D;
uniform sampler2D tCurrent;
uniform sampler2D tDepth;
uniform sampler2D tHistory;
uniform sampler2D tHistAux;
uniform mat4 uReproj;          // current NDC (unjittered) -> previous clip (unjittered)
uniform vec4 uInvProjRow3;     // row 3 of the current inverse projection (homogeneous w of a view ray)
uniform vec2 uRes;
uniform float uW[ 9 ];         // reconstruction filter weights of the 3x3 jittered samples, still pixels (narrow)
uniform float uWM[ 9 ];        // ... moving pixels (wider: the short history must not wobble with the jitter)
uniform float uNear, uFar;
uniform float uHistValid, uStatic, uHasDepth;
uniform float uNStatic, uNMove, uNFast, uFastPx;
uniform float uGammaMove, uGammaStatic, uRelaxExt;
uniform float uNMotion, uMotionLo, uMotionHi, uMotionDecay, uGammaMotion, uMotionEma;
uniform mat4 uInvViewProj;     // unjittered, for world height of the prepass surface
uniform float uWaterY, uNWater; // pond surface (not in the prepass): rippled reflections need a short history
uniform sampler2D tMotion;     // wind-animated geometry: uv motion (cur - prev), previous linear depth, flag
uniform float uMotionOn;
uniform float uMvScale;        // debug: motion-vector scale (1)
uniform float uNObj;           // history cap for pixels whose OBJECT motion (vector minus camera motion) exceeds ~0.15 px
uniform float uObjRelax;       // 1 = slowly swaying objects keep the relaxed (static) clip box; 0 = none above ~0.1 px
uniform float uMoveRamp;       // motion (px / frame) over which the history cap goes from nStatic to nMove
uniform float uResampler;      // moving history resample: 1 = Lanczos-3 (sharp), 0 = 5-tap Catmull-Rom
uniform float uDering;         // Lanczos de-ring clamp: 1 = 4x4 inner footprint (default), 0 = 2x2 (softer), 2 = none
uniform float uNCap;           // global history cap (day/night transition: lighting changes every frame)
uniform float uBoxCur;         // 1 = the clip box is extended to contain the current filtered sample
uniform float uLinMove;        // moving pixels: 0 = T-space filter/resample/blend (old), 1 = linear filter + blend,
                               // 2 = + linear Lanczos resample, 3 = + luma-weighted blend (default: energy-preserving)
uniform float uDebug;
varying vec2 vUv;
layout( location = 0 ) out vec4 oHist;
layout( location = 1 ) out vec4 oAux;
${FS_COMMON}
${FS_LAYER}

float linDepth( float d ) { float z = d * 2.0 - 1.0; return 2.0 * uNear * uFar / ( uFar + uNear - z * ( uFar - uNear ) ); }

vec3 clipAABB( vec3 q, vec3 lo, vec3 hi, out float k ) {
  vec3 c = 0.5 * ( lo + hi ), e = 0.5 * ( hi - lo ) + 1e-5;
  vec3 v = q - c;
  vec3 a = abs( v / e );
  k = max( a.x, max( a.y, a.z ) );
  return k > 1.0 ? c + v / k : q;
}

vec3 gHistLin = vec3( 0.0 );   // linear-radiance resample of the same footprint (set by the resamplers)

// 5-tap bilinear-optimised Catmull-Rom (keeps the history sharp while it is resampled under motion), in T space
// (bounded: no ringing round lamps)
vec3 historyCatmullRom( vec2 uv ) {
  vec2 sp = uv * uRes;
  vec2 tp1 = floor( sp - 0.5 ) + 0.5;
  vec2 f = sp - tp1;
  vec2 w0 = f * ( -0.5 + f * ( 1.0 - 0.5 * f ) );
  vec2 w1 = 1.0 + f * f * ( -2.5 + 1.5 * f );
  vec2 w2 = f * ( 0.5 + f * ( 2.0 - 1.5 * f ) );
  vec2 w3 = f * f * ( -0.5 + 0.5 * f );
  vec2 w12 = w1 + w2;
  vec2 tp0 = ( tp1 - 1.0 ) / uRes, tp3 = ( tp1 + 2.0 ) / uRes, tp12 = ( tp1 + w2 / w12 ) / uRes;
  vec3 r = vec3( 0.0 ); float ws = 0.0, w;
  w = w12.x * w0.y;  r += toT( textureLod( tHistory, vec2( tp12.x, tp0.y ), 0.0 ).rgb ) * w; ws += w;
  w = w0.x * w12.y;  r += toT( textureLod( tHistory, vec2( tp0.x, tp12.y ), 0.0 ).rgb ) * w; ws += w;
  w = w12.x * w12.y; r += toT( textureLod( tHistory, vec2( tp12.x, tp12.y ), 0.0 ).rgb ) * w; ws += w;
  w = w3.x * w12.y;  r += toT( textureLod( tHistory, vec2( tp3.x, tp12.y ), 0.0 ).rgb ) * w; ws += w;
  w = w12.x * w3.y;  r += toT( textureLod( tHistory, vec2( tp12.x, tp3.y ), 0.0 ).rgb ) * w; ws += w;
  // de-ring: clamp to the 2x2 bilinear footprint, so the negative lobes cannot build up over frames of slow
  // motion (a resampled history must never hold a value its own texels do not contain)
  ivec2 q0 = clamp( ivec2( tp1 - 0.5 ), ivec2( 0 ), ivec2( uRes ) - 2 );
  vec3 a0 = toT( texelFetch( tHistory, q0, 0 ).rgb ), a1 = toT( texelFetch( tHistory, q0 + ivec2( 1, 0 ), 0 ).rgb );
  vec3 a2 = toT( texelFetch( tHistory, q0 + ivec2( 0, 1 ), 0 ).rgb ), a3 = toT( texelFetch( tHistory, q0 + ivec2( 1, 1 ), 0 ).rgb );
  vec3 res = clamp( r / ws, min( min( a0, a1 ), min( a2, a3 ) ), max( max( a0, a1 ), max( a2, a3 ) ) );
  gHistLin = fromT( res );
  return res;
}

// Lanczos-3 (6x6 taps) history resample, T space, de-ringed to its inner 4x4 texels (a resample can never exceed
// its own footprint -> no build-up; the 2x2 clamp also cut the peaks of lattice / tile edges every frame and
// cost ~15 % sharpness in pans, session 6). Repeated resampling under
// motion is a low-pass applied once per frame of history: Catmull-Rom keeps ~0.88 of a 4-px period and ~0.55 of a
// 2.7-px period at a half-texel offset, Lanczos-3 ~1.0 and ~0.76 -> far less cumulative softening of moving
// foliage / slow pans (its tiny >1 ripple is damped by the blend: stable for n < ~45).
float lanczos3( float x ) {
  x = abs( x );
  if ( x < 1e-4 ) return 1.0;
  if ( x >= 3.0 ) return 0.0;
  float px = 3.14159265 * x;
  return 3.0 * sin( px ) * sin( px / 3.0 ) / ( px * px );
}
vec3 historyLanczos( vec2 uv ) {
  vec2 sp = uv * uRes - 0.5;
  vec2 b = floor( sp ), f = sp - b;
  float wx[ 6 ], wy[ 6 ]; float sx = 0.0, sy = 0.0;
  for ( int k = 0; k < 6; k ++ ) {
    wx[ k ] = lanczos3( float( k - 2 ) - f.x ); sx += wx[ k ];
    wy[ k ] = lanczos3( float( k - 2 ) - f.y ); sy += wy[ k ];
  }
  ivec2 ib = ivec2( b ), lim = ivec2( uRes ) - 1;
  vec3 r = vec3( 0.0 ), lo2 = vec3( 1e9 ), hi2 = vec3( -1e9 ), lo4 = vec3( 1e9 ), hi4 = vec3( -1e9 );
  vec3 rl = vec3( 0.0 ), lo2L = vec3( 1e9 ), hi2L = vec3( -1e9 ), lo4L = vec3( 1e9 ), hi4L = vec3( -1e9 );
  for ( int j = 0; j < 6; j ++ ) {
    vec3 row = vec3( 0.0 ), rowL = vec3( 0.0 );
    int yy = clamp( ib.y + j - 2, 0, lim.y );
    for ( int i = 0; i < 6; i ++ ) {
      vec3 c = max( texelFetch( tHistory, ivec2( clamp( ib.x + i - 2, 0, lim.x ), yy ), 0 ).rgb, 0.0 );
      vec3 t = toT( c );
      row += wx[ i ] * t; rowL += wx[ i ] * c;
      if ( i >= 1 && i <= 4 && j >= 1 && j <= 4 ) { lo4 = min( lo4, t ); hi4 = max( hi4, t ); lo4L = min( lo4L, c ); hi4L = max( hi4L, c ); }
      if ( i >= 2 && i <= 3 && j >= 2 && j <= 3 ) { lo2 = min( lo2, t ); hi2 = max( hi2, t ); lo2L = min( lo2L, c ); hi2L = max( hi2L, c ); }
    }
    r += wy[ j ] * row; rl += wy[ j ] * rowL;
  }
  r /= sx * sy; rl /= sx * sy;
  if ( uDering > 1.5 ) { gHistLin = max( rl, 0.0 ); return clamp( r, 0.0, 0.9995 ); }
  gHistLin = uDering > 0.5 ? clamp( rl, lo4L, hi4L ) : clamp( rl, lo2L, hi2L );
  return uDering > 0.5 ? clamp( r, lo4, hi4 ) : clamp( r, lo2, hi2 );
}

void main() {
  ivec2 p = ivec2( gl_FragCoord.xy );
  ivec2 lim = ivec2( uRes ) - 1;

  // ---- current 3x3: background decomposition, filter, moments, min/max, closest depth
  vec3 m1 = vec3( 0.0 ), m2 = vec3( 0.0 ), mn = vec3( 1e9 ), mx = vec3( -1e9 );
  vec3 sumT = vec3( 0.0 ), sumTM = vec3( 0.0 ), sumL = vec3( 0.0 ), sumLM = vec3( 0.0 ); float sumW = 0.0, sumWM = 0.0, sumV = 0.0;
  float dClose = 1.0;
  ivec2 qClose = p;
  vec3 oc = vec3( 0.0, 1.0, 0.0 );
  vec3 tCenter = vec3( 0.0 ), bCenter = vec3( 0.0 );
  float tMaxN = 0.0;              // brightest channel of the observable 3x3, T space (HDR guard below)
  for ( int j = -1; j <= 1; j ++ ) {
    for ( int i = -1; i <= 1; i ++ ) {
      ivec2 q = clamp( p + ivec2( i, j ), ivec2( 0 ), lim );
      vec3 o;
      vec3 b = decompose( texelFetch( tCurrent, q, 0 ).rgb, q, o );
      vec3 t = toT( b );
      float w = uW[ ( j + 1 ) * 3 + ( i + 1 ) ] * o.y, wm = uWM[ ( j + 1 ) * 3 + ( i + 1 ) ] * o.y;
      sumT += t * w; sumW += w; sumTM += t * wm; sumWM += wm; sumL += b * w; sumLM += b * wm;
      if ( o.y > 0.5 ) {
        vec3 y = rgb2ycocg( t );
        m1 += y; m2 += y * y; mn = min( mn, y ); mx = max( mx, y ); sumV += 1.0;
        tMaxN = max( tMaxN, max3( t ) );
      }
      if ( i == 0 && j == 0 ) { oc = o; tCenter = t; bCenter = b; }
      float d = texelFetch( tDepth, q, 0 ).x;
      if ( d < dClose ) { dClose = d; qClose = q; }
    }
  }
  float dCenter = texelFetch( tDepth, p, 0 ).x;
  float linC = linDepth( dCenter );

  // nothing observable around (dense transient layer): keep the history, it is all we know
  if ( sumV < 0.5 ) {
    vec4 h = texelFetch( tHistory, p, 0 );
    oHist = uHistValid > 0.5 ? h : vec4( bCenter, 0.0 );
    oAux = vec4( linC, 0.0, 0.0, 0.0 );
    return;
  }
  vec3 mu = m1 / sumV;
  vec3 sig = sqrt( max( m2 / sumV - mu * mu, 0.0 ) );

  // ---- reprojection (camera motion; the world is assumed static)
  vec2 uv = ( vec2( p ) + 0.5 ) / uRes;
  float dRep = uHasDepth > 0.5 ? dClose : 0.5;
  vec4 ndc = vec4( uv * 2.0 - 1.0, dRep * 2.0 - 1.0, 1.0 );
  vec4 pc = uReproj * ndc;
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  float hw = dot( uInvProjRow3, ndc );
  float expPrev = pc.w / hw;                       // expected linear depth in the previous camera
  // swaying vegetation: per-pixel motion vector of the closest surface in the 3x3 (dilated, like the depth)
  vec4 mv = uMotionOn > 0.5 ? texelFetch( tMotion, qClose, 0 ) : vec4( 0.0 );
  bool objMv = mv.a > 0.5;
  vec2 puvCam = puv;               // where the camera alone would have moved this point
  if ( objMv ) { puv = uv - mv.xy * uMvScale; expPrev = mv.z; }
  vec2 motionPx = ( puv - uv ) * uRes;
  float motion = length( motionPx );
  // the object's own motion (wind sway, a swinging lantern): its vectors are less exact than the camera's
  // (vertex twins vs. shading, shadows that move with it, foliage self-occlusion) -> short history, tight clip
  float objMotion = objMv ? length( ( puv - puvCam ) * uRes ) : 0.0;
  // per pixel: a still camera can still see moving leaves
  bool still = uStatic > 0.5 && ( ! objMv || motion < 0.01 );
  vec3 cT = still ? ( sumW > 1e-6 ? sumT / sumW : tCenter ) : ( sumWM > 1e-6 ? sumTM / sumWM : tCenter );

  float n = 0.0;
  vec3 hT = cT, hLin = vec3( 0.0 );
  float ePrev = 0.0, mPrev = 0.0;
  bool onScreen = all( greaterThanEqual( puv, vec2( 0.0 ) ) ) && all( lessThanEqual( puv, vec2( 1.0 ) ) );
  if ( uHistValid > 0.5 && onScreen ) {
    ivec2 pq = clamp( ivec2( puv * uRes ), ivec2( 0 ), lim );
    n = texelFetch( tHistory, pq, 0 ).a;
    vec4 ax = texelFetch( tHistAux, pq, 0 );
    ePrev = ax.g; mPrev = ax.b;
    if ( still ) { hLin = texelFetch( tHistory, p, 0 ).rgb; hT = toT( hLin ); }
    else {
      hT = uResampler > 0.5 ? historyLanczos( puv ) : historyCatmullRom( puv );
      // energy-preserving: the clip below tests (and, unclipped, keeps) the LINEAR resample
      if ( uLinMove > 1.5 ) hT = toT( gHistLin );
    }
    // disocclusion (moving camera only: a still camera reveals nothing, and the jittered depth of
    // sub-pixel bars would otherwise read as disocclusion): the expected depth must fall inside the
    // previous depth range around the reprojected point.
    if ( uHasDepth > 0.5 && ! still ) {
      float pmin = 1e20, pmax = 0.0;
      for ( int j = -1; j <= 1; j ++ ) {
        for ( int i = -1; i <= 1; i ++ ) {
          float pd = texelFetch( tHistAux, clamp( pq + ivec2( i, j ), ivec2( 0 ), lim ), 0 ).r;
          pmin = min( pmin, pd ); pmax = max( pmax, pd );
        }
      }
      float tol = ( objMv ? 0.02 : 0.012 ) + 0.004 * motion;
      if ( expPrev < pmin * ( 1.0 - tol ) || expPrev > pmax * ( 1.0 + tol ) ) { n = 0.0; ePrev = 0.0; mPrev = 1.0; }
    }
    // no prepass depth (ao=0): a moving camera cannot be reprojected reliably -> restart
    if ( uHasDepth < 0.5 && ! still ) n = 0.0;
  }

  // ---- coherent-change detector, for what motion vectors cannot predict (flickering light, smoke, residual
  // sway of geometry without a twin). The jitter makes cT - hT a zero-mean residual that is independent from
  // frame to frame on static content; real motion / lighting change is temporally coherent. An EMA of
  // the signed luma difference separates the two; the motion memory m then tightens the clip and
  // shortens the history only where something actually moves.
  float dY = rgb2ycocg( cT ).x - rgb2ycocg( hT ).x;
  float e = n > 0.5 ? mix( dY, ePrev, uMotionEma ) : 0.0;
  float sY = sig.x + 0.03 * mu.x + 0.002;
  float detect = smoothstep( uMotionLo, uMotionHi, abs( e ) / sY );
  float m = max( mPrev * uMotionDecay, detect );

  // ---- neighbourhood clip (YCoCg of T). A confident, static history gets a wider box so sub-pixel
  // features (lattice bars, rafters, distant leaves) keep their converged coverage instead of flickering.
  // the pond: the prepass hides the water surface, so a prepass point below the water plane means the
  // pixel shows water (rain rings + wind ripples distort the reflection every frame -> keep it lively)
  vec4 wp = uInvViewProj * vec4( uv * 2.0 - 1.0, dCenter * 2.0 - 1.0, 1.0 );
  bool water = uHasDepth > 0.5 && wp.y / wp.w < uWaterY - 0.03;
  // slow sway with exact motion vectors (sub-0.5 px / frame on a still camera) keeps most of the relaxation
  float calm = uStatic > 0.5 ? 1.0 - smoothstep( 0.05, 0.5, motion ) : 0.0;
  if ( objMv ) calm *= mix( 1.0 - smoothstep( 0.01, 0.1, objMotion ), 1.0, uObjRelax );
  float relax = water ? 0.0 : calm * smoothstep( 3.0, 20.0, n ) * ( 1.0 - m );
  float g = mix( mix( uGammaMove, uGammaStatic, relax ), uGammaMotion, m );
  vec3 lo = max( mn, mu - g * sig ), hi = min( mx, mu + g * sig );
  // relaxed box: proportional + small absolute margin (pixels next to an edge see the far side enter and
  // leave their 3x3 with the jitter; a converged history must not be clipped by that)
  vec3 ext = ( mx - mn ) * uRelaxExt + ( 0.004 + 0.025 * mu.x );
  lo = mix( lo, mn - ext, relax ); hi = mix( hi, mx + ext, relax );
  // the box always contains the current (filtered) sample: a variance box centred on the 3x3 mean excludes the
  // peak of a small bright feature (a 2-3 px candle flame: mu + 1.15 sigma ~ T 0.7 = linear 2.3 vs a flame of
  // 12) -> its history was clipped far below the current value every moving frame and the bloom halo breathed
  if ( uBoxCur > 0.5 ) { vec3 yC = rgb2ycocg( cT ); lo = min( lo, yC ); hi = max( hi, yC ); }
  float k;
  vec3 hY = clipAABB( rgb2ycocg( hT ), lo, hi, k );
  // HDR guard. T compresses highlights: near T = 1 a fixed margin of the (relaxed) box, or the overshoot of the
  // Catmull-Rom resample, is an unbounded factor in linear radiance (a candle flame of ~12 drifted to the 1999
  // ceiling in a few frames and bloomed). Cap the history's brightest channel at the neighbourhood's brightest
  // T plus a quarter of its headroom (<= +33 % in linear radiance), keeping the hue.
  vec3 hC = clamp( ycocg2rgb( hY ), 0.0, 0.9995 );
  float capT = tMaxN + 0.25 * ( 1.0 - tMaxN );
  float hM = max3( hC );
  bool capped = hM > capT;
  if ( capped ) { hC *= capT / hM; k = max( k, 1.0001 ); }
  // strongly clipped history is stale: let it re-converge faster (confident static pixels only react
  // to significant clips, so jitter-induced grazing clips do not keep resetting edge convergence)
  float kk = mix( k, 1.0 + max( k - 1.5, 0.0 ), relax );
  if ( kk > 1.0 ) n = min( n, n / ( kk * kk ) + 1.0 );

  float nmax = mix( mix( uNStatic, uNMove, smoothstep( 0.0, uMoveRamp, motion ) ), uNFast, smoothstep( 1.5, uFastPx, motion ) );
  nmax = mix( nmax, min( nmax, uNMotion ), m );
  if ( objMv ) nmax = mix( nmax, min( nmax, uNObj ), smoothstep( 0.02, 0.15, objMotion ) );
  if ( water ) nmax = min( nmax, uNWater );
  nmax = min( nmax, uNCap );
  n = min( n, nmax );
  float alpha = 1.0 / ( n + 1.0 );
  // Blend. Still pixels (exact history texel, the jitter cycle IS the supersampling): in LINEAR radiance, so
  // the result converges to the true box-filtered pixel (a thin HDR highlight - lantern rim, flame, a glint -
  // keeps its energy; averaging tone-mapped values would dim it). Moving pixels: linear too, luma-weighted
  // (below); taalin=0 restores the old T-space blend.
  vec3 outL;
  if ( still && n > 0.5 ) {
    vec3 hL = k > 1.0 ? fromT( hC ) : hLin;
    vec3 cL = sumW > 1e-6 ? sumL / sumW : bCenter;
    outL = mix( hL, cL, alpha );
  } else if ( uLinMove > 0.5 ) {
    // moving: blend in LINEAR radiance (T-space filtering / resampling / blending is a tone-mapped average:
    // a 1-2 px candle flame lost ~35 % of its energy above 1 while the camera moved -> the bloom halo breathed).
    // Sparkle safety: luma-weighted blend (Karis) - a steady highlight (h ~ c) keeps its value exactly, a
    // one-frame sparkle (c >> h) enters with weight ~ alpha / (1 + c).
    vec3 hL = ( k > 1.0 || uLinMove < 1.5 ) ? fromT( hC ) : gHistLin;
    vec3 cL = still ? ( sumW > 1e-6 ? sumL / sumW : bCenter ) : ( sumWM > 1e-6 ? sumLM / sumWM : bCenter );
    if ( uLinMove > 2.5 ) {
      float wh = ( 1.0 - alpha ) / ( 1.0 + max3( hL ) ), wc = alpha / ( 1.0 + max3( cL ) );
      outL = ( hL * wh + cL * wc ) / ( wh + wc );
    } else outL = mix( hL, cL, alpha );
  } else {
    outL = fromT( mix( hC, cT, alpha ) );
  }
  float nNew = min( n + 1.0, nmax );
  // background hidden under the transient layer at this pixel: don't let it drift
  if ( oc.y < 0.5 ) nNew = n;

  oHist = vec4( outL, nNew );
  oAux = vec4( linC, e, m, motion );
}
`;

// ------------------------------------------------------------------------------------------------
// OUTPUT: contrast-adaptive sharpening of the resolved background (T space, bounded -> no halos round
// lamps), back to linear, re-composite the transient layer, write into the composer chain.
export const FS_OUTPUT = /* glsl */`
precision highp float;
precision highp sampler2D;
uniform sampler2D tCurrent;
uniform sampler2D tHist;
uniform sampler2D tAux;
uniform vec2 uRes;
uniform float uSharp;          // 0..1 CAS amount (still pixels)
uniform float uSharpM;         // ... for pixels moving > ~6 px / frame (history resampling softens)
uniform vec2 uSharpRamp;       // motion (px / frame) range over which uSharp -> uSharpM
uniform float uSharpOver;      // CAS overshoot past the cross min / max: absolute cap in T (< 0: old bound only)
uniform float uDebug;
uniform float uNStatic;
uniform float uExposure;
uniform sampler2D tMotionDbg;
varying vec2 vUv;
layout( location = 0 ) out vec4 oColor;
${FS_COMMON}
${FS_LAYER}
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy );
  ivec2 lim = ivec2( uRes ) - 1;
  vec4 e4 = texelFetch( tHist, p, 0 );
  vec3 eL = e4.rgb;
  vec3 e = toT( eL );
  vec3 b = toT( texelFetch( tHist, clamp( p + ivec2( 0, 1 ), ivec2( 0 ), lim ), 0 ).rgb );
  vec3 d = toT( texelFetch( tHist, clamp( p + ivec2( -1, 0 ), ivec2( 0 ), lim ), 0 ).rgb );
  vec3 f = toT( texelFetch( tHist, clamp( p + ivec2( 1, 0 ), ivec2( 0 ), lim ), 0 ).rgb );
  vec3 h = toT( texelFetch( tHist, clamp( p + ivec2( 0, -1 ), ivec2( 0 ), lim ), 0 ).rgb );
  vec3 s = e;
  bool sharpened = false;
  float sharp = mix( uSharp, uSharpM, smoothstep( uSharpRamp.x, uSharpRamp.y, texelFetch( tAux, p, 0 ).a ) );
  if ( sharp > 0.0 && uDebug < 0.5 ) {
    // AMD FidelityFX CAS (cross variant), per channel
    vec3 mnc = min( min( min( d, e ), min( f, b ) ), h );
    vec3 mxc = max( max( max( d, e ), max( f, b ) ), h );
    vec3 amp = sqrt( clamp( min( mnc, 1.0 - mxc ) / max( mxc, 1e-5 ), 0.0, 1.0 ) );
    // HDR peaks are not sharpened: in T space CAS lifts a local maximum and darkens its neighbours, which in linear
    // radiance ADDS energy to a small light source (+13-15 % on a candle flame -> stronger bloom on a still camera
    // than in motion). Scene-linear radiance is < 1 almost everywhere (p99.9 ~ 0.4-0.9 day / dusk / night); only
    // flames, lamps and glints exceed it, and bloom covers those anyway.
    amp *= 1.0 - smoothstep( 0.5, 0.7, max3( mxc ) );
    vec3 w = amp * ( -1.0 / mix( 8.0, 5.0, clamp( sharp, 0.0, 1.0 ) ) );
    s = clamp( ( ( b + d + f + h ) * w + e ) / ( 1.0 + 4.0 * w ), 0.0, 0.9995 );
    // bounded overshoot: sharpening may steepen a ramp but not ring past the local cross extremes (session 7: the
    // old bound, 12 % of the T headroom above the max, let the sky next to dark branches overshoot by +30 % in
    // linear = a bright rim; in T a step above the max near 1 is also a huge step in linear radiance - a candle
    // flame of ~11 was lifted to 25-45 before bloom). uSharpOver = absolute cap of the overshoot in T (texture-level
    // detail overshoots far less than that, so fine detail keeps the full CAS response; only high-contrast edges
    // are limited); < 0 = the old bound alone.
    s = min( s, mxc + 0.12 * ( 1.0 - mxc ) );
    if ( uSharpOver >= 0.0 ) s = clamp( s, mnc - uSharpOver, mxc + uSharpOver );
    sharpened = true;
  }
  vec4 cur = texelFetch( tCurrent, p, 0 );
  vec3 col;
  if ( uDebug > 0.5 ) {
    // 1: accumulated samples (black 0 -> red -> yellow -> white = full), 2: transient layer coverage,
    // 3: coherent-change memory, 4: motion vectors (red = |motion| px / 2, green = vector present)
    float k = e4.a / uNStatic;
    col = uDebug < 1.5 ? vec3( smoothstep( 0.0, 0.34, k ), smoothstep( 0.33, 0.67, k ), smoothstep( 0.66, 1.0, k ) )
        : uDebug < 2.5 ? texelFetch( tLayer, p, 0 ).aaa
        : uDebug < 3.5 ? vec3( texelFetch( tAux, p, 0 ).b, 0.15, 0.0 )
        : vec3( min( 1.0, length( texelFetch( tMotionDbg, p, 0 ).xy * uRes ) * 0.5 ), texelFetch( tMotionDbg, p, 0 ).a * 0.35, 0.0 );
    oColor = vec4( col * 0.6 / max( uExposure, 0.1 ), 1.0 ); return;   // below bloom threshold, exposure-neutral
  }
  col = sharpened ? fromT( s ) : eL;
  if ( uLayerOn > 0.5 ) {
    vec3 o;
    decompose( cur.rgb, p, o );
    vec4 L = texelFetch( tLayer, p, 0 );
    // o.z == 0 when the layer is absent or failed the consistency test
    col = o.z > 0.5 ? col * ( 1.0 - o.x ) + L.rgb : col;
    col = mix( col, max( cur.rgb, 0.0 ), smoothstep( 0.82, 0.97, o.x ) );
  }
  oColor = vec4( col, cur.a );
}
`;

// Copy the prepass depth into the transient layer target's (MSAA) depth buffer, so the layer FX are
// occluded exactly like in the beauty pass.
export const FS_DEPTHFILL = /* glsl */`
precision highp float;
uniform sampler2D tDepth;
varying vec2 vUv;
layout( location = 0 ) out vec4 oColor;
void main() {
  gl_FragDepth = texelFetch( tDepth, ivec2( gl_FragCoord.xy ), 0 ).x;
  oColor = vec4( 0.0 );
}
`;
