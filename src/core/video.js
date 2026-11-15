// =============================================================================
//  视频 — offline, frame-exact film renderer (round 4). OPTIONAL: the tour modes (环视 / 漫游 / 运镜) stay the default
//  experience; nothing here runs until 「视频」 is clicked (the job code is imported on first use).
// =============================================================================
//  Renders the authored 运镜 shots (ctx.cinecam) — one shot or the whole sequence, optionally a time range — at
//  1080p / 1440p / 4K, 24, 30 or 60 fps, with
//    「实时高质量」 every output frame = N sub-frames of the full real-time pipeline (all FX) spread across a 180°
//                  shutter, averaged in linear light: true motion blur + supersampling;
//    「路径追踪」    every frame path-traced by the photo mode (fx/photomode) to a sample count, with K time samples
//                  across the shutter (motion blur) and the AOV denoiser.
//  The clock is the frame index (ctx.renderFrame(dt) with exact steps), never real time. Encoded in the browser
//  (WebCodecs H.264 -> MP4, else VP9 -> WebM; muxers written here), fallback PNG sequence in a store-only ZIP.
//  Files: video/job.js (frame loop), plan.js (timeline), gpu.js (accumulation / resolve), pt.js (path tracing),
//  encode.js + mp4.js + webm.js + zip.js (encoding), live.js (save / restore the live state), ui.js (panel).
//
//  API (ctx.video):
//    open() / close()               the panel
//    render(opts) -> Promise<result> one render (rejects with { cancelled: true } on cancel). opts (all optional):
//      target 'all' | shot id ('establish', 'corridor', ... see core/cinecam/shots.js), from / to (s on that timeline),
//      res '1080p' | '1440p' | '4k', fps 24 | 30 | 60, preset 'rt' | 'pt', sub (rt sub-frames, 16), spp (pt samples, 32),
//      tsamples (pt time samples, 4), denoise (pt, true), letterbox (2.39:1 bars, true), handheld (true),
//      fade (1 s from / to black at the range ends, true), format 'mp4' | 'webm' | 'png', shutter (deg, 180),
//      preroll (warm-up frames after every cut, 12), audio (true: use the sound hook below), audioTest (test tone)
//      result: { blob, name, ext, mime, codec, frames, bytes, seconds (wall), duration (s), width, height, band, fps,
//                audio, plan: { segments, ... }, timings }
//    cancel()  busy  progress (last progress object)  lastResult  lastError  url (object URL of lastResult)
//    probe(res, fps) -> encoder support { mp4, webm, png, aac, opus }
//
//  SOUND HOOK (for the sound feature, r4_sound): if ctx.sound.renderOffline is a function, a finished render calls
//    await ctx.sound.renderOffline({ duration, sampleRate: 48000, channels: 2, fps, from, to, target, segments })
//  and expects an AudioBuffer (or { sampleRate, numberOfChannels, length, getChannelData(c) }) of `duration`
//  seconds, aligned to output time 0. segments = [{ start, end (output s), shotId, title, shotFrom (s into the shot),
//  timeOfDay (h), rain (0..1), transition: { type: 'cut' | 'dissolve', duration } }] — render it deterministically
//  (e.g. an OfflineAudioContext), not from the live AudioContext. It is muxed as AAC (MP4) / Opus (WebM) or added
//  to the ZIP as a WAV. Without the hook the file is silent. render({ audioTest: true }) uses a built-in test tone
//  (440 Hz bed + an 880 Hz pip at every shot start) to check the audio path and sync.
//
//  Keys while rendering: everything is swallowed (the scene must not change); Esc asks to cancel, Esc again cancels.

