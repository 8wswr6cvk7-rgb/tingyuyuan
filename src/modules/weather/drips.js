// Eave drips 檐溜: for every registered eave line, one emitter per drip-tile channel (~0.23 m).
// Each emitter runs a deterministic, irregular cycle evaluated entirely on the GPU from a global
// "drip clock" τ (advanced in JS at 0.35+0.65*rain so drips slow but continue in 雨歇):
//   bead swells at the tile lip (refractive glint) -> detaches -> falls with gravity (elongated,
//   motion-blurred) -> crown splash + ring where it lands (rain-occlusion height below).
// Roles per emitter (instances): 0 bead, 1..M drop of cycle k mod M (incl. crown), M+1 / M+2 ring (k mod 2).
// r5: M (2..8) is chosen per emitter from its fastest period, so a fast eave channel in heavy rain keeps
// 3-5 drops in flight; rings exist only where they show (flat landings, pond without the water module).
// Pond landings additionally call ctx.water.addRipple(x, z, s) from a small JS mirror of the cycle.
// r5 (audit art#10 / detail#17): the drip clock also scales with the rain rate (a 瓦沟 drains ~1.2 m² of roof:
// 1 mm/h already feeds ~4 drops/s), each drop trails 1-2 satellite droplets (the broken neck thread), drops are
// drawn at their true size once resolved, lamp glints are traced along the streak (x uLampGainD like the rain),
// and splash crowns are about twice as large and live longer.
import * as THREE from 'three';
// r6 (a5-art#1 / detail#1 / arch#6 / reqs#4: day drips = opaque white pills, tree drips = white rods): one clear-water
// lens model (common.js WATER_GLSL) for beads, falling drops, crowns. A drop mostly transmits the background (low
// absorbing alpha), shows the refracted mean of its surroundings, a thin Fresnel rim (resolved drops only) and a
// highlight line traced along the fall (sky by day, capped at ~1.3x the sky; warm lamp / lit-lattice light at night,
// display-referred cap so it stays lamp-coloured). Output = premultiplied light written as straight colour (rgb / a)
// so additive glints and the low absorption share one NormalBlending draw (fog stays correct). Falling drops lean
// along their velocity (wind drift with a 0.9 s relaxation), are drawn at their true 3.6-5 mm thickness (<= 3 px
// in focus), streak = the path covered during the shutter (drag fall), tapered tail, highlight flashes along it. The
// video's 实时 sub-frames: the drip clock is held at shutter close (common.js videoSub) so the N sub-frames draw one
// streak, not N stacked rods. Hanging beads = 4.4-6.2 mm pendant meniscus lenses. Leaf / tree drops 2.6-3.7 mm.
// Rings on paving = dark trough + faint crest (no bright decal).
import { HASH_GLSL, LIGHT_GLSL, OCC_GLSL, WATER_GLSL, WATER_FS_GLSL, CAP_GLSL, quadGeometry, particleMaterial, tagParticles, hk } from './common.js';

const SKIP = 0.15;         // probability a cycle produces no drop (irregular intervals)
const G = 9.81;
const T_SPLASH = 0.42;    // crown life (s)  (r5: 0.3 -> 0.42)
const T_RING = 0.85;       // ring life (s)
const MAX_DROP_ROLES = 8;
// r5: drip rate vs rain. τ advances at (0.35 + 0.65 rain) x rainRateK(rain): ~1.2 / ~2.3 / ~2.5 at rain 0.3 / 0.8 / 1
// -> a hall 瓦沟 (base 0.42 s) drips ~3 /s at rain 0.55 and ~4.8 /s at rain 0.8 (fall 0.76 s: 3-4 drops in flight)
export function rainRateK(rain) {
  const s = Math.min(1, Math.max(0, (rain - 0.1) / 0.9));
  return 1 + 1.5 * s * s * (3 - 2 * s);
}
const SPEED_MAX = 1 * rainRateK(1);

// r6: the fall with air drag (terminal velocity of a drop of radius r, Gunn-Kinzer fit: D 2.6 / 3.6 / 5 mm ->
// 7.5 / 8.5 / 9.1 m/s); horizontal velocity relaxes to the wind with tau = vt / g (~0.9 s). JS mirror of the VS.
const R_BEAD = 0.0026;     // r6: hanging bead radius at detachment x size scale (4.4-6.2 mm wide meniscus)
const R_DROP = 0.0021;     // r6: falling drop radius x size scale (3.6-5 mm eave drops, 2.6-3.7 mm leaf / tree drops)
const vTerm = (r) => 9.65 - 10.3 * Math.exp(-1200 * r);
export function fallTime(H, r) { const vt = vTerm(r); return (vt / G) * Math.acosh(Math.exp(Math.max(H, 0.05) * G / (vt * vt))); }
const dropR = (e) => R_DROP * e.sc * (e.leaf ? 0.75 : 1);

