// Shared helpers for the weather module: GLSL chunks (hashing, lamp lighting, rain-occlusion
// sampling), the matching JS hash, and the per-frame shared uniforms (lamps, clocks, wind).
import * as THREE from 'three';
import { RAIN_OCC_GLSL } from '../../core/rainocc.js';
import { WATER_Y, HALL } from '../../layout.js';

export const MAX_LAMPS = 16;

// ------------------------------------------------------------------ JS mirror of the GLSL hash
// (pcg hash; u2f keeps 24 bits so float conversion is exact on both sides)
export function pcg(v) {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}
export const u2f = (v) => (v >>> 8) / 16777216;
/** per-cycle random in [0,1): seed (int), cycle k (int), salt (int) */
export const hk = (seed, k, salt) => u2f(pcg((seed ^ pcg((k + salt) >>> 0)) >>> 0));

// ------------------------------------------------------------------ GLSL
export const HASH_GLSL = /* glsl */`
uint pcg( uint v ) { uint s = v * 747796405u + 2891336453u; uint w = ( ( s >> ( ( s >> 28u ) + 4u ) ) ^ s ) * 277803737u; return ( w >> 22u ) ^ w; }
float u2f( uint v ) { return float( v >> 8u ) * ( 1.0 / 16777216.0 ); }
float hk( uint seed, int k, uint salt ) { return u2f( pcg( seed ^ pcg( uint( k ) + salt ) ) ); }
`;

