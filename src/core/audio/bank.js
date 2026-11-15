// =============================================================================
//  audio/bank.js — 声音 (r4): every sound of 听雨园, synthesised in JS into AudioBuffers (no external assets).
//  Deterministic: the same sample rate always gives bit-identical buffers (seeded PRNG), so live playback and the
//  offline film track (OfflineAudioContext) share one bank and offline renders are reproducible.
// =============================================================================
//  beds (stereo loops, RMS-normalised to 0.1; the graph sets their level):
//    wash      distant rain over the whole garden and the town beyond the walls (pink noise, dark)
//    hiss      fine spray / sheets of drizzle (band-passed pink noise)
//    tiles     rain on 小青瓦 roof tiles and wall copings: ceramic ticks + a body tock (r6: shaped noise, no ring)
//    leaves    rain on small leaves: soft dense ticks + leaf hiss (r6: noise ticks)
//    pond      rain on the pond: soft broadband hiss + patter (r6: shaped noise only — no bubbles / plinks)
//    paving    rain on wet stone paving: splats + small puddle splashes (r6: noise only)
//    roofUnder rain on the roof heard from beneath (boards / tiles): dull thuds + rumble (interior)
//    air       wind body (brown noise)        rustle   wind in leaves (flutter-gated pink)
//    bambooRustle  wind in bamboo (crisper flutter + rare culm knocks)
//    dripsFar  the many distant eave drips (mixture of drip voices)
//  positional loops (mono): banana[3] (雨打芭蕉: soft low 'pats' of noise, r6), lap (water lapping at the shore),
//    crickets[4] (蟋蟀 chirps, trill, bell cricket, 纺织娘)
//  one-shots (mono): drips.{stone, puddle, pond, soft, tile}[6], bananaTap[6], birds.{bulbul, sparrow,
//    dove, blackbird}[], frogs[6], bell[2] (modal 梵钟, far); koi.{gulp, splash} are empty (r6: the koi are silent)
//  impulse responses: irRoom (timber hall early reflections + short tail), irYard (walled garden)
//  r6 (client: "水声有吐泡泡的声音，去掉"): every RAIN / WATER sound (rain on the pond, paving, tiles, leaves, 芭蕉;
//  drips, far drips, lapping) is built from shaped noise only — band-limited noise bursts (Butterworth HP / LP or
//  Q <= 0.8: no resonant modes, no pitch glides) and noise beds. No Minnaert bubbles, plinks, pops, gulps or gurgles
//  anywhere; levels / octave balance follow r4. Unchanged and bit-identical (own seeds): wash, hiss, roofUnder, wind
//  (air, rustle, bamboo knocks), birds, insects, frogs, bell, IRs.
import {
  rng, biquad, filt, filtLoop, lp1, pink, brown, white, loopify, addModes, addBurst, addTone, envAR,
  normPeak, normRms, normEnergy, softClip, edgeFade, trimTail, toBuffer, tick, scale,
} from './dsp.js';

const TAU = Math.PI * 2;

// ------------------------------------------------------------------------------------------- helpers
/** stamp a mono grain into stereo arrays at s0 with equal-power pan p (0 = left .. 1 = right), wrapping */
function stamp(L, R, s0, g, p, k = 1) {
  const n = L.length, a = Math.cos(p * Math.PI / 2) * k, b = Math.sin(p * Math.PI / 2) * k;
  for (let i = 0; i < g.length; i++) { const idx = (s0 + i) % n; L[idx] += g[i] * a; R[idx] += g[i] * b; }
}
function stampMono(X, s0, g, k = 1) { const n = X.length; for (let i = 0; i < g.length; i++) X[(s0 + i) % n] += g[i] * k; }
/** stereo grain texture: count = sec * rate grains made by mk(r) at uniform random times / pans */
function grainTex(sr, sec, seed, rate, mk, spread = 0.9) {
  const n = Math.round(sec * sr), L = new Float32Array(n), R = new Float32Array(n), r = rng(seed);
  const count = Math.round(sec * rate);
  for (let k = 0; k < count; k++) {
    const s0 = Math.floor(r() * n), p = 0.5 + (r() - 0.5) * spread;
    stamp(L, R, s0, mk(r), p);
  }
  return [L, R];
}
/** loop-seamless stereo noise bed */
function noiseBed(sr, sec, seed, kind, coefs) {
  const n = Math.round(sec * sr), f = Math.round(0.08 * sr);
  return [0, 1].map((c) => {
    const r = rng(seed * 7 + c * 101);
    const x = loopify((m) => (kind === 'brown' ? brown(m, r) : kind === 'white' ? white(m, r) : pink(m, r)), n, f);
    for (const k of coefs) filtLoop(x, k);
    return x;
  });
}
/** Hann-grain envelope (wrapping): rate grains/s, duration range, amplitude r^pw, plus floor */
function flutterEnv(n, sr, r, rate, d0, d1, pw, floor) {
  const e = new Float32Array(n).fill(floor);
  const count = Math.round(n / sr * rate);
  for (let k = 0; k < count; k++) {
    const s0 = Math.floor(r() * n), len = Math.round(r.range(d0, d1) * sr), a = Math.pow(r(), pw);
    for (let i = 0; i < len; i++) e[(s0 + i) % n] += a * (0.5 - 0.5 * Math.cos(TAU * i / len));
  }
  return e;
}
const mono = (sr, sec) => new Float32Array(Math.round(sec * sr));