const VS = /* glsl */`
${HASH_GLSL}
${LIGHT_GLSL}
${OCC_GLSL}
${WATER_GLSL}
attribute vec4 aEmit;    // attach point xyz, landing y
attribute vec4 aParm;    // seed, period T (tau units), phase, size scale (negative = lands in pond)
attribute vec2 aRole;    // r5: role, M (drop roles of this emitter)
uniform float uTau, uSpeed, uSkip, uShutter, uPixelAngle, uPondRing, uGroundRing, uAlpha, uDropMax;
uniform float uLampGainD, uCrown, uSat, uDropCover, uRingK, uLensA;
uniform vec2 uDry;        // r3b 雨歇: share of silent channels (x eaves, y leaf tips / rock lips), 0 while it rains
uniform vec3 uWindVel;    // r6: horizontal air drift (m/s): falling drops lean along their velocity
varying vec2 vQ;          // sprite coords (metres for crown/ring/falling drop, unit for the bead)
varying vec4 vInfo;       // mode, age, seed01, size
varying vec3 vCol, vSpec, vGlint;
varying vec3 vRight;
varying float vA, vPix;
varying vec4 vDrop;       // falling drop: drawn radius, streak length, physical radius, defocus 0..1 (bead: drawn radius)
varying vec4 vSat;        // r5 satellites: gap 1, radius 1, gap 2, radius 2 (m; radius 0 = none)
varying vec2 vOsc;        // r6: highlight flashes of the oscillating drop along its streak (count, phase)
#include <fog_pars_vertex>
const float G = 9.81;
float tDet( uint s, int k, float T, float ph ) { return ( float( k ) + 0.15 + 0.7 * hk( s, k, 1u ) - ph ) * T; }
bool act( uint s, int k ) { return hk( s, k, 2u ) >= uSkip; }
// r3b: after the rain stops the channels fall silent one by one (leaf tips and rock lips last longest)
bool alive( uint s, bool slow ) { return hk( s, 0, 9u ) >= ( slow ? uDry.y : uDry.x ); }
void hide() { gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 ); vA = 0.0; }
// r6: fall with air drag (vt = terminal velocity): distance fallen after t
float fallY( float t, float vt ) { return vt * vt / G * log( cosh( G * t / vt ) ); }
void main() {
  uint seed = uint( aParm.x + 0.5 );
  float T = aParm.y, sc = abs( aParm.w );
  // aParm.z = phase + 2 (leaf estimate: bead hidden) + 4 (lands on a flat, puddled surface)
  // r3b: + 8 = point source (leaf tip / rock lip registered by a module): dries out last
  bool ptSrc = aParm.z >= 8.0;
  float pz8 = aParm.z - ( ptSrc ? 8.0 : 0.0 );
  bool onFlat = pz8 >= 4.0;
  float pz = pz8 - ( onFlat ? 4.0 : 0.0 );
  bool leaf = pz >= 2.0;
  float ph = pz - ( leaf ? 2.0 : 0.0 );
  bool pond = aParm.w < 0.0;
  vec3 P0 = aEmit.xyz; float landY = aEmit.w;
  bool live = alive( seed, leaf || ptSrc );
  float H = max( P0.y - landY, 0.05 );
  // r6: true drop sizes (eave 3.6-5 mm, leaf / tree 2.6-3.7 mm) and a drag fall (JS mirror: fallTime)
  float rD = ${R_DROP} * sc * ( leaf ? 0.75 : 1.0 );
  float vt = 9.65 - 10.3 * exp( - 1200.0 * rD ), tauW = vt / G;
  float tFall = tauW * acosh( exp( H / ( vt * tauW ) ) );
  vec2 Uw = uWindVel.xz * 0.85;
  vec2 offF = Uw * ( tFall - tauW * ( 1.0 - exp( - tFall / tauW ) ) );   // wind drift at landing
  float c = uTau / T + ph;
  int n = int( floor( c ) );
  int role = int( aRole.x + 0.5 );
  int MD = int( aRole.y + 0.5 );

  vec3 center = P0; float mode = 0.0; float age = 0.0; float sz = 0.0; float alpha = 1.0;
  vec3 up = vec3( 0.0, 1.0, 0.0 );
  vec3 axisUp = up;
  float stretch = 1.0;
  float Ls = 0.0, g1 = 0.0, r1 = 0.0, g2 = 0.0, r2 = 0.0;
  int kk = n;
  if ( role == 0 ) {
    // ---------- bead hanging at the lip: a 4-6 mm pendant meniscus that swells, necks and lets go
    if ( leaf ) { hide(); return; }   // leaf tips are hidden in the foliage
    float tPrev = -1e9, tNext = 1e9;
    for ( int j = -3; j <= 3; j ++ ) {
      int k = n + j;
      if ( ! act( seed, k ) ) continue;
      float td = tDet( seed, k, T, ph );
      if ( td <= uTau ) tPrev = max( tPrev, td ); else tNext = min( tNext, td );
    }
    float s = clamp( ( uTau - tPrev ) / max( tNext - tPrev, 1e-3 ), 0.0, 1.0 );
    float r = ${R_BEAD} * sc * ( 0.42 + 0.58 * sqrt( s ) );
    stretch = 1.0 + 0.45 * smoothstep( 0.8, 1.0, s );
    center = P0 - vec3( 0.0, r * stretch, 0.0 );
    sz = r; mode = 0.0; age = s;
    kk = n;
  } else {
    // drops cycle through M roles (k mod M, M per emitter: r5) so fast channels never cut a falling drop
    // short; rings use 2 roles (k mod 2)
    bool isDrop = role <= MD;
    int M = isDrop ? MD : 3;
    int r0 = isDrop ? role - 1 : role - MD - 1;
    // r5: a ring role follows the cycles by their LANDING time (tau shifted back by the fall)
    float tauR = isDrop ? uTau : uTau - tFall * max( uSpeed, 0.05 );
    int nR = isDrop ? n : int( floor( tauR / T + ph ) );
    int k = nR - ( ( nR - r0 ) % M );
    float td = tDet( seed, k, T, ph );
    if ( td > tauR ) { k -= M; td = tDet( seed, k, T, ph ); }
    kk = k;
    float el = ( uTau - td ) / max( uSpeed, 0.05 );
    if ( ! live || ! act( seed, k ) || el < 0.0 ) { hide(); return; }
    if ( isDrop ) {
      if ( el < tFall ) {
        // ---------- falling drop (r6): drag fall, leaning along its velocity (wind relaxation tau = vt / g)
        float x = G * el / vt;
        float v = vt * tanh( x ), y = fallY( el, vt );
        float ex = exp( - el / tauW );
        vec2 uxz = Uw * ( 1.0 - ex ), dxz = Uw * ( el - tauW * ( 1.0 - ex ) );
        center = P0 + vec3( dxz.x, - ( ${R_BEAD} * sc * 1.3 + y ), dxz.y );
        vec3 vel = vec3( uxz.x, - v, uxz.y );
        float spd = length( vel );
        axisUp = spd > 1e-3 ? - vel / spd : up;
        float slant = spd / max( v, 1e-3 );
        mode = 1.0; sz = rD; age = v;
        // the streak is exactly the path covered while the shutter was open (shorter right after detaching)
        Ls = ( y - fallY( max( el - uShutter, 0.0 ), vt ) ) * slant;
        // r5: the neck thread breaks 10-25 ms after the drop detaches into 1-2 satellite droplets that follow it
        if ( uSat > 0.0 ) {
          float d1 = 0.010 + 0.015 * hk( seed, k, 21u ), e1 = el - d1;
          if ( e1 > 0.0 ) { g1 = ( y - fallY( e1, vt ) ) * slant; r1 = sz * ( 0.3 + 0.14 * hk( seed, k, 22u ) ) * uSat; }
          float d2 = d1 + 0.006 + 0.01 * hk( seed, k, 24u ), e2 = el - d2;
          if ( e2 > 0.0 && hk( seed, k, 23u ) < 0.55 ) { g2 = ( y - fallY( e2, vt ) ) * slant; r2 = r1 * 0.6; }
        }
      } else if ( el < tFall + ${T_SPLASH.toFixed(3)} ) {
        center = vec3( P0.x + offF.x, landY, P0.z + offF.y );
        mode = 2.0; age = el - tFall; sz = sc * ( pond ? 0.6 : uCrown );
      } else { hide(); return; }
    } else {
      if ( el >= tFall && el < tFall + ${T_RING.toFixed(3)} ) {
        center = vec3( P0.x + offF.x, landY + 0.004, P0.z + offF.y );
        // a shallow film on paving: small, quickly damped rings (r5: x uRingK, the 阶沿 / apron puddles)
        mode = 3.0; age = el - tFall; sz = pond ? sc : sc * 0.55 * uRingK;
        alpha = pond ? uPondRing : ( onFlat ? uGroundRing : 0.0 );
        if ( alpha <= 0.0 ) { hide(); return; }
      } else { hide(); return; }
    }
  }

  vec3 toCam = cameraPosition - center;
  float dist = length( toCam ); toCam /= max( dist, 1e-4 );
  float pix = dist * uPixelAngle;
  vec3 right = normalize( cross( up, toCam ) + vec3( 1e-5, 0.0, 0.0 ) );
  vec3 wp;
  float cover = 1.0, gCover = 1.0;
  vDrop = vec4( 0.0 ); vSat = vec4( 0.0 );
  if ( mode < 0.5 ) {
    // bead: world-vertical sprite (the pendant shape is drawn in the FS); true size, min ~2 px (sub-pixel: less cover)
    float rw = max( sz, pix * 0.9 );
    float rh = max( sz * stretch, rw );
    wp = center + right * ( position.x * rw * 1.25 ) + up * ( position.y * rh * 1.25 );
    vQ = position.xy * 1.25;
    cover = min( 1.0, ( sz * sz ) / ( rw * rw ) * 1.5 );
    gCover = cover;
    vDrop = vec4( rw, 0.0, sz, 0.0 );
  } else if ( mode < 1.5 ) {
    // r6 falling drop: a capsule along its velocity from the drop at the end of the exposure (local y = 0) up its
    // streak (y = Ls), satellites behind it. True 3.6-5 mm thickness, but never wider than 3 px in focus (a nearer
    // drop is drawn 3 px wide with the same cover: no fat pegs) and never thinner than ~1.1 px (sub-pixel drops
    // cover that line partially). Inside ~3 m it is out of focus (thin lens: focus 8 m, 9 mm aperture): wider, softer
    // and fainter, never a rod.
    right = cross( axisUp, toCam );
    float rl = length( right ); right = rl > 1e-4 ? right / rl : vec3( 1.0, 0.0, 0.0 );
    float rw0 = clamp( sz, pix * 0.55, pix * 1.5 );
    float coc = 0.5 * 0.009 * max( 1.0 / max( dist, 0.05 ) - 0.125, 0.0 ) * dist;
    // r6 (a5-art#1: no drip under 3 m wider than 3 px): the blur may only soften the line up to 3 px; its light
    // spread (spreadD) follows the drawn width, so a near drip is a crisp faint line, never a soft fat peg
    float rw = min( rw0 + coc, max( rw0, pix * 1.5 ) );
    coc = rw - rw0;
    float top = max( Ls, max( r1 > 0.0 ? g1 + Ls : 0.0, r2 > 0.0 ? g2 + Ls : 0.0 ) );
    float y0 = - rw * 1.2, y1 = top + rw * 1.2;
    float ly = mix( y0, y1, position.y * 0.5 + 0.5 );
    float lx = position.x * rw * 1.2;
    wp = center + right * lx + axisUp * ly;
    vQ = vec2( lx, ly );
    // motion blur spreads the drop over its streak: a point of it is covered for only 2r / (Ls + 2r) of the
    // exposure. Perceptual sqrt (no floor: long streaks stay faint); a defocused drop spreads over its blur area.
    float tc = 2.0 * sz / ( Ls + 2.0 * sz );
    float spreadD = pow( ( rw0 * ( Ls + 2.0 * rw0 ) ) / ( rw * ( Ls + 2.0 * rw ) ), 0.85 );
    float cover0 = min( 1.0, sz / rw0 );
    cover = cover0 * clamp( sqrt( tc ) * uDropCover, 0.0, 1.0 ) * spreadD;
    // the lamp glint line keeps the r5 night gain (the night strings were right)
    gCover = cover0 * clamp( sqrt( tc ) * 1.5, 0.2, 1.0 ) * spreadD;
    vDrop = vec4( rw, Ls, sz, clamp( coc / max( rw, 1e-6 ), 0.0, 1.0 ) );
    vSat = vec4( g1, r1, g2, r2 );
  } else if ( mode < 2.5 ) {
    // crown splash: camera-facing vertical sprite, origin at impact point (extent ~ sz: droplet speeds ~ sqrt sz)
    float hw = 0.27 * sz + pix * 2.0;
    float hgt = 0.12 * sz + pix * 2.0;
    wp = center + right * ( position.x * hw ) + up * ( ( position.y * 0.5 + 0.5 ) * hgt ) + toCam * 0.02;
    vQ = vec2( position.x * hw, ( position.y * 0.5 + 0.5 ) * hgt );
  } else {
    // ring on the surface
    float hw = 0.17 * sz;
    wp = center + vec3( position.x * hw, 0.0, position.y * hw );
    vQ = position.xy * hw;
  }
  vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
  gl_Position = projectionMatrix * mvPosition;

  vec3 sky = skyAmbient();
  // r3b: falling drops near the eye are defocused (above) rather than faded out; only the last ~0.6 m goes
  float nearFade = ( mode > 0.5 && mode < 1.5 ) ? smoothstep( 0.45, 1.0, dist ) : smoothstep( 0.12, 0.4, dist );
  // r6: lamp / lit-lattice glints are a night effect: capped by day
  float dayK = 1.0 - 0.8 * uDay;
  if ( mode < 1.5 ) {
    // r6 bead / falling drop = a clear lens (WATER_GLSL). Body = the refracted mean of its surroundings (dropEnv:
    // darker than the sky; looking up at an eave drip a little more of the open sky beyond the edge), never more
    // than 0.8x the sky; the highlight / Fresnel edge mirrors the sky (<= 1.3x the sky); lamp light forward-
    // scattered (lampF), surface-reflected (lampR) and the lit lattice (glow) only near lamps at night.
    vec3 lampF = capLamp( lampLightW( center, - toCam, 30.0, 6.0, 0.4 ) * ( 0.12 / 3.14159 ), 2.0 );
    vec3 lampR = capLamp( lampLightW( center, - toCam, 0.0, 1.0, 0.4 ), 1.5 ) * 0.03;   // ~3 % surface reflection
    vec3 glow = dropGlow( center, - toCam );
    float hv = mode > 0.5 ? 0.75 + 0.5 * hk( seed, kk, 31u ) : 1.0;   // per drop +-25 % (size, wobble)
    float viewUp = smoothstep( 0.1, 0.7, - toCam.y ) * uDay;
    vCol = capSky( dropEnv() * ( 1.0 + 0.4 * viewUp ) * hv, 0.8 ) + lampF * 0.6 + lampR + glow;
    vSpec = capSky( skyMean() * ( 0.85 + 0.25 * viewUp ), 1.3 ) + lampF + lampR * 4.0;
    // the lamp's highlight on the drop is a point far brighter than the drop's mean tone; the fall traces it into a
    // thin warm core line (x uLampGainD, soft cap); the lit lattice behind / below a drop adds its lens image
    vec3 glowW = dropGlowW( center, - toCam, -0.3, 0.6 );
    vGlint = ( mode > 0.5 ? capLamp( ( lampF * 0.9 + lampR * 5.0 ) * uLampGainD + glow * 2.0 + glowW * 1.6, 3.0 ) : lampF * 0.9 + lampR * 5.0 + glow + glowW * 0.8 )
      * dayK * gCover * nearFade * uAlpha;
  } else if ( mode < 2.5 ) {
    // r3b crown: secondary droplets and the corona are tiny lenses like the falling drop
    vec3 lampF = capLamp( dropLamp( center, - toCam ) * 4.0, 2.5 );
    vCol = capSky( dropEnv() * 1.15, 0.8 ) + lampF * dayK;
    vSpec = capSky( skyMean() * 0.9, 1.3 ) + lampF * dayK;
    vGlint = vec3( 0.0 );
  } else {
    vec3 lamp = capLamp( lampLight( center, - toCam, 9.0, 14.0 ), 4.0 );
    vCol = sky * ( 0.8 + 0.4 * uNight ) + uFogColor * 0.8 * uNight + lamp * 0.5;
    vSpec = capSky( skyMean(), 1.0 ) + uFogColor * uNight;
    // r6 (dusk / night treads: bright white 'stamped' ellipses along the drip line): the film around a ripple is lit
    // exactly like the crest, so a ripple adds no diffuse lamp light; only the crest slope that mirrors a lamp
    // beyond the ring glints (an arc on the far side, FS), display-capped
    vGlint = lamp * 0.12 * dayK;
  }
  vRight = right;
  vPix = pix;
  vInfo = vec4( mode, age, u2f( pcg( seed ^ pcg( uint( kk ) + 77u ) ) ), sz );
  vOsc = vec2( floor( hk( seed, kk, 33u ) * 3.0 ), hk( seed, kk, 34u ) );
  vA = mode > 0.5 && mode < 1.5 ? min( uAlpha * uLensA * cover * nearFade, uDropMax ) : uAlpha * alpha * cover * nearFade;
  #include <fog_vertex>
}`;