/** Lamp + sky lighting for particles. v = unit direction camera -> point. */
export const LIGHT_GLSL = /* glsl */`
uniform vec4 uLampPos[ ${MAX_LAMPS} ];   // xyz world, w = 1/range^2
uniform vec3 uLampCol[ ${MAX_LAMPS} ];   // colour * intensity (candela-ish)
uniform int uLampCount;
uniform vec2 uLampEave[ ${MAX_LAMPS} ];    // r3b: sheltered lamp: eave height, horizontal distance to the eave edge
uniform vec3 uSkyZenith, uSkyHorizon, uFogColor;
uniform float uDay, uNight, uRain;
uniform vec4 uWind;
// irradiance from lamps with a forward-scatter lobe (g = lobe gain, sharp = lobe exponent)
// r5: wk scales the range window (three's light-distance cutoff, a render convenience): < 1 lets a lamp keep
// lighting drops a little beyond its cutoff, as the real lantern would (eave drips 1.5-3 m from the porch lamps)
vec3 lampLightW( vec3 p, vec3 v, float g, float sharp, float wk ) {
  vec3 sum = vec3( 0.0 );
  for ( int i = 0; i < ${MAX_LAMPS}; i ++ ) {
    if ( i >= uLampCount ) break;
    vec3 d = uLampPos[ i ].xyz - p;
    float r2 = dot( d, d );
    float win = clamp( 1.0 - r2 * uLampPos[ i ].w * wk, 0.0, 1.0 ); win *= win;
    float fw = max( dot( v, d * inversesqrt( r2 + 1e-6 ) ), 0.0 );
    float ph = 1.0 + g * pow( fw, sharp );
    // r3b: lamps hanging under a roof (lanterns under an eave) are hidden from drops above the eave line
    // (the ray from the lamp to the drop crosses the eave radius above the eave height -> it hits the roof)
    float de = length( p.xz - uLampPos[ i ].xz );
    float yE = uLampPos[ i ].y + ( p.y - uLampPos[ i ].y ) * uLampEave[ i ].y / max( de, uLampEave[ i ].y );
    float sh = mix( 1.0, 0.06, smoothstep( uLampEave[ i ].x, uLampEave[ i ].x + 0.25, yE ) );
    sum += uLampCol[ i ] * ( win * ph * sh / ( r2 + 0.06 ) );
  }
  return sum;
}
vec3 lampLight( vec3 p, vec3 v, float g, float sharp ) { return lampLightW( p, v, g, sharp, 1.0 ); }
// soft-knee limit on lamp irradiance (a drop 10 cm from a lantern must not become a white speck)
vec3 capLamp( vec3 l, float cap ) {
  float m = max( l.r, max( l.g, l.b ) );
  return m > 1e-4 ? l * ( cap * ( 1.0 - exp( - m / cap ) ) / m ) : l;
}
// ambient radiance a water drop shows by day (refracts the bright overcast sky)
vec3 skyAmbient() { return uSkyHorizon * 0.8 + uSkyZenith * 0.3; }
// MEAN radiance of a falling drop (r3): a drop is a ~165 deg inverted wide-angle lens, so it shows its
// whole surroundings squeezed together: about half overcast sky, half dark wet ground / foliage. It is
// darker than the sky, a little lighter than a dark porch, and dark at night (no "white sticks").
vec3 dropEnv() { return ( uSkyHorizon * 0.7 + uSkyZenith * 0.3 ) * 0.5 + uFogColor * 0.04; }
// lamp light a drop sends to the camera, relative to a white Lambertian card (E/pi) = phase(theta) / 4 of a
// water sphere (geometric optics, n 1.333): ~3.6 straight through (lamp right behind the drop), ~1.9 at
// 25 deg, ~0.5 at 45 deg; ~0.12 for side / back light (Fresnel reflection, broadened a little for the
// highlight a lamp leaves on a 1/48 s streak). Warm glints only near or behind lamps. v = camera -> drop.
vec3 dropLamp( vec3 p, vec3 v ) { return lampLight( p, v, 30.0, 6.0 ) * ( 0.12 / 3.14159 ); }
// r3b lit facade: at night the hall's glowing lattice front is a large area source. A drop in front of it
// refracts it (the panel fills much of what the drop 'sees' behind it): the drop shows ~0.85 x the panel's
// radiance times the share of its ~45 deg acceptance cone the panel covers (exact rectangle solid angle),
// weighted by how close the panel is to the line of sight. Streaks light up warm against the dark porch and
// read darker than the glowing paper itself, like rain photographed in front of lit windows.
uniform vec4 uGlowRect;    // x0, x1, y0, y1 (world)
uniform vec2 uGlowPlane;   // plane z, open side sign (+1: the panel faces +z)
uniform vec3 uGlowCol;     // mean panel radiance (0 when unlit)
float rectSA( vec2 a, vec2 b, float D ) {
  // solid angle of the axis-aligned rectangle [a, b] at perpendicular distance D
  float s = 0.0;
  for ( int i = 0; i < 4; i ++ ) {
    float x = ( i == 0 || i == 3 ) ? a.x : b.x, y = ( i < 2 ) ? a.y : b.y;
    float sg = ( i == 0 || i == 2 ) ? 1.0 : -1.0;
    s += sg * atan( x * y, D * sqrt( x * x + y * y + D * D ) );
  }
  return abs( s );
}
// r5 c9: dropGlowW = the same panel term with a configurable forward window (w0..w1 on the cosine between the line
// of sight and the nearest panel point). A water drop is a wide-field lens: seen against the night sky it still
// images the lit lattice below / beside it (inverted), so its glint uses a wide window; the body uses the narrow one.
vec3 dropGlowW( vec3 p, vec3 v, float w0, float w1 ) {
  if ( uGlowCol.r + uGlowCol.g + uGlowCol.b <= 1e-5 ) return vec3( 0.0 );
  float D = ( p.z - uGlowPlane.x ) * uGlowPlane.y;   // in front of the panel (m)
  float vz = - v.z * uGlowPlane.y;                    // line of sight heading toward the panel
  if ( D < 0.05 || vz < ( w0 < 0.0 ? -0.2 : 0.05 ) ) return vec3( 0.0 );
  vec2 a = vec2( uGlowRect.x, uGlowRect.z ) - p.xy, b = vec2( uGlowRect.y, uGlowRect.w ) - p.xy;
  float om = rectSA( a, b, D );
  // where the line of sight meets the panel plane, clamped to the panel: forward weight
  vec3 hit = vz > 0.05 ? p + v * ( D / vz ) : vec3( 0.5 * ( uGlowRect.x + uGlowRect.y ), 0.5 * ( uGlowRect.z + uGlowRect.w ), uGlowPlane.x );
  vec3 q = vec3( clamp( hit.x, uGlowRect.x, uGlowRect.y ), clamp( hit.y, uGlowRect.z, uGlowRect.w ), uGlowPlane.x );
  float w = smoothstep( w0, w1, dot( v, normalize( q - p ) ) );
  return uGlowCol * ( 0.85 * clamp( om / 1.84, 0.0, 1.0 ) * w );
}
vec3 dropGlow( vec3 p, vec3 v ) { return dropGlowW( p, v, 0.5, 0.97 ); }
`;

