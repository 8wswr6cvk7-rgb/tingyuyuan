// =============================================================================
//  audio/bank7.js — 声音 v7 (r7, ?sndv=7): the sound bank of the "field recording" mix. Extends the v6 bank (bank.js,
//  unchanged buffers are shared, not copied) with:
//    pools     grain pools for the live texture generator (tex.worklet.js): rain on tiles, leaves, bamboo, pond,
//              paving, 芭蕉, the roof heard from beneath, far eave drips, the lap's fold splashes, bamboo knocks.
//              Sorted small -> large drop (size class), each with `norm` = the layer gain that gives RMS 0.1 per
//              channel at rate 1 (same level convention as the v6 beds).
//    drips7    one-shot drip voices, 16 per kind (v6: 6), re-voiced: crisp onset + splash + a low body by surface.
//    beds7     wash / hiss / air with a natural L/R coherence (high below ~300 Hz, low above 2 kHz: a stereo pair in a
//              diffuse field) and a second, longer variant each (de-looping); roomTone (distant town / air, 25-250 Hz
//              plus a faint broadband floor).
//  Everything that is rain or water stays shaped noise (r6 rule: no resonant modes, no pitch glides, bands >= 1.3
//  octaves, 12 dB/oct low skirts on low bodies) — the r6 tonal-event detector must stay at 0.
// =============================================================================
import { getBank } from './bank.js';
import { rng, biquad, filt, filtLoop, pink, brown, loopify, addModes, normRms, edgeFade, trimTail, toBuffer, tick, scale, lp1, addTone, envAR, normPeak } from './dsp.js';

const TAU = Math.PI * 2;

/** one shaped noise burst (as bank.js nbf): raised-cosine attack, exp decay, Butterworth HP / LP, [hpPasses, lpPasses] */
function nbf(g, s0, att, tau, sr, amp, r, hp, lp, passes = 1) {
  const na = Math.max(1, Math.round(att * sr)), len = na + Math.ceil(tau * 6 * sr), b = new Float32Array(len), dec = Math.exp(-1 / (tau * sr));
  let a = amp;
  for (let i = 0; i < len; i++) {
    if (i < na) b[i] = (r() * 2 - 1) * amp * (0.5 - 0.5 * Math.cos(Math.PI * i / na));
    else { b[i] = (r() * 2 - 1) * a; a *= dec; }
  }
  const [ph, pl] = Array.isArray(passes) ? passes : [passes, passes];
  if (hp) filt(b, biquad('highpass', hp, 0.7, sr), ph);
  if (lp) filt(b, biquad('lowpass', Math.min(lp, sr * 0.45), 0.7, sr), pl);
  for (let i = 0; i < len && s0 + i < g.length; i++) g[s0 + i] += b[i];
}
const at = (sr, s) => Math.round(s * sr);
const energy = (g) => { let e = 0; for (let i = 0; i < g.length; i++) e += g[i] * g[i]; return e; };