// ------------------------------------------------------------------------------------------- grains
// r6: rain on tiles / leaves are ticks of shaped noise (nbf, below) — the r4 ringing modes read as 'plinks' (a loud
// tile grain rang at ~4.4 kHz every 8.3 s loop in the film). Same densities, levels and bed structure.
const tileGrain = (sr) => (r) => {   // 小青瓦: crack + body + sparkle
  const amp = 0.12 + 0.88 * Math.pow(r(), 2.6), g = new Float32Array(Math.ceil(sr * 0.02));
  const f = r.range(2000, 3200);
  nbf(g, 0, 0, r.range(0.0004, 0.0012), sr, amp, r, f, f * 2.4, 2);
  nbf(g, 0, 0, r.range(0.0008, 0.002), sr, amp * 0.5, r, 500, 1800);
  nbf(g, 0, 0, r.range(0.0002, 0.0005), sr, amp * 0.15, r, 5000, 9000);
  return g;
};
const leafGrain = (sr) => (r) => {   // small leaves: a soft tick + a little sparkle
  const amp = 0.08 + 0.92 * Math.pow(r(), 3), g = new Float32Array(Math.ceil(sr * 0.01));
  const f = r.range(1200, 2400);
  nbf(g, 0, 0, r.range(0.0003, 0.001), sr, amp, r, f, f * 2.6, 2);
  nbf(g, 0, 0, r.range(0.00015, 0.0004), sr, amp * 0.25, r, 4500, 9000);
  return g;
};
// r6 — water is noise only (client: no bubbles). nbf(): one shaped noise burst — raised-cosine attack `att`, exp decay
// `tau` — band-limited by a 2nd-order high-pass `hp` and low-pass `lp` (Q 0.7 = Butterworth: no resonance, no ring;
// passes 2 = 24 dB / oct skirts; [hpPasses, lpPasses] per side). The band is kept >= ~1.3 octaves wide, so it never reads as a pitch. nb(): the old
// one-filter burst (clicks, ticks; Q <= 0.8). The bands follow the r4 sounds' octave balance (minus their tonal ridges).
const nb = (g, s0, tau, sr, amp, r, type, f, q = 0.6) => addBurst(g, s0, tau, sr, amp, r, type ? biquad(type, f, Math.min(q, 0.8), sr) : null);
function nbf(g, s0, att, tau, sr, amp, r, hp, lp, passes = 1) {
  const na = Math.max(1, Math.round(att * sr)), len = na + Math.ceil(tau * 6 * sr), b = new Float32Array(len), dec = Math.exp(-1 / (tau * sr));
  let a = amp;
  for (let i = 0; i < len; i++) {
    if (i < na) b[i] = (r() * 2 - 1) * amp * (0.5 - 0.5 * Math.cos(Math.PI * i / na));
    else { b[i] = (r() * 2 - 1) * a; a *= dec; }
  }
  const [ph, pl] = Array.isArray(passes) ? passes : [passes, passes];   // [high-pass, low-pass] passes
  if (hp) filt(b, biquad('highpass', hp, 0.7, sr), ph);
  if (lp) filt(b, biquad('lowpass', lp, 0.7, sr), pl);
  for (let i = 0; i < len && s0 + i < g.length; i++) g[s0 + i] += b[i];
}
const splat = (sr, r, amp) => {   // a raindrop on wet stone: crack + a little body (both noise)
  const g = new Float32Array(Math.ceil(sr * 0.02));
  nbf(g, 0, 0, r.range(0.0006, 0.0016), sr, amp, r, 1200, r.range(3500, 5000), 2);
  nbf(g, 0, 0, r.range(0.0008, 0.002), sr, amp * 0.4, r, 600, 2600, 2);
  return g;
};
/** a raindrop on the pond: a soft patter grain (noise, 1-4 kHz) */
const patter = (sr, r) => {
  const amp = 0.12 + 0.88 * Math.pow(r(), 2.2), g = new Float32Array(Math.ceil(sr * 0.03));
  const f = r.range(900, 1500);
  nbf(g, 0, 0, r.range(0.0006, 0.0024), sr, amp, r, f, f * r.range(2.6, 3.6), 2);
  return g;
};
/** a small splash (drop into a puddle / shallow water): a soft 'shh' of noise, no pitch */
const splash = (sr, r, amp, tau, hp, lp) => {
  const g = new Float32Array(Math.ceil(sr * (tau * 6 + 0.002)));
  nbf(g, 0, 0.0008, tau, sr, amp, r, hp, lp, 2);
  return g;
};

