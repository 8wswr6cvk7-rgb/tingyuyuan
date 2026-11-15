// Camera rig: 'orbit' (miniature-model view, drag/rotate/zoom) and 'fp' (first-person walk).
// r4: 'cine' (运镜) = the camera is driven by src/core/cinecam.js (ctx.cinecam); the rig only steps aside.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { walk, settle, BODY } from './collision.js';
import { POIS } from '../layout.js';

export class CameraRig {
  constructor(ctx) {
    this.ctx = ctx;
    const cam = ctx.camera, dom = ctx.renderer.domElement;
    this.mode = 'orbit';
    this.orbit = new OrbitControls(cam, dom);
    Object.assign(this.orbit, {
      enableDamping: true, dampingFactor: 0.06, rotateSpeed: 0.55, zoomSpeed: 0.8, panSpeed: 0.7,
      // round 3: max 55 m (default view is ~38 m) and never straight down: the garden stays a miniature model,
      // the borrowed town around it is never framed as a grey grid from above
      minDistance: 2.5, maxDistance: 55, minPolarAngle: 0.3, maxPolarAngle: Math.PI * 0.485, screenSpacePanning: false,
    });
    this.orbit.zoomToCursor = true;
    // round 3: keep the orbit target inside the garden (pan / zoom-to-cursor): shift camera + target together
    const TB = { x0: -27, x1: 27, y0: 0, y1: 3, z0: -21, z1: 21 };
    const _dt = new THREE.Vector3();
    this.orbit.addEventListener('change', () => {
      if (this.mode !== 'orbit' || this.fly) return;
      const t = this.orbit.target;
      _dt.set(THREE.MathUtils.clamp(t.x, TB.x0, TB.x1) - t.x, THREE.MathUtils.clamp(t.y, TB.y0, TB.y1) - t.y, THREE.MathUtils.clamp(t.z, TB.z0, TB.z1) - t.z);
      if (_dt.lengthSq() > 0) { t.add(_dt); cam.position.add(_dt); }
    });
    const ov = POIS.overview;
    cam.position.set(...ov.pos); this.orbit.target.set(...ov.look); this.orbit.update();
    // first-person state
    this.feet = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.keys = new Set();
    this.locked = false;
    this.fly = null;          // camera tween {from,to,t}
    this.savedOrbit = null;
    this._bind(dom);
  }

  _bind(dom) {
    addEventListener('keydown', (e) => {
      const tg = e.target, tag = tg?.tagName;
      const isRange = tag === 'INPUT' && tg.type === 'range';
      if (tag === 'TEXTAREA' || (tag === 'INPUT' && !isRange)) return;
      // round 3: a focused time slider no longer swallows walking: in first person it gives the focus back
      // (arrow keys walk instead of scrubbing the clock); in orbit mode the slider keeps its arrow keys
      if (isRange) { if (this.mode !== 'fp') return; tg.blur(); if (e.code.startsWith('Arrow')) e.preventDefault(); }
      this.keys.add(e.code);
      if (this.mode === 'fp' && e.code === 'Escape' && !this.locked) this.exitFP();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    // round 3: only a CLICK (< 4 px of movement) locks the pointer; a drag stays a pure look gesture
    let down = null;
    dom.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    dom.addEventListener('click', (e) => {
      const moved = down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) : 0;
      down = null;
      if (this.mode === 'fp' && !this.locked && moved < 4) dom.requestPointerLock?.();
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === dom;
      if (this.locked) this.lockBlocked = false;
      this.ctx.ui?.setLocked?.(this.locked);
    });
    document.addEventListener('pointerlockerror', () => this._lockFailed());
    document.addEventListener('mousemove', (e) => {
      if (this.mode !== 'fp' || !this.locked) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.0022, -1.35, 1.35);
    });
    // drag-to-look when not pointer-locked (also touch friendly)
    let drag = null;
    dom.addEventListener('pointerdown', (e) => { if (this.mode === 'fp' && !this.locked) drag = { x: e.clientX, y: e.clientY }; });
    addEventListener('pointerup', () => { drag = null; });
    addEventListener('pointermove', (e) => {
      if (!drag || this.mode !== 'fp' || this.locked) return;
      this.yaw -= (e.clientX - drag.x) * 0.004; this.pitch = THREE.MathUtils.clamp(this.pitch - (e.clientY - drag.y) * 0.004, -1.35, 1.35);
      drag = { x: e.clientX, y: e.clientY };
    });
  }