/**
 * r6 (a5-art#1 / detail#1 / arch#6 / art#16 / reqs#4: day drips and near drops read as white pills / rods): ONE
 * water-drop model for eave drips, leaf / tree drips, crowns and near rain. A drop is a clear lens: it mostly
 * TRANSMITS the background (the blend's 1 - alpha: ~10-30 % opacity for a sharp drop, x the motion-blur coverage for a
 * streak), its body shows the refracted mean of its surroundings (dropEnv: darker than the sky), a thin Fresnel edge
 * mirrors the sky at grazing incidence, and a small highlight line is traced along the fall (sky by day, warm lamp /
 * lit-lattice light at night). No albedo body, no self-lit core. Needs LIGHT_GLSL (vertex side).
 */
export const WATER_GLSL = /* glsl */`
const vec3 WX_LUM = vec3( 0.2126, 0.7152, 0.0722 );
vec3 skyMean() { return uSkyHorizon * 0.75 + uSkyZenith * 0.25; }
// Fresnel edge: the drop's grazing rim mirrors the camera-side surroundings (overcast sky by day, dark at night)
vec3 waterRim() { return skyMean() * 0.55 + uFogColor * 0.05; }
// day: what a drop shows can never be brighter than ~k x the sky it refracts / mirrors (hue kept)
vec3 capSky( vec3 c, float k ) {
  float L = dot( c, WX_LUM ), m = k * max( dot( skyMean(), WX_LUM ), 1e-6 );
  return L > m ? c * ( m / L ) : c;
}
`;
/**
 * r6 fragment side: display-referred soft cap (hue preserving). uExpo = scene -> display exposure (renderer x fx camera
 * AE), so a lamp glint's contribution stays below d on the display and keeps its lamp colour through AgX at the night
 * exposure instead of clipping to a white dash.
 */
export const WATER_FS_GLSL = /* glsl */`
uniform float uExpo;
vec3 glintDisp( vec3 c, float d ) {
  // linear up to d / 2 on the display, then a soft shoulder toward d
  float m = max( c.r, max( c.g, c.b ) ) * max( uExpo, 1e-3 ), k = 0.5 * d;
  return m > k ? c * ( ( k + k * ( 1.0 - exp( - ( m - k ) / k ) ) ) / m ) : c;
}
`;

/**
 * r3b gust field (world space, shared by rain, splashes and the far veil): rain sheets ~7 m deep along the
 * wind and ~16 m wide across it, carried downwind by the gust fronts (uGustOff, integrated in JS), plus a
 * finer 2.8 m x 6 m texture. gustField() is 0..1 (mean ~0.5); gustDensity() is the density multiplier
 * (0.25..1.75, contrast uGustAmt grows with the global gust level).
 */
