// =============================================================================
//  audio/dsp.js — 声音 (r4): small deterministic DSP toolkit used to synthesise every sound of the garden in JS
//  (no external assets). Seeded PRNG, RBJ biquads, pink / brown noise, damped modes (resonant impulses; optional
//  glide — r6: no longer used by any water sound), noise bursts, loop-safe grain placement, normalisation,
//  AudioBuffer helpers and a WAV encoder.
// =============================================================================

/** mulberry32 PRNG -> [0, 1). r.range(a, b), r.int(a, b), r.pick(arr), r.gauss(), r.exp(mean) */
export function rng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  const r = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.range = (lo, hi) => lo + (hi - lo) * r();
  r.int = (lo, hi) => Math.floor(lo + (hi - lo + 1) * r());
  r.pick = (arr) => arr[Math.floor(r() * arr.length) % arr.length];
  r.gauss = () => { const u = Math.max(1e-9, r()), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  r.exp = (mean) => -Math.log(1 - r() * 0.999999) * mean;
  return r;
}

/** FNV-1a 32-bit hash of a string */
export function hashStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}

export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const lerp = (a, b, t) => a + (b - a) * t;
export const expLerp = (a, b, t) => a * Math.pow(b / a, clamp(t));

// ------------------------------------------------------------------------------------------- filters
/** RBJ cookbook biquad coefficients. type: lowpass | highpass | bandpass | peak | lowshelf | highshelf */
export function biquad(type, f, Q, sr, gainDB = 0) {
  const w = 2 * Math.PI * Math.min(f, sr * 0.49) / sr, cw = Math.cos(w), sw = Math.sin(w), al = sw / (2 * Q);
  const A = Math.pow(10, gainDB / 40);
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 'highpass': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
    case 'bandpass': b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
    case 'peak': b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; break;
    case 'lowshelf': { const s = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s);
      a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; break; }
    case 'highshelf': { const s = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s);
      a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; break; }
    default: b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;   // lowpass
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
/** run a biquad over x in place (transposed direct form II). `passes` runs it again over the result. */
export function filt(x, c, passes = 1) {
  for (let p = 0; p < passes; p++) {
    let z1 = 0, z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i], y = c.b0 * v + z1;
      z1 = c.b1 * v - c.a1 * y + z2; z2 = c.b2 * v - c.a2 * y; x[i] = y;
    }
  }
  return x;
}
/** run a biquad over x in place, warmed up with the end of the array first (loop-seamless filtering) */
export function filtLoop(x, c) {
  let z1 = 0, z2 = 0;
  const warm = Math.min(x.length, 8192);
  for (let i = x.length - warm; i < x.length; i++) { const v = x[i], y = c.b0 * v + z1; z1 = c.b1 * v - c.a1 * y + z2; z2 = c.b2 * v - c.a2 * y; }
  for (let i = 0; i < x.length; i++) { const v = x[i], y = c.b0 * v + z1; z1 = c.b1 * v - c.a1 * y + z2; z2 = c.b2 * v - c.a2 * y; x[i] = y; }
  return x;
}
/** one-pole low-pass in place */
export function lp1(x, fc, sr) {
  const a = Math.exp(-2 * Math.PI * fc / sr); let y = 0;
  for (let i = 0; i < x.length; i++) { y = x[i] + a * (y - x[i]); x[i] = y; }
  return x;
}

// ------------------------------------------------------------------------------------------- noise
export function white(n, r) { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = r() * 2 - 1; return x; }
/** pink noise (Paul Kellet refined), ~unit-ish level */
export function pink(n, r) {
  const x = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    x[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
  }
  return x;
}
/** brown (red) noise, leaky integrator */
export function brown(n, r) {
  const x = new Float32Array(n); let y = 0;
  for (let i = 0; i < n; i++) { y = (y + 0.02 * (r() * 2 - 1)) / 1.02; x[i] = y * 3.5; }
  return x;
}
/** generate n + f samples with gen(), crossfade the last f into the first f (equal power) -> seamless loop of n */
export function loopify(gen, n, f) {
  const x = gen(n + f), out = x.subarray(0, n);
  for (let i = 0; i < f; i++) { const k = i / f, a = Math.sin(k * Math.PI / 2), b = Math.cos(k * Math.PI / 2); out[i] = out[i] * a + x[n + i] * b; }
  return new Float32Array(out);
}

