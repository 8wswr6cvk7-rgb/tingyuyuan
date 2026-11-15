// Motion vectors + complete depth for fx "temporal".
//
// Nothing in the engine writes per-object velocity, and TAA without it smears whatever moves on a still
// camera (the history is fetched from where a leaf / a swaying lantern is NOT any more, then clipped ->
// soft, blotchy "watercolour", trails behind bright lanterns). The AO prepass depth also lacks everything
// tagged foliage / noAO (ground covers, far town walls, lantern silk, flames), so camera reprojection uses
// the depth of whatever is BEHIND them. This pass fixes both, after the prepass, into one RGBA16F target
// (xy = uv motion cur - prev, z = previous linear depth, w = 1 where a motion vector was written) with its
// own depth texture (prepass depth + the hidden geometry) that the resolve uses instead of the prepass depth.
//
//  1. WIND twins. The prepass renders swaying vegetation with module twins of its vertex code (trees / plants
//     `prepassMaterial`, core wind.js `windVariant`). Each such MeshNormalMaterial gets a velocity twin: the
//     SAME onBeforeCompile chain, then every read of `uTime` in it is redirected to a global (#define) and the
//     vertex block <begin_vertex>..<project_vertex> runs twice: at the previous frame's time AND wind (uWind:
//     its gust scales the whole sway, so it is redirected too) -> previous object-space position, and at the
//     current ones (-> identical to the prepass). Both are projected with
//     the UNJITTERED current / previous view-projection; the fragment writes (ndcCur - ndcPrev) / 2.
//  2. RIGID movers: any mesh whose matrixWorld changed since the last frame (swaying lanterns, flickering
//     flame meshes, a door...) is drawn with its previous model matrix.
//  3. HIDDEN geometry (not in the prepass): opaque / alpha-tested static meshes with stock vertex code write
//     depth (+ zero motion); hidden wind foliage (plants `plPrepass`, trees `prepass`, core wind) writes depth
//     + motion through the twins of 1.; hidden rigid movers likewise through 2.
//  Visible surfaces (1., 2. on prepass meshes) test LEQUAL against the copied prepass depth with a polygon
//  offset and write no depth; hidden ones (3.) test and write depth, so the nearest surface wins.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { VS_QUAD, FS_DEPTHFILL } from './shaders.js';

export const LAYER_VEL = 29;

const VS_DECL = /* glsl */`
uniform float uTaaPrevTime;
uniform mat4 uTaaPrevVP;
uniform mat4 uTaaCurVP;
varying vec4 vTaaCur;
varying vec4 vTaaPrev;
float _taaTime;
float _taaNow() { return uTime; }
#define uTime _taaTime
`;
// the gust (uWind.w) scales the whole sway, so the previous position needs the previous wind too
const VS_DECL_WIND = /* glsl */`
uniform vec4 uTaaPrevWind;
vec4 _taaWind;
vec4 _taaWindNow() { return uWind; }
#define uWind _taaWind
`;
const VS_PROJ = /* glsl */`
#include <project_vertex>
{
  vec4 _tp = vec4( _taaPrevPos, 1.0 ), _tc = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    _tp = batchingMatrix * _tp; _tc = batchingMatrix * _tc;
  #endif
  #ifdef USE_INSTANCING
    _tp = instanceMatrix * _tp; _tc = instanceMatrix * _tc;
  #endif
  vTaaPrev = uTaaPrevVP * ( modelMatrix * _tp );
  vTaaCur = uTaaCurVP * ( modelMatrix * _tc );
}`;
const FS_DECL = /* glsl */`
varying vec4 vTaaCur;
varying vec4 vTaaPrev;
`;
const FS_OUT = /* glsl */`
  {
    vec2 _c = vTaaCur.xy / vTaaCur.w, _p = vTaaPrev.xy / vTaaPrev.w;
    gl_FragColor = vec4( ( _c - _p ) * 0.5, vTaaPrev.w, 1.0 );
  }
}`;

