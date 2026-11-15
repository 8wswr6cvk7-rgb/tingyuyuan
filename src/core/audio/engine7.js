// =============================================================================
//  audio/engine7.js — 声音 v7 (r7, ?sndv=7): the "field recording" mix. Same role and API as engine.js (v6, unchanged
//  and still the default); differences:
//    textures   rain on tiles / leaves / bamboo / pond / paving / 芭蕉, the roof from beneath, far drips, wind in leaves /
//               bamboo, the lap: generated live by tex.worklet.js from grain pools (no loops); rain intensity and gusts
//               change the drop density and size (AudioParams rate / size), not only the gain
//    stereo     a virtual near-coincident pair (two cardioids at +-55 deg, 17 cm) for every point source: level + time
//               difference (no HRTF, no PannerNode); beds with a natural L/R coherence (bank7)
//    distance   direct sound: inverse law + air / foliage low-pass growing with distance; the reverb is sent BEFORE the
//               distance law (far sources sound far, not just quiet)
//    space      early reflections from the walls / ceiling around the listener (space.js: 8 wall taps + a ceiling tap),
//               a semi-open reverb under roofs (corridor, pavilion), occlusion low-pass for sources behind walls
//    weather    a gust process that reaches each source with a delay along the wind, a rain swell process, gusts that
//               drive wind-driven rain and shake showers of drops off wet canopies, 芭蕉 and eaves
//    animals    bird individuals sing in bouts (varied phrases), rain does not raise the dove, frogs chorus more on wet
//               nights; every call goes through the same pair / distance / reverb / occlusion as the rest
//  Graph:  textures ─┬─ wash / hiss / air / paving / leaves / bamboo / pond / far drips / 芭蕉 / lap ─► outdoor ─ outLP ─┐
//                    ├─ tiles ─► roofBus ─ roofLP ─ roofShelf ──────────────────────────────────────────────────┤
//                    └─ roofUnder, roomTone ───────────────────────────────────────────────────────────────────┤
//          events (pair-panned, distance, occlusion) ─► evBus ─ evLP ───────────────────────────────────────────┼► dry ─► pre ─► trim ─► (live: soft knee) ─► out
//          sends (pre-distance) ─► revBus ─┬─ yard IR (open) / semi IR (sheltered)  ─► pre                        │
//          evBus + local ─► erIn (mono) ─ 9 delay taps (walls, ceiling) ─► pre      dry ─► roomSend ─► room IR ─┘
import { clamp, smoothstep, expLerp } from './dsp.js';
import { hk } from '../../modules/weather/common.js';

const SKIP = 0.15, G = 9.81, C = 343;
const MASTER = 1.75;
const WORKLET = new URL('./tex.worklet.js', import.meta.url).href;
const loaded = new WeakSet();
const MIC = 0.96;   // cardioid axes at +-55 deg
// per-layer trims (dB) measured against v6: each layer's long-term level in the 145 s film = v6 (tools: shots/r7/audio,
// calib.py on per-layer solos), except where the level is the fix (room tone is new)
// (LUFS-matched on the 145 s film; pass 2 = real scene; air half-matched: calmer between gusts. crickets / birds / bell:
// see the exact-geometry pass)
export const TRIM7 = { wash: 0.3, hiss: 2.4, paving: 0.8, roof: 1.4, roofUnder: 0, leaves: 3.1, bambooRain: 0.3, pond: 2.1, air: 1.3, rustle: 1.5, bambooRustle: -3.1, knock: -4, dripFar: 2.7, banana: 3.8, lap: -2.8, crickets: 1.7, roomTone: 0, drips: -0.7, birds: 4.3, frogs: -0.1, bell: -0.7, shower: 0, bananaDrip: 0 };

/** virtual pair gains for a source at azimuth az (rad, + = right of the listener): [gL, gR, itd s (+ = right first)] */
export function pairGains(az, w = 1) {
  const a = az * w;
  return [0.5 + 0.5 * Math.cos(a + MIC), 0.5 + 0.5 * Math.cos(a - MIC), 0.17 * Math.sin(a) / C];
}

