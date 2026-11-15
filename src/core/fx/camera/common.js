// Shared helpers for the camera FX (full-screen materials, render targets, GLSL snippets).
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

export const FS_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

/** Full-screen ShaderMaterial (no depth, no blending, no tone mapping / colour-space conversion). */
export function fsMaterial(fragmentShader, uniforms = {}, defines = {}) {
  return new THREE.ShaderMaterial({
    uniforms, defines, vertexShader: FS_VERT, fragmentShader,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
  });
}

export function makeRT(w, h, { type = THREE.HalfFloatType, filter = THREE.LinearFilter, format = THREE.RGBAFormat } = {}) {
  const rt = new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    type, format, minFilter: filter, magFilter: filter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
  });
  rt.texture.wrapS = rt.texture.wrapT = THREE.ClampToEdgeWrapping;
  return rt;
}

/** One quad reused for every blit (material swapped per draw). */
export class Blitter {
  constructor() { this.quad = new FullScreenQuad(null); }
  draw(renderer, material, target) {
    this.quad.material = material;
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }
  dispose() { this.quad.dispose(); }
}

// perspective depth [0,1] -> positive view-space distance along the optical axis
export const LINZ_GLSL = /* glsl */`
float camLinZ( float d, vec2 nf ) { return nf.x * nf.y / max( nf.y - d * ( nf.y - nf.x ), 1e-6 ); }`;

export const LUMA_GLSL = /* glsl */`
float camLuma( vec3 c ) { return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); }`;
