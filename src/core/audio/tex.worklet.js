// =============================================================================
//  audio/tex.worklet.js — 声音 v7 (r7, ?sndv=7): live texture generator (AudioWorkletProcessor 'r7tex'). The rain
//  textures are not loops any more: every layer draws grains (short shaped-noise bursts synthesised by bank7.js) from a
//  large pool at random times, sizes and positions, at a rate that follows the rain / gust state (AudioParams), so the
//  texture never repeats and a rain swell or a gust changes the drop DENSITY and size, as in a field recording.
//  Self-contained (no imports), deterministic for a given seed (the offline film is reproducible).
//  kinds:
//    'grain'    pool of mono grains; Poisson arrivals (rate x param 'rate'); per grain: amplitude a ~ u^ampPow, playback
//               speed (size), pan p in [-spread, spread] -> virtual near-coincident pair gains + a time offset of up to
//               `itd` s between the channels on the grain's low band (o.lo / o.hi: each grain low- / high-passed at
//               1 kHz, power complementary). The split channel's highs come from the neighbouring grain of the pool
//               (same size class, independent noise):
//               as a spaced pair in diffuse rain, the highs are decorrelated (no comb in the mono sum, which a full-band
//               offset gives every grain: a tonal bump at 1 / itd that the r6 detector flags) and the lows keep the
//               time difference that localises them. outputs 1 (mono) or 2 channels.
//    'flutter'  wind in leaves / bamboo: band-limited noise (pink -> biquads) x an envelope of overlapping Hann bumps
//               arriving at rate x param 'rate' (gusts = more and stronger bumps); partly independent per channel.
//  AudioParams (k-rate): rate (density multiplier), size (0..1: larger / slower grains), gain.
// =============================================================================
/* global sampleRate, currentFrame, registerProcessor, AudioWorkletProcessor */

