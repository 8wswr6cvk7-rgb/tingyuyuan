// =============================================================================
//  FX "camera" — cinematic camera & colour (enable with ?fx=camera or ?fx=all)
// =============================================================================
//  1) Eye adaptation on the GPU (camera/exposure.js): centre-weighted log-luminance metering of the HDR
//     frame with highlight rejection, asymmetric temporal adaptation (into brightness ~1.2 s, into the dark
//     ~3 s), partial compensation clamped to about ±1.5 EV around the base exposure core/env.js sets.
//     Metered FIRST in the postAO slot = the beauty right after GTAO, before any participating media
//     (fx volumetric haze lifts the deep shadows, which dominate a log average, and would stop the night down
//     by 0.2-0.3 EV) and before TAA (jitter is irrelevant at 1/4 res); applied as a multiplier in the preGrade
//     slot (after bloom: glare scales with the light and the bloom threshold keeps its meaning). No CPU
//     readback in the render path (a fenced async readback only feeds stats).
//  2) Film colour (camera/lut.js + lens.js): procedural 33^3 print-film LUTs (day / dusk / night blended by
//     ctx.env) in the ldr slot, halation around bright warm practicals (preGrade slot), faint lateral CA.
//     The core grade's contrast is softened at runtime so the two tone curves don't stack; its saturation is
//     left alone and the LUTs are chroma-neutral overall (frame chroma within a few % of fx=none by day, the
//     garden stays 鲜润; review fix 2026-10-11, previously -12..-23 %).
//  3) Depth of field (camera/dof.js): first person (ctx.rig.mode === 'fp') autofocuses on the centre depth
//     with critically damped focus pulls and a thin-lens CoC (Super35 gate, T1.8 by default); photomode
//     inherits that lens. Orbit views are sharp front to back (the review found the old orbit 'miniature
//     lens' read as a defocus error on the hero rock / near puddles). Opt-in ?camtilt=1: a gentle miniature
//     lens that AUTOFOCUSES on the nearest subject under the frame centre (not the orbit target), aperture
//     proportional to the focus distance (only relative depth matters at any zoom).
//
//  URL switches (debug / A-B): camae=0 (no adaptation) | camae=dyn (no snapping in shot mode) |
//  cammeter=post (pre-fix behaviour: meter after volumetric + TAA, for A/B only) |
//  camdof=0 | camfp=1 (treat a shot as first person) | camN=2 (f-number) | camfocus=<m> (manual focus) |
//  camtilt=1 (orbit miniature lens, off by default) | camtiltK=0.0015 | camlut=0 | camhal=0 | camca=0 |
//  camgrade=0 (leave core grade untouched) | camsatsoft=1 (pre-fix: also soften the core saturation, A/B only) |
//  camduskx=0 (pre-polish dusk: exteriors compensated 0.75 like the rest, old dusk key) | camduskc=0.2 (dusk comp)
//  Runtime: __ctx.fx.get('camera').cfg (same keys: meterPost, tilt, ...) and .setBypass(true) (exact "fx off"
//  for A/B); ._dbg.setLook('day', {sat: 1.0, ...}) rebuilds a LUT variant in place (look tuning / A-B).
import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { Blitter } from './camera/common.js';
import { AutoExposure } from './camera/exposure.js';
import { DepthOfField } from './camera/dof.js';
import { ExposureHalationPass, FilmFinishPass } from './camera/lens.js';
import { buildLUT, fillLUT, LOOKS, LUT_SIZE } from './camera/lut.js';
import { GpuTimer } from './camera/profiler.js';

const SENSOR_H_MM = 14.0;          // Super35 16:9 gate height (24.9 x 14.0 mm)
const CA_PX = 0.9;                 // lateral CA at the frame corners (px at 1440p)