export function createVideo(ctx) {
  let uiP = null, jobP = null, cancelFlag = false;
  const loadJob = () => (jobP ||= import('./video/job.js'));
  const loadUI = () => (uiP ||= import('./video/ui.js').then((m) => m.createVideoUI(ctx, api)));

  function testTone(plan) {
    const sr = 48000, n = Math.max(1, Math.round(plan.duration * sr));
    const buf = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: sr });
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    const pips = plan.segments.map((s) => s.start);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      let v = 0.08 * Math.sin(2 * Math.PI * 440 * t);
      for (const p of pips) { const d = t - p; if (d >= 0 && d < 0.12) v += 0.35 * Math.sin(2 * Math.PI * 880 * d) * (1 - d / 0.12); }
      L[i] = v; R[i] = v * 0.9;
    }
    return buf;
  }
  async function audioFor(plan, o) {
    if (o.audioTest) return testTone(plan);
    const S = ctx.sound;
    if (!S || typeof S.renderOffline !== 'function') return null;
    return S.renderOffline({ duration: plan.duration, sampleRate: 48000, channels: 2, fps: plan.fps, from: plan.from, to: plan.to, target: plan.target, segments: plan.segments });
  }

  // keyboard: swallow everything while a render runs (capture phase: before the rig / 运镜 / day-night keys)
  let escArmed = 0;
  addEventListener('keydown', (e) => {
    if (!api.busy) return;
    e.stopImmediatePropagation(); e.preventDefault();
    if (e.code === 'Escape' && !e.repeat) {
      const now = performance.now();
      if (now - escArmed < 2500) api.cancel(); else { escArmed = now; api.ui?.armCancel(); }
    }
  }, true);
  addEventListener('keyup', (e) => { if (api.busy) { e.stopImmediatePropagation(); } }, true);
  addEventListener('beforeunload', (e) => { if (api.busy) { e.preventDefault(); e.returnValue = ''; } });

  const api = {
    busy: false, progress: null, lastResult: null, lastError: null, url: null, ui: null,
    async open() { const u = await loadUI(); api.ui = u; u.open(); },
    close() { api.ui?.close(); },
    async probe(res = '1080p', fps = 24, letterbox = true) {
      const J = await loadJob(); const E = await import('./video/encode.js');
      const { W, H } = J.outputSize(J.normalize({ res, fps, letterbox }));
      return E.probeFormats(W, H, fps);
    },
    async render(opts = {}, xhooks = null) {   // xhooks: extra job hooks (r7 film checkpoint: ckFrame / ckTail / ckTailIn / ckPlan, onProgress)
      if (api.busy) throw new Error('视频正在渲染');
      if (!ctx.cinecam) throw new Error('运镜不可用');
      if (ctx.fx?.get?.('photomode')?.session?.active) ctx.fx.get('photomode').exit();
      const J = await loadJob();
      if (!api.ui && !ctx.isShot) { try { api.ui = await loadUI(); } catch (e) { console.warn('[video] ui', e); } }
      api.busy = true; cancelFlag = false; api.lastError = null; api.progress = null;
      api.ui?.setBusy(true);
      try {
        const res = await J.runJob(ctx, opts, {
          ...(xhooks || {}),
          onProgress: (p) => { api.progress = p; api.ui?.onProgress(p); try { xhooks?.onProgress?.(p); } catch { /* driver hook */ } },
          isCancelled: () => cancelFlag || !!xhooks?.isCancelled?.(),
          audio: (plan) => audioFor(plan, opts),
        });
        if (api.url) URL.revokeObjectURL(api.url);
        api.url = res.blob ? URL.createObjectURL(res.blob) : null;
        api.lastResult = res;
        return res;
      } catch (e) {
        api.lastError = e;
        if (!e?.cancelled) console.error('[video] render failed', e);
        // r6: the frames rendered before the failure (job.js e.partial) stay downloadable; the resume point is kept
        // across a page reload (a lost WebGL context needs one) so the panel can continue from there
        if (e?.partial?.blob) {
          if (api.url) URL.revokeObjectURL(api.url);
          api.url = URL.createObjectURL(e.partial.blob);
          api.lastResult = e.partial;
          try {
            const p = e.partial.opts || {};
            localStorage.setItem('tingyu.video.resume', JSON.stringify({ at: Date.now(), from: e.partial.resumeAt, to: p.to ?? null, target: p.target, preset: p.preset, res: p.res, fps: p.fps, spp: p.spp, sub: p.sub, frames: e.partial.frames, error: e.partial.error }));
          } catch { /* storage blocked */ }
        }
        throw e;
      } finally {
        api.busy = false;
        api.ui?.setBusy(false);
      }
    },
    cancel() { if (api.busy) cancelFlag = true; },
  };

  const b = document.getElementById('bVideo');
  if (b && !ctx.isShot) b.onclick = (e) => { e.stopPropagation(); b.blur(); if (api.ui?.isOpen) api.close(); else api.open(); };
  return api;
}
