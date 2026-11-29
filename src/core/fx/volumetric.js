// =============================================================================
//  FX volumetric — light scattering in the rainy air (听雨园).
// =============================================================================
//  One composer pass in the 'postAO' slot (linear HDR, after GTAO, before bloom):
//    1. depth downsample   full-res prepass depth -> half-res linear view z (checkerboard min/max)
//    2. raymarch (half)    per pixel, jittered (interleaved gradient noise + per-frame offset):
//         sun / moon      64 quadratic-spaced steps through the core height fog + drifting mist; visibility from
//                         the directional 8k shadow map (hardware PCF) times the slant-path fog transmittance;
//                         broad two-lobe HG phase (the beam is diffused by the overcast deck)
//         lamps           equi-angular sampling inside each lamp's range sphere (Kulla & Fajardo 2012), 16 samples:
//                         the 1/r^2 singularity is importance-sampled, so halos are clean; light visibility from a
//                         static per-lamp occlusion atlas (volumetric/occlusion.js): light pours out of open doors and
//                         through lattice + paper instead of glowing through walls and roofs; room lamps get a
//                         bounce gain for the air outside their room (a lit room is a box of bounced light)
//         medium          core height fog (scene.fog.near = density, .far = falloff) only ADDS in-scattered
//                         directional/lamp light (its extinction + ambient are already applied by materials);
//                         drifting 3D-noise mist (dense low over the pond & hollows, thin high, drifts under open
//                         porches but not into rooms) adds mild extinction + ambient (fog colour) + light;
//                         falling drizzle adds in-scatter only, strongly forward (diffraction lobe g 0.88) for lamps:
//                         the halos around lanterns in the rain (no drizzle in rooms, partial under porches)
//    3. temporal (half)    reprojection with depth rejection + variance clipping + depth-aware 3x3 prefilter;
//                         progressive accumulation while the camera rests
//    4. composite (full)   depth-aware (joint bilateral) 4x4 upsample, beauty * T + inscatter
//  Inert unless ?fx=...volumetric... is set.
//  Debug params: ?voldebug=<gain> scattering only · ?voldebugocc=1|<tile> occlusion atlas · ?vollampsolo=<name>
//  ?volsteps=N ?vollamp=N · ?volbench=1 per-stage GPU timing (stats.bench) · ?volmove=<m/s> camera sway
//  (temporal test in shot mode) · ?volkeepglow=1 keep the weather module's analytic glow · ?voltime=1 timer query
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { makeNoise3D, makeGroundMap } from './volumetric/noise.js';
import { LampOcclusion } from './volumetric/occlusion.js';
import { ShellDepth } from './volumetric/shell.js';
import * as S from './volumetric/shaders.js';

