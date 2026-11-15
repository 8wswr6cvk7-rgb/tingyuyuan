// =============================================================================
//  audio/offline.js — 声音 (r4): the film sound track. renderOffline renders the garden's sound for a camera path
//  through an OfflineAudioContext with the same engine as the live mix. Deterministic: the same input gives the
//  same samples (seeded events, bank synthesised from fixed seeds, the drip clock modelled from t = 0).
// =============================================================================
//  Inputs (any of):
//    video hook   { duration, sampleRate, channels, fps, from, to, target, segments: [{ start, end, shotId, shotFrom,
//                   timeOfDay, rain, transition: { type, duration } }] }  -> cameras from ctx.cinecam.evaluate (pure)
//    still        { duration, sampleRate, position: [x,y,z], target: [x,y,z], timeOfDay, rain, dryT, seed }
//    path         { duration, sampleRate, start, cameraPath: (t) => { position, target, timeOfDay?, rain? } | [{ t, position, target, timeOfDay?, rain? }] }
//  Dissolves blend the two states (outgoing shot held on its last pose) like the picture; cuts snap the listener.
//  The track fades in / out over min(0.4 s, 10 %) at its ends (no clicks).
import { rng, hashStr, smoothstep, clamp } from './dsp.js';
import { getBank } from './bank.js';
import { createEngine } from './engine.js';
import { sunElevation } from '../env.js';
import { soundVersion } from './version.js';

const STEP = 0.1;    // control rate (s): state, listener, automation
const CHUNK = 2.0;   // OfflineAudioContext suspend interval: events / automation are created chunk by chunk
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
const V = (a) => (Array.isArray(a) ? { x: a[0], y: a[1], z: a[2] } : a && a.isVector3 ? { x: a.x, y: a.y, z: a.z } : a ? { x: a.x, y: a.y, z: a.z } : null);

function envFactors(tod) {
  const e = sunElevation(tod);
  return { day: smoothstep(-5, 8, e), night: 1 - smoothstep(-10, -2, e), dusk: Math.exp(-Math.pow((e - 1.0) / 7, 2)) };
}
function poseOf(position, target) {
  const pos = V(position), tg = V(target) || { x: pos.x, y: pos.y, z: pos.z - 5 };
  let fx = tg.x - pos.x, fy = tg.y - pos.y, fz = tg.z - pos.z; const l = Math.hypot(fx, fy, fz) || 1;
  fx /= l; fy /= l; fz /= l;
  // up: world up orthogonalised to forward
  let ux = -fx * fy, uy = 1 - fy * fy, uz = -fz * fy; const lu = Math.hypot(ux, uy, uz) || 1;
  return { pos, fwd: { x: fx, y: fy, z: fz }, up: { x: ux / lu, y: uy / lu, z: uz / lu } };
}

/** timeline: (t) -> { pose, timeOfDay, rain, blend: null | { pose, timeOfDay, rain, w } }, cuts: [t] */
function makeTimeline(ctx, o) {
  const cuts = [];
  if (Array.isArray(o.segments) && o.segments.length) {
    const cc = ctx.cinecam;
    if (!cc) throw new Error('sound: 运镜 (ctx.cinecam) is not available');
    const segs = o.segments;
    const evalSeg = (s, t) => { const st = cc.evaluate(s.shotId, (s.shotFrom || 0) + (t - s.start), { handheld: false }); return { pose: poseOf(st.position, st.target), timeOfDay: s.timeOfDay ?? 14, rain: s.rain ?? 0.55 }; };
    segs.forEach((s, i) => { if (i > 0 && s.transition?.type !== 'dissolve') cuts.push(s.start); });
    return {
      cuts,
      at(t) {
        let k = 0; for (let i = segs.length - 1; i >= 0; i--) if (t >= segs[i].start - 1e-9) { k = i; break; }
        const s = segs[k], cur = evalSeg(s, t);
        const tr = s.transition;
        if (k > 0 && tr?.type === 'dissolve' && tr.duration > 0 && t - s.start < tr.duration) {
          const p = segs[k - 1], held = evalSeg(p, p.end);
          return { ...cur, blend: { ...held, w: 1 - smooth((t - s.start) / tr.duration) } };
        }
        return cur;
      },
    };
  }
  if (o.cameraPath) {
    const cp = o.cameraPath, t0 = +o.start || 0;
    const sample = typeof cp === 'function' ? cp : (t) => {
      let i = 0; while (i < cp.length - 1 && cp[i + 1].t <= t) i++;
      const a = cp[i], b = cp[Math.min(cp.length - 1, i + 1)], u = b.t > a.t ? clamp((t - a.t) / (b.t - a.t)) : 0;
      const L = (p, q) => { p = V(p); q = V(q); return { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u, z: p.z + (q.z - p.z) * u }; };
      return { position: L(a.position, b.position), target: L(a.target, b.target), timeOfDay: a.timeOfDay, rain: a.rain };
    };
    return { cuts, at(t) { const s = sample(t0 + t); return { pose: poseOf(s.position, s.target), timeOfDay: s.timeOfDay ?? o.timeOfDay ?? ctx.env?.time ?? 14, rain: s.rain ?? o.rain ?? ctx.env?.rainTarget ?? 0.55 }; } };
  }
  const pose = poseOf(o.position || [ctx.camera.position.x, ctx.camera.position.y, ctx.camera.position.z], o.target);
  const tod = o.timeOfDay ?? ctx.env?.time ?? 14, rain = o.rain ?? ctx.env?.rainTarget ?? 0.55;
  return { cuts, at: () => ({ pose, timeOfDay: tod, rain }) };
}

