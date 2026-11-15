// =============================================================================
//  audio/offline7.js — 声音 v7 (r7, ?sndv=7): the film sound track of the "field recording" mix. Same inputs and
//  timeline as offline.js (v6, unchanged); differences:
//    - engine7 + bank7 (live textures, stereo pair, space, occlusion), the scene's acoustic space (space.js)
//    - weather: a seeded gust process (gusts every ~6-30 s, rise 1-3 s, decay 3-10 s, slow meander) that reaches each
//      source with a delay along the wind, and a rain swell process (+-2.5 dB over 10-60 s)
//      HOOK (stage 4, film wind): o.wind = (t) => ({ gust 0..1, strength? }) or o.windT0 = the scene clock (env uTime)
//      at the film's first frame: the sound then follows the picture's own wind instead of its seeded gusts
//    - delivery: the film is rendered without the live soft knee, MEASURED (BS.1770-4 integrated, gated) and gained to
//      -23 LUFS (EBU R128; o.lufs), then a 4x-oversampled look-ahead true-peak limiter at -1 dBTP; if the limiter took
//      loudness the gain is re-measured and corrected (max 4 passes). The gain is logged ('[sound] film loudness').
//      o.loudness: 'normalize' (the default for the mix since 11-09: every export lands on -23 whatever its seed),
//      'film' (the 11-05 fixed gain FILM_DB, calibrated on the 145 s 全片; restore: ?sndnorm=0 in the page URL),
//      'gain' (o.gainDb exactly: stems at the gain their mix got), 'raw', 'live'. Solo / levels renders (stems,
//      per-layer analysis) default to 'film' (or 'gain' when o.gainDb is given), so their levels stay comparable.
//  buf._soundStats.loudness = { mode, I (LUFS, measured on the delivered track), Iraw, gainDb, TP (dBTP), limitedMs }.
import { rng, hashStr, smoothstep, clamp } from './dsp.js';
import { getBank7 } from './bank7.js';
import { createEngine7 } from './engine7.js';
import { createSpace } from './space.js';
import { sunElevation } from '../env.js';

const STEP = 0.1, CHUNK = 2.0;
export const FILM_DB = 3.4;      // calibrated (tools: shots/r7/audio, calib pass 3): the 145 s 全片 -> -23.0 LUFS
const TP_CEIL = -1.0;           // dBTP
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
const V = (a) => (Array.isArray(a) ? { x: a[0], y: a[1], z: a[2] } : a ? { x: a.x, y: a.y, z: a.z } : null);

