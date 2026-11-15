// Procedural rain ambience (WebAudio), OFF by default; toggled by a 「声」 button in #bar.
// Layers: soft high hiss (pink noise), distant body (brown noise), fine patter (pre-rendered sparse
// ticks, stereo), and individually scheduled eave-drip "plinks" that continue in 雨歇.
// Everything follows env.rain; under a roof the rain layers are muffled (low-pass), drips stay clear.

function noiseBuffer(ac, seconds, kind, seed = 1) {
  const n = Math.floor(ac.sampleRate * seconds);
  const buf = ac.createBuffer(2, n, ac.sampleRate);
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 * 2 - 1; };
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < n; i++) {
      const w = rnd();
      if (kind === 'pink') {
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
      } else { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    }
    // crossfade the loop seam
    const f = Math.floor(ac.sampleRate * 0.05);
    for (let i = 0; i < f; i++) { const k = i / f; d[n - f + i] = d[n - f + i] * (1 - k) + d[i] * k; }
  }
  return buf;
}

function patterBuffer(ac, seconds, rate, seed = 7) {
  const n = Math.floor(ac.sampleRate * seconds);
  const buf = ac.createBuffer(2, n, ac.sampleRate);
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const count = Math.floor(seconds * rate);
  for (let k = 0; k < count; k++) {
    const t0 = Math.floor(rnd() * (n - 2000));
    const f = 1800 + rnd() * 5200, dur = 0.002 + rnd() * 0.009, amp = Math.pow(rnd(), 2.2) * 0.32;
    const pan = rnd(), m = Math.floor(dur * ac.sampleRate);
    for (let i = 0; i < m; i++) {
      const t = i / ac.sampleRate;
      const v = Math.sin(2 * Math.PI * f * t * (1 + 0.6 * t / dur)) * Math.exp(-t / (dur * 0.3)) * amp + (rnd() * 2 - 1) * amp * 0.25 * Math.exp(-t / 0.0008);
      L[t0 + i] += v * (1 - pan); R[t0 + i] += v * pan;
    }
  }
  return buf;
}

export class RainAudio {
  constructor(ctx) {
    this.ctx = ctx;
    this.ac = null;
    this.on = false;
    this.nextDrip = 0;
    this.btn = null;
    this._mountButton();
  }

  _mountButton() {
    const bar = document.getElementById('bar');
    if (!bar || document.getElementById('bSound')) return;
    const sep = document.createElement('div'); sep.className = 'sep';
    const b = document.createElement('button');
    b.className = 'btn'; b.id = 'bSound'; b.textContent = '声'; b.title = '雨声（开 / 关）';
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => this.toggle();
    bar.appendChild(sep); bar.appendChild(b);
    this.btn = b;
  }

