// Probe ray tracing, shading, SH projection and runtime combine (all on the GPU, no readback).
//
//   trace   (once)      : 256 rays / probe through the voxel volumes -> hit buffer (normal, distance, cell)
//   shade   (per light) : radiance arriving at each probe along each ray, 4 components:
//                         0 SKY_U upper sky dome, 1 SKY_L horizon band + ground below it (both normalised by the
//                         reference sky so they scale with the live sky), 2 SUN/MOON directional bounce (unit
//                         white light), 3 LAMPS (all lamps on at base intensity + emissive surfaces)
//                         multi-bounce: hit surfaces are lit by the previous probe solution of the same component
//   reduce              : L1 SH per component + Chebyshev visibility moments per octant + sky openness
//   combine (per frame) : live factors (sky stats, sun colour x intensity, lamps on-factor) -> material atlas
import * as THREE from 'three';
import { rawMat, floatRT } from './pass.js';
import { gridGLSL, rayGLSL, voxelGLSL, SH_GLSL, gatherGLSL, cubeUVDefines } from './glsl.js';
import { RAIN_OCC_GLSL } from '../../rainocc.js';
import { COVER_GLSL } from './cover.js';

export const MAXL = 24;
const MAXP = 4;   // r5: exterior daylight portals baked into the probes
const ENV_ROUGH = '0.32';
// lit window paper (hall_joinery): ~0.62 x env.day x (1 - 0.2 rain) x paper texture -> ~0.5 warm radiance by day;
// expressed per unit of the full-day upper-sky statistic so it scales with the live sky like daylight does
const PAPER_DAY = [0.50 * 1.0 / 0.52, 0.50 * 0.953 / 0.56, 0.50 * 0.886 / 0.61];