function envFactors(tod) {
  const e = sunElevation(tod);
  return { day: smoothstep(-5, 8, e), night: 1 - smoothstep(-10, -2, e), dusk: Math.exp(-Math.pow((e - 1.0) / 7, 2)) };
}
function poseOf(position, target) {
  const pos = V(position), tg = V(target) || { x: pos.x, y: pos.y, z: pos.z - 5 };
  let fx = tg.x - pos.x, fy = tg.y - pos.y, fz = tg.z - pos.z; const l = Math.hypot(fx, fy, fz) || 1;
  fx /= l; fy /= l; fz /= l;
  let ux = -fx * fy, uy = 1 - fy * fy, uz = -fz * fy; const lu = Math.hypot(ux, uy, uz) || 1;
  return { pos, fwd: { x: fx, y: fy, z: fz }, up: { x: ux / lu, y: uy / lu, z: uz / lu } };
}
function makeTimeline(ctx, o) {   // as offline.js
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
        const s = segs[k], cur = evalSeg(s, t), tr = s.transition;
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

/** seeded weather processes over [-pre, dur]: gust(t) 0..1 and swell(t) (linear gain, +-2 dB) */
export function weatherProcess(seed, dur, pre = 40) {
  const R = rng((seed ^ 0x9e3779b9) >>> 0), HZ = 20, n = Math.ceil((dur + pre + 2) * HZ), g = new Float32Array(n), sw = new Float32Array(n);
  const mean = [0, 1, 2].map(() => ({ p: R.range(35, 110), ph: R() * 6.283, a: R.range(0.05, 0.1) }));
  for (let i = 0; i < n; i++) { const t = i / HZ; let m = 0.28; for (const c of mean) m += c.a * Math.sin(6.283 * t / c.p + c.ph); g[i] = m; }
  let t = R.range(0, 6);
  while (t < dur + pre) {
    const a = R.range(0.25, 0.75) * (R() < 0.15 ? 1.3 : 1), tr = R.range(1, 3), td = R.range(3, 10);
    const i0 = Math.floor(t * HZ), len = Math.ceil((tr * 2 + td * 5) * HZ);
    let pk = 0; const shape = new Float32Array(len);
    for (let k = 0; k < len; k++) { const u = k / HZ; shape[k] = (1 - Math.exp(-u / tr * 1.5)) * Math.exp(-Math.max(0, u - tr) / td) * (0.85 + 0.3 * Math.sin(u * R.range(2, 4))); pk = Math.max(pk, shape[k]); }
    for (let k = 0; k < len && i0 + k < n; k++) g[i0 + k] += a * shape[k] / pk;
    t += R.range(5, 30);
  }
  for (let i = 0; i < n; i++) g[i] = clamp(g[i], 0, 1);
  const sws = [0, 1, 2, 3].map((k) => ({ p: k < 2 ? R.range(10, 25) : R.range(25, 60), ph: R() * 6.283, a: R.range(0.5, 1) }));
  let mx = 0; const tmp = new Float32Array(n);
  for (let i = 0; i < n; i++) { const tt = i / HZ; let v = 0; for (const c of sws) v += c.a * Math.sin(6.283 * tt / c.p + c.ph); tmp[i] = v; mx = Math.max(mx, Math.abs(v)); }
  for (let i = 0; i < n; i++) sw[i] = Math.pow(10, 2.5 / 20 * tmp[i] / mx);
  const at = (arr, tt) => { const x = clamp((tt + pre) * HZ, 0, n - 1.001), k = Math.floor(x), f = x - k; return arr[k] * (1 - f) + arr[k + 1] * f; };
  return { gust: (tt) => at(g, tt), swell: (tt) => at(sw, tt) };
}

// ------------------------------------------------------------------------------------------- loudness (BS.1770-4)
function kCoefs(sr) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / sr); const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416, a0 = 1 + K / Q + K * K;
  const s1 = { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / sr); const d = 1 + K / Q + K * K;
  const s2 = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / d, a2: (1 - K / Q + K * K) / d };
  return [s1, s2];
}
/** integrated loudness (LUFS, gated) of channel arrays at sr */
export function integratedLUFS(chs, sr) {
  const n = chs[0].length, [s1, s2] = kCoefs(sr), P = new Float64Array(n);
  for (const x of chs) {
    let z1 = 0, z2 = 0, w1 = 0, w2 = 0;
    for (let i = 0; i < n; i++) {
      const v = x[i], y = s1.b0 * v + z1; z1 = s1.b1 * v - s1.a1 * y + z2; z2 = s1.b2 * v - s1.a2 * y;
      const y2 = s2.b0 * y + w1; w1 = s2.b1 * y - s2.a1 * y2 + w2; w2 = s2.b2 * y - s2.a2 * y2;
      P[i] += y2 * y2;
    }
  }
  const B = Math.round(0.4 * sr), H = Math.round(0.1 * sr), cs = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + P[i];
  const blocks = [];
  for (let i = 0; i + B <= n; i += H) blocks.push((cs[i + B] - cs[i]) / B);
  const L = (p) => -0.691 + 10 * Math.log10(p + 1e-20);
  const g1 = blocks.filter((p) => L(p) > -70); if (!g1.length) return -70;
  const rel = L(g1.reduce((a, b) => a + b, 0) / g1.length) - 10;
  const g2 = g1.filter((p) => L(p) > rel);
  return L(g2.reduce((a, b) => a + b, 0) / g2.length);
}
/** 4x true-peak estimate of x[i] (windowed-sinc polyphase, 16 taps / phase) */
const TPK = (() => { const taps = 16, ph = 4, h = []; for (let p = 1; p < ph; p++) { const row = new Float32Array(taps); let s = 0; for (let k = 0; k < taps; k++) { const t = k - taps / 2 + 1 - p / ph, w = 0.5 + 0.5 * Math.cos(Math.PI * t / (taps / 2)); row[k] = (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * w; s += row[k]; } for (let k = 0; k < taps; k++) row[k] /= s; h.push(row); } return h; })();
function truePeakAt(x, i) {
  let pk = Math.abs(x[i]);
  for (const row of TPK) { let v = 0; for (let k = 0; k < row.length; k++) { const j = i + k - row.length / 2 + 1; if (j >= 0 && j < x.length) v += row[k] * x[j]; } pk = Math.max(pk, Math.abs(v)); }
  return pk;
}
/** gain + look-ahead true-peak limiter (in place); returns { TP dBTP, limitedMs } */
export function deliver(chs, sr, gainDb, ceilDb = TP_CEIL) {
  const n = chs[0].length, g = 10 ** (gainDb / 20), ceil = 10 ** (ceilDb / 20);
  for (const x of chs) for (let i = 0; i < n; i++) x[i] *= g;
  const req = new Float32Array(n).fill(1);
  let any = 0;
  for (const x of chs) for (let i = 0; i < n; i++) {
    if (Math.abs(x[i]) < ceil * 0.66) continue;
    const tp = truePeakAt(x, i);
    if (tp > ceil) { req[i] = Math.min(req[i], ceil / tp); any++; }
  }
  let limited = 0;
  if (any) {
    const LA = Math.round(0.0015 * sr), rel = Math.exp(-1 / (0.08 * sr)), env = new Float32Array(n).fill(1);
    for (let i = 0; i < n; i++) if (req[i] < 1) for (let k = Math.max(0, i - LA); k <= i; k++) env[k] = Math.min(env[k], 1 - (1 - req[i]) * ((k - (i - LA)) / LA));
    let e = 1;
    for (let i = 0; i < n; i++) { e = env[i] < e ? env[i] : env[i] + (e - env[i]) * rel; if (e < 0.9999) limited++; for (const x of chs) x[i] *= e; }
  }
  let tp = 0; for (const x of chs) for (let i = 0; i < n; i++) if (Math.abs(x[i]) > tp * 0.7) tp = Math.max(tp, truePeakAt(x, i));
  return { TP: +(20 * Math.log10(tp + 1e-12)).toFixed(2), limitedMs: Math.round(limited / sr * 1000) };
}

export async function renderOffline7(ctx, probe, o = {}) {
  const sr = Math.round(o.sampleRate || 48000), dur = Math.max(0.05, +o.duration || 10);
  const N = Math.max(1, Math.round(dur * sr));
  const B = await getBank7(sr);
  const space = (probe._space ||= createSpace(ctx));
  const oac = new OfflineAudioContext({ numberOfChannels: 2, length: N, sampleRate: sr });
  const tl = makeTimeline(ctx, o);
  const key = JSON.stringify({ d: dur, sr, seg: o.segments || null, p: o.position || null, tg: o.target || null, tod: o.timeOfDay ?? null, rain: o.rain ?? null, from: o.from ?? null, to: o.to ?? null, target: o.target ?? null, cp: Array.isArray(o.cameraPath) ? o.cameraPath : null, st: o.start ?? null, dry: o.dryT ?? null });
  const seed = (o.seed ?? hashStr(key)) >>> 0;
  const E = await createEngine7(oac, B, probe, space, { offline: true, solo: o.solo, levels: o.levels, trim: o.trim, debug: o.debug, seed, rawMaster: o.loudness !== 'live' });
  const R = rng(seed);
  const dryT0 = o.dryT ?? 40;
  const W = weatherProcess(seed, dur);
  const wdir = (() => { const w = ctx.env?.windDir; const x = w?.x ?? 0.8, z = w?.y ?? 0.6, l = Math.hypot(x, z) || 1; return { x: x / l, z: z / l }; })();
  const envGust = (u) => 0.5 + 0.5 * Math.sin(u * 0.23) * Math.sin(u * 0.61 + 1.3);   // src/core/env.js (the picture)
  const gustT = typeof o.wind === 'function' ? (t) => clamp(+o.wind(t)?.gust || 0) : Number.isFinite(o.windT0) ? (t) => envGust(o.windT0 + t) : W.gust;
  const VG = 4;   // m/s: a gust front crosses the garden
  function dryAt(t, rain) {
    const dryT = rain < 0.04 ? dryT0 + t : 0;
    const fE = Math.exp(-dryT / 100), fL = Math.exp(-dryT / 300);
    const wet = 0.74 + 0.26 * smoothstep(0, 0.4, rain);
    const speed = (0.35 + 0.65 * rain) * (0.45 + 0.55 * fL) * clamp((wet - 0.45) / 0.3, 0.05, 1);
    return { dryX: 1 - fE, dryY: 1 - fL, speed, wet: clamp((wet - 0.45) / 0.3) * fL };
  }
  function single(st, t) {
    const f = envFactors(st.timeOfDay), A = probe.analyze(st.pose.pos), d = probe.drips(st.pose.pos), dr = dryAt(t, st.rain);
    const P = st.pose.pos;
    const gustAt = (pos) => gustT(t - ((pos.x - P.x) * wdir.x + (pos.z - P.z) * wdir.z) / VG);
    const strength = typeof o.wind === 'function' ? o.wind(t)?.strength : null;
    return { ...st.pose, far: 0, ...f, rain: st.rain, gust: gustT(t), gustAt, swell: W.swell(t), wind: strength ?? 0.35 * (0.75 + 0.25 * st.rain), A, near: d.near, dripFar: d.far, dripFarPos: d.farPos, dripAlive: 1 - 0.8 * dr.dryX, wet: dr.wet, dr };
  }
  const lerpN = (a, b, w) => a * w + b * (1 - w);
  const lerpP = (a, b, w) => ({ x: lerpN(a.x, b.x, w), y: lerpN(a.y, b.y, w), z: lerpN(a.z, b.z, w) });
  function stateAt(t) {
    const st = tl.at(t), S = single(st, t);
    if (!st.blend) return S;
    const P = single(st.blend, t), w = st.blend.w;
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
    for (let t = a; t < b - 1e-9; t += STEP) {
      const t1 = Math.min(dur, t + STEP);
      const cut = cutSet.find((c) => c > t && c <= t1);
      if (cut !== undefined) {
        const Sb = stateAt(Math.max(0, cut - 1e-3)), Sc = stateAt(cut);
        E.apply(Sb, Math.max(t + 1e-4, cut - 0.03));
        E.apply(Sc, cut, 'set');
        near = Sc.near; nextNear = cut + 0.5;
      }
      const S = stateAt(t1);
      stats.steps++;
      E.apply(S, t1);
      const Sw = cut !== undefined ? stateAt(cut) : stateAt(t);
      E.events(t, t1, Sw, R);
      const dr = Sw.dr, tau1 = tau + dr.speed * (t1 - t);
      if (t >= nextNear) { near = Sw.near; nextNear = t + 0.5; }
      stats.drips += E.drips(near, tau, tau1, t, dr.speed, dr.dryX, dr.dryY, 1);
      for (const te of tests) if (te.t >= t && te.t < t1) E.trigger(te.kind, te.t, Sw, R);
      tau = tau1;
    }
  }
  window(0, Math.min(CHUNK, dur));
  for (let c = CHUNK; c < dur - 1e-6; c += CHUNK) {
    const a = c, b = Math.min(dur, c + CHUNK);
    oac.suspend(a).then(() => { try { window(a, b); } catch (e) { console.error('[sound] offline7 window', e); } oac.resume(); });
  }
  const t0 = performance.now();
  const buf = await oac.startRendering();
  E.dispose();
  const chs = [buf.getChannelData(0), buf.getChannelData(1)];
  let loud = null;
  const mode = o.loudness ?? (o.gainDb !== undefined ? 'gain' : o.solo || o.levels ? 'film' : 'normalize');
  if (mode !== 'raw' && mode !== 'live') {
    const I0 = integratedLUFS(chs, sr), target = +(o.lufs ?? -23);
    let gdb = mode === 'normalize' ? target - I0 : mode === 'gain' ? +o.gainDb : FILM_DB, r, I1;
    if (mode === 'normalize') {
      const lim = (g) => Math.min(FILM_DB + 12, Math.max(FILM_DB - 12, g));   // a near-silent render is not pushed up 40 dB
      gdb = lim(gdb);
      let pk = 0; for (const x of chs) for (let i = 0; i < x.length; i++) { const a = x[i] < 0 ? -x[i] : x[i]; if (a > pk) pk = a; }
      // the limiter can only act if a sample reaches 0.66 x the ceiling (deliver): keep a raw copy only then (8 MB / min)
      const raw = pk * 10 ** ((gdb + 6) / 20) >= 0.66 * 10 ** (TP_CEIL / 20) ? chs.map((x) => x.slice()) : null;
      for (let it = 0; it < 4; it++) {
        if (it) chs.forEach((x, c) => x.set(raw[c]));
        r = deliver(chs, sr, gdb); I1 = integratedLUFS(chs, sr);
        if (!raw || it === 3) break;
        if (r.TP > TP_CEIL + 0.05) { gdb -= r.TP - TP_CEIL; continue; }   // never seen: the limiter holds the ceiling
        if (Math.abs(I1 - target) <= 0.05) break;
        gdb = lim(gdb + target - I1);   // the limiter took loudness: more gain, the limiter keeps TP <= ceiling
      }
      console.info(`[sound] film loudness: measured ${I0.toFixed(2)} LUFS, gain ${gdb >= 0 ? '+' : ''}${gdb.toFixed(2)} dB -> ${I1.toFixed(2)} LUFS (target ${target}), TP ${r.TP} dBTP${r.limitedMs ? `, limiter ${r.limitedMs} ms` : ''}`);
    } else { r = deliver(chs, sr, gdb); I1 = integratedLUFS(chs, sr); }
    loud = { mode, I: +I1.toFixed(2), Iraw: +I0.toFixed(2), gainDb: +gdb.toFixed(2), ...(mode === 'normalize' ? { target } : {}), ...r };
  }
  buf._soundStats = { v: 7, ...stats, events: { ...E.counts }, seed, ms: Math.round(performance.now() - t0), bankMs: B.ms, bank7Ms: B.ms7, loudness: loud };
  return buf;
}