export const GUST_GLSL = /* glsl */`
uniform float uGustOff, uGustAmt;
float wxH( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
float wxVN( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( wxH( i ), wxH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( wxH( i + vec2( 0.0, 1.0 ) ), wxH( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
float gustField( vec2 xz ) {
  vec2 d = normalize( uWind.xy + vec2( 1e-4, 0.0 ) ), n = vec2( - d.y, d.x );
  float s = dot( xz, d ) - uGustOff, l = dot( xz, n );
  return wxVN( vec2( s / 7.0, l / 16.0 ) ) * 0.65 + wxVN( vec2( s / 2.8 + 5.3, l / 6.0 - 3.1 ) ) * 0.35;
}
float gustDensity( float g ) { return mix( 1.0, 0.25 + 1.5 * smoothstep( 0.22, 0.78, g ), uGustAmt ); }
`;

/**
 * Per-fragment brightness cap: the premultiplied contribution (colour x alpha) of any particle stays
 * below the bloom threshold, so thin drops / streaks never turn into blooming sparkle specks.
 */
export const CAP_GLSL = /* glsl */`
uniform float uBrightCap;
vec3 capColor( vec3 col, float a ) {
  float m = max( col.r, max( col.g, col.b ) ) * a;
  return m > uBrightCap ? col * ( uBrightCap / m ) : col;
}
`;

/** Current-frame scene depth (core prepass; opaque + prepass-material foliage) for soft particles. */
export const DEPTH_GLSL = /* glsl */`
uniform sampler2D uSceneDepth;
uniform vec2 uCameraNearFar, uDepthResolution;
uniform float uUseDepth;
// distance from the camera along the unit world ray rd to the opaque scene at this pixel (1e6 = sky / no depth)
float sceneRayDist( vec3 rd ) {
  if ( uUseDepth < 0.5 ) return 1e6;
  float d = texture2D( uSceneDepth, gl_FragCoord.xy / uDepthResolution ).r;
  if ( d >= 0.999999 ) return 1e6;
  float n = uCameraNearFar.x, f = uCameraNearFar.y;
  float viewZ = 2.0 * n * f / ( f + n - ( d * 2.0 - 1.0 ) * ( f - n ) );
  vec3 fwd = - vec3( viewMatrix[ 0 ][ 2 ], viewMatrix[ 1 ][ 2 ], viewMatrix[ 2 ][ 2 ] );
  return viewZ / max( dot( rd, fwd ), 1e-3 );
}
// soft-particle factor for a fragment at world position wp: 0 where it touches geometry, 1 at >= range in front
float softDepth( vec3 wp, float range ) {
  vec3 v = wp - cameraPosition;
  float fd = length( v );
  return smoothstep( 0.0, range, sceneRayDist( v / max( fd, 1e-5 ) ) - fd );
}
`;

export const OCC_GLSL = RAIN_OCC_GLSL + /* glsl */`
#define WATER_Y ${WATER_Y.toFixed(4)}
// nearest-texel occluder height (no interpolation across roof edges)
float occNearest( vec2 xz ) {
  vec2 uv = vec2( ( xz.x - uRainOccBounds.x ) / uRainOccBounds.z, 1.0 - ( xz.y - uRainOccBounds.y ) / uRainOccBounds.w );
  if ( uRainOccValid < 0.5 || any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return -100.0;
  ivec2 sz = textureSize( uRainOccMap, 0 );
  ivec2 ij = clamp( ivec2( uv * vec2( sz ) ), ivec2( 0 ), sz - 1 );
  return texelFetch( uRainOccMap, ij, 0 ).r - 100.0;
}
// top surface rain can land on (water surface over the pond)
float surfaceY( vec2 xz ) { return max( occNearest( xz ), WATER_Y ); }
`;

