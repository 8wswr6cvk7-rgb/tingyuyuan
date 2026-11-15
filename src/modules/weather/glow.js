// Lantern glow in the drizzle 灯晕: analytic single scattering of every outdoor lamp in the wet air.
// One full-screen pass: for each pixel the in-scattered light of each lamp is integrated in closed form
// along the view ray (homogeneous medium, inverse-square falloff, chord limited to the lamp's range),
// ending at the TRUE scene depth so columns / eaves in front of a lantern cut its halo, and the halo
// sits in the air between the lantern and the wall behind it. Strength follows rain + mist (water in
// the air); interior lamps are excluded (shared lamp list). Additive and capped below bloom.
import * as THREE from 'three';
import { LIGHT_GLSL, DEPTH_GLSL, CAP_GLSL, MAX_LAMPS, tagParticles } from './common.js';

const VS = /* glsl */`
varying vec3 vDir;
void main() {
  // full-screen triangle pair in clip space; world-space view ray per vertex
  vec4 v = inverse( projectionMatrix ) * vec4( position.xy, 1.0, 1.0 );
  vDir = ( inverse( viewMatrix ) * vec4( v.xyz / v.w, 0.0 ) ).xyz;
  gl_Position = vec4( position.xy, 0.999, 1.0 );
}`;

const FS = /* glsl */`
${LIGHT_GLSL}
${DEPTH_GLSL}
${CAP_GLSL}
uniform float uSigma, uForward;
varying vec3 vDir;
void main() {
  if ( uLampCount == 0 || uUseDepth < 0.5 ) discard;
  vec3 rd = normalize( vDir );
  float T = min( sceneRayDist( rd ), 80.0 );
  vec3 sum = vec3( 0.0 );
  for ( int i = 0; i < ${MAX_LAMPS}; i ++ ) {
    if ( i >= uLampCount ) break;
    vec3 L = uLampPos[ i ].xyz - cameraPosition;
    float R2 = 1.0 / max( uLampPos[ i ].w, 1e-6 );
    float t0 = dot( L, rd );
    float h2 = max( dot( L, L ) - t0 * t0, 0.0004 );
    if ( h2 >= R2 ) continue;
    float h = sqrt( h2 );
    float c = sqrt( R2 - h2 );
    float ta = max( t0 - c, 0.0 ), tb = min( t0 + c, T );
    if ( tb <= ta ) continue;
    // closed form of  ∫ dt / ( h² + ( t - t0 )² )  over [ta, tb]
    float I = ( atan( ( tb - t0 ) / h ) - atan( ( ta - t0 ) / h ) ) / h;
    // soft edge of the lamp's range, forward-scattering droplets (brighter looking toward the lamp)
    float edge = 1.0 - h2 / R2; edge *= edge;
    float cosA = t0 * inversesqrt( dot( L, L ) + 1e-6 );
    float ph = 1.0 + uForward * pow( max( cosA, 0.0 ), 8.0 );
    sum += uLampCol[ i ] * ( I * edge * ph );
  }
  vec3 col = sum * ( uSigma * 0.0796 );     // σ · I / 4π
  float m = max( col.r, max( col.g, col.b ) );
  if ( m < 0.0004 ) discard;
  // soft knee under the bloom threshold (no flat plateau around the lantern)
  float cap = uBrightCap * 0.8;
  col *= cap * ( 1.0 - exp( - m / cap ) ) / m;
  gl_FragColor = vec4( col, 1.0 );
}`;

export function buildLampGlow(ctx, root, shared) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  const uniforms = { ...shared, uSigma: { value: 0.006 }, uForward: { value: 2.0 } };
  const m = new THREE.ShaderMaterial({
    uniforms, vertexShader: VS, fragmentShader: FS,
    transparent: true, depthWrite: false, depthTest: false, fog: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'lampGlow';
  mesh.renderOrder = 50;
  tagParticles(ctx, mesh, false);
  root.add(mesh);
  return {
    mesh,
    update(dt, t, env) {
      // water in the air: drizzle + the low evening/night mist
      const k = 0.35 + 0.65 * env.rain + 0.35 * env.night + 0.2 * env.dusk;
      uniforms.uSigma.value = 0.0055 * k;
      mesh.visible = env.lamps > 0.01 && shared.uLampCount.value > 0;
    },
  };
}