  _init() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    const ac = this.ac = new AC();
    this.master = ac.createGain(); this.master.gain.value = 0;
    this.master.connect(ac.destination);
    // rain bus (muffled indoors)
    this.rainBus = ac.createGain();
    this.muffle = ac.createBiquadFilter(); this.muffle.type = 'lowpass'; this.muffle.frequency.value = 16000; this.muffle.Q.value = 0.4;
    this.rainBus.connect(this.muffle); this.muffle.connect(this.master);
    const loop = (buf, rate = 1) => { const s = ac.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; s.start(); return s; };
    // hiss
    const hiss = loop(noiseBuffer(ac, 7.3, 'pink', 3));
    const hbp = ac.createBiquadFilter(); hbp.type = 'bandpass'; hbp.frequency.value = 4200; hbp.Q.value = 0.35;
    const hhs = ac.createBiquadFilter(); hhs.type = 'highshelf'; hhs.frequency.value = 7000; hhs.gain.value = -6;
    this.hissG = ac.createGain(); this.hissG.gain.value = 0;
    hiss.connect(hbp); hbp.connect(hhs); hhs.connect(this.hissG); this.hissG.connect(this.rainBus);
    // distant body
    const body = loop(noiseBuffer(ac, 9.1, 'brown', 11));
    const blp = ac.createBiquadFilter(); blp.type = 'lowpass'; blp.frequency.value = 650; blp.Q.value = 0.3;
    this.bodyG = ac.createGain(); this.bodyG.gain.value = 0;
    body.connect(blp); blp.connect(this.bodyG); this.bodyG.connect(this.rainBus);
    // patter (two decorrelated loops)
    this.patG = ac.createGain(); this.patG.gain.value = 0;
    const p1 = loop(patterBuffer(ac, 8.7, 140, 5)), p2 = loop(patterBuffer(ac, 11.3, 90, 9), 0.93);
    const php = ac.createBiquadFilter(); php.type = 'highpass'; php.frequency.value = 900;
    p1.connect(php); p2.connect(php); php.connect(this.patG); this.patG.connect(this.rainBus);
    // drips bus (not muffled: the nearest eave is always audible)
    this.dripG = ac.createGain(); this.dripG.gain.value = 0.9; this.dripG.connect(this.master);
    // a touch of space for the drips
    const dl = ac.createDelay(0.5); dl.delayTime.value = 0.083;
    const fb = ac.createGain(); fb.gain.value = 0.22;
    const dlp = ac.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2500;
    this.dripG.connect(dl); dl.connect(dlp); dlp.connect(fb); fb.connect(dl); dlp.connect(this.master);
    this.nextDrip = ac.currentTime + 0.3;
    return true;
  }

  toggle() {
    if (!this.ac && !this._init()) return;
    this.on = !this.on;
    if (this.on) this.ac.resume?.()?.catch?.(() => {});
    const t = this.ac.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(this.on ? 0.85 : 0, t, this.on ? 0.6 : 0.25);
    if (!this.on) setTimeout(() => { if (!this.on && this.ac.state === 'running') this.ac.suspend?.()?.catch?.(() => {}); }, 1500);
    if (this.btn) { this.btn.classList.toggle('on', this.on); this.btn.setAttribute('aria-pressed', String(this.on)); }
  }

  _plink(when, near) {
    const ac = this.ac;
    const o = ac.createOscillator(), g = ac.createGain(), p = ac.createStereoPanner();
    const f0 = 900 + Math.random() * 1500;
    const dur = 0.035 + Math.random() * 0.05;
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, when);
    o.frequency.exponentialRampToValueAtTime(f0 * (1.5 + Math.random() * 0.6), when + dur);
    const amp = (near ? 0.2 : 0.07) * (0.4 + Math.random() * 0.6);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(amp, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    p.pan.value = (Math.random() * 2 - 1) * (near ? 0.5 : 0.9);
    o.connect(g); g.connect(p); p.connect(this.dripG);
    o.start(when); o.stop(when + dur + 0.02);
    // impact tick
    if (Math.random() < 0.6) {
      const n = ac.createBufferSource();
      if (!this._tick) { const b = ac.createBuffer(1, 256, ac.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < 256; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / 30); this._tick = b; }
      n.buffer = this._tick;
      const tg = ac.createGain(); tg.gain.value = amp * 0.6;
      const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2500 + Math.random() * 3000; bp.Q.value = 1.2;
      n.connect(bp); bp.connect(tg); tg.connect(p); n.start(when - 0.001);
    }
  }

  update(dt, env) {
    if (!this.ac || !this.on) return;
    const ac = this.ac, t = ac.currentTime, rain = env.rain;
    const r = Math.pow(rain, 0.8);
    this.hissG.gain.setTargetAtTime(0.42 * r, t, 0.5);
    this.bodyG.gain.setTargetAtTime(0.24 * r + 0.02, t, 0.5);
    this.patG.gain.setTargetAtTime(0.8 * r, t, 0.5);
    // under a roof: muffled rain on the tiles above
    const cam = this.ctx.camera.position;
    const inside = this.ctx.rainOcc ? this.ctx.rainOcc.sheltered(cam.x, cam.y, cam.z, 0.3) : false;
    this.muffle.frequency.setTargetAtTime(inside ? 1400 : 16000, t, 0.4);
    // eave drips: irregular, continue after the rain (slower)
    const mean = 0.28 / (0.35 + 0.65 * rain);
    while (this.nextDrip < t + 0.25) {
      if (this.nextDrip >= t - 0.05) this._plink(this.nextDrip, Math.random() < 0.3);
      this.nextDrip += -Math.log(1 - Math.random() * 0.999) * mean;
    }
  }
}