const FS = /* glsl */`
${CAP_GLSL}
${WATER_FS_GLSL}
uniform float uShutter, uDropCover, uLensA;
varying vec2 vQ;
varying vec4 vInfo;
varying vec3 vCol, vSpec, vGlint;
varying vec3 vRight;
varying float vA, vPix;
varying vec4 vDrop, vSat;
varying vec2 vOsc;
#include <fog_pars_fragment>
float h11( float x ) { return fract( sin( x * 127.1 ) * 43758.5453 ); }
// r5: distance from q to the vertical streak segment [ y0, y0 + L ] on x = 0
float segD( vec2 q, float y0, float L ) { return length( vec2( q.x, q.y - clamp( q.y, y0, y0 + L ) ) ); }
void main() {
  float mode = vInfo.x, age = vInfo.y, sd = vInfo.z, sz = vInfo.w;
  // r6: every branch returns the light it ADDS (premultiplied: Lp x vA, Lg glint already scaled) and the share of
  // the background it hides (a), written as straight colour Lp / a for NormalBlending: result = Lp + bg (1 - a).
  // A clear drop transmits the background, the glints add light, fog stays correct.
  vec3 Lp = vec3( 0.0 ), Lg = vec3( 0.0 );
  float a = 0.0;
  if ( mode < 0.5 ) {
    // r6 bead: a pendant meniscus lens (narrow neck at the tile lip, round belly). Mostly transparent: its body shows
    // the inverted surroundings (the bright sky in the lower half, the dark eave / ground above), a Fresnel edge
    // mirrors the dim surroundings, one small sky highlight; the lamp image sits low in the belly at night.
    vec2 q = vQ;
    float neck = mix( 1.0, 0.55, smoothstep( -0.1, 1.0, q.y ) );
    vec2 p = vec2( q.x / neck, q.y );
    float rq = length( p );
    float aaw = min( 0.5, vPix / max( vDrop.x, 1e-6 ) );
    float inside = 1.0 - smoothstep( 1.0 - aaw, 1.0, rq );
    if ( inside <= 0.0 ) discard;
    vec3 n = vec3( p, sqrt( max( 1.0 - rq * rq, 0.0 ) ) );
    float fres = pow( 1.0 - n.z, 3.0 );
    float hl = pow( max( dot( n, normalize( vec3( -0.3, 0.6, 0.74 ) ) ), 0.0 ), 40.0 );
    vec3 body = mix( vCol * 0.6, vSpec * 0.85, smoothstep( 0.25, -0.75, p.y ) );
    float aB = 0.14 * inside, aR = 0.5 * fres * inside, aH = 0.55 * hl * inside;
    a = aB + aR + aH;
    Lp = aB * body + aR * vCol * 0.55 + aH * vSpec;
    vec2 gp = p - vec2( 0.0, -0.45 );
    Lg = glintDisp( vGlint * exp( - dot( gp, gp ) * 8.0 ) * inside, 0.85 );
  } else if ( mode < 1.5 ) {
    // r6 falling drop: a moving clear lens. Body (mostly transmitted, the refracted surroundings), two thin Fresnel
    // edges once resolved, a highlight line traced along the fall (an oscillating drop flashes it 1-2 times per
    // exposure), brightest at the head where the drop is at shutter close, the tail fading (tapered streak).
    float rw = vDrop.x, Ls = vDrop.y, r = vDrop.z;
    sd = vDrop.w;
    float aaw = min( 0.5, vPix / max( rw, 1e-6 ) );
    float u = segD( vQ, 0.0, Ls ) / rw;
    float head = 1.0 - smoothstep( 0.0, max( Ls, 1e-4 ), vQ.y );
    float taper = mix( 0.3, 1.0, head );
    float sharp = 1.0 - smoothstep( 1.0 - aaw, 1.0, u );
    float shape = mix( sharp, exp( - 3.5 * u * u ), sd );
    float res = smoothstep( 1.4, 2.8, rw / max( vPix, 1e-6 ) ) * ( 1.0 - sd ) * ( 1.0 - sd );
    float rimP = res * smoothstep( 0.5, 0.92, u ) * sharp;
    float core = exp( - u * u * 5.0 ) * ( 1.0 - 0.6 * sd );
    float osc = vOsc.x > 0.5 ? 0.65 + 0.35 * cos( 6.2832 * ( vQ.y / max( Ls, 1e-4 ) * vOsc.x + vOsc.y ) ) : 1.0;
    float aB = shape * taper * mix( 1.0, 0.55, res );
    float aH = ( rimP * 0.8 + core * 0.3 * osc * ( 1.0 - 0.5 * res ) ) * taper;
    // satellites: own radius / coverage relative to the main drop's (vA carries the main drop's cover)
    float aS = 0.0;
    if ( vSat.y > 0.0 ) {
      float coc = sd * rw;
      float covM = min( 1.0, r / max( rw - coc, 1e-6 ) ) * max( sqrt( 2.0 * r / ( Ls + 2.0 * r ) ) * uDropCover, 0.05 );
      for ( int i = 0; i < 2; i ++ ) {
        float g = i == 0 ? vSat.x : vSat.z, rs = i == 0 ? vSat.y : vSat.w;
        if ( rs <= 0.0 ) continue;
        float rs0 = max( rs, vPix * 0.5 ), rsw = rs0 + coc;
        float us = segD( vQ, g, Ls ) / rsw;
        if ( us >= 1.0 ) continue;
        float covS = min( 1.0, rs / rs0 ) * clamp( sqrt( 2.0 * rs / ( Ls + 2.0 * rs ) ) * uDropCover, 0.05, 1.0 ) * ( rs0 / rsw );
        aS = max( aS, mix( 1.0 - smoothstep( 0.4, 1.0, us ), exp( - 3.5 * us * us ), sd ) * min( covS / covM, 1.0 ) * 0.8 );
      }
    }
    if ( aB + aH + aS <= 0.0 ) discard;
    a = aB + aH + aS;
    Lp = ( aB + aS ) * vCol + aH * vSpec;
    Lg = glintDisp( vGlint * core * osc * ( 0.45 + 0.55 * head ), 0.85 );
  } else if ( mode < 2.5 ) {
    // crown: a brief corona sheet at impact, then droplets thrown out ballistically
    float t = age;
    // r5: extent ~ sz (droplet speeds ~ sqrt sz: x2 size = x1.4 speed, x2 height and reach), droplets x1.3
    // r6 (white 'firework' fans on the hall treads): secondary droplets of a 4-5 mm drip are 0.5-2 mm, not 3 mm
    float kv = sqrt( max( sz, 0.05 ) );
    float r0 = 0.0009 * kv;
    float rd = max( r0, vPix * 0.6 );
    float cov = min( 1.0, pow( r0 / rd, 2.0 ) * 1.6 );
    for ( int j = 0; j < 14; j ++ ) {
      float fj = float( j );
      float ang = fj * 0.4488 + sd * 6.2832 + ( h11( fj + sd * 31.0 ) - 0.5 ) * 0.5;
      float hs = kv * ( 0.25 + 0.6 * h11( fj * 3.7 + sd * 17.0 ) );
      float vs = kv * ( 0.6 + 0.8 * h11( fj * 5.3 + sd * 11.0 ) );
      float tt = t * ( 0.85 + 0.3 * h11( fj * 9.1 + sd ) );
      // r3b: each secondary droplet is exposed for the shutter: a short ballistic arc (chord), its light spread
      // along it (a fast droplet is a faint dash, not a white speck), brightest at its current position
      float t0 = max( tt - uShutter, 0.0 );
      vec3 o = vec3( cos( ang ) * hs * tt, vs * tt - 4.9 * tt * tt, sin( ang ) * hs * tt );
      vec3 o0 = vec3( cos( ang ) * hs * t0, vs * t0 - 4.9 * t0 * t0, sin( ang ) * hs * t0 );
      if ( o.y < -0.002 ) continue;
      vec2 b2 = vec2( dot( o, vRight ), o.y ), a2 = vec2( dot( o0, vRight ), max( o0.y, 0.0 ) );
      vec2 ab = b2 - a2;
      float l2 = dot( ab, ab );
      float hh = l2 > 1e-12 ? clamp( dot( vQ - a2, ab ) / l2, 0.0, 1.0 ) : 1.0;
      float rj = rd * ( 0.7 + 0.6 * h11( fj * 2.3 + sd * 5.0 ) );
      float spread = ( 2.0 * rj ) / ( 2.0 * rj + sqrt( l2 ) );
      a += smoothstep( rj, rj * 0.35, length( vQ - a2 - ab * hh ) ) * cov * spread * ( 0.55 + 0.45 * hh );
    }
    // corona: the thin rising crown wall (a rim, never a filled disc) of a 5 mm drip at 7-8 m/s: a cup ~4-5 cm
    // across and ~2 cm high that rises and collapses within ~45 ms; only its rolled top rim catches the sky
    float cr = sz * 0.0115 * smoothstep( 0.0, 0.015, t ) * ( 1.0 + 2.0 * t );
    float ch = sz * 0.0095 * sin( 3.1416 * clamp( t / 0.045, 0.0, 1.0 ) );
    vec2 cq = vec2( vQ.x / max( cr, 1e-4 ), ( vQ.y - ch * 0.5 ) / max( ch * 0.6 + vPix, 1e-4 ) );
    float cl = length( cq );
    float wall = smoothstep( 0.55, 0.85, cl ) * smoothstep( 1.05, 0.85, cl );
    float sheet = wall * step( t, 0.045 ) * min( 1.0, cr / max( vPix * 2.0, 1e-5 ) );
    float rimTop = smoothstep( 0.2, 0.9, cq.y ) * wall * step( t, 0.045 );
    a += sheet * 0.15;
    // r6: the crown's droplets are clear lenses too: absorbing share uLensA (0.35) like the falling drops,
    // refracted surroundings, sky only on the rim
    a = min( a, 1.0 ) * ( 1.0 - smoothstep( 0.6, 1.0, t / ${T_SPLASH.toFixed(3)} ) ) * uLensA;
    Lp = a * ( vCol + vSpec * 0.3 * rimTop );
  } else {
    // r6 ring (a5 / r6_wet: no bright 'stamped circle'): a capillary ripple only MODULATES the wet film under it:
    // the trough (tilted film, mirrors the darker ground side) darkens it, the crest catches a faint sky line, lamp
    // reflections at night. No additive / albedo-like ring.
    float t = age / ${T_RING.toFixed(3)};
    float Rmax = 0.17 * sz;
    float R = Rmax * ( 1.0 - exp( - age * 4.2 ) );
    float d = length( vQ );
    float w0 = 0.006 + 0.016 * t;
    float wdt = max( w0, vPix * 1.2 );
    float x = ( d - R ) / wdt;
    float crest = exp( - x * x );
    float xt = ( d - R + 1.3 * wdt ) / ( wdt * 1.3 );
    float trough = exp( - xt * xt );
    float x2 = ( d - R * 0.55 ) / wdt;
    float crest2 = exp( - x2 * x2 ) * 0.4 * smoothstep( 0.15, 0.45, t );
    float life = ( 1.0 - t ) * ( 1.0 - t ) * min( 1.0, w0 / wdt ) * smoothstep( 0.0, 0.08, t );
    float cr = ( crest + crest2 ) * life;
    float tr = trough * life;
    a = tr * 0.2 + cr * 0.05;
    Lp = cr * 0.05 * vSpec * 0.55;
    vec2 toC = vec2( - vRight.z, vRight.x );   // horizontal direction ring -> camera (vRight = up x toCam)
    float arc = pow( max( dot( d > 1e-6 ? vQ / d : vec2( 0.0 ), - toC ), 0.0 ), 2.0 );
    Lg = glintDisp( cr * arc * vGlint * 0.35 * vA, 0.5 );
  }
  a *= vA; Lp *= vA; Lp += Lg;
  if ( a < 0.002 && max( Lp.r, max( Lp.g, Lp.b ) ) < 0.0004 ) discard;
  a = clamp( a, 0.001, 1.0 );
  gl_FragColor = vec4( capColor( Lp / a, a ), a );
  #include <fog_fragment>
}`;