// ------------------------------------------------------------------------------------------- grain recipes
// s = size class 0 (fine drop) .. 1 (large drop); r = rng. Each returns a mono Float32Array.
const RECIPES = {
  tiles(sr, r, s) {   // 小青瓦: a ceramic crack (lower for larger drops), a body knock of the tile, a little spray
    const g = new Float32Array(Math.ceil(sr * 0.03)), f = 1500 + 1700 * (1 - s) * r.range(0.7, 1.2), a = 0.55 + 0.6 * s;
    nbf(g, 0, 0, r.range(0.0004, 0.001) * (1 + s), sr, a, r, f * 0.85, f * 3.6, [1, 2]);   // wide band: a narrow one rings like a short tone
    nbf(g, 0, 0.0002, r.range(0.0012, 0.003) * (0.7 + 0.6 * s), sr, a * (0.12 + 0.4 * s), r, 220, 1300, [1, 2]);
    nbf(g, at(sr, 0.0003), 0, r.range(0.0002, 0.0005), sr, a * 0.1, r, 5000, 14000);
    return trimTail(g, 1e-5);
  },
  leaves(sr, r, s) {  // small leaves: a soft tick + for larger drops a leaf 'tap'
    const g = new Float32Array(Math.ceil(sr * 0.02)), f = 1100 + 1300 * (1 - s) * r.range(0.7, 1.3), a = 0.5 + 0.6 * s;
    nbf(g, 0, 0, r.range(0.0003, 0.0009) * (1 + 0.8 * s), sr, a, r, f, f * 2.7, 2);
    nbf(g, 0, 0.0003, r.range(0.002, 0.005), sr, a * (0.04 + 0.25 * s), r, 300, 1300, [1, 2]);
    nbf(g, 0, 0, r.range(0.00012, 0.0003), sr, a * 0.14, r, 5000, 15000);
    return trimTail(g, 1e-5);
  },
  bamboo(sr, r, s) {  // stiff narrow bamboo leaves: crisper, smaller ticks + a dry 'shk'
    const g = new Float32Array(Math.ceil(sr * 0.015)), f = 1400 + 1200 * (1 - s) * r.range(0.8, 1.2), a = 0.5 + 0.5 * s;
    nbf(g, 0, 0, r.range(0.00025, 0.0007), sr, a, r, f, f * 2.5, 2);
    nbf(g, 0, 0.0004, r.range(0.0015, 0.0035), sr, a * 0.12, r, 1800, 5500);
    return trimTail(g, 1e-5);
  },
  pond(sr, r, s) {    // rain on open water: soft patter, a dull low body for the larger drops, a faint fizz
    const g = new Float32Array(Math.ceil(sr * 0.06)), f = 900 + 900 * (1 - s) * r.range(0.8, 1.25), a = 0.5 + 0.6 * s;
    nbf(g, 0, 0, r.range(0.0006, 0.0022) * (1 + 0.6 * s), sr, a, r, f, f * r.range(2.8, 3.6), 2);
    if (s > 0.35) nbf(g, 0, 0.001, r.range(0.004, 0.009) * (0.6 + s), sr, a * 0.22 * (s - 0.2), r, 150, 750, [1, 2]);
    nbf(g, 0, 0, r.range(0.0001, 0.00025), sr, a * 0.12, r, 5000, 15000);
    return trimTail(g, 1e-5);
  },
  paving(sr, r, s) {  // wet stone paving: a splat, a body, sometimes a small puddle splash
    const g = new Float32Array(Math.ceil(sr * 0.06)), a = 0.5 + 0.6 * s;
    nbf(g, 0, 0, r.range(0.0006, 0.0014) * (1 + 0.6 * s), sr, a, r, 1000, r.range(3800, 6000), 2);
    nbf(g, 0, 0, r.range(0.0001, 0.00025), sr, a * 0.12, r, 5000, 15000);
    nbf(g, 0, 0.0002, r.range(0.001, 0.003), sr, a * (0.2 + 0.3 * s), r, 280, 1600, [1, 2]);
    if (r() < 0.08 + 0.12 * s) nbf(g, at(sr, 0.0008), 0.0008, r.range(0.004, 0.009), sr, a * 0.35, r, 550, 2800, 2);
    return trimTail(g, 1e-5);
  },
  roofUnder(sr, r, s) {   // the roof heard from inside: dull thuds through tiles and boards (noise, no modes)
    const g = new Float32Array(Math.ceil(sr * 0.08)), a = 0.5 + 0.6 * s;
    nbf(g, 0, 0.0005, r.range(0.003, 0.009) * (0.7 + 0.6 * s), sr, a, r, 90, r.range(450, 750), [1, 2]);
    nbf(g, 0, 0, r.range(0.0008, 0.002), sr, a * 0.25, r, 500, 1600, 2);
    return trimTail(g, 1e-5);
  },
  banana(sr, r, s) {  // rain on a 芭蕉 leaf: a low thump of the big leaf + a papery slap
    const g = new Float32Array(Math.ceil(sr * 0.3)), fl = r.range(170, 420), a = 0.5 + 0.6 * s;
    nbf(g, 0, 0.002, r.range(0.01, 0.02) * (0.8 + 0.4 * s), sr, a, r, fl * 0.3, fl * 4.2, [1, 2]);
    nbf(g, 0, 0.0004, r.range(0.002, 0.005), sr, a * 0.3, r, 900, 3500, 2);
    nbf(g, 0, 0, 0.0004, sr, a * 0.06, r, 2500, 7000);
    return trimTail(g, 2e-5);
  },
  lapSplash(sr, r, s) {   // the fold of a wavelet at the bank: a short soft 'shh'
    const g = new Float32Array(Math.ceil(sr * 0.2)), a = 0.5 + 0.5 * s;
    nbf(g, 0, 0.003, r.range(0.01, 0.028), sr, a, r, 650, 2600, 2);
    nbf(g, 0, 0.002, r.range(0.006, 0.014), sr, a * 0.3, r, 200, 700, [1, 2]);
    return trimTail(g, 2e-5);
  },
  knock(sr, r) {      // bamboo culms knocking in the wind (woody, rare; not water — as v6)
    const g = new Float32Array(Math.ceil(sr * 0.25)), f = r.range(420, 900);
    addModes(g, 0, [{ f, tau: r.range(0.02, 0.04), a: 1, att: 0.0005 }, { f: f * r.range(2.4, 2.8), tau: 0.012, a: 0.4 }], sr, r.range(0.4, 0.9));
    if (r() < 0.5) addModes(g, Math.round(r.range(0.06, 0.16) * sr), [{ f: f * r.range(0.97, 1.03), tau: 0.02, a: 0.5, att: 0.0005 }], sr, 0.5);
    return trimTail(g, 2e-5);
  },
};

