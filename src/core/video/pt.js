// =============================================================================
//  video/pt.js — 「路径追踪」 preset of the 视频 mode (r4, temporal stability r6): the photo mode's path tracer
//  (fx/photomode, three-gpu-pathtracer) driven frame by frame through a HEADLESS PhotoSession (no overlay, no
//  real-time suspension).
// =============================================================================
//  Per shot (beginShot, after the real-time cut + pre-roll): the session flattens the live scene into its BVH
//  (cached when unchanged), snapshots sky / lights / fog for the shot's time of day and uploads it. Animated
//  geometry (rain, ripples, koi, swaying lanterns, flames) is therefore frozen at the shot's first frame in this
//  preset — the camera, lens, exposure and motion blur are per frame.
//  r6 EXPOSURE PLAN (was: a per-frame match of the noisy frame, smoothed 0.6 s -> visible pumping): right after the
//  build, every pose of the shot (the diet poses, one per 0.5 s) is METERED once — the real-time reference grid of
//  that pose vs. a high-sample trace at 640 px (o.meterSpp, default 96 spp ~ 6 full-res spp per pose); glow sheets
//  (dusk / night window paper) are metered OFF at every pose and then lit once per shot at the median scale. The
//  per-pose ratios are cleaned (median of 3, then a [1 2 1] smooth in log2) and interpolated over the shot's time:
//  the exposure follows real lighting changes (garden -> hall) and nothing else.
//  Per output frame (frame):
//    1. job.js has stepped the real-time engine to mid-shutter (clock, eye adaptation, lens / focus of the shot);
//    2. lens = the live camera-FX DOF (session._setLens), exposure = the live AE offset (camEV, the engine's own
//       smooth eye adaptation) x the shot's exposure plan;
//    3. pt.reset(), then spp samples, EACH WHOLE SAMPLE at its own time across the shutter (r6: o.tsamples 0 = one
//       time per sample, was 4 buckets = 4 stroboscopic copies): motion blur inside one accumulation; the first
//       frame of a shot carries o.seedFrames x spp samples (history seed);
//    4. r6 TEMPORAL ACCUMULATION (video/ptaccum.js): the frame's mean is blended into the history reprojected from
//       the previous frame (depth + mid-shutter cameras, depth-validated, neighbourhood-clipped), up to o.maxN frames;
//       the denoiser then filters the accumulated mean with the variance of the accumulated samples;
//    5. session._display(true): (accumulated, denoised) -> bloom -> grade -> AgX -> camera film finish on the canvas,
//       which job.js grabs like a real-time sub-frame (grain + letterbox are added in the resolve).
import * as THREE from 'three';
import { yieldTask } from './job.js';
import { PTAccum } from './ptaccum.js';

const median3 = (a, b, c) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

