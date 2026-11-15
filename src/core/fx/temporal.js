// =============================================================================
//  FX "temporal" — temporal anti-aliasing + static-camera accumulation supersampling.
// =============================================================================
//  ?fx=temporal (or fx=all). Completely inert otherwise (this file is never even imported).
//
//  PLACEMENT: slot 'postAO', order 1000 — AFTER the beauty pass, GTAO and every other linear-HDR effect
//  (SSR capture -100, volumetric 50, GI composites: order < 1000), BEFORE bloom, grade and AgX:
//    * bloom / grade / tone mapping see a stable, converged image (a sparkle on wet stone would otherwise
//      pump the bloom), and every noisy screen-space estimator that rotates its noise per frame is integrated;
//    * lens effects belong after the resolve: fx camera meters + DOF at postAO 1100, halation preGrade, LUT ldr;
//    * grain stays after tone mapping (never accumulated); the UI is DOM (never blurred).
//
//  1) JITTER. Every frame (beforeFrame) the projection is offset by a sub-pixel Halton(2,3) sample, so the
//     prepass depth/normals, GTAO, SSR, volumetrics, the motion pass and the MSAA beauty all see the SAME
//     jittered camera. Re-applied in beforePrepass if anyone recomputed the projection after beforeFrame,
//     removed again in afterFrame (between frames — UI, raycasts, resize, photomode — the camera is clean).
//       sequence:  k = frameIndex % 64,  jitter = (halton(k+1, 2) - 0.5, halton(k+1, 3) - 0.5)  [pixels]
//       sign:      the SCENE is shifted by +jitter px on screen (x right, y up): a pixel centre p samples
//                  the scene at p - jitter (fx camera's DOF relies on this).
//     For the other temporal users (volumetric, ssr, gi, camera): ctx.fx.get('temporal') (also ctx.temporal):
//       .jitter (Vector2 px), .jitterNDC, .frameIndex, .sampleIndex, .sequenceLength, .halton(k) -> [x, y],
//       .isStatic, .unjitteredProjection, .viewProjection / .prevViewProjection (unjittered), .motionTexture
//       (RGBA16F: uv motion cur - prev, previous linear depth, flag), .reset(), .enabled,
//       .uniforms.{uTemporalJitter (NDC), uTemporalFrame, uTemporalStatic} (plug straight into shaders).
//     Camera-only consumers: camera.userData.{taaJittered, taaJitter (px), taaJitterNDC, unjitteredProjection}
//     (valid while taaJittered is true, i.e. between beforeFrame and afterFrame).
//     Noisy estimators: rotate per-pixel noise with the golden ratio, n' = fract(n + uTemporalFrame * 0.618034),
//     and let THIS pass integrate (sit before order 1000); own histories must reproject with the UNJITTERED
//     matrices and test the camera's matrixWorld (not the projection) for "camera still".
//
//  2) MOTION VECTORS + COMPLETE DEPTH (temporal/motion.js, afterPrepass): wind-animated vegetation (twins of
//     the modules' prepass vertex code, evaluated at the previous and current time), rigid movers (swaying
//     lanterns, flames: previous model matrix) and the geometry the AO prepass hides (ground cover, far walls,
//     lantern silk) -> per-pixel motion and a depth buffer without holes. Cost ~0.4-0.8 ms at 1440p.
//
//  3) RESOLVE (temporal/shaders.js). Per pixel: the 3x3 jittered neighbourhood is re-filtered to the
//     unjittered pixel centre (Gaussian; narrow when still, wider in motion); the history is fetched exactly
//     (still) or reprojected — motion vector where one exists, else depth + previous/current camera — with a
//     6x6 Lanczos-3 (taalz=0: 5-tap Catmull-Rom); disocclusions are rejected by a dilated depth test; the history is clipped to the
//     neighbourhood box in YCoCg of T(c) = c / (1 + max3(c)) (variance clip in motion, a wider min/max box
//     for converged still pixels so sub-pixel lattices / rafters / leaves converge instead of flickering).
//     Blend 1/(n+1) with a per-pixel sample count n: 64 when still (64-sample Halton cycle x 4x MSAA = 256
//     sample positions per pixel), 16 in slow motion, 6 from ~10 px / frame. Still pixels blend in LINEAR
//     radiance (converges to the true box-filtered pixel: thin HDR highlights keep their energy — validated
//     against 2x2 supersampled renders). Moving pixels are filtered, Lanczos-resampled and blended in LINEAR too
//     (luma-weighted Karis blend: a one-frame sparkle cannot pump the short history, a steady highlight keeps its
//     value); T space is only used for the clip box, which always contains the current filtered sample. (Session 7:
//     the old T-space moving path lost ~35 % of a candle flame's energy -> the bloom halo breathed with motion.)
//     History RGBA32F (linear colour, n) + aux (linear depth, change EMA, change memory, motion px).
//
//  4) WHAT HAS NO MOTION VECTOR:
//     a) TRANSIENT LAYER — rain streaks, splashes, eave drips (instanced transparent particles), koi and
//        floating leaves are rendered a second time, alone, over the completed depth (4x MSAA, same jitter)
//        -> radiance L, coverage A. Only the background bg = (cur - L) / (1 - A) is accumulated; the layer is
//        re-composited on top every frame (crisp drizzle, no ghosts, a converged garden behind it).
//     b) COHERENT-CHANGE DETECTOR — jitter makes (current - history) a zero-mean residual on static content,
//        while unpredicted change (flicker, smoke, residual sway) is temporally coherent: an EMA of the signed
//        luma difference against the local contrast drives a decaying memory that tightens the clip and caps
//        the history (~6 frames) only where something changes.
//     c) WATER — the pond surface is not in the prepass: a depth point below WATER_Y means the rain-rippled
//        reflection -> history 4, tight clip.
//
//  5) OUTPUT: contrast-adaptive sharpening (AMD CAS, in T space: bounded, no halos round lamps), 0.15 when
//     still, up to 0.5 for pixels moving > 6 px / frame; faded out on HDR peaks (linear > 1..2.3: flames, lamps,
//     glints - sharpening them only adds bloom energy); overshoot past the cross min/max capped at 0.02 in T (no
//     rims round high-contrast edges, e.g. sky next to dark branches; texture detail keeps the full response);
//     then the transient layer on top.
//
//  HDR SAFETY (T space compresses highlights, so every T-space margin is a FACTOR in linear radiance near T = 1):
//  the history's brightest channel is capped at the 3x3's brightest T + 25 % of its headroom (<= +33 % linear),
//  the Lanczos-3 resample is clamped to its inner 4x4 footprint (no ringing build-up under slow motion), and the CAS
//  overshoot past the cross min/max is <= min(12 % of the headroom, 0.02 T). Without this a flickering candle flame (~12) drifted
//  to the 1999 ceiling and bloomed (found + fixed in session 3, see temporal/PROGRESS.md).
//
//  RESETS: camera cuts (> 3 m or > 35 deg between two rendered frames, tested on the final camera), time-of-day
//  jumps (> 1 h in a frame), resize, re-enable. While the time of day animates (day <-> night button) the
//  history is capped at 8 frames so the light never lags (measured: < 1/4 s behind).
//  COST (RTX 5090, 2560x1440, best-of-9 timer queries, session 7): resolve ~0.28 ms still / 0.35 orbiting, output
//  ~0.07, transient layer ~0.16, motion pass ~0.39 (up to ~0.8 in dense foliage) => ~0.95-1.05 ms in total.
//  DEBUG: ?taadebug=1 sample count | 2 layer coverage | 3 change memory | 4 motion vectors; taaprof=1 per-object
//  layer timing; taabench=1 in-page on/off frame A/B; inst.bench() synced micro-benchmark; taaorbit=<deg/s>
//  orbits the frozen shot camera (taaoff=1: same motion, feature off); dev tool temporal/probe.mjs.
//  TUNING: taak/taaks (filter), taasharp/taasharpm/taasr0/taasr1/taasho, taan/taanm/taanf/taafp/taanmo/taanw/taantr/
//  taaobjn/taaramp (history), taag/taags/taagmo/taaext/taaobjrelax/taaboxc (clip), taalz/taadr (resample),
//  taalin (moving blend space, 0 = old T space), taamlo/taamhi/taamdec/taamema (change detector), taalayer=0,
//  taamv=0 (no motion pass), taamvh=0 (no hidden geometry), taamvr=0 (no rigid movers), taamvw=0, taamvs, taajit.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { VS_QUAD, FS_RESOLVE, FS_OUTPUT, FS_DEPTHFILL } from './temporal/shaders.js';
import { MotionVectors } from './temporal/motion.js';