/** a pool of n grains, sorted by size class; norm = gain for RMS `target` per channel at `rate` grains / s */
function makePool(sr, kind, n, seed, rate, o = {}) {
  const r = rng(seed), pool = [];
  for (let i = 0; i < n; i++) {
    const s = i / Math.max(1, n - 1);
    const g = RECIPES[kind](sr, r, s);
    edgeFade(g, sr, 0, Math.min(0.004, g.length / sr * 0.3));
    pool.push(g);
  }
  return poolCfg(sr, pool, rate, o, true);
}
/** worklet config of a pool: norm = the layer gain for RMS `target` per channel at `rate` grains / s (mean grain energy,
 *  the worklet's amplitude law a = m + (1 - m) u^p, its pair gains averaged over the pan spread; speed ~ 1) */
function poolCfg(sr, pool, rate, o, sized) {
  const m = o.ampMin ?? 0.08, p = o.ampPow ?? 2, spread = o.spread ?? 0.9, ch = o.channels ?? 2;
  const Ea2 = m * m + 2 * m * (1 - m) / (p + 1) + (1 - m) * (1 - m) / (2 * p + 1);
  let Eg = 0; for (const g of pool) Eg += energy(g); Eg /= pool.length;
  let Gp = 1;
  if (ch === 2) { Gp = 0; const K = 64; for (let k = 0; k < K; k++) { const q = ((k + 0.5) / K * 2 - 1) * spread, az = Math.asin(q); Gp += ((0.5 + 0.5 * Math.cos(az + 0.96)) ** 2 + (0.5 + 0.5 * Math.cos(az - 0.96)) ** 2) / 2; } Gp /= K; }
  const rms = Math.sqrt(rate * Ea2 * Eg * Gp / sr);
  // low / high band of each grain (Butterworth 1 kHz: power complementary, so lows of one grain + highs of another sum
  // flat): the worklet's split channel for dense textures (see tex.worklet.js); o.split = false for sparse point events
  const band = (type) => pool.map((g) => { const l = Float32Array.from(g); filt(l, biquad(type, 1000, Math.SQRT1_2, sr), 1); return l; });
  const split = ch === 2 && o.split !== false, lo = split ? band('lowpass') : undefined, hi = split ? band('highpass') : undefined;
  // nk: the level lost in the worklet's soft knee (measured in Node, tools/texnode.mjs)
  return { pool, lo, hi, itd: o.itd, rate, norm: (o.nk ?? 1) * (o.target ?? 0.1) / Math.max(rms, 1e-9), ampMin: m, ampPow: p, spread, channels: ch, sized, clip: o.clip ?? 5 };
}