// ------------------------------------------------------------------------------------------- beds
function bedTiles(sr) {
  const [L, R] = grainTex(sr, 8.3, 11, 260, tileGrain(sr));
  const [hl, hr] = noiseBed(sr, 8.3, 12, 'pink', [biquad('bandpass', 3200, 0.7, sr)]);
  normRms(0.1, L, R); normRms(0.035, hl, hr);
  for (let i = 0; i < L.length; i++) { L[i] += hl[i]; R[i] += hr[i]; }
  return normRms(0.1, L, R);
}
function bedLeaves(sr) {
  const [L, R] = grainTex(sr, 7.7, 21, 720, leafGrain(sr));
  const [hl, hr] = noiseBed(sr, 7.7, 22, 'pink', [biquad('bandpass', 6000, 0.6, sr), biquad('highpass', 1500, 0.7, sr)]);
  normRms(0.1, L, R); normRms(0.05, hl, hr);
  for (let i = 0; i < L.length; i++) { L[i] += hl[i]; R[i] += hr[i]; }
  return normRms(0.1, L, R);
}
function bedPond(sr) {   // r6: soft hiss + patter (fizz, patter grains, impact ticks, surface hiss); no bubbles / plinks
  const r = rng(31), n = Math.round(8.9 * sr), L = new Float32Array(n), R = new Float32Array(n);
  const fizz = (rr) => { const g = new Float32Array(Math.ceil(sr * 0.002)); addBurst(g, 0, rr.range(0.00008, 0.0003), sr, 0.15 + 0.85 * Math.pow(rr(), 2), rr, biquad('highpass', 6000, 0.7, sr)); return g; };
  const [fl, fr] = grainTex(sr, 8.9, 32, 2200, fizz);
  normRms(0.05, fl, fr);
  for (let k = 0; k < 8.9 * 150; k++) stamp(L, R, Math.floor(r() * n), patter(sr, r), 0.5 + (r() - 0.5) * 0.9);   // drops: patter
  for (let k = 0; k < 8.9 * 220; k++) {   // impact ticks
    const g = new Float32Array(Math.ceil(sr * 0.004)); nb(g, 0, 0.0004, sr, 0.1 + 0.4 * Math.pow(r(), 3), r, 'bandpass', r.range(2000, 6000), 0.8);
    stamp(L, R, Math.floor(r() * n), g, 0.5 + (r() - 0.5) * 0.9);
  }
  normRms(0.08, L, R);
  const [hl, hr] = noiseBed(sr, 8.9, 33, 'pink', [biquad('highpass', 1200, 0.7, sr), biquad('lowpass', 5000, 0.7, sr)]);   // the surface 'shhh'
  normRms(0.03, hl, hr);
  for (let i = 0; i < n; i++) { L[i] += fl[i] + hl[i]; R[i] += fr[i] + hr[i]; }
  return normRms(0.1, L, R);
}
function bedPaving(sr) {
  const [L, R] = grainTex(sr, 8.1, 41, 300, (r) => splat(sr, r, 0.1 + 0.9 * Math.pow(r(), 2.4)));
  const r = rng(42), n = L.length;
  // small puddle splashes (r6: noise 'shh', were rising bubble plips)
  for (let k = 0; k < 8.1 * 22; k++) stamp(L, R, Math.floor(r() * n), splash(sr, r, 0.12 + 0.4 * r(), r.range(0.003, 0.008), 800, 3200), 0.5 + (r() - 0.5) * 0.9);
  const [hl, hr] = noiseBed(sr, 8.1, 43, 'pink', [biquad('bandpass', 2500, 0.6, sr)]);
  normRms(0.1, L, R); normRms(0.03, hl, hr);
  for (let i = 0; i < n; i++) { L[i] += hl[i]; R[i] += hr[i]; }
  return normRms(0.1, L, R);
}
function bedRoofUnder(sr) {
  const [L, R] = grainTex(sr, 8.6, 51, 520, (r) => {
    const g = new Float32Array(Math.ceil(sr * 0.06)), amp = 0.15 + 0.85 * Math.pow(r(), 2.2);
    addModes(g, 0, [{ f: r.range(140, 520), tau: r.range(0.003, 0.01), a: 1, ph: r() * TAU }, { f: r.range(700, 1500), tau: r.range(0.001, 0.003), a: 0.3 }], sr, amp);
    return g;
  }, 0.7);
  const [bl, br] = noiseBed(sr, 8.6, 52, 'brown', [biquad('lowpass', 320, 0.7, sr), biquad('highpass', 40, 0.7, sr)]);
  normRms(0.1, L, R); normRms(0.06, bl, br);
  for (let i = 0; i < L.length; i++) { L[i] += bl[i]; R[i] += br[i]; }
  return normRms(0.1, L, R);
}
function bedWash(sr) { return normRms(0.1, ...noiseBed(sr, 9.7, 61, 'pink', [biquad('lowpass', 2200, 0.6, sr), biquad('highpass', 110, 0.7, sr)])); }
function bedHiss(sr) {
  const [L, R] = noiseBed(sr, 7.3, 71, 'pink', [biquad('bandpass', 5500, 0.55, sr), biquad('highpass', 2000, 0.7, sr)]);
  const r = rng(72), e = flutterEnv(L.length, sr, r, 3, 0.4, 1.6, 1, 0.75);   // slow sheets
  for (let i = 0; i < L.length; i++) { L[i] *= e[i]; R[i] *= e[(i + 9000) % e.length]; }
  return normRms(0.1, L, R);
}
function bedAir(sr) { return normRms(0.1, ...noiseBed(sr, 12.1, 81, 'brown', [biquad('lowpass', 380, 0.6, sr), biquad('highpass', 28, 0.7, sr)])); }
function bedRustle(sr, seed, fc, q, rate, d0, d1, knocks) {
  const [L, R] = noiseBed(sr, seed === 91 ? 10.3 : 11.1, seed, 'pink', [biquad('bandpass', fc, q, sr), biquad('highpass', fc * 0.4, 0.7, sr)]);
  const r = rng(seed + 1), n = L.length;
  const c = flutterEnv(n, sr, r, rate, d0, d1, 1.6, 0.06), eL = flutterEnv(n, sr, r, rate * 0.6, d0, d1, 1.6, 0), eR = flutterEnv(n, sr, r, rate * 0.6, d0, d1, 1.6, 0);
  for (let i = 0; i < n; i++) { L[i] *= c[i] + eL[i]; R[i] *= c[i] + eR[i]; }
  normRms(0.1, L, R);
  if (knocks) {   // bamboo culms knocking together in the wind (rare, woody)
    for (let k = 0; k < n / sr * knocks; k++) {
      const g = new Float32Array(Math.ceil(sr * 0.25)), f = r.range(420, 900);
      addModes(g, 0, [{ f, tau: r.range(0.02, 0.04), a: 1, att: 0.0005 }, { f: f * r.range(2.4, 2.8), tau: 0.012, a: 0.4 }], sr, r.range(0.25, 0.6));
      const s0 = Math.floor(r() * n), p = r();
      stamp(L, R, s0, g, p);
      if (r() < 0.5) stamp(L, R, s0 + Math.round(r.range(0.06, 0.16) * sr), g, p, 0.5);   // a double knock
    }
  }
  return normRms(0.1, L, R);
}

