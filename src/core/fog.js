// Global exponential HEIGHT fog, injected into three's fog shader chunks.
// We use a THREE.Fog instance only as a uniform carrier:
//   scene.fog.color = fog colour, fog.near = density (1/m), fog.far = height falloff (1/m).
// Any material with `fog: true` (built-ins, and ShaderMaterials that include the
// fog_* chunks + UniformsLib.fog) gets the same atmosphere automatically.
import * as THREE from 'three';

let installed = false;
export function installHeightFog() {
  if (installed) return; installed = true;
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = /* glsl */`
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorldPos;
#endif`;
  C.fog_vertex = /* glsl */`
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogWorldPos = transpose( mat3( viewMatrix ) ) * ( mvPosition.xyz - viewMatrix[ 3 ].xyz );
#endif`;
  C.fog_pars_fragment = /* glsl */`
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogWorldPos;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  float heightFogAmount( vec3 worldPos ) {
    vec3 ray = worldPos - cameraPosition;
    float dist = length( ray );
    #ifdef FOG_EXP2
      float dens = fogDensity; float k = 0.05;
    #else
      float dens = fogNear; float k = max( fogFar, 1e-4 );
    #endif
    float camH = max( cameraPosition.y, -1.0 );
    float ry = ray.y;
    float e0 = exp( - k * camH );
    float integ = abs( ry ) > 1e-3 ? ( 1.0 - exp( - k * ry ) ) / ( k * ry ) : 1.0;
    float amount = dens * e0 * integ * dist;
    return 1.0 - exp( - max( amount, 0.0 ) );
  }
#endif`;
  C.fog_fragment = /* glsl */`
#ifdef USE_FOG
  float fogFactor = heightFogAmount( vFogWorldPos );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`;
}
// Note: vFogWorldPos = R^T (mv - t) = world position (camera-independent of instancing).