/**
 * Render the sound track. Returns an AudioBuffer (stereo, opts.sampleRate || 48000) of opts.duration seconds.
 * sound: the ctx.sound internals { probe } (scene analysis shared with the live engine).
 */
export async function renderOffline(ctx, probe, o = {}) {
  // r7: o.sndv 7 (the default since 11-05) -> the "field recording" mix (audio/offline7.js); 6 -> this file (r6 sound)
  if (soundVersion(o.sndv) >= 7) { const { renderOffline7 } = await import('./offline7.js'); return renderOffline7(ctx, probe, o); }
  const sr = Math.round(o.sampleRate || 48000), dur = Math.max(0.05, +o.duration || 10);
  const N = Math.max(1, Math.round(dur * sr));
  const B = await getBank(sr);
  const oac = new OfflineAudioContext({ numberOfChannels: 2, length: N, sampleRate: sr });
  const E = createEngine(oac, B, probe, { offline: true, solo: o.solo, levels: o.levels, hrtf: o.hrtf });
  const tl = makeTimeline(ctx, o);
  const key = JSON.stringify({ d: dur, sr, seg: o.segments || null, p: o.position || null, tg: o.target || null, tod: o.timeOfDay ?? null, rain: o.rain ?? null, from: o.from ?? null, to: o.to ?? null, target: o.target ?? null, cp: Array.isArray(o.cameraPath) ? o.cameraPath : null, st: o.start ?? null, dry: o.dryT ?? null });
  const seed = (o.seed ?? hashStr(key)) >>> 0;
  const R = rng(seed);
  const dryT0 = o.dryT ?? 40;   // seconds since the rain stopped, at t = 0 (when the state has no rain)

  // ---- per-time state (pure in t, except the shared analysis cache)
  const gustAt = (t) => { const u = t + 37 + (seed % 101); return 0.5 + 0.5 * Math.sin(u * 0.23) * Math.sin(u * 0.61 + 1.3); };
  function dryAt(t, rain) {
    const dryT = rain < 0.04 ? dryT0 + t : 0;
    const fE = Math.exp(-dryT / 100), fL = Math.exp(-dryT / 300);
    const wet = 0.74 + 0.26 * smoothstep(0, 0.4, rain);
    const speed = (0.35 + 0.65 * rain) * (0.45 + 0.55 * fL) * clamp((wet - 0.45) / 0.3, 0.05, 1);
    return { dryX: 1 - fE, dryY: 1 - fL, speed, wet: clamp((wet - 0.45) / 0.3) * fL };   // wet: leaves still dripping (0..1)
  }
  function single(st, t) {
    const f = envFactors(st.timeOfDay), A = probe.analyze(st.pose.pos), d = probe.drips(st.pose.pos), dr = dryAt(t, st.rain);
    return { ...st.pose, far: 0, ...f, rain: st.rain, gust: gustAt(t), wind: 0.35 * (0.75 + 0.25 * st.rain), A, near: d.near, dripFar: d.far, dripFarPos: d.farPos, dripAlive: 1 - 0.8 * dr.dryX, wet: dr.wet, dr };
  }
  const lerpN = (a, b, w) => a * w + b * (1 - w);
  const lerpP = (a, b, w) => ({ x: lerpN(a.x, b.x, w), y: lerpN(a.y, b.y, w), z: lerpN(a.z, b.z, w) });
  function stateAt(t) {
    const st = tl.at(t), S = single(st, t);
    if (!st.blend) return S;
    const P = single(st.blend, t), w = st.blend.w;   // w: weight of the outgoing (held) state
    const A = {};
    for (const k of Object.keys(S.A)) {
      const a = P.A[k], b = S.A[k];
      if (typeof b === 'number') A[k] = lerpN(a, b, w);
      else if (b && typeof b === 'object') { A[k] = { ...b, w: lerpN(a.w ?? 0, b.w ?? 0, w) }; for (const c of ['x', 'y', 'z', 'd']) if (c in b) A[k][c] = lerpN(a[c], b[c], w); }
      else A[k] = b;
    }
    const dom = w > 0.5 ? P : S;
    return { ...dom, A, day: lerpN(P.day, S.day, w), dusk: lerpN(P.dusk, S.dusk, w), night: lerpN(P.night, S.night, w), rain: lerpN(P.rain, S.rain, w),
      dripFar: lerpN(P.dripFar, S.dripFar, w), dripFarPos: lerpP(P.dripFarPos, S.dripFarPos, w), near: dom.near, blendW: w };
  }

  // ---- schedule
  const S0 = stateAt(0);
  E.start(S0);
  const fin = Math.min(0.4, dur * 0.1), fout = Math.min(0.6, dur * 0.1);
  E.pre.gain.setValueAtTime(0, 0); E.pre.gain.linearRampToValueAtTime(1, fin);
  E.pre.gain.setValueAtTime(1, Math.max(fin, dur - fout)); E.pre.gain.linearRampToValueAtTime(0, dur);
  let tau = 1000 + (seed % 997), near = S0.near, nextNear = 0.5;
  const stats = { drips: 0, steps: 0 };
  const cutSet = tl.cuts.slice().sort((a, b) => a - b);
  const tests = Array.isArray(o.test) ? o.test : [];
  function window(a, b) {
    // automation for (a, b], events for [a, b)
    for (let t = a; t < b - 1e-9; t += STEP) {
      const t1 = Math.min(dur, t + STEP);
      const cut = cutSet.find((c) => c > t && c <= t1);
      if (cut !== undefined) {   // a cut: hold the old mix until the cut, then snap the listener and the bed positions
        const Sb = stateAt(Math.max(0, cut - 1e-3)), Sc = stateAt(cut);
        E.apply(Sb, Math.max(t + 1e-4, cut - 0.03)); E.listener(Sb, Math.max(t + 1e-4, cut - 1e-3));
        E.apply(Sc, cut, 'set'); E.listener(Sc, cut, 'set');
        near = Sc.near; nextNear = cut + 0.5;
      }
      const S = stateAt(t1);
      stats.steps++;
      E.apply(S, t1); E.listener(S, t1);
      const Sw = cut !== undefined ? stateAt(cut) : stateAt(t);
      E.events(t, t1, Sw, R);
      // drips on the modelled drip clock
      const dr = Sw.dr, tau1 = tau + dr.speed * (t1 - t);
      if (t >= nextNear) { near = Sw.near; nextNear = t + 0.5; }
      stats.drips += E.drips(near, tau, tau1, t, dr.speed, dr.dryX, dr.dryY, 1);
      for (const te of tests) if (te.t >= t && te.t < t1) E.trigger(te.kind, te.t, Sw, R);   // o.test: forced voices (checks)
      tau = tau1;
    }
  }
  window(0, Math.min(CHUNK, dur));
  for (let c = CHUNK; c < dur - 1e-6; c += CHUNK) {
    const a = c, b = Math.min(dur, c + CHUNK);
    oac.suspend(a).then(() => { try { window(a, b); } catch (e) { console.error('[sound] offline window', e); } oac.resume(); });
  }
  const t0 = performance.now();
  const buf = await oac.startRendering();
  E.dispose();
  buf._soundStats = { ...stats, events: { ...E.counts }, seed, ms: Math.round(performance.now() - t0), bankMs: B.ms };
  return buf;
}
