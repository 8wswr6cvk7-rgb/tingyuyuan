// Shared, quiet wind sway for vegetation (vertex displacement via onBeforeCompile).
// applyWind(material, ctx, opts) — works with MeshStandard/Physical/Lambert/Basic and InstancedMesh.
// Weight per vertex: attribute `windWeight` (float 0..1) if present, else (object-space y / opts.height)^2.
// opts: { height=4 (m, object-space y where sway reaches full), amp=0.12 (m at full weight),
//         flutter=0.02 (m, fast leaf flutter), freq=1 (speed multiplier), stiff=0 (0..1) }
// Also sets a matching customDepthMaterial/customDistanceMaterial so shadows move with leaves.
import * as THREE from 'three';

const PARS = /* glsl */`
uniform float uTime;
uniform vec4 uWind;           // dir.x, dir.z, strength, gust
uniform vec4 uWindParams;     // height, amp, flutter, freq
#ifdef WIND_ATTR
attribute float windWeight;
#endif
vec3 windOffset( vec3 objPos, vec3 worldBase ) {
  #ifdef WIND_ATTR
    float w = windWeight;
  #else
    float hh = clamp( objPos.y / uWindParams.x, 0.0, 1.5 );
    float w = hh * hh;
  #endif
  float t = uTime * uWindParams.w;
  float phase = dot( worldBase.xz, vec2( 0.13, 0.17 ) );
  float s = uWind.z * ( 0.55 + 0.45 * uWind.w );
  float sway = sin( t * 0.9 + phase ) * 0.6 + sin( t * 1.7 + phase * 1.9 ) * 0.3 + sin( t * 0.37 + phase * 0.5 ) * 0.5;
  vec3 off = vec3( uWind.x, 0.0, uWind.y ) * ( 0.35 + sway ) * s * uWindParams.y * w;
  float fl = sin( t * 6.3 + objPos.x * 7.0 + objPos.z * 5.0 + phase * 3.0 ) * cos( t * 4.1 + objPos.y * 6.0 );
  off += vec3( fl, fl * 0.6, -fl * 0.8 ) * uWindParams.z * w * s;
  off.y -= length( off.xz ) * 0.15;
  return off;
}`;
const BODY = /* glsl */`
  #include <begin_vertex>
  {
    vec3 _base = vec3( 0.0 );
    #ifdef USE_INSTANCING
      _base = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
    #else
      _base = ( modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
    #endif
    vec3 _off = windOffset( transformed, _base );
    // offset is in world-ish units; convert direction into object space approximately
    #ifdef USE_INSTANCING
      _off = ( inverse( mat3( modelMatrix * instanceMatrix ) ) * _off );
    #else
      _off = ( inverse( mat3( modelMatrix ) ) * _off );
    #endif
    transformed += _off;
  }`;

function patch(shader, ctx, params, useAttr) {
  shader.uniforms.uTime = ctx.env.uniforms.uTime;
  shader.uniforms.uWind = ctx.env.uniforms.uWind;
  shader.uniforms.uWindParams = { value: params };
  shader.vertexShader = (useAttr ? '#define WIND_ATTR\n' : '') + shader.vertexShader
    .replace('#include <common>', '#include <common>\n' + PARS)
    .replace('#include <begin_vertex>', BODY);
}

/**
 * Build a variant of another material class (e.g. MeshNormalMaterial for the AO prepass) that sways
 * exactly like `material` (which must have been passed through applyWind). Returns null otherwise.
 */
export function windVariant(material, ctx, Klass, props = {}) {
  const params = material.userData.windParams; if (!params) return null;
  const useAttr = !!material.userData.windAttr;
  const m = new Klass(props);
  m.onBeforeCompile = (shader) => patch(shader, ctx, params, useAttr);
  m.customProgramCacheKey = () => 'windvar' + Klass.name + (useAttr ? 'A' : '');
  return m;
}

export function applyWind(material, ctx, opts = {}) {
  const params = new THREE.Vector4(opts.height ?? 4, opts.amp ?? 0.12, opts.flutter ?? 0.02, opts.freq ?? 1);
  const useAttr = !!opts.attribute;
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => { prev?.call(material, shader, renderer); patch(shader, ctx, params, useAttr); };
  const prevKey = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () => (prevKey ? prevKey() : '') + '|wind' + (useAttr ? 'A' : '');
  material.userData.windParams = params;
  material.userData.windAttr = useAttr;
  // shadow casters that sway with the plant
  const mk = (Klass, extra) => {
    const m = new Klass({ ...extra, alphaTest: material.alphaTest, map: material.map || null, alphaMap: material.alphaMap || null, side: material.side });
    m.onBeforeCompile = (shader) => patch(shader, ctx, params, useAttr);
    m.customProgramCacheKey = () => 'winddepth' + (useAttr ? 'A' : '');
    return m;
  };
  material.userData.windDepth = mk(THREE.MeshDepthMaterial, { depthPacking: THREE.RGBADepthPacking });
  material.userData.windDistance = mk(THREE.MeshDistanceMaterial, {});
  return material;
}
/** Call on each mesh using a wind material so its shadow sways too. */
export function windShadows(mesh) {
  const m = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (m?.userData.windDepth) { mesh.customDepthMaterial = m.userData.windDepth; mesh.customDistanceMaterial = m.userData.windDistance; }
}