/** Rewrites an already-patched MeshNormalMaterial program into the velocity variant. false if not possible. */
function velocityPatch(s) {
  let vs = s.vertexShader;
  if (!/uniform\s+float\s+uTime\s*;/.test(vs)) return false;
  const a = vs.indexOf('#include <begin_vertex>');
  const b = vs.indexOf('#include <project_vertex>', a);
  if (a < 0 || b < 0) return false;
  const seg = vs.slice(a, b);
  const wind = /uniform\s+vec4\s+uWind\s*;/.test(vs);
  vs = vs.slice(0, a)
    + `vec3 _taaPrevPos;\n_taaTime = uTaaPrevTime;\n${wind ? '_taaWind = uTaaPrevWind;\n' : ''}{\n${seg}\n_taaPrevPos = transformed;\n}\n_taaTime = _taaNow();\n${wind ? '_taaWind = _taaWindNow();\n' : ''}`
    + seg + VS_PROJ + vs.slice(b + '#include <project_vertex>'.length);
  vs = vs.replace(/uniform\s+float\s+uTime\s*;/, (m) => m + '\n' + VS_DECL);
  if (wind) vs = vs.replace(/uniform\s+vec4\s+uWind\s*;/, (m) => m + '\n' + VS_DECL_WIND);
  s.vertexShader = vs;
  const fs = s.fragmentShader;
  const end = fs.lastIndexOf('}');
  s.fragmentShader = FS_DECL + fs.slice(0, end) + FS_OUT + fs.slice(end + 1);
  return true;
}

// generic material for rigid movers (TAA_RIGID) and hidden static occluders (depth + zero motion)
const VS_GENERIC = /* glsl */`
uniform mat4 uTaaPrevModel, uTaaPrevVP, uTaaCurVP;
varying vec4 vTaaCur;
varying vec4 vTaaPrev;
#ifdef TAA_ALPHA
uniform mat3 uMapTransform;
varying vec2 vTaaUv;
#endif
void main() {
  vec4 p = vec4( position, 1.0 );
  #ifdef USE_INSTANCING
    p = instanceMatrix * p;
  #endif
  #ifdef TAA_ALPHA
    vTaaUv = ( uMapTransform * vec3( uv, 1.0 ) ).xy;
  #endif
  vec4 wc = modelMatrix * p;
  vTaaCur = uTaaCurVP * wc;
  vTaaPrev = uTaaPrevVP * ( uTaaPrevModel * p );
  gl_Position = projectionMatrix * ( viewMatrix * wc );
}`;
const FS_GENERIC = /* glsl */`
varying vec4 vTaaCur;
varying vec4 vTaaPrev;
#ifdef TAA_ALPHA
uniform sampler2D map;
uniform float uAlphaTest;
varying vec2 vTaaUv;
#endif
void main() {
  #ifdef TAA_ALPHA
    if ( texture2D( map, vTaaUv ).a < uAlphaTest ) discard;
  #endif
  #ifdef TAA_RIGID
    vec2 c = vTaaCur.xy / vTaaCur.w, pr = vTaaPrev.xy / vTaaPrev.w;
    gl_FragColor = vec4( ( c - pr ) * 0.5, vTaaPrev.w, 1.0 );
  #else
    gl_FragColor = vec4( 0.0 );
  #endif
}`;

