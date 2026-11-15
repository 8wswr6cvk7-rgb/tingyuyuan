// Screen-space inputs of the GI material patch, packed once per frame right after the normal/depth prepass
// (fx afterPrepass hook), so the material patch spends ONE sampler on them (heavy materials sit at 15 of 16):
//   R  GTAO of this frame (post.js 'material' AO mode: computeAO(), denoised, prepass depth + normals)
//   G  view distance of the prepass surface (m, positive): the material matches its fragment against it, so
//      transparent / prepass-hidden surfaces (glass, paper, foliage) do not pick up the AO of what is behind them
//   B  cover height: rain-occlusion height map (core/rainocc.js) at the surface's xz minus the surface's y (m).
//      Fix 3: the GI cover map (gi/cover.js: the same map without rocks, so a rock is never 'covered' by itself).
//      > ~0.1 = something solid above (roof, eave); ~0 = the top surface itself; very negative = open
//   A  r5 (detail#5): soft cover fraction (gi/cover.js giCovSoft: disc average, penumbra ~ cover height above the
//      surface) — the materials' outdoor / under-cover rule; B stays the hard height for the roof side test
// Cost: ~0.05 ms at 2560x1440 (one full-screen pass, 3 fetches per pixel) + the GTAO that post.js no longer runs
// as a beauty multiply.
import * as THREE from 'three';
import { rawMat } from './pass.js';
import { RAIN_OCC_GLSL } from '../../rainocc.js';
import { COVER_GLSL } from './cover.js';

export function createScreenInputs(ctx, api, runner, cover) {
  const post = api.post;
  if (!post || !post.gtao || !post.computeAO || !post.setAOMode) return null;
  const gtao = post.gtao;
  const u = ctx.env.uniforms;
  const rt = new THREE.WebGLRenderTarget(Math.max(1, gtao.width), Math.max(1, gtao.height), {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
  });
  rt.texture.colorSpace = THREE.NoColorSpace;
  const mat = rawMat(RAIN_OCC_GLSL + COVER_GLSL + /* glsl */`
uniform highp sampler2D tAO, tDepth;
uniform mat4 uProjInv, uCamWorld;
uniform float uAO;
out vec4 oC;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  float d = texelFetch( tDepth, px, 0 ).x;
  if ( d >= 1.0 ) { oC = vec4( 1.0, 1e4, - 100.0, 0.0 ); return; }
  vec2 uv = ( vec2( px ) + 0.5 ) / vec2( textureSize( tDepth, 0 ) );
  vec4 c = uProjInv * vec4( vec3( uv, d ) * 2.0 - 1.0, 1.0 );
  vec3 vp = c.xyz / c.w;
  vec3 wp = ( uCamWorld * vec4( vp, 1.0 ) ).xyz;
  float ao = uAO > 0.5 ? texelFetch( tAO, px, 0 ).r : 1.0;
  oC = vec4( ao, - vp.z, max( giCovHeight( wp.xz ) - wp.y, - 100.0 ), giCovSoft( wp ) );
}`, {
    tAO: { value: gtao.pdRenderTarget.texture }, tDepth: { value: gtao.depthTexture },
    uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uAO: { value: 1 },
    uRainOccMap: u.uRainOccMap, uRainOccBounds: u.uRainOccBounds, uRainOccValid: u.uRainOccValid,
    uGiCovMap: cover.uniforms.uGiCovMap, uGiCovOn: cover.uniforms.uGiCovOn, uGiCovSoft: cover.uniforms.uGiCovSoft,
  });
  const st = { ao: true, packMs: 0, frames: 0 };
  let aoOn = false;
  return {
    texture: rt.texture,
    target: rt,
    st,
    /** AO in the materials (true) or the stock GTAO multiply over the beauty (false, A/B) */
    setAO(on) { aoOn = !!on; post.setAOMode(aoOn ? 'material' : 'beauty'); st.ao = aoOn; },
    get aoOn() { return aoOn; },
    /** afterPrepass: GTAO of this frame's prepass (material mode only) + pack */
    run(renderer) {
      if (rt.width !== gtao.width || rt.height !== gtao.height) rt.setSize(gtao.width, gtao.height);
      if (aoOn) post.computeAO(renderer);
      const cam = ctx.camera;
      mat.uniforms.uProjInv.value.copy(cam.projectionMatrixInverse);
      mat.uniforms.uCamWorld.value.copy(cam.matrixWorld);
      mat.uniforms.tAO.value = gtao.pdRenderTarget.texture;
      mat.uniforms.tDepth.value = gtao.depthTexture;
      mat.uniforms.uAO.value = aoOn ? 1 : 0;
      runner.run(mat, rt);
      renderer.setRenderTarget(null);
      st.frames++;
    },
    dispose() { rt.dispose(); mat.dispose(); },
  };
}
