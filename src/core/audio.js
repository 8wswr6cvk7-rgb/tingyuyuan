// =============================================================================
//  声音 — the garden's ambient sound (round 4). Quiet and restrained (安静、内敛): fine rain on tiles, leaves, 芭蕉,
//  the pond and the paving; eave drips that land with the visible drops; wind in bamboo and leaves; sparse birds by
//  day, frogs and insects at dusk and night; a far temple bell now and then. Everything is
//  synthesised with the Web Audio API (no external assets): see audio/bank.js.
//  r6: every water sound (rain on the pond / paving, drips, lapping) is shaped noise — no bubbles, plinks, gulps or
//  gurgles (client: "水声有吐泡泡的声音，去掉"); the koi are silent. Live and offline share the same bank and engine.
// =============================================================================
//  Files: audio/dsp.js (DSP toolkit), audio/bank.js (synthesis of every sound -> AudioBuffers), audio/scene.js
//  (what the listener is near: roofs, canopies, bamboo, pond, paving, interior, shelter, drip emitters),
//  audio/engine.js (node graph: beds, HRTF sources, interior muffling + early reflections, limiter; events),
//  audio/offline.js (renderOffline: OfflineAudioContext film track, deterministic).
//
//  API (ctx.sound):
//    enabled / volume (0..1) / running        toggle() · setEnabled(bool) · setVolume(v)
//    renderOffline(opts) -> Promise<AudioBuffer>   (the video mode's documented hook; see audio/offline.js)
//    renderOffline(startTimeSec, durationSec, sampleRate, cameraPath)   (positional form)
//    analyze([x,y,z]) -> what the listener hears around a point (debug)    stats() -> live counters
//  UI: 「声音」 button + volume slider in #bar (index.html, ids bSound / sVol); key M toggles. The choice is kept in
//  localStorage ('tingyu.sound.v1'). Browsers allow audio only after a user gesture: when enabled (the default)
//  the sound fades in at the first click / key press on the page.
//  Listener: the camera in 漫游 and 运镜; in 环视 the orbit target (the spot you look at, 1.7 m up) facing the view,
//  slightly more distant-sounding the further out you orbit. While the 视频 mode renders, the live sound is ducked.
//  The weather module's old RainAudio (modules/weather/audio.js, 「声」 button) stays dormant: it mounts its button
//  only when #bSound does not exist.
//  URL: ?sound=0 disables the live sound entirely (renderOffline still works). Debug (r6): ?soundsolo=a,b keeps only
//  those beds / event kinds in the live mix (like renderOffline's o.solo); ctx.sound.capture(sec) records the live mix.
//  r7: the "field recording" mix (sound v7: audio/bank7.js, engine7.js, offline7.js, space.js, tex.worklet.js) is the
//  default since 11-05 (client decision), live AND film (renderOffline: o.sndv, default = the page's version).
//  ?sndv=6 restores the r6 sound everywhere (audio/version.js). The v7 film is MEASURED and normalised to -23 LUFS
//  (11-09, audio/offline7.js); ?sndnorm=0 restores the 11-05 fixed film gain (FILM_DB).

import { soundVersion } from './audio/version.js';

const LS_KEY = 'tingyu.sound.v1';
const LOOK = 0.3;   // live scheduling look-ahead (s)

