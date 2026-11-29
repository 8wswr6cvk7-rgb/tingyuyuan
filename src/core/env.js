// Time of day, overcast rainy sky, sun/moon light, fog, image-based lighting.
// Exposes ctx.env (state + shared uniforms). Other modules READ env; only UI/env writes.
import * as THREE from 'three';
import { clamp, smoothstep, lerp } from './util.js';

// ---------------------------------------------------------------------------- sky shader
const SKY_VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize( position );
  vec4 p = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  gl_Position = p.xyww;   // at far plane
}`;
const SKY_FRAG = /* glsl */`
uniform vec3 uZenith, uHorizon, uGround, uSunDir, uSunColor, uMoonDir;
uniform float uSunGlow, uMoonGlow, uTime, uCloudCover, uIsEnv, uSunPatch, uRain, uShafts, uStruct, uBands, uGrad;
// round 6 (r6_core_misc): cloud-base deck scale / horizon offset, thick / thin contrast, mid-scale mottle, fractus,
// visible-band boost, pixel footprint (rad / px) for analytic band-limiting
uniform float uScud, uSkyF, uSkyB, uSeam, uScudCov, uMlo, uMhi, uMid, uPixAng, uHzK;
varying vec3 vDir;
float hash( vec2 p ) { p = fract( p * vec2( 123.34, 456.21 ) ); p += dot( p, p + 45.32 ); return fract( p.x * p.y ); }
float vnoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( hash( i ), hash( i + vec2( 1, 0 ) ), u.x ), mix( hash( i + vec2( 0, 1 ) ), hash( i + vec2( 1, 1 ) ), u.x ), u.y );
}
float fbm3( vec2 p ) { float s = 0.0, a = 0.5; for ( int i = 0; i < 3; i ++ ) { s += a * vnoise( p ); p = p * 2.07 + 9.7; a *= 0.5; } return s / 0.875; }
// band-limited fbm: octaves finer than ~2 px fade to their mean (no shimmer where the cloud-base projection
// compresses toward the horizon); fw = screen footprint of p
float fbmAA( vec2 p, float fw ) {
  float s = 0.0, a = 0.5;
  for ( int i = 0; i < 6; i ++ ) { float k = 1.0 - smoothstep( 0.18, 0.45, fw ); s += a * mix( 0.5, vnoise( p ), k ); p = p * 2.03 + 17.1; fw *= 2.03; a *= 0.5; }
  return s / 0.984;
}
// screen footprint of p = d.xz / ( h + b ) * k for a pixel of angular size pa (analytic, no screen derivatives:
// the same code runs inside the path tracer's bounce loop, where derivatives are undefined)
float skyFw( float k, float hb, float b, float pa ) { float q = 1.0 / ( hb + b ); return k * pa * max( q, q * q ); }
// round 6: nimbostratus thickness at a cloud-base plane point (domain-warped, band-limited 5 octaves)
float deckT5( vec2 dk, float fw ) {
  vec2 wq = vec2( fbm3( dk * 0.6 + vec2( 4.1, 1.7 ) ), fbm3( dk * 0.6 + vec2( -2.3, 5.9 ) ) ) - 0.5;
  vec2 p = dk * 1.25 + wq * 1.1 + 1.3; fw *= 1.25;
  float s = 0.0, a = 0.5;
  for ( int i = 0; i < 5; i ++ ) { float k = 1.0 - smoothstep( 0.18, 0.45, fw ); s += a * mix( 0.5, vnoise( p ), k ); p = p * 2.07 + 9.7; fw *= 2.07; a *= 0.5; }
  return s / 0.96875;
}
void main() {
  vec3 d = normalize( vDir );
  float h = d.y;
  float hb = max( h, 0.0 );
  vec3 col = mix( uHorizon, uZenith, pow( clamp( h, 0.0, 1.0 ), 0.5 ) );
  vec2 wd = vec2( 0.80, 0.60 );
  vec2 dh = normalize( d.xz + 1e-5 );
  float deck = uCloudCover * smoothstep( -0.02, 0.06, h );
  // (0) fine cloud texture (r3), now on a bounded projection and band-limited: the r3 6-octave fbm on d.xz / h
  //     reached ~1000 cycles per radian near the horizon and shimmered frame to frame (film flicker)
  float pa = mix( uPixAng, 0.0061, uIsEnv );                              // rad per pixel (PMREM: 256^2 cube face)
  vec2 uv = d.xz / ( hb + 0.06 ) * 0.55;
  vec2 drift = vec2( uTime * 0.0045, uTime * 0.0018 );
  float fwu = skyFw( 0.55, hb, 0.06, pa );
  float c1 = fbmAA( uv * 0.9 + drift, fwu * 0.9 );
  float c2 = fbmAA( uv * 2.6 - drift * 1.7 + c1, fwu * 2.6 );
  float dens = smoothstep( 0.25, 0.85, c1 * 0.65 + c2 * 0.45 );
  float horizonFade = smoothstep( 0.0, 0.22, h );
  col = mix( col, col * mix( 0.80, 1.06, c2 ), uCloudCover * horizonFade * ( 0.55 + 0.45 * dens ) );
  // (1) NIMBOSTRATUS FROM BELOW: deck thickness on a cloud-base plane with a soft horizon offset uSkyB (masses keep
  //     ~1/4 of their overhead size at the horizon, so eye-level frames see whole masses, not grain), two scales:
  //     large masses (T) and a mid-scale mottle (T2, own slow shear) so every patch of sky carries form
  vec2 dk = d.xz / ( hb + uSkyB ) * uSkyF + wd * ( uTime * 0.005 );
  float fwk = skyFw( uSkyF, hb, uSkyB, pa );
  float T = deckT5( dk, fwk );
  float T2 = deckT5( dk * 2.2 + vec2( 11.7, -3.2 ) + vec2( 0.6, 0.8 ) * ( uTime * 0.004 ), fwk * 2.2 );
  float mA = smoothstep( uMlo, uMhi, T ) * 2.0 - 1.0;
  float mB = smoothstep( 0.36, 0.66, T2 ) * 2.0 - 1.0;
  float m = clamp( mA + uMid * mB * ( 0.55 + 0.45 * ( 1.0 - abs( mA ) ) ), -1.0, 1.0 );   // -1 thin (lighter) .. +1 thick (darker)
  // the visible band (h 0.1-0.4: 6-24 deg, what eye-level frames see over walls and crowns) sits in the bright part
  // of the gradient where the AgX shoulder and the rain haze flatten it: give it more linear contrast (uHzK)
  float sK = deck * ( 1.0 + uHzK * smoothstep( 0.02, 0.12, h ) * ( 1.0 - smoothstep( 0.20, 0.50, h ) ) );
  col *= 1.0 + sK * ( uSeam * max( -m, 0.0 ) - uStruct * max( m, 0.0 ) * ( 0.7 + 0.3 * max( m, 0.0 ) ) );
  col *= mix( vec3( 1.0 ), vec3( 0.965, 0.975, 1.015 ), deck * max( m, 0.0 ) );   // thick parts slightly cooler
  // (2) rain bands stretched along the drift
  vec2 buv = vec2( dot( dk, wd ) * 0.8, dot( dk, vec2( -wd.y, wd.x ) ) * 2.6 ) + vec2( uTime * 0.002, 0.0 );
  float band = smoothstep( 0.52, 0.78, fbm3( buv - 1.3 ) ) * ( 0.55 + 0.45 * max( m, 0.0 ) );
  col *= mix( vec3( 1.0 ), vec3( 0.90, 0.915, 0.95 ), uBands * deck * band );
  // (3) fractus / pannus: a lower, faster layer of ragged darker fragments, low in the sky
  vec2 sk = d.xz / ( hb + uSkyB * 0.8 ) * uSkyF * 1.7 + wd * ( uTime * 0.016 );
  vec2 sw = vec2( fbm3( sk * 0.7 + 3.3 ), fbm3( sk * 0.7 - 6.1 ) ) - 0.5;
  float S = fbmAA( sk + sw * 1.2 + vec2( 7.3, 2.1 ), skyFw( uSkyF * 1.7, hb, uSkyB * 0.8, pa ) );
  float scud = smoothstep( uScudCov - 0.05, uScudCov + 0.05, S + 0.05 * m ) * smoothstep( 0.0, 0.05, h ) * ( 1.0 - 0.7 * smoothstep( 0.25, 0.7, h ) );
  col *= 1.0 - uScud * scud;
  // (4) rain shafts: soft slanted veils hanging under the thick deck, from the horizon up into the visible band
  //     (h ~0.1-0.3 is the sky eye-level frames see over the walls and crowns)
  float az = atan( d.z, d.x );
  vec2 dk0 = dh * ( 0.976 / ( 0.22 + uSkyB ) * uSkyF ) + wd * ( uTime * 0.005 );
  float T0 = deckT5( dk0, 0.976 / ( 0.22 + uSkyB ) * uSkyF * pa );                    // the deck above the veil
  float under = smoothstep( 0.44, 0.60, T0 );
  float sl = az + h * 0.35;                                               // slanted with the wind
  float broad = smoothstep( 0.30, 0.72, vnoise( vec2( sl * 9.0 + uTime * 0.006, 0.5 ) ) );   // a few veils per view
  float fine = vnoise( vec2( sl * 44.0 - uTime * 0.012, 2.0 ) ) * 0.6 + vnoise( vec2( sl * 120.0 + uTime * 0.02, 5.0 ) ) * 0.4;
  float vfade = smoothstep( -0.03, 0.01, h ) * ( 1.0 - smoothstep( 0.08, 0.36, h ) );
  float shaft = under * broad * mix( 0.5, 1.0, fine ) * vfade * uShafts;
  col = mix( col, col * vec3( 0.76, 0.80, 0.88 ), shaft );
  float thick = m;
  // the hidden sun: a broad brighter, warmer patch of cloud toward its azimuth (overcast, no disc)
  float sd = max( dot( d, uSunDir ), 0.0 );
  vec2 shz = normalize( uSunDir.xz + 1e-5 );
  float azs = max( dot( dh, shz ), 0.0 );
  float sunPatchK = 0.65 * pow( sd, 2.2 ) + 0.35 * pow( azs, 2.5 ) * ( 1.0 - smoothstep( 0.0, 0.6, h ) );
  col *= 1.0 + uSunPatch * sunPatchK * vec3( 1.0, 0.97, 0.90 ) * ( 1.0 - 0.5 * max( thick, 0.0 ) );
  // sun / moon diffusing through cloud (the tight core is eaten by rain)
  col += uSunColor * uSunGlow * ( 0.18 * pow( sd, 4.0 ) + 0.35 * pow( sd, 32.0 ) * ( 1.0 - 0.8 * uRain ) ) * ( 1.0 - 0.5 * dens );
  float md = max( dot( d, uMoonDir ), 0.0 );
  vec2 mhz = normalize( uMoonDir.xz + 1e-5 );
  float azm = max( dot( dh, mhz ), 0.0 );
  // moonlit cloud: a brighter patch and silvered cloud edges around the moon's azimuth (motivates the moon key)
  float mpatch = 0.020 * pow( md, 3.0 ) + 0.010 * pow( azm, 4.0 ) * ( 1.0 - smoothstep( 0.0, 0.5, h ) ) + 0.012 * pow( md, 8.0 ) * ( 0.4 + 0.6 * ( 1.0 - dens ) );
  col += vec3( 0.55, 0.66, 0.95 ) * uMoonGlow * ( mpatch + 0.05 * pow( md, 24.0 ) + 0.35 * pow( md, 400.0 ) * ( 1.0 - dens ) );
  // round 5: view-only graduated ND (a cinematographer's grad filter): by day the sky above the horizon sits
  // ~0.45 EV lower (uGrad) so white plaster and roof silhouettes read against it. The PMREM (uIsEnv = 1)
  // keeps the physical sky radiance: scene lighting and IBL are unchanged.
  col *= mix( 1.0, uGrad, smoothstep( -0.01, 0.24, h ) * ( 1.0 - uIsEnv ) );
  // below horizon -> wet ground / distant haze
  col = mix( col, uGround, smoothstep( 0.0, -0.12, h ) );
  gl_FragColor = vec4( max( col, 0.0 ), 1.0 );
}`;

// --------------------------------------------------------------------------- palettes
// Keyed by sun elevation (degrees). Linear-light colours, overcast drizzle.
// Night is moonlit through thin cloud: dark, but cool and readable (wet surfaces pick up a blue sheen).
const KEYS = [
  { e: -18, zen: [0.0085, 0.0125, 0.030], hor: [0.019, 0.025, 0.046], fog: [0.015, 0.020, 0.036], gnd: [0.006, 0.007, 0.010], ring: [0.0035, 0.0042, 0.0065] },
  { e: -9,  zen: [0.012, 0.018, 0.040],   hor: [0.030, 0.036, 0.062], fog: [0.024, 0.030, 0.050], gnd: [0.008, 0.009, 0.012], ring: [0.005, 0.006, 0.009] },
  { e: -4,  zen: [0.040, 0.055, 0.110],   hor: [0.105, 0.108, 0.150], fog: [0.080, 0.086, 0.118], gnd: [0.020, 0.021, 0.026], ring: [0.012, 0.013, 0.017] },
  // round 3: blue-hour dusk (cooler, darker zenith and fog, only a faintly warm horizon) so lit windows pop
  { e: 1.5, zen: [0.130, 0.155, 0.225],   hor: [0.360, 0.315, 0.300], fog: [0.215, 0.228, 0.268], gnd: [0.052, 0.051, 0.054], ring: [0.030, 0.031, 0.035] },
  { e: 5,   zen: [0.200, 0.240, 0.330],   hor: [0.480, 0.450, 0.445], fog: [0.320, 0.338, 0.385], gnd: [0.075, 0.075, 0.078], ring: [0.045, 0.048, 0.052] },
  { e: 12,  zen: [0.390, 0.440, 0.510],   hor: [0.660, 0.670, 0.680], fog: [0.520, 0.540, 0.560], gnd: [0.115, 0.115, 0.110], ring: [0.070, 0.075, 0.070] },
  { e: 30,  zen: [0.480, 0.540, 0.610],   hor: [0.760, 0.780, 0.800], fog: [0.590, 0.630, 0.660], gnd: [0.135, 0.135, 0.130], ring: [0.085, 0.092, 0.085] },
];
function samplePalette(e) {
  if (e <= KEYS[0].e) return KEYS[0];
  if (e >= KEYS[KEYS.length - 1].e) return KEYS[KEYS.length - 1];
  let i = 0; while (KEYS[i + 1].e < e) i++;
  const a = KEYS[i], b = KEYS[i + 1], t = smoothstep(a.e, b.e, e);
  const m = (k) => a[k].map((v, j) => lerp(v, b[k][j], t));
  return { zen: m('zen'), hor: m('hor'), fog: m('fog'), gnd: m('gnd'), ring: m('ring') };
}

const SHICHEN = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
export function shichen(t) { return SHICHEN[Math.floor(((t + 1) % 24) / 2)] + '时'; }

// sun path: sunrise 5.3h, sunset 18.9h (early summer, 梅雨)
const RISE = 5.3, SET = 18.9, NOON_ELEV = 70, NIGHT_DEPTH = 42;
export function sunElevation(t) {
  t = ((t % 24) + 24) % 24;
  if (t >= RISE && t <= SET) return NOON_ELEV * Math.sin(Math.PI * (t - RISE) / (SET - RISE));
  const nightLen = 24 - (SET - RISE);
  const nf = ((t - SET + 24) % 24) / nightLen;
  return -NIGHT_DEPTH * Math.sin(Math.PI * nf);
}

// ---------------------------------------------------------------------------- Env
export class Env {
  constructor(ctx, opts = {}) {
    this.ctx = ctx;
    this.time = opts.time ?? 14.0;        // hours [0,24)
    this.rain = opts.rain ?? 0.55;        // 0 = rain stopped (雨歇, still dripping), 1 = steady rain
    this.rainTarget = this.rain;
    this.wetness = 1.0;                   // surfaces soaked (stays high in 雨歇)
    this.windDir = new THREE.Vector2(0.8, 0.45).normalize();
    this.windStrength = 0.35;
    this.transition = null;               // {path:[hours...], t, dur}
    this.sunDir = new THREE.Vector3();
    this.moonDir = new THREE.Vector3(-0.42, 0.72, 0.55).normalize();
    this.lightDir = new THREE.Vector3();
    this.day = 1; this.night = 0; this.dusk = 0; this.lamps = 0; this.exposure = 1;
    this.listeners = [];
    this._frame = 0;
    this._lastLightDir = new THREE.Vector3();
    // Shared uniforms — plug these objects directly into custom shaders (do not copy values).
    this.uniforms = {
      uTime: { value: 0 },
      uDay: { value: 1 },             // 0 night .. 1 full day
      uNight: { value: 0 },
      uLamps: { value: 0 },           // lamps-on factor
      uRain: { value: this.rain },    // rain intensity (falling drops)
      uWetness: { value: this.wetness },
      uWind: { value: new THREE.Vector4(this.windDir.x, this.windDir.y, this.windStrength, 0) }, // dir.xz, strength, gust
      uSunDir: { value: this.lightDir },
      uFogColor: { value: new THREE.Color() },
      uSkyZenith: { value: new THREE.Color() },
      uSkyHorizon: { value: new THREE.Color() },
      // rain occlusion height map (top-down), filled after modules build — see core/rainocc.js
      uRainOccMap: { value: null },
      uRainOccBounds: { value: new THREE.Vector4(-30, -24, 60, 48) }, // minX, minZ, sizeX, sizeZ
      uRainOccValid: { value: 0 },
      // ground-plane planar reflection (filled by the water module) for puddles on ~flat ground
      uGroundReflMap: { value: null },
      uGroundReflMatrix: { value: new THREE.Matrix4() },   // world -> reflection texture UV (projective)
      uGroundReflY: { value: 0.0 },                        // plane height
      uGroundReflValid: { value: 0 },
      // current-frame scene depth (opaque + foliage), filled by core/post.js prepass
      uSceneDepth: { value: null },
      uCameraNearFar: { value: new THREE.Vector2(0.05, 4000) },
      uDepthResolution: { value: new THREE.Vector2(1, 1) },
      // round 3: the height fog's parameters as shared uniforms (= scene.fog.near / .far, see core/fog.js):
      // density (1/m at y = 0) and height falloff (1/m), so FX / modules co-tune their mist with the fog
      uFogDensity: { value: 0.003 },
      uFogFalloff: { value: 0.1 },
      // round 3: 0..1 how far the camera is inside a registered interior volume (hall rooms), smoothed
      uInterior: { value: 0 },
    };
    // Interior volumes (world AABBs) for interior exposure: the hall's rooms are registered here from the
    // layout; modules may add more with ctx.addInteriorVolume(min, max, {weight, soft, name}) (see main.js).
    this.interiorVolumes = [];
    this.interior = 0;                    // smoothed camera-inside factor 0..1 (max over volumes, x their weight)
    this.exposureIntentEV = 0;            // deliberate exposure offset (blue-hour dusk) that survives fx camera AE
    // extra lift (EV) for fx camera's eye adaptation while the camera is inside a daylit interior volume (see update)
    this.interiorEV = ctx.params?.has('intev') ? parseFloat(ctx.params.get('intev')) : 0.1;
    this.interiorLiftEV = 0;
    const H = ctx.layout?.HALL;
    if (H) {
      const x0 = H.center[0] + H.colX[0], x1 = H.center[0] + H.colX[3];
      const zf = H.center[1] + H.openings.frontDoors.zr, zr = H.center[1] + H.rowZ.rearEave;
      // full inside 0.1 m behind the 隔扇 line, zero 0.3 m out on the porch; rear: zero 0.3 m outside the rear wall
      this.interiorVolumes.push({ name: 'hall', min: [x0, H.floorY - 0.2, zr - 0.3], max: [x1, H.floorY + 5.6, zf + 0.3], soft: [0.3, 0.8, 0.4], weight: 1 });
    }
    this._buildSky();
    this._buildLights();
    this._pmrem = new THREE.PMREMGenerator(ctx.renderer);
    this._envRT = null;
    this._envDirty = true;
    this._envTimer = 0;
    this._lastEnvKey = '';
    this.update(0, true);
  }

  _buildSky() {
    const uniforms = {
      uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uGround: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color(1, 0.95, 0.9) },
      uMoonDir: { value: this.moonDir }, uSunGlow: { value: 1 }, uMoonGlow: { value: 0 },
      uTime: this.uniforms.uTime, uCloudCover: { value: 0.9 }, uIsEnv: { value: 0 },
      // round 3: hidden-sun cloud patch strength, rain (eats the tight sun core), horizon rain-shaft strength
      uSunPatch: { value: 0 }, uRain: this.uniforms.uRain, uShafts: { value: 0 },
      uStruct: { value: 0.24 }, uBands: { value: 0.0 }, uGrad: { value: 1.0 },   // round 5: cloud structure, rain bands, view grad
      // round 6: nimbostratus seen from below (see SKY_FRAG): deck scale uSkyF / horizon offset uSkyB (masses keep ~1/4
      // of their overhead size at the horizon), thick-darker uStruct / thin-lighter uSeam over the uMlo..uMhi band of
      // the thickness field, mid-scale mottle uMid, fractus uScud / uScudCov, visible-band (6-24 deg) boost uHzK,
      // pixel footprint uPixAng (rad / px, analytic band-limiting: the path tracer runs this code, so no fwidth)
      uSkyF: { value: 1.0 }, uSkyB: { value: 0.28 }, uSeam: { value: 0.24 }, uMlo: { value: 0.38 }, uMhi: { value: 0.64 },
      uMid: { value: 0.6 }, uScud: { value: 0.3 }, uScudCov: { value: 0.58 }, uHzK: { value: 0.4 }, uPixAng: { value: 0.0012 },
    };
    this.skyUniforms = uniforms;
    const mat = new THREE.ShaderMaterial({
      uniforms, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
      side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), mat);
    this.sky.scale.setScalar(1500);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1000;
    this.sky.name = 'sky';
    this.sky.userData.noAO = true; this.sky.userData.noRainOcc = true;
    this.ctx.scene.add(this.sky);
    // env scene for PMREM: sky + a dark "surroundings" band (garden walls, trees, roofs) up to ~12°
    // elevation, so wet stone / puddles / lacquer reflect a bright sky over a dark horizon, not flat grey.
    this.envScene = new THREE.Scene();
    const envSky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
    envSky.scale.setScalar(100);
    this.envScene.add(envSky);
    const ringGeo = new THREE.CylinderGeometry(60, 60, 1, 64, 6, true);
    // band from slightly below horizon to a ragged top (tree/roof silhouettes) ~6..16°
    const p = ringGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i) + 0.5; // 0..1
      const ang = Math.atan2(p.getZ(i), p.getX(i));
      const top = 60 * Math.tan((9 + 5 * Math.sin(ang * 5.0) + 3 * Math.sin(ang * 13.0 + 1.0)) * Math.PI / 180);
      p.setY(i, -8 + y * (top + 8));
    }
    ringGeo.computeVertexNormals();
    this.envRingMat = new THREE.MeshBasicMaterial({ color: 0x111111, side: THREE.BackSide, fog: false });
    this.envScene.add(new THREE.Mesh(ringGeo, this.envRingMat));
  }

  _buildLights() {
    const scene = this.ctx.scene;
    const L = new THREE.DirectionalLight(0xffffff, 2);
    L.castShadow = true;
    const smSize = this.ctx.quality?.shadowSize ?? 2048;
    L.shadow.mapSize.set(smSize, smSize);
    const c = L.shadow.camera; c.left = -42; c.right = 42; c.top = 34; c.bottom = -34; c.near = 1; c.far = 240;
    L.shadow.bias = -0.0003; L.shadow.normalBias = 0.03; L.shadow.radius = this.ctx.quality?.shadowRadius ?? 3;
    L.shadow.intensity = 0.6;
    L.shadow.autoUpdate = false;           // refreshed by policy in update() (light moves / foliage sway)
    L.shadow.needsUpdate = true;
    L.target.position.set(0, 0, 0);
    scene.add(L, L.target);
    this.dirLight = L;
  }

  // -------------------------------------------------- public API
  /** Animate to night (≈20:30) or day (≈14:00). Pressed during a transition it reverses that transition. */
  toggleDayNight() {
    if (this.transition) { this.transition.dir = -this.transition.dir; return; }
    this.goTo(this.day > 0.5 ? 20.5 : 14.0);
  }
  /**
   * Transition to `target` hours. Progress is re-parameterised so the screen time is spent where the light
   * changes: ~80 % between +20° and -12° sun elevation, the lamp-lighting band +12°..-3° slowest, and the
   * flat parts (high day > 25°, deep night < -14°) passed quickly, so the first second after a click already
   * shows change. If a transition is running: asking for where it is already heading does nothing; asking
   * for the state it came from (same side of the horizon as its origin) REVERSES it along the same path
   * (round 3: previously a reversal went the long way through the whole night).
   */
  goTo(target) {
    const tr = this.transition;
    if (tr) {
      const circ = (a, b) => { const x = (((a - b) % 24) + 24) % 24; return Math.min(x, 24 - x); };
      const last = tr.hrs[tr.hrs.length - 1], first = tr.hrs[0];
      const heading = tr.dir > 0 ? last : first, origin = tr.dir > 0 ? first : last;
      if (circ(heading, target) < 0.25) return;
      const eo = sunElevation(origin), et = sunElevation(target);
      if ((eo > 0) === (et > 0)) { tr.dir = -tr.dir; return; }
    }
    let to = target; while (to <= this.time + 0.01) to += 24;
    const from = this.time, N = 900;
    const w = [], hrs = [];
    let acc = 0;
    for (let i = 0; i <= N; i++) {
      const h = from + (to - from) * i / N; hrs.push(h);
      const e = sunElevation(h);
      const weight = 0.015 + 0.335 * smoothstep(-17, -12, e) * (1 - smoothstep(20, 28, e))
        + 2.6 * Math.exp(-Math.pow((e - 6.0) / 6.0, 2)) + 0.6 * Math.exp(-Math.pow((e + 6) / 4, 2));
      if (i > 0) acc += weight; w.push(acc);
    }
    for (let i = 0; i <= N; i++) w[i] /= acc;
    const hours = to - from;
    this.transition = { hrs, cdf: w, t: 0, dir: 1, dur: 6.5 + 0.30 * Math.min(hours, 14) };
  }
  setTime(t) { this.transition = null; this.time = ((t % 24) + 24) % 24; this._envDirty = true; }
  setRain(r) { this.rainTarget = clamp(r, 0, 1); }
  get isDay() { return this.day > 0.5; }
  onChange(fn) { this.listeners.push(fn); }

  _transitionTime(k) { // inverse CDF lookup
    const { hrs, cdf } = this.transition;
    let lo = 0, hi = cdf.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cdf[mid] < k) lo = mid; else hi = mid; }
    const t = (k - cdf[lo]) / Math.max(1e-6, cdf[hi] - cdf[lo]);
    return hrs[lo] + (hrs[hi] - hrs[lo]) * t;
  }

  // -------------------------------------------------- per frame
  update(dt, force = false) {
    const u = this.uniforms;
    u.uTime.value += dt;
    this._frame++;
    if (this.transition) {
      const tr = this.transition; tr.t = clamp(tr.t + tr.dir * dt / tr.dur, 0, 1);
      // trapezoid ease: short 12 % acceleration / deceleration ramps, constant speed between (a cosine ease
      // spent the first seconds nearly still); a reversal flips the direction at the current point
      const a = 0.12, v = 1 / (1 - a), x = tr.t;
      const k = x < a ? v * x * x / (2 * a) : x > 1 - a ? 1 - v * (1 - x) * (1 - x) / (2 * a) : v * (x - a / 2);
      this.time = ((this._transitionTime(clamp(k, 0, 1)) % 24) + 24) % 24;
      if ((tr.dir > 0 && tr.t >= 1) || (tr.dir < 0 && tr.t <= 0)) this.transition = null;
      this._envDirty = true;
    }
    this.rain += (this.rainTarget - this.rain) * Math.min(1, dt * 0.35);
    // wetness lingers after rain stops
    const wetGoal = 0.74 + 0.26 * smoothstep(0.0, 0.4, this.rain);
    this.wetness += (wetGoal - this.wetness) * Math.min(1, dt * 0.05);
    if (force) this.wetness = wetGoal;

    const t = this.time;
    const elevDeg = sunElevation(t);
    let dayFrac;
    if (t >= RISE && t <= SET) dayFrac = (t - RISE) / (SET - RISE);
    else { const nf = ((t - SET + 24) % 24) / (24 - (SET - RISE)); dayFrac = nf < 0.5 ? 1 + nf * 0.6 : (nf - 1) * 0.6; }
    // azimuth: rises east (+x), noon south (+z), sets west (-x)
    const az = Math.PI * clamp(dayFrac, -0.25, 1.25);
    const er = elevDeg * Math.PI / 180;
    this.sunDir.set(Math.cos(az) * Math.cos(er), Math.sin(er), Math.sin(az) * Math.cos(er) * 0.85).normalize();
    this.sunElev = elevDeg;

    this.day = smoothstep(-5, 8, elevDeg);
    this.night = 1 - smoothstep(-10, -2, elevDeg);
    this.dusk = Math.exp(-Math.pow((elevDeg - 1.0) / 7, 2));
    this.lamps = 1 - smoothstep(1, 12, elevDeg);    // windows/lanterns glow already through the overcast dusk
    u.uDay.value = this.day; u.uNight.value = this.night; u.uLamps.value = this.lamps;
    u.uRain.value = this.rain; u.uWetness.value = this.wetness;
    const gust = 0.5 + 0.5 * Math.sin(u.uTime.value * 0.23) * Math.sin(u.uTime.value * 0.61 + 1.3);
    u.uWind.value.set(this.windDir.x, this.windDir.y, this.windStrength * (0.75 + 0.25 * this.rain), gust);

    const P = samplePalette(elevDeg);
    const sk = this.skyUniforms;
    sk.uZenith.value.setRGB(...P.zen); sk.uHorizon.value.setRGB(...P.hor); sk.uGround.value.setRGB(...P.gnd);
    sk.uSunDir.value.copy(this.sunDir);
    // rain eats the low sun: in steady drizzle the dusk sun is a diffuse brightening, never a disc / hard key
    const rainK = smoothstep(0.1, 0.4, this.rain);
    sk.uSunGlow.value = smoothstep(-6, 3, elevDeg) * (0.6 + 0.8 * this.dusk) * (1 - 0.6 * this.rain);
    sk.uSunColor.value.setRGB(1.0, lerp(0.93, 0.62, this.dusk), lerp(0.86, 0.45, this.dusk));
    sk.uSunPatch.value = 0.24 * smoothstep(-4, 4, elevDeg);                   // brighter, warmer cloud toward the sun (r5: 0.14 -> 0.24, broader)
    // r6: nimbostratus deck from below, thick parts up to -50 % / thin seams +24 % (scene-linear) by day: +-15-20 % on
    // screen in the 6-24 deg band eye-level frames see (r5's +-28 % read as a flat sheet through the AgX shoulder)
    sk.uStruct.value = 0.50 * (0.55 + 0.45 * this.day);
    sk.uSeam.value = 0.24 * (0.55 + 0.45 * this.day);
    sk.uScud.value = 0.30 * (0.6 + 0.4 * this.day) * (0.5 + 0.5 * smoothstep(0.1, 0.5, this.rain));
    {
      const cam = this.ctx.camera, cvh = this.ctx.renderer?.domElement?.height || 1080;
      if (cam && cam.isPerspectiveCamera) sk.uPixAng.value = 2 * Math.tan(cam.fov * Math.PI / 360) / (cam.zoom || 1) / Math.max(1, cvh);
    }
    sk.uBands.value = smoothstep(0.1, 0.5, this.rain) * (0.5 + 0.5 * this.day); // r5: darker rain bands in drizzle
    sk.uGrad.value = lerp(1.0, Math.pow(2, -0.62), this.day);                // r5: view-only grad ND, -0.62 EV scene-linear by day (~-0.3 EV on screen through the AgX shoulder)
    sk.uShafts.value = smoothstep(0.12, 0.5, this.rain) * (0.35 + 0.65 * smoothstep(-6, 6, elevDeg));
    sk.uMoonGlow.value = this.night;
    sk.uCloudCover.value = 0.75 + 0.2 * this.rain;
    u.uSkyZenith.value.copy(sk.uZenith.value); u.uSkyHorizon.value.copy(sk.uHorizon.value);
    this.envRingMat.color.setRGB(...P.ring);

    // directional: soft overcast sun by day, cool moon by night (swap direction when dim)
    const L = this.dirLight;
    const lowRainSun = 1 - 0.85 * rainK * (1 - smoothstep(8, 14, elevDeg));  // round 3: x0.15 below 8° in rain
    const sunI = 2.6 * smoothstep(-2, 12, elevDeg) * (1 - 0.3 * this.rain) * (1 - 0.35 * this.dusk * smoothstep(8, 0, elevDeg)) * lowRainSun;
    const moonI = 0.47 * this.night;       // round 3: +40 % moon key; r5: +30 % more (0.364 -> 0.47): lit crowns read
    const useSun = elevDeg > -3;
    this.lightDir.copy(useSun ? (elevDeg < 4 ? this.sunDir.clone().setY(Math.max(this.sunDir.y, 0.07)).normalize() : this.sunDir) : this.moonDir);
    L.intensity = useSun ? sunI : moonI;
    if (useSun) L.color.setRGB(1.0, lerp(0.95, 0.66, this.dusk), lerp(0.9, 0.48, this.dusk));
    else L.color.setRGB(0.50, 0.62, 1.0);
    L.shadow.intensity = useSun ? lerp(0.45, 0.68, smoothstep(5, 30, elevDeg)) : 0.45;
    // tiered shadow refresh policy: only re-render when sun/moon moved (or low-cadence on high/ultra)
    const rf = this.ctx.quality?.shadowRefreshEvery ?? 0;
    if (force || this._lastLightDir.distanceToSquared(this.lightDir) > 1e-6 || (rf > 0 && this._frame % rf === 0)) {
      L.shadow.needsUpdate = true; this._lastLightDir.copy(this.lightDir);
    }

    // fog: clear by day (水汽通透), denser low mist at dusk / night, thicker in rain
    const scene = this.ctx.scene;
    if (!scene.fog) scene.fog = new THREE.Fog(0xffffff, 0.003, 0.1);
    scene.fog.color.setRGB(P.fog[0] * 0.82, P.fog[1] * 0.82, P.fog[2] * 0.82);
    scene.fog.near = (0.0016 + 0.0026 * this.rain) * (1 + 0.9 * this.dusk + 0.7 * this.night); // density (1/m at y=0)
    scene.fog.far = 0.10;                                                                    // height falloff (1/m)
    u.uFogColor.value.copy(scene.fog.color);
    u.uFogDensity.value = scene.fog.near; u.uFogFalloff.value = scene.fog.far;

    // camera inside an interior volume (hall rooms): smoothed factor (snaps in shot mode / forced updates)
    const cp = this.ctx.camera?.position;
    let inside = 0;
    if (cp) for (const V of this.interiorVolumes) {
      let f = V.weight ?? 1;
      for (let a = 0; a < 3 && f > 0; a++) {
        const p = a === 0 ? cp.x : a === 1 ? cp.y : cp.z, s = V.soft?.[a] ?? 0.3;
        f *= smoothstep(V.min[a], V.min[a] + s, p) * (1 - smoothstep(V.max[a] - s, V.max[a], p));
      }
      inside = Math.max(inside, f);
    }
    this.interior = (force || this.ctx.isShot) ? inside : this.interior + (inside - this.interior) * (1 - Math.exp(-dt / 0.6));
    u.uInterior.value = this.interior;

    // exposure (camera auto-exposure feel): brighter at night so lamps and moonlight read
    const baseExposure = lerp(1.85, 1.0, smoothstep(-8, 10, elevDeg)) * lerp(1, 1.1, this.dusk);
    // round 3 exposure INTENT (EV): blue-hour dusk sits ~0.45 EV darker so the lit windows pop. Applied to the
    // base exposure AND fed to fx 'camera' as AE bias (= compUp x intent): its partial compensation would
    // otherwise undo ~75 % of it.
    const duskEV = -0.45 * Math.exp(-Math.pow((elevDeg - 4.0) / 6.0, 2));
    this.exposureIntentEV = duskEV;
    this.exposure = baseExposure * Math.pow(2, this.exposureIntentEV);
    this.ctx.renderer.toneMappingExposure = this.exposure;
    const camFx = this.ctx.fx?.get?.('camera');
    if (camFx?.cfg) {
      // Daylit interiors (the showcase): with GI instead of the portal fills the rooms meter 0.5-1.4 EV under the
      // time-of-day key and the AE's partial compensation (compUp 0.75) left the 明间 at mean 62 sRGB. Inside an
      // interior volume the eye adapts FULLY (compUp -> 1, so the darkest room gains most: hall > study >
      // bedroom, no view inversion) plus a small lift (interiorEV, 0.1 EV, ?intev=), with 0.8 EV more adaptation
      // headroom; it adapts over the camera's usual 1-3 s when you walk in. fx=none keeps its portal-lit look.
      const c0 = this._camCfg0 || (this._camCfg0 = { compUp: camFx.cfg.compUp, evMax: camFx.cfg.evMax });
      const k = this.interior * smoothstep(6, 20, elevDeg);     // full daylight only (dusk / night rooms are lamp-lit)
      camFx.cfg.compUp = lerp(c0.compUp, 1.0, k);
      camFx.cfg.evMax = c0.evMax + 0.8 * k;
      this.interiorLiftEV = this.interiorEV * k;
      camFx.cfg.bias = camFx.cfg.compUp * this.exposureIntentEV + this.interiorLiftEV;
    }
    scene.environmentIntensity = 1.0 - 0.38 * this.night;   // round 3: night sky fill -25 %; r5: -38 % (shadow side below the sky fill, key/fill x1.6)

    // PMREM refresh (throttled while time changes)
    this._envTimer -= dt;
    const key = elevDeg.toFixed(1) + '|' + this.rain.toFixed(2);
    if ((this._envDirty || key !== this._lastEnvKey) && (this._envTimer <= 0 || force)) {
      this._regenEnv(); this._lastEnvKey = key; this._envDirty = false; this._envTimer = 0.2;
    }
    for (const fn of this.listeners) fn(this);
  }

  _regenEnv() {
    const prev = this._envRT;
    this.skyUniforms.uIsEnv.value = 1;
    this._envRT = this._pmrem.fromScene(this.envScene, 0, 0.1, 1000, { size: 256 });
    this.skyUniforms.uIsEnv.value = 0;
    this.ctx.scene.environment = this._envRT.texture;
    if (prev) prev.dispose();
  }

  /** Called by engine every frame: keep the shadow frustum centred on the garden. */
  updateShadowFrame(focus) {
    const L = this.dirLight;
    L.target.position.set(focus.x, 0, focus.z);
    L.position.copy(L.target.position).addScaledVector(this.lightDir, 120);
    L.target.updateMatrixWorld();
  }

  hud() { return { time: this.time, shichen: shichen(this.time), day: this.day, rain: this.rain, elev: this.sunElev }; }
}
