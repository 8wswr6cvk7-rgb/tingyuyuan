// =============================================================================
//  FX ssr — screen-space reflections, resolved INSIDE the lit materials.
// =============================================================================
//  Why not a plain additive post pass: the beauty already contains the sky-IBL reflection (attenuated by the
//  material library's sky visibility), and a post pass knows neither the per-pixel roughness (ORM maps,
//  rain wetness, puddles) nor metal F0, clearcoat or specular occlusion. Adding SSR on top double-counts and
//  gets Fresnel wrong. Instead:
//
//   1. postAO slot (CapturePass, order -100): the linear HDR beauty (after GTAO, before bloom) is copied into
//      a colour pyramid (L0 full res + 7 levels of 13-tap dual-box blur). L0.a = linear depth of that frame.
//   2. afterPrepass (this frame's normals/smoothness + depth are ready, before the beauty pass):
//      HI-Z     min/max depth pyramid of the current prepass depth, packed into one RG32F atlas.
//      TRACE    hierarchical screen-space traversal (min/max cells, thickness-aware so rays pass behind
//               members), exact level-0 hit, GGX dominant direction from prepass normal + smoothness (or the
//               rain-wet smoothness for wet-patched outdoor materials), back-face / screen-edge / camera-facing /
//               distance fades. Per frame the receiver is jittered inside its pixel (slid on its tangent plane)
//               and the direction inside the lobe core (0.5 alpha disk): thin reflected detail is supersampled
//               over frames instead of aliasing. Features 1-2 px wide in the depth buffer (qin strings, wires,
//               far bars) are treated as only as thick as they are wide, so rays pass under them.
//               Hits are reprojected into the PREVIOUS frame's pyramid (disocclusion-checked against L0.a) and
//               sampled with a two-lobe GGX-like footprint (roughness x hit distance -> contact hardening).
//      SPATIAL  roughness/hit-distance sized bilateral gather (soft hit/miss edges, sharp contacts).
//      TEMPORAL receiver / mirror-image reprojection + 3x3 variance clip (luminance-compressed), exponential
//               accumulation of colour PREMULTIPLIED by confidence (misses average in as "no reflection", not
//               as black); a resting camera re-uses the exact texel (no creeping bilinear blur under TAA jitter)
//               and integrates longer (alpha 0.06 vs 0.1 in motion).
//      PACK     RGBA32F: rgb + (confidence, exact receiver depth) in alpha -> ONE sampler for the materials.
//   3. Lit MeshStandard/Physical materials that can show a reflection (measured roughness <= max or wet-capable)
//      get chainPatch 'ssr': where the fragment is the prepass surface of its pixel, `radiance` /
//      `clearcoatRadiance` (the IBL reflection) are replaced by the SSR result weighted by confidence and lobe
//      match; rays that miss keep the existing env reflection. The material's own BRDF then applies Fresnel,
//      multiscatter, metal tint, specular occlusion and clearcoat layering. Puddles that mirror the ground
//      planar reflection are left to it (no double reflection).
//  Using last frame's colour gives multi-bounce reflections for free (mirror in mirror converges).
//
//  material.userData.avgRoughness (the core prepass stores 1 - it as smoothness) is set for every lit material:
//  GPU-measured roughness of its roughness/ORM map (polished part: mean - sd/2) x material.roughness, a name
//  table where no map exists, the clearcoat roughness when a real clearcoat exists. Quantised to 1/64; the
//  half step carries a "wet-patched" flag that the trace turns into rain wetness (rain occlusion x wetness).
//  The trace's wet roughness mirrors the material library's r3 wet model (satin damp stone, glossy film only in
//  hollows); the pre-r3 continuous-film model (~0.2 'black glass') fed satin paving a near-mirror reflection of
//  the lit doors (warm smear on the dusk courtyard mosaic; polish 2026-10-14; ?ssrwet=0 restores it for A/B).
//
//  Inert unless ?fx=ssr / ?fx=all (this file is never imported otherwise).
//  Runtime: __ctx.fx.get('ssr').enabled = false|true  (exact on/off for in-page A/B), .cfg, .uniforms.
//  Cost (RTX 5090, 2560x1440, hall interior): ~1.3 ms GPU = capture 0.05 + hi-z 0.05 + trace 0.75 + spatial 0.35
//  + temporal 0.05 + pack 0.03, plus one texelFetch in each patched material.
//  URL: ?fx=ssr  [&ssrdebug=1 colour | 2 confidence | 3 smoothness/wet | 4 pyramid level (&ssrlevel=n) | 5 trace
//       why (magenta = miss) | 7 hit distance | 8 trace target = view-space hit + hit pixel, for a readback of
//       _targets.traceRT]  [&ssrprof=1 chain GPU ms | 2 per stage]  [&ssrwet=0 pre-r3 wet roughness (A/B)]
//       [&ssriters=96] [&ssrrough=0.62] [&ssrdist=40] [&ssralpha=0.1] [&ssralphas=0.06] [&ssrjit=1] [&ssrdirjit=0.5]
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import * as S from './ssr/shaders.js';
import { measureMaps, tableRoughness } from './ssr/roughness.js';