// ------------------------------------------------------------------------------------------- drips v7
// voices by surface (shaped noise only): onset crack, splash, low body; scaled to the v6 per-kind energy (the drip
// layer keeps its weight), peaks capped at 1.2
const DRIP_E = { stone: 22.2, puddle: 141, pond: 157, soft: 50.2, tile: 40.6, shower: 12 };
function dripVoice7(sr, r, kind, o = {}) {
  const T = o.bodyTau ?? 1;   // test hook (tools/farexp.mjs): scale of the long low bodies; 1 = the sound
  const x = new Float32Array(Math.ceil(sr * 0.35));
  if (kind === 'stone') {          // a 4-5 mm eave drop onto wet 散水 stone: crack + splat + thump + spray
    nbf(x, 0, 0, r.range(0.00012, 0.00028), sr, 0.5, r, 2500, 14000);
    nbf(x, 0, 0, r.range(0.0008, 0.0016), sr, 0.7, r, 900, 4200);
    nbf(x, 0, 0.0004, r.range(0.0025, 0.005), sr, 0.3, r, 100, 850, [1, 2]);
    nbf(x, at(sr, 0.0015), 0.001, r.range(0.005, 0.011), sr, 0.12, r, 1800, 5500);
    if (r() < 0.5) nbf(x, at(sr, r.range(0.004, 0.014)), 0, r.range(0.002, 0.005), sr, 0.14, r, 1500, 4500);
  } else if (kind === 'puddle') {  // into a puddle / the gutter: a soft splash with a little weight
    nbf(x, 0, 0, 0.00025, sr, 0.18, r, 2000, 6000);
    nbf(x, at(sr, 0.001), 0.003, r.range(0.016, 0.03) * T, sr, 0.5, r, 450, 2400, 2);
    nbf(x, 0, 0.001, r.range(0.005, 0.01) * T, sr, 0.3, r, 100, 750, [1, 2]);
    nbf(x, at(sr, 0.004), 0.002, r.range(0.006, 0.012), sr, 0.05, r, 2200, 5000);
  } else if (kind === 'pond') {    // into the pond: a dull thud + a soft splash (no ring, no bubble)
    nbf(x, 0, 0, 0.0002, sr, 0.1, r, 1800, 5000);
    nbf(x, 0, 0.001, r.range(0.01, 0.02) * T, sr, 0.45, r, 170, 900, [1, 2]);
    nbf(x, at(sr, r.range(0.003, 0.008)), 0.003, r.range(0.016, 0.03) * T, sr, 0.45, r, 380, 2200, [1, 2]);
    nbf(x, at(sr, 0.003), 0, r.range(0.006, 0.012), sr, 0.03, r, 1800, 4000);
  } else if (kind === 'soft') {    // leaf drip onto soil / moss / low leaves: a dull tap with a faint leafy tick
    nbf(x, 0, 0.0003, r.range(0.003, 0.008), sr, 0.8, r, 140, 1400, [1, 2]);
    nbf(x, 0, 0, 0.0005, sr, 0.25, r, 500, 3500);
  } else if (kind === 'shower') {  // small drops shaken off leaves by a gust, landing on leaves / ground
    nbf(x, 0, 0, r.range(0.0004, 0.0012), sr, 0.6, r, 700, 3200, 2);
    if (r() < 0.5) nbf(x, 0, 0.0004, r.range(0.002, 0.005), sr, 0.25, r, 200, 1100, [1, 2]);
  } else {                         // 'tile': onto tile / wood / a stone basin rim: a bright tick, a ceramic body, spray
    nbf(x, 0, 0, 0.0002, sr, 0.25, r, 3000, 14000);
    nbf(x, 0, 0, r.range(0.0005, 0.0012), sr, 0.6, r, 1500, 5500, 2);
    nbf(x, 0, 0.0002, r.range(0.0012, 0.0025), sr, 0.2, r, 350, 1600, [1, 2]);
    nbf(x, at(sr, 0.0015), 0.001, r.range(0.006, 0.014), sr, 0.18, r, 1900, 6500, 2);
  }
  return energyTo(edgeFade(trimTail(x), sr, 0.0003, 0.01), DRIP_E[kind] * (sr / 48000), 1.2);
}
function energyTo(y, E, cap) {
  let e = 0, p = 0; for (let i = 0; i < y.length; i++) { e += y[i] * y[i]; p = Math.max(p, Math.abs(y[i])); }
  scale(Math.min(E ? Math.sqrt(E / Math.max(e, 1e-12)) : 1, cap / Math.max(p, 1e-9)), y);
  return y;
}

// ------------------------------------------------------------------------------------------- stereo coherence
/** natural L/R coherence for a stereo bed: M/S, the side signal split by a Linkwitz-Riley crossover at fx and scaled
 *  so the coherence is ~rhoLo below fx and ~rhoHi above (in place, loop-seamless filtering), RMS kept */
