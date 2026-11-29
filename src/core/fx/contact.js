// =============================================================================
//  FX `contact` — grounded shadowing at every scale.
// =============================================================================
//  Deferred shadow resolve: after the normal/depth prepass, full-resolution screen passes evaluate the expensive
//  shadow terms ONCE per pixel of the prepass surface and store them in an atlas; the lit materials (MSAA beauty
//  pass, with overdraw) just fetch them (depth-matched; MSAA edge samples look in the 3x3 neighbourhood).
//  1) PCSS for the sun/moon DirectionalLight (8192^2 map): contact-hardening soft shadows computed with the
//     STOCK comparison sampler only - cone-limited blocker search (hardware compares against the depth a blocker
//     must have to cover part of the light disc), log bisection of the blocker distance, penumbra = distance x
//     tan(angular radius) (overcast sun ~2.6 deg, dusk haze ~4 deg, moon ~1.6 deg), receiver-plane PCF (plane from
//     the prepass normal / depth-buffer face).
//  2) PCSS for up to 4 lit shadow-casting lamps (cube maps), same principle in the light's angular domain with a
//     per-lamp emitter radius (lantern silk / paper, candle and oil flames; light.userData.sourceRadius overrides),
//     two blocker layers (luminaire parts near the lamp vs. occluders near the receiver).
//  3) Screen-space contact shadows: march this frame's prepass depth ~0.36 m (growing with distance) toward the
//     sun/moon and toward the two lamps that light the view most; tangent-plane test (no false hits at convex
//     edges), sub-pixel cracks skipped, jittered + depth-aware blur. Applied ONLY to the direct term of that light
//     (sun/moon: min() with PCSS, same shadow intensity), never to ambient / IBL / GI / portals.
//  Fragments that are not the prepass surface (alpha-tested foliage, glass, reflections, unmatched MSAA edge
//  samples) and every scene render other than the main beauty pass use three's STOCK shadow kernels: compiled-in
//  PCSS loops cost 1.5-5 ms of beauty pass through register pressure alone, even unexecuted.
//  Everything is a guarded global ShaderChunk edit (#ifdef FX_CS, defined only by this feature's material patch)
//  plus a per-material transform of light loops other patches inlined (contact/glsl.js); inert without
//  ?fx=contact. Texture units: sampler-neutral (ltc_1 + ltc_2 + dfgLUT + masks -> 1 atlas).
//  URL options (with ?fx=contact): ?fxcontact=nopcss | noptss | nocontact | mask (mask view) |
//    vis (sun/moon visibility term) | vispt0..3 (one lamp's shadow term) | gpu (timer queries, see stats) |
//    xdir,xpt,xcs (profiling: compile the material-side parts out). In-page: ctx.fx.get('contact').tune({ pcss,
//    ptss, contact, resolve, dbgStock }) — resolve:false == stock shadows through the same programs (A/B);
//    dbgStock:true makes the vis / vispt views show three's stock kernel.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { DFG_TABLE } from './contact/dfg.js';
import { installChunks, patchSource, FRAG_DECL, DEBUG_TAIL, FS_VERT, LTC_FRAG, CONTACT_FRAG, BLUR_FRAG, DEBUG_FRAG, RESOLVE_DIR_FRAG, RESOLVE_PT_FRAG } from './contact/glsl.js';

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

// opt-in GPU profiler (?fxcontact=gpu): EXT_disjoint_timer_query_webgl2, one query in flight at a time
function makeGpuTimer(gl) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) return null;
  const pending = [], acc = {};
  let active = null;
  return {
    begin(label) { if (active) return; const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); active = { q, label }; },
    end() { if (!active) return; gl.endQuery(ext.TIME_ELAPSED_EXT); pending.push(active); active = null; },
    poll() {
      while (pending.length) {
        const p = pending[0];
        if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) break;
        pending.shift();
        const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
        const ms = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
        gl.deleteQuery(p.q);
        if (disjoint) continue;
        const a = acc[p.label] || (acc[p.label] = { n: 0, sum: 0, min: 1e9 });
        a.n++; a.sum += ms; a.min = Math.min(a.min, ms);
      }
    },
    reset() { for (const k in acc) delete acc[k]; },
    report() { const o = {}; for (const k in acc) o[k] = { avg: +(acc[k].sum / acc[k].n).toFixed(3), min: +acc[k].min.toFixed(3), n: acc[k].n }; return o; },
  };
}