// ------------------------------------------------------------------------------------------- drips (one-shots)
// r6: every drip is a tick / thud / splash made of shaped noise bursts — no resonant modes, no pitch sweep. Each
// voice is scaled to the mean energy (sum of squares) of the r4 voices of its kind, so the drip layer keeps its weight
// (short sounds are heard by their energy); peaks are capped at 1.2 (r4: 0.8 — noise has a higher crest than the old
// ringing modes; the buffers are float and the engine scales them by LV.drip and distance long before the limiter).
const DRIP_E = { stone: 22.2, puddle: 141, pond: 157, soft: 50.2, tile: 40.6 };   // r4 per-kind mean sum(x^2) at 48 kHz
function dripVoice(sr, r, kind) {
  const x = new Float32Array(Math.ceil(sr * 0.35));
  const at = (s) => Math.round(s * sr);
  const click = (amp, f = 3000) => nb(x, 0, 0.00025, sr, amp, r, 'bandpass', f, 0.8);
  if (kind === 'stone') {          // eave drip onto wet stone (散水): tik + splash
    click(0.5, r.range(2500, 5000));
    nbf(x, 0, 0, r.range(0.0008, 0.0016), sr, 0.7, r, 900, 3200);                       // the crack
    nbf(x, 0, 0, r.range(0.002, 0.004), sr, 0.4, r, 550, 1400);                          // body
    nbf(x, at(0.002), 0.001, r.range(0.005, 0.01), sr, 0.12, r, 1800, 4000);            // spray
    if (r() < 0.5) nbf(x, at(r.range(0.003, 0.012)), 0, r.range(0.002, 0.005), sr, 0.15, r, 1500, 4000);   // a crown droplet
  } else if (kind === 'puddle') {  // into a puddle / flat wet stone: a soft short splash ('splsh')
    click(0.2, 2500);
    nbf(x, at(0.001), 0.003, r.range(0.018, 0.032), sr, 0.5, r, 500, 2200, 2);
    nbf(x, 0, 0.0008, r.range(0.005, 0.01), sr, 0.3, r, 450, 1000, 2);
    nbf(x, 0, 0, r.range(0.004, 0.01), sr, 0.03, r, 2000, 4000);
  } else if (kind === 'pond') {    // into the pond: a dull thud + a soft splash (no plunk ring, no rising bubble)
    // r6 v5: thud / splash bands >= 2.3 oct, 12 dB/oct low skirt (a 1.5-oct 24 dB/oct thud still read as a short low 'tok')
    click(0.12, 1800);
    nbf(x, 0, 0.001, r.range(0.01, 0.02), sr, 0.45, r, 170, 900, [1, 2]);
    nbf(x, at(r.range(0.003, 0.008)), 0.003, r.range(0.018, 0.035), sr, 0.5, r, 380, 2000, [1, 2]);
    nbf(x, at(0.003), 0, r.range(0.006, 0.012), sr, 0.02, r, 1800, 3500);
  } else if (kind === 'soft') {    // leaf drip onto soil / moss / low leaves: dull broadband tap (v5: 160-1500 Hz, soft low skirt)
    nbf(x, 0, 0.0003, r.range(0.003, 0.008), sr, 0.8, r, 160, 1500, [1, 2]);
    nbf(x, 0, 0, 0.0006, sr, 0.3, r, 300, 3000);
  } else {                         // 'tile': onto tile / wood / a stone basin rim: a bright tick + spray
    click(0.25, 3500);
    nbf(x, 0, 0, r.range(0.0005, 0.0012), sr, 0.6, r, 1800, 4500, 2);
    nbf(x, 0, 0, r.range(0.0012, 0.0025), sr, 0.15, r, 700, 1600);
    nbf(x, at(0.0015), 0.001, r.range(0.006, 0.014), sr, 0.2, r, 2200, 4500, 2);
  }
  return energyTo(edgeFade(trimTail(x), sr, 0.0005, 0.01), DRIP_E[kind] * (sr / 48000), 1.2);
}
// r6: rain on a 芭蕉 leaf is a soft low 'pat' of shaped noise (the r4 membrane modes at 170-420 Hz popped like bubbles)
function bananaTap(sr, r, fLeaf, amp = 1) {
  const g = new Float32Array(Math.ceil(sr * 0.32));
  // v5: 0.4-2.6 x fLeaf (2.7 oct), 12 dB/oct low skirt — the 1.85-oct 24 dB/oct pat still showed short low ridges
  nbf(g, 0, 0.003, r.range(0.022, 0.045), sr, amp, r, fLeaf * 0.4, fLeaf * 2.6, [1, 2]);
  nbf(g, 0, 0.0015, r.range(0.008, 0.015), sr, amp * 0.08, r, fLeaf * 1.5, fLeaf * 3, 2);
  nbf(g, 0, 0, 0.0005, sr, 0.08 * amp, r, 700, 2500);
  return trimTail(g, 2e-5);
}
const BANANA_RMS = { 701: 0.0716, 702: 0.0532, 703: 0.067 };   // the r4 loops' RMS (-22.9 / -25.5 / -23.5 dBFS)
function bananaLoop(sr, seed, sec) {
  const r = rng(seed), X = mono(sr, sec), leaves = [];
  for (let i = 0; i < 5; i++) leaves.push(r.range(170, 420));
  for (const fl of leaves) {
    const count = Math.round(sec * r.range(1.0, 1.8));
    for (let k = 0; k < count; k++) stampMono(X, Math.floor(r() * X.length), bananaTap(sr, r, fl, 0.2 + 0.8 * Math.pow(r(), 2)));
  }
  return energyTo(normRms(BANANA_RMS[seed] ?? 0.065, X)[0], null, 1.0);
}
/** scale a one-shot to a target energy sum(x^2) (at 48 kHz; null = keep), peaks capped at `cap` */
function energyTo(y, E, cap) {
  let e = 0, p = 0; for (let i = 0; i < y.length; i++) { e += y[i] * y[i]; p = Math.max(p, Math.abs(y[i])); }
  const k = Math.min(E ? Math.sqrt(E / Math.max(e, 1e-12)) : 1, cap / Math.max(p, 1e-9));
  scale(k, y);
  return y;
}