function rng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class GrainLayer {
  constructor(o, sr) {
    this.pool = o.pool;                       // Float32Array[] (mono grains)
    this.lo = o.lo || null;                   // Float32Array[] low / high band of each grain (2-channel pools)
    this.hi = o.hi || null;
    this.sizes = o.sizes || null;             // optional 0..1 size class per pool grain (sorted pools: small -> large)
    this.base = o.rate;                       // grains / s at rate = 1
    this.ampPow = o.ampPow ?? 2;
    this.ampMin = o.ampMin ?? 0.08;
    this.spread = o.spread ?? 0.9;
    this.itd = Math.round((o.itd ?? 0.00035) * sr);
    this.speed = o.speed ?? [0.88, 1.14];     // playback speed range (pitch / size of a drop)
    this.ch = o.channels ?? 2;
    this.r = rng(o.seed);
    this.next = this.r() * 0.05 * sr;          // samples until the next arrival
    this.act = [];                             // active grains
    this.cap = o.cap ?? 256;
  }
  spawn(at, size) {
    const r = this.r, P = this.pool;
    // pick a grain: with a size class, bias the pick toward larger grains as `size` grows
    let k;
    if (this.sizes) { const u = Math.pow(r(), 1.6 - 1.2 * size); k = Math.min(P.length - 1, Math.floor(u * P.length)); }
    else k = Math.floor(r() * P.length) % P.length;
    const g = P[k], lo = this.lo ? this.lo[k] : null;
    const k2 = (k ^ 1) < P.length ? k ^ 1 : Math.max(0, k - 1), g2 = P[k2], hi2 = this.hi ? this.hi[k2] : null;   // highs of the split channel
    const a = this.ampMin + (1 - this.ampMin) * Math.pow(r(), this.ampPow);
    const sp = this.speed[0] + (this.speed[1] - this.speed[0]) * r();
    const inc = sp * (1 + 0.12 * (0.5 - size));   // larger drops: a little slower / lower
    const p = (r() * 2 - 1) * this.spread;         // -1 (left) .. 1 (right)
    // virtual pair: two cardioids at +-55 deg (p = sin(azimuth)), plus a time offset
    const az = Math.asin(Math.max(-1, Math.min(1, p)));
    const gL = 0.5 + 0.5 * Math.cos(az + 0.96), gR = 0.5 + 0.5 * Math.cos(az - 0.96);
    const d = Math.round(Math.abs(p) * this.itd);
    if (this.act.length >= this.cap) this.act.shift();
    this.act.push({ g, lo: hi2 ? lo : null, hi2, sc: p > 0 ? 0 : 1, t: at, inc, aL: a * gL, aR: a * gR, dL: p > 0 ? d : 0, dR: p < 0 ? d : 0, aM: a, len: Math.max(g.length, g2.length) / inc });
  }
  render(outs, n, f0, rate, size, gain) {
    const sr = sampleRate, lam = Math.max(0, this.base * rate) / sr;
    // arrivals in this block (exponential inter-arrival times)
    if (lam > 0) {
      while (this.next < n) { this.spawn(f0 + this.next, size); this.next += -Math.log(1 - this.r() * 0.999999) / lam; }
      this.next -= n;
    } else this.next = Math.max(0, this.next - n);
    const L = outs[0], R = this.ch > 1 ? outs[1] : null, A = this.act;
    for (let j = A.length - 1; j >= 0; j--) {
      const q = A[j], g = q.g, gl = g.length - 1;
      if (R) {
        for (let c = 0; c < 2; c++) {
          const X = c ? R : L, amp = (c ? q.aR : q.aL) * gain, dc = c ? q.dR : q.dL, lo = q.lo;
          if (lo && c === q.sc) {   // split channel: highs of the neighbour grain at q.t, own lows at q.t + dc
            const h = q.hi2, gl2 = h.length - 1, t1 = q.t + dc;
            const i0 = Math.max(0, Math.ceil(q.t - f0)), i1 = Math.min(n, Math.floor(t1 + q.len - f0) + 1);
            for (let i = i0; i < i1; i++) {
              let v = 0;
              const x = (f0 + i - q.t) * q.inc, k = x | 0;
              if (k < gl2) { const fr = x - k; v += h[k] + (h[k + 1] - h[k]) * fr; }
              const x2 = (f0 + i - t1) * q.inc;
              if (x2 >= 0) { const k2 = x2 | 0; if (k2 < gl) { const fr2 = x2 - k2; v += lo[k2] + (lo[k2 + 1] - lo[k2]) * fr2; } }
              X[i] += amp * v;
            }
            continue;
          }
          const t0 = q.t + dc;
          let i0 = Math.max(0, Math.ceil(t0 - f0)); const i1 = Math.min(n, Math.floor(t0 + q.len - f0) + 1);
          for (let i = i0; i < i1; i++) {
            const x = (f0 + i - t0) * q.inc; const k = x | 0; if (k >= gl) break;
            const fr = x - k; X[i] += amp * (g[k] + (g[k + 1] - g[k]) * fr);
          }
        }
      } else {
        const amp = q.aM * gain, t0 = q.t;
        let i0 = Math.max(0, Math.ceil(t0 - f0)); const i1 = Math.min(n, Math.floor(t0 + q.len - f0) + 1);
        for (let i = i0; i < i1; i++) {
          const x = (f0 + i - t0) * q.inc; const k = x | 0; if (k >= gl) break;
          const fr = x - k; L[i] += amp * (g[k] + (g[k + 1] - g[k]) * fr);
        }
      }
      if (f0 + n > q.t + q.len + this.itd + 2) A.splice(j, 1);
    }
  }
}