// ------------------------------------------------------------------ shared uniforms
export function createShared(ctx) {
  const u = ctx.env.uniforms;
  if (ctx.params.has('wxglow')) GLOW_K = Number(ctx.params.get('wxglow')) || 0;
  const shared = {
    // env (shared objects, never copied)
    uTime: u.uTime, uDay: u.uDay, uNight: u.uNight, uRain: u.uRain, uWind: u.uWind,
    uFogColor: u.uFogColor, uSkyZenith: u.uSkyZenith, uSkyHorizon: u.uSkyHorizon,
    uRainOccMap: u.uRainOccMap, uRainOccBounds: u.uRainOccBounds, uRainOccValid: u.uRainOccValid,
    uSceneDepth: u.uSceneDepth, uCameraNearFar: u.uCameraNearFar, uDepthResolution: u.uDepthResolution,
    // weather-owned
    uUseDepth: { value: 0 },
    uBrightCap: { value: 0.6 },
    uLampPos: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector4(0, -1e4, 0, 1)) },
    uLampCol: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector3()) },
    uLampCount: { value: 0 },
    uLampEave: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector2(1e4, 1)) },
    uPixelAngle: { value: 0.001 },   // world size of one pixel at 1 m
    uT: { value: 0 },                // wrapped seconds (rain, splashes)
    uWindOff: { value: new THREE.Vector2() },   // integrated horizontal wind drift (m), wrapped
    uWindVel: { value: new THREE.Vector3() },   // current horizontal drift velocity of small drops (m/s)
    // r3b gusts: travel of the gust fronts downwind (m) and the contrast of the density field
    uGustOff: { value: 0 },
    uGustAmt: { value: 0.6 },
    // r3b camera shutter (s) the streaks are exposed for: 1/48 = 180 deg at 24 fps. The video mode can set
    // ctx.weather.shutter (e.g. shutter / subframes when it accumulates sub-frames itself).
    uShutter: { value: 1 / 48 },
    // r6: scene -> display exposure (renderer.toneMappingExposure x 2^fx camera AE EV) for display-referred glint caps
    uExpo: { value: 1 },
    // r3b lit hall front (lattice row zr = +2.8 between the gables, floor to the step tie beam)
    uGlowRect: { value: new THREE.Vector4(HALL.center[0] + HALL.colX[0] + 0.2, HALL.center[0] + HALL.colX[3] - 0.2, HALL.floorY + 0.15, HALL.floorY + (HALL.ties?.stepFang?.[0] ?? 3.6)) },
    uGlowPlane: { value: new THREE.Vector2(HALL.center[1] + (HALL.rowZ?.frontStep ?? 2.8), 1) },
    uGlowCol: { value: new THREE.Vector3() },
  };
  return shared;
}

const _v = new THREE.Vector3(), _sz = new THREE.Vector2();
// fallback for lamps registered without the interior flag: inside an enclosed hall room (not the porch)
const ROOM_RECTS = ['hall', 'study', 'bedroom', 'rearPassage'].map((k) => HALL.rooms[k]).filter(Boolean)
  .map((r) => [HALL.center[0] + r.xr[0] - 0.1, HALL.center[0] + r.xr[1] + 0.1, HALL.center[1] + r.zr[0] - 0.1, HALL.center[1] + r.zr[1] + 0.1]);