// ------------------------------------------------------------------ emitters from eave lines
function buildEmitters(ctx, lines) {
  const { layout } = ctx;
  const occ = ctx.rainOcc;
  const r = ctx.rand(9091);
  const em = [];
  const heightAt = (x, z) => {
    const h = occ ? occ.heightAt(x, z) : -100;
    return h > -99 ? h : layout.groundHeight(x, z);
  };
  for (const line of lines) {
    const pts = line.points;
    if (!pts || pts.length < 2) continue;
    const rate = Math.max(0.05, line.rate ?? 1);
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z, dy = b.y - a.y;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const nx = -dz / len, nz = dx / len;          // horizontal normal (one side)
      const spacing = 0.23;
      const cnt = Math.max(1, Math.round(len / spacing));
      // channels start AT the segment's points: modules register the real 滴水 tips (hall_frame: every 3rd
      // tip), so with ~0.23-0.25 m tile lanes every emitter hangs exactly under a drip-tile lip
      const last = i === pts.length - 2;
      for (let j = 0; j < cnt + (last ? 1 : 0); j++) {
        const u = j / cnt;
        let x = a.x + dx * u, z = a.z + dz * u, y = a.y + dy * u;
        // find the open (outer) side: the drop must hang just outside the roof edge
        let h0 = heightAt(x, z);
        if (h0 > y - 0.12) {
          const hp = heightAt(x + nx * 0.06, z + nz * 0.06), hn = heightAt(x - nx * 0.06, z - nz * 0.06);
          const s = hp < hn ? 1 : -1;
          let found = false;
          for (let k = 1; k <= 16; k++) {   // up to 0.4 m: lines given at the fascia rather than the tile lip
            const off = 0.025 * k;
            const hx = x + s * nx * off, hz = z + s * nz * off;
            const hh = heightAt(hx, hz);
            if (hh < y - 0.12) { x = hx; z = hz; h0 = hh; found = true; break; }
          }
          if (!found) continue;
        }
        let landY = h0;
        const sd = layout.shoreDistance(x, z);
        let pond = false;
        if (sd < 0 && landY < layout.WATER_Y + 0.02) { landY = layout.WATER_Y; pond = true; }
        if (y - landY < 0.25) continue;
        // irregular per-channel rate: lognormal spread, a few fast channels (valleys / corners)
        let T = (0.42 / rate) * Math.exp(r.gauss() * 0.35);
        if (r() < 0.07) T *= 0.55;
        T = Math.min(Math.max(T, 0.3), 60);   // slow lines (wall copings, rock lips) keep their long periods
        em.push({ x, y, z, landY, seed: 1 + Math.floor(r() * 16000000), T, ph: r(), sc: 0.85 + 0.35 * r(), pond });
      }
    }
  }
  return em;
}