// lamp ranges (PointLight.distance) are an artistic cutoff for surface lighting; light in the air keeps
// falling off as 1/r^2 a little further before the window closes
export const RANGE_SCALE = 1.6;
// drizzle forward-scattering coefficient at rain = 1 (1/m). Real drizzle is far thinner (~0.001/m); this is the
// art-directed "halo in the rain" amount, kept well below the old 0.04 that veiled whole porches at night
const RAIN_SIGMA = 0.01;
// forward lobe of the drizzle / fine mist droplets: narrow (diffraction-like), so the glow hugs the lamp instead of
// spreading a warm veil over everything between the camera and the lamp
const RAIN_G = 0.95;
const RAIN_SHELTER = 0.85;   // drizzle removed under roofs (a little wind-blown drift stays at the eaves)
// a lamp's in-scatter is soft-capped at CAP_K x the max-channel radiance of its glowing housing (lantern silk/paper)
const CAP_K = 1.0;
const CAP_DEFAULT = 3.0;     // lamps without a glowing housing (room lamps, candles): the old global knee
const SOFT_MIN = 0.12;       // minimum emitter radius softening the 1/r^2 core (m)
const MIST_WATER = 0.75;     // share of the drifting mist removed over open water (the weather mist slab is the bank)
// a lit room is a box of bounced light: what leaves an open door / paper window is more than the direct beam
const ROOM_BOUNCE = 2.0;
// the forward-peaked halo (drizzle + the forward lobe of the mist/fog phase) is "seeing the lantern through the wet
// air": it scales with the intensity of the visible glowing shell (face radiance * pi * rShell^2), not with the
// PointLight intensity, which is authored ~40x higher so that it lights surfaces metres away. HALO_GAIN > 1 is the
// art-directed amount above that face-consistent value (the broad lobe keeps the full intensity: light in the air
// stays consistent with the light pools it throws on the floor)
const HALO_GAIN = 10.0;
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function rt(w, h, o = {}) {
  return new THREE.WebGLRenderTarget(w, h, {
    type: o.type ?? THREE.HalfFloatType, format: o.format ?? THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false,
    minFilter: o.filter ?? THREE.LinearFilter, magFilter: o.filter ?? THREE.LinearFilter,
  });
}
function quad(fs, uniforms) {
  return new FullScreenQuad(new THREE.ShaderMaterial({ uniforms, vertexShader: S.QUAD_VS, fragmentShader: fs, depthTest: false, depthWrite: false, blending: THREE.NoBlending }));
}