// ------------------------------------------------------------------------------------------- water
function lapLoop(sr) {   // water lapping at the bank: soft swells of low noise + a little 'shh' as each wave folds (r6: no bubbles)
  const r = rng(301), X = mono(sr, 11.7);
  let t = 0.1;
  while (t < 11.7) {
    const att = r.range(0.03, 0.08), dec = r.range(0.15, 0.4), len = Math.ceil((att + dec * 5) * sr);
    const g = new Float32Array(len);
    for (let i = 0; i < len; i++) { const tt = i / sr; g[i] = (r() * 2 - 1) * (tt < att ? tt / att : Math.exp(-(tt - att) / dec)); }
    filt(g, biquad('highpass', r.range(200, 300), 0.7, sr)); filt(g, biquad('lowpass', r.range(700, 1100), 0.7, sr));   // broad, unpitched
    stampMono(X, Math.floor(t * sr), g, r.range(0.5, 1));
    for (let b = r.int(0, 2); b > 0; b--) {   // the fold: a short soft splash
      const s = new Float32Array(Math.ceil(sr * 0.16));
      nbf(s, 0, 0.003, r.range(0.01, 0.025), sr, r.range(0.15, 0.35), r, 700, 2600, 2);
      stampMono(X, Math.floor((t + r.range(0.05, 0.3)) * sr), s);
    }
    t += Math.max(0.35, r.exp(1.1));
  }
  normRms(0.035, X);   // the r4 lap's RMS (-29.1 dBFS): same weight in the mix
  let p = 0; for (let i = 0; i < X.length; i++) p = Math.max(p, Math.abs(X[i]));
  if (p > 0.9) scale(0.9 / p, X);
  return X;
}
// r6: the koi are silent (client: no gulps / bubble pops). B.koi.{gulp, splash} stay as empty arrays (API).

