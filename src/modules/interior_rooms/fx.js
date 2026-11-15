// Quiet motion: a thread of incense smoke rising and unravelling (camera-facing ribbon shader).
import * as THREE from 'three';

const VERT = /* glsl */`
varying vec2 vUv;
#include <fog_pars_vertex>
void main() {
  vUv = uv;
  vec3 centre = ( modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  vec3 toCam = cameraPosition - centre; toCam.y = 0.0;
  toCam = length( toCam ) > 1e-4 ? normalize( toCam ) : vec3( 0.0, 0.0, 1.0 );
  vec3 right = normalize( cross( vec3( 0.0, 1.0, 0.0 ), toCam ) );
  vec3 wp = centre + right * position.x + vec3( 0.0, position.y, 0.0 );
  vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const FRAG = /* glsl */`
uniform float uTime, uLamps, uDay, uH, uW;
uniform vec3 uColDay, uColNight;
varying vec2 vUv;
#include <fog_pars_fragment>
float filament( float x, float c, float w ) { float d = ( x - c ) / w; return exp( -d * d ); }
void main() {
  float y = vUv.y;                       // 0 at the glowing tip, 1 at the top
  float x = ( vUv.x - 0.5 ) * uW;        // metres across
  float t = uTime;
  float yy = y * uH;
  // laminar near the tip, then curling: meander amplitude grows with height
  float c = sin( yy * 21.0 - t * 1.25 ) * 0.0035 * y + sin( yy * 47.0 - t * 2.3 + 1.3 ) * 0.0022 * y * y
          + sin( yy * 9.0 - t * 0.55 + 0.7 ) * 0.016 * y * y + sin( yy * 4.0 - t * 0.21 ) * 0.01 * y;
  float w = 0.0009 + 0.010 * y * y;
  float a = filament( x, c, w );
  float c2 = c + sin( yy * 29.0 - t * 1.6 + 2.0 ) * 0.012 * y * y;      // a second strand peeling off
  a = max( a, 0.7 * filament( x, c2, w * 1.3 ) * smoothstep( 0.3, 0.6, y ) );
  float c3 = c - sin( yy * 17.0 - t * 1.1 + 4.0 ) * 0.018 * y * y;
  a = max( a, 0.45 * filament( x, c3, w * 1.8 ) * smoothstep( 0.5, 0.85, y ) );
  a *= smoothstep( 0.0, 0.03, y ) * ( 1.0 - smoothstep( 0.45, 1.0, y ) );
  a *= 0.55 / ( 1.0 + 55.0 * w );
  vec3 col = mix( uColDay, uColNight, uLamps );
  gl_FragColor = vec4( col, a * mix( 0.85, 1.0, uLamps ) );
  #include <fog_fragment>
}`;

export function makeSmoke(ctx, height = 0.5, width = 0.12) {
  const u = ctx.env.uniforms;
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uH: { value: height }, uW: { value: width },
    uColDay: { value: new THREE.Color(0.62, 0.64, 0.66) }, uColNight: { value: new THREE.Color(0.34, 0.24, 0.16) },
  }]);
  uniforms.uTime = u.uTime; uniforms.uLamps = u.uLamps; uniforms.uDay = u.uDay;
  const m = new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, fog: true, side: THREE.DoubleSide });
  const g = new THREE.PlaneGeometry(width, height, 1, 1); g.translate(0, height / 2, 0);
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'incense_smoke'; mesh.frustumCulled = false; mesh.renderOrder = 5;
  mesh.userData.noShadow = true; mesh.userData.noAO = true; mesh.userData.noRainOcc = true;
  return mesh;
}
