// photomode/haze.js — the live rain atmosphere over the traced photo (r5, audit reqs#3 "the rain mist is missing").
// =============================================================================================================
//  The tracer skips the weather root (rain, splashes, drips, lamp glow, mist): its own air is the analytic height
//  fog + lamp halos. The live view's veiled distance comes mostly from the weather module's mist bank (ray-marched
//  box over the pond / low ground), its drifting wisps and the far rain veil's haze term (curtains 13-56 m around the
//  eye). Those are art-directed real-time effects that already terminate at the scene depth (core prepass depth of
//  the frozen live frame: same camera, same geometry). So the photo renders exactly those three objects with their
//  live shaders from the photo camera into an HDR target cleared to (0, 0, 0, 0): with their NormalBlending the
//  result is rgb = in-scatter (premultiplied over black), a = 1 - transmittance; the display composites
//  photo x (1 - a) + rgb x 2^EV (session.js SourceShader). The veil's streak lattice is switched off (uAlpha = 0):
//  the photo keeps no falling rain, only the haze it makes. ?pmhaze=0 disables the overlay.
//  r6 (a5-reqs#1): the three shaders end at ctx.env.uniforms.uSceneDepth, the LIVE prepass depth. In a 视频 「路径追踪」
//  frame the live camera is not the film camera (and in a photo it is only by luck the same frame), so mist / veil
//  were cut by a stale depth of another view: inside a room they could lie OVER the walls. The overlay now renders
//  its own normal/depth prepass (core post.prepass, same rules as the live one) from the photo camera at the
//  overlay's size and points uSceneDepth / uCameraNearFar / uDepthResolution at it while it draws: openings show the
//  misty garden, walls, paper and roofs hide it (?pmhazedepth=0: the old behaviour).
//  r7 s3 W7 / W8 (r7_s3_water, ?pmhazeaov=1): the depth the three shaders test against can be the TRACED first hit instead of the
//  raster prepass (session.js passes the distance AOV, aux.x = view distance of the first hit): a full-screen pass writes
//  gl_FragDepth = the photo camera's window depth of camPos + dir x distance into the overlay's own depth texture. The raster
//  prepass sees the LIVE scene (live LOD, foliage cards the tracer does not trace the same way): mist / wisps drawn over shrubs
//  that the prepass missed were the candidate for the hill wisp and the veil over the mid-distance plants.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { studyCamProtect } from './ptshader.js';
import * as VS from '../volumetric/shaders.js';

