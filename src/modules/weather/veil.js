// 雨幕 (r3b) — the far rain veil. Beyond the particle volumes (~20 m) drizzle is a fine, dim streak texture
// and a faint haze rather than individual drops, and in a gust whole sheets of it sweep downwind. One
// fullscreen pass marches 4 thin curtains (cylinders around the eye, 13-56 m): each curtain is a lattice of
// motion-blurred streaks (exact box-filtered coverage, so it never aliases) plus a haze term proportional to
// the drop density, both modulated by the shared gust field (common.js GUST_GLSL). Curtains stop at the
// scene depth (core prepass), never appear under roofs / below the ground (rain-occlusion map), take the
// height fog in front of them, and pick up lamp light (forward-scattering phase, like the drops).
// One draw call, one program, TAA transient layer.
import * as THREE from 'three';
import { HASH_GLSL, LIGHT_GLSL, OCC_GLSL, CAP_GLSL, GUST_GLSL, DEPTH_GLSL, tagParticles } from './common.js';

const VS = /* glsl */`
varying vec3 vDir;
#include <fog_pars_vertex>
void main() {
  // a screen-covering triangle at the far plane; the world ray of each pixel is interpolated linearly
  vec4 v = inverse( projectionMatrix ) * vec4( position.xy, 1.0, 1.0 );
  vDir = transpose( mat3( viewMatrix ) ) * ( v.xyz / v.w );
  gl_Position = vec4( position.xy, 0.9999, 1.0 );
}`;