export function createSound(ctx) {
  let prefs = { on: true, vol: 0.8 };
  try { const s = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); if (s && typeof s === 'object') prefs = { on: s.on !== false, vol: Number.isFinite(+s.vol) ? Math.min(1, Math.max(0, +s.vol)) : 0.8 }; } catch { /* storage blocked */ }
  const save = () => { try { localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch { /* storage blocked */ } };
  const liveAllowed = !ctx.isShot && ctx.params.get('sound') !== '0';
  const SNDV = soundVersion(ctx.params.get('sndv'));   // r7: sound version (7 = field recording, the default; ?sndv=6 = r6)

  let ac = null, E = null, probe = null, starting = null, modsP = null, gestured = false;
  const loadMods = () => (modsP ||= Promise.all([import('./audio/bank.js'), import('./audio/engine.js'), import('./audio/scene.js'), import('./audio/dsp.js'),
    SNDV >= 7 ? Promise.all([import('./audio/bank7.js'), import('./audio/engine7.js'), import('./audio/space.js'), import('./audio/offline7.js')]) : null])
    .then(([bank, engine, scene, dsp, v7]) => ({ bank, engine, scene, dsp, v7: v7 && { bank: v7[0], engine: v7[1], space: v7[2], offline: v7[3] } })));
  const getProbe = async () => { const M = await loadMods(); return (probe ||= M.scene.createProbe(ctx)); };

  // ---------------------------------------------------------------- live state
  const L = { S: null, nextA: 0, tauSched: null, evSched: 0, R: null, lastTick: 0, outTarget: -1, drips: 0, events: 0, near: [] };
  const v3 = (x, y, z) => ({ x, y, z });
  function livePose() {
    const cam = ctx.camera, rig = ctx.rig;
    const e = cam.matrixWorld.elements;
    let fwd = v3(-e[8], -e[9], -e[10]), up = v3(e[4], e[5], e[6]);
    if (rig?.mode === 'orbit' && rig.orbit?.target) {
      const tg = rig.orbit.target, d = cam.position.distanceTo(tg);
      const h = Math.hypot(fwd.x, fwd.z) || 1;
      fwd = v3(fwd.x / h, 0, fwd.z / h); up = v3(0, 1, 0);
      const far = Math.min(1, Math.max(0, (d - 10) / 35));
      return { pos: v3(tg.x, tg.y + 1.7, tg.z), fwd, up, far: far * far * (3 - 2 * far) };
    }
    return { pos: v3(cam.position.x, cam.position.y, cam.position.z), fwd, up, far: 0 };
  }
  function liveState(pose) {
    const env = ctx.env, w = env.uniforms.uWind.value;
    const U = ctx.weather?.drips?.mesh?.material?.uniforms;
    const dryX = U?.uDry?.value?.x ?? 0, dryY = U?.uDry?.value?.y ?? 0;
    const S = { ...pose, day: env.day, dusk: env.dusk, night: env.night, rain: env.rain, wet: Math.min(1, Math.max(0, ((env.wetness ?? 1) - 0.45) / 0.3)) * (1 - dryY), gust: w.w, wind: w.z, dripAlive: 1 - 0.8 * dryX };
    if (L.W) {   // r7 v7: the picture's gust reaches each source with a delay along the wind; rain swells
      const u = env.uniforms.uTime?.value ?? 0, wx = w.x, wz = w.y, l = Math.hypot(wx, wz) || 1, P = pose.pos;
      const g = (uu) => 0.5 + 0.5 * Math.sin(uu * 0.23) * Math.sin(uu * 0.61 + 1.3);   // src/core/env.js
      S.gustAt = (pos) => g(u - ((pos.x - P.x) * wx + (pos.z - P.z) * wz) / l / 4);
      S.swell = L.W.swell((ac?.currentTime ?? 0) % 3000);
    }
    return S;
  }

  function tick() {
    if (!E || !ac || ac.state !== 'running') return;
    const t = ac.currentTime;
    L.lastTick = performance.now();
    const busy = !!ctx.video?.busy;
    const target = prefs.on && !busy ? prefs.vol * prefs.vol : 0;
    if (target !== L.outTarget) {
      E.out.gain.cancelScheduledValues(t);
      E.out.gain.setTargetAtTime(target, t, target > L.outTarget ? 0.9 : 0.12);
      L.outTarget = target;
    }
    if (!prefs.on || busy) { L.tauSched = null; return; }
    const pose = livePose();
    // a jump (运镜 cut, POI chip, 漫游 <-> 环视): snap the listener and the bed positions instead of sliding them
    const jump = !!L.S && (pose.pos.x - L.S.pos.x) ** 2 + (pose.pos.y - L.S.pos.y) ** 2 + (pose.pos.z - L.S.pos.z) ** 2 > 9;
    E.listener(pose, t, jump ? 'set' : 'ramp');
    if (jump || t >= L.nextA || !L.S) {
      const S = liveState(pose);
      S.A = probe.analyze(pose.pos);
      const d = probe.drips(pose.pos);
      S.dripFar = d.far; S.dripFarPos = d.farPos; L.near = d.near;
      L.S = S; L.nextA = t + 0.1;
      E.apply(S, t, jump ? 'set' : 'ramp');
    } else Object.assign(L.S, pose);
    // eave / leaf drips, on the weather module's own drip clock (they land with the visible drops)
    const U = ctx.weather?.drips?.mesh?.material?.uniforms;
    if (U?.uTau) {
      const tauNow = U.uTau.value, speed = U.uSpeed?.value ?? 1, tauEnd = tauNow + speed * LOOK;
      if (L.tauSched === null || Math.abs(L.tauSched - tauNow) > 4) L.tauSched = tauNow;
      if (tauEnd > L.tauSched && speed > 1e-4) {
        const a = Math.max(L.tauSched, tauNow);
        L.drips += E.drips(L.near, a, tauEnd, t + (a - tauNow) / speed, speed, U.uDry?.value?.x ?? 0, U.uDry?.value?.y ?? 0, 1);
        L.tauSched = tauEnd;
      }
    }
    // r6: the koi are silent (no gulps: client "水声有吐泡泡的声音，去掉"); the live fish are no longer voiced
    const fish = window.__water?.koi?.fish;
    // random sounds (birds, frogs, bell, banana drips after the rain; the silent koi process only without live fish)
    if (t + LOOK > L.evSched) {
      const a = Math.max(L.evSched, t);
      E.events(a, t + LOOK, L.S, L.R, { liveKoi: !!fish?.length });
      L.evSched = t + LOOK;
    }
  }

  // ---------------------------------------------------------------- start / stop
  function start() {
    if (!liveAllowed) return null;
    if (starting) { ac?.resume?.().catch(() => {}); return starting; }
    try { ac = new AudioContext({ latencyHint: 'playback', sampleRate: 48000 }); }
    catch { try { ac = new AudioContext(); } catch (e) { console.warn('[sound] no AudioContext', e); return null; } }
    ac.resume?.().catch(() => {});
    starting = (async () => {
      const M = await loadMods();
      probe ||= M.scene.createProbe(ctx);
      const solo = ctx.params.get('soundsolo');   // debug (r6): ?soundsolo=pond,lap,drips keeps only those layers live
      const seed = (Date.now() ^ 0x5bd1e995) >>> 0;
      if (M.v7) {   // r7: the field-recording mix
        const B = await M.v7.bank.getBank7(ac.sampleRate);
        probe._space ||= M.v7.space.createSpace(ctx);
        E = await M.v7.engine.createEngine7(ac, B, probe, probe._space, { seed, ...(solo ? { solo: solo.split(',') } : {}) });
        L.W = M.v7.offline.weatherProcess(seed, 3000);
      } else {
        const B = await M.bank.getBank(ac.sampleRate);
        E = M.engine.createEngine(ac, B, probe, solo ? { solo: solo.split(',') } : {});
      }
      L.R = M.dsp.rng(seed);
      const pose = livePose(), S = liveState(pose);
      S.A = probe.analyze(pose.pos); const d = probe.drips(pose.pos); S.dripFar = d.far; S.dripFarPos = d.farPos; L.near = d.near;
      L.S = S; E.start(S); L.evSched = ac.currentTime; L.outTarget = -1;
      api.running = true;
      tick();
      refreshUI();
      return E;
    })().catch((e) => { console.error('[sound] start failed', e); starting = null; api.running = false; });
    return starting;
  }
  let suspendTimer = 0;
  function applyEnabled() {
    refreshUI();
    if (prefs.on) { clearTimeout(suspendTimer); if (gestured) { start(); ac?.resume?.().catch(() => {}); } }
    else if (ac) { tick(); clearTimeout(suspendTimer); suspendTimer = setTimeout(() => { if (!prefs.on && ac?.state === 'running') ac.suspend().catch(() => {}); }, 900); }
  }

  // ---------------------------------------------------------------- UI (#bSound, #sVol)
  const bS = document.getElementById('bSound'), sV = document.getElementById('sVol');
  function refreshUI() {
    if (!bS) return;
    bS.classList.toggle('on', prefs.on);
    bS.setAttribute('aria-pressed', String(prefs.on));
    bS.title = prefs.on ? (api.running ? '声音：开（M）' : '声音：开 · 点击画面后响起（M）') : '声音：关（M）';
    if (sV) { sV.value = String(prefs.vol); sV.classList.toggle('off', !prefs.on); }
  }
  if (liveAllowed && bS) {
    bS.onclick = (e) => { e.stopPropagation(); gestured = true; api.toggle(); bS.blur(); };
    if (sV) {
      sV.addEventListener('input', (e) => api.setVolume(+e.target.value));
      for (const ev of ['change', 'pointerup']) sV.addEventListener(ev, (e) => e.target.blur());
    }
    // autoplay policy: start at the first user gesture when enabled
    const onGesture = (e) => {
      if (e.target === bS) return;   // the button handles itself
      gestured = true;
      if (prefs.on) start();
      for (const ev of ['pointerdown', 'keydown', 'touchstart']) removeEventListener(ev, onGesture, true);
    };
    for (const ev of ['pointerdown', 'keydown', 'touchstart']) addEventListener(ev, onGesture, true);
    addEventListener('keydown', (e) => {
      if (e.code !== 'KeyM' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const tg = e.target; if (tg && (tg.tagName === 'INPUT' && tg.type !== 'range' || tg.tagName === 'TEXTAREA' || tg.isContentEditable)) return;
      gestured = true; api.toggle();
    });
    ctx.onUpdate(() => tick());
    setInterval(() => { if (performance.now() - L.lastTick > 150) tick(); }, 100);   // frames stopped (photo mode, hidden tab)
  } else if (bS) { bS.disabled = true; bS.title = '声音不可用'; }
  if (sV && !liveAllowed) sV.disabled = true;

  const api = {
    running: false,
    get enabled() { return prefs.on; },
    get volume() { return prefs.vol; },
    toggle() { api.setEnabled(!prefs.on); },
    setEnabled(on) { prefs.on = !!on; save(); applyEnabled(); },
    setVolume(v) { prefs.vol = Math.min(1, Math.max(0, +v || 0)); save(); refreshUI(); if (E) { L.outTarget = -1; tick(); } },
    /** video hook: renderOffline({ duration, sampleRate, channels, segments, ... }) or (startSec, durSec, sampleRate, cameraPath) */
    async renderOffline(a, b, c, d) {
      let o = typeof a === 'object' && a !== null ? a : { start: +a || 0, duration: +b, sampleRate: c || 48000, cameraPath: d };
      if (o.sndv === undefined) o = { ...o, sndv: SNDV };   // r7: the film follows the page's sound version (?sndv=6 -> v6 film)
      if (o.loudness === undefined && ctx.params.get('sndnorm') === '0') o = { ...o, loudness: 'film' };   // r7: restore the fixed film gain
      const pr = await getProbe();
      const { renderOffline } = await import('./audio/offline.js');
      return renderOffline(ctx, pr, o);
    },
    async analyze(p) { const pr = await getProbe(); return pr.analyze(Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] } : p); },
    async wav(buffer) { const M = await loadMods(); return M.dsp.wavBytes(buffer); },
    get version() { return SNDV; },
    stats() { return { v: SNDV, running: api.running, state: ac?.state ?? 'none', enabled: prefs.on, volume: prefs.vol, voices: E?.voices ?? 0, drips: L.drips, near: L.near.length, interior: L.S?.A?.interior ?? null, roof: L.S?.A?.roof?.w ?? null, sampleRate: ac?.sampleRate ?? null }; },
    get context() { return ac; },
    /** debug (r6): record the live mix (post-limiter, after the volume) for `sec` s -> Promise<AudioBuffer | null> */
    capture(sec = 10) {
      if (!E || !ac) return Promise.resolve(null);
      const n = Math.max(1, Math.round(sec * ac.sampleRate)), C = [new Float32Array(n), new Float32Array(n)];
      const sp = ac.createScriptProcessor(4096, 2, 2), sink = ac.createGain(); sink.gain.value = 0;
      E.out.connect(sp); sp.connect(sink); sink.connect(ac.destination);
      let o = 0;
      return new Promise((res) => {
        sp.onaudioprocess = (ev) => {
          const m = Math.min(ev.inputBuffer.length, n - o), ib = ev.inputBuffer;
          for (let c = 0; c < 2; c++) C[c].set(ib.getChannelData(Math.min(c, ib.numberOfChannels - 1)).subarray(0, m), o);
          o += m;
          if (o < n) return;
          sp.onaudioprocess = null;
          try { E.out.disconnect(sp); sp.disconnect(); sink.disconnect(); } catch { /* gone */ }
          const b = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: ac.sampleRate });
          b.copyToChannel(C[0], 0); b.copyToChannel(C[1], 1); res(b);
        };
      });
    },
    /** debug: live output level over the last ~85 ms (dBFS) via an AnalyserNode tap on the master */
    level() {
      if (!E) return null;
      if (!L.an) { L.an = ac.createAnalyser(); L.an.fftSize = 4096; E.out.connect(L.an); L.abuf = new Float32Array(4096); }
      L.an.getFloatTimeDomainData(L.abuf);
      let p = 0, s2 = 0; for (const v of L.abuf) { p = Math.max(p, Math.abs(v)); s2 += v * v; }
      const db = (v) => (v > 0 ? +(20 * Math.log10(v)).toFixed(1) : -120);
      return { rms: db(Math.sqrt(s2 / L.abuf.length)), peak: db(p) };
    },
  };
  refreshUI();
  return api;
}