const NAMES = ['mistSlab', 'mistWisps', 'rainVeil'];
const LAYER = 30;
// r7 s3 parity #4 (?pmsmoke, DEFAULT ON since 2026-11-05 17:33Z = client decision 11-05; ?pmsmoke=0 = no smoke; ?pmsmokek thinner variant): INCENSE SMOKE. The hall censer plume (interior_hall/fx.js,
// material 'ih_incense_smoke') and the study thread (interior_rooms/fx.js, mesh 'incense_smoke') are custom ShaderMaterials (ribbons
// built in the vertex shader, premultiplied alpha, self-lit: bluish grey x uDay + lantern glow) that materials.js classify() drops, so
// the traced hall had no smoke (client 11-04, wax review 05_hallInterior). They are drawn here with their LIVE shaders from the photo
// camera into a second target that SHARES the overlay's depth (the prepass, or the traced first hit with ?pmhazeaov=1; the smoke is
// hidden from that prepass), so walls / furniture in front cut it, then laid premultiplied OVER the mist. The live smoke is not lit by
// the scene either, so this is the RT look exactly; films re-render it every frame (uTime in the key). Desk-room cameras never get it
// (approved desk frame: studyCamProtect).
const SMOKE_DEFAULT = true;   // client yes 11-05, flipped 2026-11-05 17:33Z while parity held the GPU lock
const SMOKE_STUDY_DEFAULT = true;   // client 11-05 ('都按建议来'): study thread ON at k .5 since 2026-11-06 01:09Z (gate: desk film <= 2); ?pmsmokestudy=0 = protected study cameras
const smokeOn = (P) => (P?.has?.('pmsmoke') ? P.get('pmsmoke') !== '0' : SMOKE_DEFAULT);
// r7 s3 parity (planner 11-05, client: real incense smoke is fainter, cool grey, more diffuse, softer-edged than the live white ribbons):
// ?pmsmokek=<k> (0.2..1; DEFAULT 0.5 since 2026-11-06 01:09Z, client 11-05; ?pmsmokek=1 = the live look exactly). At the composite only (the live shaders are interior_hall / interior_rooms'):
// premultiplied smoke x k (fainter), colour -> its own luminance in a cool grey (x .78 at k -> 0) by (1 - k), and a 16-tap disk blur of
// radius (1 - k) x SMOKE_SOFT x frame height (k .5 at 1440 p: ~4 px) for diffuse, soft edges. Depth cuts stay (the blur may soften them
// by those few px)
const SMOKE_SOFT = 0.006;
const SMOKE_K_DEFAULT = 0.5;
const smokeK = (P) => { const v = parseFloat(P?.get?.('pmsmokek') ?? ''); return Number.isFinite(v) ? Math.min(1, Math.max(0.2, v)) : SMOKE_K_DEFAULT; };
const OVER_K_FS = `uniform sampler2D tSrc; uniform float uK, uR; uniform vec2 uPx; varying vec2 vUv;
void main() {
  vec4 c = texture2D( tSrc, vUv ) * 0.25; float ws = 0.25;
  for ( int i = 0; i < 16; i ++ ) {
    float fi = float( i ) + 0.5, rr = sqrt( fi / 16.0 ) * uR, an = fi * 2.39996323, w = 1.0 - 0.5 * rr / max( uR, 1e-3 );
    c += texture2D( tSrc, vUv + vec2( cos( an ), sin( an ) ) * rr * uPx ) * w; ws += w;
  }
  c /= ws;
  float l = dot( c.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec3 grey = l * vec3( 0.94, 0.98, 1.04 ) * mix( 0.78, 1.0, uK );
  c.rgb = mix( grey, c.rgb, uK );
  gl_FragColor = c * uK;
}`;
const isSmoke = (o) => o.isMesh && (o.material?.name === 'ih_incense_smoke' || o.name === 'incense_smoke');
const shown = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
const _cp = new THREE.Vector3();
const OVER_FS = 'uniform sampler2D tSrc; varying vec2 vUv; void main() { gl_FragColor = texture2D( tSrc, vUv ); }';
// r7 s3 parity #16 (?pmairmist=1 | <k>, DEFAULT OFF, '1' = 0.6: the client dislikes a hazy veil, so stop short of RT): AIR DEPTH.
// The live view's fx volumetric adds the drifting low mist (thick over hollows, thin up high, not in rooms) and the sun / moon
// in-scatter of the core height fog; photo mode switches that pass off and the tracer's height fog has no in-scatter, so traced
// distance read clearer than RT (parity CORE-32 / WX-13). The overlay marches the SAME medium with the volumetric's own shaders
// and its live uniforms (shared by reference: noise, ground map, rooms, sun shadow, mist density / drift of the last live frame),
// only camera / depth / frame are the photo's, and NO lamps (the tracer draws its own lamp halos). AIR_N jittered marches are
// averaged at half res (the photo camera is at rest: a plain mean, no reprojection), upsampled with the volumetric's own
// depth-aware composite and laid UNDER the mist slab / wisps / veil: photo x (1 - k (1 - T)) + k S. Desk-room cameras: never.
const AIR_DEFAULT = 0;
const AIR_N = 16;
const airParam = (P) => { if (!P?.has?.('pmairmist')) return AIR_DEFAULT; const v = P.get('pmairmist'), k = v === '1' ? 0.6 : parseFloat(v); return Number.isFinite(k) ? Math.max(0, Math.min(1, k)) : 0; };
const AIR_FROM = 'gl_FragColor = vec4( c.rgb * vol.a + vol.rgb, c.a );';
const AIR_COMP_FS = 'uniform float uAirK;\n' + VS.COMPOSITE_FS.split(AIR_FROM).join('gl_FragColor = vec4( c.rgb + vol.rgb * uAirK * ( 1.0 - c.a ), 1.0 - ( 1.0 - uAirK * ( 1.0 - vol.a ) ) * ( 1.0 - c.a ) );');
const AIR_OK = VS.COMPOSITE_FS.includes(AIR_FROM);   // the volumetric composite changed shape: the term stays off (stats.air 0)

const AOV_DEPTH_FS = /* glsl */`
uniform sampler2D tAux; uniform mat4 uInvVP, uVP; uniform vec3 uCam;
in vec2 vUv;
out vec4 oCol;
void main() {
  vec4 p = uInvVP * vec4( vUv * 2.0 - 1.0, 1.0, 1.0 );
  vec3 d = normalize( p.xyz / p.w - uCam );
  float D = texture( tAux, vUv ).x;
  vec4 c = uVP * vec4( uCam + d * min( D, 3.0e3 ), 1.0 );
  gl_FragDepth = clamp( c.z / c.w * 0.5 + 0.5, 0.0, 1.0 );
  oCol = vec4( 0.0 );
}`;