export async function createEngine7(ac, B, probe, space, o = {}) {
  if (!loaded.has(ac)) { await ac.audioWorklet.addModule(WORKLET); loaded.add(ac); }
  const offline = !!o.offline;
  const nodes = [];
  const keep = (n) => { nodes.push(n); return n; };
  const seedBase = (o.seed ?? 12345) >>> 0;

  function setp(param, v, t, tc = 0.25, mode = 'ramp') {
    if (!Number.isFinite(v)) return;
    if (mode === 'set') { param.setValueAtTime(v, t); return; }
    if (offline) param.linearRampToValueAtTime(v, t);
    else param.setTargetAtTime(v, t, tc);
  }
  function init(param, v) { param.value = v; if (offline) param.setValueAtTime(v, 0); }
  const gain = (v = 1) => { const g = keep(ac.createGain()); init(g.gain, v); return g; };
  const biq = (type, f, Q = 0.7, dB = 0) => { const b = keep(ac.createBiquadFilter()); b.type = type; init(b.frequency, f); b.Q.value = Q; if (dB) init(b.gain, dB); return b; };

  // ---------------------------------------------------------------- master chain
  const dest = o.destination || ac.destination;
  const out = gain(offline ? 1 : 0);
  const trim = gain(MASTER);
  const pre = gain(1);
  pre.connect(trim);
  if (offline && o.rawMaster) trim.connect(out);   // the film (offline7) is true-peak limited after the render
  else {
    const lim = keep(ac.createWaveShaper());
    { const n = 4096, c = new Float32Array(n), K = 0.25; for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1, a = Math.abs(x); c[i] = Math.sign(x) * (a <= K ? a : K + K * Math.tanh((a - K) / K)); } lim.curve = c; lim.oversample = '2x'; }
    trim.connect(lim); lim.connect(out);
  }
  out.connect(dest);
  // reverbs: yard (open garden) / semi (under a roof: corridor, pavilion), room (interiors)
  const conv = (ir) => { const c = keep(ac.createConvolver()); c.normalize = false; c.buffer = ir; c.connect(pre); return c; };
  const yard = conv(B.irYard7 || B.irYard), semi = conv(B.irSemi7 || B.irYard), room = conv(B.irRoom);
  const dbg = o.debug || {};   // dev: { noRev, noER, noBedSend } bypasses (calibration / diagnosis)
  const revBus = gain(dbg.noRev ? 0 : 1), yardIn = gain(1), semiIn = gain(0);
  revBus.connect(yardIn); revBus.connect(semiIn); yardIn.connect(yard); semiIn.connect(semi);
  const roomSend = gain(0); roomSend.connect(room);
  const dry = gain(1); dry.connect(pre); dry.connect(roomSend);
  const outdoor = gain(1), outLP = biq('lowpass', 18000, 0.5);
  outdoor.connect(outLP); outLP.connect(dry);
  const bedSend = gain(0.08); outdoor.connect(bedSend); bedSend.connect(revBus);   // diffuse beds: a little room
  const evBus = gain(1), evLP = biq('lowpass', 18000, 0.5);
  evBus.connect(evLP); evLP.connect(dry);
  const roofBus = gain(1), roofLP = biq('lowpass', 16000, 0.6), roofShelf = biq('lowshelf', 260, 0.7, 0.001);
  roofBus.connect(roofLP); roofLP.connect(roofShelf); roofShelf.connect(dry);
  // early reflections: mono sum of the direct events / local sources -> 9 taps (8 walls + ceiling)
  const erIn = keep(new GainNode(ac, { gain: dbg.noER ? 0 : 1, channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' }));
  // reflections are darker and diffused (2 all-passes smear each tap like a rough plaster / brick face): a pure delayed
  // copy of a loud drip would ring as a short comb (r6 tonal-event detector)
  const erLP = biq('lowpass', 3200, 0.6), erHP = biq('highpass', 120, 0.7), erAP1 = biq('allpass', 900, 0.5), erAP2 = biq('allpass', 2300, 0.5);
  erIn.connect(erHP); erHP.connect(erAP1); erAP1.connect(erAP2); erAP2.connect(erLP);
  const erMerge = keep(new ChannelMergerNode(ac, { numberOfInputs: 2 }));
  erMerge.connect(pre);
  evBus.connect(erIn);
  const bedER = gain(0.12); outdoor.connect(bedER); bedER.connect(erIn);
  const taps = Array.from({ length: 9 }, () => {
    const d = keep(new DelayNode(ac, { maxDelayTime: 0.2, delayTime: 0.05 })), gl = gain(0), gr = gain(0);
    erLP.connect(d); d.connect(gl); d.connect(gr); gl.connect(erMerge, 0, 0); gr.connect(erMerge, 0, 1);
    return { d, gl, gr };
  });

  // ---------------------------------------------------------------- pair panner (persistent sources)
  function pairSource(to, ref = 1.5, sendTo = revBus) {
    const inp = gain(1), dist = gain(1), lp = biq('lowpass', 16000, 0.6), gl = gain(0.5), gr = gain(0.5);
    const dl = keep(new DelayNode(ac, { maxDelayTime: 0.002, delayTime: 0 })), dr = keep(new DelayNode(ac, { maxDelayTime: 0.002, delayTime: 0 }));
    const m = keep(new ChannelMergerNode(ac, { numberOfInputs: 2 })), send = gain(0);
    inp.connect(dist); dist.connect(lp); lp.connect(gl); lp.connect(gr); gl.connect(dl); gr.connect(dr); dl.connect(m, 0, 0); dr.connect(m, 0, 1); m.connect(to);
    inp.connect(send); send.connect(sendTo);
    m.connect(erIn);
    return { inp, ref, set(pos, S, t, mode = 'ramp', occl = null) {
      const v = geom(pos, S), oc = occl ?? (space && v.d > 2 ? space.occlusion(S.pos, pos) : 0);
      const [a, b, itd] = pairGains(v.az, v.w);
      const tc = 0.3;
      setp(dist.gain, Math.min(1, ref / Math.max(ref, v.d)) * (1 - 0.55 * oc), t, tc, mode);
      setp(lp.frequency, airLP(v.d) * (1 - 0.75 * oc), t, tc, mode);
      setp(gl.gain, a, t, tc, mode); setp(gr.gain, b, t, tc, mode);
      setp(dl.delayTime, Math.max(0, itd), t, tc, mode); setp(dr.delayTime, Math.max(0, -itd), t, tc, mode);
      setp(send.gain, sendLevel(v.d) * (1 + 0.3 * oc), t, tc, mode);
    } };
  }
  /** listener-relative geometry: distance, azimuth (+ = right), horizontal weight (overhead sources -> centre) */
  function geom(pos, S) {
    const dx = pos.x - S.pos.x, dy = pos.y - S.pos.y, dz = pos.z - S.pos.z;
    const d = Math.hypot(dx, dy, dz);
    const f = S.fwd, u = S.up || { x: 0, y: 1, z: 0 };
    const rx = f.y * u.z - f.z * u.y, ry = f.z * u.x - f.x * u.z, rz = f.x * u.y - f.y * u.x;   // right = fwd x up
    const xr = dx * rx + dy * ry + dz * rz, yf = dx * f.x + dy * f.y + dz * f.z;
    const hd = Math.hypot(xr, yf);
    return { d, az: Math.atan2(xr, yf), w: hd / (hd + 0.6) };
  }
  const airLP = (d) => clamp(17000 / (1 + d / 9), 2600, 17000);   // air + foliage + ground: film distance cue
  const sendLevel = (d) => 0.11 / (1 + d / 30);                    // reverb about constant with distance (open air): D = R at ~13 m

  // ---------------------------------------------------------------- textures (worklet layers)
  let seedN = 0;
  function tex(cfg, chs = cfg.channels ?? 2) {
    const n = keep(new AudioWorkletNode(ac, 'r7tex', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [chs], processorOptions: { ...cfg, seed: (seedBase * 31 + (++seedN) * 7919) >>> 0 } }));
    const P = n.parameters;
    init(P.get('gain'), 0); init(P.get('rate'), 0); init(P.get('size'), 0.5);
    return { node: n, gain: P.get('gain'), rate: P.get('rate'), size: P.get('size') };
  }
  const bal = (to) => { const p = keep(new StereoPannerNode(ac, { pan: 0 })); p.connect(to); return p; };
  const T = {
    tiles: tex(B.pools.tiles), leaves: tex(B.pools.leaves), bamboo: tex(B.pools.bamboo), pond: tex(B.pools.pond),
    paving: tex(B.pools.paving), roofUnder: tex(B.pools.roofUnder), dripsFar: tex(B.pools.dripsFar),
    rustle: tex(B.flutter.rustle), bambooRustle: tex(B.flutter.bamboo), knock: tex(B.pools.knock), hiss: tex(B.flutter.hiss),
  };
  const pRoof = bal(roofBus), pLeaves = bal(outdoor), pBamboo = bal(outdoor), pDrip = bal(outdoor);
  const pondLP = biq('lowpass', 18000, 0.6), pPond = bal(outdoor); pondLP.connect(pPond);
  T.tiles.node.connect(pRoof); T.leaves.node.connect(pLeaves); T.rustle.node.connect(pLeaves);
  T.bamboo.node.connect(pBamboo); T.bambooRustle.node.connect(pBamboo); T.knock.node.connect(pBamboo);
  T.pond.node.connect(pondLP); T.paving.node.connect(outdoor); T.hiss.node.connect(outdoor); T.roofUnder.node.connect(dry); T.dripsFar.node.connect(pDrip);
  // loops (bank7: natural coherence, two incommensurate variants cross-faded by slow random walks)
  const sources = [];
  function loop(buf, rate = 1, offset = 0) {
    const s = new AudioBufferSourceNode(ac, { buffer: buf, loop: true, playbackRate: rate });
    s.start(0, offset % buf.duration); sources.push(s); return s;
  }
  function duo(pair, to, off = 0) {   // two loops -> two gains (cross-faded by xf()) -> one level gain
    const g = gain(0), a = gain(Math.SQRT1_2), b = gain(Math.SQRT1_2);
    const sa = loop(pair[0], 1, off), sb = loop(pair[1], 1, off * 1.7 + 3.1);
    sa.connect(a); sb.connect(b); a.connect(g); b.connect(g); g.connect(to);
    return { g, a, b, sa, sb };
  }
  const D = { wash: duo(B.beds7.wash, outdoor), air: duo(B.beds7.air, outdoor, 5.1), roomTone: duo(B.beds7.roomTone, dry, 1.3) };   // hiss: live (T.hiss)
  // local sources: 芭蕉 clumps (worklet), the lap (swells + fold splashes), crickets (v6 loops)
  const bananas = probe.bananas.map((b) => { const t = tex(B.pools.banana, 1), p = pairSource(outdoor, 1.5); t.node.connect(p.inp); return { b, t, p }; });
  const lapSwell = tex(B.flutter.lap, 1), lapSplash = tex(B.pools.lapSplash, 1), pLap = pairSource(outdoor, 1.5);
  lapSwell.node.connect(pLap.inp); lapSplash.node.connect(pLap.inp);
  const crickets = probe.cricketSpots.map((s, j) => { const p = pairSource(outdoor, 1.5), g = gain(0); loop(B.crickets[j % B.crickets.length], 1 + 0.035 * j, j * 1.7).connect(g); g.connect(p.inp); return { s, g, p }; });

  // ---------------------------------------------------------------- state -> params
  function xf(name, t) {       // duo cross-fade 0..1: smooth steps every 6-25 s, hashed from t (stateless, deterministic)
    const h = (k, i) => hk(seedBase + name.length * 977 + name.charCodeAt(0) * 31, k, i);
    const P = 6 + 19 * h(0, 1), k = Math.floor(t / P), u = t / P - k;
    const a = h(k, 2), b = h(k + 1, 2), s = u * u * (3 - 2 * u);
    return a + (b - a) * s;
  }
  const solo = Array.isArray(o.solo) && o.solo.length ? new Set(o.solo) : null;
  const on = (k) => !solo || solo.has(k);
  const BEDS = ['wash', 'hiss', 'paving', 'roof', 'roofUnder', 'leaves', 'bambooRain', 'pond', 'air', 'rustle', 'bambooRustle', 'dripFar', 'banana', 'lap', 'crickets', 'roomTone', 'knock'];
  function levels(S) {
    const A = S.A, rain = S.rain, rainK = smoothstep(0.03, 0.5, rain);
    const sw = S.swell ?? 1;
    // drop density relative to the design rain (0.55); level follows sqrt(density) in the worklet
    const dens = rain > 0.005 ? Math.pow(rain / 0.55, 1.3) * Math.pow(sw, 2) : 0;   // level ~ sqrt(dens): follows the swell 1:1
    const size = clamp(0.2 + 0.55 * rain + 0.6 * (sw - 1), 0, 1);
    const gAt = (pos) => (S.gustAt ? S.gustAt(pos) : S.gust);
    const gS = (g) => smoothstep(0.4, 0.95, g);
    const gL = gS(gAt(A.leaves)), gB = gS(gAt(A.bamboo)), gR = gS(gAt(A.roof)), g0 = gS(S.gust);
    const windK = clamp(S.wind / 0.35, 0, 1.5);
    const i = A.interior, far = S.far || 0, sh = A.shelter;
    const insect = smoothstep(0.25, 0.75, S.night + 0.5 * S.dusk) * (1 - 0.5 * rainK);
    const L0 = 0.62;   // v6 rainL at the design rain: same calibrated levels
    return {
      outLP: expLerp(18000, 3500, i), outdoor: 1 - 0.5 * i,
      evLP: expLerp(18000, 5000, i), evBus: (1 - 0.35 * i) * (1 - 0.45 * far),
      roofLP: expLerp(expLerp(16000, 5000, sh), 1100, i), roofShelf: 6 * i,
      roomSend: 0.32 * i, bedSend: dbg.noBedSend ? 0 : 0.08 * (1 - i), yardIn: 1 - 0.7 * Math.max(sh, i), semiIn: 0.9 * sh * (1 - i),
      dens, size,
      wash: 0.13 * Math.pow(rain, 0.8) * (0.8 + 0.5 * far) * (1 + 0.3 * g0) * sw,
      hiss: 0.06 * Math.pow(rain, 0.8) * (1 - 0.5 * Math.max(sh, i)) * Math.pow(sw, 1.3), hissR: 0.6 + 2.2 * g0, hissS: 0.35 + 0.6 * g0,   // sheets of drizzle: more and stronger in gusts
      paving: 0.09 * L0 * A.paving * (1 - 0.55 * sh), pavingR: dens * (1 + 0.15 * g0),
      roof: 0.15 * L0 * A.roof.w, roofR: dens * (1 + 0.4 * gR),
      roofUnder: 0.12 * L0 * A.roof.w * i, roofUnderR: dens,
      leaves: 0.17 * L0 * A.leaves.w, leavesR: dens * (1 + 0.6 * gL),
      bambooRain: 0.15 * L0 * A.bamboo.w, bambooR: dens * (1 + 0.6 * gB),
      pond: 0.13 * L0 * A.pond.w, pondR: dens * (1 + 0.15 * g0),
      air: 0.035 * windK * (0.45 + 1.1 * S.gust) * (1 - 0.3 * i),
      rustle: 0.055 * windK * Math.min(1.2, A.leaves.w), rustleR: 0.25 + 1.9 * gL, rustleS: 0.3 + 0.7 * gL,
      bambooRustle: 0.065 * windK * A.bamboo.w, bambooRustleR: 0.3 + 1.9 * gB, bambooRustleS: 0.3 + 0.7 * gB,
      knock: 0.6 * windK * A.bamboo.w, knockR: 0.2 + 3 * gB * gB,
      dripFar: 0.0072 * (S.dripAlive ?? 1), dripFarR: Math.max(0, S.dripFar || 0) / 10 * (1 + 0.3 * g0) * Math.pow(sw, 1.5),
      banana: 0.12 * L0 * (1 + 0.3 * g0), bananaR: dens * (1 + 0.4 * g0),
      lap: 0.22 * 0.035 / 0.03 * A.shore.w * (0.7 + 0.6 * S.gust), lapR: 0.6 + 0.9 * S.gust,
      crickets: 0.22 * insect,
      roomTone: 0.0055 * (1 - 0.4 * i),
    };
  }
  const TR = { ...TRIM7, ...(o.trim || {}) }, db = (k) => Math.pow(10, (TR[k] || 0) / 20);
  function soloize(v) { for (const k of BEDS) v[k] *= db(k); if (solo) for (const k of BEDS) if (!solo.has(k)) v[k] = 0; return v; }
  const E = { v: null };
  function apply(S, t, mode = 'ramp') {
    const v = soloize(levels(S)), A = S.A, tc = 0.25, pm = mode === 'set' ? 'set' : 'ramp';
    E.v = v;
    setp(outLP.frequency, v.outLP, t, tc); setp(outdoor.gain, v.outdoor, t, tc);
    setp(evLP.frequency, v.evLP, t, tc); setp(evBus.gain, v.evBus, t, tc);
    setp(roofLP.frequency, v.roofLP, t, tc); setp(roofShelf.gain, v.roofShelf, t, tc);
    setp(roomSend.gain, v.roomSend, t, tc); setp(bedSend.gain, v.bedSend, t, tc);
    setp(yardIn.gain, v.yardIn, t, 0.6); setp(semiIn.gain, v.semiIn, t, 0.6);
    const tx = (T0, g, r, s = v.size) => { setp(T0.gain, g, t, 0.35); setp(T0.rate, r, t, 0.35); setp(T0.size, s, t, 0.5); };
    tx(T.tiles, v.roof, v.roofR); tx(T.leaves, v.leaves, v.leavesR); tx(T.bamboo, v.bambooRain, v.bambooR);
    tx(T.pond, v.pond, v.pondR); tx(T.paving, v.paving, v.pavingR); tx(T.roofUnder, v.roofUnder, v.roofUnderR);
    tx(T.dripsFar, v.dripFar, v.dripFarR, 0.5);
    tx(T.rustle, v.rustle, v.rustleR, v.rustleS); tx(T.bambooRustle, v.bambooRustle, v.bambooRustleR, v.bambooRustleS);
    tx(T.knock, v.knock, v.knockR, 0.5); tx(T.hiss, v.hiss, v.hissR, v.hissS);
    for (const [k, d] of Object.entries(D)) {
      const x = xf(k, t), a = Math.cos(x * Math.PI / 2), b = Math.sin(x * Math.PI / 2);
      setp(d.g.gain, v[k] ?? 0, t, 0.35); setp(d.a.gain, a, t, 1.5); setp(d.b.gain, b, t, 1.5);
      // slow +-1.5 % playback drift: the loop never lines up with itself again (inaudible on these dark noise beds)
      setp(d.sa.playbackRate, 1 + 0.03 * (xf(k + 'ra', t) - 0.5), t, 2); setp(d.sb.playbackRate, 1 + 0.03 * (xf(k + 'rb', t) - 0.5), t, 2);
    }
    for (const b of bananas) { tx(b.t, v.banana, v.bananaR); b.p.set(b.b, S, t, pm); }
    tx(lapSwell, v.lap, v.lapR, 0.5); tx(lapSplash, v.lap, v.lapR, 0.5); pLap.set(A.shore, S, t, pm);
    for (const c of crickets) { setp(c.g.gain, v.crickets, t, 0.8); c.p.set(c.s, S, t, pm); }
    // beds' balance toward their centroids (wide sources: gentle)
    const panTo = (p, pos, w) => { const gm = geom(pos, S); setp(p.pan, clamp(Math.sin(gm.az) * gm.w * w, -0.8, 0.8), t, 0.3, pm); };
    panTo(pRoof, A.roof, 0.5); panTo(pLeaves, A.leaves, 0.45); panTo(pBamboo, A.bamboo, 0.6); panTo(pPond, A.pond, 0.6); panTo(pDrip, S.dripFarPos || S.pos, 0.4);
    // the pond behind a wall (seen through the moongate / a window): low-passed
    const oc = space && A.pond.w > 0.02 ? space.occlusion(S.pos, A.pond) : 0;
    setp(pondLP.frequency, 18000 * (1 - 0.8 * oc), t, 0.4);
    erTaps(S, t, mode);
    return v;
  }
  // early reflections from the walls / ceiling around the listener
  function erTaps(S, t, mode) {
    if (!space) return;
    const sp = space.at(S.pos), tc = 0.5, ik = 1 - 0.6 * (S.A?.interior ?? 0);   // inside: the room IR has its own early taps
    sp.walls.forEach((d, k) => {
      const tp = taps[k];
      if (d === Infinity || d > 22) { setp(tp.gl.gain, 0, t, tc, mode); setp(tp.gr.gain, 0, t, tc, mode); return; }
      const Dk = space.DIRS[k], gm = geom({ x: S.pos.x + Dk.x, y: S.pos.y, z: S.pos.z + Dk.z }, S);   // the wall's azimuth
      const [gl, gr] = pairGains(gm.az, gm.w);
      const g = ik * 0.62 / (1 + 0.4 * d);   // r7 iter: ~-15 dB re direct for a wall 4-6 m away (was -30, inaudible)
      setp(tp.d.delayTime, Math.min(0.19, 2 * d / C), t, tc, mode);
      setp(tp.gl.gain, g * gl, t, tc, mode); setp(tp.gr.gain, g * gr, t, tc, mode);
    });
    const tp = taps[8], h = sp.ceiling;
    const g = h === Infinity ? 0 : ik * 0.85 / (1 + 0.5 * h);   // a roof right overhead (corridor, pavilion) is the strongest
    setp(tp.d.delayTime, h === Infinity ? 0.02 : Math.min(0.19, 2 * h / C), t, tc, mode);
    setp(tp.gl.gain, g * 0.7, t, tc, mode); setp(tp.gr.gain, g * 0.7, t, tc, mode);
  }

  // ---------------------------------------------------------------- one-shot voices (pair-panned)
  let voices = 0, jit = seedBase || 1;
  function fire(buf, pos, amp, t, { rate = 1, ref = 1.2, bus = evBus, S = E.S, occl = null, send = 1 } = {}) {
    if (!buf || !(amp > 1e-4) || !S) return;
    if (!offline && voices > 64) return;
    const v = geom(pos, S), oc = occl ?? (space && v.d > 3 ? space.occlusion(S.pos, pos) : 0);
    const [a, b, itd0] = pairGains(v.az, v.w);
    // +-0.1 ms jitter of the inter-channel time per voice: many drips from one eave line would otherwise share one
    // delay and build a fixed comb in the mono sum (steady 'ridges'); a real line of drops is spread out anyway
    const itd = itd0 + (((jit = (jit * 1103515245 + 12345) >>> 0) / 4294967296) - 0.5) * 0.0002;
    const s = new AudioBufferSourceNode(ac, { buffer: buf, playbackRate: rate });
    const gn = new GainNode(ac, { gain: amp }), dist = new GainNode(ac, { gain: Math.min(1, ref / Math.max(ref, v.d)) * (1 - 0.55 * oc) });
    const lp = new BiquadFilterNode(ac, { type: 'lowpass', frequency: airLP(v.d) * (1 - 0.75 * oc), Q: 0.6 });
    const gl = new GainNode(ac, { gain: a }), gr = new GainNode(ac, { gain: b });
    const m = new ChannelMergerNode(ac, { numberOfInputs: 2 });
    const dl = itd > 0 ? new DelayNode(ac, { maxDelayTime: 0.002, delayTime: itd }) : null;
    const dr = itd < 0 ? new DelayNode(ac, { maxDelayTime: 0.002, delayTime: -itd }) : null;
    s.connect(gn); gn.connect(dist); dist.connect(lp); lp.connect(gl); lp.connect(gr);
    if (dl) { gl.connect(dl); dl.connect(m, 0, 0); } else gl.connect(m, 0, 0);
    if (dr) { gr.connect(dr); dr.connect(m, 0, 1); } else gr.connect(m, 0, 1);
    m.connect(bus);
    const sg = new GainNode(ac, { gain: sendLevel(v.d) * (1 + 0.3 * oc) * send }); gn.connect(sg); sg.connect(revBus);
    voices++;
    s.onended = () => { voices--; if (!offline) setTimeout(() => { for (const n of [s, gn, dist, lp, gl, gr, m, dl, dr, sg]) try { n?.disconnect(); } catch { /* gone */ } }, 300); };
    s.start(Math.max(t, ac.currentTime));
  }
  const pickBuf = (arr, u) => arr[Math.min(arr.length - 1, Math.floor(u * arr.length))];
  const LV0 = { drip: 0.13, shower: 0.1, bird: { dove: 0.2, bulbul: 0.22, sparrow: 0.15, blackbird: 0.2 }, frog: 0.45, bell: 0.028, bananaDrip: 0.24, ...(o.levels || {}) };
  const LV = { ...LV0, drip: LV0.drip * db('drips'), shower: LV0.shower * db('shower'), frog: LV0.frog * db('frogs'), bell: LV0.bell * db('bell'), bananaDrip: LV0.bananaDrip * db('bananaDrip'),
    bird: Object.fromEntries(Object.entries(LV0.bird).map(([k, v]) => [k, v * db('birds')])) };
  const DR = B.drips7 || B.drips;

  // ---------------------------------------------------------------- drips (the weather module's drip clock, as v6)
  const lastK = new Map();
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
        // r7: heavier rain (swell) -> heavier eave drops (louder; the timing stays on the visible drip clock)
        const amp = gk * LV.drip * Math.min(1.1, e.sc) * (0.45 + 0.55 * Math.min(1, H / 3)) * (0.55 + 0.45 * hk(e.seed, k, 13)) * Math.pow(E.S?.swell ?? 1, 0.8);
        fire(pickBuf(DR[kind], hk(e.seed, k, 7)), { x: e.x, y: e.landY + 0.03, z: e.z }, amp, t0 + (land - tau0) / speed, { rate: 0.88 + 0.26 * hk(e.seed, k, 11), ref: 1.2 });
      }
      lastK.set(i, last);
    }
    return n;
  }

  // ---------------------------------------------------------------- random processes
  const proc = { birds: { h: 0, thr: -1 }, frogs: { h: 0, thr: -1 }, bell: { h: 0, thr: -1, cool: 0 }, bananaDrip: { h: 0, thr: -1 }, shower: { h: 0, thr: -1 } };
  const pending = [];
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
  const nearOf = (list, P, r) => list.filter((s) => (s.x - P.x) ** 2 + (s.z - P.z) ** 2 < r * r);
  const BIRDS = B.birds7 || B.birds;
  const FIRE = {
    birds(t, S, R) {   // an individual in a tree within 32 m sings a bout: 2-6 phrases 3-9 s apart, varied
      const rainK = smoothstep(0.03, 0.5, S.rain);
      const trees = nearOf(probe.trees, S.pos, 32).filter((q) => (q.x - S.pos.x) ** 2 + (q.z - S.pos.z) ** 2 > 16); const tr = trees.length ? R.pick(trees) : probe.trees[0]; if (!tr) return;
      const w = { dove: 0.3, bulbul: 0.38, sparrow: 0.2 * (1 - 0.6 * rainK), blackbird: 0.12 + 0.45 * S.dusk };
      let u = R() * (w.dove + w.bulbul + w.sparrow + w.blackbird), sp = 'dove';
      for (const k of Object.keys(w)) { if (u < w[k]) { sp = k; break; } u -= w[k]; }
      const pos = { x: tr.x + R.range(-1, 1) * tr.r * 0.6, y: tr.y + R.range(-0.5, 1) * tr.r * 0.4, z: tr.z + R.range(-1, 1) * tr.r * 0.6 };
      const amp = LV.bird[sp] * R.range(0.65, 1), list = BIRDS[sp];
      let last = R.int(0, list.length - 1);
      const sing = (tt, St) => { if (R() < 0.6) last = R.int(0, list.length - 1); fire(list[last], pos, amp * R.range(0.8, 1), tt, { rate: R.range(0.97, 1.03), ref: 2, S: St || S }); };
      sing(t);
      const reps = sp === 'dove' ? R.int(1, 3) : R.int(1, 5);
      let tt = t;
      for (let k = 0; k < reps; k++) { tt += sp === 'dove' ? R.range(2.5, 6) : R.range(3, 9); pending.push({ t: tt, fn: sing }); }
    },
    frogs(t, S, R) {   // a bout by the water, often answered (a chorus on wet nights)
      const spots = nearOf(probe.frogSpots, S.pos, 35).filter((f) => (f.x - S.pos.x) ** 2 + (f.z - S.pos.z) ** 2 > 25); if (!spots.length) return;
      const sp = R.pick(spots), amp = LV.frog * R.range(0.6, 1);
      fire(R.pick(B.frogs), sp, amp, t, { rate: R.range(0.94, 1.06), ref: 1.5 });
      const ans = R() < 0.4 + 0.4 * (S.wet ?? 0) ? R.int(1, 3) : 0;
      for (let k = 0; k < ans && spots.length > 1; k++) { const sp2 = R.pick(spots); pending.push({ t: t + R.range(0.3, 2.2), fn: (tt, St) => fire(R.pick(B.frogs), sp2, amp * R.range(0.5, 0.9), tt, { rate: R.range(0.94, 1.06), ref: 1.5, S: St }) }); }
    },
    bell(t, S, R) {    // the far temple bell (NW): 1 or 3 slow strikes, behind the town (occluded, far)
      proc.bell.cool = t + 60;
      const strikes = R() < 0.3 ? 3 : 1, buf = R.pick(B.bell);
      for (let k = 0; k < strikes; k++) {
        const tt = t + k * R.range(7, 9.5), amp = LV.bell * R.range(0.85, 1) * 6;
        const strike = (ts, St) => { const P = (St || S).pos; fire(buf, { x: P.x - 30, y: P.y + 6, z: P.z - 40 }, amp, ts, { ref: 8, S: St || S, occl: 0.3, send: 2 }); };
        if (k === 0) strike(tt); else pending.push({ t: tt, fn: strike });
      }
    },
    bananaDrip(t, S, R) {
      const bs = nearOf(probe.bananas, S.pos, 18); if (!bs.length) return;
      const b = R.pick(bs);
      fire(R.pick(B.bananaTap), { x: b.x + R.range(-0.5, 0.5), y: b.y + R.range(-0.4, 0.3), z: b.z + R.range(-0.5, 0.5) }, LV.bananaDrip * R.range(0.6, 1), t, { rate: R.range(0.92, 1.08), ref: 1.2 });
    },
    shower(t, S, R) {  // a gust shakes a shower of drops off a wet canopy: 4-20 drops over 0.3-1.2 s
      const trees = nearOf(probe.trees, S.pos, 16).filter((q) => (q.x - S.pos.x) ** 2 + (q.z - S.pos.z) ** 2 > 4); if (!trees.length) return;
      const tr = R.pick(trees), n = R.int(4, 20), span = R.range(0.3, 1.2);
      for (let k = 0; k < n; k++) {
        const tt = t + span * Math.pow(R(), 0.7);
        const pos = { x: tr.x + R.range(-1, 1) * tr.r * 0.7, y: Math.max(tr.y - tr.h * 0.6, tr.y - R.range(1, 3)), z: tr.z + R.range(-1, 1) * tr.r * 0.7 };
        fire(pickBuf(DR.shower || DR.soft, R()), pos, LV.shower * R.range(0.4, 1), tt, { rate: R.range(0.85, 1.15), ref: 1.2 });
      }
    },
  };
  // test only (o.test / trigger): a broadband click 3 m ahead of the listener -> impulse-response pictures of the space
  let clickBuf = null;
  FIRE.click = (t, S) => {
    if (!clickBuf) { const n = 480, x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = (i < 24 ? (i % 2 ? -1 : 1) * (1 - i / 24) : 0); clickBuf = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: ac.sampleRate }); clickBuf.copyToChannel(x, 0); }
    const f = S.fwd; fire(clickBuf, { x: S.pos.x + f.x * 3, y: S.pos.y, z: S.pos.z + f.z * 3 }, 0.5, t, { ref: 1.2, S, occl: 0 });
  };
  const counts = { birds: 0, frogs: 0, bell: 0, bananaDrip: 0, shower: 0, koi: 0, click: 0 };
  function trigger(kind, t, S, R) { if (FIRE[kind]) { counts[kind]++; FIRE[kind](t, S, R); } }
  let lastGust = null;
  function events(t0, t1, S, R) {
    E.S = S;
    const A = S.A, rainK = smoothstep(0.03, 0.5, S.rain), P = S.pos;
    for (let k = pending.length - 1; k >= 0; k--) if (pending[k].t < t1) { const f = pending[k]; pending.splice(k, 1); f.fn(Math.max(t0, f.t), S); }
    const g = S.gust, dg = lastGust === null ? 0 : Math.max(0, g - lastGust) / Math.max(1e-3, t1 - t0); lastGust = g;
    const wet = S.rain > 0.05 ? 1 : (S.wet ?? 0);
    const after = (1 - rainK) * (S.wet ?? 0);   // just after the rain: birds come out
    const rate = {
      birds: S.day * (0.08 * (1 - 0.75 * rainK) + 0.012 + 0.06 * after),
      frogs: nearOf(probe.frogSpots, P, 35).length ? smoothstep(0.2, 0.8, S.dusk + S.night) * (0.07 + 0.12 * rainK + 0.06 * wet) : 0,
      bell: t0 >= proc.bell.cool ? (1 / 120) * (1 + 0.6 * S.dusk + 0.2 * S.night) : 0,
      bananaDrip: (1 - rainK) * (S.wet ?? 1) * 0.25 * nearOf(probe.bananas, P, 18).length * (1 + 3 * smoothstep(0.5, 0.9, g)),
      shower: wet * nearOf(probe.trees, P, 16).length * (0.002 + 0.15 * dg * smoothstep(0.5, 0.85, g)) * (1 - 0.5 * A.interior),
    };
    for (const k of Object.keys(rate)) if (on(k)) hazard(proc[k], rate[k], t0, t1, R, (t) => { counts[k]++; FIRE[k](t, S, R); });
  }
  function koi() { /* r6: silent */ }

  // ---------------------------------------------------------------- lifecycle
  function listener() { /* v7: no AudioListener (pair panning reads S.pos / S.fwd in apply / fire) */ }
  function start(S) { E.S = S; apply(S, 0, 'set'); }
  function dispose() {
    for (const s of sources) { try { s.stop(); s.disconnect(); } catch { /* */ } }
    for (const n of nodes) { try { if (n.port) n.port.postMessage('stop'); n.disconnect(); } catch { /* */ } }
    sources.length = 0; nodes.length = 0;
  }
  return { v: 7, ac, B, out, pre, trim, apply, levels, listener, start, drips, events, trigger, koi, fire, dispose, LV, counts, get voices() { return voices; }, setp, E };
}