function inRoom(p) {
  if (p.y < HALL.floorY - 0.2 || p.y > HALL.floorY + 6) return false;
  for (const q of ROOM_RECTS) if (p.x > q[0] && p.x < q[1] && p.z > q[2] && p.z < q[3]) return true;
  return false;
}
// r3b: eave height of a sheltered lamp (cached per light): walk outward in 16 directions over the
// rain-occlusion map until the sky opens; the lowest roof height met just before the opening is the eave
// line the lamp's light passes under. Open-air lamps get 1e4 (never shadowed).
const _eave = new WeakMap();
function lampEave(ctx, L, p) {
  let e = _eave.get(L);
  if (e !== undefined && Math.abs(e.y - p.y) < 0.3) return e;
  const occ = ctx.rainOcc;
  let h = 1e4, rr = 1;
  if (occ) {
    const above = occ.heightAt(p.x, p.z);
    if (above > p.y + 0.15) {
      h = above; let rs = 0, nr = 0;
      for (let a = 0; a < 16; a++) {
        const dx = Math.cos(a * Math.PI / 8), dz = Math.sin(a * Math.PI / 8);
        let last = above, ro = 4.0;
        for (let r = 0.1; r <= 4.0; r += 0.1) {
          const hh = occ.heightAt(p.x + dx * r, p.z + dz * r);
          if (hh < p.y) { ro = r; break; }
          last = hh;
        }
        h = Math.min(h, last); rs += ro; nr++;
      }
      rr = Math.max(0.1, rs / nr);
    }
  }
  e = { y: p.y, h, r: rr };
  _eave.set(L, e);
  return e;
}
let GLOW_K = 0.32;   // ?wxglow= (set in createShared)
const WIND_WRAP = 1400;   // multiple of all volume sizes (x {0.8,1,1.2}) -> no visible pop
export function updateShared(ctx, shared, dt, t, env) {
  // lamps (positions can move: lanterns sway)
  const lamps = ctx.lights?.lamps || [];
  let n = 0;
  for (let i = 0; i < lamps.length && n < MAX_LAMPS; i++) {
    const L = lamps[i].light;
    // indoor candles / lamps never light the rain outside (particle lighting has no occlusion)
    if (!L || lamps[i].interior || L.intensity <= 1e-3) continue;
    L.getWorldPosition(_v);
    if (inRoom(_v)) continue;
    const range = L.distance > 0 ? L.distance : 25;
    shared.uLampPos.value[n].set(_v.x, _v.y, _v.z, 1 / (range * range));
    const ev = lampEave(ctx, L, _v); shared.uLampEave.value[n].set(ev.h, ev.r);
    shared.uLampCol.value[n].set(L.color.r * L.intensity, L.color.g * L.intensity, L.color.b * L.intensity);
    n++;
  }
  shared.uLampCount.value = n;
  // soft particles need the core prepass depth (absent with ?ao=0)
  shared.uUseDepth.value = env.uniforms.uSceneDepth.value ? 1 : 0;
  // keep particle contributions under the bloom threshold (post: 0.95 - 0.3 * lamps)
  shared.uBrightCap.value = (0.95 - 0.3 * env.lamps) * 0.72;
  // pixel footprint
  const cam = ctx.camera;
  ctx.renderer.getDrawingBufferSize(_sz);
  shared.uPixelAngle.value = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) / Math.max(1, _sz.y) / (cam.zoom || 1);
  // clocks (r6: kept in JS; the uniforms get the video's shutter-close lead added, see videoSub)
  const sh = ctx.weather?.shutter;
  const S = Number.isFinite(sh) && sh > 0 ? Math.min(sh, 0.1) : 1 / 48;
  const vs = videoSub(ctx, S, dt);
  const lead = vs ? vs.lead : 0;
  if (ctx.weather) ctx.weather.clockLead = lead;
  CLK.t = (CLK.t + dt) % 600;
  shared.uT.value = CLK.t + lead;
  const w = env.uniforms.uWind.value;
  const drift = w.z * (2.6 + 1.6 * w.w);   // m/s for drizzle-sized drops
  shared.uWindVel.value.set(w.x * drift, 0, w.y * drift);
  CLK.wx = (CLK.wx + w.x * drift * dt) % WIND_WRAP; CLK.wz = (CLK.wz + w.y * drift * dt) % WIND_WRAP;
  shared.uWindOff.value.set(CLK.wx + w.x * drift * lead, CLK.wz + w.y * drift * lead);
  // gust fronts run downwind at ~1.5-4 m/s (faster in a gust); the density contrast grows with the gust
  const gv = (1.5 + 2.5 * w.w) * Math.min(1, w.z / 0.3 + 0.2);
  CLK.gust = (CLK.gust + dt * gv) % 28672;
  shared.uGustOff.value = CLK.gust + gv * lead;
  shared.uGustAmt.value = 0.45 + 0.4 * w.w;
  shared.uShutter.value = vs ? vs.S : S;
  // lit hall front: mean radiance of the glowing lattice (paper ~ 0.35, frames dark) once the rooms are lit
  const gk = GLOW_K * env.lamps;
  shared.uGlowCol.value.set(1.0 * gk, 0.7 * gk, 0.4 * gk);
  // r6: display exposure for the glint caps
  let ev = 0;
  try { const cf = ctx.fx?.get?.('camera'); ev = cf ? (+cf.exposureEV || 0) : 0; } catch { ev = 0; }
  shared.uExpo.value = (ctx.renderer.toneMappingExposure || 1) * Math.pow(2, Math.max(-6, Math.min(6, ev)));
}

