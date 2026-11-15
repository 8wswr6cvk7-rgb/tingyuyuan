// =============================================================================
//  FX: gi — global illumination (indirect light) + local reflection probes
// =============================================================================
//  Irradiance volumes (L1 SH probes, DDGI-style visibility) baked on the GPU at startup (no per-probe readback):
//    * the scene is voxelized (slab rasterisation, 10 cm over the hall, 25 cm over the garden; albedo, signed
//      normal line, translucency, emission). Probes are traced through voxels instead of one cube render per
//      probe: 16 936 probes x 6 cube faces would be ~100 k scene renders, the voxel route bakes in ~1-3 s.
//    * every probe traces 256 rays; hits are shaded with the voxel albedo, voxel-marched sun/moon and lamp
//      shadows, the previous probe solution (3 iterations = multi-bounce) and the room-side window paper glow
//      (hall_joinery renders it as a daylight emitter; the bake uses the same radiance, toward the room only)
//    * four components are kept separate and blended live: upper sky, horizon/ground, sun/moon, lamps
//      -> continuous day/night; the sun component is re-shaded (time-sliced) when the light direction moves
//  Grids: hall 0.5 m (incl. porch / rear passage), corridor+water pavilion / pavilion / half pavilion 1 m,
//  whole garden 2 m. Materials get probe irradiance instead of sky IBL diffuse (see gi/patch.js):
//  visibility-weighted 8-probe gather in the hall grid, a hardware-filtered volume (8 fetches, dilated
//  invalid probes) elsewhere and for alpha-tested foliage (overdraw).
//  Enclosed rooms get an "interior exposure assist" on the daylight components only (factor up to 6 where the
//  probe sees no sky, ramping to 1 by sky openness 0.25 (fix round), x2 more where the probe sees no sky at all
//  (?gideep, deep-interior assist: rear halves of the rooms; door / porch probes unchanged) — the role of the
//  bounce boards / exposure a DP uses indoors; lamps stay physical. ?gilift=1 shows the raw physical level.
//  Local reflection probes (box-projected, day + lamps components) for hall, study, bedroom and porch.
//  The engine's daylight-portal RectAreaLights (fake fill through the doors) are removed while GI is on:
//  the probes carry that light physically and the removal frees the two LTC samplers GI needs.
//  Fix round: GTAO moved into the materials (indirect terms only; post.js 'material' AO mode), roof side test of the
//  probe gather, cover-based sun shadow rule, puddle-mirror order, porch lift ramp (gi/patch.js, gi/screen.js).
//  Fix round 2: GTAO also occludes the FILL part of the sun's partial (overcast) shadow outdoors (?gifill=k, default
//  1; under cover the shadow is complete, so interiors keep indirect-only AO); sky-IBL irradiance fetched by
//  material code after the light loop (leaf back translucency) goes through the probes + AO (?giback=0 stock);
//  translucent sheets (window paper, gauze, lantern silk) read an atlas copy without the deep-interior assist
//  (?gisheet=0 to disable) — gi/patch.js header.
//  Fix 3: (a) the interior exposure assist (lift / deep) applies only to probes inside the hall's walled interior
//  (gi/config.js cfg.indoor; ?giindoor=0 old rule): the rear yard under the eave, the porch, pavilions, corridor and the
//  garden (rock cavities lit by lifted garden probes) are physical; (b) GI cover map = rain-occlusion height map
//  without rocks (gi/cover.js; ?gicover=0): rocks are never covered by their own overhangs; (c) the hall-grid gather's
//  wrap weight uses the unbiased surface point (DDGI; ?giwrap=0): no probe dots on walls next to a probe plane;
//  (d) optional micro-shadow of the true sun from the GTAO cone in the open (?gimicro=1, default off).
//  Round 5: (a) the bake never blocks the main thread (programs compiled in parallel before first use, asynchronous GPU
//  fences, ~25 ms CPU slices; no readback fence — the HALF_FLOAT/Float32Array readPixels GL error is gone); (b) the
//  engine's daylight portals whose light falls outside the lifted rooms (porch gable-end pair, rear door) are baked into
//  the probes (?giportal=k); the rear passage left the indoor mask; (c) GTAO on the fog in-scatter of matched
//  fragments (stock parity: black crevices / near shadows; ?gifogao=k); (d) soft cover rule with a height-dependent
//  penumbra on a cover map without thin members (gi/cover.js; ?gicovsoft=0, ?gicovopen=r).
//  Inert unless enabled (?fx=gi / ?fx=all). Debug: ?gidebug=1 irradiance, 2 indirect diffuse, 3 sky openness,
//  4 indirect specular, 5 local reflection probe, 6 AO, 7 cover, 8 screen match, 9 sun-fill AO, 10 micro-shadow;
//  ?gigain=k scales GI.
//  Runtime: __ctx.fx.get('gi')._dbg.
import * as THREE from 'three';
import { makeConfig, layoutVolumes } from './gi/config.js';
import { PassRunner } from './gi/pass.js';
import { voxelize } from './gi/voxel.js';
import { createProbes, MAXL } from './gi/probes.js';
import { makePatch } from './gi/patch.js';
import { createReflections } from './gi/refl.js';
import { createScreenInputs } from './gi/screen.js';
import { createCover } from './gi/cover.js';
import { createWetMeter } from './gi/wetmeter.js';   // r6 fix 1 (I3): rain-invariant AE key (see the file)

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export async function create(ctx, api) {
  const { renderer, scene, params } = ctx;
  const cfg = makeConfig(ctx.layout);
  if (params.get('gisolid') === '0') cfg.solid = [];          // r6 A/B: no solid-volume probe invalidation
  const runner = new PassRunner(renderer, ctx.precompile || null);
  const envTex0 = scene.environment;
  const cubeH = envTex0?.image?.height || 1024;               // PMREM layout height (256 face -> 1024)
  const texW = 3 * Math.max(cubeH / 4, 112), texH = cubeH;
  layoutVolumes(cfg, texW, texH);
  const refl = createReflections(ctx, { texW, texH, cubeSize: cubeH / 4 });
  // layer 1 + R (fix round 2): material atlas combined without the deep-interior assist, read by translucent sheets
  const SHEET_LAYER = 1 + refl.layers;
  const layers = 2 + refl.layers;
  const giRT = new THREE.WebGLArrayRenderTarget(texW, texH, layers, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
  });
  giRT.texture.colorSpace = THREE.NoColorSpace;
  const debug = params.has('gidebug') ? parseFloat(params.get('gidebug')) : 0;
  const gain = params.has('gigain') ? parseFloat(params.get('gigain')) : 1.0;
  // screen inputs (GTAO in the materials, prepass match, cover height); ?giao=0 keeps the stock GTAO beauty multiply
  // fix 3: GI cover map = rain-occlusion height map without rocks (gi/cover.js), built at bake start
  const cover = createCover(ctx, params);
  const scr = createScreenInputs(ctx, api, runner, cover);
  const aoMat = !params.has('giao') || params.get('giao') !== '0';
  if (scr) scr.setAO(aoMat);
  const shared = {
    texW,
    uniforms: {
      giTex: { value: giRT.texture },
      giParams: { value: new THREE.Vector4(0, debug, 0, gain) },
      giScr: { value: scr ? scr.texture : null },
      giScrP: { value: new THREE.Vector4(0, aoMat ? 1.0 : 0.0, 1.0, 1.0) },   // valid, AO strength, spec. occlusion, side test
      // x cover-based sun shadow rule, y (fix 3) wrap weight of the hall-grid gather from the unbiased point (?giwrap)
      // z (r5, art#2) GTAO on the fog in-scatter of matched fragments (?gifogao=k, default 1 = the stock pipeline's
      //   beauty-AO behaviour in crevices: porch black point 28 -> 14 sRGB, near shadows black again)
      giFix: { value: new THREE.Vector4(1, params.get('giwrap') === '0' ? 0 : 1, params.has('gifogao') ? parseFloat(params.get('gifogao')) || 0 : 1, 0) },
      // x sun-fill AO strength (?gifill, 0 = off: fix-round-1 indirect-only AO), y atlas layer of translucent sheets,
      // z late sky-IBL irradiance (leaf back translucency): 0 stock, 1 AO, 2 GI probes + AO (?giback),
      // w (fix 3) micro-shadow strength on the true sun in the open (?gimicro=1; default 0 = off: the AO cone has no
      //   direction, it darkened grazing-lit faces next to a deck / the ground by ~15 % for ~.004 p5 on rock pockets)
      giAOx: { value: new THREE.Vector4(params.has('gifill') ? parseFloat(params.get('gifill')) || 0 : 1.0, params.get('gisheet') === '0' ? 0 : SHEET_LAYER, params.has('giback') ? parseFloat(params.get('giback')) || 0 : 2, params.has('gimicro') ? parseFloat(params.get('gimicro')) || 0 : 0) },
      giScrView: { value: new THREE.Matrix4() },                               // main camera view of the screen inputs
      ...refl.uniforms,
    },
  };
  const patch = makePatch(cfg, shared, refl);
  const patchSheet = makePatch(cfg, shared, refl, true);
  // translucent sheets: hall_joinery's transmitting paper / gauze (per-vertex 'glow' attribute), gauze (bed curtains),
  // lantern paper / silk (registered night emissives), physical transmission. Opaque paper / silk (scrolls, painted
  // screens, tassels) stays with the room it hangs in.
  const SHEET_GAUZE = /gauze|纱/i, SHEET_GLOW = /paper|silk|纸|绢/i;
  let glowMats = null;
  const isSheet = (m) => {
    if (!glowMats) {
      glowMats = new Set();
      scene.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.glow) for (const x of [].concat(o.material)) glowMats.add(x); });
      for (const e of ctx.lights?.emissives || []) if (e.m && SHEET_GLOW.test(e.m.name || '')) glowMats.add(e.m);
    }
    return glowMats.has(m) || (m.transmission || 0) > 0 || SHEET_GAUZE.test(m.name || '');
  };
  const st = { probes: cfg.P, grids: cfg.grids.map((g) => `${g.name}:${g.n.join('x')}@${g.s}`), sunUpdates: 0, errors: [] };
  const wetMeter = createWetMeter(ctx);
  let probes = null, ready = false, lastEnv = null, frame = 0, dbgVox = null;
  let lamps = [];
  const sun = { dir: new THREE.Vector3(0, 1, 0), si: 1, cycle: null, rowsPerFrame: 128 };
  const factors = { sun: new THREE.Vector3(), lamps: 0, gain: 1, lift: params.has('gilift') ? parseFloat(params.get('gilift')) : 6.0 };
  const lastF = { sun: new THREE.Vector3(-1, -1, -1), lamps: -1, env: null, ps: null };
  const yieldFn = () => new Promise((r) => setTimeout(r, 0));
  const post_aoMode = () => api.post?.aoMode ?? 'off';

  function collectLamps() {
    const c = cfg.coarse, out = [];
    const p = new THREE.Vector3();
    for (const r of ctx.lights.lamps) {
      r.light.getWorldPosition(p);
      if (p.x < c.min[0] - 2 || p.x > c.max[0] + 2 || p.z < c.min[2] - 2 || p.z > c.max[2] + 2) continue;
      if (out.length >= MAXL) break;
      out.push({ p: p.clone(), c: r.light.color.clone().multiplyScalar(r.base), cut: r.light.distance || 0, decay: r.light.decay ?? 2, rec: r });
    }
    return out;
  }
  // r5 (art#2, arch#12): the engine's daylight portals whose light falls OUTSIDE the lifted rooms (the two RectAreas
  // at the porch's gable ends, xr +-5.8 zr 3.5, shining along the porch, and the rear-door one lighting the 後廊)
  // are the designed directional fill of those spaces: fx=none's porch
  // facade owes them its bright paper and frame contrast (fx=none with only those two on: porch sd 20.1, all off
  // 11.8). GI removes every portal (LTC sampler budget) and its porch probes saw only ~0.03 irradiance from the
  // porch ends. They are baked into the probes instead: one-sided rectangles seen by the probe rays, radiance
  // base x colour per unit of the full-day upper-sky statistic (scales with the live sky, like the paper glow).
  // Interior portals stay removed (the rooms have the exposure assist). ?giportal=k scales them (0 = off).
  const PORTAL_SKY = [0.52, 0.56, 0.61];            // full-day upper-sky statistic (probes.js PAPER_DAY basis)
  const portalK0 = params.has('giportal') ? parseFloat(params.get('giportal')) || 0 : 1;
  function exteriorPortals(k = portalK0) {
    const out = [];
    if (k <= 0) return out;
    for (const p of ctx.lights.portals || []) {
      const L = p.light;
      L.updateMatrixWorld(true);
      const c = new THREE.Vector3().setFromMatrixPosition(L.matrixWorld);
      const q = new THREE.Quaternion().setFromRotationMatrix(L.matrixWorld);
      // where its light falls (0.6 m in front): inside a lifted room -> skip (the exposure assist lights the rooms;
      // never both); porch / rear passage -> bake
      const tgt = c.clone().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(q), 0.6);
      if (cfg.indoor.some((b) => tgt.x > b.lo[0] && tgt.x < b.hi[0] && tgt.y > b.lo[1] && tgt.y < b.hi[1] && tgt.z > b.lo[2] && tgt.z < b.hi[2])) continue;
      const col = [L.color.r, L.color.g, L.color.b];
      out.push({
        c, n: new THREE.Vector3(0, 0, -1).applyQuaternion(q),      // RectAreaLight emits toward its local -z (lookAt target)
        U: new THREE.Vector3(L.width / 2, 0, 0).applyQuaternion(q), V: new THREE.Vector3(0, L.height / 2, 0).applyQuaternion(q),
        rad: col.map((x, i) => x * p.base * k / PORTAL_SKY[i]),
      });
    }
    st.portals = out.map((o) => ({ c: o.c.toArray().map((v) => +v.toFixed(2)), n: o.n.toArray().map((v) => +v.toFixed(2)), rad: o.rad.map((v) => +v.toFixed(2)) }));
    return out;
  }
  function lampFactor(env) {
    let num = 0, den = 0;
    for (const l of lamps) { const r = l.rec; const k = Math.max(smooth(r.delay, r.delay + 0.35, env.lamps), r.dayI || 0); num += r.base * k; den += r.base; }
    return den > 0 ? num / den : env.lamps;
  }
  function liveFactors(env) {
    const L = env.dirLight;
    factors.sun.set(L.color.r, L.color.g, L.color.b).multiplyScalar(L.intensity);
    factors.lamps = lampFactor(env);
    factors.gain = 1;
  }
  function combine(force) {
    const env = ctx.env;
    liveFactors(env);
    const psTex = probes.psTex;
    if (!force && lastF.env === scene.environment && lastF.ps === psTex && lastF.lamps === factors.lamps && lastF.sun.equals(factors.sun)) return;
    probes.combine(giRT, 0, factors);
    combineSheet(factors);
    lastF.env = scene.environment; lastF.ps = psTex; lastF.lamps = factors.lamps; lastF.sun.copy(factors.sun);
  }
  /** sheet layer: the same atlas with the deep-interior assist off (atlas rows only, ~0.5 M texels) */
  function combineSheet(f) {
    const d = probes.liftDeep.value;
    probes.liftDeep.value = 1;
    try { probes.combine(giRT, SHEET_LAYER, { ...f, atlasOnly: true }); } finally { probes.liftDeep.value = d; }
  }

  // r5 (share-package hang, reqs#5): the bake never blocks the main thread on the GPU any more. The old timing
  // fences were synchronous readRenderTargetPixels (voxel.js read a HALF_FLOAT target into a Float32Array: a GL
  // error each time); every bake program was linked synchronously on first use (cold cache: combine 4.6 s, shade
  // 1.7 s, voxelize swaps up to 66 s behind other compiles). Now: programs are compiled in parallel and polled
  // (runner.prep -> core ctx.precompile), GPU work is awaited with an asynchronous fence (core ctx.gpuIdle) and
  // submitted in ~25 ms CPU slices. Without the r5 core helpers it falls back to plain yields.
  const bk = {
    yield: ctx.yield ? () => ctx.yield() : yieldFn,
    idle: ctx.gpuIdle ? () => ctx.gpuIdle() : yieldFn,
  };
  let tSlice = 0;
  const slice = async () => { if (performance.now() - tSlice > 25) { await bk.idle(); tSlice = performance.now(); } };
  async function bake() {
    const t0 = performance.now();
    // GI supersedes the daylight-portal fill lights (and frees ltc_1 / ltc_2 sampler units)
    let removed = 0;
    for (const p of ctx.lights.portals) if (p.light.parent) { p.light.parent.remove(p.light); removed++; }
    st.portalsRemoved = removed;
    if (params.get('gicover') !== '0') { try { await cover.build(bk.yield); } catch (e) { st.errors.push('cover: ' + e); } }
    st.cover = cover.st;
    const vox = await voxelize(ctx, cfg, runner, bk);
    dbgVox = vox;
    st.voxel = vox.stats;
    probes = createProbes(ctx, cfg, runner, vox.atlas, cover);
    if (params.has('gideep')) probes.liftDeep.value = Math.max(1, parseFloat(params.get('gideep')) || 1);
    if (params.get('giindoor') === '0') probes.indoor.value = 0;
    st.voxAtlas = `${cfg.atlasW}x${cfg.atlasH}`;
    const tp = performance.now();
    st.prep = await probes.prepare(giRT);
    st.prep.ms = Math.round(performance.now() - tp);
    await bk.idle();
    st.probesInitMs = Math.round(performance.now() - t0 - vox.stats.ms);
    // trace
    const t1 = performance.now();
    tSlice = performance.now();
    for (let y = 0; y < cfg.rayH; y += 128) { probes.trace(y, Math.min(cfg.rayH, y + 128)); await slice(); }
    probes.clearPS();
    probes.reduce(16);                                 // visibility moments + sky openness
    await bk.idle();
    st.traceMs = Math.round(performance.now() - t1);
    // reference sky statistics, lamps
    if (!probes.measureRef()) st.errors.push('no scene.environment at bake time');
    lamps = collectLamps();
    st.lamps = lamps.length;
    const env = ctx.env;
    sun.dir.copy(env.lightDir); sun.si = env.dirLight.shadow.intensity;
    // shade + project, 3 iterations (sky: direct + 2 bounces, sun / lamps: 3 bounces)
    const t2 = performance.now();
    probes.setLamps(lamps);
    st.portalsBaked = probes.setPortals(exteriorPortals());
    for (let it = 0; it < 3; it++) {
      tSlice = performance.now();
      for (let y = 0; y < cfg.rayH; y += 64) { probes.shade(y, Math.min(cfg.rayH, y + 64), false, sun.dir, sun.si); await slice(); }
      probes.reduce(15);
      await bk.idle();
      if (it === 0) st.shade0Ms = Math.round(performance.now() - t2);
    }
    st.shadeMs = Math.round(performance.now() - t2);
    if (params.get('gikeep') !== '1') probes.trimForRuntime();   // ?gikeep=1 keeps the bake buffers (_dbg.reshade A/B)
    combine(true);
    shared.uniforms.giParams.value.x = 1;
    ready = true;
    await bk.idle();                                   // timing only (asynchronous fence, never a readback)
    st.bakeMs = Math.round(performance.now() - t0);
    lastEnv = scene.environment;
    console.log('[gi] baked', JSON.stringify(st));
  }

  /** time-sliced re-shade of the sun/moon component when the directional light moved */
  function sunUpdate(env) {
    const L = env.dirLight;
    if (!sun.cycle) {
      const moved = env.lightDir.angleTo(sun.dir) > 0.012 || Math.abs(L.shadow.intensity - sun.si) > 0.04;
      if (!moved || L.intensity < 0.01) return;
      sun.cycle = { dir: env.lightDir.clone(), si: L.shadow.intensity, y: 0 };
    }
    const c = sun.cycle;
    const y1 = Math.min(cfg.rayH, c.y + sun.rowsPerFrame);
    probes.shade(c.y, y1, true, c.dir, c.si);
    c.y = y1;
    if (c.y >= cfg.rayH) {
      const jump = c.dir.angleTo(sun.dir) > 0.2;               // sun <-> moon switch: no blending
      probes.reduce(4, jump ? 1 : 0.65);
      sun.dir.copy(c.dir); sun.si = c.si; sun.cycle = null; st.sunUpdates++;
    }
  }

  return {
    _dbg: {
      cfg, giRT, shared, get probes() { return probes; }, factors, sun, refl, runner, recombine: () => combine(true), get vox() { return dbgVox; }, scr,
      /** A/B: interior exposure assist ramp over probe sky openness (old 0.012..0.13, fix round 0.02..0.25) */
      setLiftRamp(lo, hi) { if (probes) { probes.liftRamp.set(lo, hi); combine(true); } },
      /** A/B: deep-interior assist on probes with sky openness < ramp start (session 3 default 2, 1 = off) */
      setDeep(k) { if (probes) { probes.liftDeep.value = k; combine(true); } },
      /** A/B: true = GTAO in the materials (indirect only), false = stock GTAO multiply over the beauty */
      setAO(on) { if (scr) { scr.setAO(on); shared.uniforms.giScrP.value.y = on ? 1 : 0; } },
      /** A/B (fix round 2): AO strength on the sun's fill part (0 = fix-round-1 indirect-only material AO) */
      setFill(k) { shared.uniforms.giAOx.value.x = k; },
      /** A/B (fix round 2): translucent sheets read the atlas without the deep assist (false = shared atlas) */
      setSheet(on) { shared.uniforms.giAOx.value.y = on ? SHEET_LAYER : 0; },
      /** A/B (fix round 2): late sky-IBL irradiance (leaf back translucency): 0 stock, 1 AO, 2 GI + AO */
      setBack(k) { shared.uniforms.giAOx.value.z = k; },
      /** A/B (fix 3): interior exposure assist only on probes inside the enclosed rooms (false = old openness rule) */
      setIndoor(on) { if (probes) { probes.indoor.value = on ? 1 : 0; combine(true); } },
      /** A/B (fix 3): 1 = GI cover map without rocks, 0 = full rain-occlusion map (materials only; the bake keeps its map) */
      /** A/B (fix 3): micro-shadow strength on the true sun outdoors (0 = off) */
      setMicro(k) { shared.uniforms.giAOx.value.w = k; },
      /** A/B (fix 3): hall-grid gather wrap weight from the unbiased shaded point (DDGI; removes probe dots on walls) */
      setWrapU(on) { shared.uniforms.giFix.value.y = on ? 1 : 0; },
      /** A/B (needs ?gikeep=1): re-run the 3 shade iterations (e.g. after setPortal) */
      reshade() {
        if (!probes || !probes.shadeRT) return 'no bake buffers (load with ?gikeep=1)';
        for (let it = 0; it < 3; it++) { for (let y = 0; y < cfg.rayH; y += 64) probes.shade(y, Math.min(cfg.rayH, y + 64), false, sun.dir, sun.si); probes.reduce(15); }
        combine(true); return 'ok';
      },
      /** A/B (r5, art#2, needs ?gikeep=1): exterior portals baked with strength k (0 = off), re-shaded */
      setPortal(k) { if (!probes) return; probes.setPortals(exteriorPortals(k)); return this.reshade(); },
      /** A/B (r5, art#2): AO strength on the fog in-scatter of matched fragments (0 = off) */
      setFogAO(k) { shared.uniforms.giFix.value.z = k; },
      setCoverRule(k) { if (cover.st.built) cover.uniforms.uGiCovOn.value = k ? 1 : 0; },
      /** A/B (r5, detail#5): soft cover rule (penumbra slope m/m, min / max radius m, on) — on = 0: old per-texel rule */
      setCovSoft(slope = 0.06, rMin = 0.03, rMax = 0.35, on = 1) { cover.uniforms.uGiCovSoft.value.set(slope, rMin, rMax, on ? 1 : 0); },
      cover,
      isSheet: (m) => isSheet(m),
    },
    patchMaterial(m) { if (isSheet(m)) api.chainPatch(m, 'gi3s', patchSheet); else api.chainPatch(m, 'gi3', patch); },
    async afterBuild() {
      try { await bake(); } catch (e) { console.error('[gi] bake failed', e); st.errors.push(String(e.stack || e)); shared.uniforms.giParams.value.x = 0; }
    },
    beforeFrame(dt, env) {
      try { wetMeter.beforeFrame(env); } catch (e) { if (st.errors.length < 5) st.errors.push('wetMeter ' + e); }
      if (!ready) return;
      frame++;
      try {
        if (scene.environment && scene.environment !== lastEnv) { probes.measureCur(); lastEnv = scene.environment; }
        sunUpdate(env);
        combine(false);
        refl.update(env, { frame, giRT, shared, runner, probes, factors });
        if (lastF.forceNext) { lastF.forceNext = false; }
      } catch (e) { if (st.errors.length < 5) { console.error('[gi] frame', e); st.errors.push(String(e.stack || e)); } }
    },
    afterPrepass(renderer) {
      if (!scr) return;
      try { scr.run(renderer); shared.uniforms.giScrP.value.x = 1; shared.uniforms.giScrView.value.copy(ctx.camera.matrixWorldInverse); }
      catch (e) { shared.uniforms.giScrP.value.x = 0; if (st.errors.length < 5) { console.error('[gi] screen', e); st.errors.push(String(e.stack || e)); } }
    },
    afterFrame(dt, env) {
      if (!ready) return;
      try {
        refl.afterFrame(env, {
          frame, giRT, shared, runner, liveFactors, probesRef: () => probes,
          probes_measure: () => { probes.measureCur(); lastEnv = scene.environment; },
          combine: () => combine(true),
          combineLampsOnly: () => { const f = { sun: new THREE.Vector3(), lamps: 1, gain: 1, lift: factors.lift, skyMul: 0 }; probes.combine(giRT, 0, f); combineSheet(f); },
        });
      }
      catch (e) { if (st.errors.length < 5) { console.error('[gi] refl', e); st.errors.push(String(e.stack || e)); } }
    },
    stats() { return { ...st, ready, wetMeter: wetMeter.st, refl: refl.stats(), passes: runner.passes, ao: post_aoMode(), scrFrames: scr ? scr.st.frames : 0, fillAO: shared.uniforms.giAOx.value.x, micro: shared.uniforms.giAOx.value.w, indoorMask: probes ? probes.indoor.value : null, sheetLayer: shared.uniforms.giAOx.value.y, sheets: glowMats ? glowMats.size : 0 }; },
  };
}
