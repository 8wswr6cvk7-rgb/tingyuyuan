// =============================================================================
//  video/job.js — one offline 视频 render (r4): plan -> frames -> encoder -> file.
// =============================================================================
//  The real-time loop is suspended (ctx.suspendRealtime) and this job drives the engine itself through
//  ctx.renderFrame(dt) (src/main.js): the clock is the FRAME INDEX — every output frame advances the scene by exactly
//  1 / fps, split over its sub-frames — so env.uTime, weather (rain, drips, splashes), water ripples / koi / leaves,
//  lamp flicker and ignition, wind sway, lantern swing, candle flames and smoke are frame-exact, whatever the GPU speed.
//
//  Per output frame i (timeline time T = from + i / fps, shutter S = angle / 360 / fps):
//    实时高质量 (preset 'rt')  N sub-frames at T + (k + 0.5) / N * S, each a full real-time frame with every FX (TAA's
//      Halton jitter differs per sub-frame: they also supersample), averaged in linear light -> true motion blur + AA.
//      ctx.weather.shutter = S / N, so the N rain streak segments tile the exposure instead of overlapping.
//    路径追踪 (preset 'pt')    one real-time frame at mid-shutter (clock, auto exposure, lens), then the photo-mode path
//      tracer: spp samples split over K time samples across the shutter (motion blur inside one accumulation), AOV
//      denoiser, exposure matched to the real-time frame (smoothed over time). See video/pt.js.
//  Cuts: the new shot's first state is applied as a CUT (time of day, rain, lamps, AE and focus snap) and the engine
//  runs `preroll` frames on it (TAA history, eye adaptation, shadow refresh) before frame output resumes.
//  Dissolves: the outgoing shot's last pose is rendered on for the length of the dissolve FIRST (the scene keeps
//  moving: its rain still falls), stored, then the incoming shot is mixed over it — a true two-shot crossfade.
//  Fades: from / to black at the range ends (opts.fade).
import { makePlan } from './plan.js';
import { createGPU } from './gpu.js';
import { createSink, probeFormats, bitrateFor } from './encode.js';
import { saveLive, restoreLive, setRenderSize } from './live.js';
import { SCOPE } from '../cinecam/path.js';

export const RESOLUTIONS = { '1080p': [1920, 1080], '1440p': [2560, 1440], '4k': [3840, 2160] };
export const DEFAULTS = {
  target: 'all', from: 0, to: null, res: '1080p', fps: 24, preset: 'rt', sub: 16, spp: 32, tsamples: 0, denoise: true,
  // r6 路径追踪 temporal stability (video/pt.js, video/ptaccum.js): tsamples 0 = every sample at its own shutter time;
  // accum = temporal reprojection accumulation over up to maxN frames (first frame of a shot: seedFrames x spp);
  // meter 'shot' = one exposure plan per shot from metered poses ('frame' = the r4 per-frame match)
  accum: true, maxN: 8, gamma: 1.5, seedFrames: 4, meter: 'shot', meterSpp: 96,
  letterbox: true, handheld: true, fade: true, format: 'mp4', shutter: 180, preroll: 12, audio: true,
  // r7 film checkpoint (tools/film/film.mjs): ck = { i0, i1, outFrom, warm, utimeBase, xplans, tailOut } renders a frame window of
  // the film to PNG frames through hooks (see runJob); null = the normal in-page export
  ck: null,
};

const chan = new MessageChannel(); const waiting = [];
chan.port1.onmessage = () => { const f = waiting.shift(); if (f) f(); };
/** yield to the event loop (input, DOM, progress) without the 4 ms setTimeout clamp */
export const yieldTask = () => new Promise((r) => { waiting.push(r); chan.port2.postMessage(0); });
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

async function pngDataURL(buf, W, H) {
  const cv = new OffscreenCanvas(W, H);
  cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf.buffer.slice(0)), W, H), 0, 0);
  const b = await cv.convertToBlob({ type: 'image/png' });
  return new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
}

export class Cancelled extends Error { constructor() { super('已取消'); this.cancelled = true; } }