const FS = /* glsl */`
${HASH_GLSL}
${LIGHT_GLSL}
${OCC_GLSL}
${GUST_GLSL}
${DEPTH_GLSL}
${CAP_GLSL}
uniform float uT, uDensity, uAlpha, uHaze, uPixelAngle, uShutter, uLampK, uBgK;
uniform vec3 uWindVel;
uniform vec4 uRadii;
varying vec3 vDir;
#include <fog_pars_fragment>
// coverage of one streak lattice (column cell cw metres) at arc position u, height v (box filter du x dv)
float lattice( float u, float v, float du, float dv, float cw, float salt ) {
  float iu = floor( u / cw );
  vec4 h = vec4( wxH( vec2( iu, salt ) ), wxH( vec2( iu + 17.3, salt * 1.7 ) ), wxH( vec2( iu * 0.71, salt + 5.1 ) ), wxH( vec2( salt * 3.3, iu - 9.7 ) ) );
  float diam = 0.0007 + 0.0009 * h.w;
  float off = u - ( iu + 0.15 + 0.7 * h.x ) * cw;
  float across = ( 1.0 - smoothstep( 0.35 * du, 0.65 * du + diam, abs( off ) ) ) * min( 1.0, diam / max( du, 1e-5 ) );
  float speed = mix( 2.8, 4.4, h.w );
  float P = mix( 0.45, 1.5, h.y );
  float Ls = speed * uShutter;
  float lv = mod( v + speed * uT + h.z * P, P );
  // overlap of the pixel's height range with the streak [0, Ls] (and its previous copy at -P)
  float a0 = clamp( ( min( lv + 0.5 * dv, Ls ) - max( lv - 0.5 * dv, 0.0 ) ) / dv, 0.0, 1.0 );
  float a1 = clamp( ( min( lv - P + 0.5 * dv, Ls ) - max( lv - P - 0.5 * dv, 0.0 ) ) / dv, 0.0, 1.0 );
  return across * max( a0, a1 );
}
void main() {
  vec3 rd = normalize( vDir );
  float hd = length( rd.xz );
  if ( hd < 0.1 || uDensity <= 0.0 ) discard;
  float sceneD = sceneRayDist( rd );
  float ang = atan( rd.z, rd.x );
  vec2 tng = vec2( - sin( ang ), cos( ang ) );
  vec3 col = vec3( 0.0 ); float acc = 0.0;
  for ( int j = 0; j < 4; j ++ ) {
    float R = uRadii[ j ];
    float t = R / hd;
    if ( t > 110.0 ) break;
    float vis = smoothstep( 0.0, 1.5 + 0.06 * t, sceneD - t );
    if ( vis <= 0.0 ) break;                                // every further curtain is behind geometry too
    vec3 p = cameraPosition + rd * t;
    float sy = surfaceY( p.xz );
    if ( sy < -99.0 ) sy = 0.0;
    vis *= smoothstep( sy + 0.02, sy + 0.4, p.y );           // not under a roof, not below the ground / water
    if ( vis <= 0.0 ) continue;
    float g = gustField( p.xz );
    float gd = gustDensity( g ) * uDensity;
    // lattice coordinates on the curtain: arc length u (slanted by the wind across the view), height v
    float wt = dot( uWindVel.xz, tng ) * ( 0.55 + 0.9 * g );
    float v = p.y;
    float u = ang * R - wt / 3.5 * v;
    float pix = t * uPixelAngle;
    float du = pix, dv = pix / max( hd, 0.2 );
    float s = lattice( u, v, du, dv, 0.045, float( j ) * 7.0 + 1.0 ) + lattice( u + 0.021, v + 0.37, du, dv, 0.06, float( j ) * 7.0 + 4.0 );
    // a curtain is ~10 m deep: far more drops than the lattice draws -> a faint haze that carries the sheets
    // r5 (art#10): streaks in front of geometry (dense foliage, dark walls, night garden) get a little more
    // contrast so 细雨 stays legible in stills; the open-sky veil is unchanged
    float bgK = 1.0 + ( sceneD < 1e5 ? uBgK * ( 1.0 + 1.2 * uNight ) : 0.0 );
    float a = ( uAlpha * min( s * bgK, 1.0 ) * min( gd, 1.0 ) + uHaze * gd ) * vis;
    vec3 c = dropEnv() * ( 0.85 + 0.3 * g ) * ( 1.0 + 0.35 * uNight * ( bgK - 1.0 ) ) + capLamp( dropLamp( p, rd ), 1.5 ) * uLampK;
#ifdef USE_FOG
    float fogA = heightFogAmount( p );
    c = mix( c, fogColor, fogA );
#else
    float fogA = 0.0;
#endif
    a *= 1.0 - 0.6 * fogA;
    col += ( 1.0 - acc ) * a * c;
    acc += ( 1.0 - acc ) * a;
  }
  if ( acc < 0.0008 ) discard;
  gl_FragColor = vec4( capColor( col / acc, acc ), acc );
}`;

export function buildVeil(ctx, root, shared) {
  const P = ctx.params;
  const num = (k, d) => (P.has(k) ? Number(P.get(k)) : d);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const uniforms = {
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    ...shared,
    uDensity: { value: 0.5 }, uAlpha: { value: num('wxva', 0.42) }, uHaze: { value: num('wxvh', 0.013) },
    uRadii: { value: new THREE.Vector4(13, 21, 34, 56) }, uLampK: { value: 1.0 },
    uBgK: { value: num('wxvbg', 0.3) },   // r5: extra streak contrast in front of geometry (x2.2 at night)
  };
  const m = new THREE.ShaderMaterial({
    uniforms, vertexShader: VS, fragmentShader: FS,
    transparent: true, depthWrite: false, depthTest: false, fog: true, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'rainVeil';
  mesh.renderOrder = 38;   // behind the drop volumes (39, 40) and splashes
  tagParticles(ctx, mesh, true);
  root.add(mesh);
  return {
    mesh,
    update(dt, t, env) {
      const rain = env.rain;
      const dens = rain <= 0.002 ? 0 : Math.min(1, Math.pow(rain, 0.85) * 1.15);
      uniforms.uDensity.value = dens;
      mesh.visible = dens > 0;
    },
  };
}