export class HazeOverlay {
  constructor(ctx) { this.ctx = ctx; this.rt = null; this.dRT = null; this.key = ''; this.stats = null; this.aov = null; this.aovQuad = null; this.sRT = null; this.overQuad = null; this.smokeList = null; this.air = null; this.airMs = 0; }

  /** r7 s3 parity #4: the visible incense smoke meshes for camera `cam` ([] when ?pmsmoke is off or for a desk-room camera) */
  smokes(cam) {
    if (!smokeOn(this.ctx.params)) return [];
    // r7 s3 parity (planner 11-05: a study close-up of the thread for the client sheet): ?pmsmokestudy (DEFAULT ON since 2026-11-06 01:09Z; =0 = old) draws the smoke for
    // study cameras too; without it the approved desk film stays protected exactly as before (its frame does not contain the censer anyway)
    if ((this.ctx.params?.get?.('pmsmokestudy') ?? (SMOKE_STUDY_DEFAULT ? '1' : '0')) !== '1' && studyCamProtect(this.ctx.params, cam.getWorldPosition(_cp))) return [];
    if (!this.smokeList) { this.smokeList = []; this.ctx.scene.traverse((o) => { if (isSmoke(o)) this.smokeList.push(o); }); }
    return this.smokeList.filter((o) => shown(o) && o.material);
  }