  /**
   * 11-13 (client: "漫游要像第一人称游戏，不用抓着画面转头"): lock the mouse at once. Call it from a user gesture
   * (the 漫游 button, a POI chip, key V): browsers only grant pointer lock inside one. Raw mouse input
   * (unadjustedMovement) where supported, plain lock otherwise. Refused (embedded frame without allow-pointer-lock,
   * Esc cool-down): drag-to-look stays, the hint says why.
   */
  lockPointer() {
    const dom = this.ctx.renderer.domElement;
    if (this.mode !== 'fp' || this.locked || !dom.requestPointerLock) return;
    const plain = () => { try { const q = dom.requestPointerLock(); q?.catch?.(() => this._lockFailed()); } catch (e) { this._lockFailed(); } };
    try {
      const p = dom.requestPointerLock({ unadjustedMovement: true });
      if (p?.catch) p.catch(plain);
    } catch (e) { plain(); }
  }
  _lockFailed() {
    // only an embedded frame is a lasting refusal; anything else (Esc cool-down) just needs another click
    let framed = false; try { framed = window.self !== window.top; } catch (e) { framed = true; }
    this.lockBlocked = framed;
    this.ctx.ui?.setLocked?.(this.locked);
  }

  /** Enter first person at a POI key (or {pos, look}). */
  enterFP(poiKey = 'courtyard') {
    const p = typeof poiKey === 'string' ? POIS[poiKey] : poiKey;
    if (!p) return;
    if (this.mode === 'cine') this.ctx.cinecam?.exit({ instant: true });   // r4 cinecam: leave 运镜 first
    if (this.mode === 'orbit') this.savedOrbit = { pos: this.ctx.camera.position.clone(), target: this.orbit.target.clone() };
    this.mode = 'fp';
    this.orbit.enabled = false;
    const eye = new THREE.Vector3(...p.pos), look = new THREE.Vector3(...p.look);
    this.feet.set(eye.x, eye.y - BODY.EYE, eye.z);
    this._clearSpot(this.feet);
    for (let i = 0; i < 12; i++) settle(this.ctx.collision, this.feet);   // converge (no drop when the tween ends)
    const d = look.clone().sub(eye);
    this.yaw = Math.atan2(-d.x, -d.z);
    this.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    this._tween(this.ctx.camera.position.clone(), this._fpEye(), 1.2);
    this.ctx.ui?.setMode?.('fp');
  }
  exitFP() {
    if (this.mode === 'cine') { this.ctx.cinecam?.exit({ to: 'orbit' }); return; }   // r4 cinecam: 运镜 -> 环视
    if (this.mode !== 'fp') return;
    if (document.pointerLockElement) document.exitPointerLock();
    this.mode = 'orbit';
    const s = this.savedOrbit || { pos: new THREE.Vector3(...POIS.overview.pos), target: new THREE.Vector3(...POIS.overview.look) };
    this.orbit.target.copy(s.target);
    this._tween(this.ctx.camera.position.clone(), s.pos.clone(), 1.4, () => { this.orbit.enabled = true; });
    this.ctx.ui?.setMode?.('orbit');
  }
  goOrbitPOI(key) {
    const p = POIS[key]; if (!p) return;
    if (this.mode === 'cine') this.ctx.cinecam?.exit({ instant: true, to: 'orbit' });   // r4 cinecam
    if (this.mode === 'fp') this.exitFP();
    this.orbit.target.set(...p.look);
    this._tween(this.ctx.camera.position.clone(), new THREE.Vector3(...p.pos), 1.6, () => { this.orbit.enabled = true; });
  }
  /**
   * Round 3: a spawn point overlapping an obstacle in several directions (e.g. inside a column: the walker's
   * depenetration gets symmetric hits and cannot push out) is moved to the nearest clear spot, searching rings
   * outward in 0.1 m steps (up to 1.5 m) on walkable ground within a step of the original height.
   */
  _clearSpot(feet) {
    const col = this.ctx.collision;
    if (!col?.obstMesh) return false;
    const R = BODY.RADIUS + 0.02, d = new THREE.Vector3(), o = new THREE.Vector3();
    const blocked = (x, y, z) => {
      let n = 0;
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4; d.set(Math.cos(a), 0, Math.sin(a));
        for (const hy of [0.45, 0.95, 1.5]) { o.set(x, y + hy, z); if (col.probe(o, d, R)) { n++; break; } }
      }
      return n;
    };
    if (blocked(feet.x, feet.y, feet.z) < 2) return false;
    for (let r = 0.1; r <= 1.501; r += 0.1) {
      const steps = Math.max(8, Math.round(2 * Math.PI * r / 0.1));
      for (let i = 0; i < steps; i++) {
        const a = i / steps * Math.PI * 2, x = feet.x + Math.cos(a) * r, z = feet.z + Math.sin(a) * r;
        const g = col.groundAt(x, z, feet.y + BODY.STEP + 0.02, BODY.STEP + 1.0);
        if (g === null || Math.abs(g - feet.y) > BODY.STEP) continue;
        if (blocked(x, g, z) === 0) { feet.set(x, g, z); return true; }
      }
    }
    return false;
  }
  _fpEye() { return new THREE.Vector3(this.feet.x, this.feet.y + BODY.EYE, this.feet.z); }
  _tween(from, to, dur, done) { this.fly = { from, to, t: 0, dur, done }; this.orbit.enabled = false; }

  /** Place the camera. In screenshot mode (?shot) the camera is frozen exactly there (no orbit clamping,
   *  so ceiling / looking-up views work). */
  setView(pos, look) {
    this.orbit.target.set(...look); this.ctx.camera.position.set(...pos); this.ctx.camera.lookAt(...look);
    if (this.ctx.isShot) { this.fixed = true; this.orbit.enabled = false; return; }
    this.orbit.update();
  }

  update(dt) {
    const cam = this.ctx.camera;
    if (this.fixed) return;
    if (this.mode === 'cine') return;   // r4 cinecam: ctx.cinecam.beforeFrame drives the camera
    if (this.fly) {
      const f = this.fly; f.t += dt / f.dur; const k = f.t >= 1 ? 1 : 1 - Math.pow(1 - f.t, 3);
      if (this.mode === 'fp') f.to.copy(this._fpEye());
      cam.position.lerpVectors(f.from, f.to, k);
      if (this.mode === 'fp') this._applyFPRotation(k); else cam.lookAt(this.orbit.target);
      if (f.t >= 1) { this.fly = null; f.done?.(); }
      return;
    }
    if (this.mode === 'orbit') { this.orbit.update(); return; }
    // first-person walk
    const k = this.keys;
    const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const side = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    // 11-13 (client: "按住 shift 跑步"): Shift = a real run (4.5 m/s, was a 2.6 m/s brisk walk), walk 1.25 m/s;
    // the speed eases toward the target (~0.25 s to full run, quicker to stop) instead of jumping
    const running = k.has('ShiftLeft') || k.has('ShiftRight');
    const target = (fwd || side) ? (running ? 4.5 : 1.25) : 0;
    this.fpSpeed = this.fpSpeed ?? 0;
    this.fpSpeed += (target - this.fpSpeed) * (1 - Math.exp(-dt * (target > this.fpSpeed ? 9 : 14)));
    if (k.has('KeyQ')) this.yaw += 1.6 * dt;
    if (k.has('KeyE')) this.yaw -= 1.6 * dt;
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const wish = new THREE.Vector3((-sy * fwd + cy * side), 0, (-cy * fwd - sy * side));
    if (wish.lengthSq() > 0) { wish.normalize(); this.fpDir = (this.fpDir || new THREE.Vector3()).copy(wish); }
    else if (this.fpSpeed > 0.05 && this.fpDir) wish.copy(this.fpDir);   // coasting to a stop
    else this.fpSpeed = 0;
    wish.multiplyScalar(this.fpSpeed * dt);
    // sub-steps of <= 8 cm: the slide / step-up probes stay as reliable at a run as at a walk
    const n = Math.max(1, Math.ceil(wish.length() / 0.08));
    wish.divideScalar(n);
    for (let i = 0; i < n; i++) walk(this.ctx.collision, this.feet, wish);
    cam.position.copy(this._fpEye());
    this._applyFPRotation(1);
  }
  _applyFPRotation(k) {
    const cam = this.ctx.camera;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    if (k >= 1) cam.quaternion.copy(q); else cam.quaternion.slerp(q, Math.min(1, k * 1.2));
  }
}
