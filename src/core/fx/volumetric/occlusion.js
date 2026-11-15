// Lamp occlusion atlas for the volumetric FX.
// For every managed lamp we capture what its light can reach: a cube "distance" render around the lamp
// (opaque occluders in R, translucent window paper / gauze in G, both as distance / range), converted into
// one octahedral tile of a shared RG16F atlas. The raymarcher then knows, for any point of air, whether a
// lamp's light gets there — light pours out of open doors and through lattice/paper in shafts instead of
// glowing through walls and roofs. Captures are static (rendered once after build; re-captured only if a
// lamp moved noticeably). The lamp's own housing (lantern frame, silk, cage) is excluded.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

export const OCT_GLSL = /* glsl */`
vec2 vfxSignNZ( vec2 v ) { return vec2( v.x >= 0.0 ? 1.0 : -1.0, v.y >= 0.0 ? 1.0 : -1.0 ); }
// unit direction -> [-1,1]^2 (y-up octahedron)
vec2 vfxOctEncode( vec3 v ) {
  vec2 p = v.xz * ( 1.0 / ( abs( v.x ) + abs( v.y ) + abs( v.z ) ) );
  return ( v.y <= 0.0 ) ? ( 1.0 - abs( p.yx ) ) * vfxSignNZ( p ) : p;
}
vec3 vfxOctDecode( vec2 e ) {
  vec3 v = vec3( e.x, 1.0 - abs( e.x ) - abs( e.y ), e.y );
  if ( v.y < 0.0 ) v.xz = ( 1.0 - abs( v.zx ) ) * vfxSignNZ( v.xz );
  return normalize( v );
}`;

