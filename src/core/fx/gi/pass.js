// Minimal full-screen pass runner for the GI bake (RawShaderMaterial, GLSL3, MRT, array/3D layers).
import * as THREE from 'three';

export const FS_VERT = /* glsl */`
in vec3 position;
void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

export const HEADER = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
#define texture2D texture
`;

export function rawMat(fragmentShader, uniforms = {}, defines = '') {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: FS_VERT, fragmentShader: HEADER + defines + fragmentShader,
    uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
}

export class PassRunner {
  constructor(renderer, precompile = null) {
    this.renderer = renderer;
    this.precompile = precompile;   // r5: core ctx.precompile(root, cam, { target }) (non-blocking compile)
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.mesh = new THREE.Mesh(g); this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene(); this.scene.add(this.mesh);
    this.scene.matrixWorldAutoUpdate = false;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.passes = 0;
  }
  /**
   * r5: compile `mat` for a render into `target` WITHOUT blocking the main thread (core ctx.precompile:
   * KHR_parallel_shader_compile + completion polling) before its first run. Without it three links the program
   * synchronously on first use (cold cache: 0.2-5 s per bake program, the 'combine 4.6 s' task of the share
   * package). `target` must be a render target of the kind the pass renders into (program keys differ between
   * the canvas and render targets). No-op when the core helper is missing.
   */
  async prep(mat, target) {
    if (!this.precompile || !mat) return 0;
    this.mesh.material = mat;
    try { return await this.precompile(this.scene, this.cam, { target }); } catch (e) { return 0; }
  }
  /** render `mat` into `target` (layer for array/3D targets), optionally restricted to viewport [x,y,w,h] */
  run(mat, target, layer = 0, vp = null) {
    const r = this.renderer;
    if (target) {
      if (vp) { target.viewport.set(vp[0], vp[1], vp[2], vp[3]); target.scissor.set(vp[0], vp[1], vp[2], vp[3]); target.scissorTest = true; }
      else { target.viewport.set(0, 0, target.width, target.height); target.scissorTest = false; }
    }
    this.mesh.material = mat;
    const ac = r.autoClear; r.autoClear = false;
    r.setRenderTarget(target, layer);
    r.render(this.scene, this.cam);
    r.autoClear = ac;
    this.passes++;
  }
  dispose() { this.mesh.geometry.dispose(); }
}

/** float render target helper */
export function floatRT(w, h, o = {}) {
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: o.type ?? THREE.HalfFloatType, format: THREE.RGBAFormat, count: o.count ?? 1,
    minFilter: o.filter ?? THREE.NearestFilter, magFilter: o.filter ?? THREE.NearestFilter,
    depthBuffer: !!o.depth, stencilBuffer: false, generateMipmaps: false,
  });
  for (const t of rt.textures) { t.generateMipmaps = false; t.colorSpace = THREE.NoColorSpace; }
  return rt;
}