// drips that land on a level, hard surface (paving, 阶沿石, drip-line stones) form a shallow puddle:
// they also get a small capillary ring. Sloped ground, rock tops and roofs do not.
function markFlatLandings(ctx, em) {
  const occ = ctx.rainOcc;
  if (!occ) return;
  const d = 0.12;
  for (const e of em) {
    if (e.pond) continue;
    const h = [occ.heightAt(e.x + d, e.z), occ.heightAt(e.x - d, e.z), occ.heightAt(e.x, e.z + d), occ.heightAt(e.x, e.z - d)];
    // water pools if nothing around drains lower; a platform edge / wall rising beside it is fine
    let level = 0, lower = 0;
    for (const v of h) { if (Math.abs(v - e.landY) < 0.025) level++; else if (v < e.landY - 0.025) lower++; }
    e.flat = level >= 2 && lower === 0 && e.landY < 1.2;
  }
}

// ------------------------------------------------------------------ registered point sources
// ctx.addDripPoints(points, {rate, source}) — banana / lotus leaf tips, rock lips, spouts. Each point
// becomes one emitter; the drop lands on the rain-occlusion surface below (water surface over the
// pond -> addRipple). Points under a roof (nothing reaches them) are skipped.
const MAX_POINT_EMITTERS = 3000;
function buildPointEmitters(ctx, entries) {
  const { layout } = ctx;
  const occ = ctx.rainOcc;
  const r = ctx.rand(6161);
  const heightAt = (x, z) => { const h = occ ? occ.heightAt(x, z) : -100; return h > -99 ? h : layout.groundHeight(x, z); };
  const all = [];
  for (const e of entries) for (const p of e.points || []) all.push({ p, rate: Math.max(0.02, e.rate ?? 1), source: String(e.source || '') });
  // deterministic subsample if a module registers a huge number of tips
  if (all.length > MAX_POINT_EMITTERS) {
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = all[i]; all[i] = all[j]; all[j] = t; }
    all.length = MAX_POINT_EMITTERS;
  }
  const out = [];
  let sheltered = 0;
  for (const { p, rate, source } of all) {
    let x = p.x, z = p.z; const y = p.y;
    if (!Number.isFinite(x + y + z)) continue;
    let h0 = heightAt(x, z);
    // a lip on the underside of a rock overhang: the occluder above IS the rock the water runs down,
    // so the drop falls to the natural ground / water below (a lower rock cannot be seen from the map)
    const rockTop = occ?.rockHeightAt ? occ.rockHeightAt(x, z) : -100;
    const underRock = h0 > y - 0.08 && rockTop > -99 && rockTop >= h0 - 0.05;
    if (underRock) {
      let landY = layout.groundHeight(x, z), pond = false;
      if (layout.shoreDistance(x, z) < 0) { landY = layout.WATER_Y; pond = true; }
      if (y - landY < 0.06) continue;
      let T = (1.2 / rate) * Math.exp(r.gauss() * 0.45);
      T = Math.min(Math.max(T, 0.55), 60);
      out.push({ x, y, z, landY, seed: 1 + Math.floor(r() * 16000000), T, ph: r(), sc: 0.8 + 0.25 * r(), pond, point: true });
      continue;
    }
    if (h0 > y + 0.05) { sheltered++; continue; }           // under a roof: stays dry
    if (h0 > y - 0.08) {                                     // on a lip (coping, ledge): step just past the edge
      let best = null;
      for (let k = 1; k <= 5 && !best; k++) {
        for (let a = 0; a < 8; a++) {
          const ang = a * Math.PI / 4 + k * 0.4, d = 0.03 * k;
          const hx = x + Math.cos(ang) * d, hz = z + Math.sin(ang) * d, hh = heightAt(hx, hz);
          if (hh < y - 0.08 && (!best || hh < best.h)) best = { x: hx, z: hz, h: hh };
        }
      }
      if (!best) continue;
      x = best.x; z = best.z; h0 = best.h;
    }
    let landY = h0, pond = false;
    if (layout.shoreDistance(x, z) < 0 && landY < layout.WATER_Y + 0.02) { landY = layout.WATER_Y; pond = true; }
    if (y - landY < 0.06) continue;
    const isLeaf = !/rock|stone|spout|lip|石/.test(source);
    // leaf tips release slowly and irregularly; rock lips / spouts follow their own rate
    let T = ((isLeaf ? 1.9 : 1.2) / rate) * Math.exp(r.gauss() * 0.45);
    T = Math.min(Math.max(T, 0.55), 60);
    out.push({ x, y, z, landY, seed: 1 + Math.floor(r() * 16000000), T, ph: r(), sc: (isLeaf ? 0.62 : 0.8) + 0.25 * r(), pond, point: true });
  }
  out.sheltered = sheltered;
  return out;
}

