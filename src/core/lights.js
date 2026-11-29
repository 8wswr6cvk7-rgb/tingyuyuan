// Managed practical lights (lanterns, candles, oil lamps), night emissives and
// daylight "portal" fills. Modules register here instead of adding lights directly,
// so the engine can budget point lights / shadow maps and drive them by time of day.
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { noise, smoothstep, rng } from './util.js';

const MAX_POINT_LIGHTS = 26;   // hard budget (all lit materials pay per light; RTX 5090 target). r5: 24 -> 26 (2 more low warm lamps in the east half)
const MAX_SHADOW_LAMPS = 4;    // point-light cube shadow maps (static by default, see policy below)

export class Lights {
  constructor(ctx) {
    this.ctx = ctx;
    this.lamps = [];
    this.emissives = [];
    this.portals = [];
    this._r = rng(77);
    this._frame = 0;
    RectAreaLightUniformsLib.init();
  }

  /**
   * Register a lamp (point light). Lamps ramp on at dusk (each with its own small delay)
   * and off at dawn; optional flame flicker.
   * @param {object} o
   *  position: THREE.Vector3|[x,y,z] (world, or local to o.parent)
   *  color=0xffa85a, intensity=6 (candela-ish at night), distance=9, decay=2
   *  castShadow=false, priority=0 (higher wins a shadow slot), flicker=0 (0..1; candles ~0.6, lanterns ~0.25)
   *  parent: Object3D to attach to (e.g. a swaying lantern), dayIntensity=0 (fraction still on by day)
   *  interior=false: lamp is inside a room (weather skips it when lighting rain outdoors)
   *  dynamicShadow=false: the lamp or its surroundings move (swaying lantern) -> shadow map refreshed
   *      every 3rd frame. Otherwise the cube shadow is STATIC: rendered when the lamp comes on and
   *      then reused (huge saving: a live cube shadow re-renders its surroundings 6x per frame).
   *  shadowMapSize=1024, name
   *  round 3 (all optional, stored on the lamp record AND light.userData):
   *  housing: Object3D | Object3D[]  the lamp's own shell meshes (lantern silk / paper / gauze body, glass):
   *      FX that capture occlusion from the lamp (volumetric, photomode) exclude exactly these
   *  sourceRadius: metres  real emitter size (silk / paper shade half-size for lanterns, ~0.01 for a candle
   *      flame); fx contact's PCSS uses it for the penumbra (light.userData.sourceRadius)
   *  kind: 'lantern' | 'candle' | 'oil' | 'room'  (light.userData.lampKind)
   *  igniteElev: sun elevation (deg) below which this lamp is lit (default: random 4.5..12, so a household
   *      lights its lamps one by one through the dusk); each lamp flames up over 0.5-1 s
   * @returns {THREE.PointLight|null}  null if over budget (a warning is logged)
   */
  addLamp(o = {}) {
    if (this.lamps.length >= MAX_POINT_LIGHTS) { console.warn('[lights] point-light budget exceeded, skipped', o.name); return null; }
    const L = new THREE.PointLight(o.color ?? 0xffa85a, 0, o.distance ?? 9, o.decay ?? 2);
    const p = o.position instanceof THREE.Vector3 ? o.position : new THREE.Vector3(...(o.position || [0, 2, 0]));
    L.position.copy(p);
    L.name = o.name || 'lamp';
    L.castShadow = false;
    const ms = Math.min(o.shadowMapSize ?? 1024, this.ctx.quality?.lampShadowSize ?? 512);
    L.shadow.mapSize.set(ms, ms);
    L.shadow.camera.near = 0.08; L.shadow.camera.far = (o.distance ?? 9) + 2;
    L.shadow.bias = -0.0015; L.shadow.normalBias = 0.02; L.shadow.radius = 3;
    L.shadow.autoUpdate = false; L.shadow.needsUpdate = true;
    (o.parent || this.ctx.scene).add(L);
    const rec = {
      light: L, base: o.intensity ?? 6, flicker: o.flicker ?? 0, wantShadow: !!o.castShadow,
      priority: o.priority ?? 0, delay: this._r() * 0.55, seed: this._r() * 100, dayI: o.dayIntensity ?? 0,
      interior: !!o.interior, dynamic: !!o.dynamicShadow, wasOn: false, refresh: 3,
      housing: o.housing ? (Array.isArray(o.housing) ? o.housing.slice() : [o.housing]) : [],
      sourceRadius: o.sourceRadius ?? null, kind: o.kind || null,
      ...this._ignition(o.igniteElev),
    };
    L.userData.lampRecord = rec;
    if (rec.sourceRadius !== null) L.userData.sourceRadius = rec.sourceRadius;
    if (rec.kind) L.userData.lampKind = rec.kind;
    if (rec.housing.length) L.userData.housing = rec.housing;
    this.lamps.push(rec);
    return L;
  }

