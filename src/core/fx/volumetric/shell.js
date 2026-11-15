// Shell depth layer for the volumetric FX.
// Lantern shells (silk, paper, their frames) are tagged noAO by their modules, so the core prepass leaves them out
// of the scene depth. The ray march would then run straight through a lantern and integrate the air inside it,
// where the lamp's 1/r^2 in-scatter is near-singular, on top of the lantern face (painted characters vanish under a
// glow blob). Here the housing meshes found by the occlusion capture are drawn each frame (as light proxies that
// share the source geometry and follow its world matrix: lanterns sway) into a full-res window-depth target with the
// same encoding as the prepass depth (gl_FragCoord.z, same jittered camera). The depth downsample and the composite
// take min(prepass, shell): the march stops at the shell exactly where the lantern is drawn.
// Engine request (cleaner): lights.addLamp({ housing }) + a userData.prepassMaterial on lantern shells, so the core
// depth itself contains them; this layer then becomes empty and costs nothing.
import * as THREE from 'three';

const VS = /* glsl */`
void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`;
const FS = /* glsl */`
void main() { gl_FragColor = vec4( gl_FragCoord.z, 0.0, 0.0, 1.0 ); }`;

export class ShellDepth {
  constructor() {
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, fog: false, lights: false });
    this.proxies = [];          // [proxy, source]
    this.rt = null;
    this.far = new THREE.DataTexture(new Float32Array([1, 1, 1, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
    this.far.needsUpdate = true;
    this.w = 0; this.h = 0;
    this.drawn = 0;
  }

  /** meshes: the housing meshes missing from the core prepass (occlusion entries' depthMeshes). */
  setMeshes(meshes) {
    for (const [p] of this.proxies) this.scene.remove(p);
    this.proxies.length = 0;
    const seen = new Set();
    for (const src of meshes) {
      if (!src || seen.has(src) || !src.geometry) continue;
      seen.add(src);
      const p = new THREE.Mesh(src.geometry, this.mat);
      p.matrixAutoUpdate = false; p.frustumCulled = src.frustumCulled;
      this.scene.add(p);
      this.proxies.push([p, src]);
    }
  }

  get count() { return this.proxies.length; }
  /** the texture the passes sample: the shell depth, or a 1x1 "far" texture when there is nothing to draw */
  get texture() { return this.rt && this.proxies.length ? this.rt.texture : this.far; }

  setSize(w, h) {
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    if (!this.rt) {
      this.rt = new THREE.WebGLRenderTarget(w, h, {
        type: THREE.FloatType, format: THREE.RedFormat, depthBuffer: true, generateMipmaps: false,
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      });
      this.rt.texture.name = 'vfx.shellDepth';
    } else this.rt.setSize(w, h);
  }

  render(renderer, camera) {
    if (!this.proxies.length || !this.rt) return;
    let n = 0;
    for (const [p, src] of this.proxies) {
      let vis = src.visible && src.parent !== null;
      for (let o = src.parent; vis && o; o = o.parent) vis = o.visible;
      p.visible = vis;
      if (vis) { p.matrixWorld.copy(src.matrixWorld); n++; }
    }
    this.drawn = n;
    const prevRT = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
    const cc = renderer.getClearColor(this._c || (this._c = new THREE.Color())), ca = renderer.getClearAlpha();
    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0xffffff, 1); renderer.autoClear = false;
    renderer.clear(true, true, false);
    if (n) renderer.render(this.scene, camera);
    renderer.setClearColor(cc, ca); renderer.autoClear = prevAuto;
    renderer.setRenderTarget(prevRT);
  }

  dispose() { this.rt?.dispose(); this.mat.dispose(); this.far.dispose(); }
}
