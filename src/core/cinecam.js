// =============================================================================
//  运镜 — cinematic camera mode (round 4). A third camera mode next to 环视 (orbit) and 漫游 (first person).
// =============================================================================
//  Files: cinecam/shots.js (authored shot library), cinecam/path.js (centripetal Catmull-Rom, arc length,
//  eased timing, handheld drift, lens maths), cinecam/ui.js (button / shot list / letterbox / dissolves /
//  keys), cinecam/edit.js (?cinedit=1 keyframe recorder), cinecam/verify.js (clearance raycasts, frame grabs).
//
//  API (ctx.cinecam) — also built in ?shot=1 pages, for the offline video mode:
//    shots                          the shot definitions (cinecam/shots.js), in library order
//    duration(id)                   seconds
//    evaluate(id, t, opts?)         -> { shotId, t, u, progress, position: Vector3, target: Vector3, roll (rad),
//                                        fov (vertical deg for opts.aspect | camera.aspect), hfov, focalLength (mm,
//                                        full-frame equivalent), focusDist (m | null = autofocus), aperture (f-number,
//                                        = fstop), timeOfDay (h | null = keep), rain (0..1 | null),
//                                      timeLapse (r5: true = timeOfDay is keyed within the shot; use it per frame) }
//                                   PURE: a function of (id, t, opts) only — no real time, no state. opts:
//                                   { handheld: true | false | factor, aspect }.
//    sequence                       { ids, items: [{ index, shotId, start, duration, end, transition: {type:
//                                   'cut' | 'dissolve', duration}, timeOfDay, rain (both resolved: 'keep' inherits
//                                   the previous item) }], duration }
//    evaluateSequence(T, opts?)     state at sequence time T (+ itemIndex, dissolve: null | { fromShotId, fromT
//                                   (= the outgoing shot's last frame, held), weight 1 -> 0 }); opts.loop wraps T.
//    apply(state, { cut, env })     put a state on the camera + camera FX lens (+ env time / rain unless env:false).
//                                   cut: snap auto exposure, focus, lamps and the env (no adaptation across a cut).
//    enter({ shot }) / exit({ to }) / toggle() / play() / pause() / next() / prev() / playShot(id)  (real time)
//    state                          the real-time player (active, playing, auto, index, t, letterbox, handheld)
//    checkClearance(ids?, opts?)    dev: raycast clearance of the camera paths (cinecam/verify.js)
//  URL: ?cine=<id>|all (start in 运镜) | ?cineclock=<fps> (fixed-step clock: frame-exact playback) |
//       ?shot=1&cine=<id>&cinet=<s> or &cineseq=<T> (hold a still for screenshots) | ?cinedit=1 (authoring)
//       ?cinehh=0 (handheld off) | ?cinelb=0 (letterbox off)
//       r8: ?cineset=tour|film picks the 'play all' order (cinecam/shots.js SEQUENCES; default tour = 入园游览;
//       film = the r4-r7 film sequence, which tools/film/film.mjs loads) | ?tourmap=0 (no route map, cinecam/tourmap.js)
//  Main-loop hooks (src/main.js): beforeFrame(dt) runs BEFORE env.update / fx.beforeFrame (this frame's
//  camera, fov, focus and time of day are what every FX sees); afterRender() right after the frame is drawn
//  (dissolve capture, frame grabs).
import * as THREE from 'three';
import { SHOTS, SEQUENCES, DEFAULT_SEQUENCE } from './cinecam/shots.js';
import { makePath, easeRamp, keyed, makeHandheld, hashStr, hfovOf, vfovOf, SCOPE } from './cinecam/path.js';

const DEFAULT_TIME = 14, DEFAULT_RAIN = 0.55;
const circ = (a, b) => { const x = (((a - b) % 24) + 24) % 24; return Math.min(x, 24 - x); };