const DIST_VS = /* glsl */`
#include <common>
#include <batching_pars_vertex>
varying vec3 vWorld;
void main() {
  #include <batching_vertex>
  #include <begin_vertex>
  vec4 wp = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    wp = batchingMatrix * wp;
  #endif
  #ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
  #endif
  wp = modelMatrix * wp;
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const DIST_FS = /* glsl */`
uniform vec3 uLamp; uniform float uInvRange, uClip;
varying vec3 vWorld;
void main() {
  float d = length( vWorld - uLamp );
  if ( d < uClip ) discard;
  gl_FragColor = vec4( d * uInvRange, 0.0, 0.0, 1.0 );
}`;

const CONV_FS = /* glsl */`
${OCT_GLSL}
uniform samplerCube tOpaque, tTrans;
varying vec2 vUv;
void main() {
  vec3 dir = vfxOctDecode( vUv * 2.0 - 1.0 );
  // conservative: nearest occluder among a tiny cone (no leaks through thin, sub-texel geometry)
  vec3 t1 = normalize( cross( dir, abs( dir.y ) < 0.9 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 ) ) );
  vec3 t2 = cross( dir, t1 );
  float e = 0.0016;
  float o = textureCube( tOpaque, dir ).r;
  o = min( o, textureCube( tOpaque, dir + t1 * e ).r );
  o = min( o, textureCube( tOpaque, dir - t1 * e ).r );
  o = min( o, textureCube( tOpaque, dir + t2 * e ).r );
  o = min( o, textureCube( tOpaque, dir - t2 * e ).r );
  float tr = textureCube( tTrans, dir ).r;
  gl_FragColor = vec4( o, tr, 0.0, 1.0 );
}`;

const TRANSLUCENT_RE = /paper|gauze|silk|纸|纱|绢/i;

export class LampOcclusion {
  constructor(ctx, { tileRes = 512, cols = 8, rows = 3, cubeRes = 512, rangeScale = 1 } = {}) {
    this.ctx = ctx;
    this.rangeScale = rangeScale;
    this.tileRes = tileRes; this.cols = cols; this.rows = rows;
    this.maxTiles = cols * rows;
    this.atlas = new THREE.WebGLRenderTarget(cols * tileRes, rows * tileRes, {
      type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
    });
    this.atlas.texture.name = 'vfx.lampOcclusion';
    const cubeOpts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, depthBuffer: true };
    this.cubeO = new THREE.WebGLCubeRenderTarget(cubeRes, cubeOpts);
    this.cubeT = new THREE.WebGLCubeRenderTarget(cubeRes, cubeOpts);
    this.camO = new THREE.CubeCamera(0.04, 10, this.cubeO);
    this.camT = new THREE.CubeCamera(0.04, 10, this.cubeT);
    this.distMat = new THREE.ShaderMaterial({
      uniforms: { uLamp: { value: new THREE.Vector3() }, uInvRange: { value: 0.1 }, uClip: { value: 0.06 } },
      vertexShader: DIST_VS, fragmentShader: DIST_FS, side: THREE.DoubleSide, fog: false, lights: false,
    });
    this.conv = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tOpaque: { value: this.cubeO.texture }, tTrans: { value: this.cubeT.texture } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: CONV_FS, depthTest: false, depthWrite: false,
    }));
    this.entries = new Map();   // lamp record -> { tile, pos, range }
    this.lastMs = 0; this.captures = 0; this.housingHidden = 0;
    this.legacyHousing = false;   // in-page A/B only: the pre-fix housing test (small meshes only)
    this._cleared = false;
  }

  _classify() {
    const { scene } = this.ctx;
    const sky = this.ctx.env.sky;
    const list = [];
    const box = new THREE.Box3();
    scene.traverse((o) => {
      if (!o.isMesh || o === sky) return;
      const u = o.userData;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m || m.visible === false) return;
      let cls = 1;
      if (u.foliage || u.noShadow) cls = 0;
      else if (m.transparent && !(m.alphaTest > 0)) cls = 0;
      else if (m.alphaTest > 0) cls = 0;                                    // leaf / grass cards: light passes
      else if (TRANSLUCENT_RE.test(m.name || '') || TRANSLUCENT_RE.test(o.name || '')) cls = 2;   // window paper, gauze
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      if (o.isInstancedMesh) { if (!o.boundingBox) o.computeBoundingBox(); box.copy(o.boundingBox); }
      else box.copy(o.geometry.boundingBox);
      box.applyMatrix4(o.matrixWorld);
      list.push({ o, cls, box: box.clone(), diag: box.getSize(new THREE.Vector3()).length() });
    });
    return list;
  }

  /** (re)capture every lamp in `lamps` (records of ctx.lights.lamps) that needs it. */
  capture(lamps, force = false, maxCount = Infinity) {
    const { renderer, scene } = this.ctx;
    const t0 = performance.now();
    if (force) scene.updateMatrixWorld(true);
    const todo = [];
    const p = new THREE.Vector3();
    for (const rec of lamps) {
      const L = rec.light;
      L.getWorldPosition(p);
      const range = (L.distance > 0 ? L.distance : 12) * this.rangeScale;
      let e = this.entries.get(rec);
      if (!e) {
        if (this.entries.size >= this.maxTiles) continue;
        e = { tile: this.entries.size, pos: new THREE.Vector3(1e9, 0, 0), range, housing: 0 };
        this.entries.set(rec, e);
      }
      if ((force || e.pos.distanceToSquared(p) > 0.5 * 0.5) && todo.length < maxCount) { e.pos.copy(p); e.range = range; todo.push(e); }
    }
    if (!todo.length) return 0;
    const items = this._classify();

    // renderer state
    const prevRT = renderer.getRenderTarget();
    const prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
    const prevAuto = renderer.autoClear;
    const sm = renderer.shadowMap, prevSmAuto = sm.autoUpdate, prevSmNeeds = sm.needsUpdate;
    const prevBg = scene.background, prevFog = scene.fog, prevOverride = scene.overrideMaterial;
    sm.autoUpdate = false; sm.needsUpdate = false;
    scene.background = null; scene.fog = null; scene.overrideMaterial = this.distMat;
    renderer.autoClear = true;
    renderer.setClearColor(new THREE.Color(1, 1, 1), 1);

    if (!this._cleared) {   // whole atlas = "nothing in the way"
      renderer.setRenderTarget(this.atlas); renderer.clear(true, false, false); this._cleared = true;
    }
    // remember visibility of everything we touch
    const vis = items.map((it) => it.o.visible);
    const setVis = (fn) => { for (let i = 0; i < items.length; i++) items[i].o.visible = vis[i] && fn(items[i]); };
    const hiddenOthers = [];
    scene.traverse((o) => { if ((o.isPoints || o.isLine || o.isSprite) && o.visible) { o.visible = false; hiddenOthers.push(o); } });
    const skyVis = this.ctx.env.sky.visible; this.ctx.env.sky.visible = false;

    const u = this.distMat.uniforms;
    const ex = new THREE.Box3();
    for (const e of todo) {
      // housing: meshes whose bounds contain the lamp and that are small (lantern frame, silk, cage, candle) or a
      // slim hanging assembly (frame + rod/pole up to the ceiling: diag > 1.7 but only a lantern's width around the
      // lamp). The lantern's own caps must not throw hard occlusion cones: the real emitter is the whole silk shell.
      const housing = new Set();
      for (const it of items) {
        ex.copy(it.box).expandByScalar(0.03);
        if (!ex.containsPoint(e.pos)) continue;
        const b = it.box;
        const hx = Math.max(e.pos.x - b.min.x, b.max.x - e.pos.x), hz = Math.max(e.pos.z - b.min.z, b.max.z - e.pos.z);
        if (it.diag <= 1.7 || (!this.legacyHousing && hx <= 0.45 && hz <= 0.45 && b.max.y - b.min.y <= 4.0)) housing.add(it);
      }
      this._describeHousing(e, housing);
      e.housing = housing.size; this.housingHidden += housing.size;
      u.uLamp.value.copy(e.pos); u.uInvRange.value = 1 / e.range; u.uClip.value = 0.06;
      for (const cam of [this.camO, this.camT]) {
        cam.position.copy(e.pos); cam.updateMatrixWorld(true);
        for (const c of cam.children) { c.far = e.range + 0.3; c.near = 0.04; c.updateProjectionMatrix(); }
      }
      setVis((it) => it.cls === 1 && !housing.has(it));
      this.camO.update(renderer, scene);
      setVis((it) => it.cls === 2 && !housing.has(it));
      this.camT.update(renderer, scene);
      // convert into the atlas tile
      const tx = e.tile % this.cols, ty = Math.floor(e.tile / this.cols);
      this.atlas.viewport.set(tx * this.tileRes, ty * this.tileRes, this.tileRes, this.tileRes);
      renderer.setRenderTarget(this.atlas);
      renderer.autoClear = false;            // a clear would wipe the whole atlas (glClear ignores the viewport)
      this.conv.render(renderer);
      renderer.autoClear = true;
      this.captures++;
    }
    this.atlas.viewport.set(0, 0, this.atlas.width, this.atlas.height);
    // restore
    for (let i = 0; i < items.length; i++) items[i].o.visible = vis[i];
    for (const o of hiddenOthers) o.visible = true;
    this.ctx.env.sky.visible = skyVis;
    scene.background = prevBg; scene.fog = prevFog; scene.overrideMaterial = prevOverride;
    sm.autoUpdate = prevSmAuto; sm.needsUpdate = prevSmNeeds;
    renderer.autoClear = prevAuto;
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.setRenderTarget(prevRT);
    this.lastMs = performance.now() - t0;
    return todo.length;
  }

  /**
   * What the volumetric pass needs to know about a lamp's housing:
   *  shellR   horizontal radius of the glowing shell (silk / paper / glass) around the lamp: the emitter size that
   *           softens the 1/r^2 core of the in-scatter (an extended source has no singularity)
   *  emissive the housing material that glows (its live emissive * intensity = the luminance of the lantern face,
   *           used to keep a lamp's halo below the brightness of the lamp itself)
   *  depthMeshes housing meshes the core prepass leaves out of the scene depth (noAO / transparent): rendered into
   *           the volumetric pass' own shell-depth layer so the march stops at the shell instead of integrating the
   *           air (and the near-singular in-scatter) inside the lantern on top of its face
   */
  _describeHousing(e, housing) {
    let shellR = 0, emissive = null, emLum = 0;
    const depthMeshes = [];
    for (const it of housing) {
      const o = it.o, u = o.userData;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const lum = m.emissive ? (0.2126 * m.emissive.r + 0.7152 * m.emissive.g + 0.0722 * m.emissive.b) : 0;
      const b = it.box;
      const r = Math.max(e.pos.x - b.min.x, b.max.x - e.pos.x, e.pos.z - b.min.z, b.max.z - e.pos.z);
      if (lum > 0.02 && r < 0.6) {
        shellR = Math.max(shellR, r);
        if (lum >= emLum) { emLum = lum; emissive = m; }
      }
      const hiddenInPrepass = !u.prepassMaterial && (u.noAO || u.foliage || (m.transparent && !(m.alphaTest > 0)));
      if (hiddenInPrepass && !o.isInstancedMesh && !o.isBatchedMesh && !o.isSkinnedMesh) depthMeshes.push(o);
    }
    e.shellR = shellR; e.emissive = emissive; e.depthMeshes = depthMeshes;
  }

  tileOf(rec) { const e = this.entries.get(rec); return e ? e.tile : -1; }
  entryOf(rec) { return this.entries.get(rec) || null; }

  dispose() {
    this.atlas.dispose(); this.cubeO.dispose(); this.cubeT.dispose(); this.distMat.dispose(); this.conv.dispose();
  }
}
