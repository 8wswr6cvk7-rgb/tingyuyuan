// =============================================================================
//  audio/engine.js — 声音 (r4): the node graph of the garden's sound and its control logic. One engine runs on the
//  live AudioContext; renderOffline builds a fresh one on an OfflineAudioContext (same code => same mix).
// =============================================================================
//  Graph (all levels are linear gains; the bank's beds are RMS 0.1, one-shots peak 0.8):
//    beds ─┬─ wash / hiss / paving / air ─────────────────────────────────────► outdoor ─ outLP ─┐
//          ├─ leaves + rustle ─ pLeaves(eq) ─► outdoor   bamboo rain + rustle ─ pBamboo(eq) ─► outdoor
//          ├─ pond ─ pPond(eq) ─► outdoor     far drips ─ pDrip(eq) ─► outdoor
//          ├─ tiles ─ pRoof(eq) ─► roofBus ─ roofLP ─ roofShelf ─────────────────────────────────┤
//          └─ roofUnder (inside only) ───────────────────────────────────────────────────────────┤
//    local loops (HRTF): banana ×3, lapping, crickets ×6 ──► outdoor                              ├─► dry ─► pre ─► limiter ─► out
//    events (HRTF one-shots): drips, banana drips, birds, frogs; bell (eq, far) ─► evBus ─ evLP ┘          │
//    (r6: koi silent; every water sound in the bank is shaped noise — no bubbles / plinks / gulps)
//    dry ─► roomSend (interior) ─► convolver irRoom ─► pre;   evBus + outdoor ─► yardSend ─► irYard ─► pre
//  Interior (0..1): outdoor rain low-passed 18 kHz -> 1.2 kHz and lowered, events 18 -> 2.6 kHz, the roof heard
//  through the tiles (1.1 kHz + low shelf) plus 'roofUnder', early reflections + a short tail.
//  Everything follows rain, gusts, wind, day / dusk / night (state S, see audio.js / offline.js).
import { clamp, smoothstep, expLerp } from './dsp.js';
import { hk } from '../../modules/weather/common.js';   // the weather drips' own hash (read only): audio drips land with the visible ones

const SKIP = 0.15, G = 9.81;
const MASTER = 1.75;   // master trim: drizzle outdoors ~ -31 dBFS RMS, transients ~ -12 dBFS (calibrated without make-up gain)

