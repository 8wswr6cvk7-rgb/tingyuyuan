// Rain occlusion: a top-down height map of the highest solid surface at each (x,z).
// Built once after all scene modules (before weather). Uses:
//   - wet materials: a fragment is "exposed" if its world y >= occluder height - tol
//     (so ground under eaves, porch floors and interiors stay dry; tops of roofs/rocks get wet)
//   - rain particles: kill drops below the occluder (no rain indoors)
// Objects with userData.noRainOcc (foliage, particles, water, sky, glass) are skipped.
// Exposed via ctx.env.uniforms.{uRainOccMap,uRainOccBounds,uRainOccValid} and ctx.rainOcc.heightAt(x,z).
import * as THREE from 'three';

const VS = /* glsl */`
varying float vY;
void main() {
  vec4 p = vec4( position, 1.0 );
  #ifdef USE_INSTANCING
    p = instanceMatrix * p;
  #endif
  vec4 wp = modelMatrix * p;
  vY = wp.y;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const FS = /* glsl */`
varying float vY;
void main() { gl_FragColor = vec4( vY + 100.0, 0.0, 0.0, 1.0 ); } // +100 offset; cleared 0 => open sky`;

export function buildRainOcclusion(ctx, { minX = -32, minZ = -26, sizeX = 64, sizeZ = 52, res = ctx.quality?.rainOccRes ?? 512, top = 40 } = {}) {
  const { renderer, scene } = ctx;
  const rt = new THREE.WebGLRenderTarget(res, Math.round(res * sizeZ / sizeX), {
    type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: true, generateMipmaps: false,
  });
  const cam = new THREE.OrthographicCamera(-sizeX / 2, sizeX / 2, sizeZ / 2, -sizeZ / 2, 0.1, top + 10);
  cam.position.set(minX + sizeX / 2, top, minZ + sizeZ / 2);
  cam.up.set(0, 0, -1);                 // image +v -> world -z
  cam.lookAt(minX + sizeX / 2, 0, minZ + sizeZ / 2);
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide });

  // hide non-occluders
  const hidden = [];
  scene.traverse((o) => {
    if (!o.visible) return;
    const n = o.name || '';
    const skip = o.userData.noRainOcc || o.userData.foliage || o.userData.interior || o.isPoints || o.isLine || o.isSprite || n === 'interior_rooms' || n === 'interior_hall' || n === 'pavilions-tiles' || n.startsWith('paving_') || n.startsWith('hall_tile_') || n.startsWith('walls_town_') || n === 'terrain_near' || n === 'terrain_far';
    if (skip) { o.visible = false; hidden.push(o); }
  });
  const prevBg = scene.background, prevFog = scene.fog, prevOverride = scene.overrideMaterial;
  scene.background = null; scene.fog = null; scene.overrideMaterial = mat;
  const prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
  renderer.setClearColor(new THREE.Color(0, 0, 0), 1);     // 0 => -100 after offset = open sky
  renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam);
  renderer.setRenderTarget(null);
  renderer.setClearColor(prevClear, prevAlpha);
  scene.background = prevBg; scene.fog = prevFog; scene.overrideMaterial = prevOverride;
  hidden.forEach((o) => { o.visible = true; });

  // CPU copy for queries
  const w = rt.width, h = rt.height;
  const buf = new Float32Array(w * h * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
  const heights = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) heights[i] = buf[i * 4] - 100;

  // second pass: rocks-only channel (objects tagged userData.terrainFeature, e.g. rockery), CPU only
  const rt2 = new THREE.WebGLRenderTarget(rt.width, rt.height, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: true, generateMipmaps: false });
  const hidden2 = [];
  scene.traverse((o) => { if (o.visible && (o.isMesh || o.isPoints || o.isLine || o.isSprite) && !o.userData.terrainFeature) { o.visible = false; hidden2.push(o); } });
  const prevBg2 = scene.background, prevFog2 = scene.fog;
  scene.background = null; scene.fog = null; scene.overrideMaterial = mat;
  renderer.setClearColor(new THREE.Color(0, 0, 0), 1);
  renderer.setRenderTarget(rt2); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null);
  renderer.setClearColor(prevClear, prevAlpha);
  scene.background = prevBg2; scene.fog = prevFog2; scene.overrideMaterial = prevOverride;
  hidden2.forEach((o) => { o.visible = true; });
  renderer.readRenderTargetPixels(rt2, 0, 0, w, h, buf);
  const rockHeights = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) rockHeights[i] = buf[i * 4] - 100;
  rt2.dispose();

  const u = ctx.env.uniforms;
  u.uRainOccMap.value = rt.texture;
  u.uRainOccBounds.value.set(minX, minZ, sizeX, sizeZ);
  u.uRainOccValid.value = 1;

  // texel (u,v): u = (x-minX)/sizeX, v = 1 - (z-minZ)/sizeZ  (because camera up = -z)
  return {
    texture: rt.texture, bounds: { minX, minZ, sizeX, sizeZ }, width: w, height: h,
    /** highest occluding surface y at (x,z), or -100 if open sky */
    heightAt(x, z) {
      const uu = (x - minX) / sizeX, vv = 1 - (z - minZ) / sizeZ;
      if (uu < 0 || uu > 1 || vv < 0 || vv > 1) return -100;
      const px = Math.min(w - 1, Math.floor(uu * w)), py = Math.min(h - 1, Math.floor(vv * h));
      return heights[py * w + px];
    },
    /** highest surface of objects tagged terrainFeature (rocks) at (x,z), or -100 */
    rockHeightAt(x, z) {
      const uu = (x - minX) / sizeX, vv = 1 - (z - minZ) / sizeZ;
      if (uu < 0 || uu > 1 || vv < 0 || vv > 1) return -100;
      const px = Math.min(w - 1, Math.floor(uu * w)), py = Math.min(h - 1, Math.floor(vv * h));
      return rockHeights[py * w + px];
    },
    /** true if a point is under cover (something solid above it) */
    sheltered(x, y, z, tol = 0.15) { return this.heightAt(x, z) > y + tol; },
  };
}
// GLSL helper for materials/particles (paste into shaders that bind the env uniforms):
export const RAIN_OCC_GLSL = /* glsl */`
uniform sampler2D uRainOccMap; uniform vec4 uRainOccBounds; uniform float uRainOccValid;
float rainOccHeight( vec2 xz ) {
  vec2 uv = vec2( ( xz.x - uRainOccBounds.x ) / uRainOccBounds.z, 1.0 - ( xz.y - uRainOccBounds.y ) / uRainOccBounds.w );
  if ( uRainOccValid < 0.5 || any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return -100.0;
  return texture2D( uRainOccMap, uv ).r - 100.0;
}
// 1 = open to the sky (gets rained on), 0 = sheltered. Soft over ~soft metres of height.
float rainExposure( vec3 wp, float soft ) {
  float h = rainOccHeight( wp.xz );
  return 1.0 - smoothstep( 0.05, 0.05 + soft, h - wp.y );
}`;