// r6 video 实时 preset: core/video/job.js renders N sub-frames per output frame, sets ctx.weather.shutter = S / N and steps
// the clock by exactly S / N between them (the first sub-frame's step also carries the closed-shutter gap), then
// averages the DISPLAY-referred sub-frames. Short per-sub-frame segments cannot reproduce the perceptual streak gain
// without clipping, so the weather HOLDS its clocks at the output frame's shutter-close time (lead = S/N x (N - k - 0.5)
// at sub-frame k) and exposes the full S: every sub-frame draws the identical real-time streak -> one streak per
// exposure, never N stacked segments (the camera's own motion within the frame still blurs it). N = 1 + the run of
// equal steps in the previous output frame (job default 16 before the first full frame). A 360 deg shutter (no gap,
// all steps equal) cannot be split: it falls back to the plain S / N segments.
const CLK = { t: 0, wx: 0, wz: 0, gust: 0 };
const SUB = { k: -1, n: 0 };
function videoSub(ctx, s, dt) {
  if (!ctx.video?.busy || !(s < 1 / 150) || ctx.params.get('wxvhold') === '0') { SUB.k = -1; SUB.n = 0; return null; }   // ?wxvhold=0: A/B
  const eq = dt > 0 && Math.abs(dt - s) <= s * 1e-3;
  if (eq && SUB.k >= 0) SUB.k++;
  else { if (SUB.k > 0) SUB.n = SUB.k + 1; SUB.k = 0; }
  const n = SUB.n > 0 ? SUB.n : 16;
  if (SUB.k >= n) return null;
  return { k: SUB.k, n, S: Math.min(n * s, 0.1), lead: s * (n - SUB.k - 0.5) };
}

/** A unit quad for instanced sprites: corners x∈{-1,1}, y∈{0,1} (or {-1,1} with centered=true). */
export function quadGeometry(centered = false) {
  const g = new THREE.InstancedBufferGeometry();
  const y0 = centered ? -1 : 0;
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, y0, 0, 1, y0, 0, -1, 1, 0, 1, 1, 0], 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  return g;
}

/** Common ShaderMaterial setup: fog, transparency, no depth write. */
export function particleMaterial(THREE_, { uniforms, vertexShader, fragmentShader, blending, depthTest = true, side }) {
  const m = new THREE_.ShaderMaterial({
    uniforms: { ...THREE_.UniformsUtils.clone(THREE_.UniformsLib.fog), ...uniforms },
    vertexShader, fragmentShader,
    transparent: true, depthWrite: false, depthTest, fog: true,
    blending: blending ?? THREE_.NormalBlending,
    side: side ?? THREE_.DoubleSide,
  });
  return m;
}

/**
 * Particle mesh flags. taa: true = transient TAA layer (falling rain, drips, splashes: anything that moves
 * a pixel or more per frame must not be accumulated); false = stays in the normal accumulation (slow, soft
 * mist and glow). CONTRACT 11.3.
 */
export function tagParticles(ctx, obj, taa) {
  // noReflect (r3): the camera-following volumes, the mist march and the soft-depth fades are all built for
  // the main camera; in the pond's planar reflection they were wrong AND cost a second program each
  ctx.tag(obj, { noAO: true, noRainOcc: true, noShadow: true, noReflect: true });
  obj.frustumCulled = false;
  if (taa !== undefined) obj.userData.taaLayer = !!taa;
  return obj;
}