// leaf drips under canopies (雨打芭蕉, willow over the pond...) estimated from layout.SPECIMENS — used
// only for species whose module has not registered real leaf-tip drip points.
const LEAF = {
  banana: { n: 7, r: 0.38, h: [0.45, 0.8], T: [0.9, 2.6], cn: '芭蕉' },
  willow: { n: 16, r: 0.42, h: [0.25, 0.7], T: [1.6, 4.5], cn: '柳' },
  maple: { n: 9, r: 0.4, h: [0.4, 0.75], T: [2.0, 5.0], cn: '槭' },
  magnolia: { n: 8, r: 0.32, h: [0.45, 0.8], T: [2.0, 5.0], cn: '玉兰' },
  osmanthus: { n: 7, r: 0.38, h: [0.35, 0.7], T: [2.2, 5.5], cn: '桂' },
  plum: { n: 4, r: 0.4, h: [0.4, 0.75], T: [3.0, 6.0], cn: '梅' },
  crapemyrtle: { n: 5, r: 0.38, h: [0.45, 0.8], T: [2.5, 6.0], cn: '紫薇' },
  hackberry: { n: 14, r: 0.36, h: [0.4, 0.7], T: [2.0, 5.0], cn: '朴' },
  ginkgo: { n: 10, r: 0.26, h: [0.4, 0.75], T: [2.0, 5.0], cn: '银杏' },
  camphor: { n: 14, r: 0.36, h: [0.4, 0.7], T: [2.0, 5.0], cn: '樟' },
  wingnut: { n: 10, r: 0.38, h: [0.4, 0.7], T: [2.0, 5.0], cn: '枫杨' },
  pine: { n: 6, r: 0.33, h: [0.5, 0.85], T: [2.5, 6.0], cn: '松' },
  loquat: { n: 7, r: 0.36, h: [0.4, 0.75], T: [2.0, 5.0], cn: '枇杷' },
  crabapple: { n: 5, r: 0.36, h: [0.4, 0.75], T: [2.5, 6.0], cn: '海棠' },
};
const PLANT_SPECIES = new Set(['banana']);   // the rest belong to the trees module
function coveredSpecies(entries) {
  const covered = new Set();
  for (const e of entries) {
    if (!e.points || !e.points.length) continue;
    const src = String(e.source || '').toLowerCase();
    for (const [sp, spec] of Object.entries(LEAF)) if (src.includes(sp) || src.includes(spec.cn)) covered.add(sp);
    if (/\btrees?\b/.test(src)) for (const sp of Object.keys(LEAF)) if (!PLANT_SPECIES.has(sp)) covered.add(sp);
    if (/\bplants?\b/.test(src)) for (const sp of PLANT_SPECIES) covered.add(sp);
  }
  return covered;
}
function buildLeafEmitters(ctx, covered) {
  const { layout, scene } = ctx;
  const has = (name) => { const g = scene.getObjectByName(name); return !!(g && g.children.length); };
  const hasTrees = has('trees'), hasPlants = has('plants');
  if (!hasTrees && !hasPlants) return [];
  const occ = ctx.rainOcc;
  const r = ctx.rand(7373);
  const out = [];
  for (const S of layout.SPECIMENS || []) {
    const spec = LEAF[S.sp]; if (!spec) continue;
    const owner = PLANT_SPECIES.has(S.sp) ? hasPlants : hasTrees;
    const skip = covered.has(S.sp) || !owner;
    const [px, pz] = S.pos, H = S.height, base = S.baseY || 0;
    const lean = S.lean || [0, 0];
    for (let i = 0; i < spec.n; i++) {
      // keep the random stream identical whether or not a species is skipped (stable placement)
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * spec.r * H;
      const hy = base + H * (spec.h[0] + (spec.h[1] - spec.h[0]) * r());
      const tr = r(), ph = r(), scr = r(), seed = 1 + Math.floor(r() * 16000000);
      if (skip) continue;
      const lk = (hy - base) / H;
      const x = px + Math.cos(a) * d + lean[0] * H * 0.35 * lk, z = pz + Math.sin(a) * d + lean[1] * H * 0.35 * lk;
      let landY = occ ? occ.heightAt(x, z) : -100;
      if (landY < -99) landY = layout.groundHeight(x, z);
      if (landY > hy - 0.3) continue;           // under a roof / rock top above the start
      let pond = false;
      if (layout.shoreDistance(x, z) < 0 && landY < layout.WATER_Y + 0.02) { landY = layout.WATER_Y; pond = true; }
      const T = spec.T[0] * Math.pow(spec.T[1] / spec.T[0], tr);
      out.push({ x, y: hy, z, landY, seed, T, ph, sc: 0.8 + 0.3 * scr, pond, leaf: true });
    }
  }
  return out;
}