  /** r7 s3 parity #4: smoke into a target sharing depth texture `dt`, then premultiplied OVER this.rt */
  _smoke(camL, w, h, dt, smk) {
    const r = this.ctx.renderer;
    if (!this.sRT || this.sRT.width !== w || this.sRT.height !== h || this.sRT.depthTexture !== dt) {
      if (this.sRT) { this.sRT.depthTexture = null; this.sRT.dispose(); }   // detach first: dispose() would free the shared depth texture
      this.sRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true, depthTexture: dt, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    }
    if (!this.overQuad) {
      this.overQuad = new FullScreenQuad(new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }', fragmentShader: OVER_FS,
        uniforms: { tSrc: { value: null } }, depthTest: false, depthWrite: false, transparent: true,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      }));
    }
    const saved = smk.map((o) => o.layers.mask);
    try {
      for (const o of smk) o.layers.enable(LAYER);
      r.setRenderTarget(this.sRT); r.setClearColor(0x000000, 0); r.clear(true, false, false);   // keep the shared depth
      r.render(this.ctx.scene, camL);
    } finally { smk.forEach((o, i) => { o.layers.mask = saved[i]; }); }
    r.setRenderTarget(this.rt);
    const sk = smokeK(this.ctx.params);
    if (sk < 1) {   // r7 s3 parity ?pmsmokek (see SMOKE_SOFT)
      if (!this.overKQuad) {
        this.overKQuad = new FullScreenQuad(new THREE.ShaderMaterial({
          vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }', fragmentShader: OVER_K_FS,
          uniforms: { tSrc: { value: null }, uK: { value: 1 }, uR: { value: 0 }, uPx: { value: new THREE.Vector2() } }, depthTest: false, depthWrite: false, transparent: true,
          blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        }));
      }
      const KU = this.overKQuad.material.uniforms;
      KU.tSrc.value = this.sRT.texture; KU.uK.value = sk; KU.uR.value = (1 - sk) * SMOKE_SOFT * h; KU.uPx.value.set(1 / w, 1 / h);
      this.overKQuad.render(r);
      KU.tSrc.value = null;
      return;
    }
    this.overQuad.material.uniforms.tSrc.value = this.sRT.texture;
    this.overQuad.render(r);
    this.overQuad.material.uniforms.tSrc.value = null;
  }

  /** r7 s3 parity #16: ?pmairmist strength for camera `cam` (0 = off; desk-room cameras never) */
  airK(cam) {
    const k = airParam(this.ctx.params);
    return k > 0 && !studyCamProtect(this.ctx.params, cam.getWorldPosition(_cp)) ? k : 0;
  }

  /** r7 s3 parity #16: the live volumetric pass (disabled in photo mode: its uniforms keep the last live frame's medium / sun) */
  _volPass() {
    return (this.ctx.post?.composer?.passes || []).find((p) => p && ((p.constructor && p.constructor.name === 'VolumetricPass') || (p.mu && p.cu && 'lampSteps' in p))) || null;
  }

  /** r7 s3 parity #16: march the live medium from `cam` against overlay depth `dt`, lay it under this.rt at strength k; returns k or 0 */
  _air(cam, w, h, dt, k) {
    const vp = this._volPass();
    if (!AIR_OK || !vp?.mu?.tNoise?.value || !vp.mu.tGround?.value) return 0;
    const r = this.ctx.renderer, hw = Math.max(1, Math.ceil(w / 2)), hh = Math.max(1, Math.ceil(h / 2));
    let A = this.air;
    if (!A || A.vp !== vp) {
      this._airDispose();
      const nf = new THREE.Vector2(), full = new THREE.Vector2(), half = new THREE.Vector2(), shellFar = vp.shell?.far ?? null;
      const mk = (fs, uniforms, o = {}) => new FullScreenQuad(new THREE.ShaderMaterial({ uniforms, vertexShader: VS.QUAD_VS, fragmentShader: fs, depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...o }));
      const mu = Object.assign({}, vp.mu, { tDepthHalf: { value: null }, uHalfRes: { value: half }, uNearFar: { value: nf }, uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() }, uFrame: { value: 0 }, uLampCount: { value: 0 } });
      A = this.air = { vp, nf, full, half, mu, dRT: null, raw: null, acc: null, out: null,
        qD: mk(VS.DEPTH_FS, { tDepth: { value: null }, tShell: { value: shellFar }, uShell: { value: 0 }, uFullRes: { value: full }, uNearFar: { value: nf } }),
        qM: mk(VS.MARCH_FS, mu),
        qA: mk('uniform sampler2D tSrc; uniform float uW; varying vec2 vUv; void main() { gl_FragColor = texture2D( tSrc, vUv ) * uW; }', { tSrc: { value: null }, uW: { value: 1 } },
          { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor }),
        qC: mk(AIR_COMP_FS, { tDiffuse: { value: null }, tVol: { value: null }, tDepthHalf: { value: null }, tDepth: { value: null }, tShell: { value: shellFar }, tOccDbg: { value: null },
          uHalfRes: { value: half }, uNearFar: { value: nf }, uShell: { value: 0 }, uEdgeRel: { value: 0.03 }, uDebug: { value: 0 }, uDebugOcc: { value: 0 }, uDebugTile: { value: -1 },
          uOccDbg: { value: new THREE.Vector3(1, 1, 1) }, uAirK: { value: 1 } }),
        qCopy: mk(OVER_FS, { tSrc: { value: null } }) };
    }
    const tgt = (ww, hh2, type = THREE.HalfFloatType, f = THREE.LinearFilter) => new THREE.WebGLRenderTarget(ww, hh2, { type, depthBuffer: false, minFilter: f, magFilter: f });
    if (!A.raw || A.raw.width !== hw || A.raw.height !== hh) {
      for (const t of [A.dRT, A.raw, A.acc]) t?.dispose();
      A.dRT = tgt(hw, hh, THREE.FloatType, THREE.NearestFilter); A.raw = tgt(hw, hh); A.acc = tgt(hw, hh);
    }
    if (!A.out || A.out.width !== w || A.out.height !== h) { A.out?.dispose(); A.out = tgt(w, h); }
    const t0 = performance.now();
    A.nf.set(cam.near, cam.far); A.full.set(w, h); A.half.set(hw, hh);
    A.mu.uInvProj.value.copy(cam.projectionMatrixInverse); A.mu.uCamWorld.value.copy(cam.matrixWorld); A.mu.uCamPos.value.setFromMatrixPosition(cam.matrixWorld);
    const D = A.qD.material.uniforms, M = A.qA.material.uniforms, C = A.qC.material.uniforms, Y = A.qCopy.material.uniforms;
    try {
      D.tDepth.value = dt; r.setRenderTarget(A.dRT); A.qD.render(r);
      A.mu.tDepthHalf.value = A.dRT.texture;
      r.setRenderTarget(A.acc); r.setClearColor(0x000000, 0); r.clear(true, false, false);
      M.uW.value = 1 / AIR_N; M.tSrc.value = A.raw.texture;
      for (let i = 0; i < AIR_N; i++) {
        A.mu.uFrame.value = i;
        r.setRenderTarget(A.raw); A.qM.render(r);
        r.setRenderTarget(A.acc); A.qA.render(r);
      }
      C.tDiffuse.value = this.rt.texture; C.tVol.value = A.acc.texture; C.tDepthHalf.value = A.dRT.texture; C.tDepth.value = dt; C.uAirK.value = k;
      r.setRenderTarget(A.out); A.qC.render(r);
      Y.tSrc.value = A.out.texture; r.setRenderTarget(this.rt); A.qCopy.render(r);
    } finally { D.tDepth.value = null; M.tSrc.value = null; C.tDiffuse.value = null; C.tDepth.value = null; Y.tSrc.value = null; A.mu.tDepthHalf.value = null; }
    this.airMs = +(performance.now() - t0).toFixed(1);   // CPU submit time only
    return k;
  }

  _airDispose() {
    const A = this.air; if (!A) return;
    for (const q of [A.qD, A.qM, A.qA, A.qC, A.qCopy]) { q.dispose(); q.material.dispose(); }
    for (const t of [A.dRT, A.raw, A.acc, A.out]) t?.dispose();
    this.air = null;
  }

  /** r7 s3 W7: the overlay's depth from the traced first-hit distance (aov = { tex, samples }) -> DepthTexture */
  _aovDepth(cam, w, h, aov) {
    if (!this.dRT || this.dRT.width !== w || this.dRT.height !== h) {
      this.dRT?.dispose();
      this.dRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true, depthTexture: new THREE.DepthTexture(w, h) });
    }
    if (!this.aovQuad) {
      this.aovQuad = new FullScreenQuad(new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: 'out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
        fragmentShader: AOV_DEPTH_FS,
        uniforms: { tAux: { value: null }, uInvVP: { value: new THREE.Matrix4() }, uVP: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() } },
        depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, blending: THREE.NoBlending,
      }));
    }
    const U = this.aovQuad.material.uniforms, r = this.ctx.renderer;
    U.tAux.value = aov.tex;
    U.uInvVP.value.multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse);
    U.uVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    U.uCam.value.setFromMatrixPosition(cam.matrixWorld);
    const prevAuto = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(this.dRT); r.clear(true, true, false);
    this.aovQuad.render(r);
    r.autoClear = prevAuto;
    U.tAux.value = null;
    return this.dRT.depthTexture;
  }

  /** own normal/depth prepass of the live scene (weather hidden) from `cam` at w x h -> DepthTexture or null */
  _depth(cam, w, h, weather, hide = []) {
    const pre = this.ctx.post?.prepass;
    if (!pre || typeof pre.render !== 'function' || this.ctx.params?.get?.('pmhazedepth') === '0') return null;
    if (!this.dRT || this.dRT.width !== w || this.dRT.height !== h) {
      this.dRT?.dispose();
      this.dRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true, depthTexture: new THREE.DepthTexture(w, h) });
    }
    const vis = weather ? weather.visible : false, hv = hide.map((o) => o.visible);
    if (weather) weather.visible = false;
    for (const o of hide) o.visible = false;   // r7 s3 parity #4: the smoke must not write the depth it is tested against
    try { pre.render(this.ctx.renderer, this.ctx.scene, cam, this.dRT); } finally { if (weather) weather.visible = vis; hide.forEach((o, i) => { o.visible = hv[i]; }); }
    return this.dRT.depthTexture;
  }

  objects() {
    const w = this.ctx.scene.children.find((c) => c.name === 'weather');
    if (!w || !w.visible) return [];
    const out = [];
    for (const n of NAMES) { const o = w.getObjectByName(n); if (o && o.visible && o.material) out.push(o); }
    return out;
  }

  /** (re)render the haze for camera `cam` at w x h; returns the texture or null (no weather / nothing visible) */
  render(cam, w, h, force = false, aov = null) {
    const ctx = this.ctx, r = ctx.renderer, scene = ctx.scene;
    const objs = this.objects();
    cam.updateMatrixWorld();
    const smk = this.smokes(cam), ak = this.airK(cam);
    if (!objs.length && !smk.length && !ak) { this.stats = { objects: 0 }; return null; }
    const key = cam.matrixWorld.elements.map((v) => v.toFixed(4)).join(',') + ':' + w + 'x' + h + ':' + objs.length + (aov ? ':aov' + aov.gen : '') +
      (smk.length ? ':s' + smk.length + ':' + (ctx.env.uniforms.uTime?.value ?? 0).toFixed(3) + ':k' + smokeK(ctx.params) : '') + (ak ? ':a' + ak : '');
    if (!force && key === this.key && this.rt) return this.rt.texture;
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.dispose();
      this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    }
    const camL = cam.clone(); camL.layers.set(LAYER); camL.updateMatrixWorld(true);
    const savedLayers = objs.map((o) => o.layers.mask);
    const veil = objs.find((o) => o.name === 'rainVeil');
    const va = veil?.material.uniforms?.uAlpha;
    const prevA = va ? va.value : 0;
    const prevRT = r.getRenderTarget(), prevCol = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
    const prevTM = r.toneMapping, prevAuto = r.autoClear, prevSU = r.shadowMap.autoUpdate, prevBg = scene.background;
    const U = ctx.env.uniforms, wx = scene.children.find((c) => c.name === 'weather');
    const prevD = U.uSceneDepth?.value, prevNF = U.uCameraNearFar?.value.clone(), prevRes = U.uDepthResolution?.value.clone();
    let ownDepth = false, smoked = 0, aired = 0;
    try {
      r.shadowMap.autoUpdate = false;              // the prepass must not re-render shadow maps
      const dt = U.uSceneDepth ? (aov ? this._aovDepth(cam, w, h, aov) : this._depth(cam, w, h, wx, smk)) : null;
      if (dt) { U.uSceneDepth.value = dt; U.uCameraNearFar?.value.set(cam.near, cam.far); U.uDepthResolution?.value.set(w, h); ownDepth = true; }
      for (const o of objs) o.layers.enable(LAYER);
      if (va) va.value = 0;
      r.toneMapping = THREE.NoToneMapping; r.autoClear = false; r.shadowMap.autoUpdate = false; scene.background = null;
      r.setRenderTarget(this.rt); r.setClearColor(0x000000, 0); r.clear(true, true, false);
      if (objs.length) r.render(scene, camL);
      objs.forEach((o, i) => { o.layers.mask = savedLayers[i]; });
      if (ak && dt) aired = this._air(cam, w, h, dt, ak);   // r7 s3 parity #16: under the haze, before the smoke
      if (smk.length && dt) { this._smoke(camL, w, h, dt, smk); smoked = smk.length; }   // no depth (?pmhazedepth=0): no smoke, it would lie over the walls
    } finally {
      objs.forEach((o, i) => { o.layers.mask = savedLayers[i]; });
      if (ownDepth) { U.uSceneDepth.value = prevD; if (prevNF) U.uCameraNearFar.value.copy(prevNF); if (prevRes) U.uDepthResolution.value.copy(prevRes); }
      if (va) va.value = prevA;
      r.setRenderTarget(prevRT); r.setClearColor(prevCol, prevAlpha);
      r.toneMapping = prevTM; r.autoClear = prevAuto; r.shadowMap.autoUpdate = prevSU; scene.background = prevBg;
    }
    this.key = key;
    this.stats = { objects: objs.map((o) => o.name), ownDepth, aov: aov ? aov.gen : 0, smoke: smoked, air: aired, airMs: aired ? this.airMs : 0 };
    return this.rt.texture;
  }

  /** mean alpha (1 - transmittance) and in-scatter luminance on a coarse grid (stats / logs) */
  measure() {
    if (!this.rt) return null;
    const r = this.ctx.renderer, w = this.rt.width, h = this.rt.height;
    const n = 16, px = new Uint16Array(4);
    let a = 0, l = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      r.readRenderTargetPixels(this.rt, Math.floor((i + 0.5) * w / n), Math.floor((j + 0.5) * h / n), 1, 1, px);
      const f = THREE.DataUtils.fromHalfFloat;
      a += f(px[3]); l += 0.2126 * f(px[0]) + 0.7152 * f(px[1]) + 0.0722 * f(px[2]);
    }
    return { alpha: +(a / (n * n)).toFixed(3), inscatter: +(l / (n * n)).toFixed(4) };
  }

  dispose() { this._airDispose(); if (this.sRT) { this.sRT.depthTexture = null; this.sRT.dispose(); this.sRT = null; } this.overQuad?.dispose(); this.overQuad?.material.dispose(); this.overQuad = null; this.overKQuad?.dispose(); this.overKQuad?.material.dispose(); this.overKQuad = null; this.smokeList = null;
    this.rt?.dispose(); this.rt = null; this.dRT?.dispose(); this.dRT = null; this.key = ''; this.aovQuad?.dispose(); this.aovQuad?.material.dispose(); this.aovQuad = null; }
}