export function createProbes(ctx, cfg, runner, voxAtlas, cover) {
  const covU = { uGiCovMap: cover.uniforms.uGiCovMap, uGiCovOn: cover.uniforms.uGiCovOn, uGiCovSoft: cover.uniforms.uGiCovSoft };
  const { renderer } = ctx;
  // interior exposure assist ramp over probe sky openness (shared by both combine passes; runtime-tunable)
  const LIFT_RAMP = new THREE.Vector2(0.02, 0.25);
  // deep-interior assist (fix round, session 3): an extra factor on top of the lift for probes that see no sky at
  // all (openness 0 .. LIFT_RAMP.x): rear halves of the rooms, ~10x darker than the probes behind the front paper
  // wall. Probes at the doors / porches (openness >= LIFT_RAMP.x) are unchanged, so the porch / eave look verified
  // with the lift ramp stays as is, and the in-room falloff from the paper wall to the rear wall is compressed
  // (the role of a DP's fill / bounce boards deep in a room). 1 = off (?gideep=1).
  const LIFT_DEEP = { value: 2.0 };
  // indoor mask (fix 3, cfg.indoor): 1 = the assist is limited to probes inside the enclosed rooms, 0 = old rule
  // (sky openness alone: it also lifted the rear-yard eave probes x3 -> bright olive rear wall, and garden probes
  // in rock cavities / under canopies)
  const INDOOR = { value: 1.0 };
  const fv = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(+x.toFixed(4)));
  const LIFT_GLSL = /* glsl */`
uniform float uIndoor;
float giIndoorK( int g ) {
  if ( uIndoor < 0.5 ) return 1.0;
  int gg; vec3 p = giProbePos( g, gg );
  ${cfg.indoor.map((b) => `if ( all( greaterThan( p, vec3( ${b.lo.map(fv).join(', ')} ) ) ) && all( lessThan( p, vec3( ${b.hi.map(fv).join(', ')} ) ) ) ) return 1.0;`).join(' ')}
  return 0.0;
}
// interior exposure assist of probe g with sky openness 'open' (daylight components only)
float giLiftK( int g, float open ) {
  float l = mix( uLift, 1.0, smoothstep( uLiftRamp.x, uLiftRamp.y, open ) ) * mix( uDeep, 1.0, smoothstep( 0.0, uLiftRamp.x, open ) );
  return mix( 1.0, l, giIndoorK( g ) );
}
`;
  const common = gridGLSL(cfg) + rayGLSL(cfg) + voxelGLSL(cfg) + SH_GLSL;
  const hits = floatRT(cfg.rayW, cfg.rayH, { count: 2 });
  const shadeRT = floatRT(cfg.rayW, cfg.rayH, { count: 4 });
  const ps = [floatRT(cfg.psW, cfg.psH), floatRT(cfg.psW, cfg.psH)];
  let cur = 0;
  const refStats = floatRT(2, 1), curStats = floatRT(2, 1);
  const vA = voxAtlas.textures[0], vN = voxAtlas.textures[1], vE = voxAtlas.textures[2];

  // ---------------------------------------------------------------- trace
  const traceMat = rawMat(common + /* glsl */`
uniform sampler2D vA, vN;
layout( location = 0 ) out vec4 oH0;
layout( location = 1 ) out vec4 oH1;
void main() {
  ivec2 fc = ivec2( gl_FragCoord.xy );
  int g = fc.y * GI_PPR + fc.x / GI_RAYS, r = fc.x % GI_RAYS;
  if ( g >= GI_P ) { oH0 = vec4( 0.0, 0.0, 0.0, - 2.0 ); oH1 = vec4( 0.0, 0.0, 0.0, - 1.0 ); return; }
  int gi; vec3 pp = giProbePos( g, gi );
  vec3 d = giProbeRot( g ) * giFib( r );
  uint seed = giHashU( uint( g ) * 7919u + uint( r ) * 104729u + 17u );
  float T = 1.0, tH, tE; ivec3 cell; int vol = - 1; float ts = 0.0;
  if ( giInFine( pp ) ) { if ( giMarch( vA, 0, pp, d, 0.0, 1e4, seed, 0, T, tH, cell, tE ) ) vol = 0; else ts = tE; }
  if ( vol < 0 && giMarch( vA, 1, pp, d, ts, 1e4, seed ^ 0x5bd1e995u, 0, T, tH, cell, tE ) ) vol = 1;
  if ( vol < 0 ) { oH0 = vec4( d, - 1.0 ); oH1 = vec4( 0.0, 0.0, 0.0, - 1.0 ); return; }
  vec4 nv = texelFetch( vN, giVoxTexel( vol, cell ), 0 );
  vec3 nc = nv.xyz * 2.0 - 1.0; float ln = length( nc );
  vec3 n = ln > 0.3 ? nc / ln : - d;
  if ( dot( n, d ) > 0.0 ) n = - n;
  oH0 = vec4( n, tH );
  oH1 = vec4( vec3( cell ), float( vol ) * 2.0 + clamp( nv.w, 0.0, 0.99 ) );
}`, { vA: { value: vA }, vN: { value: vN } });

  // ---------------------------------------------------------------- env statistics (2 texels: upper dome, horizon)
  let statsMat = null, statsH = 0;
  function statsMaterial(envTex) {
    const h = envTex.image.height;
    if (statsMat && statsH === h) return statsMat;
    statsMat?.dispose(); statsH = h;
    statsMat = rawMat(THREE.ShaderChunk.cube_uv_reflection_fragment + /* glsl */`
uniform sampler2D envMap;
out vec4 oC;
float giWU( float y ) { return smoothstep( 0.10, 0.35, y ); }
void main() {
  int which = int( gl_FragCoord.x );
  vec3 acc = vec3( 0.0 ); float ws = 0.0;
  for ( int i = 0; i < 2048; i ++ ) {
    float z = 1.0 - ( 2.0 * float( i ) + 1.0 ) / 2048.0;
    float rr = sqrt( max( 0.0, 1.0 - z * z ) ), ph = float( i ) * 2.39996323;
    vec3 d = vec3( rr * cos( ph ), z, rr * sin( ph ) );
    float w = which == 0 ? giWU( d.y ) : 1.0 - giWU( d.y );
    acc += w * textureCubeUV( envMap, d, ${ENV_ROUGH} ).rgb; ws += w;
  }
  oC = vec4( acc / max( ws, 1e-6 ), 1.0 );
}`, { envMap: { value: null } }, cubeUVDefines(h));
    return statsMat;
  }
  function measureEnv(target) {
    const env = ctx.scene.environment;
    if (!env || !env.image) return false;
    const m = statsMaterial(env);
    m.uniforms.envMap.value = env;
    runner.run(m, target);
    return true;
  }

  // ---------------------------------------------------------------- shade
  // r5 (art#2): exterior portals (set by gi.js before the shade iterations; uniforms shared by the shade materials)
  const v4 = () => Array.from({ length: MAXP }, () => new THREE.Vector4());
  const PORTALS = { n: { value: 0 }, P: { value: v4() }, U: { value: v4() }, V: { value: v4() }, D: { value: v4() }, C: { value: v4() } };
  const shadeMats = {};
  function shadeMaterial(sunOnly, envTex) {
    const h = envTex ? envTex.image.height : 0;
    const key = (sunOnly ? 'S' : 'A') + h;
    if (shadeMats[key]) return shadeMats[key];
    const comps = sunOnly ? [2] : [0, 1, 2, 3];
    const NSH = comps.length * 3;
    const src = common + (sunOnly ? '' : THREE.ShaderChunk.cube_uv_reflection_fragment) + /* glsl */`
uniform sampler2D hit0, hit1, vA, vE, vN, envMap, refStats, PS;
uniform vec3 uSunDir; uniform float uSunSI, uWet; uniform vec3 uDayEmisK;
${RAIN_OCC_GLSL}
${COVER_GLSL}
uniform vec4 uLampP[ ${MAXL} ]; uniform vec4 uLampC[ ${MAXL} ]; uniform int uLampN;
// r5 (art#2): exterior daylight portals (gi.js: the engine's RectArea portals outside the rooms, e.g. the two that
// light the front porch from its gable ends) seen directly by the probe rays; radiance per unit of the live
// upper-sky statistic (rides on the U component like the window-paper glow). One-sided rectangles.
uniform int uPortalN; uniform vec4 uPortalP[ ${MAXP} ], uPortalU[ ${MAXP} ], uPortalV[ ${MAXP} ], uPortalD[ ${MAXP} ], uPortalC[ ${MAXP} ];
vec3 giPortalSeen( vec3 pp, vec3 d, float tMax ) {
  vec3 L = vec3( 0.0 );
  for ( int i = 0; i < ${MAXP}; i ++ ) {
    if ( i >= uPortalN ) break;
    vec3 nP = uPortalD[ i ].xyz;
    float dn = dot( d, nP );
    if ( dn > - 1e-4 ) continue;                         // the ray must travel against the emission direction
    float t = dot( uPortalP[ i ].xyz - pp, nP ) / dn;    // > 0 only from the emitting side
    if ( t <= 0.0 || t >= tMax ) continue;
    vec3 q = pp + d * t - uPortalP[ i ].xyz;
    vec3 U = uPortalU[ i ].xyz, V = uPortalV[ i ].xyz;
    if ( abs( dot( q, U ) ) > dot( U, U ) || abs( dot( q, V ) ) > dot( V, V ) ) continue;
    L += uPortalC[ i ].rgb;
  }
  return L;
}
vec4 giF_ps( int t ) { return texelFetch( PS, ivec2( ( t / 17 ) % ${cfg.PS_PPR} * 17 + t % 17, ( t / 17 ) / ${cfg.PS_PPR} ), 0 ); }
` + gatherGLSL('ps', 'ps', comps) + /* glsl */`
${sunOnly ? 'layout( location = 0 ) out vec4 oS;' : `layout( location = 0 ) out vec4 oU;
layout( location = 1 ) out vec4 oL;
layout( location = 2 ) out vec4 oS;
layout( location = 3 ) out vec4 oX;`}
// indirect irradiance of the gathered components at p (normal n), grid blend as in the material patch
void giEi( vec3 p, vec3 n, out vec3 E[ ${comps.length} ], out float sky ) {
  for ( int c = 0; c < ${comps.length}; c ++ ) E[ c ] = vec3( 0.0 );
  sky = 1.0;
  int ga, gb; float fa, fb;
  giPick( p, ga, fa, gb, fb );
  if ( ga < 0 ) return;
  vec4 sh[ ${NSH} ]; float ex;
  vec4 side = vec4( p, uRainOccValid > 0.5 ? giCovHeight( p.xz ) : - 1e4 );
  giGather_ps( ga, p + n * GI_NB[ ga ], n, side, sh, ex );
  for ( int c = 0; c < ${comps.length}; c ++ ) E[ c ] = giIrr3( sh[ 3 * c ], sh[ 3 * c + 1 ], sh[ 3 * c + 2 ], n ) * fa;
  sky = ex * fa + ( 1.0 - fa );
  if ( gb >= 0 && fa < 0.999 ) {
    giGather_ps( gb, p + n * GI_NB[ gb ], n, side, sh, ex );
    float k = 1.0 - fa;
    for ( int c = 0; c < ${comps.length}; c ++ ) E[ c ] += giIrr3( sh[ 3 * c ], sh[ 3 * c + 1 ], sh[ 3 * c + 2 ], n ) * k;
    sky = ex * k + fa * sky;
  }
}
float giSunD( vec3 p, vec3 n, float h, float skyOpen ) {
  float ndl = dot( n, uSunDir );
  if ( ndl <= 0.0 ) return 0.0;
  float T = giShadow( vA, p + uSunDir * h * 0.5, uSunDir, 80.0 );
  // engine's soft overcast shadow outdoors only: complete under any cover (rain-occlusion height map, leak-free;
  // same rule as the material patch, gi/patch.js giShadowI). skyOpen is no longer used here.
  // fix 3: structure cover only (gi/cover.js): a rock's own overhang is not cover
  float cov = smoothstep( 0.03, 0.15, giCovHeight( p.xz ) - p.y );
  float si = mix( 1.0, uSunSI, 1.0 - cov );
  return ndl * mix( 1.0, T, si );
}
vec3 giLampD( vec3 p, vec3 n ) {
  vec3 E = vec3( 0.0 );
  for ( int i = 0; i < ${MAXL}; i ++ ) {
    if ( i >= uLampN ) break;
    vec3 lv = uLampP[ i ].xyz - p; float d = length( lv ); float cut = uLampP[ i ].w;
    if ( cut > 0.0 && d > cut ) continue;
    vec3 l = lv / max( d, 1e-4 );
    float ndl = dot( n, l );
    if ( ndl <= 0.0 ) continue;
    float fall = 1.0 / max( pow( d, uLampC[ i ].w ), 0.01 );
    if ( cut > 0.0 ) { float x = d / cut; x = clamp( 1.0 - x * x * x * x, 0.0, 1.0 ); fall *= x * x; }
    float T = giShadow( vA, p, l, max( d - 0.32, 0.0 ) );
    E += uLampC[ i ].rgb * fall * ndl * T;
  }
  return E;
}
void main() {
  ivec2 fc = ivec2( gl_FragCoord.xy );
  vec4 h0 = texelFetch( hit0, fc, 0 ), h1 = texelFetch( hit1, fc, 0 );
  ${sunOnly ? 'oS = vec4( 0.0 );' : 'oU = vec4( 0.0 ); oL = vec4( 0.0 ); oS = vec4( 0.0 ); oX = vec4( 0.0 );'}
  if ( h0.w < 0.0 ) {
    ${sunOnly ? '' : `if ( h0.w > - 1.5 ) {
      vec3 d = h0.xyz;
      vec3 L = textureCubeUV( envMap, d, ${ENV_ROUGH} ).rgb;
      float wU = smoothstep( 0.10, 0.35, d.y );
      oU = vec4( L * wU / max( texelFetch( refStats, ivec2( 0, 0 ), 0 ).rgb, vec3( 1e-6 ) ), 1.0 );
      oL = vec4( L * ( 1.0 - wU ) / max( texelFetch( refStats, ivec2( 1, 0 ), 0 ).rgb, vec3( 1e-6 ) ), 1.0 );
      if ( uPortalN > 0 ) { int gP = fc.y * GI_PPR + fc.x / GI_RAYS, gq; oU.rgb += giPortalSeen( giProbePos( gP, gq ), d, 1e4 ); }
    }`}
    return;
  }
  int vol = int( floor( h1.w * 0.5 + 0.001 ) );
  float tau = h1.w - 2.0 * float( vol );
  ivec3 cell = ivec3( h1.xyz + 0.5 );
  vec3 n = h0.xyz;
  ivec2 vt = giVoxTexel( vol, cell );
  vec3 alb = texelFetch( vA, vt, 0 ).rgb;
  float h = vol == 0 ? VF_H : VC_H;
  vec3 pc = giVoxCenter( vol, cell );
  vec3 pF = pc + n * h, pB = pc - n * h;
  vec3 EF[ ${comps.length} ], EB[ ${comps.length} ]; float skyF, skyB = 0.0;
  giEi( pF, n, EF, skyF );
  bool back = tau > 0.01;
  if ( back ) giEi( pB, - n, EB, skyB ); else for ( int c = 0; c < ${comps.length}; c ++ ) EB[ c ] = vec3( 0.0 );
  vec3 kF = alb * 0.31830989, kB = alb * tau * 0.31830989;
  // room-side window paper glows with the daylight it transmits (dayEmis, rendered by hall_joinery): that glow
  // replaces the transmitted daylight terms (no double count); lamp light still passes through physically
  vec4 ve = texelFetch( vE, vt, 0 );
  vec3 cnv = texelFetch( vN, vt, 0 ).xyz * 2.0 - 1.0;            // canonical voxel normal (sign reference of ve.a)
  float dayE = max( ve.a * ( dot( n, cnv ) >= 0.0 ? 1.0 : - 1.0 ), 0.0 );   // glow only toward the room side
  vec3 kBd = kB * ( 1.0 - clamp( abs( ve.a ), 0.0, 1.0 ) );
  float sF = giSunD( pF, n, h, skyF ), sB = back ? giSunD( pB, - n, h, skyB ) : 0.0;
  ${sunOnly ? 'oS = vec4( kF * ( sF + EF[ 0 ] ) + kBd * ( sB + EB[ 0 ] ), 1.0 );' : `
  oU = vec4( kF * EF[ 0 ] + kBd * EB[ 0 ] + dayE * uDayEmisK, 1.0 );
  oL = vec4( kF * EF[ 1 ] + kBd * EB[ 1 ], 1.0 );
  // wet flat ground mirrors the sky (rain film / puddles): a strong source for rooms looking out at a courtyard
  float expo = n.y > 0.75 ? rainExposure( pc + vec3( 0.0, h, 0.0 ), 0.3 ) : 0.0;
  if ( expo > 0.01 ) {
    int g = fc.y * GI_PPR + fc.x / GI_RAYS, r = fc.x % GI_RAYS;
    vec3 d = giProbeRot( g ) * giFib( r );
    float ci = clamp( dot( - d, n ), 0.0, 1.0 );
    float F = ( 0.02 + 0.98 * pow( 1.0 - ci, 5.0 ) ) * uWet * expo * smoothstep( 0.75, 0.95, n.y );
    vec3 rr = reflect( d, n );
    float T = giShadow( vA, pF, rr, 40.0 );
    vec3 Ls = textureCubeUV( envMap, rr, 0.3 ).rgb * ( T + ( 1.0 - T ) * 0.12 );
    float wU = smoothstep( 0.10, 0.35, rr.y );
    oU.rgb += F * Ls * wU / max( texelFetch( refStats, ivec2( 0, 0 ), 0 ).rgb, vec3( 1e-6 ) );
    oL.rgb += F * Ls * ( 1.0 - wU ) / max( texelFetch( refStats, ivec2( 1, 0 ), 0 ).rgb, vec3( 1e-6 ) );
  }
  if ( uPortalN > 0 ) {
    int gP = fc.y * GI_PPR + fc.x / GI_RAYS, rP = fc.x % GI_RAYS, gq;
    oU.rgb += giPortalSeen( giProbePos( gP, gq ), giProbeRot( gP ) * giFib( rP ), h0.w );
  }
  oS = vec4( kF * ( sF + EF[ 2 ] ) + kBd * ( sB + EB[ 2 ] ), 1.0 );
  vec3 lF = giLampD( pF, n ), lB = back ? giLampD( pB, - n ) : vec3( 0.0 );
  oX = vec4( kF * ( lF + EF[ 3 ] ) + kB * ( lB + EB[ 3 ] ) + ve.rgb, 1.0 );`}
}`;
    const lampP = [], lampC = [];
    for (let i = 0; i < MAXL; i++) { lampP.push(new THREE.Vector4()); lampC.push(new THREE.Vector4()); }
    const m = rawMat(src, {
      hit0: { value: hits.textures[0] }, hit1: { value: hits.textures[1] }, vA: { value: vA }, vE: { value: vE }, vN: { value: vN },
      envMap: { value: null }, refStats: { value: refStats.texture }, PS: { value: null },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunSI: { value: 1 },
      uWet: ctx.env.uniforms.uWetness, uDayEmisK: { value: new THREE.Vector3(...PAPER_DAY) },
      uRainOccMap: ctx.env.uniforms.uRainOccMap, uRainOccBounds: ctx.env.uniforms.uRainOccBounds, uRainOccValid: ctx.env.uniforms.uRainOccValid, ...covU,
      uLampP: { value: lampP }, uLampC: { value: lampC }, uLampN: { value: 0 },
      uPortalN: PORTALS.n, uPortalP: PORTALS.P, uPortalU: PORTALS.U, uPortalV: PORTALS.V, uPortalD: PORTALS.D, uPortalC: PORTALS.C,
    }, sunOnly ? '' : cubeUVDefines(h));
    shadeMats[key] = m;
    return m;
  }

  // ---------------------------------------------------------------- reduce (SH + visibility + sky openness)
  // r6: probes buried in a solid volume (config.js cfg.solid: the hall platform) are invalid whatever their rays saw
  // (the voxel shells let a probe inside the platform pass the short-ray test with black irradiance)
  const vec3s = (a) => `vec3( ${a.map((v) => v.toFixed(3)).join(', ')} )`;
  const SOLID_GLSL = 'bool giInSolid( vec3 p ) {\n'
    + (cfg.solid || []).map((b) => `  if ( all( greaterThan( p, ${vec3s(b.lo)} ) ) && all( lessThan( p, ${vec3s(b.hi)} ) ) ) return true;\n`).join('')
    + '  return false;\n}\n';
  const reduceMat = rawMat(common + RAIN_OCC_GLSL + COVER_GLSL + SOLID_GLSL + /* glsl */`
uniform sampler2D hit0, s0, s1, s2, s3, prevPS;
uniform int uMask; uniform float uHyst;
out vec4 oC;
void main() {
  ivec2 fc = ivec2( gl_FragCoord.xy );
  int g = fc.y * ${cfg.PS_PPR} + fc.x / 17, s = fc.x % 17;
  vec4 prev = texelFetch( prevPS, fc, 0 );
  if ( g >= GI_P ) { oC = vec4( 0.0 ); return; }
  mat3 R = giProbeRot( g );
  if ( s < 12 ) {
    int c = s / 3, k = s % 3;
    if ( ( ( uMask >> c ) & 1 ) == 0 ) { oC = prev; return; }
    vec4 acc = vec4( 0.0 );
    for ( int r = 0; r < GI_RAYS; r ++ ) {
      ivec2 rt = giRayTexel( g, r );
      vec3 L = c == 0 ? texelFetch( s0, rt, 0 ).rgb : c == 1 ? texelFetch( s1, rt, 0 ).rgb : c == 2 ? texelFetch( s2, rt, 0 ).rgb : texelFetch( s3, rt, 0 ).rgb;
      float Lk = k == 0 ? L.r : ( k == 1 ? L.g : L.b );
      acc += vec4( Lk, Lk * ( R * giFib( r ) ) );
    }
    acc /= float( GI_RAYS );
    oC = mix( prev, vec4( acc.x, 2.0 * acc.yzw ), uHyst );
    return;
  }
  if ( ( ( uMask >> 4 ) & 1 ) == 0 ) { oC = prev; return; }
  int gi; vec3 pp = giProbePos( g, gi );
  float maxD = GI_MAXD[ gi ];
  vec3 ma = vec3( 0.0 ), mb = vec3( 0.0 ); float nShort = 0.0, skyW = 0.0, skyO = 0.0;
  int oa = ( s - 12 ) * 2, ob = oa + 1;
  for ( int r = 0; r < GI_RAYS; r ++ ) {
    vec4 hh = texelFetch( hit0, giRayTexel( g, r ), 0 );
    vec3 d = R * giFib( r );
    float t = hh.w < 0.0 ? maxD : min( hh.w, maxD );
    if ( hh.w >= 0.0 && hh.w < 0.06 ) nShort += 1.0;
    int oc = ( d.x > 0.0 ? 1 : 0 ) | ( d.y > 0.0 ? 2 : 0 ) | ( d.z > 0.0 ? 4 : 0 );
    if ( oc == oa ) ma += vec3( t, t * t, 1.0 ); else if ( oc == ob ) mb += vec3( t, t * t, 1.0 );
    float wu = max( d.y, 0.0 ); skyW += wu; skyO += hh.w < 0.0 ? wu : 0.0;
  }
  bool invalid = nShort > 0.25 * float( GI_RAYS ) || giInSolid( pp );
  // .z: cover height at the probe's xz (roof side test of the gathers, gi/glsl.js; fix 3: structure cover map)
  if ( s == 16 ) { oC = vec4( skyO / max( skyW, 1e-6 ), invalid ? 0.0 : 1.0, giCovHeight( pp.xz ), 0.0 ); return; }
  vec2 A = ma.z > 0.0 ? ma.xy / ma.z : vec2( maxD, maxD * maxD );
  vec2 B = mb.z > 0.0 ? mb.xy / mb.z : vec2( maxD, maxD * maxD );
  oC = invalid ? vec4( 0.0 ) : vec4( A, B );
}`, {
    hit0: { value: hits.textures[0] }, s0: { value: shadeRT.textures[0] }, s1: { value: shadeRT.textures[1] },
    s2: { value: shadeRT.textures[2] }, s3: { value: shadeRT.textures[3] }, prevPS: { value: null },
    uMask: { value: 0 }, uHyst: { value: 1 },
    uRainOccMap: ctx.env.uniforms.uRainOccMap, uRainOccBounds: ctx.env.uniforms.uRainOccBounds, uRainOccValid: ctx.env.uniforms.uRainOccValid, ...covU,
  });

  // ---------------------------------------------------------------- combine -> material atlas (layer 0 of giTex)
  const combineMat = rawMat(gridGLSL(cfg) + /* glsl */`
uniform sampler2D PS, stats;
uniform vec3 uSun; uniform float uLamps, uGain, uLift, uSkyMul, uDeep; uniform int uW; uniform vec2 uLiftRamp;
out vec4 oC;
${LIFT_GLSL}
void main() {
  ivec2 fc = ivec2( gl_FragCoord.xy );
  int t = fc.y * uW + fc.x;
  int blk = t / 4, k = t % 4, g = blk / 8, oct = blk % 8;
  if ( g >= GI_P ) { oC = vec4( 0.0 ); return; }
  ivec2 pb = ivec2( ( g % ${cfg.PS_PPR} ) * 17, g / ${cfg.PS_PPR} );
  if ( k < 3 ) {
    vec3 fU = texelFetch( stats, ivec2( 0, 0 ), 0 ).rgb * uSkyMul, fL = texelFetch( stats, ivec2( 1, 0 ), 0 ).rgb * uSkyMul;
    // exposure assist for enclosed spaces (daylight components only): the eye / a DP lifts a room lit through a
    // doorway and paper windows by ~1-2 EV relative to the courtyard; lamps keep their physical bounce
    float open = texelFetch( PS, pb + ivec2( 16, 0 ), 0 ).x;
    // Only truly enclosed probes are lifted (rooms: sky openness ~0); porches / eaves (openness 0.2+) keep the
    // physical level, and the ramp sits where the irradiance itself falls steeply (door thresholds), so the
    // lifted light still falls off monotonically from the opening into the room.
    // fix 3: and only inside the enclosed rooms (indoor mask), never on exterior probes
    float lift = giLiftK( g, open );
    vec4 sh = lift * ( fU[ k ] * texelFetch( PS, pb + ivec2( k, 0 ), 0 ) + fL[ k ] * texelFetch( PS, pb + ivec2( 3 + k, 0 ), 0 )
            + uSun[ k ] * texelFetch( PS, pb + ivec2( 6 + k, 0 ), 0 ) ) + uLamps * texelFetch( PS, pb + ivec2( 9 + k, 0 ), 0 );
    oC = sh * uGain;
  } else {
    vec4 v = texelFetch( PS, pb + ivec2( 12 + ( oct >> 1 ), 0 ), 0 );
    vec4 st = texelFetch( PS, pb + ivec2( 16, 0 ), 0 );
    oC = vec4( ( oct & 1 ) == 1 ? v.zw : v.xy, st.x, st.z );
  }
}`, { PS: { value: null }, stats: { value: curStats.texture }, uSun: { value: new THREE.Vector3() }, uLamps: { value: 0 }, uGain: { value: 1 }, uLift: { value: 1 }, uSkyMul: { value: 1 }, uW: { value: 768 }, uLiftRamp: { value: LIFT_RAMP }, uDeep: LIFT_DEEP, uIndoor: INDOOR });

  // ---------------------------------------------------------------- combine -> filterable volumes (layer 0, below the atlas)
  // Same combination as above, laid out as z-slices for hardware filtering (config.layoutVolumes). Probes buried
  // in geometry (invalid) take the mean of their valid neighbours (dilation), so the unweighted trilinear
  // fetch of the fast path does not drag black into surfaces next to them.
  const volMat = cfg.volRows ? rawMat(gridGLSL(cfg) + /* glsl */`
uniform sampler2D PS, stats;
uniform vec3 uSun; uniform float uLamps, uGain, uLift, uSkyMul, uDeep; uniform vec2 uLiftRamp;
out vec4 oC;
${LIFT_GLSL}
const ivec4 GI_VL[ GI_NG ] = ivec4[]( ${cfg.grids.map((g) => `ivec4( ${g.vx0}, ${g.vy0}, ${g.vspr}, ${g.vbw} )`).join(', ')} );
const int GI_VBH[ GI_NG ] = int[]( ${cfg.grids.map((g) => g.vbh).join(', ')} );
const int GI_VR[ GI_NG ] = int[]( ${cfg.grids.map((g) => g.vrows).join(', ')} );
vec4 ps( int g, int s ) { return texelFetch( PS, ivec2( ( g % ${cfg.PS_PPR} ) * 17 + s, g / ${cfg.PS_PPR} ), 0 ); }
vec4 comb( int g, int k ) {
  vec4 st = ps( g, 16 );
  if ( k == 3 ) return vec4( st.x, st.y, 0.0, 0.0 );
  vec3 fU = texelFetch( stats, ivec2( 0, 0 ), 0 ).rgb * uSkyMul, fL = texelFetch( stats, ivec2( 1, 0 ), 0 ).rgb * uSkyMul;
  float lift = giLiftK( g, st.x );
  return uGain * ( lift * ( fU[ k ] * ps( g, k ) + fL[ k ] * ps( g, 3 + k ) + uSun[ k ] * ps( g, 6 + k ) ) + uLamps * ps( g, 9 + k ) );
}
void main() {
  ivec2 fc = ivec2( gl_FragCoord.xy );
  oC = vec4( 0.0 );
  int gi = - 1;
  for ( int i = 0; i < GI_NG; i ++ ) if ( fc.y >= GI_VL[ i ].y && fc.y < GI_VL[ i ].y + GI_VR[ i ] ) gi = i;
  if ( gi < 0 ) return;
  ivec4 L = GI_VL[ gi ]; ivec3 N = GI_N[ gi ];
  ivec2 l = fc - L.xy;
  int col = l.x / L.w, row = l.y / GI_VBH[ gi ];
  if ( col >= L.z ) return;
  int z = row * L.z + col;
  if ( z >= N.z ) return;
  ivec2 in2 = l - ivec2( col * L.w, row * GI_VBH[ gi ] );
  int k = in2.x / ( N.x + 1 ), x = in2.x % ( N.x + 1 ), y = in2.y;
  if ( x >= N.x || y >= N.y ) return;
  int g = GI_OFF[ gi ] + x + N.x * ( y + N.y * z );
  if ( ps( g, 16 ).y > 0.5 ) { oC = comb( g, k ); return; }
  vec4 acc = vec4( 0.0 ); float n = 0.0;
  for ( int dz = - 1; dz <= 1; dz ++ ) for ( int dy = - 1; dy <= 1; dy ++ ) for ( int dx = - 1; dx <= 1; dx ++ ) {
    ivec3 q = ivec3( x + dx, y + dy, z + dz );
    if ( any( lessThan( q, ivec3( 0 ) ) ) || any( greaterThanEqual( q, N ) ) ) continue;
    int h = GI_OFF[ gi ] + q.x + N.x * ( q.y + N.y * q.z );
    if ( ps( h, 16 ).y < 0.5 ) continue;
    acc += comb( h, k ); n += 1.0;
  }
  oC = n > 0.0 ? acc / n : comb( g, k );
}`, { PS: { value: null }, stats: { value: curStats.texture }, uSun: { value: new THREE.Vector3() }, uLamps: { value: 0 }, uGain: { value: 1 }, uLift: { value: 1 }, uSkyMul: { value: 1 }, uLiftRamp: { value: LIFT_RAMP }, uDeep: LIFT_DEEP, uIndoor: INDOOR }) : null;

  // ---------------------------------------------------------------- API
  const rowsAll = cfg.rayH;
  const api = {
    hits, shadeRT, ps, refStats, curStats,
    get psTex() { return ps[cur].texture; },
    /**
     * r5: compile every bake / runtime pass program in parallel and off the main thread BEFORE the first run
     * (runner.prep -> core ctx.precompile). On a cold cache each of them used to link synchronously on first use:
     * combine 4.6 s + shade 1.7 s tasks on the share package. Returns the number of new programs.
     */
    async prepare(giRT) {
      const env = ctx.scene.environment;
      let n = 0;
      const jobs = [[traceMat, hits], [reduceMat, ps[0]], [combineMat, giRT], [volMat, giRT], [shadeMaterial(true, null), sunTarget()]];
      if (env && env.image) { jobs.push([shadeMaterial(false, env), shadeRT], [statsMaterial(env), refStats]); }
      // all programs are submitted first, then waited on together (prep resolves when ITS programs are linked)
      const ps0 = renderer.info.programs?.length || 0;
      const all = await Promise.all(jobs.filter(([m]) => m).map(([m, t]) => runner.prep(m, t)));
      for (const k of all) n += k || 0;
      return { programs: n, before: ps0 };
    },
    trace(y0, y1) { runner.run(traceMat, hits, 0, [0, y0, cfg.rayW, y1 - y0]); },
    measureRef() { const ok = measureEnv(refStats); measureEnv(curStats); return ok; },
    measureCur() { return measureEnv(curStats); },
    setLamps(lamps) {
      for (const k of Object.keys(shadeMats)) {
        const u = shadeMats[k].uniforms; u.uLampN.value = lamps.length;
        lamps.forEach((l, i) => { u.uLampP.value[i].set(l.p.x, l.p.y, l.p.z, l.cut); u.uLampC.value[i].set(l.c.r, l.c.g, l.c.b, l.decay); });
      }
      api._lamps = lamps;
    },
    /** r5 (art#2): exterior portals [{ c, U, V, n, rad: [r,g,b] (per unit of the upper-sky statistic) }] */
    setPortals(list) {
      const n = Math.min(MAXP, list.length);
      PORTALS.n.value = n;
      for (let i = 0; i < n; i++) {
        const q = list[i];
        PORTALS.P.value[i].set(q.c.x, q.c.y, q.c.z, 0); PORTALS.U.value[i].set(q.U.x, q.U.y, q.U.z, 0);
        PORTALS.V.value[i].set(q.V.x, q.V.y, q.V.z, 0); PORTALS.D.value[i].set(q.n.x, q.n.y, q.n.z, 0);
        PORTALS.C.value[i].set(q.rad[0], q.rad[1], q.rad[2], 0);
      }
      return n;
    },
    /** shade rows [y0,y1) of the ray buffer; sunOnly writes only the SUN target (attachment 2) */
    shade(y0, y1, sunOnly, sunDir, sunSI) {
      const env = ctx.scene.environment;
      const m = shadeMaterial(sunOnly, sunOnly ? null : env);
      if (api._lamps && m.uniforms.uLampN.value !== api._lamps.length) api.setLamps(api._lamps);
      m.uniforms.envMap.value = env; m.uniforms.PS.value = ps[cur].texture;
      m.uniforms.uSunDir.value.copy(sunDir); m.uniforms.uSunSI.value = sunSI;
      if (sunOnly) runner.run(m, sunTarget(), 0, [0, y0, cfg.rayW, y1 - y0]);
      else runner.run(m, shadeRT, 0, [0, y0, cfg.rayW, y1 - y0]);
    },
    /** project rays -> new probe state; mask bits: 0..3 components, 4 visibility */
    reduce(mask, hyst = 1) {
      const u = reduceMat.uniforms;
      u.prevPS.value = ps[cur].texture; u.uMask.value = mask; u.uHyst.value = hyst;
      u.s2.value = (mask === 4 && sunRT) ? sunRT.texture : shadeRT.textures[2];
      runner.run(reduceMat, ps[1 - cur]);
      cur = 1 - cur;
    },
    combine(target, layer, f) {
      const u = combineMat.uniforms;
      u.PS.value = ps[cur].texture; u.uSun.value.copy(f.sun); u.uLamps.value = f.lamps; u.uGain.value = f.gain; u.uLift.value = f.lift ?? 1; u.uSkyMul.value = f.skyMul ?? 1; u.uW.value = target.width;
      runner.run(combineMat, target, layer, [0, 0, target.width, Math.ceil(cfg.P * 32 / target.width)]);
      if (volMat && !f.atlasOnly) {
        const v = volMat.uniforms;
        v.PS.value = u.PS.value; v.uSun.value.copy(f.sun); v.uLamps.value = f.lamps; v.uGain.value = f.gain; v.uLift.value = u.uLift.value; v.uSkyMul.value = u.uSkyMul.value;
        runner.run(volMat, target, layer, [0, cfg.volRow0, target.width, cfg.volRows]);
      }
    },
    clearPS() {
      const prev = renderer.getRenderTarget(), cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0);
      for (const rt of ps) { rt.scissorTest = false; rt.viewport.set(0, 0, rt.width, rt.height); renderer.setRenderTarget(rt); renderer.clear(true, false, false); }
      renderer.setRenderTarget(prev); renderer.setClearColor(cc, ca);
    },
    rowsAll,
    liftRamp: LIFT_RAMP,
    liftDeep: LIFT_DEEP,
    indoor: INDOOR,
    dispose() {
      for (const rt of [hits, shadeRT, ps[0], ps[1], refStats, curStats, sunRT]) rt?.dispose();
      traceMat.dispose(); reduceMat.dispose(); combineMat.dispose(); volMat?.dispose(); statsMat?.dispose();
      for (const k of Object.keys(shadeMats)) shadeMats[k].dispose();
    },
    /** drop bake-only buffers (keeps hits + a single SUN target for runtime re-shading) */
    trimForRuntime() { sunTarget(); shadeRT.dispose(); api.shadeRT = null; },
  };
  let sunRT = null;
  function sunTarget() { if (!sunRT) sunRT = floatRT(cfg.rayW, cfg.rayH); return sunRT; }
  return api;
}