export function createPT(ctx, gpu, o, { W, bandH, status }) {
  const pmFx = ctx.fx?.get?.('photomode');
  if (!pmFx) throw new Error('路径追踪需要照片模式（fx photomode）');
  const camFX = ctx.fx?.get?.('camera') || null;
  let S = null, shotFrame = 0, logComp = 0, acc = null, xplan = null, waterT = null, shotT0 = null;   // r7 s3: + waterT (W1d); shotT0: film checkpoint
  const st = { shots: 0, frames: 0, samples: 0, buildMs: 0, traceMs: 0, meterMs: 0, comps: [], plans: [], log: [] };
  // r6 options (job.js DEFAULTS): accum (temporal accumulation), maxN (history frames), gamma (clip box),
  // seedFrames (extra samples on a shot's first frame, in frames), meter ('shot' | 'frame' = r4 per-frame match),
  // meterSpp (samples per metering pose at 640 px), tsamples (0 = one shutter time per sample)
  const R = {
    accum: o.accum !== false, maxN: o.maxN ?? 8, gamma: o.gamma ?? 1.5, seedFrames: Math.max(1, o.seedFrames ?? 4),
    meter: o.meter === 'frame' ? 'frame' : 'shot', meterSpp: o.meterSpp ?? 96, dbg: !!o.ptDebug, ffK: o.ffK ?? 0,
    tolRel: o.tolRel ?? 0.05, accGuides: o.accGuides !== false,
  };
  const mid = new THREE.PerspectiveCamera();

  function setCam(cam, s) {
    cam.position.copy(s.position);
    cam.up.set(0, 1, 0);
    cam.lookAt(s.target);
    if (s.roll) cam.rotateZ(s.roll);
    cam.fov = s.fov; cam.aspect = W / bandH;
    cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
  }
  async function waitCompiled(pt, isCancelled) {
    let n = 0;
    while (true) {
      pt.material.onBeforeRender();
      if (!pt.isCompiling) return;
      if (isCancelled?.()) throw Object.assign(new Error('已取消'), { cancelled: true });
      if ((n++ & 7) === 0) status?.('编译光追着色器…');
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  // r6: GPU queue throttle. The tile draws used to be issued as fast as the CPU could (one yield per 60 ms), so the
  // GPU queue could hold seconds of tracing; the next synchronous readback (exposure grids) or a full driver queue then
  // blocked Chrome's GPU main thread for that long — on a loaded GPU long enough for the GPU watchdog / TDR to reset
  // the context ('Web page caused context loss', measured twice in the r6 test runs). Now a fence follows every tile
  // and at most MAX_INFLIGHT tiles are queued (the GPU never idles: the next tile is queued before the oldest ends).
  const gl = ctx.renderer.getContext();
  const fences = [];
  const MAX_INFLIGHT = 2;
  // r6 TILE BUDGET. Every context loss of the r6 test runs was a driver-level GPU reset (Windows System log: nvlddmkm
  // Event 153 at the exact second of each loss), always while tracing: the library default 2 x 2 tiles make one draw
  // 1280 x 536 px at 1440p (~100 ms on a quiet GPU, 300+ ms on average late in the acc1440 opening clip, and a slow
  // tile — dense foliage, contention from other GPU clients — several times that) and a draw the GPU cannot finish /
  // preempt within the 2 s TDR window resets the device. Now the tiles are sized by a pixel budget (o.tilePx per draw)
  // and GROW whenever a measured tile (fence to fence, the queue is never empty while we wait) exceeds o.tileMs, so no
  // single draw comes near the window. The tile layout only changes at a sample boundary (the library reads it once
  // per sample); it does not change the image (every tile of a sample uses the same sample index).
  const TILE_PX = Math.max(20000, o.tilePx ?? 360000), TILE_MS = Math.max(50, o.tileMs ?? 400), TILE_MAX = 48;
  // tl.k: persistent tile-count multiplier of the job (grows with measured slow tiles, never shrinks)
  const tl = { k: 1, count: 0, x: 0, y: 0, w: 1, h: 1, gen: 0, lastDone: 0, n: 0, sum: 0, max: 0, ema: 100, grow: 0, hist: [0, 0, 0, 0, 0] };   // hist: <50 / <100 / <200 / <500 / >=500 ms
  // queue depth: ~QUEUE_MS of tracing in flight (>= 2 tiles), so small tiles (metering at 640 px, a fine layout) keep the
  // GPU fed through the fence-status latency, while the queue never holds more than a fraction of a second of work
  const QUEUE_MS = 250;
  const inflight = () => Math.max(MAX_INFLIGHT, Math.min(8, Math.ceil(QUEUE_MS / Math.max(5, tl.ema))));
  let worstSinceLayout = 0, slowSinceLayout = 0;
  st.tiles = tl;
  /** tile layout for a w x h trace: ceil(px / TILE_PX) x tl.k tiles, near-square */
  function layoutTiles(pt, w, h) {
    const c = Math.max(1, Math.min(TILE_MAX, Math.ceil((w * h / TILE_PX) * tl.k - 1e-6)));
    const x = Math.max(1, Math.min(c, Math.round(Math.sqrt(c * w / h)))), y = Math.max(1, Math.ceil(c / x));
    pt.tiles.set(x, y); tl.count = x * y; tl.x = x; tl.y = y; tl.w = w; tl.h = h; tl.gen++; worstSinceLayout = 0; slowSinceLayout = 0;
  }
  // The poll yields through a MessageChannel task (yieldTask), NOT setTimeout: timers of a background / headless page
  // are clamped to ~1 s, and the r6 test run waited 1.1 s per tile that way (one 640 px metering pose = 434 s).
  // (WebGL only updates a sync object's status between tasks, so every poll must return to the event loop.)
  async function throttle(max = inflight()) {
    while (fences.length > max) {
      const e = fences[0];
      if (gl.isContextLost()) { fences.length = 0; throw new Error('WebGL 上下文丢失'); }
      if (gl.getSyncParameter(e.f, gl.SYNC_STATUS) === gl.SIGNALED) {
        gl.deleteSync(e.f); fences.shift();
        const now = performance.now(), ms = now - Math.max(e.t, tl.lastDone);
        tl.lastDone = now;
        // the first tile of a trace call also carries the texture uploads / first-use work of the tracer (38 s at the
        // first metering draw of a shot) — counted in the stats, never a reason to re-tile
        if (e.tile && !e.warm) {
          tl.n++; tl.sum += ms; tl.max = Math.max(tl.max, ms);
          // a HEAVY REGION (a tile far slower than the typical one — dense foliage close up) re-tiles; a uniformly slow
          // GPU (other clients' work time-sliced in: up to 2.5 s per 'tile' was measured while 5 other pages rendered,
          // VRAM 29.9 / 32 GB) does not — smaller draws would not shorten those waits, only add per-draw overhead
          if (e.gen === tl.gen && ms > Math.max(TILE_MS, 3 * tl.ema)) { worstSinceLayout = Math.max(worstSinceLayout, ms); slowSinceLayout++; }
          tl.hist[ms < 50 ? 0 : ms < 100 ? 1 : ms < 200 ? 2 : ms < 500 ? 3 : 4]++;
          tl.ema += (Math.min(ms, 4 * tl.ema + 50) - tl.ema) * 0.1;
        } else if (e.warm) tl.warmMax = Math.max(tl.warmMax || 0, ms);
        continue;
      }
      await yieldTask();
    }
  }
  /** trace until pt.samples reaches `target` whole samples (tile by tile, at most MAX_INFLIGHT tiles queued) */
  async function traceTo(pt, target, isCancelled) {
    let t = performance.now(), first = true;
    // a fence behind the work queued before the trace (real-time step, readbacks, display): the first tile's GPU time
    // is measured from when that work has finished, not from when the tile was issued
    if (gl.fenceSync) { const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); if (f) fences.push({ f, t: performance.now(), tile: false }); }
    while (pt.samples < target) {
      if (isCancelled?.()) throw Object.assign(new Error('已取消'), { cancelled: true });
      // a slow tile since the last layout -> more, smaller tiles from the next sample on (never fewer within a job)
      // (two slow tiles: a heavy screen region is slow at every sample; one isolated stall is not the tile's cost)
      if (slowSinceLayout >= 2 && tl.count < TILE_MAX && pt.samples === Math.floor(pt.samples)) {
        const before = tl.count, ms = worstSinceLayout;
        tl.k *= Math.min(2.5, Math.max(1.5, ms / Math.max(1, tl.ema)));
        layoutTiles(pt, tl.w, tl.h);
        if (tl.count > before) { tl.grow++; console.log(`[video pt] slow tile ${Math.round(ms)} ms: tiles ${before} -> ${tl.count} (${tl.x} x ${tl.y})`); }
      }
      pt.update();
      if (pt.isCompiling) { await waitCompiled(pt, isCancelled); continue; }
      if (gl.fenceSync) { const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); if (f) fences.push({ f, t: performance.now(), tile: true, gen: tl.gen, warm: first }); first = false; gl.flush(); await throttle(); t = performance.now(); continue; }
      const now = performance.now();
      if (now - t > 60) { await yieldTask(); t = performance.now(); }
    }
  }
  /** wait (without blocking the main thread) until every queued tile has finished: before a synchronous readback */
  const drain = () => throttle(0);
  const mean = (a) => { let t = 0; for (let i = 0; i < a.length; i++) t += a[i]; return t / Math.max(1, a.length); };

  /**
   * exposure plan of a shot: every pose metered once (reference grid vs. a 640 px high-sample trace), cleaned and
   * interpolated over the shot's time. Glow sheets are metered dark and lit once at the median scale.
   */
  async function meterShot(poses, times, isCancelled) {
    const s = S, pt = s.pt, cam = s.cam;
    const t0 = performance.now();
    const full = s.size.clone();
    const mw = Math.min(640, full.x), mh = Math.max(2, Math.round(mw * full.y / full.x));
    const glow = s._meter && !s._meter.done;
    if (glow) s._writeGlow(0);
    s.size = new THREE.Vector2(mw, mh);
    pt.setSize(mw, mh); layoutTiles(pt, mw, mh);
    const lq = [], poseMs = [];
    try {
      for (let j = 0; j < poses.length; j++) {
        const tp = performance.now();
        setCam(cam, poses[j]);
        pt.setCamera(cam);
        let q = 0;
        try {
          s.refGrid = s._referenceGrid(); s.refLum = mean(s.refGrid);
          pt.reset();
          await traceTo(pt, R.meterSpp, isCancelled);
          await drain();
          q = s.refLum > 0 ? s._matchRatio(1) : 0;
        } catch (e) { if (e?.cancelled) throw e; console.warn('[video pt] meter', e); q = 0; }
        lq.push(q > 0 ? Math.log2(THREE.MathUtils.clamp(q, 0.25, 64)) : NaN); poseMs.push(Math.round(performance.now() - tp));
        if (R.dbg) console.log(`[video pt] meter pose ${j + 1}/${poses.length} q ${q.toFixed(3)} ${Math.round(performance.now() - t0)} ms`);
      }
    } finally {
      s.size = full;
      pt.setSize(full.x, full.y); layoutTiles(pt, full.x, full.y);
    }
    // fill undetermined poses from their neighbours, median of 3, then a [1 2 1] smooth (log2)
    const ok = lq.filter(Number.isFinite);
    if (!ok.length) { st.meterMs += performance.now() - t0; return null; }
    const filled = lq.map((v, i) => {
      if (Number.isFinite(v)) return v;
      for (let d = 1; d < lq.length; d++) { if (Number.isFinite(lq[i - d])) return lq[i - d]; if (Number.isFinite(lq[i + d])) return lq[i + d]; }
      return ok[0];
    });
    const n = filled.length;
    const med = filled.map((v, i) => (n < 3 ? v : median3(filled[Math.max(0, i - 1)], v, filled[Math.min(n - 1, i + 1)])));
    const sm = med.map((v, i) => (n < 3 ? v : (med[Math.max(0, i - 1)] + 2 * v + med[Math.min(n - 1, i + 1)]) / 4));
    if (glow) {
      const srt = [...sm].sort((a, b) => a - b), mc = Math.pow(2, srt[srt.length >> 1]);
      s._meter.done = true; s._meter.comp = +mc.toFixed(3); s._meter.compRaw = mc;
      s._setGlow(1 / Math.pow(mc, s.opt.autoEx));
    }
    st.meterMs += performance.now() - t0;
    const plan = { times: times.map((t) => (Number.isFinite(t) ? t : 0)), lc: sm, raw: lq.map((v) => (Number.isFinite(v) ? +v.toFixed(3) : null)) };
    st.plans.push({ times: plan.times.map((t) => +t.toFixed(2)), lc: sm.map((v) => +v.toFixed(3)), raw: plan.raw, ms: Math.round(performance.now() - t0), poseMs, poses: poses.length, glow: glow ? s._meter.comp : null });
    return plan;
  }
  function planAt(p, t) {
    const { times, lc } = p;
    if (times.length !== lc.length) return [...lc].sort((a, b) => a - b)[lc.length >> 1];
    if (lc.length === 1 || t <= times[0]) return lc[0];
    for (let i = 1; i < times.length; i++) {
      if (t <= times[i]) { const a = times[i - 1], b = times[i], u = b > a ? (t - a) / (b - a) : 1; return lc[i - 1] + (lc[i] - lc[i - 1]) * u; }
    }
    return lc[lc.length - 1];
  }

  const api = {
    stats: st, lastPlan: null,
    /** (re)build the traced scene for the current shot (camera at the shot's first pose, env = the shot's);
     *  times: timeline time of every pose (exposure plan).
     *  ex (r7 film checkpoint): { xplan: a saved exposure plan of this shot (restored, never re-metered), shotT0: mid-shutter
     *  time of the shot's first frame (the pond film time counts from it, also when the first traced frame is a later one) } */
    async beginShot(poses = [], times = [], isCancelled = null, ex = null) {
      const t0 = performance.now();
      status?.('构建光追场景…');
      if (S?.active) S.exit();
      if (S) S.videoSrc = S.videoFog = null;
      // the shot's camera poses steer the scene diet (photomode/diet.js): what this shot sees is kept first
      const dietCams = poses.map((p) => { const c = new THREE.PerspectiveCamera(p.fov, W / bandH, 0.05, 4000); setCam(c, p); return c; });
      await pmFx.enter({ headless: true, targetSamples: o.spp, denoise: o.denoise, dietCams });
      S = pmFx.session;
      if (!S || !S.active) throw new Error('路径追踪场景构建被中断');
      if (S.phase === 'error' || S.error) throw new Error('路径追踪失败：' + S.error);
      S.denoise = !!o.denoise; S.videoSrc = S.videoFog = null;
      // r6: decorrelated sampler (ptshader.js 20): every pixel its own rotation of the stratified samples, so a
      // frame's brightness no longer moves with its sample set (o.decor === false: the library's shared sampler)
      const ud = S.pt.material.uniforms.pmDecor; if (ud) ud.value = o.decor === false ? 0 : 1;
      S._exAt = 1e12;                 // never re-match inside session._frame (not used headless anyway)
      shotFrame = 0; xplan = null;
      waterT = null;   // r7 s3 W1d: the pond tile's weather time at the shot's first frame (photomode/water.js)
      shotT0 = Number.isFinite(ex?.shotT0) ? ex.shotT0 : null;
      await waitCompiled(S.pt);
      layoutTiles(S.pt, S.size.x, S.size.y);   // r6 tile budget (the session resets the library's 2 x 2)
      st.shots++; st.buildMs += performance.now() - t0;
      st.diet = S.dietStats || null; st.scene = S.sceneStats ? { vertices: S.sceneStats.vertices, triangles: S.sceneStats.triangles, timings: S.timings } : null;
      st.puddle = S.puddleStats || null;   // r7 film checkpoint: the check reads whether the puddle planes are in a film shot
      if (R.dbg) console.log(`[video pt] shot built in ${Math.round(performance.now() - t0)} ms, ${S.sceneStats?.vertices} V`);
      api.lastPlan = null;
      if (R.meter === 'shot' && S.opt.autoEx > 0 && poses.length) {
        const sv = ex?.xplan, glowNeeded = !!(S._meter && !S._meter.done);
        if (sv && Array.isArray(sv.lc) && sv.lc.length && Array.isArray(sv.times) && (!glowNeeded || sv.glow > 0)) {
          // r7 film checkpoint: the plan was computed once and saved by the driver; a restarted shot gets it back (no re-metering)
          xplan = { times: sv.times.slice(), lc: sv.lc.slice(), raw: sv.raw || null };
          if (glowNeeded) { S._meter.done = true; S._meter.comp = +(+sv.glow).toFixed(3); S._meter.compRaw = +sv.glow; S._setGlow(1 / Math.pow(+sv.glow, S.opt.autoEx)); }
          st.plans.push({ restored: true, times: xplan.times.map((t) => +t.toFixed(2)), lc: xplan.lc.map((v) => +v.toFixed(3)), poses: poses.length, glow: glowNeeded ? S._meter.comp : null });
          api.lastPlan = { restored: true };
        } else {
          status?.('测光…');
          xplan = await meterShot(poses, times, isCancelled);
          if (xplan) api.lastPlan = { times: xplan.times, lc: xplan.lc, raw: xplan.raw, glow: S._meter?.done ? (S._meter.compRaw ?? S._meter.comp) : null, poses: poses.length };
        }
      }
      if (R.accum) { acc = acc || new PTAccum(ctx.renderer); acc.setSize(S.size.x, S.size.y); acc.reset(); }
    },
    async frame(stateAt, T, Sh, { isCancelled, fps }) {
      const s = S, pt = s.pt, cam = s.cam;
      const t0 = performance.now();
      const tm = T + Sh / 2;
      // ---- 2. lens, live exposure offset (and the r4 per-frame reference) at mid-shutter
      const sm = stateAt(tm);
      setCam(cam, sm); setCam(mid, sm);
      try { s._setLens(cam); } catch (e) { console.warn('[video pt] lens', e); }
      // r6: focus distance = the shot's own frame-exact focus (cinecam state), not the live DOF's GPU focus state: that
      // one is read back asynchronously every 6th engine step, so in the film the depth of field moved in 6-frame steps
      // (lagging the pull by ~0.3 s). The aperture stays the live lens' (CPU-smoothed, frame-exact).
      if (sm.focusDist > 0.05 && !ctx.params?.has?.('pmfocus')) cam.focusDistance = sm.focusDist;
      try { if (camFX && !camFX.stats?.().bypass && camFX.cfg?.ae !== false) s.camEV = s._readCamEV(camFX); } catch { /* keep */ }
      if (!xplan) { try { s.refGrid = s._referenceGrid(); s.refLum = mean(s.refGrid); } catch (e) { s.refGrid = null; s.refLum = 0; } }
      pt.setCamera(cam);
      // ---- r4 night glow-sheet metering (only without an exposure plan)
      const M = s._meter;
      if (!xplan && M && !M.done) {
        pt.reset();
        await traceTo(pt, M.spp, isCancelled);
        await drain();
        const q = s._matchRatio(2);
        if (q > 0) { s.exComp = THREE.MathUtils.clamp(q, 0.25, 64); logComp = Math.log2(s.exComp); }
        M.done = true; M.comp = +s.exComp.toFixed(3);
        s._setGlow(1 / Math.pow(s.exComp, s.opt.autoEx));
        shotFrame = Math.max(shotFrame, 1);   // the metered value seeds the smoothing
      }
      // ---- 3. samples across the shutter (the first frame of a shot seeds the history with more)
      const seedN = R.accum && shotFrame === 0 ? R.seedFrames : 1;
      const spp = o.spp * seedN;
      pt.reset();
      const K = o.tsamples > 0 ? Math.max(1, Math.min(o.tsamples * seedN, spp)) : spp;
      // r7 s3 W1d (?pmwaterfilm=1, photomode/water.js PondTile.redraw): the pond's wave + ring tile follows the film time across
      // the shutter (one 1024² array-layer redraw per sub-step, no rebuild / re-upload); 0 = the shot's build-time tile (static)
      const wt = s.opt.water?.film && s._water?.tile?.state ? s._water.tile : null;
      if (wt && !waterT) waterT = { t0: wt.state.time, T0: shotT0 ?? tm };
      for (let k = 0; k < K; k++) {
        const tk = T + ((k + 0.5) / K) * Sh;
        setCam(cam, stateAt(tk));
        if (wt) { try { wt.redraw(waterT.t0 + (tk - waterT.T0)); } catch (e) { console.warn('[video pt] water', e); } }
        pt.setCamera(cam);
        await traceTo(pt, Math.round((spp * (k + 1)) / K), isCancelled);
      }
      await drain();
      const tTrace = performance.now() - t0;
      s.samples = Math.floor(pt.samples);
      if (R.dbg && shotFrame < 3) console.log(`[video pt] frame ${shotFrame} traced ${s.samples} spp in ${Math.round(performance.now() - t0)} ms`);
      const TT = pt._primaryTarget.textures;
      // ---- 4. temporal accumulation + denoiser
      let src = TT[0], moments = null, fog = TT[4], alb = TT[1], nrm = TT[2];
      if (R.accum) {
        const r = acc.accumulate({ color: TT[0], aux: TT[3], fog: TT[4], albedo: TT[1], normal: TT[2] }, mid, { maxN: R.maxN, gamma: R.gamma, seedN, noHistory: shotFrame === 0, spp: o.spp, ffK: R.ffK, tolRel: R.tolRel });
        src = r.color; moments = r.moments; fog = r.fog;
        if (R.accGuides) { alb = r.albedo; nrm = r.normal; }
      }
      if (s.denoise) src = s.denoiser.run({ color: src, albedo: alb, normal: nrm, aux: TT[3], moments }, moments ? o.spp : s.samples);
      s.videoSrc = src; s.videoFog = fog;
      setCam(cam, stateAt(tm));       // haze overlay / lens of the display at mid-shutter (the loop left the last sample's pose)
      // ---- exposure: the shot's plan (r6) or the r4 per-frame match (smoothed)
      let qRaw = 0;
      if (xplan) logComp = planAt(xplan, tm);
      else if (s.opt.autoEx > 0 && s.refLum > 0) {
        const q = s._matchRatio(); qRaw = q;
        if (q > 0) {
          const lq = Math.log2(THREE.MathUtils.clamp(q, 0.25, 64));
          logComp = shotFrame === 0 ? lq : logComp + (lq - logComp) * (1 - Math.exp(-(1 / fps) / 0.6));
        }
      }
      s.exComp = Math.pow(2, logComp || 0);
      s.fogK = THREE.MathUtils.clamp(1 / Math.pow(s.exComp, s.opt.autoEx), 0.25, 1.5);
      st.comps.push(+s.exComp.toFixed(3));
      // ---- 5. display on the canvas -> accumulation (one "sub-frame")
      s._dnAt = -1;
      s._display(true);
      gpu.clear(); gpu.grab(); gpu.add(1);
      if (st.log.length < 2000) {
        // ms: whole pt.frame (trace + accumulation + denoiser + display), tr: lens / exposure inputs + tracing only
        const e = { t: +tm.toFixed(3), comp: +s.exComp.toFixed(4), camEV: +s.camEV.toFixed(4), seed: seedN, focus: +cam.focusDistance.toFixed(3), bokeh: +cam.bokehSize.toFixed(2), ms: Math.round(performance.now() - t0), tr: Math.round(tTrace) };
        if (!xplan) { const g = s._lastGrids; Object.assign(e, { q: +qRaw.toFixed(4), ref: +s.refLum.toFixed(5), pt: g ? +mean(g.pt).toFixed(5) : 0 }); }
        if (R.dbg && s.haze?.rt) { try { Object.assign(e, { haze: s.haze.measure() }); } catch { /* stats only */ } }
        st.log.push(e);
      }
      shotFrame++; st.frames++; st.samples += s.samples; st.traceMs += performance.now() - t0;
    },
    /** free everything the film used: tracer buffers, the BVH (also its CPU cache), the capture caches */
    async dispose() {
      acc?.dispose(); acc = null;
      for (const e of fences) gl.deleteSync(e.f); fences.length = 0;
      if (!S) return;
      S.videoSrc = S.videoFog = null;
      const ud = S.pt?.material?.uniforms?.pmDecor; if (ud) ud.value = 0;   // photos keep the blue-noise sampler
      try { if (S.active) S.exit(); } finally {
        clearTimeout(S._idleTimer);
        S._releaseGPU();
        S.cache = { bvh: null, bvhGeom: null, hash: null };
        try { (await import('../fx/photomode/capture.js')).releaseCaptureCaches(); } catch (e) { console.warn('[video pt] capture caches', e); }
      }
      S = null;
    },
  };
  return api;
}