// r5 (r5_core request): compile this FX's full-screen pass programs during loading, without blocking the main thread
// (ctx.precompile = KHR_parallel_shader_compile + fence); they used to link synchronously in the first real frame
async function precompilePasses(ctx, mats, target) {
  if (!ctx.precompile) return 0;
  // same attributes as FullScreenQuad's triangle (position + uv only: a normal attribute changes the program key)
  const g = new THREE.BufferGeometry(), s = new THREE.Scene();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
  for (const m of mats) if (m) { const q = new THREE.Mesh(g, m); q.frustumCulled = false; s.add(q); }
  try { return await ctx.precompile(s, ctx.camera, { target }); } catch (e) { console.warn('[fx] pass precompile failed', e); return -1; } finally { g.dispose(); }
}

const LEVELS = 8;          // colour pyramid levels
const HIZ_LEVELS = 8;      // depth pyramid levels (cells up to 128 px)

export async function create(ctx, api) {
  const post = api.post;
  if (!post || !post.gtao || !post.prepass || !post.renderPass) { console.warn('[fx ssr] needs the post chain with the AO prepass'); return null; }
  const { renderer, camera, params } = ctx;
  const num = (k, d) => (params.has(k) ? parseFloat(params.get(k)) : d);
  const cfg = {
    iters: Math.round(num('ssriters', 96)), maxRough: num('ssrrough', 0.62), maxDist: num('ssrdist', 40),
    alpha: num('ssralpha', 0.1), minThick: 0.03, thickScale: 0.01, coneK: 1.3, lodBias: num('ssrlod', 0),
    radScale: num('ssrrad', 0.55), debug: Math.round(num('ssrdebug', 0)),
    jitter: num('ssrjit', 1), dirJitter: num('ssrdirjit', 0.5), thin: num('ssrthin', 1), alphaStatic: num('ssralphas', 0.06),
    wetModel: num('ssrwet', 1),   // 1 = r3 library wet model (satin), 0 = pre-r3 continuous film (A/B)
  };
  const envU = ctx.env.uniforms;

  // ------------------------------------------------------------------ targets
  const rt = (type, format, filter) => new THREE.WebGLRenderTarget(1, 1, { type, format, depthBuffer: false, stencilBuffer: false, minFilter: filter, magFilter: filter, generateMipmaps: false });
  const HF = THREE.HalfFloatType, F = THREE.FloatType, RGBA = THREE.RGBAFormat, RG = THREE.RGFormat, LIN = THREE.LinearFilter, NEAR = THREE.NearestFilter;
  const pyr = []; for (let l = 0; l < LEVELS; l++) pyr.push(rt(HF, RGBA, LIN));
  const hizLv = [null]; for (let l = 1; l < HIZ_LEVELS; l++) hizLv.push(rt(F, RG, NEAR));
  const hizAtlas = rt(F, RG, NEAR);
  const traceRT = rt(F, RGBA, NEAR);
  const spatRT = rt(F, RGBA, NEAR);
  const accum = [rt(HF, RGBA, LIN), rt(HF, RGBA, LIN)];
  const packRT = rt(F, RGBA, NEAR);
  const st = { w: 0, h: 0, frame: 0, captured: false, valid: false, ping: 0, reset: true, prevVP: new THREE.Matrix4(), hasPrev: false, still: 0, enabled: true, unshared: 0,
    prevPos: new THREE.Vector3(), prevQuat: new THREE.Quaternion(), mats: [], patchedList: [], measured: 0, wet: 0, patched: 0, failed: 0, table: {} };
  const hizInfo = new Int32Array(4 * 8);

  // ------------------------------------------------------------------ passes
  const C = {
    uRes: { value: new THREE.Vector4(1, 1, 1, 1) }, uNF: { value: new THREE.Vector2(camera.near, camera.far) },
    uProj: { value: new THREE.Matrix4() }, uInvProj: { value: new THREE.Matrix4() },
  };
  const quad = new FullScreenQuad(null);
  const mk = (frag, uniforms, defines = {}) => new THREE.ShaderMaterial({ vertexShader: S.VERT, fragmentShader: frag, uniforms: { ...C, ...uniforms }, defines, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
  const captureMat = mk(S.CAPTURE, { tColor: { value: null }, tDepth: { value: null } });
  const downMat = mk(S.DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
  const hiz0Mat = mk(S.HIZ0, { tDepth: { value: null } });
  const hiz1Mat = mk(S.HIZ1, { tDepth: { value: null }, uSrcSize: { value: new THREE.Vector2() } });
  const hizDownMat = mk(S.HIZDOWN, { tSrc: { value: null }, uSrcSize: { value: new THREE.Vector2() } });
  const hizCopyMat = mk(S.HIZCOPY, { tSrc: { value: null }, uOff: { value: new THREE.Vector2() } });
  const traceU = {
    tDepth: { value: null }, tNormal: { value: null }, tHiz: { value: hizAtlas.texture }, uHiz: { value: hizInfo }, uHizMax: { value: HIZ_LEVELS - 1 },
    tL0: { value: null }, tC1: { value: null }, tC2: { value: null }, tC3: { value: null }, tC4: { value: null }, tC5: { value: null }, tC6: { value: null }, tC7: { value: null },
    uReproj: { value: new THREE.Matrix4() }, uViewToWorld: { value: new THREE.Matrix4() },
    uFrame: { value: 0 }, uValid: { value: 0 }, uMaxRough: { value: cfg.maxRough }, uMaxDist: { value: cfg.maxDist },
    uMinThick: { value: cfg.minThick }, uThickScale: { value: cfg.thickScale }, uPxScale: { value: 1 }, uConeK: { value: cfg.coneK },
    uLodBias: { value: cfg.lodBias }, uWhy: { value: cfg.debug === 5 ? 1 : cfg.debug === 6 ? 2 : cfg.debug === 7 ? 3 : cfg.debug === 8 ? 4 : 0 },
    uJitter: { value: cfg.jitter }, uDirJit: { value: cfg.dirJitter }, uThin: { value: cfg.thin },
    uRainOccMap: envU.uRainOccMap, uRainOccBounds: envU.uRainOccBounds, uRainOccValid: envU.uRainOccValid,
    uWetness: envU.uWetness, uRain: envU.uRain, uWetModel: { value: cfg.wetModel },
  };
  const traceMat = mk(S.TRACE, traceU, { ITERS: cfg.iters });
  const spatU = { tTrace: { value: traceRT.texture }, tDepth: { value: null }, tNormal: { value: null }, uFrame: traceU.uFrame, uPxScale: traceU.uPxScale, uConeK: traceU.uConeK, uMaxDist: traceU.uMaxDist, uRadScale: { value: cfg.radScale } };
  const spatMat = mk(S.SPATIAL, spatU);
  const tempU = { tCur: { value: spatRT.texture }, tHist: { value: null }, tDepth: { value: null }, tNormal: { value: null }, uReproj: traceU.uReproj, uAlpha: { value: cfg.alpha }, uReset: { value: 1 }, uMaxDist: traceU.uMaxDist, uStill: { value: 0 } };
  const tempMat = mk(S.TEMPORAL, tempU);
  const packU = { tAcc: { value: null }, tDepth: { value: null }, uLogRange: { value: 16 } };
  const packMat = mk(S.PACK, packU);

  // uniforms shared by every patched material
  const MU = { uSsrTex: { value: packRT.texture }, uSsrNF: { value: new THREE.Vector2(camera.near, 16) }, uSsrOn: { value: 0 } };

  // every pass overwrites its whole target (or its atlas region): never let three clear (gl.clear ignores the
  // viewport and would wipe the other atlas regions)
  // optional GPU timing (?ssrprof=1): EXT_disjoint_timer_query_webgl2 around the per-frame trace chain and the capture
  const gl = renderer.getContext();
  const tq = params.has('ssrprof') ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  const prof2 = params.get('ssrprof') === '2';          // per stage (sequential queries) instead of the whole chain
  const timing = { trace: 0, capture: 0, samples: 0, available: !!tq, stages: {} };
  const pendingQ = [];
  const tBegin = () => { if (!tq || pendingQ.length > 64) return null; const q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); return q; };
  const tEnd = (q, key) => { if (!q) return; gl.endQuery(tq.TIME_ELAPSED_EXT); pendingQ.push({ q, key }); };
  function pollTiming() {
    if (!tq) return;
    const disjoint = gl.getParameter(tq.GPU_DISJOINT_EXT);
    for (let i = pendingQ.length - 1; i >= 0; i--) {
      const { q, key } = pendingQ[i];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
      const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      if (!disjoint) {
        const tgt = key === 'trace' || key === 'capture' ? timing : timing.stages;
        tgt[key] = tgt[key] === undefined || timing.samples < 8 ? ms : tgt[key] * 0.9 + ms * 0.1;
        if (key === 'trace' || key === 'tr') timing.samples++;
      }
      gl.deleteQuery(q); pendingQ.splice(i, 1);
    }
  }

  function draw(mat, target) {
    quad.material = mat;
    renderer.setRenderTarget(target);
    const ac = renderer.autoClear;
    renderer.autoClear = false;
    quad.render(renderer);
    renderer.autoClear = ac;
  }

  function ensureSize() {
    const nrt = post.gtao.normalRenderTarget;
    const W = nrt.width, H = nrt.height;
    if (W === st.w && H === st.h) return;
    st.w = W; st.h = H;
    for (let l = 0; l < LEVELS; l++) pyr[l].setSize(Math.max(1, Math.ceil(W / 2 ** l)), Math.max(1, Math.ceil(H / 2 ** l)));
    // hi-z atlas: level 0 at (0,0), levels 1.. stacked in a column at x = W
    let w = W, h = H, y = 0;
    hizInfo.set([0, 0, W, H], 0);
    for (let l = 1; l < HIZ_LEVELS; l++) {
      w = Math.max(1, Math.ceil(w / 2)); h = Math.max(1, Math.ceil(h / 2));
      hizLv[l].setSize(w, h);
      hizInfo.set([W, y, w, h], l * 4);
      y += h;
    }
    hizAtlas.setSize(W + Math.ceil(W / 2), H);
    traceRT.setSize(W, H); spatRT.setSize(W, H); accum[0].setSize(W, H); accum[1].setSize(W, H); packRT.setSize(W, H);
    C.uRes.value.set(W, H, 1 / W, 1 / H);
    st.captured = false; st.valid = false; st.reset = true;
  }

  function buildHiZ(depth) {
    // level 0 straight into the atlas, level 1 from depth, then 2x2 min/max reductions; then copy into the atlas
    hizAtlas.viewport.set(0, 0, st.w, st.h);
    hiz0Mat.uniforms.tDepth.value = depth;
    draw(hiz0Mat, hizAtlas);
    hiz1Mat.uniforms.tDepth.value = depth;
    hiz1Mat.uniforms.uSrcSize.value.set(st.w, st.h);
    draw(hiz1Mat, hizLv[1]);
    for (let l = 2; l < HIZ_LEVELS; l++) {
      hizDownMat.uniforms.tSrc.value = hizLv[l - 1].texture;
      hizDownMat.uniforms.uSrcSize.value.set(hizLv[l - 1].width, hizLv[l - 1].height);
      draw(hizDownMat, hizLv[l]);
    }
    for (let l = 1; l < HIZ_LEVELS; l++) {
      const x = hizInfo[l * 4], y = hizInfo[l * 4 + 1];
      hizAtlas.viewport.set(x, y, hizLv[l].width, hizLv[l].height);
      hizCopyMat.uniforms.tSrc.value = hizLv[l].texture;
      hizCopyMat.uniforms.uOff.value.set(x, y);
      draw(hizCopyMat, hizAtlas);
    }
    hizAtlas.viewport.set(0, 0, hizAtlas.width, hizAtlas.height);
  }

  // ------------------------------------------------------------------ capture (postAO slot)
  class CapturePass extends Pass {
    constructor() { super(); this.needsSwap = false; this.name = 'SSRCapture'; }
    render(r, writeBuffer, readBuffer) {
      ensureSize();
      const q = tBegin();
      const prev = r.getRenderTarget();
      captureMat.uniforms.tColor.value = readBuffer.texture;
      captureMat.uniforms.tDepth.value = api.depthTexture;
      draw(captureMat, pyr[0]);
      for (let l = 1; l < LEVELS; l++) {
        downMat.uniforms.tSrc.value = pyr[l - 1].texture;
        downMat.uniforms.uTexel.value.set(1 / pyr[l - 1].width, 1 / pyr[l - 1].height);
        draw(downMat, pyr[l]);
      }
      r.setRenderTarget(prev);
      tEnd(q, 'capture');
      st.captured = true;
    }
  }
  const capturePass = new CapturePass();
  api.insertPass('postAO', capturePass, -100);

  // ------------------------------------------------------------------ debug view (ldr slot)
  if (cfg.debug > 0) {
    const lvl = cfg.debug >= 5 ? traceRT.texture : pyr[Math.min(LEVELS - 1, Math.round(num('ssrlevel', 4)))].texture;
    const dbgMat = new THREE.ShaderMaterial({ vertexShader: S.VERT, fragmentShader: S.DEBUG, uniforms: { tSsr: { value: packRT.texture }, tNormal: { value: null }, tLevel: { value: lvl }, uMode: { value: Math.min(cfg.debug, 5) } }, depthTest: false, depthWrite: false });
    class DebugPass extends Pass {
      constructor() { super(); this.name = 'SSRDebug'; }
      render(r, writeBuffer) { dbgMat.uniforms.tNormal.value = api.prepass.normalTarget?.texture || null; quad.material = dbgMat; r.setRenderTarget(this.renderToScreen ? null : writeBuffer); quad.render(r); }
    }
    api.insertPass('ldr', new DebugPass(), 100);
  }

  // ------------------------------------------------------------------ beauty-pass gate for the material patch
  // (the planar water reflection, probes and any other scene render must not read the SSR buffer)
  const rp = post.renderPass;
  const rpRender = rp.render;
  rp.render = function (...a) {
    MU.uSsrOn.value = st.valid ? 1 : 0;
    try { return rpRender.apply(this, a); } finally { MU.uSsrOn.value = 0; }
  };

  // ------------------------------------------------------------------ per-frame trace (afterPrepass)
  const vp = new THREE.Matrix4();
  function afterPrepass(r) {
    ensureSize();
    const prevRT = r.getRenderTarget();
    camera.updateMatrixWorld();
    C.uNF.value.set(camera.near, camera.far);
    C.uProj.value.copy(camera.projectionMatrix);
    C.uInvProj.value.copy(camera.projectionMatrixInverse);
    traceU.uViewToWorld.value.copy(camera.matrixWorld);
    traceU.uPxScale.value = camera.projectionMatrix.elements[5] * st.h * 0.5;
    traceU.uFrame.value = st.frame;
    const nrt = api.prepass.normalTarget;
    const depth = api.depthTexture;
    const ok = st.captured && st.hasPrev && nrt && depth;
    const moved = st.prevPos.distanceTo(camera.position), turned = 2 * Math.acos(Math.min(1, Math.abs(st.prevQuat.dot(camera.quaternion))));
    if (moved > 1.5 || turned > 0.35) st.reset = true;     // camera cut -> restart accumulation
    // a resting camera integrates the jittered rays longer (supersampled thin reflections); motion keeps it short
    st.still = moved < 1e-5 && turned < 1e-5 ? st.still + 1 : 0;
    tempU.uAlpha.value = st.still > 2 ? cfg.alphaStatic : cfg.alpha;
    tempU.uStill.value = st.still > 0 ? 1 : 0;
    if (ok && st.enabled) {
      const q = prof2 ? null : tBegin();
      const stage = (key, fn) => { const qs = prof2 ? tBegin() : null; fn(); tEnd(qs, key); };
      traceU.uReproj.value.multiplyMatrices(st.prevVP, camera.matrixWorld);
      stage('hiz', () => buildHiZ(depth));
      traceU.tDepth.value = depth; traceU.tNormal.value = nrt.texture;
      traceU.tL0.value = pyr[0].texture;
      for (let l = 1; l < LEVELS; l++) traceU['tC' + l].value = pyr[l].texture;
      traceU.uValid.value = 1;
      stage('tr', () => draw(traceMat, traceRT));
      spatU.tDepth.value = depth; spatU.tNormal.value = nrt.texture;
      stage('spatial', () => draw(spatMat, spatRT));
      const src = accum[st.ping], dst = accum[1 - st.ping];
      tempU.tHist.value = src.texture; tempU.tDepth.value = depth; tempU.tNormal.value = nrt.texture; tempU.uReset.value = st.reset ? 1 : 0;
      stage('temporal', () => draw(tempMat, dst));
      st.ping = 1 - st.ping;
      packU.tAcc.value = dst.texture; packU.tDepth.value = depth;
      packU.uLogRange.value = Math.log2(camera.far / camera.near);
      stage('pack', () => draw(packMat, packRT));
      MU.uSsrNF.value.set(camera.near, packU.uLogRange.value);
      tEnd(q, 'trace');
      st.valid = true; st.reset = false;
    } else {
      st.valid = false;
    }
    vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    st.prevVP.copy(vp); st.hasPrev = true;
    st.prevPos.copy(camera.position); st.prevQuat.copy(camera.quaternion);
    st.frame++;
    r.setRenderTarget(prevRT);
  }

  // safety net: a patched program that fails to link (e.g. texture-unit limit hit after other FX added samplers)
  // is recompiled without the SSR resolve (structural key variant '|ssroff')
  function afterFrame() {
    pollTiming();
    if (st.frame > 90 || st.frame % 10 !== 3) return;
    for (const m of st.patchedList) {
      if (m.userData._ssrOff) continue;
      const prog = renderer.properties.get(m)?.currentProgram;
      if (prog && prog.diagnostics && prog.diagnostics.runnable === false) {
        m.userData._ssrOff = true; m.needsUpdate = true; st.failed++;
        console.warn('[fx ssr] program failed for', m.name, '-> SSR resolve disabled on this material');
      }
    }
  }

  // ------------------------------------------------------------------ materials
  const encode = (rough, wet) => {
    const q = Math.min(63, Math.max(0, Math.round((1 - rough) * 64)));
    return 1 - (q + (wet ? 0.5 : 0)) / 64;              // avgRoughness; prepass smoothness = 1 - this
  };
  // patchMaterial only records: whether a material gets the SSR resolve (one extra sampler) is decided in
  // afterBuild once its roughness is measured — still before any scene shader is compiled (main.js start()).
  function patchMaterial(m) { st.mats.push(m); }
  function applyPatch(m, trace) {
    if (!m.userData._ssrMat) m.userData._ssrMat = { value: new THREE.Vector2(trace, 1) };
    const mu = m.userData._ssrMat;
    mu.value.set(trace, 1);
    const ud = m.userData;
    api.chainPatch(m, 'ssr', (shader) => {
      if (ud._ssrOff) return;
      let fs = shader.fragmentShader;
      if (!fs.includes('#include <lights_fragment_end>')) return;
      Object.assign(shader.uniforms, MU, { uSsrMat: mu });
      fs = fs.replace('#include <common>', `#include <common>\n${S.MAT_PARS}`);
      fs = fs.replace('#include <lights_fragment_end>', `${S.MAT_APPLY}\n#include <lights_fragment_end>`);
      shader.fragmentShader = fs;
    });
    const keyFn = m.customProgramCacheKey;
    m.customProgramCacheKey = function () { return keyFn.call(this) + (ud._ssrOff ? '|ssroff' : ''); };
    st.patchedList.push(m);
    st.patched++;
  }

  async function afterBuild() {
    const uniq = [...new Set(st.mats)];
    // 0) core/main.js clones interior variants with a SHALLOW userData copy: a material patched by another FX
    //    before it was cloned shares its chainPatch key Set with the clone, so whichever of the two is patched
    //    second here would be skipped as "already patched" (the hall floor_tile, wood_lattice, wood_panel lost
    //    SSR with fx=all). Both really carry the keys in the set so far (the clone copied onBeforeCompile with
    //    them) -> give every material its own copy before patching.
    const keyOwner = new Map();
    for (const m of uniq) {
      const ks = m.userData._fxKeys;
      if (!ks) continue;
      if (keyOwner.has(ks) && keyOwner.get(ks) !== m) { m.userData._fxKeys = new Set(ks); st.unshared++; } else keyOwner.set(ks, m);
    }
    // 1) GPU means of every roughness map in use
    const maps = uniq.map((m) => m.roughnessMap).filter((t) => t && t.isTexture);
    let means = new Map();
    try { means = measureMaps(renderer, maps); } catch (e) { console.warn('[fx ssr] roughness map measurement failed', e); }
    st.measured = means.size;
    // materials only ever drawn on meshes the prepass hides (foliage cards, noAO, transparent) never match
    const seen = new Map();
    ctx.scene.traverse((o) => {
      if (!o.isMesh) return;
      const u = o.userData;
      const hidden = !u.prepassMaterial && (u.noAO || u.foliage);
      for (const m of (Array.isArray(o.material) ? o.material : [o.material])) if (m) seen.set(m, (seen.get(m) || false) || !hidden);
    });
    // 2) effective roughness per material
    const byUuid = new Map();
    for (const m of uniq) {
      byUuid.set(m.uuid, m);
      let r;
      const tab = tableRoughness(m.name);
      if (m.userData.avgRoughness !== undefined && m.userData._ssrEnc === undefined) r = m.userData.avgRoughness;   // module-specified
      else if (m.roughnessMap && means.has(m.roughnessMap)) {
        // reflections read on the polished part of a surface: mean minus half a standard deviation
        const mm = means.get(m.roughnessMap), sd = Math.sqrt(Math.max(0, mm.g2 - mm.g * mm.g));
        r = Math.max(mm.g * 0.6, mm.g - 0.5 * sd) * (m.roughness ?? 1);
      } else if (m.isMeshStandardMaterial && !(m.roughness >= 0.999 && tab !== null)) r = m.roughness;
      else r = tab ?? (m.roughness ?? 1);
      if (!m.isMeshStandardMaterial) r = 1;
      r = Math.min(1, Math.max(0.02, r));
      let trace = r;
      if (m.isMeshPhysicalMaterial && m.clearcoat >= 0.1) trace = Math.min(trace, Math.max(0.02, m.clearcoatRoughness));
      let key = '';
      try { key = m.customProgramCacheKey ? String(m.customProgramCacheKey.call(m)) : ''; } catch { key = ''; }
      const wetCap = /ml2:W/.test(key);
      const visible = seen.has(m) ? seen.get(m) : true;
      const matte = tab !== null && tab >= 0.85;                 // paper, silk, plaster, soil: never worth a sampler
      // rain-wet stone / tile / timber gets glossy enough for SSR even when dry-rough (wet plaster/soil does not)
      const want = m.isMeshStandardMaterial && visible && !matte && !(m.transparent && !(m.alphaTest > 0))
        && (trace <= cfg.maxRough - 0.04 || (wetCap && trace <= 0.84));
      const wet = wetCap && want;                                // only spend trace work where a material resolves it
      if (wet) st.wet++;
      m.userData.avgRoughness = encode(trace, wet);
      m.userData._ssrEnc = 1;
      if (want) applyPatch(m, trace);
      if (m.name && Object.keys(st.table).length < 400) st.table[m.name] = +trace.toFixed(3) + (wet ? 'w' : '') + (r !== trace ? ' (base ' + r.toFixed(2) + ')' : '') + (m.userData._ssrMat ? ' *' : '');
    }
    // 3) variants the core prepass may already have created (another FX rendering it early)
    for (const [uuid, v] of post.prepass.cache || []) {
      const m = byUuid.get(uuid);
      if (m && v && v !== 'hide' && v.opacity !== undefined) { v.opacity = Math.min(1, Math.max(0.001, 1 - m.userData.avgRoughness)); v.userData.smoothness = v.opacity; }
    }
    // 5) r5: link the pass programs now (non-blocking), not in the first real frame
    st.precompiled = await precompilePasses(ctx, [captureMat, downMat, hiz0Mat, hiz1Mat, hizDownMat, hizCopyMat, traceMat, spatMat, tempMat, packMat], traceRT);
    // 4) module-supplied prepass materials (foliage) default to opacity 1 = perfect mirror: give them the
    //    smoothness of the material they stand in for
    ctx.scene.traverse((o) => {
      const pm = o.userData?.prepassMaterial;
      if (!o.isMesh || !pm || pm.userData._ssrEnc) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const ar = m?.userData?.avgRoughness ?? encode(Math.min(1, Math.max(0.02, m?.roughness ?? 1)), false);
      pm.opacity = Math.min(1, Math.max(0.001, 1 - ar));
      pm.userData._ssrEnc = 1;
    });
  }

  return {
    patchMaterial,
    afterBuild,
    afterPrepass,
    afterFrame,
    onResize() { ensureSize(); },
    /** runtime on/off (exact "fx off" for in-page A/B, photo mode...): capture, trace and material resolve */
    get enabled() { return st.enabled; },
    set enabled(v) {
      v = !!v; if (v === st.enabled) return;
      st.enabled = v; capturePass.enabled = v; st.valid = false; st.captured = false; st.reset = true;
    },
    cfg, uniforms: { trace: traceU, temporal: tempU, material: MU },
    _capture: capturePass,
    _targets: { hizAtlas, hizLv, traceRT, spatRT, accum, packRT, pyr },
    stats() {
      return { res: [st.w, st.h], iters: cfg.iters, maxRough: cfg.maxRough, jitter: cfg.jitter, dirJitter: cfg.dirJitter, thin: cfg.thin,
        enabled: st.enabled, still: st.still > 2, frames: st.frame, valid: st.valid,
        gpuMs: timing.available ? { trace: +timing.trace.toFixed(3), capture: +timing.capture.toFixed(3), samples: timing.samples,
          ...Object.fromEntries(Object.entries(timing.stages).map(([k, v]) => [k, +v.toFixed(3)])) } : 'add ?ssrprof=1 (2: per stage)',
        materials: st.mats.length, patched: st.patched, precompiled: st.precompiled, unsharedKeySets: st.unshared, compileFallbacks: st.failed, measuredMaps: st.measured, wetMaterials: st.wet,
        roughness: st.table };
    },
  };
}