// Time-of-day exposure key: log2 of the exposed (base exposure applied) centre-weighted log-average the eye
// settles on, keyed by sun elevation (deg). Measured on the full scene from the default overview, so that
// view stays at ~0 EV offset (the env author's look) and every other view adapts around it.
const KEY_TABLE = [
  { e: -30, k: -7.10 }, { e: -19.5, k: -7.10 }, { e: -13.7, k: -6.92 }, { e: -8.8, k: -6.72 }, { e: -3.8, k: -5.76 },
  { e: 4.85, k: -4.11 }, { e: 11.3, k: -4.00 }, { e: 30, k: -3.87 }, { e: 63, k: -3.72 }, { e: 90, k: -3.70 },
];
function lerpTable(T, e) {
  if (e <= T[0].e) return T[0].k;
  if (e >= T[T.length - 1].e) return T[T.length - 1].k;
  let i = 0; while (T[i + 1].e < e) i++;
  const a = T[i], b = T[i + 1], t = (e - a.e) / (b.e - a.e);
  return a.k + (b.k - a.k) * t;
}
const keyAt = (e) => lerpTable(KEY_TABLE, e);

// Dusk exteriors (polish 2026-10-14): at golden / blue hour the camera holds the AUTHORED exposure (env.js base x
// its -0.45 EV dusk intent) like a DP who locks exposure for the mood; a dark view (pond bank, corridor, grove)
// is allowed to be dark instead of being pumped +0.5..1.2 EV, which flattened the dusk mid-distance. Outside an
// interior volume, with weight duskW(elev): the dark-side compensation drops from 0.75 to DUSK_COMP and the key
// follows the round-3 scene (the rain now eats 85 % of the low sun, so the dusk scene meters up to 0.4 EV under
// the old KEY_TABLE from the reference overview; DUSK_KEY_OFS re-anchors that view at ~0 EV). Interiors (lamp-lit
// rooms, env.js daylight adaptation), day and night (elev < -13: night fix #8) are untouched. ?camduskx=0 = off.
const DUSK_COMP = 0.2;
const DUSK_KEY_OFS = [{ e: -7.6, k: 0 }, { e: -3.8, k: -0.1 }, { e: 4.85, k: -0.35 }, { e: 9.7, k: -0.35 }, { e: 14.5, k: -0.2 }, { e: 22, k: 0 }];
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const duskW = (e) => sstep(-13, -7.5, e) * (1 - sstep(12, 20, e));

// postAO, first: exposure metering of the scene light (reads only, never swaps)
class CameraMeterPass extends Pass {
  constructor(owner) { super(); this.owner = owner; this.needsSwap = false; }
  render(renderer, writeBuffer, readBuffer) { this.owner.meter(renderer, readBuffer, false); }
}
// postAO, last: autofocus and depth of field when active. Without DOF it writes nothing (no swap).
class CameraHDRPass extends Pass {
  constructor(owner) { super(); this.owner = owner; }
  setSize(w, h) { this.owner.setSize(w, h); }
  render(renderer, writeBuffer, readBuffer) { this.needsSwap = this.owner.renderHDR(renderer, this.renderToScreen ? null : writeBuffer, readBuffer); }
}