// ------------------------------------------------------------------------------------------- synthesis
/**
 * Add a sum of exponentially damped modes (a resonant impulse) to out[] starting at sample s0.
 * modes: [{ f (Hz), tau (s), a, glide (frequency multiplier reached after `gt` s, optional), gt, ph }]
 * wrap: true places samples modulo out.length (loop textures). Returns the number of samples written.
 */
export function addModes(out, s0, modes, sr, gain = 1, wrap = false) {
  const n = out.length; let maxLen = 0;
  for (const m of modes) {
    const len = Math.min(Math.ceil(m.tau * 6.9 * sr), sr * 30);
    maxLen = Math.max(maxLen, len);
    const dec = Math.exp(-1 / (m.tau * sr));
    let amp = m.a * gain, ph = m.ph ?? 0;
    const f0 = m.f, g = m.glide ?? 1, gt = m.gt ?? 0.02;
    const att = Math.max(1, Math.round((m.att ?? 0) * sr));
    if (g === 1) {   // fixed frequency: rotating phasor (no Math.sin per sample; long bell partials)
      const w = 2 * Math.PI * f0 / sr, cr = Math.cos(w), sr_ = Math.sin(w);
      let c = Math.cos(ph), s = Math.sin(ph);
      for (let i = 0; i < len; i++) {
        let idx = s0 + i;
        if (idx >= n) { if (!wrap) break; idx %= n; }
        const nc = c * cr - s * sr_; s = s * cr + c * sr_; c = nc;
        if ((i & 4095) === 4095) { const k = 1 / Math.hypot(c, s); c *= k; s *= k; }   // renormalise drift
        out[idx] += (i < att ? amp * (i / att) : amp) * s;
        amp *= dec;
      }
      continue;
    }
    for (let i = 0; i < len; i++) {
      let idx = s0 + i;
      if (idx >= n) { if (!wrap) break; idx %= n; }
      const t = i / sr;
      const f = g === 1 ? f0 : f0 * (1 + (g - 1) * Math.min(1, t / gt));
      ph += 2 * Math.PI * f / sr;
      const a = i < att ? amp * (i / att) : amp;
      out[idx] += a * Math.sin(ph);
      amp *= dec;
    }
  }
  return maxLen;
}
/** add a short noise burst (exp decay `tau`, optional biquad colouring) at s0 */
export function addBurst(out, s0, tau, sr, gain, r, coef = null, wrap = false) {
  const len = Math.max(8, Math.ceil(tau * 6 * sr));
  const b = new Float32Array(len); const dec = Math.exp(-1 / (tau * sr)); let a = gain;
  for (let i = 0; i < len; i++) { b[i] = (r() * 2 - 1) * a; a *= dec; }
  if (coef) filt(b, coef);
  const n = out.length;
  for (let i = 0; i < len; i++) { let idx = s0 + i; if (idx >= n) { if (!wrap) break; idx %= n; } out[idx] += b[i]; }
}
/** frequency-modulated, amplitude-enveloped tone (birds, insects). fAt(u) / ampAt(u), u = 0..1 over dur */
export function addTone(out, s0, dur, sr, fAt, ampAt, harm = [1], opts = {}) {
  const len = Math.ceil(dur * sr), n = out.length;
  let ph = opts.ph ?? 0;
  const vibR = opts.vibRate ?? 0, vibD = opts.vibDepth ?? 0;
  for (let i = 0; i < len; i++) {
    let idx = s0 + i; if (idx >= n) { if (!opts.wrap) break; idx %= n; }
    const u = i / len, t = i / sr;
    const f = fAt(u) + (vibD ? vibD * Math.sin(2 * Math.PI * vibR * t) : 0);
    ph += 2 * Math.PI * f / sr;
    let v = 0;
    for (let h = 0; h < harm.length; h++) if (harm[h]) v += harm[h] * Math.sin(ph * (h + 1));
    out[idx] += v * ampAt(u);
  }
}
/** raised-cosine attack / release envelope helper: returns u -> gain */
export const envAR = (dur, att, rel, shape = 1) => (u) => {
  const t = u * dur;
  const a = att > 0 ? Math.min(1, t / att) : 1, r = rel > 0 ? Math.min(1, (dur - t) / rel) : 1;
  const g = Math.min(a, r);
  return Math.pow(0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, g)), shape);
};