// ------------------------------------------------------------------------------------------- birds (FM / AM)
function birdPhrase(sr, r, sp) {
  const x = mono(sr, 3.2);
  let t = 0.02;
  if (sp === 'bulbul') {          // 白头鹎: 3–6 fluted, gliding notes
    const notes = r.int(3, 6);
    for (let i = 0; i < notes; i++) {
      const d = r.range(0.07, 0.17), f0 = r.range(1900, 3200), f1 = f0 * r.range(0.8, 1.3), bend = r.range(-400, 600), a = r.range(0.6, 1);
      const env = envAR(d, 0.012, 0.03);
      addTone(x, Math.round(t * sr), d, sr, (u) => f0 + (f1 - f0) * u + bend * 4 * u * (1 - u), (u) => env(u) * a, [1, 0.12, 0.03], { vibRate: r.range(28, 45), vibDepth: r.range(40, 110) });
      t += d + r.range(0.025, 0.09);
    }
  } else if (sp === 'sparrow') {  // 麻雀: a few harmonic chirps falling in pitch
    const notes = r.int(2, 5);
    for (let i = 0; i < notes; i++) {
      const d = r.range(0.045, 0.075), f0 = r.range(4300, 5200), f1 = r.range(3000, 3600), a = r.range(0.5, 1);
      const env = envAR(d, 0.006, 0.02);
      addTone(x, Math.round(t * sr), d, sr, (u) => f0 + (f1 - f0) * u + 300 * 4 * u * (1 - u), (u) => env(u) * a, [1, 0.3, 0.1]);
      t += d + r.range(0.1, 0.28);
    }
  } else if (sp === 'dove') {     // 珠颈斑鸠: ku-ku-kuuu, ku (low, breathy)
    const base = r.range(470, 540), durs = [0.16, 0.2, 0.5, 0.22].map((d) => d * r.range(0.85, 1.15)), gaps = [0.08, 0.06, 0.3];
    durs.forEach((d, i) => {
      const env = envAR(d, 0.04, 0.08, 1.5), long = i === 2;
      addTone(x, Math.round(t * sr), d, sr, (u) => base * (long ? 1.0 + 0.05 * Math.sin(Math.PI * u) - 0.08 * u : 1.02 - 0.06 * u),
        (u) => env(u) * (1 + 0.1 * Math.sin(TAU * 18 * u * d)) * (long ? 1 : 0.85), [1, 0.22, 0.07]);
      t += d + (gaps[i] ?? 0) * r.range(0.8, 1.2);
    });
    lp1(x, 1600, sr);
  } else {                        // 乌鸫 blackbird: melodic, slurred, a twitter at the end
    const notes = r.int(5, 9);
    for (let i = 0; i < notes; i++) {
      const d = r.range(0.06, 0.2), f0 = r.range(1500, 3000), f1 = f0 * r.range(0.75, 1.35), bend = r.range(-300, 300), a = r.range(0.6, 1);
      const env = envAR(d, 0.01, 0.03);
      addTone(x, Math.round(t * sr), d, sr, (u) => f0 + (f1 - f0) * u + bend * 4 * u * (1 - u), (u) => env(u) * a, [1, 0.08]);
      t += d + r.range(0.02, 0.08);
    }
    for (let i = r.int(2, 4); i > 0; i--) {
      const d = r.range(0.025, 0.04), f0 = r.range(4000, 6000), env = envAR(d, 0.004, 0.01);
      addTone(x, Math.round(t * sr), d, sr, (u) => f0 * (1 - 0.15 * u), (u) => env(u) * 0.4, [1]);
      t += d + r.range(0.03, 0.06);
    }
  }
  return edgeFade(normPeak(0.8, trimTail(x))[0], sr);
}

// ------------------------------------------------------------------------------------------- frogs / insects
function frogBout(sr, r, kind) {
  const x = mono(sr, 3.0);
  const notes = kind ? r.int(2, 5) : r.int(3, 9);
  const fp = kind ? r.range(60, 90) : r.range(80, 140), F1 = kind ? r.range(900, 1200) : r.range(480, 820), F2 = F1 * r.range(2.1, 2.8);
  const nd = kind ? r.range(0.12, 0.2) : r.range(0.06, 0.12), ioi = kind ? r.range(0.28, 0.45) : r.range(0.13, 0.28);
  let t = 0.01;
  for (let i = 0; i < notes; i++) {
    const pulses = Math.max(2, Math.floor(nd * fp)), drift = 1 - 0.015 * i;
    for (let p = 0; p < pulses; p++) {
      const u = p / (pulses - 1), env = Math.sin(Math.PI * Math.min(1, u * 1.1)) ** 0.6;
      addModes(x, Math.round((t + p / fp) * sr), [
        { f: F1 * drift * (1 + 0.01 * r.gauss()), tau: 0.0045, a: 1, ph: r() * TAU },
        { f: F2 * drift, tau: 0.0022, a: 0.5, ph: r() * TAU },
        { f: F1 * 0.5, tau: 0.006, a: 0.25 },
      ], sr, env * (0.8 + 0.2 * r()));
    }
    t += ioi * r.range(0.92, 1.08);
    if (t > 2.6) break;
  }
  return edgeFade(normPeak(0.8, trimTail(x))[0], sr);
}
function cricketLoop(sr, seed, kind) {
  const r = rng(seed), sec = r.range(6.5, 9), X = mono(sr, sec), n = X.length;
  const pulse = (t0, d, f, a) => { const env = envAR(d, d * 0.3, d * 0.4); addTone(X, Math.round(t0 * sr), d, sr, (u) => f * (1 - 0.01 * u), (u) => env(u) * a, [1, 0.06], { wrap: true }); };
  let t = r.range(0, 0.3);
  if (kind === 0) {          // 蟋蟀: chirps of 3–4 pulses
    const fc = r.range(4500, 5100), gap = r.range(0.42, 0.62);
    while (t < sec - 0.2) { const np = r.int(3, 4); for (let p = 0; p < np; p++) pulse(t + p * 0.028, 0.014, fc * (1 - 0.004 * p), 0.8 + 0.2 * r()); t += gap * r.range(0.92, 1.08); if (r() < 0.06) t += r.range(0.5, 1.5); }
  } else if (kind === 1) {   // 油葫芦-like trill bursts
    const fc = r.range(3900, 4300);
    while (t < sec - 0.5) { const end = Math.min(sec - 0.1, t + r.range(1.4, 3)); for (; t < end; t += 0.022) pulse(t, 0.009, fc, 0.7 + 0.3 * r()); t += r.range(0.6, 1.6); }
  } else if (kind === 2) {   // 金钟儿 bell cricket: ringing AM notes
    const fc = r.range(4100, 4400);
    while (t < sec - 0.5) {
      const d = r.range(0.25, 0.4), am = r.range(85, 110), env = envAR(d, 0.02, 0.08);
      addTone(X, Math.round(t * sr), d, sr, (u) => fc * (1 - 0.02 * u), (u) => env(u) * (0.5 + 0.5 * Math.sin(TAU * am * u * d)) ** 2, [1, 0.05], { wrap: true });
      t += r.range(1.1, 2.0);
    }
  } else {                   // 纺织娘 katydid: zi-zi-zi bouts (noise band 7–8 kHz)
    const c = biquad('bandpass', r.range(7000, 8200), 2, sr);
    while (t < sec - 0.5) {
      const k = r.int(6, 12);
      for (let i = 0; i < k; i++) { const g = new Float32Array(Math.round(0.03 * sr)); for (let j = 0; j < g.length; j++) g[j] = (r() * 2 - 1) * Math.sin(Math.PI * j / g.length); filt(g, c); stampMono(X, Math.round((t + i / 5.5) * sr), g, 0.8); }
      t += k / 5.5 + r.range(1, 3);
    }
  }
  void n;
  return normPeak(0.6, X)[0];
}