export async function create(ctx, api) {
  const post = api.post;
  if (!post || !post.composer) return null;
  const { renderer, camera, params } = ctx;
  const P = (k, d) => (params.has(k) ? params.get(k) : d);
  const cfg = {
    ae: P('camae', '1') !== '0', aeDyn: P('camae', '') === 'dyn',
    meterPost: P('cammeter', 'pre') === 'post',
    dof: P('camdof', '1') !== '0', forceFP: P('camfp', '0') === '1',
    N: parseFloat(P('camN', '1.8')), manualFocus: params.has('camfocus') ? parseFloat(params.get('camfocus')) : -1,
    tilt: P('camtilt', '0') !== '0', tiltK: parseFloat(P('camtiltK', '0.0015')),
    lut: P('camlut', '1') !== '0', hal: P('camhal', '1') !== '0', ca: P('camca', '1') !== '0', grade: P('camgrade', '1') !== '0',
    satSoftOld: P('camsatsoft', '0') === '1',
    duskX: P('camduskx', '1') !== '0', duskComp: parseFloat(P('camduskc', String(DUSK_COMP))),
    // exposure behaviour
    compUp: 0.75, compDown: 0.33, evMin: 1.5, evMax: 1.5, tauFast: 0.52, tauSlow: 1.3, bias: 0,
    // halation
    halThresh: 2.2, halKnee: 1.1, halStrength: 0.10, halLamps: 0.08,
  };

  const blit = new Blitter();
  const ae = new AutoExposure();
  const dof = new DepthOfField();
  const looks = { day: { ...LOOKS.day }, dusk: { ...LOOKS.dusk }, night: { ...LOOKS.night } };
  const luts = [buildLUT(looks.day), buildLUT(looks.dusk), buildLUT(looks.night)];
  const halation = new ExposureHalationPass();
  const finish = new FilmFinishPass(luts, LUT_SIZE);

  const S = {
    dt: 1 / 60, frame: 0, key: -3.7, baseEV: 0, w: 1, h: 1, bypass: false, duskWX: 0, compUp: 0.75, bias: 0,
    dofAmt: 0, aperture: 0, fpx: 1000, mode: 'orbit', lutW: [1, 0, 0], nf: new THREE.Vector2(0.05, 4000), manual: -1,
    snapUntil: 0,   // r4 cinecam: frames before which every adaptation snaps (inst.snap, camera cuts)
  };
  const snapping = () => (ctx.isShot && !cfg.aeDyn) || S.frame < 3 || S.frame < S.snapUntil;   // r4 cinecam: snapUntil (inst.snap)
  const owner = {
    setSize(w, h) { S.w = w; S.h = h; ae.setSize(w, h); dof.setSize(w, h); },
    // metering: by default on the GTAO output before any participating media / TAA (CameraMeterPass);
    // cfg.meterPost = the pre-fix behaviour (after volumetric + TAA), kept for in-page A/B only
    meter(r, read, late) {
      if (late !== cfg.meterPost) return;
      ae.update(r, blit, read.texture, {
        dt: S.dt, snap: snapping(), key: S.key, baseEV: S.baseEV, enabled: cfg.ae,
        compUp: S.compUp, compDown: cfg.compDown, evMin: cfg.evMin, evMax: cfg.evMax, tauFast: cfg.tauFast, tauSlow: cfg.tauSlow, bias: S.bias,
      });
      halation.expTexture = ae.texture;
    },
    renderHDR(r, out, read) {
      const src = read.texture;
      owner.meter(r, read, true);
      const depth = api.depthTexture;
      const dofOn = cfg.dof && !!depth && S.dofAmt > 0.002;
      if (!dofOn) return false;
      // autofocus pulls like an operator (~1 s); a known manual focus distance is followed faster
      dof.updateFocus(r, blit, depth, { nf: S.nf, dt: S.dt, snap: snapping(), manual: S.manual, omega: S.manual > 0 ? 8.0 : 4.2 });
      dof.render(r, blit, src, depth, null, out, {
        nf: S.nf, aperture: S.aperture, fpx: S.fpx, maxCocFull: 12 * (S.h / 1440), amount: S.dofAmt, dofOn, catEye: 0.45,
        jitter: ctx.temporal?.enabled && ctx.temporal.jitter ? ctx.temporal.jitter : null,
      });
      return true;
    },
  };
  const meterPass = new CameraMeterPass(owner);
  const hdrPass = new CameraHDRPass(owner);
  // postAO order -1000: the meter sees the scene light (beauty x GTAO) before fx volumetric (order 50) adds its
  // haze and before TAA (1000); ssr's capture (-100) only reads. postAO order 1100: DOF after every linear-HDR
  // effect AND after fx 'temporal' (lens effects belong after the AA resolve). preGrade / ldr order 50.
  api.insertPass('postAO', meterPass, -1000);
  api.insertPass('postAO', hdrPass, 1100);
  api.insertPass('preGrade', halation, 50);
  api.insertPass('ldr', finish, 50);
  // optional GPU timing (?camprof=1): odd frames time each camera pass, even frames the whole frame
  // (prepass -> composer end), so the queries never nest
  let prof = null;
  if (P('camprof', '0') === '1') {
    prof = new GpuTimer(renderer.getContext());
    const wrap = (pass, name) => {
      const r = pass.render.bind(pass);
      pass.render = (...a) => { const on = (S.frame & 1) === 1; if (on) prof.begin(name); r(...a); if (on) prof.end(); };
    };
    wrap(meterPass, 'meter'); wrap(hdrPass, 'postAO'); wrap(halation, 'preGrade'); wrap(finish, 'ldr');
  }
  const size = new THREE.Vector2();
  renderer.getDrawingBufferSize(size);
  owner.setSize(size.x, size.y); halation.setSize(size.x, size.y); finish.setSize(size.x, size.y);

  const _v = new THREE.Vector3(), _f = new THREE.Vector3();
  const inst = {
    cfg,
    // integration helpers for other FX (e.g. photomode's own display chain): current adapted exposure offset
    // (EV, from the async stats readback), the live 1x1 GPU state texture (r = EV), and a film-finish pass
    // (CA + the same blended LUTs) to append after its OutputPass.
    get exposureEV() { return ae.last.ev; },
    get exposureTexture() { return ae.texture; },
    createFinishPass() {
      const p = new FilmFinishPass(luts, LUT_SIZE);
      p.mat.uniforms.uW.value.set(S.lutW[0], S.lutW[1], S.lutW[2]); p.mat.uniforms.uLutAmt.value = cfg.lut ? 1 : 0;
      p.caPx = cfg.ca ? CA_PX : 0;
      return p;
    },
    setBypass(b) { S.bypass = !!b; meterPass.enabled = hdrPass.enabled = halation.enabled = finish.enabled = !S.bypass; },
    // r4 cinecam hook: a camera CUT. Exposure, focus, aperture and DOF amount snap (no adaptation / focus pull)
    // for the next n frames, exactly like shot mode. Lens control from outside first person: cfg.forceFP,
    // cfg.N (f-number) and cfg.manualFocus (m, -1 = centre autofocus) — see src/core/cinecam.js.
    snap(n = 2) { S.snapUntil = Math.max(S.snapUntil, S.frame + 1 + n); },
    _dbg: {
      looks,
      /** rebuild one LUT variant in place with overrides (look tuning / A-B), e.g. setLook('day', {sat: 1}) */
      setLook(name, o = {}) {
        const i = ['day', 'dusk', 'night'].indexOf(name);
        if (i < 0) return null;
        Object.assign(looks[name], o);
        fillLUT(luts[i], looks[name]);
        return { ...looks[name] };
      },
    },
    beforeFrame(dt, env) {
      S.frame++;
      if (S.bypass) return;
      S.dt = Math.min(Math.max(dt, 1e-4), 0.1);
      S.baseEV = Math.log2(Math.max(1e-4, renderer.toneMappingExposure));
      const elev = env.sunElev ?? 30;
      S.key = keyAt(elev);
      // AE response for this frame. env.js has just set cfg.compUp / cfg.bias (= compUp x dusk intent + interior
      // lift); dusk exteriors lower the compensation and rescale the intent share of the bias so the -0.45 EV
      // blue-hour intent stays whole (cfg itself is not modified: env re-derives it from its first snapshot).
      const outside = 1 - Math.min(1, Math.max(0, env.interior ?? 0));
      S.duskWX = cfg.duskX ? duskW(elev) * outside : 0;
      S.compUp = cfg.compUp + (cfg.duskComp - cfg.compUp) * S.duskWX;
      S.bias = cfg.bias + (S.compUp - cfg.compUp) * (env.exposureIntentEV ?? 0);
      if (cfg.duskX) S.key += lerpTable(DUSK_KEY_OFS, elev) * outside;
      // film look: LUT variant weights
      const wn = env.night, wu = env.dusk * (1 - env.night), wd = Math.max(0, 1 - wn - wu), ws = wn + wu + wd;
      S.lutW = [wd / ws, wu / ws, wn / ws];
      const fu = finish.mat.uniforms;
      fu.uW.value.set(S.lutW[0], S.lutW[1], S.lutW[2]);
      fu.uLutAmt.value = cfg.lut ? 1 : 0;
      finish.caPx = cfg.ca ? CA_PX : 0;
      // halation: the film sees the base exposure (x adapted EV on the GPU); a little stronger when lamps dominate
      const hp = halation.params;
      hp.halation = cfg.hal; hp.exposure = renderer.toneMappingExposure;
      hp.thresh = cfg.halThresh; hp.knee = cfg.halKnee; hp.strength = cfg.halStrength + cfg.halLamps * env.lamps;
      // lens / DOF
      const fp = cfg.forceFP || ctx.rig?.mode === 'fp';
      S.mode = fp ? 'fp' : 'orbit';
      S.nf.set(camera.near, camera.far);
      const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) / (camera.zoom || 1);
      S.fpx = (S.h * 0.5) / tanH;
      const fmm = (SENSOR_H_MM * 0.5) / tanH;           // focal length that gives this FOV on a Super35 gate
      let wantAmt = 0, A = S.aperture, manual = -1;
      if (fp) { wantAmt = 1; A = (fmm / Math.max(0.7, cfg.N)) / 1000; manual = cfg.manualFocus; }
      else if (cfg.tilt) {
        // opt-in "miniature" lens: AUTOFOCUS on the nearest subject under the frame centre (the orbit target is
        // often ground behind the hero object); the aperture scales with the focus distance so the blur depends
        // only on relative depth (a macro lens on a scale model) at any zoom level
        wantAmt = 1;
        manual = cfg.manualFocus;
        let fd = manual > 0 ? manual : dof.last.focus;                 // async readback of the GPU focus state
        if (!(fd > 0.05)) {
          fd = 30; const tgt = ctx.rig?.orbit?.target;
          if (tgt) { _v.subVectors(tgt, camera.position); camera.getWorldDirection(_f); fd = Math.max(0.5, _v.dot(_f)); }
        }
        A = cfg.tiltK * THREE.MathUtils.clamp(fd, 0.5, 40);
      }
      const k = snapping() ? 1 : 1 - Math.exp(-S.dt / 0.45);
      S.dofAmt += (wantAmt - S.dofAmt) * k;
      S.aperture = S.aperture === 0 ? A : S.aperture + (A - S.aperture) * k;
      S.manual = manual;
    },
    beforePrepass() {
      // whole-frame timing only when we are the only FX (other FX may run their own timer queries)
      if (prof && (S.frame & 1) === 0 && (ctx.fx?.list?.length ?? 1) <= 1) prof.begin('frame');
      // runs after post.update(env) set the core grade for this frame: soften the contrast the LUT's print
      // S-curve now provides (two tone curves would stack). The core saturation (env author's 鲜润 restore
      // after AgX) is left untouched: the LUTs keep chroma neutral overall and only shape it by hue / tone.
      if (S.bypass || !cfg.grade) return;
      const g = post.grade.uniforms;
      if (cfg.lut) {
        g.uContrast.value = 1 + (g.uContrast.value - 1) * 0.55;
        if (cfg.satSoftOld) g.uSat.value = 1 + (g.uSat.value - 1) * 0.6;   // pre-fix behaviour, A/B only
      }
      g.uVignette.value *= 0.9;
    },
    afterFrame() {
      if (prof) { if (prof.cur && prof.cur.name === 'frame') prof.end(); prof.poll(); }
      // live numbers for tools/shot.mjs (it prints report.modules): plain values, refreshed a few times a second
      if (S.frame % 8 === 0 && ctx.report?.modules) {
        const st = inst.stats(), o = {};
        for (const key of Object.keys(st)) if (key !== 'cfg') o[key] = st[key];
        ctx.report.modules._fxCamera = o;
      }
    },
    onResize(w, h) { owner.setSize(w, h); halation.setSize(w, h); finish.setSize(w, h); },
    stats() {
      return {
        get ev() { return +ae.last.ev.toFixed(3); },
        get meteredLog2() { return +ae.last.meas.toFixed(3); },
        get exposedLog2() { return +(ae.last.meas + S.baseEV).toFixed(3); },
        get key() { return +S.key.toFixed(3); },
        get duskExt() { return +S.duskWX.toFixed(3); },
        get compUp() { return +S.compUp.toFixed(3); },
        get bias() { return +S.bias.toFixed(3); },
        get baseExposure() { return +renderer.toneMappingExposure.toFixed(3); },
        get mode() { return S.mode; },
        get dof() { return +S.dofAmt.toFixed(3); },
        get focus() { return +dof.last.focus.toFixed(3); },
        get focusTarget() { return +dof.last.target.toFixed(3); },
        get aperture() { return +S.aperture.toFixed(4); },
        get lut() { return S.lutW.map((x) => +x.toFixed(3)); },
        get bypass() { return S.bypass; },
        get gpuMs() { return prof ? prof.summary() : undefined; },
        cfg,
      };
    },
    dispose() { ae.dispose(); dof.dispose(); halation.dispose(); finish.dispose(); blit.dispose(); luts.forEach((t) => t.dispose()); },
  };
  return inst;
}