function cohShape(L, R, sr, rhoLo = 0.9, rhoHi = 0.3, fx = 320) {
  const n = L.length, M = new Float32Array(n), S = new Float32Array(n);
  let e0 = 0; for (let i = 0; i < n; i++) { M[i] = (L[i] + R[i]) / 2; S[i] = (L[i] - R[i]) / 2; e0 += L[i] * L[i] + R[i] * R[i]; }
  let em = 0, es = 0; for (let i = 0; i < n; i++) { em += M[i] * M[i]; es += S[i] * S[i]; }
  scale(Math.sqrt(em / Math.max(es, 1e-20)), S);   // equal M / S power -> the shaping sets the coherence
  const lo = new Float32Array(S), hi = new Float32Array(S);
  const cl = biquad('lowpass', fx, Math.SQRT1_2, sr), ch = biquad('highpass', fx, Math.SQRT1_2, sr);
  filtLoop(lo, cl); filtLoop(lo, cl); filtLoop(hi, ch); filtLoop(hi, ch);
  const sl = Math.sqrt((1 - rhoLo) / (1 + rhoLo)), sh = Math.sqrt((1 - rhoHi) / (1 + rhoHi));
  let e1 = 0;
  for (let i = 0; i < n; i++) { const s = sl * lo[i] + sh * hi[i]; L[i] = M[i] + s; R[i] = M[i] - s; e1 += L[i] * L[i] + R[i] * R[i]; }
  scale(Math.sqrt(e0 / Math.max(e1, 1e-20)), L, R);
  return [L, R];
}
function noiseBed(sr, sec, seed, kind, coefs) {
  const n = Math.round(sec * sr), f = Math.round(0.08 * sr);
  return [0, 1].map((c) => {
    const r = rng(seed * 7 + c * 101);
    const x = loopify((m) => (kind === 'brown' ? brown(m, r) : pink(m, r)), n, f);
    for (const k of coefs) filtLoop(x, k);
    return x;
  });
}
/** slow seeded level drift for a loop (dB swing, loop-seamless): a sum of a few slow sines with whole cycles per loop */
function drift(n, sr, r, dB, p0 = 6, p1 = 20) {
  const e = new Float32Array(n), sec = n / sr, comps = [];
  for (let k = 0; k < 3; k++) comps.push([Math.max(1, Math.round(sec / r.range(p0, p1))), r() * TAU, r.range(0.5, 1)]);
  let mx = 0; const v = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (const [c, ph, a] of comps) s += a * Math.sin(TAU * c * i / n + ph); v[i] = s; mx = Math.max(mx, Math.abs(s)); }
  for (let i = 0; i < n; i++) e[i] = Math.pow(10, dB / 20 * v[i] / mx);
  return e;
}
function bedWash7(sr, sec, seed) {
  const [L, R] = noiseBed(sr, sec, seed, 'pink', [biquad('lowpass', 2400, 0.6, sr), biquad('highpass', 100, 0.7, sr)]);
  cohShape(L, R, sr, 0.85, 0.25, 280);
  return normRms(0.1, L, R);
}
function bedAir7(sr, sec, seed) {
  const [L, R] = noiseBed(sr, sec, seed, 'brown', [biquad('lowpass', 380, 0.6, sr), biquad('highpass', 35, 0.7, sr)]);
  cohShape(L, R, sr, 0.92, 0.6, 250);
  return normRms(0.1, L, R);
}
function bedRoomTone(sr, sec, seed) {   // distant town / air: a low, slowly breathing rumble + a faint broadband floor
  const [L, R] = noiseBed(sr, sec, seed, 'brown', [biquad('lowpass', 220, 0.6, sr), biquad('highpass', 22, 0.7, sr)]);
  const [pl, pr] = noiseBed(sr, sec, seed + 5, 'pink', [biquad('lowpass', 6000, 0.6, sr), biquad('highpass', 150, 0.7, sr)]);
  normRms(0.1, L, R); normRms(0.012, pl, pr);
  const r = rng(seed + 9), e = drift(L.length, sr, r, 3);
  for (let i = 0; i < L.length; i++) { L[i] = L[i] * e[i] + pl[i]; R[i] = R[i] * e[i] + pr[i]; }
  cohShape(L, R, sr, 0.95, 0.35, 200);
  return normRms(0.1, L, R);
}

// ------------------------------------------------------------------------------------------- wind (flutter) layers
// config for the worklet's 'flutter' kind (noise synthesised live); norm measured once in Node (tools/texnode.mjs)
function flutterCfg(sr, kind) {
  if (kind === 'rustle') return { kind: 'flutter', coefs: [biquad('bandpass', 2600, 0.6, sr), biquad('highpass', 1000, 0.7, sr), biquad('lowpass', 9000, 0.7, sr)], rate: 22, d0: 0.03, d1: 0.22, pw: 1.6, floor: 0.06, side: 0.6, norm: 2.13 };
  if (kind === 'bamboo') return { kind: 'flutter', coefs: [biquad('bandpass', 4200, 0.8, sr), biquad('highpass', 1800, 0.7, sr)], rate: 45, d0: 0.012, d1: 0.08, pw: 1.6, floor: 0.05, side: 0.6, norm: 3.14 };
  if (kind === 'hiss') return { kind: 'flutter', coefs: [biquad('bandpass', 4200, 0.5, sr), biquad('highpass', 1400, 0.7, sr), biquad('lowpass', 14000, 0.7, sr)], rate: 2.5, d0: 0.5, d1: 2.2, pw: 1, floor: 0.7, side: 0.5, norm: 0.914 };
  // the lap: slow swells of low water noise (mono)
  return { kind: 'flutter', coefs: [biquad('highpass', 220, 0.7, sr), biquad('lowpass', 900, 0.7, sr)], rate: 0.9, d0: 0.35, d1: 1.4, pw: 1.2, floor: 0.0, side: 0, norm: 1.47, channels: 1 };
}