export function createEngine(ac, B, probe, o = {}) {
  const offline = !!o.offline;
  const nodes = [];
  const keep = (n) => { nodes.push(n); return n; };

  // ---------------------------------------------------------------- parameter helpers
  /** move a param to v at time t: live = exponential approach (tc), offline = linear ramp ending at t */
  function setp(param, v, t, tc = 0.25, mode = 'ramp') {
    if (!Number.isFinite(v)) return;
    if (mode === 'set') { param.setValueAtTime(v, t); return; }
    if (offline) param.linearRampToValueAtTime(v, t);
    else param.setTargetAtTime(v, t, tc);
  }
  function init(param, v) { param.value = v; if (offline) param.setValueAtTime(v, 0); }
  const gain = (v = 1) => { const g = keep(ac.createGain()); init(g.gain, v); return g; };
  const biq = (type, f, Q = 0.7, dB = 0) => { const b = keep(ac.createBiquadFilter()); b.type = type; init(b.frequency, f); b.Q.value = Q; if (dB) init(b.gain, dB); return b; };
  function pannerNode(model, ref = 1.2, roll = 1) {
    const p = new PannerNode(ac, { panningModel: model, distanceModel: 'inverse', refDistance: ref, rolloffFactor: roll, maxDistance: 10000, coneInnerAngle: 360, coneOuterAngle: 360 });
    return p;
  }
  function placeP(p, pos, t, tc = 0.3, mode = 'ramp') {
    if (p.positionX) { setp(p.positionX, pos.x, t, tc, mode); setp(p.positionY, pos.y, t, tc, mode); setp(p.positionZ, pos.z, t, tc, mode); }
    else p.setPosition(pos.x, pos.y, pos.z);
  }
  function initP(p, pos) {
    if (p.positionX) { init(p.positionX, pos.x); init(p.positionY, pos.y); init(p.positionZ, pos.z); } else p.setPosition(pos.x, pos.y, pos.z);
  }

  // ---------------------------------------------------------------- master chain
  const dest = o.destination || ac.destination;
  const out = gain(offline ? 1 : 0);                          // live: enable x user volume
  // safety limiter: a static soft knee (WaveShaper): linear below -12 dBFS, tanh above, never past -6 dBFS. Not a
  // DynamicsCompressorNode: Chrome's adds an automatic make-up gain (+1.6 dB at -14 dB / 20:1) and pumps.
  const lim = keep(ac.createWaveShaper());
  { const n = 4096, c = new Float32Array(n), K = 0.25; for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1, a = Math.abs(x); c[i] = Math.sign(x) * (a <= K ? a : K + K * Math.tanh((a - K) / K)); } lim.curve = c; lim.oversample = '2x'; }
  const trim = gain(MASTER);                                   // overall level of the designed mix
  const pre = gain(1);                                         // offline fades
  pre.connect(trim); trim.connect(lim); lim.connect(out); out.connect(dest);
  const room = keep(ac.createConvolver()); room.normalize = false; room.buffer = B.irRoom;
  const yard = keep(ac.createConvolver()); yard.normalize = false; yard.buffer = B.irYard;
  const roomSend = gain(0), yardSend = gain(0.12);
  roomSend.connect(room); room.connect(pre); yardSend.connect(yard); yard.connect(pre);
  const dry = gain(1); dry.connect(pre); dry.connect(roomSend);
  const outdoor = gain(1), outLP = biq('lowpass', 18000, 0.5);
  outdoor.connect(outLP); outLP.connect(dry); outdoor.connect(yardSend);
  const evBus = gain(1), evLP = biq('lowpass', 18000, 0.5);
  evBus.connect(evLP); evLP.connect(dry); evBus.connect(yardSend);
  const roofBus = gain(1), roofLP = biq('lowpass', 16000, 0.6), roofShelf = biq('lowshelf', 260, 0.7, 0.001);
  roofBus.connect(roofLP); roofLP.connect(roofShelf); roofShelf.connect(dry);

  // ---------------------------------------------------------------- beds
  const sources = [];
  function loop(buf, rate = 1, offset = 0) {
    const s = new AudioBufferSourceNode(ac, { buffer: buf, loop: true, playbackRate: rate });
    s.start(0, offset % buf.duration); sources.push(s); return s;
  }
  function bed(buf, to, rate = 1, offset = 0) { const s = loop(buf, rate, offset), g = gain(0); s.connect(g); g.connect(to); return g; }
  const eqPan = (to, pos) => { const p = keep(pannerNode('equalpower', 1, 0)); initP(p, pos); p.connect(to); return p; };
  // local sources are HRTF-panned (live and film); o.hrtf = false pans them equal-power (plain speaker stereo)
  const LOCAL = o.hrtf === false ? 'equalpower' : 'HRTF';
  const hrtf = (to, pos, ref = 1.5) => { const p = keep(pannerNode(LOCAL, ref, 1)); initP(p, pos); p.connect(to); return p; };
  const P0 = { x: 0, y: 2, z: 0 };
  const pRoof = eqPan(roofBus, P0), pLeaves = eqPan(outdoor, P0), pBamboo = eqPan(outdoor, P0), pPond = eqPan(outdoor, P0), pDrip = eqPan(outdoor, P0);
  const g = {
    wash: bed(B.wash, outdoor), hiss: bed(B.hiss, outdoor, 1, 2.3), paving: bed(B.paving, outdoor),
    air: bed(B.air, outdoor),
    roof: bed(B.tiles, pRoof), roofUnder: bed(B.roofUnder, dry),
    leaves: bed(B.leaves, pLeaves), rustle: bed(B.rustle, pLeaves),
    bambooRain: bed(B.leaves, pBamboo, 1.12, 3.1), bambooRustle: bed(B.bambooRustle, pBamboo),
    pond: bed(B.pond, pPond), dripFar: bed(B.dripsFar, pDrip),
  };
  const bananaSrc = probe.bananas.map((b, i) => ({ b, g: bed(B.banana[i % B.banana.length], hrtf(outdoor, b, 1.5), 1, i * 2.7) }));
  const pLap = hrtf(outdoor, P0, 1.5); const gLap = bed(B.lap, pLap);
  const crickets = probe.cricketSpots.map((s, j) => ({ s, g: bed(B.crickets[j % B.crickets.length], hrtf(outdoor, s, 1.5), 1 + 0.035 * j, j * 1.7) }));

  // ---------------------------------------------------------------- listener
  const Lst = ac.listener;
  function listener(S, t, mode = 'ramp') {
    const { pos, fwd, up } = S;
    const tc = 0.03;
    if (Lst.positionX) {
      setp(Lst.positionX, pos.x, t, tc, mode); setp(Lst.positionY, pos.y, t, tc, mode); setp(Lst.positionZ, pos.z, t, tc, mode);
      setp(Lst.forwardX, fwd.x, t, tc, mode); setp(Lst.forwardY, fwd.y, t, tc, mode); setp(Lst.forwardZ, fwd.z, t, tc, mode);
      setp(Lst.upX, up.x, t, tc, mode); setp(Lst.upY, up.y, t, tc, mode); setp(Lst.upZ, up.z, t, tc, mode);
    } else { Lst.setPosition(pos.x, pos.y, pos.z); Lst.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z); }
  }
  function initListener(S) {
    if (Lst.positionX) {
      init(Lst.positionX, S.pos.x); init(Lst.positionY, S.pos.y); init(Lst.positionZ, S.pos.z);
      init(Lst.forwardX, S.fwd.x); init(Lst.forwardY, S.fwd.y); init(Lst.forwardZ, S.fwd.z);
      init(Lst.upX, S.up.x); init(Lst.upY, S.up.y); init(Lst.upZ, S.up.z);
    } else listener(S, 0);
  }

  // ---------------------------------------------------------------- state -> params
  /** the mix for state S at time t. mode 'ramp' (default) or 'set' (snap: the first values / a cut) */
  let levels = function (S) {
    const A = S.A, rain = S.rain, rainL = Math.pow(rain, 0.8), rainK = smoothstep(0.03, 0.5, rain);
    const gustS = smoothstep(0.45, 0.95, S.gust), windK = clamp(S.wind / 0.35, 0, 1.5);
    const i = A.interior, far = S.far || 0;
    const insect = smoothstep(0.25, 0.75, S.night + 0.5 * S.dusk) * (1 - 0.6 * rainK);
    return {
      outLP: expLerp(18000, 1200, i), outdoor: 1 - 0.55 * i,
      evLP: expLerp(18000, 2600, i), evBus: (1 - 0.4 * i) * (1 - 0.45 * far),
      roofLP: expLerp(expLerp(16000, 5000, A.shelter), 1100, i), roofShelf: 6 * i,
      roomSend: 0.32 * i, yardSend: 0.12 * (1 - i),
      wash: 0.13 * rainL * (0.8 + 0.5 * far) * (1 + 0.3 * gustS),
      hiss: 0.07 * rainL * (1 + 0.6 * gustS) * (1 - 0.5 * Math.max(A.shelter, i)),
      paving: 0.09 * rainL * A.paving * (1 - 0.55 * A.shelter),
      roof: 0.15 * rainL * A.roof.w * (1 + 0.2 * gustS),
      roofUnder: 0.12 * rainL * A.roof.w * i,
      leaves: 0.18 * rainL * A.leaves.w * (1 + 0.3 * gustS),
      bambooRain: 0.16 * rainL * A.bamboo.w,
      pond: 0.14 * rainL * A.pond.w,
      air: 0.035 * windK * (0.5 + 1.2 * S.gust) * (1 - 0.3 * i),
      rustle: 0.06 * windK * (0.25 + 1.6 * gustS) * Math.min(1.2, A.leaves.w),
      bambooRustle: 0.07 * windK * (0.3 + 1.6 * gustS) * A.bamboo.w,
      dripFar: 0.0072 * Math.sqrt(Math.max(0, S.dripFar || 0) / 10) * (S.dripAlive ?? 1),
      banana: 0.12 * rainL * (1 + 0.3 * gustS),
      lap: 0.22 * A.shore.w * (0.7 + 0.6 * S.gust),
      crickets: 0.22 * insect,
    };
  };
  // dev / calibration: o.solo = ['roof', 'drips', ...] keeps only those beds / event kinds
  const solo = Array.isArray(o.solo) && o.solo.length ? new Set(o.solo) : null;
  const BEDS = ['wash', 'hiss', 'paving', 'roof', 'roofUnder', 'leaves', 'bambooRain', 'pond', 'air', 'rustle', 'bambooRustle', 'dripFar', 'banana', 'lap', 'crickets'];
  const on = (k) => !solo || solo.has(k);
  const levels0 = levels;
  levels = (S) => { const v = levels0(S); if (solo) for (const k of BEDS) if (!solo.has(k)) v[k] = 0; return v; };
  function apply(S, t, mode = 'ramp') {
    const v = levels(S), A = S.A, tc = 0.25;
    const pm = mode === 'set' ? 'set' : 'ramp';
    setp(outLP.frequency, v.outLP, t, tc); setp(outdoor.gain, v.outdoor, t, tc);
    setp(evLP.frequency, v.evLP, t, tc); setp(evBus.gain, v.evBus, t, tc);
    setp(roofLP.frequency, v.roofLP, t, tc); setp(roofShelf.gain, v.roofShelf, t, tc);
    setp(roomSend.gain, v.roomSend, t, tc); setp(yardSend.gain, v.yardSend, t, tc);
    for (const k of ['wash', 'hiss', 'paving', 'roof', 'roofUnder', 'leaves', 'bambooRain', 'pond', 'air', 'rustle', 'bambooRustle', 'dripFar']) setp(g[k].gain, v[k], t, 0.35);
    for (const b of bananaSrc) setp(b.g.gain, v.banana, t, 0.35);
    setp(gLap.gain, v.lap, t, 0.35);
    for (const c of crickets) setp(c.g.gain, v.crickets, t, 0.8);
    placeP(pRoof, A.roof, t, 0.3, pm); placeP(pLeaves, A.leaves, t, 0.3, pm); placeP(pBamboo, A.bamboo, t, 0.3, pm);
    placeP(pPond, A.pond, t, 0.3, pm); placeP(pLap, A.shore, t, 0.3, pm); placeP(pDrip, S.dripFarPos || S.pos, t, 0.3, pm);
    return v;
  }

  // ---------------------------------------------------------------- one-shot voices
  let voices = 0;
  function fire(buf, pos, amp, t, { rate = 1, ref = 1.2, bus = evBus, model = LOCAL, roll = 1 } = {}) {
    if (!buf || !(amp > 1e-4)) return;
    if (!offline && voices > 48) return;   // live safety cap
    const s = new AudioBufferSourceNode(ac, { buffer: buf, playbackRate: rate });
    const gn = ac.createGain(); gn.gain.value = amp;
    const p = pannerNode(model, ref, roll);
    if (p.positionX) { p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z; } else p.setPosition(pos.x, pos.y, pos.z);
    s.connect(gn); gn.connect(p); p.connect(bus);
    voices++;
    // live: free the nodes once the HRTF tail has rung out. Offline: never touch the graph from the main thread while
    // it renders (an 'ended' event arrives at an arbitrary render position: disconnecting then cut tails at random
    // places and made renders non-deterministic); the finished nodes are released with the context.
    s.onended = () => { voices--; if (!offline) setTimeout(() => { try { s.disconnect(); gn.disconnect(); p.disconnect(); } catch { /* gone */ } }, 400); };
    s.start(Math.max(t, ac.currentTime));
  }
  const pickBuf = (arr, u) => arr[Math.min(arr.length - 1, Math.floor(u * arr.length))];
  // event levels (linear, before the HRTF distance law)
  const LV = { drip: 0.13, bird: { dove: 0.22, bulbul: 0.22, sparrow: 0.15, blackbird: 0.2 }, frog: 0.45, bell: 0.028, koiGulp: 0.22, koiSplash: 0.25, bananaDrip: 0.24, ...(o.levels || {}) };

  // ---------------------------------------------------------------- drips (synced to the weather module's drip clock)
  const lastK = new Map();
  /**
   * Voice the landings of the near emitters whose drip-clock time τ falls in (tau0, tau1]. t0 = audio time of tau0,
   * speed = dτ/dt. dryX / dryY = share of silent eave / leaf channels (雨歇). gk = level.
   */
  function drips(near, tau0, tau1, t0, speed, dryX, dryY, gk, em = probe.emitters?.()) {
    if (!on('drips') || !em || !near?.length || !(speed > 1e-4) || !(tau1 > tau0)) return 0;
    let n = 0;
    for (const i of near) {
      const e = em[i]; if (!e) continue;
      if (hk(e.seed, 0, 9) < ((e.leaf || e.point) ? dryY : dryX)) continue;
      const lag = Math.sqrt(2 * Math.max(e.y - e.landY, 0.05) / G) * speed;
      const kA = Math.floor((tau0 - lag) / e.T + e.ph) - 1, kB = Math.floor((tau1 - lag) / e.T + e.ph) + 1;
      let last = lastK.get(i) ?? -Infinity;
      for (let k = Math.max(kA, last + 1); k <= kB; k++) {
        if (hk(e.seed, k, 2) < SKIP) continue;
        const land = (k + 0.15 + 0.7 * hk(e.seed, k, 1) - e.ph) * e.T + lag;
        if (land <= tau0 || land > tau1) continue;
        last = k; n++;
        const u = hk(e.seed, k, 5);
        const kind = e.pond ? 'pond' : e.flat ? 'puddle' : e.leaf ? 'soft' : e.point ? (u < 0.5 ? 'stone' : 'soft') : (u < 0.62 ? 'stone' : u < 0.92 ? 'puddle' : 'tile');
        const H = e.y - e.landY;
        const amp = gk * LV.drip * Math.min(1.1, e.sc) * (0.45 + 0.55 * Math.min(1, H / 3)) * (0.55 + 0.45 * hk(e.seed, k, 13));
        fire(pickBuf(B.drips[kind], hk(e.seed, k, 7)), { x: e.x, y: e.landY + 0.03, z: e.z }, amp, t0 + (land - tau0) / speed, { rate: 0.9 + 0.22 * hk(e.seed, k, 11), ref: 1.2 });
      }
      lastK.set(i, last);
    }
    return n;
  }

  // ---------------------------------------------------------------- random processes (seeded: R)
  const proc = { birds: { h: 0, thr: -1 }, frogs: { h: 0, thr: -1 }, bell: { h: 0, thr: -1, cool: 0 }, koi: { h: 0, thr: -1 }, bananaDrip: { h: 0, thr: -1 } };
  const pending = [];   // follow-ups (bird repeats, frog replies, bell strikes): { t, fn }
  function hazard(p, rate, t0, t1, R, cb) {
    if (p.thr < 0) p.thr = R.exp(1);
    if (!(rate > 0)) return;
    let t = t0;
    while (t < t1) {
      const need = (p.thr - p.h) / rate;
      if (t + need >= t1) { p.h += (t1 - t) * rate; break; }
      t += need; p.h = 0; p.thr = R.exp(1);
      cb(t);
    }
  }
  const WY = ctx_WY(probe);
  const nearOf = (list, P, r) => list.filter((s) => (s.x - P.x) ** 2 + (s.z - P.z) ** 2 < r * r);
  // ---- the voices of the random processes (also callable directly: trigger(kind, t, S, R))
  const FIRE = {
    birds(t, S, R) {   // a phrase from a tree within 32 m, often repeated once or twice
      const rainK = smoothstep(0.03, 0.5, S.rain);
      const trees = nearOf(probe.trees, S.pos, 32).filter((t) => (t.x - S.pos.x) ** 2 + (t.z - S.pos.z) ** 2 > 12); const tr = trees.length ? R.pick(trees) : probe.trees[0]; if (!tr) return;
      const w = { dove: 0.3 + 0.3 * rainK, bulbul: 0.35, sparrow: 0.2, blackbird: 0.15 + 0.4 * S.dusk };
      let u = R() * (w.dove + w.bulbul + w.sparrow + w.blackbird), sp = 'dove';
      for (const k of Object.keys(w)) { if (u < w[k]) { sp = k; break; } u -= w[k]; }
      const pos = { x: tr.x + R.range(-1, 1) * tr.r * 0.6, y: tr.y + R.range(-0.5, 1) * tr.r * 0.4, z: tr.z + R.range(-1, 1) * tr.r * 0.6 };
      const amp = LV.bird[sp] * R.range(0.7, 1);
      const sing = (tt) => fire(R.pick(B.birds[sp]), pos, amp * R.range(0.8, 1), tt, { rate: R.range(0.97, 1.03), ref: 2 });
      sing(t);
      let reps = R() < 0.55 ? R.int(1, 2) : 0, tt = t;
      while (reps-- > 0) { tt += R.range(1.6, 5); pending.push({ t: tt, fn: sing }); }
    },
    frogs(t, S, R) {   // a bout by the water, often answered
      const spots = nearOf(probe.frogSpots, S.pos, 35).filter((f) => (f.x - S.pos.x) ** 2 + (f.z - S.pos.z) ** 2 > 25); if (!spots.length) return;   // not at your feet
      const sp = R.pick(spots), amp = LV.frog * R.range(0.7, 1);
      fire(R.pick(B.frogs), sp, amp, t, { rate: R.range(0.94, 1.06), ref: 1.5 });
      if (R() < 0.5 && spots.length > 1) { const sp2 = R.pick(spots); pending.push({ t: t + R.range(0.4, 1.6), fn: (tt) => fire(R.pick(B.frogs), sp2, amp * R.range(0.6, 0.9), tt, { rate: R.range(0.94, 1.06), ref: 1.5 }) }); }
    },
    bell(t, S, R) {    // the far temple bell (NW): 1 or 3 slow strikes
      proc.bell.cool = t + 60;
      const strikes = R() < 0.3 ? 3 : 1, buf = R.pick(B.bell);
      for (let k = 0; k < strikes; k++) {
        const tt = t + k * R.range(7, 9.5), amp = LV.bell * R.range(0.85, 1);
        const strike = (ts) => { const L = S.pos; fire(buf, { x: L.x - 30, y: L.y + 6, z: L.z - 40 }, amp, ts, { model: 'equalpower', roll: 0, ref: 1 }); };
        if (k === 0) strike(tt); else pending.push({ t: tt, fn: strike });
      }
    },
    koi(t, S, R) {     // a koi at the surface within ~12 m
      for (let tries = 0; tries < 16; tries++) {
        const x = S.pos.x + R.range(-12, 12), z = S.pos.z + R.range(-12, 12);
        if (probe.inPond(x, z) && (x - S.pos.x) ** 2 + (z - S.pos.z) ** 2 > 9) { koi({ x, y: WY, z }, t, R() < 0.25 ? 'splash' : 'gulp', R()); break; }
      }
    },
    bananaDrip(t, S, R) {   // 芭蕉 leaves still dripping after the rain
      const bs = nearOf(probe.bananas, S.pos, 18); if (!bs.length) return;
      const b = R.pick(bs);
      fire(R.pick(B.bananaTap), { x: b.x + R.range(-0.5, 0.5), y: b.y + R.range(-0.4, 0.3), z: b.z + R.range(-0.5, 0.5) }, LV.bananaDrip * R.range(0.6, 1), t, { rate: R.range(0.92, 1.08), ref: 1.2 });
    },
  };
  const counts = { birds: 0, frogs: 0, bell: 0, koi: 0, bananaDrip: 0 };
  /** fire one voice of a random process now (tests / calibration) */
  function trigger(kind, t, S, R) { if (FIRE[kind]) { counts[kind]++; FIRE[kind](t, S, R); } }
  /** schedule the random sounds of window [t0, t1) for state S (rng R) */
  function events(t0, t1, S, R, opts = {}) {
    const A = S.A, rainK = smoothstep(0.03, 0.5, S.rain), P = S.pos;
    // follow-ups first
    for (let k = pending.length - 1; k >= 0; k--) if (pending[k].t < t1) { const f = pending[k]; pending.splice(k, 1); f.fn(Math.max(t0, f.t)); }
    const rate = {
      birds: S.day * (0.1 * (1 - 0.7 * rainK) + 0.015),                                                        // ~1 / 10 s after rain, ~1 / 30 s in drizzle
      frogs: nearOf(probe.frogSpots, P, 35).length ? smoothstep(0.2, 0.8, S.dusk + S.night) * (0.06 + 0.1 * (1 - rainK)) : 0,
      bell: t0 >= proc.bell.cool ? (1 / 120) * (1 + 0.6 * S.dusk + 0.2 * S.night) : 0,                          // now and then
      koi: !opts.liveKoi && A.pond.d < 20 ? 1 / 30 : 0,
      bananaDrip: (1 - rainK) * (S.wet ?? 1) * 0.25 * nearOf(probe.bananas, P, 18).length,                 // 雨歇: a fat drop now and then
    };
    for (const k of Object.keys(FIRE)) if (on(k)) hazard(proc[k], rate[k], t0, t1, R, (t) => { counts[k]++; FIRE[k](t, S, R); });
  }
  // r6: the koi are silent (client: "水声有吐泡泡的声音，去掉" — no gulps / bubble pops). The koi process still draws its
  // random numbers (FIRE.koi), so the schedule of every other random voice (birds, frogs, bell, banana) is unchanged.
  function koi(pos, t, kind = 'gulp', u = 0.5) { void pos; void t; void kind; void u; }

  // ---------------------------------------------------------------- lifecycle
  function start(S) {
    const v = levels(S);
    initListener(S);
    // first values snap (no fade from 0 for the offline film; live fades `out` instead)
    init(outLP.frequency, v.outLP); init(outdoor.gain, v.outdoor); init(evLP.frequency, v.evLP); init(evBus.gain, v.evBus);
    init(roofLP.frequency, v.roofLP); init(roofShelf.gain, v.roofShelf); init(roomSend.gain, v.roomSend); init(yardSend.gain, v.yardSend);
    for (const k of Object.keys(g)) init(g[k].gain, v[k]);
    for (const b of bananaSrc) init(b.g.gain, v.banana);
    init(gLap.gain, v.lap);
    for (const c of crickets) init(c.g.gain, v.crickets);
    const A = S.A;
    initP(pRoof, A.roof); initP(pLeaves, A.leaves); initP(pBamboo, A.bamboo); initP(pPond, A.pond); initP(pLap, A.shore); initP(pDrip, S.dripFarPos || S.pos);
  }
  function dispose() {
    for (const s of sources) { try { s.stop(); s.disconnect(); } catch { /* */ } }
    for (const n of nodes) { try { n.disconnect(); } catch { /* */ } }
    sources.length = 0; nodes.length = 0;
  }
  return { ac, B, out, pre, trim, lim, apply, levels, listener, start, drips, events, trigger, koi, fire, dispose, LV, counts, get voices() { return voices; }, setp };
}

function ctx_WY(probe) { return probe.waterY ?? -0.55; }