export function buildDrips(ctx, root, shared, opts = {}) {
  const lines = opts.lines || ctx.registry.eaves || [];
  const points = ctx.registry.drips || [];
  const pointEm = buildPointEmitters(ctx, points);
  const leafEm = opts.leaves === false ? [] : buildLeafEmitters(ctx, coveredSpecies(points));
  const em = buildEmitters(ctx, lines).concat(pointEm, leafEm);
  markFlatLandings(ctx, em);
  if (!em.length) return { count: 0, update() {} };
  const hasWater = typeof ctx.water?.addRipple === 'function';
  // r5: instances per emitter = bead (not for hidden leaf estimates) + M drop roles (enough that the fastest
  // cycle at full rain never cuts a falling drop or its crown short) + 2 ring roles only where rings show
  const inst = [];
  let dropRoles = 0;
  for (let i = 0; i < em.length; i++) {
    const e = em[i];
    const tFall = fallTime(e.y - e.landY, dropR(e));   // r6: drag fall (mirror of the VS)
    const M =Math.min(MAX_DROP_ROLES, Math.max(2, Math.ceil((tFall + T_SPLASH) / (e.T / SPEED_MAX) + 0.7)));
    e.M = M; dropRoles += M;
    const rings = (e.flat && !e.pond) || (e.pond && !hasWater);
    if (!e.leaf) inst.push(i, 0, M);
    for (let k = 1; k <= M; k++) inst.push(i, k, M);
    if (rings) for (let k = 1; k <= 3; k++) inst.push(i, M + k, M);
  }
  const N = inst.length / 3;
  const g = quadGeometry(true);
  const aEmit = new Float32Array(N * 4), aParm = new Float32Array(N * 4), aRole = new Float32Array(N * 2);
  for (let o = 0; o < N; o++) {
    const e = em[inst[o * 3]];
    aEmit.set([e.x, e.y, e.z, e.landY], o * 4);
    aParm.set([e.seed, e.T, e.ph + (e.leaf ? 2 : 0) + (e.flat ? 4 : 0) + (e.point ? 8 : 0), e.pond ? -e.sc : e.sc], o * 4);
    aRole[o * 2] = inst[o * 3 + 1]; aRole[o * 2 + 1] = inst[o * 3 + 2];
  }
  g.setAttribute('aEmit', new THREE.InstancedBufferAttribute(aEmit, 4));
  g.setAttribute('aParm', new THREE.InstancedBufferAttribute(aParm, 4));
  g.setAttribute('aRole', new THREE.InstancedBufferAttribute(aRole, 2));
  g.instanceCount = N;
  const num = (k, d) => (ctx.params.has(k) ? Number(ctx.params.get(k)) : d);
  const uniforms = {
    ...shared,
    uTau: { value: 1000 }, uSpeed: { value: 1 }, uSkip: { value: SKIP },   // uShutter: shared (r3b)
    // r6: paving rings at ~half the r5 alpha (dark trough + faint crest, r6_wet request)
    uPondRing: { value: hasWater ? 0.0 : 0.8 }, uGroundRing: { value: num('wxring', 0.25) }, uAlpha: { value: 1.0 },
    // r6: a falling drop never hides more than this share of the background (r5 0.55 -> 0.3: clear water)
    uDropMax: { value: num('wxdm', 0.3) },
    // r6: absorbing opacity of a sharp drop lens (the rest of the background is transmitted)
    uLensA: { value: num('wxla', 0.35) },
    uDry: { value: new THREE.Vector2(0, 0) },
    // r5 (art#10 / detail#17): satellites, perceptual streak cover, lamp glint gain, crown / ring scale
    // r6: uDropCover = gain on sqrt(time coverage) without the r5 floor (mid-fall ~0.16, near the lip <= uDropMax)
    uSat: { value: num('wxsat', 1) }, uDropCover: { value: num('wxdc', 2.2) }, uLampGainD: { value: num('wxdlg', 4) },
    uCrown: { value: num('wxcrown', 2) }, uRingK: { value: num('wxringk', 0.6) },
  };
  const m = particleMaterial(THREE, { uniforms, vertexShader: VS, fragmentShader: FS });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'eaveDrips';
  mesh.renderOrder = 45;
  tagParticles(ctx, mesh, true);
  root.add(mesh);

  // JS mirror for pond ripples (only pond emitters)
  const pondEm = em.filter((e) => e.pond).map((e) => ({ ...e, tFall: fallTime(e.y - e.landY, dropR(e)), vt: vTerm(dropR(e)), last: -1 }));
  const tDet = (e, k) => (k + 0.15 + 0.7 * hk(e.seed, k, 1) - e.ph) * e.T;
  let tau = 1000, prevTau = 1000;
  // the water module keeps N live ripple impulses in a ring buffer (~2.6 s each; 48 in round 1, ~96
  // planned): use about a quarter of its turnover so koi and its own rings survive
  // (water publishes ctx.water.ripples = { capacity, life, suggestedRate } since round 2; koi share it)
  const rp = ctx.water?.ripples;
  const cap = rp?.capacity ?? window.__water?.impulses?.n ?? 48;
  const RIPPLE_RATE = rp?.suggestedRate ? Math.max(6, rp.suggestedRate * 0.85) : Math.min(28, Math.max(8, cap * 0.24));
  const RIPPLE_BURST = Math.round(4 + cap / 16);
  let bucket = RIPPLE_BURST * 0.5;
  const api = {
    ripplesSent: 0, ripplesAdded: 0,
    count: em.length, instances: N, dropRoles, leafCount: leafEm.length, pointCount: pointEm.length, pointSheltered: pointEm.sheltered || 0,
    pondCount: pondEm.length, rippleRate: RIPPLE_RATE, mesh, emitters: em,
    dryT: Number(ctx.params.get('wxdry') ?? 0) || 0,
    update(dt, t, env) {
      // r3b 雨歇: an own drying clock. After the rain stops the roofs drain within a few minutes (eave channels
      // fall silent one by one, e-folding ~100 s), leaf tips and rock lips keep dripping longest (~300 s);
      // the remaining channels also slow down. Rain returning brings them back quickly. ?wxdry=<s> presets it.
      if (env.rain < 0.04) api.dryT += dt; else api.dryT = Math.max(0, api.dryT - dt * 6);
      const fE = Math.exp(-api.dryT / 100), fL = Math.exp(-api.dryT / 300);
      uniforms.uDry.value.set(1 - fE, 1 - fL);
      // drips slow but continue in 雨歇 while things are still wet; they die out as the garden dries
      // r5: x rainRateK: heavier rain feeds the channels faster (3-6 drops/s per 瓦沟 above rain 0.5)
      const speed = (0.35 + 0.65 * env.rain) * rainRateK(env.rain) * (0.45 + 0.55 * fL) * Math.min(1, Math.max(0.05, ((env.wetness ?? 1) - 0.45) / 0.3));
      prevTau = tau;
      tau += dt * speed;
      // r6 video 实时: hold the drip clock at the output frame's shutter close like the shared clocks (common.js
      // videoSub): every sub-frame draws the same full-shutter streak -> one streak per exposure, not N stacked rods
      uniforms.uTau.value = tau + (ctx.weather?.clockLead || 0) * speed;
      uniforms.uSpeed.value = speed;
      if (hasWater && pondEm.length) {
        bucket = Math.min(RIPPLE_BURST, bucket + dt * RIPPLE_RATE);
        for (const e of pondEm) {
          const n = Math.floor(tau / e.T + e.ph);
          for (let k = n - 3; k <= n; k++) {
            if (k <= e.last) continue;
            if (hk(e.seed, k, 2) < SKIP) continue;
            if (hk(e.seed, 0, 9) < (e.leaf || e.point ? uniforms.uDry.value.y : uniforms.uDry.value.x)) continue;
            const land = tDet(e, k) + e.tFall * speed;   // τ when it reaches the water
            if (land <= tau && land > prevTau) {
              e.last = k;
              // r3: rings must read on the calm 雨歇 mirror (audit): bigger impulses when no rain texture competes
              api.ripplesSent++;
              // r6: the drop lands downwind by the drag fall's drift (mirror of the VS offF)
              const W = shared.uWindVel.value, tw = e.vt / G, kd = 0.85 * (e.tFall - tw * (1 - Math.exp(-e.tFall / tw)));
              if (bucket >= 1) { bucket -= 1; api.ripplesAdded++; ctx.water.addRipple(e.x + W.x * kd, e.z + W.z * kd,((e.leaf || e.point ? 0.4 : 0.6) + 0.3 * e.sc) * (1 + 0.35 * (1 - env.rain))); }
            }
            else if (land <= prevTau) e.last = Math.max(e.last, k);
          }
        }
      }
    },
  };
  return api;
}