class CallbackPass extends Pass {
  constructor(fn) { super(); this.fn = fn; this.needsSwap = false; this.clear = false; }
  render() { this.fn(); }
}

export async function create(ctx, api) {
  const { renderer, camera, env } = ctx;
  const opts = new Set((ctx.params.get('fxcontact') || '').split(',').filter(Boolean));
  const L = env.dirLight;
  if (!L) return null;
  const ltc1 = THREE.UniformsLib.LTC_FLOAT_1, ltc2 = THREE.UniformsLib.LTC_FLOAT_2;
  if (!ltc1 || !ltc2) { console.warn('[fx contact] RectAreaLightUniformsLib not initialised'); return null; }
  if (!installChunks()) return null;

  const post = api.post;
  const floatLinear = renderer.extensions.has('OES_texture_float_linear');
  const usePCSS = !opts.has('nopcss');
  const ptDbg = [...opts].map((o) => /^vispt(\d)$/.exec(o)).find(Boolean);       // ?fxcontact=vispt0..3: one lamp's shadow term
  const debugVis = opts.has('vis') || !!ptDbg;
  // profiling only (?fxcontact=xdir,xpt,xcs): compile parts out to measure their static cost
  const xDefs = (opts.has('xdir') ? '#define FX_CS_X_DIR 1\n' : '') + (opts.has('xpt') ? '#define FX_CS_X_PT 1\n' : '') + (opts.has('xcs') ? '#define FX_CS_NOCONTACT 1\n' : '');
  const T = { pcss: usePCSS, ptss: usePCSS && !opts.has('noptss'), contact: true, resolve: true };   // runtime toggles (tune())
  const haveMask = !!(post && post.gtao);                      // the deferred resolve needs the prepass
  const haveContact = haveMask && !opts.has('nocontact');
  const patchNotes = { inlined: 0, keep: 0 };       // materials whose earlier patches inlined the light loop / kept a stock sampler

  // ------------------------------------------------------------------ shared uniforms (all patched materials)
  const U = {
    fxShA: { value: new THREE.Vector4(0.026, 18, 239, 0) },
    fxShB: { value: new THREE.Vector4(84, 68, 1 / (L.shadow?.mapSize?.x || 8192), 1 / (L.shadow?.mapSize?.y || 8192)) },
    fxShC: { value: new THREE.Vector4(0.0025, 1.0, 16.0, 0) },
    fxAtlas: { value: null },
    fxCsP: { value: new THREE.Vector4(1, 1, 0, 0) },
    fxCsL0: { value: new THREE.Vector4(0, 0, 0, 0) },
    fxCsL1: { value: new THREE.Vector4(0, 0, 0, 0) },
    fxPtPos: { value: new THREE.Matrix4().set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) },
    fxPtP: { value: new THREE.Vector4(0, 0, 0, 0) },
    fxPtDbg: { value: new THREE.Vector4(0, 0, ptDbg ? +ptDbg[1] : 0, ptDbg ? 1 : 0) },
  };

  // ------------------------------------------------------------------ atlas: masks A | B + LTC / DFG tables
  const quad = new FullScreenQuad(null);
  const dfgData = new Float32Array(16 * 16 * 4);
  for (let i = 0; i < 256; i++) { dfgData[i * 4] = DFG_TABLE[i * 2]; dfgData[i * 4 + 1] = DFG_TABLE[i * 2 + 1]; dfgData[i * 4 + 3] = 1; }
  const dfgTex = new THREE.DataTexture(dfgData, 16, 16, THREE.RGBAFormat, THREE.FloatType);
  dfgTex.needsUpdate = true;
  const ltcMat = new THREE.ShaderMaterial({
    uniforms: { tL1: { value: floatLinear ? ltc1 : THREE.UniformsLib.LTC_HALF_1 }, tL2: { value: floatLinear ? ltc2 : THREE.UniformsLib.LTC_HALF_2 }, tDFG: { value: dfgTex }, uY0: { value: 0 } },
    vertexShader: FS_VERT, fragmentShader: LTC_FRAG, depthTest: false, depthWrite: false,
  });
  let atlas = null, maskW = 0, maskH = 0;
  const atlasRows = (y, w, h) => { atlas.viewport.set(0, y, w, h); atlas.scissor.set(0, y, w, h); atlas.scissorTest = true; };
  // draw a full-screen material into atlas rows [y, y + h). The viewport / scissor MUST be set before
  // setRenderTarget(): three applies a target's viewport only when it is bound (setting it afterwards silently
  // kept the previous rows — the lamp pass overwrote mask A, which disabled the whole feature whenever lamps were lit)
  const drawRows = (mat, y, w, h) => { atlasRows(y, w, h); renderer.setRenderTarget(atlas); quad.material = mat; quad.render(renderer); };
  function ensureAtlas(w, h) {
    w = Math.max(1, w | 0); h = Math.max(1, h | 0);
    if (atlas && maskW === w && maskH === h) return;
    atlas?.dispose();
    maskW = w; maskH = h;
    atlas = new THREE.WebGLRenderTarget(Math.max(w, 144), 2 * h + 64, {
      type: floatLinear ? THREE.FloatType : THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
      generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    atlas.texture.name = 'fx.contact.atlas';
    // LTC + DFG rows once per allocation
    const prevRT = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    ltcMat.uniforms.uY0.value = 2 * h;
    drawRows(ltcMat, 2 * h, 144, 64);
    atlasRows(0, w, h);
    renderer.setRenderTarget(prevRT); renderer.autoClear = prevAuto;
    U.fxAtlas.value = atlas.texture;
    U.fxCsP.value.x = w; U.fxCsP.value.y = h;
  }
  {
    const nt = post?.gtao?.normalRenderTarget;
    ensureAtlas(nt ? nt.width : 1, nt ? nt.height : 1);
  }

  const sh = L.shadow;
  const gl = renderer.getContext();
  const gpu = opts.has('gpu') ? makeGpuTimer(gl) : null;

  // ------------------------------------------------------------------ screen-space contact shadows
  const contactMat = new THREE.ShaderMaterial({
    defines: { STEPS: 20 },
    uniforms: {
      tDepth: { value: null }, tNormal: { value: null },
      uProj: { value: new THREE.Matrix4() }, uInvProj: { value: new THREE.Matrix4() },
      uL: { value: new THREE.Vector3(0, 1, 0) }, uRes: { value: new THREE.Vector2(1, 1) },
      uLamp0: { value: new THREE.Vector4() }, uLamp1: { value: new THREE.Vector4() },
      uP: { value: new THREE.Vector4(0.36, 0.05, 0.012, 0) },
      uQ: { value: new THREE.Vector4(0.05, 4000, 0.001, 0.012) },
    },
    vertexShader: FS_VERT, fragmentShader: CONTACT_FRAG, depthTest: false, depthWrite: false,
  });
  const blurMat = new THREE.ShaderMaterial({
    uniforms: { tIn: { value: null }, uDir: { value: [1, 0] }, uRes: { value: new THREE.Vector2(1, 1) } },
    vertexShader: FS_VERT, fragmentShader: BLUR_FRAG, depthTest: false, depthWrite: false,
  });
  const mkRT = (w, h) => new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  let rtA = null, rtB = null;
  const lightView = new THREE.Vector3();
  let frame = 0, contactRuns = 0, resolveRuns = 0, ptResolved = 0, precompiled = 0;

  // ------------------------------------------------------------------ deferred shadow resolve
  const resolveCommon = () => ({
    tDepth: { value: null }, tNormal: { value: null },
    uInvProj: { value: new THREE.Matrix4() }, uViewInv: { value: new THREE.Matrix4() },
    uRes: { value: new THREE.Vector2(1, 1) }, uY0: { value: 0 },
    fxShA: U.fxShA, fxShB: U.fxShB, fxShC: U.fxShC,
  });
  const resolveDirMat = new THREE.ShaderMaterial({
    uniforms: {
      ...resolveCommon(),
      tCs: { value: null }, tShadow: { value: null },
      uShadowM: { value: new THREE.Matrix4() }, uLRot: { value: new THREE.Matrix3() },
      uS: { value: new THREE.Vector4() }, uMode: { value: 2 },
    },
    vertexShader: FS_VERT, fragmentShader: RESOLVE_DIR_FRAG, depthTest: false, depthWrite: false,
  });
  const v4x4 = () => [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()];
  const resolvePtMat = new THREE.ShaderMaterial({
    uniforms: {
      ...resolveCommon(),
      tPt0: { value: null }, tPt1: { value: null }, tPt2: { value: null }, tPt3: { value: null },
      uPtPos: { value: v4x4() }, uPtCam: { value: v4x4() },
      uPtSrc: { value: new THREE.Vector4(-1, -1, -1, -1) }, uPtRad: { value: new THREE.Vector4(3, 3, 3, 3) },
    },
    vertexShader: FS_VERT, fragmentShader: RESOLVE_PT_FRAG, depthTest: false, depthWrite: false,
  });
  const shadowTex = (light) => (light.shadow && light.shadow.map ? light.shadow.map.depthTexture || light.shadow.map.texture : null);

  // ---- lamp contact slots: the two lamps that matter most for this view (bright, near, in view),
  //      cross-faded when the choice changes so no shadow pops
  const slots = [{ rec: null, w: 0 }, { rec: null, w: 0 }];
  const tmpV = new THREE.Vector3(), focusP = new THREE.Vector3(), frustum = new THREE.Frustum(), projView = new THREE.Matrix4(), sphere = new THREE.Sphere();
  function chooseLamps(dt) {
    const lamps = ctx.lights?.lamps || [];
    camera.updateMatrixWorld();
    projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projView);
    focusP.set(0, 0, -2.5).applyMatrix4(camera.matrixWorld);
    const cand = [];
    for (const r of lamps) {
      const I = r.light.intensity;
      if (!(I > 0.05)) continue;
      r.light.getWorldPosition(sphere.center);
      sphere.radius = Math.min(r.light.distance || 9, 6) * 0.6;
      if (!frustum.intersectsSphere(sphere)) continue;
      // what it lights in view: irradiance-like falloff toward the point the camera looks at (~2.5 m ahead),
      // not toward the camera (a lantern just behind the camera lights little of the frame)
      const df = sphere.center.distanceTo(focusP);
      cand.push({ r, s: I / (0.25 + df * df) });
    }
    cand.sort((a, b) => b.s - a.s);
    const want = cand.slice(0, 2).map((c) => c.r);
    const rate = frame < 40 ? 1e3 : dt * 3;              // settle instantly on load, cross-fade (~0.33 s) afterwards
    for (const sl of slots) {
      if (sl.rec && want.includes(sl.rec)) { sl.w = Math.min(1, sl.w + rate); continue; }
      if (sl.rec && sl.w > 0) { sl.w = Math.max(0, sl.w - rate); if (sl.w > 0) continue; }
      sl.rec = want.find((r) => !slots.some((o) => o.rec === r)) || null; sl.w = 0;
    }
  }
  const noiseFrame = () => (ctx.fx && ctx.fx.has && ctx.fx.has('temporal') ? frame % 64 : 0);

  // ------------------------------------------------------------------ lamp (point) shadow source sizes
  // Emitter radius per shadow-casting lamp. A module may set light.userData.sourceRadius (m); otherwise a size
  // by kind: glowing silk / paper shade of a lantern, a palace lantern, an oil flame, a candle.
  const srcRadius = (light) => {
    const u = light.userData || {};
    if (typeof u.sourceRadius === 'number') return u.sourceRadius;
    const nm = (light.name || '').toLowerCase();
    // (a lantern's silk / paper glows brightest around its flame: effective radius well below the shade's)
    if (/candle|flame/.test(nm)) return 0.01;
    if (/oil/.test(nm)) return 0.015;
    if (/gongdeng|palace/.test(nm)) return 0.09;
    if (/lantern|deng|shade/.test(nm)) return 0.07;
    return 0.03;
  };
  // shadow-casting point lights in three's point-shadow order (visible lights in traversal order, shadow casters
  // first — WebGLLights sorts stably); the material checks the lamp position per channel, so a mismatch only
  // costs the deferred value (forward fallback), never a wrong shadow
  let ptLights = [], ptScan = 0;
  function scanPointLights() {
    if (frame < ptScan) return;
    ptScan = frame + 60;
    ptLights = [];
    ctx.scene.traverseVisible((o) => { if (o.isPointLight && o.castShadow) ptLights.push(o); });
  }

  function runResolve() {
    const nt = post.gtao.normalRenderTarget;
    const depth = api.depthTexture;
    const smDir = shadowTex(L);
    if (!nt || !depth || !smDir) return false;
    const w = nt.width, h = nt.height;
    ensureAtlas(w, h);
    if (!rtA || rtA.width !== w || rtA.height !== h) { rtA?.dispose(); rtB?.dispose(); rtA = mkRT(w, h); rtB = mkRT(w, h); }
    camera.updateMatrixWorld();
    const prevRT = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
    renderer.autoClear = false;

    // 1) screen-space contact trace toward the sun/moon and the two lamp slots, jitter-blurred (-> rtA)
    const lampSlotOn = slots[0].w > 0 || slots[1].w > 0;
    const csOn = haveContact && T.contact && (L.intensity > 1e-4 || lampSlotOn);
    if (csOn) {
      const u = contactMat.uniforms;
      u.tDepth.value = depth; u.tNormal.value = nt.texture;
      u.uProj.value.copy(camera.projectionMatrix);
      u.uInvProj.value.copy(camera.projectionMatrixInverse);
      lightView.copy(env.lightDir).transformDirection(camera.matrixWorldInverse);
      if (L.intensity > 1e-4) u.uL.value.copy(lightView); else u.uL.value.set(0, 0, 0);
      for (let i = 0; i < 2; i++) {
        const sl = slots[i], cu = i ? u.uLamp1.value : u.uLamp0.value, mu = i ? U.fxCsL1.value : U.fxCsL0.value;
        if (sl.rec && sl.w > 0) {
          sl.rec.light.getWorldPosition(tmpV).applyMatrix4(camera.matrixWorldInverse);
          cu.set(tmpV.x, tmpV.y, tmpV.z, sl.rec.light.distance || 9);
          mu.set(tmpV.x, tmpV.y, tmpV.z, sl.w);
        } else { cu.set(0, 0, 0, 0); mu.set(0, 0, 0, 0); }
      }
      u.uRes.value.set(w, h);
      u.uP.value.w = noiseFrame();
      u.uQ.value.set(camera.near, camera.far, 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) / (camera.zoom || 1) / h, 0.012);
      quad.material = contactMat; renderer.setRenderTarget(rtA); quad.render(renderer);
      blurMat.uniforms.uRes.value.set(w, h);
      quad.material = blurMat;
      blurMat.uniforms.tIn.value = rtA.texture; blurMat.uniforms.uDir.value = [1, 0];
      renderer.setRenderTarget(rtB); quad.render(renderer);
      blurMat.uniforms.tIn.value = rtB.texture; blurMat.uniforms.uDir.value = [0, 1];
      renderer.setRenderTarget(rtA); quad.render(renderer);
      contactRuns++;
    } else { U.fxCsL0.value.set(0, 0, 0, 0); U.fxCsL1.value.set(0, 0, 0, 0); }

    // 2) sun / moon visibility at the prepass surface (PCSS or PCF) x contact -> mask A (atlas rows [0, h))
    const setCommon = (m, y0) => {
      const c = m.uniforms;
      c.tDepth.value = depth; c.tNormal.value = nt.texture;
      c.uInvProj.value.copy(camera.projectionMatrixInverse);
      c.uViewInv.value.copy(camera.matrixWorld);
      c.uRes.value.set(w, h); c.uY0.value = y0;
    };
    {
      const m = resolveDirMat, c = m.uniforms;
      setCommon(m, 0);
      c.tCs.value = csOn ? rtA.texture : null;
      c.tShadow.value = smDir;
      c.uShadowM.value.copy(sh.matrix);
      c.uLRot.value.setFromMatrix4(sh.camera.matrixWorldInverse);
      c.uS.value.set(sh.normalBias, csOn ? 1 : 0, sh.radius, sh.bias);
      c.uMode.value = L.intensity > 1e-4 ? (T.pcss ? 2 : 1) : 0;
      drawRows(m, 0, w, h);
    }

    // 3) lamps: PCSS of the lit shadow-casting point lights -> mask B (atlas rows [h, 2h))
    ptResolved = 0;
    const P = U.fxPtPos.value.elements;
    P.fill(0);
    if (T.pcss && T.ptss) {
      const m = resolvePtMat, c = m.uniforms;
      let first = null;
      for (let i = 0; i < 4; i++) {
        const lt = ptLights[i];
        const tex = lt && lt.intensity > 0.01 ? shadowTex(lt) : null;
        const on = !!tex;
        const pos = c.uPtPos.value[i];
        if (on) {
          lt.getWorldPosition(tmpV);
          pos.set(tmpV.x, tmpV.y, tmpV.z, 1);
          c.uPtCam.value[i].set(lt.shadow.camera.near, lt.shadow.camera.far, lt.shadow.mapSize.x, lt.shadow.normalBias);
          c.uPtSrc.value.setComponent(i, srcRadius(lt));
          c.uPtRad.value.setComponent(i, lt.shadow.radius);
          c['tPt' + i].value = tex; first = first || tex;
          tmpV.applyMatrix4(camera.matrixWorldInverse);
          P[i * 4] = tmpV.x; P[i * 4 + 1] = tmpV.y; P[i * 4 + 2] = tmpV.z; P[i * 4 + 3] = 1;
          ptResolved++;
        } else { pos.set(0, 0, 0, 0); c['tPt' + i].value = null; }
      }
      if (ptResolved) {
        for (let i = 0; i < 4; i++) if (!c['tPt' + i].value) c['tPt' + i].value = first;   // every sampler needs a cube depth map
        setCommon(m, h);
        drawRows(m, h, w, h);
      }
    }
    U.fxPtP.value.y = ptResolved ? 1 : 0;
    atlasRows(0, w, h);
    renderer.setRenderTarget(prevRT); renderer.autoClear = prevAuto;
    resolveRuns++;
    return true;
  }

  // masks are valid only for the main beauty render: on in afterPrepass, off right after the beauty RenderPass
  // (first pass of the 'hdr' slot) — reflections / other scene renders never see them
  const endBeauty = () => { U.fxCsP.value.z = 0; };
  if (post && post.insertPass) {
    post.insertPass('hdr', new CallbackPass(() => { endBeauty(); gpu?.end(); }), -1e6);
    if (opts.has('mask') && haveMask) {
      const dbg = new ShaderPass({
        uniforms: { tDiffuse: { value: null }, tMask: { value: null }, uScale: { value: new THREE.Vector2(1, 1) } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
        fragmentShader: DEBUG_FRAG,
      });
      const base = dbg.render.bind(dbg);
      dbg.render = (...a) => { dbg.uniforms.tMask.value = atlas.texture; dbg.uniforms.uScale.value.set(maskW / atlas.width, maskH / atlas.height); base(...a); };
      post.insertPass('ldr', dbg, 1e6);
    }
  }

  // ------------------------------------------------------------------ per-frame parameters
  function updateParams() {
    const cam = sh.camera;
    U.fxShB.value.set(cam.right - cam.left, cam.top - cam.bottom, 1 / sh.mapSize.x, 1 / sh.mapSize.y);
    // angular radius of the light disc: through the drizzle the sun is a bright diffuse patch with a wide
    // aureole (~2.6° at rain 0.55, wider in heavier rain and in the low dusk haze, ~4°); the moon behind
    // thin cloud ~1.6°
    const useSun = env.sunElev > -3;
    const tanA = useSun ? 0.034 + 0.02 * env.rain + 0.022 * env.dusk : 0.022 + 0.01 * env.rain;
    U.fxShA.value.set(tanA, 18, cam.far - cam.near, T.pcss ? 1 : 0);
    U.fxShC.value.set(0.0025, 1.0, 16.0, noiseFrame());
  }

  return {
    patchMaterial(m) {
      // Standard/Physical only: their DFG + LTC samplers are what we free (Lambert/Phong keep stock shadows)
      if (!m.isMeshStandardMaterial) return;
      // alpha-tested foliage (leaf cards, grass, groundcover) is not in the prepass: it never matches the masks
      // and evaluates its shadow itself (FX_CS_NOCONTACT skips the fetch). Foliage still occludes the ground in
      // the shadow map. Structural key per class.
      const fol = m.alphaTest > 0;
      api.chainPatch(m, (debugVis ? 'contact-dbg' : 'contact') + (fol ? '-f' : '') + (xDefs ? '-x' + xDefs.length : ''), (shader) => {
        for (const k in U) shader.uniforms[k] = U[k];
        // earlier patches may have inlined (stale) copies of the light loop: transform them too
        const ps = patchSource(shader.fragmentShader);
        if (ps.pre) patchNotes.keep++;
        if (ps.n.dir || ps.n.dfg) patchNotes.inlined++;
        shader.fragmentShader = (debugVis ? '#define FX_CS_DEBUG 1\n' : '') + (fol && !opts.has('xcs') ? '#define FX_CS_NOCONTACT 1\n' : '') + xDefs + ps.pre + FRAG_DECL + ps.s;
        if (debugVis) shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', DEBUG_TAIL);
      });
    },
    async afterBuild() {
      if (haveMask) precompiled = await precompilePasses(ctx, [ltcMat, contactMat, blurMat, resolveDirMat, resolvePtMat], atlas);
    },
    beforeFrame(dt) { frame++; gpu?.poll(); updateParams(); scanPointLights(); if (haveContact && T.contact) chooseLamps(dt || 0.016); },
    afterPrepass() {
      gpu?.begin('pre');
      if (haveMask && T.resolve && runResolve()) U.fxCsP.value.z = 1;
      gpu?.end(); gpu?.begin('beauty');
    },
    afterFrame() { endBeauty(); gpu?.end(); },
    /** debug / profiling: tune({ pcss, ptss, contact, resolve }), gpuReset(), _dbg (render targets) */
    _dbg: { atlas: () => atlas, raw: () => rtA, uniforms: U },
    tune(o = {}) {
      for (const k of ['pcss', 'ptss', 'contact', 'resolve']) if (k in o) T[k] = !!o[k] && (k !== 'pcss' || usePCSS);
      if ('dbgStock' in o) U.fxPtDbg.value.y = o.dbgStock ? 1 : 0;      // debug views: show three's stock kernel instead
      return { ...T };
    },
    gpuReset() { gpu?.reset(); },
    onResize() { /* the masks follow the prepass size lazily (runResolve) */ },
    stats() {
      return {
        patch: patchNotes, pcss: T.pcss, ptss: T.ptss, ptLights: ptLights.slice(0, 4).map((l) => (l.name || 'lamp') + ':' + srcRadius(l)), ptResolved,
        gpu: gpu ? gpu.report() : undefined, contact: haveContact && T.contact, contactRuns, resolveRuns,
        precompiled, lampSlots: slots.map((s) => (s.rec ? (s.rec.light.name || 'lamp') + '@' + s.w.toFixed(2) : null)), mask: [maskW, maskH], tanA: +U.fxShA.value.x.toFixed(4),
      };
    },
  };
}