export class MotionVectors {
  constructor(ctx, api, opts = {}) {
    this.ctx = ctx; this.api = api;
    this.opts = { hidden: opts.hidden !== false, rigid: opts.rigid !== false, exclude: opts.exclude || null };
    this.depthTexture = new THREE.DepthTexture(1, 1);
    this.depthTexture.format = THREE.DepthStencilFormat; this.depthTexture.type = THREE.UnsignedInt248Type;   // = prepass depth
    this.rt = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: true, stencilBuffer: true,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
      depthTexture: this.depthTexture,
    });
    this.rt.texture.name = 'temporal.motion';
    this.uniforms = { uTaaPrevTime: { value: 0 }, uTaaPrevWind: { value: new THREE.Vector4() }, uTaaPrevVP: { value: new THREE.Matrix4() }, uTaaCurVP: { value: new THREE.Matrix4() } };
    this.twins = new Map();        // source prepass material -> [visible twin, hidden twin] | null
    this.genericCache = new Map(); // occluder materials by source material
    this.rigidMats = new WeakMap();// mesh -> [visible, hidden] rigid materials (per object: own previous matrix)
    this.vertexStock = new Map();  // material -> stock vertex code? (dry run of its onBeforeCompile)
    this.vis = []; this.hid = []; this.occ = [];   // [mesh, material, ...]
    this.tracked = []; this.trackHidden = []; this.prev = new Float64Array(0); this.lastMove = new Int32Array(0);
    this.movers = [];
    this.frame = 0;
    this.fill = new FullScreenQuad(new THREE.ShaderMaterial({
      name: 'temporal.motionfill', glslVersion: THREE.GLSL3, vertexShader: VS_QUAD, fragmentShader: FS_DEPTHFILL,
      depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, colorWrite: false, blending: THREE.NoBlending,
      uniforms: { tDepth: { value: null } },
    }));
    this.cam = new THREE.PerspectiveCamera();
    this.cam.matrixAutoUpdate = false; this.cam.matrixWorldAutoUpdate = false;
    this.cam.layers.set(LAYER_VEL);
    this.st = { wind: 0, windHidden: 0, occluders: 0, movers: 0, tris: 0, failed: 0 };
    this.active = false;
    this._cc = new THREE.Color();
  }
  setSize(w, h) { this.rt.setSize(w, h); }
  get texture() { return this.rt.texture; }

  // ------------------------------------------------------------------ materials
  _setupDepth(V, hidden) {
    V.transparent = false; V.blending = THREE.NoBlending; V.depthTest = true; V.depthFunc = THREE.LessEqualDepth;
    V.alphaToCoverage = false;
    if (hidden) { V.depthWrite = true; V.polygonOffset = false; }
    else { V.depthWrite = false; V.polygonOffset = true; V.polygonOffsetFactor = -1; V.polygonOffsetUnits = -4; }
  }
  /** [visible, hidden] velocity twins of a prepass-style material, or null when it does not animate with uTime */
  twin(P) {
    if (this.twins.has(P)) return this.twins.get(P);
    let pair = null;
    if (P && P.isMeshNormalMaterial && typeof P.onBeforeCompile === 'function' && P.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) {
      // dry run on the stock MeshNormalMaterial source: does the chain animate the vertices with uTime?
      const probe = { vertexShader: THREE.ShaderLib.normal.vertexShader, fragmentShader: THREE.ShaderLib.normal.fragmentShader, uniforms: {}, defines: {} };
      let ok = false;
      try { P.onBeforeCompile.call(P, probe, this.ctx.renderer); ok = velocityPatch(probe); } catch (e) { ok = false; }
      if (ok) {
        const U = this.uniforms;
        const pk = P.customProgramCacheKey;
        pair = [false, true].map((hidden) => {
          const V = P.clone();
          for (const k of ['map', 'alphaMap', 'alphaTest', 'side', 'opacity', 'vertexColors', 'flatShading']) if (k in P) V[k] = P[k];
          V.name = (P.name || 'prepass') + '.taaVel';
          this._setupDepth(V, hidden);
          V.onBeforeCompile = (s, r) => {
            P.onBeforeCompile.call(P, s, r);
            if (velocityPatch(s)) Object.assign(s.uniforms, U);
            else this.st.failed++;
          };
          V.customProgramCacheKey = () => (pk && pk !== THREE.Material.prototype.customProgramCacheKey ? pk.call(P) : '') + '|taaVel1';
          return V;
        });
      }
    }
    this.twins.set(P, pair);
    return pair;
  }
  /** does `m` render with the stock vertex code of its class (no custom displacement / billboarding)? */
  stockVertex(m) {
    if (this.vertexStock.has(m)) return this.vertexStock.get(m);
    let ok = false;
    const id = { MeshStandardMaterial: 'physical', MeshPhysicalMaterial: 'physical', MeshLambertMaterial: 'lambert', MeshPhongMaterial: 'phong', MeshBasicMaterial: 'basic' }[m.type];
    if (id && !m.displacementMap) {
      ok = true;
      if (typeof m.onBeforeCompile === 'function' && m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) {
        const vs = THREE.ShaderLib[id].vertexShader;
        const probe = { vertexShader: vs, fragmentShader: THREE.ShaderLib[id].fragmentShader, uniforms: {}, defines: {} };
        try {
          m.onBeforeCompile.call(m, probe, this.ctx.renderer);
          // positions are stock when both chunks are still there and nothing writes transformed / mvPosition /
          // gl_Position (patches that only add varyings, e.g. wear attributes or world-position varyings, are fine)
          const seg = (t) => { const a = t.indexOf('#include <begin_vertex>'), b = t.indexOf('#include <project_vertex>'); return a < 0 || b < a ? null : t.slice(a, b); };
          const writes = (t) => (t.match(/(transformed|mvPosition|gl_Position)\s*[-+*/]?=[^=]/g) || []).length;
          const pv = probe.vertexShader;
          ok = pv === vs || (seg(pv) !== null && writes(pv) === writes(vs));
        } catch (e) { ok = false; }
      }
    }
    this.vertexStock.set(m, ok);
    return ok;
  }
  _generic(m, rigid, hidden) {
    const alpha = !!(m.alphaTest > 0 && m.map);
    const mat = new THREE.ShaderMaterial({
      name: 'temporal.' + (rigid ? 'rigid' : 'occ'), vertexShader: VS_GENERIC, fragmentShader: FS_GENERIC, side: m.side,
      defines: { ...(alpha ? { TAA_ALPHA: '' } : {}), ...(rigid ? { TAA_RIGID: '' } : {}) },
      uniforms: {
        uTaaPrevModel: { value: new THREE.Matrix4() }, uTaaPrevVP: this.uniforms.uTaaPrevVP, uTaaCurVP: this.uniforms.uTaaCurVP,
        map: { value: alpha ? m.map : null }, uAlphaTest: { value: m.alphaTest || 0 }, uMapTransform: { value: alpha ? m.map.matrix : new THREE.Matrix3() },
      },
    });
    this._setupDepth(mat, hidden);
    return mat;
  }
  occluder(m) {
    let o = this.genericCache.get(m);
    if (!o) { o = this._generic(m, false, true); this.genericCache.set(m, o); }
    return o;
  }

  // ------------------------------------------------------------------ scene scan (periodic)
  /** classify meshes like core/post.js Prepass.render does, plus the hidden ones */
  scan() {
    const { ctx } = this;
    const prepass = ctx.post?.prepass;
    const sky = ctx.env?.sky;
    const vis = this.vis, hid = this.hid, occ = this.occ;
    vis.length = hid.length = occ.length = 0;
    const tracked = [], trackHidden = [];
    let tris = 0;
    const st = this.st; st.wind = st.windHidden = st.occluders = 0;
    const triOf = (o) => { const g = o.geometry; if (!g) return 0; const n = g.index ? g.index.count / 3 : (g.attributes.position?.count || 0) / 3; return n * (o.isInstancedMesh ? o.count : 1); };
    ctx.scene.traverse((o) => {
      if (o.isLight) { o.layers.enable(LAYER_VEL); return; }
      if (!o.isMesh) return;
      o.layers.disable(LAYER_VEL);
      if (o.isPoints || o.isLine || o.isSprite || o === sky || o.isSkinnedMesh) return;
      if (this.opts.exclude && this.opts.exclude(o)) return;
      const u = o.userData;
      if (u.irProxy) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m) return;
      const hiddenFromPrepass = !u.prepassMaterial && (u.noAO || u.foliage);
      const blended = m.transparent && !(m.alphaTest > 0);
      const shaderMat = m.isShaderMaterial || m.isRawShaderMaterial;
      if (!hiddenFromPrepass) {
        let P = u.prepassMaterial || null;
        if (!P && prepass && m.userData?.windParams) { const v = prepass.variant(m); P = v && v !== 'hide' ? v : null; }
        const pair = P ? this.twin(P) : null;
        if (pair) { vis.push(o, pair[0]); st.wind++; tris += triOf(o); o.layers.enable(LAYER_VEL); return; }
        if (!blended && !shaderMat) tracked.push(o);          // rigid-mover candidate (drawn only while it moves)
        return;
      }
      // hidden from the prepass
      if (!this.opts.hidden || blended || shaderMat) return;
      const P = m.userData?.plPrepass || m.userData?.prepass || (m.userData?.windParams && prepass ? prepass.variant(m) : null);
      const pair = P && P !== 'hide' ? this.twin(P) : null;
      if (pair) { hid.push(o, pair[1]); st.windHidden++; tris += triOf(o); o.layers.enable(LAYER_VEL); return; }
      if (!this.stockVertex(m)) return;                       // unknown vertex code: leave it to the resolve's heuristics
      trackHidden.push(o);
      occ.push(o, this.occluder(m)); st.occluders++; tris += triOf(o); o.layers.enable(LAYER_VEL);
    });
    // keep previous matrices of meshes that were already tracked
    const all = tracked.concat(trackHidden);
    const prev = new Float64Array(all.length * 16), last = new Int32Array(all.length).fill(-1e9);
    const old = new Map(); this.tracked.forEach((o, i) => old.set(o, i));
    all.forEach((o, i) => {
      const j = old.get(o);
      if (j !== undefined) { prev.set(this.prev.subarray(j * 16, j * 16 + 16), i * 16); last[i] = this.lastMove[j]; }
      else prev.set(o.matrixWorld.elements, i * 16);
    });
    this.tracked = all; this.nVisTracked = tracked.length; this.prev = prev; this.lastMove = last;
    st.tris = tris;
    return st.wind + st.windHidden;
  }

  // ------------------------------------------------------------------ per frame
  /** detect rigid movers (matrixWorld changed since the last frame) and set their previous matrices */
  _track() {
    const f = ++this.frame, prev = this.prev, last = this.lastMove, movers = this.movers;
    movers.length = 0;
    if (!this.opts.rigid) return;
    const tr = this.tracked;
    for (let i = 0; i < tr.length; i++) {
      const e = tr[i].matrixWorld.elements, b = i * 16;
      let moved = false;
      for (let k = 0; k < 16; k++) if (e[k] !== prev[b + k]) { moved = true; break; }
      if (moved) last[i] = f;
      if (f - last[i] <= 2) {
        const o = tr[i];
        let pair = this.rigidMats.get(o);
        if (!pair) { const m = Array.isArray(o.material) ? o.material[0] : o.material; pair = [this._generic(m, true, false), this._generic(m, true, true)]; this.rigidMats.set(o, pair); }
        const hidden = i >= this.nVisTracked;
        const mat = pair[hidden ? 1 : 0];
        mat.uniforms.uTaaPrevModel.value.fromArray(prev, b);
        movers.push(o, mat, hidden);
      }
      if (moved) for (let k = 0; k < 16; k++) prev[b + k] = e[k];
    }
    this.st.movers = movers.length / 3;
  }

  /** render this frame's motion + depth. camera: the (jittered) main camera; prev/cur VP unjittered. */
  render(r, camera, depthTexture, prevTime, prevVP, curVP, prevWind = null) {
    this._track();
    const vis = this.vis, hid = this.hid, occ = this.occ, movers = this.movers;
    this.active = !!depthTexture;
    if (!this.active) return false;
    const U = this.uniforms;
    U.uTaaPrevTime.value = prevTime; U.uTaaPrevVP.value.copy(prevVP); U.uTaaCurVP.value.copy(curVP);
    if (prevWind) U.uTaaPrevWind.value.copy(prevWind);
    else if (this.ctx.env?.uniforms?.uWind) U.uTaaPrevWind.value.copy(this.ctx.env.uniforms.uWind.value);
    const scene = this.ctx.scene, cam = this.cam;
    cam.matrixWorld.copy(camera.matrixWorld); cam.matrixWorldInverse.copy(camera.matrixWorldInverse);
    cam.projectionMatrix.copy(camera.projectionMatrix); cam.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    cam.near = camera.near; cam.far = camera.far;
    const prevRT = r.getRenderTarget(), prevAuto = r.autoClear, cc = r.getClearColor(this._cc), ca = r.getClearAlpha();
    const bg = scene.background, fog = scene.fog, ov = scene.overrideMaterial, mwa = scene.matrixWorldAutoUpdate, sau = r.shadowMap.autoUpdate;
    const swapped = [];
    // only the objects of the current group may sit on the layer while it draws
    const off = (list, stride) => { for (let i = 0; i < list.length; i += stride) list[i].layers.disable(LAYER_VEL); };
    try {
      r.setRenderTarget(this.rt); r.setClearColor(0x000000, 0); r.autoClear = false;
      r.clear(true, true, true);
      this.fill.material.uniforms.tDepth.value = depthTexture;
      this.fill.render(r);
      scene.background = null; scene.fog = null; scene.overrideMaterial = null; scene.matrixWorldAutoUpdate = false;
      r.shadowMap.autoUpdate = false;
      off(hid, 2); off(occ, 2);
      // visible surfaces: wind twins + visible rigid movers (no depth write, LEQUAL + offset vs the prepass depth)
      for (let i = 0; i < movers.length; i += 3) if (!movers[i + 2]) { swapped.push(movers[i], movers[i].material, movers[i].layers.mask); movers[i].material = movers[i + 1]; movers[i].layers.enable(LAYER_VEL); }
      for (let i = 0; i < vis.length; i += 2) { swapped.push(vis[i], vis[i].material, vis[i].layers.mask); vis[i].material = vis[i + 1]; }
      if (swapped.length) r.render(scene, cam);
      for (let i = 0; i < swapped.length; i += 3) { swapped[i].material = swapped[i + 1]; swapped[i].layers.mask = swapped[i + 2]; }
      swapped.length = 0;
      off(vis, 2);
      // hidden geometry: static occluders (depth, zero motion), hidden wind foliage, hidden rigid movers
      const hidMovers = new Set();
      for (let i = 0; i < movers.length; i += 3) if (movers[i + 2]) hidMovers.add(movers[i]);
      for (let i = 0; i < occ.length; i += 2) if (!hidMovers.has(occ[i])) { swapped.push(occ[i], occ[i].material, occ[i].layers.mask); occ[i].material = occ[i + 1]; occ[i].layers.enable(LAYER_VEL); }
      for (let i = 0; i < hid.length; i += 2) { swapped.push(hid[i], hid[i].material, hid[i].layers.mask); hid[i].material = hid[i + 1]; hid[i].layers.enable(LAYER_VEL); }
      for (let i = 0; i < movers.length; i += 3) if (movers[i + 2]) { swapped.push(movers[i], movers[i].material, movers[i].layers.mask); movers[i].material = movers[i + 1]; movers[i].layers.enable(LAYER_VEL); }
      if (swapped.length) r.render(scene, cam);
    } finally {
      for (let i = 0; i < swapped.length; i += 3) { swapped[i].material = swapped[i + 1]; swapped[i].layers.mask = swapped[i + 2]; }
      for (let i = 0; i < vis.length; i += 2) vis[i].layers.enable(LAYER_VEL);
      for (let i = 0; i < hid.length; i += 2) hid[i].layers.enable(LAYER_VEL);
      for (let i = 0; i < occ.length; i += 2) occ[i].layers.enable(LAYER_VEL);
      scene.background = bg; scene.fog = fog; scene.overrideMaterial = ov; scene.matrixWorldAutoUpdate = mwa; r.shadowMap.autoUpdate = sau;
      r.setRenderTarget(prevRT); r.setClearColor(cc, ca); r.autoClear = prevAuto;
    }
    return true;
  }
  stats() { return { ...this.st, tracked: this.tracked.length }; }
  dispose() {
    this.rt.dispose(); this.depthTexture.dispose(); this.fill.material.dispose(); this.fill.dispose();
    for (const p of this.twins.values()) p?.forEach((V) => V.dispose());
    for (const m of this.genericCache.values()) m.dispose();
  }
}