class VolumetricPass extends Pass {
  constructor(ctx, api) {
    super();
    this.ctx = ctx; this.api = api;
    this.needsSwap = true;
    const P = ctx.params;
    this.steps = P.has('volsteps') ? parseInt(P.get('volsteps'), 10) : (ctx.quality?.volSteps ?? 64);
    this.lampSteps = P.has('vollamp') ? parseInt(P.get('vollamp'), 10) : (ctx.quality?.volLampSteps ?? 16);
    this.debug = P.has('voldebug') ? parseFloat(P.get('voldebug')) || 1 : 0;
    this.w = 2; this.h = 2; this.hw = 1; this.hh = 1;
    this.frame = 0; this.cur = 0; this.histValid = false; this.stillN = 0;
    this.prevViewProj = new THREE.Matrix4(); this.prevCamWorld = new THREE.Matrix4();
    this.windOff = new THREE.Vector3(0.37, 0.11, 0.73);
    this.activeLamps = 0;
    const u = ctx.env.uniforms;
    const nearFar = new THREE.Vector2(0.05, 4000);
    this.nearFar = nearFar;
    this.halfRes = new THREE.Vector2(1, 1);
    this.depthRT = [rt(1, 1, { type: THREE.FloatType, format: THREE.RedFormat, filter: THREE.NearestFilter }), rt(1, 1, { type: THREE.FloatType, format: THREE.RedFormat, filter: THREE.NearestFilter })];
    this.rawRT = rt(1, 1, { filter: THREE.NearestFilter });
    this.histRT = [rt(1, 1), rt(1, 1)];
    this.fullRes = new THREE.Vector2(1, 1);

    this.shell = new ShellDepth();
    this.qDepth = quad(S.DEPTH_FS, { tDepth: { value: null }, tShell: { value: this.shell.far }, uShell: { value: 0 }, uFullRes: { value: this.fullRes }, uNearFar: { value: nearFar } });
    const lampPos = Array.from({ length: S.MAX_LAMPS }, () => new THREE.Vector4(0, -1e4, 0, 1));
    const lampCol = Array.from({ length: S.MAX_LAMPS }, () => new THREE.Vector4(0, 0, 0, -1));
    this.mu = {
      tDepthHalf: { value: null }, uHalfRes: { value: this.halfRes }, uNearFar: { value: nearFar },
      uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
      uFrame: { value: 0 },
      uFogDens: { value: 0.003 }, uFogFall: { value: 0.1 }, uAmbient: { value: new THREE.Color() },
      uMistDens: { value: 0.0 }, uWaterY: { value: ctx.layout.WATER_Y ?? -0.55 }, uWindOff: { value: this.windOff },
      tNoise: { value: null }, tGround: { value: null }, uGroundBounds: { value: new THREE.Vector4(-40, -34, 80, 68) },
      uRainOccMap: u.uRainOccMap, uRainOccBounds: u.uRainOccBounds, uRainOccValid: u.uRainOccValid,
      uSunShadow: { value: null }, uSunMatrix: { value: new THREE.Matrix4() }, uSunValid: { value: 0 }, uSunShadowI: { value: 0.6 },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() },
      uLampPos: { value: lampPos }, uLampCol: { value: lampCol }, uLampCount: { value: 0 },
      uLampExt: { value: Array.from({ length: S.MAX_LAMPS }, () => new THREE.Vector4(SOFT_MIN, CAP_DEFAULT, 1, 0)) }, uMistH: { value: 0.8 },
      uLampHalo: { value: new Float32Array(S.MAX_LAMPS).fill(1) }, uHaloGain: { value: HALO_GAIN },
      uMistWater: { value: MIST_WATER }, uRainShelter: { value: RAIN_SHELTER },
      uRoomMin: { value: Array.from({ length: S.MAX_ROOMS }, () => new THREE.Vector4()) },
      uRoomMax: { value: Array.from({ length: S.MAX_ROOMS }, () => new THREE.Vector4()) }, uRoomCount: { value: 0 },
      tOcc: { value: null }, uOcc: { value: new THREE.Vector3(8, 3, 512) }, uPaperT: { value: 0.3 },
      uSteps: { value: this.steps }, uLampSteps: { value: this.lampSteps }, uMaxDist: { value: 160 }, uSkyDist: { value: 110 },
      uPhase: { value: new THREE.Vector3(0.8, 0.2, 0.45) }, uSunPhase: { value: new THREE.Vector3(0.65, 0.15, 0.4) },
      uSunGain: { value: 1.0 }, uLampGain: { value: 1.0 }, uLampCap: { value: 3.0 },
      uRainSigma: { value: 0.006 }, uRainG: { value: RAIN_G },
    };
    this.qMarch = quad(S.MARCH_FS, this.mu);
    this.tu = {
      tCur: { value: this.rawRT.texture }, tHist: { value: null }, tDepthHalf: { value: null }, tDepthPrev: { value: null },
      uHalfRes: { value: this.halfRes }, uNearFar: { value: nearFar },
      uInvProj: this.mu.uInvProj, uCamWorld: this.mu.uCamWorld, uCamPos: this.mu.uCamPos,
      uPrevViewProj: { value: this.prevViewProj }, uAlpha: { value: 0.1 }, uGamma: { value: 1.25 }, uHistValid: { value: 0 }, uSpatial: { value: 1 },
      uFirefly: { value: 4.0 },
      uMaxDist: this.mu.uMaxDist,
    };
    this.qTemporal = quad(S.TEMPORAL_FS, this.tu);
    this.cu = {
      tDiffuse: { value: null }, tVol: { value: null }, tDepthHalf: { value: null }, tDepth: { value: null },
      tShell: { value: this.shell.far }, uShell: { value: 0 }, uEdgeRel: { value: 0.03 },
      uHalfRes: { value: this.halfRes }, uNearFar: { value: nearFar }, uDebug: { value: this.debug },
      tOccDbg: { value: null }, uDebugOcc: { value: P.has('voldebugocc') ? 1 : 0 },
      uDebugTile: { value: P.has('voldebugocc') && P.get('voldebugocc') !== '1' ? parseFloat(P.get('voldebugocc')) : -1 }, uOccDbg: { value: new THREE.Vector3(8, 3, 512) },
    };
    this.qComp = quad(S.COMPOSITE_FS, this.cu);
    this.copy = quad('uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ gl_FragColor = texture2D( tDiffuse, vUv ); }', { tDiffuse: { value: null } });
    this.occ = null;
    this._v = new THREE.Vector3();
    this.legacy = {};            // in-page A/B only (setLegacy): restores the pre-fix behaviour of one part
    // optional GPU timer
    this.timer = null; this.gpuMs = 0;
    if (P.get('voltime') === '1') {
      const gl = ctx.renderer.getContext();
      const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      if (ext) this.timer = { gl, ext, pending: [], acc: 0, n: 0 };
    }
  }

  setSize(w, h) {
    w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.hw = Math.max(1, Math.ceil(w / 2)); this.hh = Math.max(1, Math.ceil(h / 2));
    this.fullRes.set(w, h); this.halfRes.set(this.hw, this.hh);
    for (const r of [...this.depthRT, this.rawRT, ...this.histRT]) r.setSize(this.hw, this.hh);
    this.shell.setSize(w, h);
    this.histValid = false;
  }

  /** DEBUG / in-page A/B: true = all pre-fix behaviour, or { shell, cap, rain, mist, comp, room } (false = current). */
  setLegacy(o) {
    const all = o === true;
    const L = this.legacy = o ? { shell: all || !!o.shell, cap: all || !!o.cap, halo: all || !!o.halo, rain: all || !!o.rain, mist: all || !!o.mist, comp: all || !!o.comp, room: all || !!o.room } : {};
    this.mu.uRainShelter.value = L.rain ? 0 : RAIN_SHELTER;
    this.mu.uMistWater.value = L.mist ? 0 : MIST_WATER;
    this.tu.uFirefly.value = L.comp ? 1e9 : 4.0;
    this.cu.uEdgeRel.value = L.comp ? 0 : 0.03;
    if (this.occ && this.occ.legacyHousing !== !!L.shell) {
      this.occ.legacyHousing = !!L.shell;
      this.occ.capture(this.ctx.lights.lamps, true);
    }
    this.histValid = false;
    return L;
  }

  _updateUniforms(dt) {
    const { ctx } = this;
    const cam = ctx.camera, env = ctx.env, scene = ctx.scene, mu = this.mu;
    this.nearFar.set(cam.near, cam.far);
    mu.uInvProj.value.copy(cam.projectionMatrixInverse);
    mu.uCamWorld.value.copy(cam.matrixWorld);
    mu.uCamPos.value.setFromMatrixPosition(cam.matrixWorld);
    mu.uFrame.value = this.frame;

    // ---- medium
    const fog = scene.fog;
    if (fog) { mu.uFogDens.value = fog.near; mu.uFogFall.value = fog.far; mu.uAmbient.value.copy(fog.color); }
    const rain = env.rain, night = env.night, dusk = env.dusk, day = env.day;
    // mist: a breath by day (水汽通透), thicker through the dusk and at night, more in steady rain
    // the mist layer thickens through the evening (cool air pooling over the warm pond and paving)
    mu.uMistH.value = 0.8 + 0.7 * Math.max(night, 0.6 * dusk);
    // (thinner than the first version: the core height fog already veils the mid-distance in the materials and the
    //  weather mist slab owns the pond bank; this mist mainly gives the lamp / moon light something to drift in)
    mu.uMistDens.value = (this.legacy.mist ? (0.004 * day + 0.011 * dusk + 0.02 * night) : (0.0025 * day + 0.006 * dusk + 0.012 * night))
      / Math.max(1, day + dusk + night) * 1.6 * (0.55 + 0.8 * rain);
    // slow drift with the wind (noise space; ~0.25 m/s at 0.055 cycles/m)
    const w = env.uniforms.uWind.value;
    const sp = 0.25 * (0.6 + w.z);
    this.windOff.x += w.x * sp * dt * 0.055; this.windOff.z += w.y * sp * dt * 0.055;
    this.windOff.y += dt * 0.0035;   // slow boiling
    this.windOff.x %= 64; this.windOff.z %= 64; this.windOff.y %= 64;

    // ---- r5 (arch#12): enclosed rooms clear of mist / drizzle, full sun shadow in their air (env.interiorVolumes:
    //      the hall incl. its rear passage behind the screen doors, plus rooms modules register)
    {
      const vols = this.legacy.room ? [] : (env.interiorVolumes || []);
      let k = 0;
      for (const V of vols) {
        if (k >= S.MAX_ROOMS) break;
        const sf = V.soft ? Math.min(V.soft[0], V.soft[2]) : 0.3;
        mu.uRoomMin.value[k].set(V.min[0], V.min[1], V.min[2], Math.max(0.05, sf));
        mu.uRoomMax.value[k].set(V.max[0], V.max[1], V.max[2], V.weight ?? 1);
        k++;
      }
      mu.uRoomCount.value = k;
    }

    // ---- sun / moon (the engine's single directional light)
    const L = env.dirLight;
    mu.uSunDir.value.copy(env.lightDir).normalize();
    // overcast drizzle: the direct beam is weak and diffused; shafts stay restrained except in the low sun
    const sunScat = env.sunElev < -3 ? 1.0 : lerp(0.55, 1.0, smooth(25, 4, env.sunElev));
    mu.uSunCol.value.copy(L.color).multiplyScalar(L.intensity * sunScat);
    const map = L.shadow && L.shadow.map;
    if (map && map.depthTexture && L.castShadow) {
      mu.uSunShadow.value = map.depthTexture; mu.uSunMatrix.value.copy(L.shadow.matrix); mu.uSunValid.value = 1;
      mu.uSunShadowI.value = Math.min(1, L.shadow.intensity * 1.25);   // air in shadow is darker than the soft surface shadows suggest
    } else mu.uSunValid.value = 0;

    // ---- lamps (current intensity incl. flicker; compacted, only those that are on)
    const lamps = ctx.lights.lamps;
    const pos = mu.uLampPos.value, col = mu.uLampCol.value, ext = mu.uLampExt.value, halo = mu.uLampHalo.value;
    let n = 0;
    const cp = mu.uCamPos.value;
    const solo = ctx.params.get('vollampsolo');
    for (const rec of lamps) {
      if (n >= S.MAX_LAMPS) break;
      if (solo && !rec.light.name.includes(solo)) continue;
      const Lp = rec.light, I = Lp.intensity;
      if (!(I > 1e-3)) continue;
      Lp.getWorldPosition(this._v);
      const R = (Lp.distance > 0 ? Lp.distance : 12) * RANGE_SCALE;
      if (this._v.distanceTo(cp) > R + 250) continue;
      pos[n].set(this._v.x, this._v.y, this._v.z, R);
      const e = this.occ ? this.occ.entryOf(rec) : null;
      const tile = e ? e.tile : -1;
      col[n].set(Lp.color.r * I, Lp.color.g * I, Lp.color.b * I, tile);
      // emitter size and halo cap from the lamp's housing (see occlusion.js _describeHousing)
      let soft = SOFT_MIN, cap = CAP_DEFAULT;
      if (e && !this.legacy.shell) soft = Math.max(SOFT_MIN, 0.75 * (e.shellR || 0));
      if (e && e.emissive && !this.legacy.cap) {
        const m = e.emissive, c = m.emissive;
        cap = Math.max(0.02, CAP_K * Math.max(c.r, c.g, c.b) * m.emissiveIntensity);
      }
      ext[n].set(soft, cap, rec.interior ? ROOM_BOUNCE : 1, this.legacy.shell ? -1 : Math.min(0.3, (e && e.shellR) || 0));
      // forward-halo scale: face-consistent intensity of the glowing shell / the lamp's max-channel intensity
      let kH = 1;
      if (e && e.emissive && e.shellR > 0 && !this.legacy.halo) {
        const m = e.emissive, c = m.emissive;
        const iFace = Math.max(c.r, c.g, c.b) * m.emissiveIntensity * Math.PI * e.shellR * e.shellR;
        kH = Math.min(1, mu.uHaloGain.value * iFace / Math.max(1e-4, I * Math.max(Lp.color.r, Lp.color.g, Lp.color.b)));
      }
      halo[n] = kH;
      n++;
    }
    mu.uLampCount.value = n; this.activeLamps = n;
    // water in the air near the lamps: the drizzle itself scatters (forward-peaked droplets)
    mu.uLampGain.value = 1.0;
    mu.uRainSigma.value = (this.legacy.rain ? 0.04 : RAIN_SIGMA) * (0.25 + rain);
    mu.uRainG.value = this.legacy.rain ? 0.88 : RAIN_G;
  }

  render(renderer, writeBuffer, readBuffer, deltaTime) {
    const depth = this.api.depthTexture;
    const out = this.renderToScreen ? null : writeBuffer;
    if (!depth) { this.copy.material.uniforms.tDiffuse.value = readBuffer.texture; renderer.setRenderTarget(out); this.copy.render(renderer); return; }
    const t = this.timer; let q = null;
    if (t) { this._pollTimer(); q = t.gl.createQuery(); t.gl.beginQuery(t.ext.TIME_ELAPSED_EXT, q); }
    const dt = Math.min(deltaTime || 0.016, 0.1);
    const cam = this.ctx.camera;
    this._updateUniforms(dt);
    const cur = this.cur, prev = 1 - cur;

    // camera rest detection (world matrix only: a TAA projection jitter must not reset the accumulation)
    const still = this.histValid && cam.matrixWorld.equals(this.prevCamWorld);
    this.stillN = still ? this.stillN + 1 : 7;
    let alpha = still ? Math.max(0.05, 1 / (this.stillN + 1)) : 0.12;
    if (this.ctx.env.transition) alpha = Math.max(alpha, 0.1);       // day/night change: keep up with the light
    this.tu.uAlpha.value = alpha;
    this.tu.uGamma.value = still ? 2.5 : 1.25;
    this.tu.uSpatial.value = still ? Math.max(0.2, 1 - this.stillN / 24) : 1;

    // 0. shell depth (lantern housings missing from the prepass depth)
    const useShell = this.shell.count > 0 && !this.legacy.shell;
    if (useShell) this.shell.render(renderer, cam);
    const shellTex = useShell ? this.shell.texture : this.shell.far;
    this.qDepth.material.uniforms.tShell.value = shellTex; this.qDepth.material.uniforms.uShell.value = useShell ? 1 : 0;
    this.cu.tShell.value = shellTex; this.cu.uShell.value = useShell ? 1 : 0;
    // 1. depth downsample
    this.qDepth.material.uniforms.tDepth.value = depth;
    renderer.setRenderTarget(this.depthRT[cur]); this.qDepth.render(renderer);
    // 2. raymarch
    this.mu.tDepthHalf.value = this.depthRT[cur].texture;
    renderer.setRenderTarget(this.rawRT); this.qMarch.render(renderer);
    // 3. temporal
    this.tu.tHist.value = this.histRT[prev].texture;
    this.tu.tDepthHalf.value = this.depthRT[cur].texture;
    this.tu.tDepthPrev.value = this.depthRT[prev].texture;
    this.tu.uHistValid.value = this.histValid ? 1 : 0;
    renderer.setRenderTarget(this.histRT[cur]); this.qTemporal.render(renderer);
    // 4. composite
    this.cu.tDiffuse.value = readBuffer.texture;
    this.cu.tVol.value = this.histRT[cur].texture;
    this.cu.tDepthHalf.value = this.depthRT[cur].texture;
    this.cu.tDepth.value = depth;
    renderer.setRenderTarget(out); this.qComp.render(renderer);

    this.prevViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.prevCamWorld.copy(cam.matrixWorld);
    this.histValid = true; this.cur = prev; this.frame++;
    if (t) { t.gl.endQuery(t.ext.TIME_ELAPSED_EXT); t.pending.push(q); }
  }

  /** ?volbench=1: time each stage with a GPU sync (readPixels), N iterations; result in stats().bench (ms). */
  bench(renderer, N = 30) {
    const depth = this.api.depthTexture; if (!depth) return null;
    const px = new Uint8Array(4);
    const gl = renderer.getContext();
    const probe = this._probe || (this._probe = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType, depthBuffer: false }));
    const sync = (target) => {   // 1x1 RGBA8 copy of the stage output + readback: a real GPU dependency
      this.copy.material.uniforms.tDiffuse.value = target.texture;
      renderer.setRenderTarget(probe); this.copy.render(renderer);
      gl.finish(); renderer.readRenderTargetPixels(probe, 0, 0, 1, 1, px);
    };
    const scratch = this._benchRT || (this._benchRT = rt(this.w, this.h));
    const time = (fn, target) => {
      fn(); sync(target);
      const t0 = performance.now();
      for (let i = 0; i < N; i++) fn();
      sync(target);
      return (performance.now() - t0) / N;
    };
    const cur = this.cur;
    const base = time(() => {}, this.rawRT);
    const r = {
      depth: time(() => { renderer.setRenderTarget(this.depthRT[cur]); this.qDepth.render(renderer); }, this.depthRT[cur]),
      march: time(() => { renderer.setRenderTarget(this.rawRT); this.qMarch.render(renderer); }, this.rawRT),
      temporal: time(() => { renderer.setRenderTarget(this.histRT[cur]); this.qTemporal.render(renderer); }, this.histRT[cur]),
      composite: time(() => { renderer.setRenderTarget(scratch); this.qComp.render(renderer); }, scratch),
    };
    for (const k in r) r[k] = +Math.max(0, r[k] - base).toFixed(3);
    r.total = +(r.depth + r.march + r.temporal + r.composite).toFixed(3);
    renderer.setRenderTarget(null);
    return r;
  }

  _pollTimer() {
    const t = this.timer, gl = t.gl;
    while (t.pending.length) {
      const q = t.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const disjoint = gl.getParameter(t.ext.GPU_DISJOINT_EXT);
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
      if (!disjoint) { t.acc += ns / 1e6; t.n++; if (t.n >= 20) { this.gpuMs = t.acc / t.n; t.acc = 0; t.n = 0; } }
      gl.deleteQuery(q); t.pending.shift();
    }
  }

  dispose() {
    for (const r of [...this.depthRT, this.rawRT, ...this.histRT]) r.dispose();
    for (const qd of [this.qDepth, this.qMarch, this.qTemporal, this.qComp, this.copy]) { qd.material.dispose(); qd.dispose(); }
    this.occ?.dispose(); this.shell.dispose();
  }
}