// ------------------------------------------------------------------------------------------- temple bell (modal)
const BELL = {   // large bronze 梵钟 struck by a wooden beam: inharmonic partials, doublets beating, long decays
  ratio: [0.5, 1.0, 1.38, 1.83, 2.41, 2.95, 3.53, 4.27, 5.03, 5.87, 6.62],
  amp: [0.55, 1.0, 0.6, 0.5, 0.42, 0.3, 0.22, 0.15, 0.1, 0.07, 0.05],
  t60: [30, 22, 16, 12, 9, 7, 5.5, 4, 3, 2.4, 1.8],
};
function bellVoice(sr, seed) {
  const r = rng(seed), sec = 24, x = mono(sr, sec);
  const f1 = r.range(128, 142);   // strike note; the hum an octave below
  BELL.ratio.forEach((k, j) => {
    const f = f1 * k * (1 + 0.004 * r.gauss()), d = r.range(0.0015, 0.006), tau = BELL.t60[j] / 6.9, a = BELL.amp[j] * r.range(0.85, 1.1);
    addModes(x, 0, [
      { f: f * (1 - d / 2), tau, a: a * 0.55, att: j === 0 ? 0.012 : 0.004, ph: r() * TAU },
      { f: f * (1 + d / 2), tau: tau * r.range(0.9, 1.1), a: a * 0.45, att: j === 0 ? 0.012 : 0.004, ph: r() * TAU },
    ], sr, 1);
  });
  addBurst(x, 0, 0.02, sr, 0.25, r, biquad('lowpass', 400, 0.7, sr));   // the wooden beam's thud
  lp1(x, 1300, sr); lp1(x, 1700, sr);                                  // far away: air + walls take the highs
  const y = new Float32Array(x);                                        // echoes off the town / hills
  const e1 = Math.round(0.45 * sr), e2 = Math.round(1.3 * sr);
  const z = lp1(new Float32Array(x), 600, sr);
  for (let i = 0; i < x.length; i++) { if (i >= e1) y[i] += 0.22 * z[i - e1]; if (i >= e2) y[i] += 0.08 * z[i - e2]; }
  edgeFade(y, sr, 0.003, 1.5);
  return normPeak(0.8, y)[0];
}

// ------------------------------------------------------------------------------------------- impulse responses
function roomIR(sr) {   // timber hall: wood + plaster + paper, open front (RT60 ~0.55 s)
  const r = rng(501), n = Math.round(0.7 * sr), L = new Float32Array(n), R = new Float32Array(n);
  const taps = [[0.0068, 0.5, 0], [0.0091, 0.45, 1], [0.0127, 0.35, 0], [0.0158, 0.4, 1], [0.0209, 0.3, 0], [0.0238, 0.28, 1], [0.031, 0.2, 0], [0.034, 0.2, 1], [0.043, 0.14, 0], [0.047, 0.13, 1]];
  for (const [t, a, c] of taps) { const i = Math.round(t * sr); (c ? R : L)[i] += a; (c ? L : R)[i + Math.round(0.0011 * sr)] += a * 0.35; }
  const tau = 0.55 / 6.9, s0 = Math.round(0.018 * sr);
  for (const X of [L, R]) for (let i = s0; i < n; i++) { const t = (i - s0) / sr; X[i] += (r() * 2 - 1) * 0.16 * Math.exp(-t / tau) * Math.min(1, t / 0.006); }
  for (const X of [L, R]) { filt(X, biquad('lowpass', 4200, 0.6, sr)); filt(X, biquad('highpass', 120, 0.7, sr)); }
  return toBuffer(sr, ...normEnergy(1, L, R));
}
function yardIR(sr) {   // walled garden: sparse wall slaps + a thin diffuse tail (RT60 ~0.9 s)
  const r = rng(502), n = Math.round(1.4 * sr), L = new Float32Array(n), R = new Float32Array(n);
  for (let k = 0; k < 14; k++) { const t = r.range(0.022, 0.11), i = Math.round(t * sr); const a = r.range(0.12, 0.3) * (1 - t * 4); (r() < 0.5 ? L : R)[i] += a; }
  const tau = 0.9 / 6.9, s0 = Math.round(0.03 * sr);
  for (const X of [L, R]) for (let i = s0; i < n; i++) { const t = (i - s0) / sr; X[i] += (r() * 2 - 1) * 0.06 * Math.exp(-t / tau) * Math.min(1, t / 0.02); }
  for (const X of [L, R]) { filt(X, biquad('lowpass', 3000, 0.6, sr)); filt(X, biquad('highpass', 150, 0.7, sr)); }
  return toBuffer(sr, ...normEnergy(1, L, R));
}