export function normalize(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  if (!RESOLUTIONS[o.res]) o.res = '1080p';
  o.fps = +o.fps === 60 ? 60 : +o.fps === 30 ? 30 : 24;   // r8_rt60: 60 fps
  o.sub = Math.max(1, Math.min(64, Math.round(+o.sub || 16)));
  o.spp = Math.max(1, Math.min(4096, Math.round(+o.spp || 32)));
  o.tsamples = Math.max(0, Math.min(o.spp, Math.round(+o.tsamples || 0)));   // 0 = one shutter time per sample
  o.accum = o.accum !== false && o.accum !== 0;
  o.maxN = Math.max(1, Math.min(64, +o.maxN || 8));
  o.seedFrames = Math.max(1, Math.min(16, Math.round(+o.seedFrames || 4)));
  o.meter = o.meter === 'frame' ? 'frame' : 'shot';
  o.meterSpp = Math.max(8, Math.min(1024, Math.round(+o.meterSpp || 96)));
  o.shutter = Math.max(0, Math.min(360, +o.shutter || 0));
  o.preroll = Math.max(0, Math.round(+o.preroll || 0));
  o.preset = o.preset === 'pt' ? 'pt' : 'rt';
  return o;
}

export function outputSize(o) {
  const [W, H] = RESOLUTIONS[o.res];
  const bandH = o.letterbox ? Math.min(H, 2 * Math.round(W / SCOPE / 2)) : H;
  return { W, H, bandH };
}

/**
 * run one render. hooks: { onProgress(p), isCancelled(), audio(plan) -> Promise<AudioBuffer | null> }
 * resolves { blob, name, ext, mime, frames, bytes, seconds, codec, audio, opts, timings } or throws Cancelled / Error
 */