function compileShot(def) {
  if (!def || !def.id || !Array.isArray(def.pos) || !def.pos.length) throw new Error('cinecam: bad shot definition');
  const look = Array.isArray(def.look) && def.look.length ? def.look : def.pos.map((p) => [p[0], p[1], p[2] - 5]);
  return { def, P: makePath(def.pos), L: makePath(look), hh: makeHandheld(hashStr(def.id)), duration: Math.max(0.5, +def.duration || 10) };
}

export function createCinecam(ctx) {
  const { camera, params } = ctx;
  const lib = new Map();
  for (const s of SHOTS) lib.set(s.id, compileShot(s));
  const get = (id) => { const s = lib.get(id); if (!s) throw new Error('cinecam: unknown shot ' + id); return s; };

  // ------------------------------------------------------------------ pure evaluation
  const _dir = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
  function evaluate(id, t, o = {}) {
    const s = get(id), d = s.def, D = s.duration;
    const T = Math.min(D, Math.max(0, +t || 0));
    const u = T / D;
    const ease = d.ease || [0.3, 0.3];
    const e = easeRamp(u, ease[0], ease[1], ease[2], ease[3]);   // r6: optional [.., holdIn, holdOut]
    const p = s.P.at(e), q = s.L.at(e);
    const position = new THREE.Vector3(p[0], p[1], p[2]), target = new THREE.Vector3(q[0], q[1], q[2]);
    // focus on the look point (along the view axis), before the handheld drift: focus does not breathe with it
    const lookDist = Math.max(0.05, position.distanceTo(target));
    let roll = 0;
    const hk = o.handheld === undefined || o.handheld === true ? 1 : o.handheld === false ? 0 : +o.handheld;
    const amp = (d.handheld ?? 0) * hk;
    if (amp > 0) {
      const h = s.hh(T);
      position.x += h.x * amp; position.y += h.y * amp; position.z += h.z * amp;
      _dir.subVectors(target, position);
      const L = _dir.length();
      _dir.applyAxisAngle(_up, h.yaw * amp);
      _right.crossVectors(_dir, _up);
      if (_right.lengthSq() > 1e-8) { _right.normalize(); _dir.applyAxisAngle(_right, h.pitch * amp); }
      target.copy(position).addScaledVector(_dir.normalize(), L);
      roll = h.roll * amp;
    }
    const focal = keyed(d.focal, u, 35);
    const aspect = o.aspect || camera.aspect || 16 / 9;
    let focusDist;
    if (d.focus === 'auto') focusDist = null;
    else if (d.focus === undefined || d.focus === null || d.focus === 'target') focusDist = lookDist;
    else focusDist = keyed(d.focus, u, lookDist);
    const fstop = keyed(d.fstop, u, 4);
    const lapse = Array.isArray(d.time);
    return {
      shotId: id, t: T, u, progress: e, position, target, roll,
      fov: vfovOf(focal, aspect), hfov: hfovOf(focal), focalLength: focal, aspect,
      focusDist, aperture: fstop, fstop, timeOfDay: lapse ? keyed(d.time, u, 14) : (d.time ?? null), rain: d.rain ?? null,
      timeLapse: lapse,   // r5: the shot carries its own time-lapse (timeOfDay changes within the shot)
    };
  }
  const duration = (id) => get(id).duration;

  // ------------------------------------------------------------------ sequence (play all)
  function buildSequence(list) {
    const items = []; let start = 0, time = null, rain = null;
    list.forEach((id, index) => {
      const s = get(id), d = s.def;
      const lapse = Array.isArray(d.time);   // r5 time-lapse: the item carries the start hour, later 'keep' shots the end hour
      time = lapse ? d.time[0][1] : (d.time ?? time ?? DEFAULT_TIME); rain = d.rain ?? rain ?? DEFAULT_RAIN;
      const type = d.transition === 'dissolve' ? 'dissolve' : 'cut';
      items.push({ index, shotId: id, start, duration: s.duration, end: start + s.duration,
        transition: { type, duration: type === 'dissolve' ? (d.dissolve ?? 1.2) : 0 }, timeOfDay: time, rain,
        timeLapse: lapse ? d.time.map((k) => [k[0], k[1]]) : null });
      if (lapse) time = d.time[d.time.length - 1][1];
      start += s.duration;
    });
    return { ids: [...list], items, duration: start, scope: SCOPE };
  }
  // r8: the sequence set (?cineset=tour|film; default tour); evaluate / evaluateSequence stay pure per page
  const seqName = Object.prototype.hasOwnProperty.call(SEQUENCES, params.get('cineset') || '') ? params.get('cineset') : DEFAULT_SEQUENCE;
  const sequence = buildSequence(SEQUENCES[seqName].filter((id) => lib.has(id)));
  sequence.name = seqName;
  function itemAt(T) {
    const its = sequence.items;
    for (let i = its.length - 1; i >= 0; i--) if (T >= its[i].start) return its[i];
    return its[0];
  }
  function evaluateSequence(T, o = {}) {
    const D = sequence.duration;
    T = o.loop ? ((T % D) + D) % D : Math.min(D, Math.max(0, T));
    const it = itemAt(T), t = T - it.start;
    const st = evaluate(it.shotId, t, o);
    if (!st.timeLapse) st.timeOfDay = it.timeOfDay;   // r5: a time-lapse shot keeps its keyed hour
    st.rain = it.rain; st.itemIndex = it.index; st.sequenceT = T;
    st.dissolve = null;
    const tr = it.transition;
    if (tr.type === 'dissolve' && t < tr.duration) {
      const prev = it.index > 0 ? sequence.items[it.index - 1] : (o.loop ? sequence.items[sequence.items.length - 1] : null);
      const x = t / tr.duration;
      st.dissolve = { fromShotId: prev ? prev.shotId : null, fromT: prev ? prev.duration : 0, weight: 1 - x * x * (3 - 2 * x) };
    }
    return st;
  }

  // ------------------------------------------------------------------ apply to the live camera / FX / env
  const camFx = () => ctx.fx?.get?.('camera') || null;
  function snapWorld() {
    const L = ctx.lights;
    if (L) { for (const r of L.lamps || []) r.lit = -1; for (const r of L.emissives || []) r.lit = -1; }
  }
  function applyEnv(timeOfDay, rain, cut) {
    const env = ctx.env; let jumped = false;
    if (timeOfDay !== null && timeOfDay !== undefined && circ(env.time, timeOfDay) > 0.01) {
      if (cut) { env.setTime(timeOfDay); jumped = true; } else env.goTo(timeOfDay);
    }
    if (rain !== null && rain !== undefined && Math.abs(env.rainTarget - rain) > 1e-3) { env.setRain(rain); if (cut) env.rain = rain; }
    return jumped;
  }
  let lastApplied = null;
  function apply(st, o = {}) {
    // r5: a held still / video frame of a time-lapse shot sets its hour every frame (no adaptation, no snap)
    if (st.timeLapse && o.cut === false && o.env !== false && st.timeOfDay !== null) ctx.env.setTime(st.timeOfDay);
    camera.position.copy(st.position);
    camera.up.set(0, 1, 0);
    camera.lookAt(st.target);
    if (st.roll) camera.rotateZ(st.roll);
    if (Math.abs(camera.fov - st.fov) > 1e-7) { camera.fov = st.fov; camera.updateProjectionMatrix(); }
    camera.updateMatrixWorld();
    const cf = camFx();
    if (cf) {
      cf.cfg.forceFP = true;                              // camera FX lens + DOF outside first person
      cf.cfg.N = st.fstop ?? st.aperture ?? 4;
      cf.cfg.manualFocus = st.focusDist > 0 ? st.focusDist : -1;
      if (o.cut) cf.snap?.(3);
    }
    if (o.env !== false) {
      const jumped = applyEnv(st.timeOfDay, st.rain, !!o.cut);
      if (o.cut) { if (jumped) snapWorld(); ctx.env.update(0, true); }
    }
    lastApplied = st;
  }

  // ------------------------------------------------------------------ real-time player
  const fixedStep = params.has('cineclock') ? 1 / Math.max(1, parseFloat(params.get('cineclock')) || 30) : 0;
  const P = {
    active: false, playing: true, auto: true, index: 0, t: 0, speed: 1, started: false,
    letterbox: params.get('cinelb') !== '0', handheld: params.get('cinehh') !== '0',
    pending: null, captureReq: false, prev: null, hold: null, clock: 0, setTime: null, draft: null,
  };
  const ids = () => sequence.ids;
  const curId = () => P.draft || ids()[P.index];   // P.draft: an unsequenced shot being previewed (?cinedit=1)
  const transitionInto = (i) => sequence.items[i]?.transition || { type: 'cut', duration: 0 };

  function saveLive() {
    const rig = ctx.rig, cf = camFx();
    if (rig.fly) { const f = rig.fly; rig.fly = null; camera.position.copy(f.to); f.done?.(); }
    if (document.pointerLockElement) document.exitPointerLock?.();
    return {
      mode: rig.mode, pos: camera.position.clone(), quat: camera.quaternion.clone(), fov: camera.fov,
      target: rig.orbit.target.clone(), feet: rig.feet.clone(), yaw: rig.yaw, pitch: rig.pitch, savedOrbit: rig.savedOrbit,
      time: ctx.env.time, rainTarget: ctx.env.rainTarget,
      lens: cf ? { forceFP: cf.cfg.forceFP, N: cf.cfg.N, manualFocus: cf.cfg.manualFocus } : null,
    };
  }
  function restoreLive(prev, to) {
    const rig = ctx.rig, cf = camFx();
    camera.fov = prev.fov; camera.updateProjectionMatrix();
    if (cf && prev.lens) Object.assign(cf.cfg, prev.lens);
    cf?.snap?.(3);
    // time of day / rain: give back the visitor's own, unless they changed it while the film ran
    const env = ctx.env;
    if (P.setTime !== null && circ(env.time, P.setTime) < 0.02 && !env.transition && circ(env.time, prev.time) > 0.01) { env.setTime(prev.time); snapWorld(); }
    if (Math.abs(env.rainTarget - prev.rainTarget) > 1e-3) { env.setRain(prev.rainTarget); env.rain = prev.rainTarget; }
    P.setTime = null;
    const mode = to === 'orbit' || to === 'fp' ? to : prev.mode;
    rig.fly = null;
    if (mode === 'fp' && prev.mode === 'fp') {
      rig.mode = 'fp'; rig.orbit.enabled = false;
      rig.feet.copy(prev.feet); rig.yaw = prev.yaw; rig.pitch = prev.pitch; rig.savedOrbit = prev.savedOrbit;
      camera.position.copy(rig._fpEye()); rig._applyFPRotation(1);
    } else {
      // orbit: the orbit view the visitor left (or the one saved before 漫游, or the overview)
      const so = prev.mode === 'orbit' ? { pos: prev.pos, target: prev.target } : prev.savedOrbit;
      const ov = ctx.layout.POIS.overview;
      rig.mode = 'orbit';
      rig.orbit.target.copy(so ? so.target : new THREE.Vector3(...ov.look));
      camera.position.copy(so ? so.pos : new THREE.Vector3(...ov.pos));
      camera.up.set(0, 1, 0); camera.lookAt(rig.orbit.target);
      rig.orbit.enabled = true; rig.orbit.update();
    }
    camera.updateMatrixWorld();
    ctx.env.update(0, true);
    ctx.ui?.setMode?.(rig.mode);
    // r6 (a5-reqs#2): the panel's 漫游 exit when 运镜 was entered from 环视: back to the orbit view first (so 环视
    // later returns there), then walk in from the courtyard like the main bar's 漫游
    if (mode === 'fp' && prev.mode !== 'fp') rig.enterFP?.('courtyard');
  }

  /** queue a switch to sequence index i (a dissolve captures the outgoing frame first, in afterRender) */
  function requestSwitch(i, tr, draft = null) {
    const n = ids().length; i = ((i % n) + n) % n;
    tr = tr || transitionInto(i);
    const needCapture = tr.type === 'dissolve' && !!ui;
    P.pending = { kind: 'shot', index: i, tr, ready: !needCapture, draft };
    P.captureReq = needCapture;
  }
  function startShot(i, tr, draft = null) {
    P.index = i; P.t = 0; P.started = true; P.draft = draft;
    const id = curId(), d = get(id).def;
    const st = evaluate(id, 0, { handheld: P.handheld });
    // the shot's own time / rain, else keep the current ones (real time: 'keep' really keeps)
    apply(st, { cut: true });
    if (d.time !== null && d.time !== undefined) P.setTime = st.timeOfDay;
    if (ui) { if (tr.type === 'dissolve') ui.dissolveStart(tr.duration); else ui.dissolveStop(); ui.onShot(draft ? { index: -1 } : sequence.items[i], d); }
  }

  function enter(o = {}) {
    if (ctx.isShot) return false;
    let i = 0;
    if (o.shot && o.shot !== 'all') { const k = ids().indexOf(o.shot); if (k >= 0) i = k; }
    else if (o.index !== undefined) i = o.index;
    if (P.active) { requestSwitch(i, { type: 'dissolve', duration: 0.8 }); P.playing = true; return true; }
    P.prev = saveLive();
    ctx.rig.mode = 'cine'; ctx.rig.orbit.enabled = false;
    P.active = true; P.playing = true; P.started = false; P.t = 0; P.index = i;
    requestSwitch(i, { type: 'dissolve', duration: 1.0 });
    ui?.setActive(true);
    ctx.ui?.setMode?.('cine');
    return true;
  }
  function exit(o = {}) {
    if (!P.active) return false;
    if (o.instant || !ui) { finishExit(o.to); return true; }
    P.pending = { kind: 'exit', to: o.to, ready: false, tr: { type: 'dissolve', duration: 0.9 } };
    P.captureReq = true;
    return true;
  }
  function finishExit(to) {
    P.active = false; P.pending = null; P.captureReq = false; P.started = false;
    const prev = P.prev; P.prev = null;
    if (prev) restoreLive(prev, to);
    ui?.setActive(false);
  }
  const toggle = () => (P.active ? exit() : enter());
  const play = () => { P.playing = true; ui?.refresh(); };
  const pause = () => { P.playing = false; ui?.refresh(); };
  const togglePlay = () => (P.playing ? pause() : play());
  const next = () => { if (P.active) requestSwitch(P.index + 1, { type: 'cut', duration: 0 }); };
  const prevShot = () => { if (P.active) requestSwitch(P.t > 1.5 ? P.index : P.index - 1, { type: 'cut', duration: 0 }); };
  const playShot = (id) => {
    const k = ids().indexOf(id); if (k < 0) return false;
    if (!P.active) return enter({ shot: id });
    requestSwitch(k, { type: 'dissolve', duration: 0.6 }); P.playing = true; return true;
  };

  // ------------------------------------------------------------------ per frame (main loop hooks)
  function beforeFrame(dt) {
    const step = fixedStep > 0 ? fixedStep : dt;
    P.clock += step;
    if (P.hold) { apply(P.hold, { cut: false, env: false }); return; }
    ui?.frame(step);
    if (!P.active) return;
    const pd = P.pending;
    if (pd && pd.ready) {
      P.pending = null;
      if (pd.kind === 'exit') { finishExit(pd.to); ui?.dissolveStart(pd.tr.duration); return; }
      startShot(pd.index, pd.tr, pd.draft);
      return;
    }
    if (!P.started) return;                 // entering: the live view renders once more (it is captured)
    if (P.playing && !pd) {
      P.t += step * P.speed;
      const D = duration(curId());
      if (P.t >= D) { P.t = D; if (P.draft) requestSwitch(P.index, { type: 'cut', duration: 0 }, P.draft); else requestSwitch(P.auto ? P.index + 1 : P.index); }
    }
    const st = evaluate(curId(), P.t, { handheld: P.handheld });
    apply(st, { cut: false, env: false });
    // r5: time-lapse shots drive the clock (env.setTime: no transition; PMREM refresh is throttled by env)
    if (st.timeLapse && st.timeOfDay !== null) { ctx.env.setTime(st.timeOfDay); P.setTime = st.timeOfDay; }
  }
  const hooks = { afterRender: [] };
  function afterRender() {
    if (P.captureReq) {
      P.captureReq = false;
      try { ui?.capture(ctx.renderer.domElement); } catch (e) { console.warn('[cinecam] capture failed', e); }
      if (P.pending) P.pending.ready = true;
    }
    for (const fn of hooks.afterRender) { try { fn(); } catch (e) { console.error('[cinecam hook]', e); } }
  }

  // ------------------------------------------------------------------ dev / tools
  function registerShot(def) { lib.set(def.id, compileShot(def)); return def.id; }
  /** dev (?cinedit=1): play an unsequenced shot definition on a loop until next / prev / exit */
  function previewShot(def) {
    registerShot(def);
    if (!P.active) { enter(); }
    requestSwitch(P.index, { type: 'cut', duration: 0 }, def.id); P.playing = true;
  }
  async function checkClearance(list, opts) {
    const V = await import('./cinecam/verify.js');
    return V.checkClearance(api, ctx, list || SHOTS.map((s) => s.id), opts);
  }
  /** still: hold a shot state (re-applied every frame); 'keep' time / rain resolved from the sequence */
  function holdShot(id, t, o = {}) {
    const st = evaluate(id, t, { handheld: P.handheld, ...o });
    const k = sequence.ids.indexOf(id);
    if (k >= 0 && o.inherit !== false) { st.timeOfDay = st.timeOfDay ?? sequence.items[k].timeOfDay; st.rain = st.rain ?? sequence.items[k].rain; }
    apply(st, { cut: true });
    P.hold = st;
    return st;
  }
  function holdSequence(T, o = {}) { const st = evaluateSequence(T, o); apply(st, { cut: true }); P.hold = st; return st; }
  function release() { P.hold = null; }

  let ui = null;
  const api = {
    shots: SHOTS, sequence, sequenceName: seqName, sequenceNames: Object.keys(SEQUENCES), duration, evaluate, evaluateSequence, apply,
    enter, exit, toggle, play, pause, togglePlay, next, prev: prevShot, playShot,
    get state() { return P; }, get active() { return P.active; },
    get currentShotId() { return P.active && P.started ? curId() : null; },
    get sequenceTime() { return P.active ? (sequence.items[P.index]?.start ?? 0) + P.t : 0; },
    get fixedStep() { return fixedStep; },
    setLetterbox(b) { P.letterbox = !!b; ui?.refresh(); },
    setHandheld(b) { P.handheld = !!b; ui?.refresh(); },
    setAuto(b) { P.auto = !!b; ui?.refresh(); },
    beforeFrame, afterRender, hooks, registerShot, previewShot, checkClearance, holdShot, holdSequence, release,
    /** build the DOM UI (not in ?shot=1 pages) */
    async initUI() {
      if (ctx.isShot || ui) return;
      const U = await import('./cinecam/ui.js');
      ui = U.createCineUI(ctx, api);
      if (params.get('cinedit') === '1') { const E = await import('./cinecam/edit.js'); E.createEditor(ctx, api); }
      const c = params.get('cine');
      if (c) enter({ shot: c });
    },
  };
  // shot-mode stills: ?shot=1&cine=<id>&cinet=<s> | &cineseq=<T>
  if (ctx.isShot) {
    if (params.has('cineseq')) holdSequence(parseFloat(params.get('cineseq')) || 0);
    else if (params.has('cine') && lib.has(params.get('cine'))) holdShot(params.get('cine'), parseFloat(params.get('cinet') || '0'));
  }
  return api;
}