// ------------------------------------------------------------------------------------------- birds v7
// A note = a fundamental whose harmonics grow with the note's loudness (syrinx), a little breath noise around f0, slow
// pitch jitter, onset / offset glides; species phrase templates; one individual repeats its song type with variations.
function birdNote(x, sr, r, t0, d, fAt, amp, o = {}) {
  const n = Math.ceil(d * sr), s0 = Math.round(t0 * sr), env = envAR(d, o.att ?? Math.min(0.012, d * 0.2), o.rel ?? Math.min(0.035, d * 0.35), o.shape ?? 1);
  const h2 = o.h2 ?? 0.25, h3 = o.h3 ?? 0.08, br = o.breath ?? 0.04, am = o.am || 0, amD = o.amD ?? 0;
  let ph = r() * TAU, jit = 0, jv = 0;
  // breath: noise in a narrow band around f0 (two bandpass stages, retuned every 64 samples)
  let c = biquad('bandpass', 1000, 2.5, sr), z1 = 0, z2 = 0, q1 = 0, q2 = 0;
  for (let i = 0; i < n && s0 + i < x.length; i++) {
    const u = i / n, e = env(u);
    if ((i & 63) === 0) { jv += (r() * 2 - 1) * 0.0008; jv *= 0.97; jit = jv; c = biquad('bandpass', Math.max(200, fAt(u)), 2.5, sr); }
    const f = fAt(u) * (1 + jit);
    ph += TAU * f / sr;
    const k = e * e;   // louder -> richer
    let v = Math.sin(ph) + h2 * k * Math.sin(2 * ph) + h3 * k * Math.sin(3 * ph);
    if (am) v *= 1 - amD + amD * (0.5 + 0.5 * Math.sin(TAU * am * i / sr));
    const w = (r() * 2 - 1), y = c.b0 * w + z1; z1 = c.b1 * w - c.a1 * y + z2; z2 = c.b2 * w - c.a2 * y;
    const y2 = c.b0 * y + q1; q1 = c.b1 * y - c.a1 * y2 + q2; q2 = c.b2 * y - c.a2 * y2;
    x[s0 + i] += amp * e * (v + br * 5 * y2);
  }
}
function birdSong7(sr, r, sp, tpl) {
  const x = new Float32Array(Math.round(3.4 * sr));
  let t = 0.03;
  const vr = (v, k) => v * (1 + (r() * 2 - 1) * k);
  if (sp === 'bulbul') {          // 白头鹎: a fixed 3-6-note song type per individual, loud fluty notes with strong slurs
    for (const nt of tpl) {
      if (r() < 0.08) continue;
      const d = vr(nt.d, 0.1), f0 = vr(nt.f0, 0.03), f1 = vr(nt.f1, 0.03), b = nt.b;
      birdNote(x, sr, r, t, d, (u) => f0 + (f1 - f0) * u + b * 4 * u * (1 - u), vr(nt.a, 0.1), { h2: 0.3, h3: 0.1, breath: 0.03, am: nt.am, amD: 0.25 });
      t += d + vr(nt.g, 0.15);
    }
  } else if (sp === 'blackbird') { // 乌鸫: low fluty warble 1.2-2.8 kHz, every phrase different, a soft squeaky twitter at the end
    const notes = r.int(4, 7);
    for (let i = 0; i < notes; i++) {
      const d = r.range(0.08, 0.22), f0 = r.range(1250, 2700), f1 = f0 * r.range(0.82, 1.25), b = r.range(-250, 350);
      birdNote(x, sr, r, t, d, (u) => f0 + (f1 - f0) * u + b * 4 * u * (1 - u), r.range(0.6, 1), { h2: 0.2, h3: 0.05, breath: 0.03 });
      t += d + r.range(0.02, 0.07);
    }
    for (let i = r.int(2, 5); i > 0; i--) {
      const d = r.range(0.02, 0.045), f0 = r.range(4200, 6800);
      birdNote(x, sr, r, t, d, (u) => f0 * (1 - 0.18 * u), 0.22, { h2: 0.1, h3: 0, breath: 0.06 });
      t += d + r.range(0.015, 0.04);
    }
  } else if (sp === 'dove') {      // 珠颈斑鸠: 'ku-krroo, ku' — low, breathy, the long note rolled (AM ~25 Hz)
    const base = tpl.base * r.range(0.98, 1.02);
    const notes = [[0.14, 1.0, 0], [0.5, 1.03, 24], [0.2, 0.96, 0]];
    if (r() < 0.4) notes.unshift([0.12, 1.0, 0]);
    for (const [d0, k, am] of notes) {
      const d = vr(d0, 0.1);
      birdNote(x, sr, r, t, d, (u) => base * k * (1 + 0.04 * Math.sin(Math.PI * u) - 0.05 * u), 1, { att: 0.035, rel: 0.07, shape: 1.4, h2: 0.18, h3: 0.06, breath: 0.12, am, amD: am ? 0.55 : 0 });
      t += d + vr(0.09, 0.2);
    }
    lp1(x, 1800, sr);
  } else {                         // 麻雀: noisy harmonic chirps, falling, 2-5 from the flock
    const notes = r.int(2, 5);
    for (let i = 0; i < notes; i++) {
      const d = r.range(0.04, 0.08), f0 = r.range(4200, 5600), f1 = r.range(2800, 3600);
      birdNote(x, sr, r, t, d, (u) => f0 + (f1 - f0) * u + 400 * 4 * u * (1 - u), r.range(0.5, 1), { h2: 0.35, h3: 0.15, breath: 0.12, att: 0.004, rel: 0.012 });
      t += d + r.range(0.08, 0.3);
    }
  }
  return edgeFade(normPeak(0.8, trimTail(x))[0], sr);
}
function makeBirds7(sr) {
  const out = { bulbul: [], blackbird: [], dove: [], sparrow: [] };
  const r = rng(7501);
  for (let ind = 0; ind < 3; ind++) {   // 3 bulbul individuals x 3 renditions of their song type
    const tpl = Array.from({ length: r.int(3, 6) }, () => { const f0 = r.range(1600, 3400); return { d: r.range(0.06, 0.16), f0, f1: f0 * r.range(0.75, 1.35), b: r.range(-500, 700), a: r.range(0.6, 1), g: r.range(0.02, 0.09), am: r() < 0.3 ? r.range(40, 90) : 0 }; });
    for (let k = 0; k < 3; k++) out.bulbul.push(birdSong7(sr, r, 'bulbul', tpl));
  }
  for (let k = 0; k < 6; k++) out.blackbird.push(birdSong7(sr, r, 'blackbird'));
  for (let k = 0; k < 4; k++) out.dove.push(birdSong7(sr, r, 'dove', { base: r.range(480, 560) }));
  for (let k = 0; k < 4; k++) out.sparrow.push(birdSong7(sr, r, 'sparrow'));
  return out;
}