  /**
   * Make a material glow at night (lantern silk, window paper lit from inside, candle flame).
   * mode 'lamp' = follows lamps factor; 'always' = constant. intensity in emissiveIntensity units.
   * flicker: same meaning as addLamp. color sets material.emissive.
   */
  addEmissive(material, o = {}) {
    if (o.color !== undefined) material.emissive = new THREE.Color(o.color);
    this.emissives.push({ m: material, base: o.intensity ?? 2.5, mode: o.mode || 'lamp', flicker: o.flicker ?? 0, delay: this._r() * 0.5, seed: this._r() * 100, dayI: o.dayIntensity ?? 0, ...this._ignition(o.igniteElev) });
  }
  // per-lamp ignition: sun elevation threshold + flame-up time (round 3: lamps used to ignite within ~1 s together)
  _ignition(elev) {
    // stratified (golden-ratio sequence) so registered lamps / glows spread evenly over 12°..4.5°
    this._ignN = (this._ignN || 0) + 1;
    const u = (this._ignN * 0.6180339887 + 0.137) % 1, v = this._r();
    return { ign: elev ?? 12 - 7.5 * u, ramp: 0.5 + 0.5 * v, lit: -1 };
  }
  // 0..1 lit state of a record: target from the sun elevation (short 1.2° band), approached over rec.ramp seconds
  _lit(rec, env, dt) {
    const e = env.sunElev ?? 30;
    const tgt = smoothstep(rec.ign + 0.6, rec.ign - 0.6, e);
    if (rec.lit < 0 || this.ctx.isShot || this._frame < 3) rec.lit = tgt;
    else { const step = dt / rec.ramp; rec.lit += Math.max(-step, Math.min(step, tgt - rec.lit)); }
    const x = rec.lit;
    return x * x * (3 - 2 * x);
  }
  /** Engine use: when a material is cloned (interior variant), keep driving the clone too. */
  aliasEmissive(orig, clone) {
    for (const e of this.emissives.slice()) if (e.m === orig) this.emissives.push({ ...e, m: clone });
  }

  /**
   * Soft daylight entering through a doorway/window (RectAreaLight facing INTO the room).
   * Active by day only. position = centre of opening (world), normal = direction into room.
   */
  addDaylightPortal(o) {
    const L = new THREE.RectAreaLight(o.color ?? 0xdfe8f0, 0, o.width ?? 1.4, o.height ?? 2.6);
    const p = new THREE.Vector3(...o.position);
    L.position.copy(p);
    const n = new THREE.Vector3(...o.normal).normalize();
    L.lookAt(p.clone().add(n));
    this.ctx.scene.add(L);
    this.portals.push({ light: L, base: o.intensity ?? 3.0, night: o.nightIntensity ?? 0 });
    if (this.portalsEnabled === false) L.removeFromParent();
    return L;
  }
  /**
   * Round 3: switch the daylight portals as a whole (fx gi turns them off: its probes carry that light).
   * Detaches / re-attaches the RectAreaLights (a light-count change recompiles shaders: call rarely).
   */
  setPortalsEnabled(on) {
    this.portalsEnabled = !!on;
    for (const p of this.portals) {
      if (on && !p.light.parent) this.ctx.scene.add(p.light);
      else if (!on && p.light.parent) p.light.parent.remove(p.light);
    }
    return this.portals.length;
  }

  /** Assign point-light and shadow slots by quality tier (all lantern emissives stay lit). */
  finalize() {
    const maxLamps = this.ctx.quality?.maxPointLights ?? MAX_POINT_LIGHTS;
    const maxShad = this.ctx.quality?.maxShadowLamps ?? MAX_SHADOW_LAMPS;
    if (this.lamps.length > maxLamps) {
      const ranked = this.lamps.slice().sort((a, b) => ((b.wantShadow ? 10 : 0) + b.priority + b.base * 0.05) - ((a.wantShadow ? 10 : 0) + a.priority + a.base * 0.05));
      const keep = new Set(ranked.slice(0, maxLamps));
      for (const r of this.lamps) {
        if (!keep.has(r)) r.light.removeFromParent();
      }
      this.lamps = this.lamps.filter((r) => keep.has(r));
    }
    const want = this.lamps.filter((r) => r.wantShadow).sort((a, b) => b.priority - a.priority);
    want.forEach((r, i) => { r.light.castShadow = i < maxShad; r.light.shadow.needsUpdate = true; r.refresh = 4; });
  }

  update(dt, env) {
    const t = env.uniforms.uTime.value;
    this._frame++;
    for (const r of this.lamps) {
      const on = this._lit(r, env, dt);
      let f = 1;
      if (r.flicker > 0) f = 1 + r.flicker * (0.10 * noise.noise2(t * 7.0, r.seed) + 0.05 * noise.noise2(t * 19.0, r.seed + 9));
      const k = Math.max(on, r.dayI);
      r.light.intensity = r.base * k * f;
      // static shadow policy: re-render on switching on (a few frames, so late-built geometry is in),
      // every 3rd frame for dynamic lamps, never while off.
      if (r.light.castShadow) {
        const isOn = k > 0.005;
        if (isOn && !r.wasOn) r.refresh = 4;
        r.wasOn = isOn;
        if (isOn && (r.refresh > 0 || (r.dynamic && this._frame % 3 === 0))) { r.light.shadow.needsUpdate = true; if (r.refresh > 0) r.refresh--; }
      }
    }
    for (const e of this.emissives) {
      let k = e.mode === 'always' ? 1 : Math.max(this._lit(e, env, dt), e.dayI);
      if (e.flicker > 0) k *= 1 + e.flicker * (0.12 * noise.noise2(t * 7.0, e.seed) + 0.06 * noise.noise2(t * 21.0, e.seed + 3));
      e.m.emissiveIntensity = e.base * k;
    }
    // never toggle .visible on lights: changing light count recompiles every shader
    for (const p of this.portals) p.light.intensity = p.base * env.day + p.night * env.night;
  }

  stats() { return { lampsLit: this.lamps.filter((r) => r.light.intensity > 0.05 * r.base).length, lamps: this.lamps.length, shadowLamps: this.lamps.filter((r) => r.light.castShadow).length, emissives: this.emissives.length, portals: this.portals.length, budget: { lamps: MAX_POINT_LIGHTS, shadows: MAX_SHADOW_LAMPS } }; }
}