export async function create(ctx, api) {
  if (!api.post || !api.post.gtao) { console.warn('[fx volumetric] needs the post pipeline with the depth prepass (ao on)'); return null; }
  const pass = new VolumetricPass(ctx, api);
  api.insertPass('postAO', pass, 50);
  const info = { buildMs: 0, noiseMs: 0, groundMs: 0, occMs: 0, weatherGlow: '', occlusionError: null };
  return {
    async afterBuild() {
      const t0 = performance.now();
      pass.noise = makeNoise3D(ctx.renderer, 64);
      pass.mu.tNoise.value = pass.noise.texture;
      info.noiseMs = Math.round(performance.now() - t0);
      const t1 = performance.now();
      const g = makeGroundMap(ctx.layout, ctx.rainOcc);
      pass.mu.tGround.value = g.texture; pass.mu.uGroundBounds.value.copy(g.bounds);
      info.groundMs = Math.round(performance.now() - t1);
      // per-lamp occlusion atlas (static captures)
      try {
        const occ = new LampOcclusion(ctx, { tileRes: 512, cols: 8, rows: 3, cubeRes: 512, rangeScale: RANGE_SCALE });
        occ.capture(ctx.lights.lamps, true);
        pass.occ = occ;
        pass.mu.tOcc.value = occ.atlas.texture; pass.cu.tOccDbg.value = occ.atlas.texture;
        pass.mu.uOcc.value.set(occ.cols, occ.rows, occ.tileRes); pass.cu.uOccDbg.value.set(occ.cols, occ.rows, occ.tileRes);
        info.occMs = Math.round(occ.lastMs);
        pass.shell.setMeshes([...occ.entries.values()].flatMap((e) => e.depthMeshes || []));
      } catch (e) {
        console.error('[fx volumetric] lamp occlusion failed', e);
        info.occlusionError = String(e.message || e);
      }
      // The weather module draws an analytic, unshadowed lamp glow; this pass supersedes it (shadowed,
      // phase-correct, same medium). Keep both only on request.
      if (!ctx.params.has('volkeepglow')) {
        const sys = ctx.weather?.systems?.find((s) => s.mesh && s.mesh.name === 'lampGlow');
        const glow = sys?.mesh || ctx.scene.getObjectByName('lampGlow');
        if (glow) { glow.layers.disableAll(); info.weatherGlow = 'suppressed'; }
        else info.weatherGlow = ctx.weather ? 'skipped by weather' : 'no weather module';
      }
      info.buildMs = Math.round(performance.now() - t0);
    },
    // DEBUG ONLY (?volmove=<m/s>): sway the camera after the rig and before the prepass, to test the
    // temporal reprojection under motion in the frozen-camera screenshot mode
    beforePrepass() {
      const sp = parseFloat(ctx.params.get('volmove') || '0');
      if (!sp) return;
      const cam = ctx.camera, t = ctx.env.uniforms.uTime.value;
      if (!this._base) this._base = { p: cam.position.clone(), q: cam.quaternion.clone(), m: cam.matrixWorld.clone() };
      const b = this._base;
      const right = new THREE.Vector3().setFromMatrixColumn(b.m, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(b.m, 1);
      const A = sp / Math.PI;                       // peak lateral speed = sp m/s at 0.5 Hz
      cam.position.copy(b.p).addScaledVector(right, A * Math.sin(Math.PI * t)).addScaledVector(up, 0.3 * A * Math.sin(1.7 * t));
      cam.quaternion.copy(b.q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.05 * Math.sin(0.9 * t)));
      cam.updateMatrixWorld(true);
    },
    afterFrame() {
      if (ctx.params.get('volbench') === '1' && pass.frame === 40) { try { info.bench = pass.bench(ctx.renderer); } catch (e) { info.bench = String(e); } }
      // swaying lanterns only move by centimetres; re-capture a lamp if it really moved (rare)
      if (pass.occ && (pass.frame % 240) === 120 && pass.occ.capture(ctx.lights.lamps, false, 1)) {
        pass.shell.setMeshes([...pass.occ.entries.values()].flatMap((e) => e.depthMeshes || []));
      }
      if ((pass.frame % 30) === 5 && window.__report?.modules) window.__report.modules.fx_volumetric = this.stats();
    },
    stats() {
      return {
        res: [pass.hw, pass.hh], steps: pass.steps, lampSteps: pass.lampSteps, activeLamps: pass.activeLamps,
        occlusionTiles: pass.occ ? pass.occ.entries.size : 0,
        lamps: pass.occ ? [...pass.occ.entries].map(([r, e]) => `${r.light.name}:${e.tile}/h${e.housing}/R${e.range.toFixed(1)}/s${(e.shellR || 0).toFixed(2)}${e.emissive ? '/em' : ''}`).join(' ') : '', captures: pass.occ?.captures ?? 0, housingHidden: pass.occ?.housingHidden ?? 0,
        shellMeshes: pass.shell.count, shellDrawn: pass.shell.drawn, rooms: pass.mu.uRoomCount.value,
        haloK: Array.from(pass.mu.uLampHalo.value.slice(0, pass.activeLamps), (k) => +k.toFixed(3)).join(' '),
        gpuMs: pass.timer ? +pass.gpuMs.toFixed(3) : undefined, ...info,
      };
    },
    dispose() { pass.dispose(); },
  };
}