// ------------------------------------------------------------------------------------------- reverbs v7
// the early reflections come from engine7's wall / ceiling taps (the real geometry), so these are diffuse tails only
function tailIR(sr, seed, sec, rt60, onset, lp, hp, dens = 1) {
  const r = rng(seed), n = Math.round(sec * sr), L = new Float32Array(n), R = new Float32Array(n), tau = rt60 / 6.9, s0 = Math.round(onset * sr);
  for (const X of [L, R]) for (let i = s0; i < n; i++) {
    const t = (i - s0) / sr, g = Math.exp(-t / tau) * Math.min(1, t / 0.025);
    X[i] = (r() < dens ? (r() * 2 - 1) : 0) * g;
  }
  for (const X of [L, R]) { filt(X, biquad('lowpass', lp, 0.6, sr)); filt(X, biquad('highpass', hp, 0.7, sr)); lp1(X, lp * 1.4, sr); }
  // air absorption: the late tail darker (a second, darker copy faded in)
  const dL = lp1(new Float32Array(L), lp * 0.35, sr), dR = lp1(new Float32Array(R), lp * 0.35, sr);
  for (let i = 0; i < n; i++) { const w = Math.min(1, i / (rt60 * sr * 0.6)); L[i] = L[i] * (1 - w) + dL[i] * w * 1.6; R[i] = R[i] * (1 - w) + dR[i] * w * 1.6; }
  cohShape(L, R, sr, 0.6, 0.1, 250);
  // normalise the IN-BAND gain (250-2000 Hz, where rain bodies, drips and calls live) to 1, not the full-band energy:
  // a dark tail normalised over 0-24 kHz has ~+9 dB in band (r7 calibration)
  const band = (x) => { const y = new Float32Array(x); const h = biquad('highpass', 250, 0.7, sr), l = biquad('lowpass', 2000, 0.7, sr); filt(y, h, 2); filt(y, l, 2); return energy(y); };
  const imp = new Float32Array(L.length); imp[0] = 1;
  const k = Math.sqrt(band(imp) / Math.max(1e-20, (band(L) + band(R)) / 2)); scale(k, L, R);
  return [L, R];
}