// ------------------------------------------------------------------------------------------- the bank
async function makeBank(sr) {
  const t0 = performance.now();
  const B = { sampleRate: sr, drips: {}, birds: {}, koi: {} };
  const st = (chs) => toBuffer(sr, ...chs);
  const tame = (chs) => normRms(0.1, ...softClip(0.3, ...chs));   // textures: crest factor <= ~12 dB
  const steps = [
    () => { B.wash = st(bedWash(sr)); B.hiss = st(bedHiss(sr)); },
    () => { B.tiles = st(tame(bedTiles(sr))); },
    () => { B.leaves = st(tame(bedLeaves(sr))); },
    () => { B.pond = st(tame(bedPond(sr))); },
    () => { B.paving = st(tame(bedPaving(sr))); },
    () => { B.roofUnder = st(tame(bedRoofUnder(sr))); },
    () => { B.air = st(bedAir(sr)); },
    () => { B.rustle = st(bedRustle(sr, 91, 3200, 0.6, 28, 0.025, 0.16, 0)); },
    () => { B.bambooRustle = st(bedRustle(sr, 93, 5500, 0.8, 55, 0.01, 0.07, 0.22)); },
    () => {
      for (const [kind, seed] of [['stone', 601], ['puddle', 602], ['pond', 603], ['soft', 604], ['tile', 605]]) {
        const r = rng(seed); B.drips[kind] = [];
        for (let i = 0; i < 6; i++) B.drips[kind].push(toBuffer(sr, dripVoice(sr, r, kind)));
      }
    },
    () => {   // the many far drips: a stereo bed made of the drip voices themselves
      const r = rng(611), n = Math.round(9.3 * sr), L = new Float32Array(n), R = new Float32Array(n);
      const kinds = ['stone', 'stone', 'puddle', 'soft', 'pond', 'tile'];
      for (let k = 0; k < 9.3 * 30; k++) {
        const g = B.drips[r.pick(kinds)][r.int(0, 5)].getChannelData(0);
        stamp(L, R, Math.floor(r() * n), g, r(), 0.15 + 0.85 * Math.pow(r(), 1.8));
      }
      lp1(L, 5000, sr); lp1(R, 5000, sr);
      B.dripsFar = st(tame([L, R]));
    },
    () => {
      B.banana = [bananaLoop(sr, 701, 8.0), bananaLoop(sr, 702, 8.6), bananaLoop(sr, 703, 9.4)].map((x) => toBuffer(sr, x));
      const r = rng(704); B.bananaTap = [];
      for (let i = 0; i < 6; i++) B.bananaTap.push(toBuffer(sr, energyTo(edgeFade(bananaTap(sr, r, r.range(170, 420)), sr, 0.0005, 0.01), 219 * (sr / 48000), 1.2)));   // r4 mean energy
    },
    () => { B.lap = toBuffer(sr, lapLoop(sr)); },
    () => { B.koi.gulp = []; B.koi.splash = []; },   // r6: silent koi
    () => {
      const counts = { bulbul: 5, sparrow: 3, dove: 3, blackbird: 3 };
      let s = 901;
      for (const [sp, k] of Object.entries(counts)) { const r = rng(s++); B.birds[sp] = []; for (let i = 0; i < k; i++) B.birds[sp].push(toBuffer(sr, birdPhrase(sr, r, sp))); }
    },
    () => { const r = rng(951); B.frogs = []; for (let i = 0; i < 6; i++) B.frogs.push(toBuffer(sr, frogBout(sr, r, i % 3 === 2 ? 1 : 0))); },
    () => { B.crickets = [0, 1, 2, 3].map((k) => toBuffer(sr, cricketLoop(sr, 971 + k, k))); },
    () => { B.bell = [toBuffer(sr, bellVoice(sr, 991))]; },
    () => { B.bell.push(toBuffer(sr, bellVoice(sr, 992))); },
    () => { B.irRoom = roomIR(sr); B.irYard = yardIR(sr); },
  ];
  for (const s of steps) { s(); await tick(); }
  B.ms = Math.round(performance.now() - t0);
  return B;
}

const cache = new Map();
/** the bank for a sample rate (built once, cached; a Promise) */
export function getBank(sr = 48000) {
  if (!cache.has(sr)) cache.set(sr, makeBank(sr));
  return cache.get(sr);
}
export { scale };