class FlutterLayer {
  // wind in foliage: pink noise -> biquads (o.coefs) x envelope (floor + Hann bumps); c = common bumps, eL / eR per side
  constructor(o, sr) {
    this.r = rng(o.seed);
    this.coefs = o.coefs || [];
    this.z = [0, 1].map(() => this.coefs.map(() => [0, 0]));
    this.pk = [0, 1].map(() => new Float64Array(7));
    this.base = o.rate; this.d0 = o.d0 * sr; this.d1 = o.d1 * sr; this.pw = o.pw ?? 1.6; this.floor = o.floor ?? 0.06;
    this.side = o.side ?? 0.6;                 // share of the bumps that are per-channel
    this.bumps = [];                           // { t, len, a, c: -1 both | 0 | 1 }
    this.next = 0; this.norm = o.norm ?? 1;
  }
  noise(c) {
    const b = this.pk[c], w = this.r() * 2 - 1;
    b[0] = 0.99886 * b[0] + w * 0.0555179; b[1] = 0.99332 * b[1] + w * 0.0750759; b[2] = 0.969 * b[2] + w * 0.153852;
    b[3] = 0.8665 * b[3] + w * 0.3104856; b[4] = 0.55 * b[4] + w * 0.5329522; b[5] = -0.7616 * b[5] - w * 0.016898;
    const v = (b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362) * 0.11; b[6] = w * 0.115926;
    let y = v;
    const Z = this.z[c];
    for (let k = 0; k < this.coefs.length; k++) {
      const q = this.coefs[k], s = Z[k], o = q.b0 * y + s[0];
      s[0] = q.b1 * y - q.a1 * o + s[1]; s[1] = q.b2 * y - q.a2 * o; y = o;
    }
    return y;
  }
  render(outs, n, f0, rate, size, gain) {
    const lam = Math.max(0, this.base * rate) / sampleRate, r = this.r;
    if (lam > 0) {
      while (this.next < n) {
        const len = this.d0 + (this.d1 - this.d0) * r(), a = Math.pow(r(), this.pw) * (0.6 + 0.8 * size);
        const u = r(), c = u < 1 - this.side ? -1 : u < 1 - this.side / 2 ? 0 : 1;
        this.bumps.push({ t: f0 + this.next, len, a, c });
        this.next += -Math.log(1 - r() * 0.999999) / lam;
      }
      this.next -= n;
    } else this.next = Math.max(0, this.next - n);
    const L = outs[0], R = outs[1] || outs[0], B = this.bumps, fl = this.floor;
    for (let i = 0; i < n; i++) {
      const f = f0 + i;
      let eL = fl, eR = fl;
      for (let j = 0; j < B.length; j++) {
        const b = B[j], x = (f - b.t) / b.len;
        if (x < 0 || x > 1) continue;
        const v = b.a * (0.5 - 0.5 * Math.cos(6.283185307 * x));
        if (b.c <= 0) eL += v;
        if (b.c !== 0) eR += v;
      }
      const k = gain * this.norm;
      L[i] += this.noise(0) * eL * k;
      if (outs[1]) R[i] += this.noise(1) * eR * k;
    }
    for (let j = B.length - 1; j >= 0; j--) if (f0 + n > B[j].t + B[j].len) B.splice(j, 1);
  }
}

class TexProc extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rate', defaultValue: 1, minValue: 0, maxValue: 64, automationRate: 'k-rate' },
      { name: 'size', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'gain', defaultValue: 1, minValue: 0, maxValue: 64, automationRate: 'k-rate' },
    ];
  }
  constructor(opts) {
    super();
    const o = opts.processorOptions;
    this.layer = o.kind === 'flutter' ? new FlutterLayer({ ...o, norm: 1 }, sampleRate) : new GrainLayer(o, sampleRate);
    this.norm = o.norm ?? 1;     // gain for RMS 0.1 per channel at rate 1 (bank7)
    this.clip = o.clip ?? 0;     // soft ceiling (tanh) at clip x 0.1 x gain: rounds off the rare extreme grain (v6 beds: 0.3)
    this.f = 0;
    this.port.onmessage = (e) => { if (e.data === 'stop') this.dead = true; };
  }
  process(_in, outputs, P) {
    if (this.dead) return false;
    const out = outputs[0], n = out[0].length, gain = P.gain[0];
    if (gain <= 0 && !this.clip) { this.layer.render(out, n, this.f, P.rate[0], P.size[0], 0); this.f += n; return true; }
    this.layer.render(out, n, this.f, P.rate[0], P.size[0], this.norm * gain);
    if (this.clip && gain > 0) {   // soft knee: linear below K = C / 2, tanh above, never past C
      const C = this.clip * 0.1 * gain, K = C * 0.5, W = C - K;
      for (const X of out) for (let i = 0; i < n; i++) { const v = X[i], a = v < 0 ? -v : v; if (a > K) X[i] = (v < 0 ? -1 : 1) * (K + W * Math.tanh((a - K) / W)); }
    }
    this.f += n;
    return true;
  }
}
registerProcessor('r7tex', TexProc);