// ------------------------------------------------------------------------------------------- the bank
async function makeBank7(sr) {
  const B6 = await getBank(sr);
  const t0 = performance.now();
  const B = { ...B6, v: 7, pools: {}, flutter: {}, drips7: {}, beds7: {} };
  const steps = [
    () => { B.pools.tiles = makePool(sr, 'tiles', 384, 7101, 300, { nk: 1.12 }); },
    () => { B.pools.leaves = makePool(sr, 'leaves', 512, 7102, 700, { nk: 1.055 }); },
    () => { B.pools.bamboo = makePool(sr, 'bamboo', 384, 7103, 650, { nk: 1.11 }); },
    () => { B.pools.pond = makePool(sr, 'pond', 384, 7104, 520, { nk: 1.05 }); },
    () => { B.pools.paving = makePool(sr, 'paving', 384, 7105, 320, { nk: 1.1 }); },
    () => { B.pools.roofUnder = makePool(sr, 'roofUnder', 256, 7106, 520, { spread: 0.7, nk: 1.015 }); },
    () => { B.pools.banana = makePool(sr, 'banana', 160, 7107, 7, { channels: 1, ampPow: 2, ampMin: 0.2, target: 0.065, nk: 1.035 }); },
    () => { B.pools.lapSplash = makePool(sr, 'lapSplash', 64, 7108, 1.2, { channels: 1, ampMin: 0.15, ampPow: 1.2, target: 0.02 }); },
    () => { B.pools.knock = makePool(sr, 'knock', 48, 7109, 0.25, { ampMin: 0.4, ampPow: 1, spread: 1, target: 0.03 }); },
    () => {
      for (const [kind, seed] of [['stone', 7201], ['puddle', 7202], ['pond', 7203], ['soft', 7204], ['tile', 7205], ['shower', 7206]]) {
        const r = rng(seed); B.drips7[kind] = [];
        for (let i = 0; i < 16; i++) B.drips7[kind].push(toBuffer(sr, dripVoice7(sr, r, kind)));
      }
    },
    () => {   // far drips: a pool of the drip voices themselves, darker (air / distance) — the worklet scatters them
      const r = rng(7211), pool = [];
      const kinds = ['stone', 'stone', 'puddle', 'soft', 'pond', 'tile'];
      for (let i = 0; i < 96; i++) { const g = new Float32Array(B.drips7[kinds[i % kinds.length]][i % 16].getChannelData(0)); lp1(g, r.range(2800, 5500), sr); pool.push(g); }
      // RMS 0.1 at 10 drops / s; sparse distant point events: level difference only (a time offset or a split channel
      // makes the isolated thuds read as low tones in the mono sum)
      B.pools.dripsFar = poolCfg(sr, pool, 10, { ampMin: 0.15, ampPow: 1.8, spread: 1.0, clip: 8, nk: 1.1, itd: 0, split: false }, false);
    },
    // the dark beds are stored at 16 kHz (memory; the AudioBufferSourceNode resamples). The hiss is live (flutter).
    () => { const s = 16000; B.beds7.wash = [toBuffer(s, ...bedWash7(s, 9.7, 7301)), toBuffer(s, ...bedWash7(s, 13.3, 7302))]; },
    () => { const s = 16000; B.beds7.air = [toBuffer(s, ...bedAir7(s, 12.1, 7321)), toBuffer(s, ...bedAir7(s, 16.9, 7322))]; },
    () => { const s = 16000; B.beds7.roomTone = [toBuffer(s, ...bedRoomTone(s, 17.3, 7331)), toBuffer(s, ...bedRoomTone(s, 23.9, 7332))]; },
    () => { const b = makeBirds7(sr); B.birds7 = {}; for (const [k, arr] of Object.entries(b)) B.birds7[k] = arr.map((x) => toBuffer(sr, x)); },
    () => { B.irYard7 = toBuffer(sr, ...tailIR(sr, 7401, 1.6, 1.0, 0.012, 3200, 140)); B.irSemi7 = toBuffer(sr, ...tailIR(sr, 7402, 0.9, 0.55, 0.004, 4200, 160, 0.8)); },
    () => { B.flutter.rustle = flutterCfg(sr, 'rustle'); B.flutter.bamboo = flutterCfg(sr, 'bamboo'); B.flutter.lap = flutterCfg(sr, 'lap'); B.flutter.hiss = flutterCfg(sr, 'hiss'); },
  ];
  for (const s of steps) { s(); await tick(); }
  B.ms7 = Math.round(performance.now() - t0);
  return B;
}

const cache = new Map();
/** the v7 bank for a sample rate (built once, cached; a Promise). Includes every v6 buffer. */
export function getBank7(sr = 48000) {
  if (!cache.has(sr)) cache.set(sr, makeBank7(sr));
  return cache.get(sr);
}
export { cohShape, makePool, RECIPES, dripVoice7, flutterCfg, poolCfg };