export const SEQUENCE_LENGTH = 64;
const COS_CUT = Math.cos(THREE.MathUtils.degToRad(35));
const LAYER_FX = 31;       // camera layer: transient FX rendered into the layer target

export function halton(i, b) {
  let f = 1, r = 0;
  while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); }
  return r;
}
const SEQ = Array.from({ length: SEQUENCE_LENGTH }, (_, k) => [halton(k + 1, 2) - 0.5, halton(k + 1, 3) - 0.5]);

function num(params, key, def) { const v = params.get(key); const f = v === null ? NaN : parseFloat(v); return Number.isFinite(f) ? f : def; }

export async function create(ctx, api) {
  const { renderer, scene, camera, params } = ctx;
  const post = api.post;
  if (!post || !post.composer) { console.warn('[fx temporal] needs the post pipeline (post=1)'); return null; }
  const gl = renderer.getContext();
  const floatLinear = renderer.extensions.has('OES_texture_float_linear');

  const cfg = {
    filterK: num(params, 'taak', 4.0),          // Gaussian reconstruction exp(-k d^2) while moving (UE: 2.29; narrower = sharper in motion)
    filterKStatic: num(params, 'taaks', 6.0),   // ... on a still camera (the jitter cycle already integrates the pixel)
    sharpStatic: num(params, 'taasharp', 0.15), // CAS amount when converged on a still camera (vs 2x SSAA ground truth more hurts)
    sharpMove: num(params, 'taasharpm', 0.5),   // ... while moving (history resampling softens)
    nStatic: num(params, 'taan', 64),
    nMove: num(params, 'taanm', 16),
    nFast: num(params, 'taanf', 6),
    nObj: num(params, 'taaobjn', 5),              // history cap where the object itself moves > ~0.15 px / frame (wind sway)
    moveRamp: num(params, 'taaramp', 1),          // camera motion (px / frame) at which the history is down to nMove
    fastPx: num(params, 'taafp', 10),            // motion (px / frame) at which the history is down to nFast
    gammaMove: num(params, 'taag', 1.15),
    gammaStatic: num(params, 'taags', 3.0),
    relaxExt: num(params, 'taaext', 0.12),
    nMotion: num(params, 'taanmo', 6),
    nWater: num(params, 'taanw', 4),
    gammaMotion: num(params, 'taagmo', 1.0),
    motionLo: num(params, 'taamlo', 0.55),
    motionHi: num(params, 'taamhi', 1.1),
    motionDecay: num(params, 'taamdec', 0.9),
    motionEma: num(params, 'taamema', 0.7),
    bench: params.get('taabench') === '1',
    layer: params.get('taalayer') !== '0',
    prof: params.get('taaprof') === '1',
    fill: params.get('taafill') !== '0',
    debug: num(params, 'taadebug', 0),
    orbit: num(params, 'taaorbit', 0),
    motion: params.get('taamv') !== '0',          // motion vectors + complete depth (temporal/motion.js)
    motionHidden: params.get('taamvh') !== '0',   // ... incl. geometry the AO prepass hides (ground cover, far walls, lantern silk)
    motionRigid: params.get('taamvr') !== '0',    // ... incl. rigid movers (swaying lanterns, flames)
    nTransition: num(params, 'taantr', 8),        // history cap while the time of day animates
    jitterScale: num(params, 'taajit', 1),        // debug: 0 = no jitter (motion-vector accuracy tests)
    mvWind: params.get('taamvw') !== '0',         // debug: 0 = velocity twins use the current wind for the previous pose (old)
  };

  // ------------------------------------------------------------------ shared state / public instance
  const jitter = new THREE.Vector2(), jitterNDC = new THREE.Vector2();
  const unjittered = new THREE.Matrix4(), unjitteredInv = new THREE.Matrix4(), jittered = new THREE.Matrix4();
  const VP = new THREE.Matrix4(), prevVP = new THREE.Matrix4(), reproj = new THREE.Matrix4();
  const tmpV = new THREE.Vector3();
  let jitterApplied = false, histValid = false, havePrev = false, lastTime = null;
  let prevTime = 0, haveCamPrev = false;
  const prevWind = new THREE.Vector4(), hasWind = !!ctx.env?.uniforms?.uWind;
  const prevCamWorld = new THREE.Matrix4();
  // the transient layer's objects are excluded (re-composited every frame anyway)
  const motion = cfg.motion ? new MotionVectors(ctx, api, { hidden: cfg.motionHidden, rigid: cfg.motionRigid, exclude: (o) => o.layers.isEnabled(LAYER_FX) }) : null;
  let W = 0, H = 0;
  const st = { resets: 0, staticFrames: 0, layerObjects: 0, lastScan: -1e9, gpuMs: null, layerMs: null };

  const uniforms = {
    uTemporalJitter: { value: jitterNDC },
    uTemporalFrame: { value: 0 },
    uTemporalStatic: { value: 0 },
  };

  // ------------------------------------------------------------------ render targets
  const histType = floatLinear ? THREE.FloatType : THREE.HalfFloatType;
  const mkHist = () => {
    const rt = new THREE.WebGLRenderTarget(1, 1, {
      count: 2, type: histType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    rt.textures[1].minFilter = rt.textures[1].magFilter = THREE.NearestFilter;
    rt.textures[0].name = 'temporal.history'; rt.textures[1].name = 'temporal.depth';
    return rt;
  };
  let histA = mkHist(), histB = mkHist();
  const layerRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthBuffer: true, stencilBuffer: false });
  layerRT.texture.name = 'temporal.layer';
  layerRT.resolveDepthBuffer = false;
  const blackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1); blackTex.needsUpdate = true;

  // ------------------------------------------------------------------ materials
  const resolveMat = new THREE.ShaderMaterial({
    name: 'temporal.resolve', glslVersion: THREE.GLSL3, vertexShader: VS_QUAD, fragmentShader: FS_RESOLVE,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    uniforms: {
      tCurrent: { value: null }, tDepth: { value: null }, tHistory: { value: null }, tHistAux: { value: null },
      tLayer: { value: blackTex }, uLayerOn: { value: 0 },
      uReproj: { value: reproj }, uInvProjRow3: { value: new THREE.Vector4(0, 0, 0, 1) },
      uRes: { value: new THREE.Vector2(1, 1) }, uW: { value: new Array(9).fill(1 / 9) }, uWM: { value: new Array(9).fill(1 / 9) },
      uNear: { value: camera.near }, uFar: { value: camera.far },
      uHistValid: { value: 0 }, uStatic: { value: 0 }, uHasDepth: { value: 1 },
      uNStatic: { value: cfg.nStatic }, uNMove: { value: cfg.nMove }, uNFast: { value: cfg.nFast }, uFastPx: { value: cfg.fastPx },
      uGammaMove: { value: cfg.gammaMove }, uGammaStatic: { value: cfg.gammaStatic }, uRelaxExt: { value: cfg.relaxExt },
      uNMotion: { value: cfg.nMotion }, uMotionLo: { value: cfg.motionLo }, uMotionHi: { value: cfg.motionHi }, uMotionDecay: { value: cfg.motionDecay }, uGammaMotion: { value: cfg.gammaMotion }, uMotionEma: { value: cfg.motionEma },
      uInvViewProj: { value: new THREE.Matrix4() }, uNWater: { value: cfg.nWater },
      uWaterY: { value: Number.isFinite(ctx.layout?.WATER_Y) ? ctx.layout.WATER_Y : -1e9 },
      tMotion: { value: blackTex }, uMotionOn: { value: 0 }, uMvScale: { value: num(params, 'taamvs', 1) }, uNObj: { value: cfg.nObj }, uObjRelax: { value: num(params, 'taaobjrelax', 0) }, uMoveRamp: { value: cfg.moveRamp }, uResampler: { value: num(params, 'taalz', 1) }, uDering: { value: num(params, 'taadr', 1) }, uNCap: { value: 1e9 }, uLinMove: { value: num(params, 'taalin', 3) }, uBoxCur: { value: num(params, 'taaboxc', 1) },
      uDebug: { value: cfg.debug },
    },
  });
  const outputMat = new THREE.ShaderMaterial({
    name: 'temporal.output', glslVersion: THREE.GLSL3, vertexShader: VS_QUAD, fragmentShader: FS_OUTPUT,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    uniforms: {
      tCurrent: { value: null }, tHist: { value: null }, tAux: { value: null }, tLayer: resolveMat.uniforms.tLayer, uLayerOn: resolveMat.uniforms.uLayerOn,
      uRes: resolveMat.uniforms.uRes, uSharp: { value: cfg.sharpStatic }, uSharpM: { value: cfg.sharpMove }, uSharpRamp: { value: new THREE.Vector2(num(params, 'taasr0', 0.5), num(params, 'taasr1', 6)) }, uSharpOver: { value: num(params, 'taasho', 0.02) }, uDebug: { value: cfg.debug }, uNStatic: resolveMat.uniforms.uNStatic, uExposure: { value: 1 },
      tMotionDbg: resolveMat.uniforms.tMotion,
    },
  });
  const depthFillMat = new THREE.ShaderMaterial({
    name: 'temporal.depthfill', glslVersion: THREE.GLSL3, vertexShader: VS_QUAD, fragmentShader: FS_DEPTHFILL,
    depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, colorWrite: false, blending: THREE.NoBlending,
    uniforms: { tDepth: { value: null } },
  });
  const quad = new FullScreenQuad(resolveMat);

  // ------------------------------------------------------------------ sizing
  function ensureSize(w, h) {
    if (w === W && h === H) return;
    W = w; H = h;
    histA.setSize(w, h); histB.setSize(w, h); layerRT.setSize(w, h); motion?.setSize(w, h);
    resolveMat.uniforms.uRes.value.set(w, h);
    histValid = false;
  }

  // ------------------------------------------------------------------ jitter
  function setJitterOn(m) {
    const e = m.elements;
    if (camera.isOrthographicCamera) { e[12] += jitterNDC.x; e[13] += jitterNDC.y; }
    else { e[8] -= jitterNDC.x; e[9] -= jitterNDC.y; }   // clip.x += -e8*w...  => ndc shift +jitterNDC
  }
  function applyJitter() {
    unjittered.copy(camera.projectionMatrix);
    unjitteredInv.copy(unjittered).invert();
    jittered.copy(unjittered); setJitterOn(jittered);
    camera.projectionMatrix.copy(jittered);
    camera.projectionMatrixInverse.copy(jittered).invert();
    jitterApplied = true;
    // engine-level handles for screen-space FX that only see the camera (volumetric's request): valid while
    // taaJittered is true (beforeFrame .. afterFrame); outside a frame the camera is clean
    const ud = camera.userData;
    ud.taaJittered = true; ud.taaJitter = jitter; ud.taaJitterNDC = jitterNDC; ud.unjitteredProjection = unjittered;
  }
  function removeJitter() {
    if (!jitterApplied) return;
    if (camera.projectionMatrix.equals(jittered)) {
      camera.projectionMatrix.copy(unjittered);
      camera.projectionMatrixInverse.copy(unjitteredInv);
    }
    jitterApplied = false;
    camera.userData.taaJittered = false;
  }
  function filterWeights() {
    // Gaussian reconstruction of the unjittered pixel centre from the 3x3 jittered samples; the resolve
    // picks per pixel: narrow (still: the 64-sample cycle integrates the pixel footprint itself) or wide
    // (moving: the short history must not wobble with the jitter)
    for (const [w, k] of [[resolveMat.uniforms.uW.value, cfg.filterKStatic], [resolveMat.uniforms.uWM.value, cfg.filterK]]) {
      let s = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const dx = i - jitter.x, dy = j - jitter.y;   // sample at q sees the scene at q - jitter
        const v = Math.exp(-k * (dx * dx + dy * dy));
        w[(j + 1) * 3 + (i + 1)] = v; s += v;
      }
      for (let n = 0; n < 9; n++) w[n] /= s;
    }
  }

  // ------------------------------------------------------------------ transient layer
  const layerList = [];
  const maskCam = new THREE.PerspectiveCamera();
  maskCam.matrixAutoUpdate = false; maskCam.matrixWorldAutoUpdate = false;
  const ANIMATED_OPAQUE = /^(koi|pond-leaves)$/;
  // large, soft, slowly drifting FX (mist banks, wisps, lamp glow) stay in the normal accumulation: they
  // need no layer, and their high coverage would amplify the prepass-vs-MSAA depth mismatch at sub-pixel
  // foliage edges in the (cur - L) / (1 - A) decomposition
  const SOFT_FX = /mist|fog|haze|glow|cloud|volum|smoke/i;
  function scan() {
    layerList.length = 0;
    const sky = ctx.env?.sky;
    scene.traverse((o) => {
      if (o.isLight) { o.layers.enable(LAYER_FX); return; }
      if (!(o.isMesh || o.isPoints || o.isSprite) || o === sky) return;
      const u = o.userData;
      o.layers.disable(LAYER_FX);
      if (u.taaLayer === false || u.irProxy) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m) return;
      const g = o.geometry;
      const particles = (g && g.isInstancedBufferGeometry && (g.instanceCount ?? 0) >= 64) || (o.isInstancedMesh && o.count >= 64);
      const fxTransparent = particles && m.transparent && !(m.alphaTest > 0) && m.depthWrite === false && m.isShaderMaterial && !SOFT_FX.test(o.name) && !SOFT_FX.test(m.name || '');
      if (u.taaLayer === true || o.isPoints || o.isSprite || fxTransparent || ANIMATED_OPAQUE.test(o.name)) {
        o.layers.enable(LAYER_FX); layerList.push(o);
      }
    });
    st.layerObjects = layerList.length;
    motion?.scan();
  }
  const savedBlend = [];
  function renderLayer(r, depthTex) {
    const on = cfg.layer && layerList.length > 0 && !!depthTex;
    resolveMat.uniforms.uLayerOn.value = on ? 1 : 0;
    resolveMat.uniforms.tLayer.value = on ? layerRT.texture : blackTex;
    if (!on) return;
    const c0 = performance.now();
    let c1 = c0;
    let t0 = timerBegin(1);
    const prevRT = r.getRenderTarget(), prevAuto = r.autoClear;
    const cc = r.getClearColor(_cc), ca = r.getClearAlpha();
    const bg = scene.background, ov = scene.overrideMaterial, mwa = scene.matrixWorldAutoUpdate, sau = r.shadowMap.autoUpdate;
    try {
    maskCam.matrixWorld.copy(camera.matrixWorld); maskCam.matrixWorldInverse.copy(camera.matrixWorldInverse);
    maskCam.projectionMatrix.copy(camera.projectionMatrix); maskCam.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    maskCam.position.copy(camera.position); maskCam.quaternion.copy(camera.quaternion);
    maskCam.near = camera.near; maskCam.far = camera.far;
    r.setRenderTarget(layerRT);
    r.setClearColor(0x000000, 0); r.autoClear = false;
    r.clear(true, true, false);
    depthFillMat.uniforms.tDepth.value = depthTex;   // prepass depth, completed by the motion pass when it runs
    if (cfg.fill) { quad.material = depthFillMat; quad.render(r); }
    scene.background = null; scene.matrixWorldAutoUpdate = false;
    r.shadowMap.autoUpdate = false;   // never let this render consume a pending shadow-map refresh
    timerEnd(t0);
    c1 = performance.now();
    t0 = cfg.prof ? null : timerBegin(3);
    // the layer's alpha must be the COVERAGE = how much each FX attenuates what is behind it:
    //  * additive FX write none (they do not attenuate what is behind them);
    //  * "over"-blended custom materials that keep the target alpha (koi: colour src*a + dst*(1-a), alpha
    //    factors Zero/One so the beauty's alpha survives) must write it, else the layer held koi light with
    //    coverage 0 and the decomposition bg = cur - L left a dark koi-shaped hole in the pond (session 7)
    for (const o of layerList) {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m) continue;
      const additive = m.blending === THREE.AdditiveBlending;
      const overKeepA = m.blending === THREE.CustomBlending && m.blendDst === THREE.OneMinusSrcAlphaFactor &&
        !(m.blendSrcAlpha === THREE.OneFactor && m.blendDstAlpha === THREE.OneMinusSrcAlphaFactor);
      if (!additive && !overKeepA) continue;
      savedBlend.push([m, m.blending, m.blendEquation, m.blendEquationAlpha, m.blendSrc, m.blendDst, m.blendSrcAlpha, m.blendDstAlpha]);
      m.blending = THREE.CustomBlending; m.blendEquationAlpha = THREE.AddEquation;
      if (additive) {
        m.blendEquation = THREE.AddEquation; m.blendSrc = THREE.SrcAlphaFactor; m.blendDst = THREE.OneFactor;
        m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor;
      } else { m.blendSrcAlpha = THREE.OneFactor; m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor; }
    }
    maskCam.layers.set(LAYER_FX);
    scene.overrideMaterial = null;
    if (cfg.prof) profileEach(r, layerList, LAYER_FX, 'fx:'); else r.render(scene, maskCam);
    } finally {
      for (const [m, bl, eq, eqA, src, dst, srcA, dstA] of savedBlend) {
        m.blending = bl; m.blendEquation = eq; m.blendEquationAlpha = eqA;
        m.blendSrc = src; m.blendDst = dst; m.blendSrcAlpha = srcA; m.blendDstAlpha = dstA;
      }
      savedBlend.length = 0;
      scene.background = bg; scene.overrideMaterial = ov; scene.matrixWorldAutoUpdate = mwa; r.shadowMap.autoUpdate = sau;
      r.setRenderTarget(prevRT); r.setClearColor(cc, ca); r.autoClear = prevAuto;
      timerEnd(t0);
    }
    const c3 = performance.now();
    cpu.fill = 0.9 * cpu.fill + 0.1 * (c1 - c0); cpu.fx = 0.9 * cpu.fx + 0.1 * (c3 - c1);
  }
  const cpu = { fill: 0, fx: 0, motion: 0 };
  /** motion vectors + completed depth; returns the depth texture the resolve / layer should use */
  function renderMotion(r) {
    const u = resolveMat.uniforms;
    let on = false;
    if (motion && api.depthTexture) {
      const c0 = performance.now();
      const t0 = timerBegin(4);
      on = motion.render(r, camera, api.depthTexture, prevTime, prevVP, VP, hasWind && havePrev && cfg.mvWind ? prevWind : null);
      timerEnd(t0);
      cpu.motion = 0.9 * cpu.motion + 0.1 * (performance.now() - c0);
    }
    // motion vectors need a valid previous frame; the completed depth is good from the first frame
    u.uMotionOn.value = on && havePrev && histValid ? 1 : 0;
    u.tMotion.value = on ? motion.texture : blackTex;
    return on ? motion.depthTexture : api.depthTexture;
  }
  const _cc = new THREE.Color();
  function profileEach(r, list, layer, prefix) {
    for (const o of list) o.layers.disable(layer);
    for (const o of list) {
      o.layers.enable(layer);
      const t = timerBegin(prefix + (o.name || o.type) + ':' + (o.isInstancedMesh ? o.count : (o.geometry?.instanceCount ?? '')));
      r.render(scene, maskCam); timerEnd(t);
      o.layers.disable(layer);
    }
    for (const o of list) o.layers.enable(layer);
  }

  // ------------------------------------------------------------------ GPU timing (optional)
  const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending = []; const acc = new Map();
  const ACC_N = 400;
  let activeQuery = null;
  function timerBegin(kind) {
    if (!tq || activeQuery || pending.length > (cfg.prof ? 400 : 16)) return null;
    const q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); activeQuery = { q, kind };
    return activeQuery;
  }
  function timerEnd(t) { if (!t || t.ended) return; t.ended = true; gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(t); activeQuery = null; }
  const avgOf = (k) => { const a = acc.get(k); return a && a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; };
  function pollTimers() {
    if (!tq) return;
    const disjoint = gl.getParameter(tq.GPU_DISJOINT_EXT);
    for (let i = 0; i < pending.length; i++) {
      const t = pending[i];
      if (!gl.getQueryParameter(t.q, gl.QUERY_RESULT_AVAILABLE)) continue;
      const ns = gl.getQueryParameter(t.q, gl.QUERY_RESULT);
      gl.deleteQuery(t.q); pending.splice(i, 1); i--;
      if (disjoint) continue;
      if (!acc.has(t.kind)) acc.set(t.kind, []);
      const a = acc.get(t.kind); a.push(ns / 1e6); if (a.length > (typeof t.kind === 'string' ? ACC_N : 60)) a.shift();
    }
    st.gpuMs = avgOf(0);
    st.layerParts = [avgOf(1), avgOf(2), avgOf(3)].map((v) => (v === null ? null : +v.toFixed(3)));
    st.layerMs = st.layerParts.reduce((x, y) => x + (y || 0), 0);
    st.motionMs = avgOf(4);
    if (cfg.prof || cfg.bench) { st.prof = {}; for (const k of acc.keys()) if (typeof k === 'string') st.prof[k] = +avgOf(k).toFixed(3); }
    if (cfg.bench) {
      const med = (a) => { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y); return +b[b.length >> 1].toFixed(2); };
      st.bench = { cpuFrameMsOn: med(bench.cpu.on), cpuFrameMsOff: med(bench.cpu.off), samples: [bench.cpu.on.length, bench.cpu.off.length] };
    }
  }

  // ------------------------------------------------------------------ in-page A/B benchmark (?taabench=1)
  // Same page, same GPU contention: the feature toggles every 90 frames; whole frames are GPU-timed.
  const bench = { n: 0, on: true, cpu: { on: [], off: [] } };
  let benchQ = null;
  function benchBegin(dt) {
    if (!cfg.bench) return;
    bench.n++;
    if (bench.n % 90 === 0) { bench.on = !bench.on; inst.enabled = bench.on; }
    const settled = bench.n % 90 > 12;
    if (settled && bench.n > 200) { const a = bench.cpu[bench.on ? 'on' : 'off']; a.push(dt * 1000); if (a.length > 400) a.shift(); }
    benchQ = settled && bench.n > 200 ? timerBegin(bench.on ? 'frame:on' : 'frame:off') : null;
  }
  function benchEnd() { if (benchQ) { timerEnd(benchQ); benchQ = null; } }

  // ------------------------------------------------------------------ the pass
  class TemporalPass extends Pass {
    constructor() { super(); this.needsSwap = true; }
    setSize(w, h) { ensureSize(w, h); }
    render(r, writeBuffer, readBuffer) {
      ensureSize(readBuffer.width, readBuffer.height);
      const t0 = timerBegin(0);
      const u = resolveMat.uniforms;
      // ---- matrices: computed in beforePrepass (camera final, jitter applied); fallback if it never ran
      if (frameMats !== inst.frameIndex) computeFrameMatrices();
      const baseInv = unjitteredInv;
      const isStatic = inst.isStatic;
      const ie = baseInv.elements;
      u.uInvProjRow3.value.set(ie[3], ie[7], ie[11], ie[15]);
      u.uNear.value = camera.near; u.uFar.value = camera.far;
      u.uHistValid.value = histValid ? 1 : 0;
      u.uStatic.value = isStatic ? 1 : 0;
      u.uHasDepth.value = api.depthTexture ? 1 : 0;
      st.staticFrames = isStatic ? st.staticFrames + 1 : 0;
      u.tCurrent.value = readBuffer.texture;
      u.tDepth.value = frameDepth || api.depthTexture || blackTex;
      u.tHistory.value = histA.textures[0]; u.tHistAux.value = histA.textures[1];
      // ---- resolve -> histB
      quad.material = resolveMat;
      r.setRenderTarget(histB); quad.render(r);
      // ---- output (sharpen + transient layer) -> chain
      const o = outputMat.uniforms;
      o.tCurrent.value = readBuffer.texture; o.tHist.value = histB.textures[0]; o.tAux.value = histB.textures[1];
      o.uExposure.value = r.toneMappingExposure;
      quad.material = outputMat;
      r.setRenderTarget(this.renderToScreen ? null : writeBuffer); quad.render(r);
      timerEnd(t0);
      // ---- swap / remember
      const t = histA; histA = histB; histB = t;
      histValid = true;
    }
    dispose() { motion?.dispose(); histA.dispose(); histB.dispose(); layerRT.dispose(); resolveMat.dispose(); outputMat.dispose(); depthFillMat.dispose(); blackTex.dispose(); quad.dispose(); }
  }
  let frameMats = -1, frameDepth = null;
  function computeFrameMatrices() {
    frameMats = inst.frameIndex;
    if (!jitterApplied) { unjittered.copy(camera.projectionMatrix); unjitteredInv.copy(unjittered).invert(); }
    camera.updateMatrixWorld();
    // teleports / cuts: a large jump between the last rendered camera and this one drops the history
    if (haveCamPrev && histValid) {
      const e = camera.matrixWorld.elements, q = prevCamWorld.elements;
      const dx = e[12] - q[12], dy = e[13] - q[13], dz = e[14] - q[14];
      const la = Math.hypot(e[8], e[9], e[10]), lb = Math.hypot(q[8], q[9], q[10]);
      const cosA = (e[8] * q[8] + e[9] * q[9] + e[10] * q[10]) / Math.max(1e-9, la * lb);
      if (dx * dx + dy * dy + dz * dz > 9 || cosA < COS_CUT) inst.reset();
    }
    VP.multiplyMatrices(unjittered, camera.matrixWorldInverse);
    let isStatic = false;
    if (havePrev && histValid) {
      reproj.multiplyMatrices(prevVP, camera.matrixWorld).multiply(unjitteredInv);
      const e = reproj.elements; let dev = 0;
      for (let k = 0; k < 16; k++) dev = Math.max(dev, Math.abs(e[k] - ((k % 5 === 0) ? 1 : 0)));
      isStatic = dev < 2e-6;
      if (isStatic) reproj.identity();
    } else reproj.identity();
    inst.isStatic = isStatic; uniforms.uTemporalStatic.value = isStatic ? 1 : 0;
    inst.viewProjection.copy(VP);
    resolveMat.uniforms.uInvViewProj.value.copy(VP).invert();
  }
  const pass = new TemporalPass();
  api.insertPass('postAO', pass, 1000);

  // ------------------------------------------------------------------ instance
  const orbitTarget = new THREE.Vector3();
  let reportTick = 0;
  const inst = {
    enabled: true,
    jitter, jitterNDC, uniforms,
    frameIndex: 0, sampleIndex: 0, sequenceLength: SEQUENCE_LENGTH,
    halton: (k) => SEQ[((k % SEQUENCE_LENGTH) + SEQUENCE_LENGTH) % SEQUENCE_LENGTH].slice(),
    isStatic: false,
    unjitteredProjection: unjittered,
    viewProjection: new THREE.Matrix4(), prevViewProjection: new THREE.Matrix4(),
    pass,
    _motion: motion,   // debug handle (temporal/motion.js)
    reset() { histValid = false; st.resets++; },
    /** motion vectors of wind-animated vegetation (RGBA16F: uv motion cur - prev, prev linear depth, flag), or null */
    get motionTexture() { return motion && resolveMat.uniforms.uMotionOn.value > 0.5 ? motion.texture : null; },
    /** gl.finish-synced micro-benchmark of this feature's GPU work (ms per call, best of `reps` x N runs) */
    async bench(N = 40, reps = 9) {
      const r = renderer;
      if (!W || !histValid) return null;
      const probe = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
      const scratch = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: false });
      const copy = new FullScreenQuad(new THREE.ShaderMaterial({ vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: 'uniform sampler2D t; varying vec2 vUv; void main(){ gl_FragColor = texture2D(t, vUv) * 1e-3; }', uniforms: { t: { value: null } }, depthTest: false, depthWrite: false }));
      const px = new Uint8Array(4);
      const sync = (tex) => { copy.material.uniforms.t.value = tex; r.setRenderTarget(probe); copy.render(r); gl.finish(); r.readRenderTargetPixels(probe, 0, 0, 1, 1, px); };
      // GPU time per call: timer query around N calls (when available) and wall clock between two gl.finish
      // syncs; best of `reps` (the GPU is shared with other processes: the fastest run is the uncontended cost)
      const gpu = { }, queries = [];
      const time = (fn, tex, key) => {
        const runs = [], qruns = [];
        for (let k = 0; k < reps; k++) {
          fn(); sync(tex);
          const q = tq ? gl.createQuery() : null;
          if (q) gl.beginQuery(tq.TIME_ELAPSED_EXT, q);
          const t0 = performance.now();
          for (let i = 0; i < N; i++) fn();
          if (q) gl.endQuery(tq.TIME_ELAPSED_EXT);
          sync(tex);
          runs.push((performance.now() - t0) / N);
          if (q && key) queries.push([key, q]);
        }
        runs.sort((a, b) => a - b);
        return runs[0];
      };
      const prevRT = r.getRenderTarget();
      const savedQ = activeQuery; activeQuery = { bench: true };   // the passes' own timer queries must not nest
      const base = time(() => {}, histA.textures[0]);
      const res = {
        // (after the frame's swap histA holds the newest history: read it, write histB - no feedback loop)
        resolve: time(() => { const u = resolveMat.uniforms; u.tHistory.value = histA.textures[0]; u.tHistAux.value = histA.textures[1]; quad.material = resolveMat; r.setRenderTarget(histB); quad.render(r); }, histB.textures[0], 'resolve'),
        output: time(() => { quad.material = outputMat; r.setRenderTarget(scratch); quad.render(r); }, scratch.texture, 'output'),
        layer: cfg.layer ? time(() => renderLayer(r, frameDepth), layerRT.texture, 'layer') : 0,
        motion: motion ? time(() => renderMotion(r), motion.texture, 'motion') : 0,
      };
      for (const k in res) res[k] = +Math.max(0, res[k] - base).toFixed(3);
      res.total = +(res.resolve + res.output + res.layer + res.motion).toFixed(3);
      res.size = [W, H]; res.syncMs = +base.toFixed(3);
      activeQuery = savedQ;
      r.setRenderTarget(prevRT);
      probe.dispose(); scratch.dispose(); copy.material.dispose(); copy.dispose();
      // timer-query results only become available in a later task
      await new Promise((ok) => setTimeout(ok, 300));
      const disjoint = tq ? gl.getParameter(tq.GPU_DISJOINT_EXT) : true;
      for (const [key, q] of queries) {
        if (!disjoint && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) { const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6 / N; gpu[key] = Math.min(gpu[key] ?? 1e9, ms); }
        gl.deleteQuery(q);
      }
      for (const k in gpu) gpu[k] = +gpu[k].toFixed(3);
      res.timerQuery = gpu;
      return res;
    },

    beforeFrame(dt, env) {
      benchBegin(dt);
      // debug: slow orbit of the frozen shot camera to inspect reprojection / ghosting (also with taaoff=1)
      if (cfg.orbit && ctx.rig?.orbit) {
        orbitTarget.copy(ctx.rig.orbit.target);
        tmpV.copy(camera.position).sub(orbitTarget).applyAxisAngle(THREE.Object3D.DEFAULT_UP, THREE.MathUtils.degToRad(cfg.orbit) * Math.min(dt, 1 / 30));
        camera.position.copy(orbitTarget).add(tmpV); camera.lookAt(orbitTarget); camera.updateMatrixWorld();
      }
      if (!this.enabled) { pass.enabled = false; havePrev = false; haveCamPrev = false; histValid = false; return; }
      pass.enabled = true;
      // time-of-day jumps drop the history (camera cuts are detected in beforePrepass, on the final camera);
      // while the time animates (day <-> night switch) the history is kept short so the light does not lag
      const t = env?.time;
      if (t !== undefined && lastTime !== null) { let d = Math.abs(t - lastTime); d = Math.min(d, 24 - d); if (d > 1.0) this.reset(); }
      lastTime = t ?? null;
      resolveMat.uniforms.uNCap.value = env?.transition ? cfg.nTransition : 1e9;

      this.frameIndex++;
      this.sampleIndex = this.frameIndex % SEQUENCE_LENGTH;
      uniforms.uTemporalFrame.value = this.frameIndex;
      const s = SEQ[this.sampleIndex];
      const rt = post.composer.renderTarget1;
      ensureSize(rt.width, rt.height);
      jitter.set(s[0] * cfg.jitterScale, s[1] * cfg.jitterScale);
      jitterNDC.set(2 * s[0] / W, 2 * s[1] / H);
      filterWeights();
      applyJitter();
    },
    beforePrepass() {
      if (!this.enabled || !jitterApplied) return;
      // someone recomputed the projection after beforeFrame (camera FX, resize...): re-apply on top
      if (!camera.projectionMatrix.equals(jittered)) applyJitter();
      computeFrameMatrices();
    },
    afterPrepass(r) {
      if (!this.enabled) return;
      const f = this.frameIndex;
      if (f - st.lastScan > (f < 240 ? 20 : 240)) { scan(); st.lastScan = f; }
      frameDepth = renderMotion(r);
      renderLayer(r, frameDepth);
    },
    afterFrame() {
      if (this.enabled && frameMats === this.frameIndex) {
        // this frame's (unjittered) view-projection / camera / wind time become "previous" for the next frame
        this.prevViewProjection.copy(VP); prevVP.copy(VP); havePrev = true;
        prevCamWorld.copy(camera.matrixWorld); haveCamPrev = true;
        prevTime = ctx.env?.uniforms?.uTime?.value ?? 0;
        if (hasWind) prevWind.copy(ctx.env.uniforms.uWind.value);
      }
      removeJitter();
      benchEnd();
      pollTimers();
      // runtime numbers into the report the screenshot tool prints (report.fx is a build-time snapshot)
      if (++reportTick % 30 === 0 && window.__report?.modules) window.__report.modules['fx:temporal'] = this.stats();
    },
    onResize() { histValid = false; },
    stats() {
      return {
        frame: this.frameIndex, jitter: [+jitter.x.toFixed(3), +jitter.y.toFixed(3)], static: this.isStatic,
        staticFrames: st.staticFrames, resets: st.resets, layerObjects: st.layerObjects,
        motion: motion ? motion.stats() : null, motionMs: st.motionMs == null ? null : +st.motionMs.toFixed(3),
        historyFormat: floatLinear ? 'rgba32f' : 'rgba16f', size: [W, H],
        gpuMs: st.gpuMs === null ? null : +st.gpuMs.toFixed(3), layerMs: st.layerMs === null ? null : +st.layerMs.toFixed(3),
        timer: !!tq, prof: st.prof, bench: st.bench, layerParts: st.layerParts, cpuMs: { layerFill: +cpu.fill.toFixed(3), layer: +cpu.fx.toFixed(3), motion: +cpu.motion.toFixed(3) },
      };
    },
  };
  if (params.get('taaoff') === '1') inst.enabled = false;   // debug A/B with identical camera motion
  ctx.temporal = inst;   // convenience handle for other FX (also ctx.fx.get('temporal'))
  return inst;
}