export async function runJob(ctx, opts, hooks = {}) {
  const o = normalize(opts);
  const { W, H, bandH } = outputSize(o);
  const plan = makePlan(ctx.cinecam, { target: o.target, from: o.from, to: o.to, fps: o.fps, aspect: W / bandH, handheld: o.handheld, fade: o.fade ? 1.0 : 0 });
  const ck = o.ck && typeof o.ck === 'object' ? o.ck : null;   // r7 film checkpoint: frames leave the page one by one, no encoder
  const caps = ck ? {} : await probeFormats(W, H, o.fps);
  let format = ck ? 'none' : o.format;
  if (format === 'mp4' && !caps.mp4) format = caps.webm ? 'webm' : 'png';
  if (format === 'webm' && !caps.webm) format = caps.mp4 ? 'mp4' : 'png';
  const stamp = (() => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; })();
  const label = plan.target === 'all' ? '全片' : plan.title(plan.target);
  const name = `听雨园_${label}_${o.res}${o.fps}_${o.preset === 'pt' ? '路径追踪' : '实时'}_${stamp}`;
  const cancelled = () => !!hooks.isCancelled?.();
  const S = (o.shutter / 360) / o.fps;               // exposure time per frame (s)
  const N = o.preset === 'pt' ? 1 : o.sub;
  const progress = (p) => { try { hooks.onProgress?.(p); } catch (e) { console.warn('[video] progress', e); } };

  const T0 = performance.now();
  const timings = { setup: 0, frames: 0, preroll: 0, tails: 0, encode: 0, pt: 0 };
  progress({ phase: 'setup', frame: 0, frames: plan.frames, text: '准备中' });
  const live = saveLive(ctx);
  ctx.suspendRealtime(true, []);
  let gpu = null, sink = null, pt = null, tails = null, ok = false;
  const cc = ctx.cinecam, weather = ctx.weather;
  // ---- video scene clock (seconds of scene time advanced through ctx.renderFrame)
  // sceneNow: engine time stepped so far; frameBase: scene time at which the next output frame opens its shutter.
  // The gap between a frame's last sub-frame and the next frame's first one (closed shutter) is part of the first
  // step's dt, so the engine clock advances by exactly 1 / fps per output frame.
  let sceneNow = 0, frameBase = 0, framesDone = 0, lastYield = performance.now(), mistPin = null;
  const step = (target) => { const dt = Math.max(1e-5, target - sceneNow); sceneNow += dt; ctx.renderFrame(dt); };
  try {
    await nextFrame();                               // the suspended rAF loop is idle from here on
    setRenderSize(ctx, W, bandH);
    ctx.rig.mode = 'cine'; ctx.rig.orbit.enabled = false;   // the rig steps aside (inputs are shielded by the UI)
    if (ctx.post?.grain) ctx.post.grain.uniforms.uAmt.value = 0;   // grain is added once per output frame (gpu.js)
    gpu = createGPU(ctx, { W, H, bandH, grain: live.grain ?? 0.018 });
    sink = ck ? null : await createSink({ format, width: W, height: H, fps: o.fps, bitrate: bitrateFor(H, o.fps), name, caps });
    if (o.preset === 'pt') {
      const M = await import('./pt.js');
      pt = M.createPT(ctx, gpu, o, { W, bandH, status: (text) => progress({ phase: 'build', frame: framesDone, frames: plan.frames, text }) });
    }
    const buf = new Uint8Array(W * H * 4);
    const keep = new Set(Array.isArray(o.keep) ? o.keep : []), kept = {};
    timings.setup = performance.now() - T0;

    // ---- one output frame into gpu.accum
    async function accumulate(stateAt, T, rtOnly = false) {   // rtOnly (ck fast-forward): the real-time step alone, no path tracing
      const base = Math.max(frameBase, sceneNow);
      if (pt) {
        // real-time step at mid-shutter: the scene clock, eye adaptation and lens follow the shot
        cc.apply(stateAt(T + S / 2), { cut: false, env: false });
        if (weather) weather.shutter = S;
        step(base + S / 2);
        const t1 = performance.now();
        if (!rtOnly) await pt.frame(stateAt, T, S, { isCancelled: cancelled, fps: o.fps });
        timings.pt += performance.now() - t1;
      } else {
        gpu.clear();
        if (weather) weather.shutter = S > 0 ? S / N : 1 / 2000;
        for (let k = 0; k < N; k++) {
          if (cancelled()) throw new Cancelled();
          const off = ((k + 0.5) / N) * S;
          cc.apply(stateAt(T + off), { cut: false, env: false });
          step(base + off);
          gpu.grab(); gpu.add(1);
          if (performance.now() - lastYield > 40) { await yieldTask(); lastYield = performance.now(); }   // the UI stays responsive
        }
      }
      frameBase = base + 1 / o.fps;
    }
    // ---- a camera cut: snap env / lamps / AE / focus, then warm the temporal FX on the first pose
    // camera poses a path-traced scene must serve: the item over the rendered range (every 0.5 s) or a held pose
    // (r6: .times = the timeline time of every pose, for the shot's exposure plan, video/pt.js)
    const posesOf = (item, held) => {
      if (held) return Object.assign([held], { times: [0] });
      const a = Math.max(item.start, plan.from), b = Math.min(item.end, plan.to), n = Math.max(2, Math.ceil((b - a) / 0.5) + 1);
      const times = Array.from({ length: n }, (_, k) => a + ((b - a) * k) / (n - 1));
      return Object.assign(times.map((t) => plan.state(item, t)), { times });
    };
    async function cut(st, poses = [st], Tcut = null, ex = null) {
      const t1 = performance.now();
      // ck: every (re)start of a shot begins on the same engine clock (wind, ripples, sway are functions of it)
      if (ck && Tcut !== null && Number.isFinite(+ck.utimeBase) && ctx.env?.uniforms?.uTime) ctx.env.uniforms.uTime.value = +ck.utimeBase + Tcut;
      cc.apply(st, { cut: true });
      // ck: weather/mist.js integrates its own clock and drift per engine step from the page load on (real time before the job), so a
      // reloaded page had the mist banks elsewhere (check ticket 11-11: resumed frames +1.5 % mean luma, banks moved). Put both on the
      // film clock here; from the cut on they advance with the film's own steps, the same on every page.
      if (ck && Tcut !== null && Number.isFinite(+ck.utimeBase)) {
        const ms = weather?.hazeObjects?.find?.((x) => x.name === 'mistSlab') || ctx.scene?.getObjectByName?.('mistSlab');
        const mu = ms?.material?.uniforms, e = ctx.env;
        if (mu?.uMistT && mu?.uDrift?.value?.set && e?.windDir) {
          const tM = +ck.utimeBase + Tcut, kM = -0.0022 * tM * (0.6 + e.windStrength * (0.75 + 0.25 * e.rain));
          mu.uMistT.value = tM; mu.uDrift.value.set((e.windDir.x * kM) % 64, (e.windDir.y * kM) % 64);
          mistPin = { t: tM, drift: [+mu.uDrift.value.x.toFixed(5), +mu.uDrift.value.y.toFixed(5)], rain: e.rain };
        }
        // the volumetric pass (fx/volumetric.js) drifts its medium the same way (windOff, integrated per step from the page load on) and
        // the traced frame's air layer marches that medium (photomode/haze.js _air). check2 11-11: with the mist pinned the resumed
        // frame was still +0.9 % (smooth; sky and the far pavilion). Start value and rates are the pass's own.
        const vp = (ctx.post?.composer?.passes || []).find((p) => p && p.windOff && p.mu && p.mu.uWindOff), e2 = ctx.env;
        if (vp && typeof vp.windOff.set === 'function' && e2?.windDir) {
          const tA = +ck.utimeBase + Tcut, sp = 0.25 * (0.6 + e2.windStrength * (0.75 + 0.25 * e2.rain));
          vp.windOff.set((0.37 + e2.windDir.x * sp * 0.055 * tA) % 64, (0.11 + 0.0035 * tA) % 64, (0.73 + e2.windDir.y * sp * 0.055 * tA) % 64);
          mistPin = { ...(mistPin || { t: tA }), air: [+vp.windOff.x.toFixed(5), +vp.windOff.y.toFixed(5), +vp.windOff.z.toFixed(5)] };
        }
      }
      if (weather) weather.shutter = S > 0 ? S / N : 1 / 2000;
      for (let p = 0; p < o.preroll; p++) {
        if (cancelled()) throw new Cancelled();
        cc.apply(st, { cut: false, env: false });
        step(sceneNow + 1 / o.fps);
        if (performance.now() - lastYield > 40) { await yieldTask(); lastYield = performance.now(); }
      }
      frameBase = sceneNow;
      timings.preroll += performance.now() - t1;
      if (pt) { const t2 = performance.now(); await pt.beginShot(poses, poses.times || [], cancelled, ex); timings.pt += performance.now() - t2; }
    }

    let cur = null, tFrames = 0;
    const tStart = performance.now();
    const eta = () => {
      if (framesDone < 1) return null;
      const per = (performance.now() - tStart) / framesDone;
      return Math.max(0, (plan.frames - framesDone) * per / 1000);
    };
    // ck window: [i0, i1) of the film; frames before outFrom are not written (fast-forward, then warmN path-traced warm-up frames)
    const i0 = ck ? Math.max(0, Math.min(plan.frames, Math.round(+ck.i0 || 0))) : 0;
    const i1 = ck ? Math.max(i0, Math.min(plan.frames, Math.round(ck.i1 ?? plan.frames))) : plan.frames;
    const outFrom = ck ? Math.max(i0, Math.round(ck.outFrom ?? i0)) : 0, warmN = ck ? Math.max(0, Math.round(+ck.warm || 0)) : 0;
    let framesOut = 0, iItem0 = 0;
    for (let i = i0; i < i1; i++) {
      if (cancelled()) throw new Cancelled();
      const T = plan.frameTime(i), Tm = T + S / 2;
      const item = plan.itemAt(T);
      if (item !== cur) {
        if (ck && cur) throw new Error('ck: a frame window must stay inside one shot');
        iItem0 = Math.max(0, Math.ceil((item.start - plan.from) * o.fps - 1e-6));   // the shot's own first frame (a window may start later)
        const dz = plan.dissolve(item, Tm);
        if (dz && dz.prev && !ck) {
          // the outgoing shot, held on its last pose, rendered on through the dissolve (stored as RGBA8 tails)
          const t1 = performance.now();
          const endSt = plan.endState(dz.prev);
          if (cur !== dz.prev) await cut(endSt, posesOf(dz.prev, endSt));
          const list = [];
          for (let j = i; j < plan.frames; j++) {
            const Tj = plan.frameTime(j);
            if (plan.itemAt(Tj) !== item || !plan.dissolve(item, Tj + S / 2)) break;
            await accumulate(() => endSt, Tj);
            list.push(gpu.makeTail());
            progress({ phase: 'tail', frame: framesDone, frames: plan.frames, shot: plan.title(dz.prev.shotId), text: `叠化 · ${plan.title(dz.prev.shotId)} → ${plan.title(item.shotId)} · ${list.length}`, eta: eta(), elapsed: (performance.now() - T0) / 1000 });
            await yieldTask();
          }
          tails = { first: i, list };
          timings.tails += performance.now() - t1;
        }
        await cut(plan.state(item, T), posesOf(item), T, ck ? { xplan: ck.xplans?.[item.index] || null, shotT0: Tm } : null);
        if (ck && pt?.lastPlan && !pt.lastPlan.restored) await hooks.ckPlan?.(item.index, pt.lastPlan);   // saved once, restored on every restart
        cur = item;
      }
      const t1 = performance.now();
      const mode = !ck || i >= outFrom ? 'out' : i >= outFrom - warmN ? 'warm' : 'ff';
      await accumulate((tau) => plan.state(item, tau), T, mode === 'ff' && !!pt);
      if (mode !== 'out') {
        // ck: the LAST warm-up frame also leaves the page (hooks.ckSeam): the driver compares it with the frame of the same index
        // that was written before the restart = the size of the seam, measured at every resume for free
        if (ck && mode === 'warm' && i === outFrom - 1 && hooks.ckSeam && !plan.dissolve(item, Tm)) {
          gpu.resolve({ tail: null, tailW: 0, fade: plan.fade(Tm), seed: sceneNow }); await gpu.read(buf);
          await hooks.ckSeam(i, await pngDataURL(buf, W, H), { T: +T.toFixed(5), item: item.index, shot: item.shotId });
        }
        if (mode === 'warm' || (i - i0) % 24 === 0) progress({ phase: mode, frame: i, frames: plan.frames, shot: plan.title(item.shotId), text: `${mode === 'warm' ? '预热' : '快进'} · ${plan.title(item.shotId)} · ${i}`, elapsed: (performance.now() - T0) / 1000 });
        if (performance.now() - lastYield > 40 || mode === 'warm') { await yieldTask(); lastYield = performance.now(); }
        continue;
      }
      const dz = plan.dissolve(item, Tm);
      let tail = null;
      if (ck) {
        if (dz && dz.prev) {   // the outgoing shot's tail frame, rendered by ITS page (tailOut) and read back from disk
          const px = await hooks.ckTailIn?.(item.index, i - iItem0);
          if (!px) throw new Error(`ck: dissolve tail ${item.index}/${i - iItem0} is missing`);
          tail = gpu.loadTail(px);
        }
      } else tail = tails && dz ? tails.list[i - tails.first] || null : null;
      const res = { tail, tailW: dz ? dz.weight : 0, fade: plan.fade(Tm), seed: sceneNow };
      gpu.resolve(res);
      gpu.preview(res);
      const t2 = performance.now();
      await gpu.read(buf);
      if (keep.has(i)) kept[i] = await pngDataURL(buf, W, H);   // debug / verification: exact output frames
      if (sink) await sink.addFrame(buf, i);
      if (ck) {   // the frame leaves the page now; the hook resolves when it is on disk
        const lg = pt ? pt.stats.log[pt.stats.log.length - 1] || null : null;
        await hooks.ckFrame?.(i, await pngDataURL(buf, W, H), { T: +T.toFixed(5), item: item.index, shot: item.shotId, ms: Math.round(performance.now() - t1), sceneNow: +sceneNow.toFixed(5), fade: +res.fade.toFixed(4), tailW: +res.tailW.toFixed(4), pt: lg });
        framesOut++;
      }
      timings.encode += performance.now() - t2;
      if (tail) { gpu.freeTail(tail); if (tails) tails.list[i - tails.first] = null; }
      if (tails && !dz) { for (const t of tails.list) gpu.freeTail(t); tails = null; }
      framesDone++; tFrames += performance.now() - t1;
      progress({ phase: 'frames', frame: framesDone, frames: plan.frames, shot: plan.title(item.shotId), text: `${plan.title(item.shotId)}`, eta: eta(), elapsed: (performance.now() - T0) / 1000 });
      await yieldTask();
    }
    timings.frames = tFrames;
    // ck tailOut: the next shot enters by a dissolve -> this shot renders on, held on its last pose, and hands the tail frames out
    let tailsOut = 0;
    if (ck && ck.tailOut && cur) {
      const nx = plan.items[plan.items.indexOf(cur) + 1];
      if (nx && nx.transition?.type === 'dissolve' && nx.transition.duration > 0 && i1 < plan.frames && plan.itemAt(plan.frameTime(i1)) === nx) {
        const endSt = plan.endState(cur), tb = new Uint8Array(W * bandH * 4);
        for (let j = i1; j < plan.frames; j++) {
          const Tj = plan.frameTime(j);
          if (plan.itemAt(Tj) !== nx || !plan.dissolve(nx, Tj + S / 2)) break;
          if (cancelled()) throw new Cancelled();
          await accumulate(() => endSt, Tj);
          const t = gpu.makeTail(); await gpu.readTail(t, tb); gpu.freeTail(t);
          await hooks.ckTail?.(nx.index, j - i1, await pngDataURL(tb, W, bandH), { T: +Tj.toFixed(5), from: cur.index });
          tailsOut++;
          progress({ phase: 'tail', frame: j, frames: plan.frames, shot: plan.title(cur.shotId), text: `叠化 · ${plan.title(cur.shotId)} → ${plan.title(nx.shotId)} · ${tailsOut}`, elapsed: (performance.now() - T0) / 1000 });
          await yieldTask();
        }
      }
    }

    // ---- sound track (documented hook: ctx.sound.renderOffline, see src/core/video.js)
    let audio = null;
    if (o.audio !== false && typeof hooks.audio === 'function') {
      progress({ phase: 'audio', frame: framesDone, frames: plan.frames, text: '声音' });
      try { audio = await hooks.audio(plan); } catch (e) { console.warn('[video] sound track failed, video only', e); audio = null; }
    }
    progress({ phase: 'mux', frame: framesDone, frames: plan.frames, text: '封装' });
    const t3 = performance.now();
    const out = sink ? await sink.finish(audio) : { ext: 'none', frames: framesOut, ck: { i0, i1, outFrom, warm: warmN, framesOut, tailsOut, mist: mistPin } };
    timings.encode += performance.now() - t3;
    ok = true;
    const seconds = (performance.now() - T0) / 1000;
    return {
      ...out, name: `${name}.${out.ext}`, seconds, duration: plan.duration, width: W, height: H, band: bandH, fps: o.fps, format,
      opts: o, plan: { target: plan.target, from: plan.from, to: plan.to, frames: plan.frames, segments: plan.segments },
      timings: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)])), gpu: { floatAccum: gpu.floatBlend },
      kept, pt: pt ? { ...pt.stats, comps: pt.stats.comps.slice(0, 400) } : null,
    };
  } catch (e) {
    // r6: a failure after some frames (the r6 test runs lost the WebGL context to a driver GPU reset hours into a
    // 路径追踪 render) keeps what was encoded: e.partial = a playable file of the first framesDone frames + the
    // timeline time to resume from (the UI pre-fills it); cancelling still saves nothing
    if (!e?.cancelled && sink && framesDone > 0 && typeof sink.salvage === 'function') {
      try {
        const out = await sink.salvage();
        if (out) {
          const resumeAt = +plan.frameTime(framesDone).toFixed(3);
          e.partial = {
            ...out, partial: true, name: `${name}_前${framesDone}帧.${out.ext}`, frames: framesDone, resumeAt, error: String(e?.message || e),
            seconds: (performance.now() - T0) / 1000, duration: framesDone / o.fps, width: W, height: H, band: bandH, fps: o.fps, format, opts: o,
            timings: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)])), kept: {}, pt: pt ? { ...pt.stats, comps: pt.stats.comps.slice(0, 400) } : null,
          };
        }
      } catch (e2) { console.warn('[video] salvage failed', e2); }
    }
    throw e;
  } finally {
    if (!ok) { try { sink?.abort(); } catch { /* ignore */ } }
    if (tails) { for (const t of tails.list) gpu?.freeTail(t); tails = null; }
    try { await pt?.dispose(); } catch (e) { console.warn('[video] pt dispose', e); }
    try { gpu?.dispose(); } catch (e) { console.warn('[video] gpu dispose', e); }
    try { restoreLive(ctx, live); } catch (e) { console.error('[video] restore failed', e); }
    ctx.suspendRealtime(false);
  }
}