// ------------------------------------------------------------------------------------------- levels
export function peakOf(...chs) { let p = 0; for (const x of chs) for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > p) p = v; } return p; }
export function rmsOf(...chs) { let s = 0, n = 0; for (const x of chs) { for (let i = 0; i < x.length; i++) s += x[i] * x[i]; n += x.length; } return Math.sqrt(s / Math.max(1, n)); }
export function scale(k, ...chs) { for (const x of chs) for (let i = 0; i < x.length; i++) x[i] *= k; }
export function normPeak(target, ...chs) { const p = peakOf(...chs); if (p > 0) scale(target / p, ...chs); return chs; }
export function normRms(target, ...chs) { const r = rmsOf(...chs); if (r > 0) scale(target / r, ...chs); return chs; }
/** soft limiter (tanh knee at `ceil`): rounds off the few extreme grains of a texture (lower crest factor) */
export function softClip(ceil, ...chs) { for (const x of chs) for (let i = 0; i < x.length; i++) x[i] = ceil * Math.tanh(x[i] / ceil); return chs; }
/** impulse responses: scale so that sqrt(sum h^2) per channel (averaged) = target, i.e. the wet gain for noise-like input */
export function normEnergy(target, ...chs) { let e = 0; for (const x of chs) for (let i = 0; i < x.length; i++) e += x[i] * x[i]; e = Math.sqrt(e / chs.length); if (e > 0) scale(target / e, ...chs); return chs; }
/** fade the start / end of a one-shot (avoid clicks) */
export function edgeFade(x, sr, fin = 0.002, fout = 0.01) {
  const a = Math.min(x.length, Math.round(fin * sr)), b = Math.min(x.length, Math.round(fout * sr));
  for (let i = 0; i < a; i++) x[i] *= i / a;
  for (let i = 0; i < b; i++) x[x.length - 1 - i] *= i / b;
  return x;
}
/** trim trailing near-silence of a one-shot */
export function trimTail(x, thr = 1e-4) {
  let e = x.length; while (e > 64 && Math.abs(x[e - 1]) < thr) e--;
  return e < x.length ? x.slice(0, e) : x;
}

// ------------------------------------------------------------------------------------------- buffers
export function toBuffer(sr, ...chs) {
  const len = Math.max(...chs.map((c) => c.length));
  const b = new AudioBuffer({ length: Math.max(1, len), numberOfChannels: chs.length, sampleRate: sr });
  chs.forEach((c, i) => b.copyToChannel(c, i));
  return b;
}
/** 16-bit PCM WAV bytes of an AudioBuffer (or { sampleRate, numberOfChannels, length, getChannelData }) */
export function wavBytes(buf, bits = 16) {
  const ch = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate, bps = bits / 8;
  const data = new DataView(new ArrayBuffer(44 + n * ch * bps));
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); data.setUint32(4, 36 + n * ch * bps, true); wstr(8, 'WAVE'); wstr(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true); data.setUint32(24, sr, true);
  data.setUint32(28, sr * ch * bps, true); data.setUint16(32, ch * bps, true); data.setUint16(34, bits, true);
  wstr(36, 'data'); data.setUint32(40, n * ch * bps, true);
  const C = []; for (let c = 0; c < ch; c++) C.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const v = Math.max(-1, Math.min(1, C[c][i]));
    data.setInt16(o, v < 0 ? v * 32768 : v * 32767, true); o += 2;
  }
  return new Uint8Array(data.buffer);
}
/** yield to the event loop (keeps the page responsive while banks are synthesised) */
export const tick = () => new Promise((res) => setTimeout(res, 0));
