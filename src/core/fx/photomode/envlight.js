// photomode/envlight.js — environment + analytic lights for the tracer, snapshot of the live time of day.
//   * sky: the real-time sky shader (core/env.js, same uniforms: overcast cloud deck, sun / moon glow, wet
//     ground below the horizon) evaluated per texel of an equirect map in the tracer's own convention:
//     1024x512 RGBA32F CPU copy -> importance-sampled lighting env. The camera-visible sky is evaluated
//     analytically inside the tracer (ptshader.js: pmSky) with the same code and a uniform snapshot.
//   * sun / moon: the engine's DirectionalLight (same colour / intensity) as a soft cone light.
//   * lamps: ctx.lights.lamps that are on, as small spherical point lights (radius by lamp type).
//   * RectArea daylight / moonlight portals (one-sided, in the hall's openings): kept as area lights by default.
//     True transport alone (sky through one open bay + paper) leaves a daylit hall ~6 EV darker than the
//     live view; the portals carry the interior lighting design and importance-sample cleanly (?pmportals=0: off).
import * as THREE from 'three';
import { hallGateOn, waxParam, studyCamProtect } from './ptshader.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const EQUIRECT = /* glsl */`
vec3 pmEquirectDir( vec2 uv ) {
  uv.x -= 0.5; uv.y = 1.0 - uv.y;
  float theta = uv.x * 6.28318530718; float phi = uv.y * 3.14159265359;
  float s = sin( phi );
  return vec3( s * cos( theta ), cos( phi ), s * sin( theta ) );
}`;

function skyMaterial(env) {
  const src = env.sky.material;
  let fs = src.fragmentShader;
  if (!fs.includes('varying vec3 vDir;') || !fs.includes('void main()')) throw new Error('[photomode] unexpected sky shader');
  fs = fs.replace('varying vec3 vDir;', 'vec3 vDir;\nvarying vec2 vUv;\n' + EQUIRECT).replace('void main()', 'void pmSkyMain()');
  fs += '\nvoid main() { vDir = pmEquirectDir( vUv ); pmSkyMain(); }\n';
  return new THREE.ShaderMaterial({
    uniforms: src.uniforms,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    fragmentShader: fs, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
}

export function renderSky(ctx, { envW = 1024, envH = 512, sunSplit = 0, envWarmK = 0, raw = null } = {}) {
  // r7 s2: an in-page A/B (session.setParams sunSplit / envWarm) rebuilds from the RAW sky of this photo (raw = { data, w, h }):
  // re-rendering the live sky mid-photo gave a 2.4x darker lighting env (a2: exposure comp 2.05 -> 4.85)
  if (raw) return envFromData(ctx, raw.data.slice(), raw.w, raw.h, sunSplit, envWarmK, raw);
  const r = ctx.renderer;
  const mat = skyMaterial(ctx.env);
  const quad = new FullScreenQuad(mat);
  const prevRT = r.getRenderTarget(), prevTM = r.toneMapping;
  r.toneMapping = THREE.NoToneMapping;
  // lighting env (CPU readback for the importance-sampling CDF)
  const rtE = new THREE.WebGLRenderTarget(envW, envH, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false });
  // r7 (P4): ?pmenvphys=1 lights the tracer with the PHYSICAL sky like the live PMREM (env.js _regenEnv: uIsEnv = 1 =
  // no view-only grad ND, -0.62 EV above the horizon by day, + the PMREM pixel angle). Default off (= round-6 look,
  // keeps the approved 书案): with it the overcast top light rises ~0.6 EV against the horizon / ground light.
  const isEnv = mat.uniforms.uIsEnv, envPhys = !!isEnv && ctx.params?.get?.('pmenvphys') === '1', isEnv0 = isEnv ? isEnv.value : 0;
  if (envPhys) isEnv.value = 1;
  r.setRenderTarget(rtE); quad.render(r);
  if (envPhys) isEnv.value = isEnv0;
  const data = new Float32Array(envW * envH * 4);
  r.readRenderTargetPixels(rtE, 0, 0, envW, envH, data);
  for (let i = 3; i < data.length; i += 4) data[i] = 1;
  rtE.dispose();
  r.setRenderTarget(prevRT); r.toneMapping = prevTM;
  quad.dispose(); mat.dispose();
  const keep = sunSplit || envWarmK || ctx.params?.get?.('pmenvraw') === '1';   // raw copy only when an env opt-in may be A/B'd
  return envFromData(ctx, data, envW, envH, sunSplit, envWarmK, { data: keep ? data.slice() : null, w: envW, h: envH });
}

function envFromData(ctx, data, envW, envH, sunSplit, envWarmK, raw) {
  // r7 s2 fix: the side-sky colour is measured on the sky itself (before the W12 lobe / L-wall-1 warm below)
  const sideCol = sideColour(data, envW, envH);
  const split = sunLobe(ctx, data, envW, envH, sunSplit);
  const warm = envWarm(ctx, data, envW, envH, envWarmK);
  const envTex = new THREE.DataTexture(data, envW, envH, THREE.RGBAFormat, THREE.FloatType);
  envTex.mapping = THREE.EquirectangularReflectionMapping;
  envTex.minFilter = envTex.magFilter = THREE.LinearFilter; envTex.wrapS = THREE.RepeatWrapping; envTex.wrapT = THREE.ClampToEdgeWrapping;
  envTex.flipY = false; envTex.generateMipmaps = false; envTex.needsUpdate = true;
  // luminance stats (sanity / exposure)
  let sum = 0; for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  return { envTex, meanL: sum / (envW * envH), sideCol, sunSplit: split, envWarm: warm, raw: raw && raw.data ? raw : null };
}

/** r7 s2 (L-wall-1, OPT-IN only, client choice; ?pmenvwarm=<k>): sun-away plaster reads cool blue-grey in PT (moongate / westCourt
 *  b/g .986 / .954 vs RT .902 / .884): it sees the blue anti-solar side sky, where the live view lights it with its probe GI (warm
 *  bounce + the 32 % sun leak). Stand-in, not traced physics: lighting-env texels at elevation -5..40 deg whose azimuth is more than
 *  90 deg from the sun (45 deg blend) x (1 + 0.04k, 1, 1 - 0.10k); the sun side, the zenith and the camera sky are untouched. */
export function envWarm(ctx, data, envW, envH, k) {
  const env = ctx.env;
  if (!(k > 0) || !env?.lightDir) return null;
  const s = env.lightDir, sa = Math.atan2(s.z, s.x);
  let n = 0;
  for (let j = 0; j < envH; j++) {
    const ph = (1 - (j + 0.5) / envH) * Math.PI, el = 90 - ph * 180 / Math.PI;
    const we = THREE.MathUtils.smoothstep(el, -10, -5) * (1 - THREE.MathUtils.smoothstep(el, 35, 45));
    if (we <= 0) continue;
    for (let i = 0; i < envW; i++) {
      const th = ((i + 0.5) / envW - 0.5) * 2 * Math.PI;
      let da = Math.abs(th - sa) % (2 * Math.PI); if (da > Math.PI) da = 2 * Math.PI - da;
      const wa = THREE.MathUtils.smoothstep(da * 180 / Math.PI, 90, 135);
      const w = we * wa; if (w <= 0) continue;
      const o = (j * envW + i) * 4;
      data[o] *= 1 + 0.04 * k * w; data[o + 2] *= 1 - 0.10 * k * w; n++;
    }
  }
  return { k, texels: n };
}

// r7 fix2: colour of the SIDE sky (elevation 0..45 deg, solid-angle weighted) = what the live GI probes under a roof gather
// through the open sides (gi/config.js: the corridor keeps the physical probe level); luminance 1 (corridor fill colour)
function sideColour(data, envW, envH) {
  const sc = [0, 0, 0];
  for (let j = 0; j < envH; j++) {
    const ph = (1 - (j + 0.5) / envH) * Math.PI, dy = Math.cos(ph), w = Math.sin(ph);
    if (dy <= 0 || dy >= Math.SQRT1_2) continue;
    for (let i = 0, o = j * envW * 4; i < envW; i++, o += 4) { sc[0] += w * data[o]; sc[1] += w * data[o + 1]; sc[2] += w * data[o + 2]; }
  }
  const sY = 0.2126 * sc[0] + 0.7152 * sc[1] + 0.0722 * sc[2];
  return sY > 0 ? new THREE.Color(sc[0] / sY, sc[1] / sY, sc[2] / sY) : new THREE.Color(1, 1, 1);
}

/** r7 s2 (W12, OPT-IN, client choice): OVERCAST SUN SPLIT. The live sun leaves 32 % in shadow in the open (env.js shadow.intensity
 *  0.68: the overcast sun treated as partly diffuse; its GI probes carry the same leak), the tracer's 7 deg sun cone shadows fully:
 *  harder sun patches on the ground (d07 lit / shade 1.5-1.6 vs RT 1.12-1.21). sunSplit f (> 0; 'live' = -1 -> 1 - shadow.intensity)
 *  moves f x day of the sun into the LIGHTING env (importance-sampled, camera sky unchanged) as a circumsolar lobe
 *  L = C x sunColour x max(0, w.s)^4 above the horizon, C normalised so a plane facing the sun receives f x I from it (numerically,
 *  horizon cut included); buildLights scales the sun by 1 - f x day (session). Returns { f, C } or null. */
export function sunLobe(ctx, data, envW, envH, sunSplit) {
  const env = ctx.env, L = env?.dirLight;
  if (!sunSplit || !L || !(L.intensity > 1e-4) || !env.lightDir) return null;
  const f0 = sunSplit < 0 ? 1 - (L.shadow?.intensity ?? 0.68) : sunSplit;
  const f = THREE.MathUtils.clamp(f0, 0, 0.9) * THREE.MathUtils.clamp(env.day ?? 1, 0, 1);
  if (f <= 1e-4) return null;
  const s = env.lightDir.clone().normalize();
  const dW = (2 * Math.PI / envW) * (Math.PI / envH);
  let E = 0;
  const lobe = new Float32Array(envW * envH);
  for (let j = 0; j < envH; j++) {
    const ph = (1 - (j + 0.5) / envH) * Math.PI, sp = Math.sin(ph), cp = Math.cos(ph);
    if (cp <= 0) continue;
    for (let i = 0; i < envW; i++) {
      const th = ((i + 0.5) / envW - 0.5) * 2 * Math.PI;
      const c = sp * Math.cos(th) * s.x + cp * s.y + sp * Math.sin(th) * s.z;
      if (c <= 0) continue;
      const v = c * c * c * c; lobe[j * envW + i] = v; E += v * c * sp * dW;
    }
  }
  if (E <= 0) return null;
  const C = (f * L.intensity) / E, col = L.color;
  for (let k = 0, o = 0; k < lobe.length; k++, o += 4) {
    const v = lobe[k]; if (!v) continue;
    data[o] += C * v * col.r; data[o + 1] += C * v * col.g; data[o + 2] += C * v * col.b;
  }
  return { f: +f.toFixed(3), C: +C.toFixed(4) };
}

// 'soft' portal mode: interior fill share of the portals' flux (envlight buildLights; ?pmfill overrides)
const SOFT_FILL = 0.35;
// fallback colour of the light that crossed window paper: fx gi's paper day emitter basis (gi/probes.js PAPER_DAY x the full-day sky)
const PAPER_GI = [1.0, 0.953, 0.886];

/** r6 fix 1 (I5): colour of the engine's daylight portals that sit behind window PAPER. A 4 x 3 grid of rays from each portal
 *  plane (2 cm on the room side) outward (the light's +Z) is tested against the 'paper_window' meshes only (within 0.6 m);
 *  the hit fraction f blends the portal colour toward the live paper's room-side day-glow colour (hall_joinery paper_in
 *  emissive; ?pmportaltint=gi: the fx gi paper emitter basis), luminance kept. Open doors (f = 0) keep their sky colour.
 *  Returns Map(portal light -> Color). ~120 rays against a few paper meshes (< 30 ms). */
function paperTints(ctx) {
  const out = new Map();
  const portals = ctx.lights?.portals || [];
  if (!portals.length || !ctx.scene) return out;
  const paper = []; let glow = null;
  ctx.scene.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const ms = Array.isArray(o.material) ? o.material : [o.material];
    let isPaper = false;
    for (const m of ms) {
      if (!m || m.name !== 'paper_window') continue;
      isPaper = true;
      if (!glow && m.userData?.dayGlow && m.emissive && m.emissive.r + m.emissive.g + m.emissive.b > 0.05) glow = m.emissive.clone();
    }
    if (isPaper) paper.push(o);
  });
  if (!paper.length) return out;
  const tint = ctx.params?.get?.('pmportaltint') === 'gi' || !glow ? new THREE.Color(...PAPER_GI) : glow;
  const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const rc = new THREE.Raycaster(); rc.near = 0; rc.far = 0.6;
  const o = new THREE.Vector3(), d = new THREE.Vector3(), q = new THREE.Quaternion();
  for (const p of portals) {
    const L = p.light; L.updateMatrixWorld(true);
    L.getWorldQuaternion(q); d.set(0, 0, 1).applyQuaternion(q);          // outward (emission is the light's -Z)
    let hits = 0, n = 0;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
      o.set(((i + 0.5) / 4 - 0.5) * L.width * 0.9, ((j + 0.5) / 3 - 0.5) * L.height * 0.9, -0.02).applyMatrix4(L.matrixWorld);
      rc.set(o, d); n++;
      const hit = rc.intersectObjects(paper, false).find((h) => {
        const m = Array.isArray(h.object.material) ? h.object.material[h.face?.materialIndex ?? 0] : h.object.material;
        return m && m.name === 'paper_window';
      });
      if (hit) hits++;
    }
    const f = hits / n;
    if (f <= 0) continue;
    const c = L.color.clone().lerp(tint.clone().multiplyScalar(lum(L.color) / Math.max(1e-4, lum(tint))), f);
    out.set(L, c);
  }
  return out;
}

/** analytic lights (objects in their own scene so getWorldPosition / matrices are valid) */
export function buildLights(ctx, opts = {}) {
  const scene = new THREE.Scene();
  const env = ctx.env;
  const list = [];
  const radii = [];
  const L = env.dirLight;
  // r7 s3 deperf (2026-11-06, parity #2 diagnostic, OPT-IN): ?pmsunk=<k> scales the traced sun (0 = no sun light at all); absent = x 1
  const sk = parseFloat(ctx.params?.get?.('pmsunk') ?? ''), sunK = Number.isFinite(sk) ? Math.max(0, sk) : 1;
  if (L && L.intensity > 1e-4 && sunK > 0) {
    const d = new THREE.DirectionalLight(L.color.clone(), L.intensity * (opts.sunScale ?? 1) * sunK);
    d.position.copy(env.lightDir).normalize().multiplyScalar(100);
    d.target.position.set(0, 0, 0);
    scene.add(d, d.target);
    list.push(d); radii.push(0);
  }
  let lamps = 0;
  const pointStart = list.length;
  for (const rec of ctx.lights?.lamps || []) {
    const src = rec.light;
    if (!src || src.intensity < 0.01 || !src.visible) continue;
    const p = new THREE.Vector3(); src.getWorldPosition(p);
    // PointLight.distance is an artistic cutoff of the real-time shading (a lantern's light ends 5 m away):
    // the photo keeps the physical inverse-square falloff (?pmcutoff=1 restores the window)
    const l = new THREE.PointLight(src.color.clone(), src.intensity * (opts.lampScale ?? 1), opts.cutoff ? src.distance : 0, src.decay);
    l.position.copy(p);
    scene.add(l);
    list.push(l);
    const n = (src.name || '').toLowerCase();
    radii.push(/candle|flame|altar/.test(n) ? 0.012 : /oil|lamp_oil|dish/.test(n) ? 0.018 : /gongdeng|palace/.test(n) ? 0.14 : /lantern|deng/.test(n) ? 0.1 : 0.05);
    lamps++;
  }
  const pointEnd = list.length;
  let portals = 0, fills = 0;
  // r6 (a5-reqs#1, 书案 bleached + milky). The engine's daylight portals (RectArea lights in the hall's openings) are NOT
  // in the live view any more: fx gi removes them and lifts the rooms with its probes (deep-interior assist) + the
  // exposure assist. Kept in their openings (r5) they put the 书案 0.2 m in front of a 3.1 x 2.95 m emitter (study
  // window wall, bottom below the desk top): desk / poem paper / rack base got the near field of a huge light (~pi L)
  // on top of the daylight the paper transmits, while the paper windows themselves stayed grey -> white desk and paper
  // at the film's exposure (+0.58 EV over the photo match) and a bloom veil over the room (shots/r6/pt_desk/fvp2).
  // Modes (?pmportalmode=):
  //   'fill' (default; r6 first pass, restored 2026-10-28 by the client's choice): no portal lights; per interior volume (env.interiorVolumes: the hall with its rooms) one dim
  //          downward area light at floor + 3.3 m (+ an upward one at the floor) over the floor carrying ?pmfill=<k> (default 1) x the flux the
  //          volume's portals would emit — the tracer's counterpart of the live deep-interior assist: rooms lifted
  //          evenly, no hot spot at the window wall, windows / facade lit by real daylight only (consistent inside and
  //          out). Area lights are not seen by camera rays (three-gpu-pathtracer), so nothing appears in the room.
  //   'back': portals set back ?pmportalback=<m> (0.3) behind their openings + fill x 0.5: glowing windows with lattice
  //          silhouettes inside, but the portals then light the paper's OUTER face (pink facade in hallFront: rejected).
  //   'r5': portals in their openings, no fill (the r5 look; the film veil).
  //   'soft' (opt-in; was the default during r6 fix round 1 for verifier I5, REJECTED by the client 2026-10-28: milky
  //          white sheen on the lacquered brush rack and washed-out window paper vs the 'fill' frame): the portals in their openings again (the window KEY: light falls
  //          off from the paper walls, the camera-facing side of the 书案 brush rack is lit by the window east of it, the
  //          wainscot under the windows stays dark, the paper keeps its lattice silhouettes) + the fill at ?pmfill (default
  //          SOFT_FILL) of the portals' flux (the live deep-interior assist share). Portals behind window PAPER carry the
  //          live paper's room-side day-glow colour (warm: the light reaching the room has crossed the paper), not the
  //          cool open-door portal colour (?pmportaltint=0: off). 'fill' alone (r6 first pass) lit the room from above
  //          only: rack face 0.38 x RT, wainscot 1.85 x RT, paper washed flat (shots/r6/pt_desk/fix1b/v1).
  const mode = opts.portalMode || ctx.params?.get?.('pmportalmode') || 'fill';
  const pb = parseFloat(ctx.params?.get?.('pmportalback'));
  const back = mode === 'back' ? (Number.isFinite(pb) ? Math.max(0, pb) : 0.3) : 0;
  const _q = new THREE.Quaternion(), _n = new THREE.Vector3();
  const pk = parseFloat(ctx.params?.get?.('pmportalk')), portalK = Number.isFinite(pk) ? Math.max(0, pk) : 1;
  const tintOn = mode === 'soft' && ctx.params?.get?.('pmportaltint') !== '0';
  const portalCol = tintOn ? paperTints(ctx) : new Map();
  const colOf = (src) => portalCol.get(src) || src.color;
  if (opts.portals && mode !== 'fill') for (const p of ctx.lights?.portals || []) {
    const src = p.light; if (src.intensity < 0.01) continue;
    const l = new THREE.RectAreaLight(colOf(src).clone(), src.intensity * portalK, src.width, src.height);
    src.updateMatrixWorld(); l.applyMatrix4(src.matrixWorld);
    if (back > 0) {            // emission direction (into the room) = the light's -Z (Object3D.lookAt on a light)
      src.getWorldQuaternion(_q); _n.set(0, 0, -1).applyQuaternion(_q);
      l.position.addScaledVector(_n, -back);
    }
    scene.add(l); list.push(l); radii.push(0); portals++;
  }
  const fk = parseFloat(ctx.params?.get?.('pmfill'));
  const fillK = Number.isFinite(opts.fill) ? opts.fill : Number.isFinite(fk) ? Math.max(0, fk) : mode === 'fill' ? 1 : mode === 'back' ? 0.5 : mode === 'soft' ? SOFT_FILL : 0;
  // r7 s3 M1 (client: "white wax" on the hall wood; scout_wax M1): ?pmfilldiff=hallgate marks the panels of the 'hall' volume
  // (userData.pmHallGate): applyRadii tags them 3 = a diffuse lift on the MAIN-HALL side of the study screen only (ptshader 32,
  // x < HALL.center.x + studyScreen.xr - 0.03 = -5.78, + the screen's hall face), full-BSDF in the study (the approved desk light).
  // session.js passes 'hallgate' on as 'cor' (its value filter), so the corridor panels keep their tag 2.
  const camW = ctx.camera ? new THREE.Vector3().setFromMatrixPosition(ctx.camera.matrixWorld) : null;
  const hallGate = hallGateOn(ctx.params) && !studyCamProtect(ctx.params, camW);   // URL ?pmfilldiff=hallgate or the WAX default; off for study cameras
  // ?pmhgdesat=<s>: desaturation of the gated lift's response (ptshader 32), carried in the light tag (3 + s) so it can change per build
  const hgS = Math.max(0, Math.min(0.99, parseFloat(waxParam(ctx.params, 'pmhgdesat')) || 0));
  // r7 s3 M4 (client A/B, not default): ?pmcorbrown=<k> strength of the 'deeper chestnut' corridor response, carried in the corridor
  // tag (2 + 0.4 k, ptshader 26 / corBrown) so it can change per build
  const corBrownK = Math.max(0, Math.min(1, parseFloat(ctx.params?.get?.('pmcorbrown')) || 0));
  // r7 s3 M8 (client A/B, films / desk): ?pmhgext=1 = the gate EXTENDED over the study (tag 4 + s: the diffuse lift everywhere in the
  // hall volume, the desk room included); moves the approved desk frame, opt-in only
  const hgBase = ctx.params?.get?.('pmhgext') === '1' ? 4 : 3;
  if (opts.portals && fillK > 0) for (const V of env.interiorVolumes || []) {
    let flux = 0; const col = new THREE.Color(0, 0, 0);
    for (const p of ctx.lights?.portals || []) {
      const src = p.light; if (src.intensity < 0.01) continue;
      const q = src.getWorldPosition(new THREE.Vector3());
      if (q.x < V.min[0] - 0.6 || q.x > V.max[0] + 0.6 || q.z < V.min[2] - 0.6 || q.z > V.max[2] + 0.6 || q.y < V.min[1] - 0.5 || q.y > V.max[1]) continue;
      const f = src.intensity * src.width * src.height, c = colOf(src);
      flux += f; col.r += c.r * f; col.g += c.g * f; col.b += c.b * f;
    }
    if (flux <= 0) continue;
    // inset 1.2 m from the walls: a panel edge close to a wall paints a bright / dark band on it at the panel height
    const w = Math.max(1, V.max[0] - V.min[0] - 2.4), d = Math.max(1, V.max[2] - V.min[2] - 2.4);
    const floorY = V.min[1] + 0.2;
    const l = new THREE.RectAreaLight(col.multiplyScalar(1 / flux), fillK * flux / (w * d), w, d);
    // the downward panel ABOVE every wall surface people look at (floor + 3.3 m: transom level), the upward one 5 cm over the
    // floor (a bright-floor bounce): two panels sharing one plane painted a crisp light / dark seam across the back wall and
    // its scrolls at the plane height (final/zoom_hall_band.png)
    l.position.set((V.min[0] + V.max[0]) / 2, floorY + 3.3, (V.min[2] + V.max[2]) / 2);
    l.lookAt(l.position.x, floorY, l.position.z);
    l.userData.pmFill = 'hall';
    if (hallGate && V.name === 'hall') l.userData.pmHallGate = hgBase + hgS;
    scene.add(l); list.push(l); radii.push(0); fills++;
    // + an upward panel at the floor (?pmfillup=<fraction of the downward flux>, default 0.6): the lift of the upper walls,
    // beams and the exposed 彻上明造 rafters, which a downward panel alone leaves to the weak floor bounce (hallpush film:
    // upper hall near-black, v6/sbs_hall_f015.png)
    const fu = parseFloat(ctx.params?.get?.('pmfillup'));
    const upK = Number.isFinite(opts.fillUp) ? opts.fillUp : Number.isFinite(fu) ? Math.max(0, fu) : 0.6;
    if (upK > 0) {
      const u = new THREE.RectAreaLight(l.color.clone(), l.intensity * upK, w, d);
      u.position.set(l.position.x, floorY + 0.05, l.position.z); u.lookAt(l.position.x, floorY + 10, l.position.z);
      u.userData.pmFill = 'hall';
      if (l.userData.pmHallGate) u.userData.pmHallGate = l.userData.pmHallGate;
      scene.add(u); list.push(u); radii.push(0); fills++;
    }
  }
  // r6 (r6_video note: 游廊 ceiling / rafters crushed near-black in PT, RT clear; acc1440e/crops_cor.png). The corridor's
  // timbers are near-black lacquer (traced albedo = live: pav_wood_frame 0.037, rafter 0.022, screen diff c1.json), lit
  // only by the dark wet floor's bounce (0.04) -> ~1/40 of the RT level, where the live GI lifts the covered walkway
  // (probe gather + porch / interior assists). Counterpart, like the hall fill above: per corridor segment one dim
  // UPWARD area light (0.6 m wide, centred) at ?pmcorfillh=<m> (default 1.15) over the floor, radiance = ?pmcorfill=<k>
  // (default 0.8) x the flux-weighted radiance of the engine's daylight portals (follows the time of day / weather; ~2 at
  // 14 h, moonlight at night). Not seen by camera rays; lights rafters, beams, 挂落 and the lantern from below (the
  // floor-bounce side). Above the bench backs on purpose: a panel 5 cm over the floor lit the white plaster bench bases
  // and the column feet in its near field (shots/r6/pt_desk/c_k1.2: bench base glowing, columns 2x RT). At 1.15 m:
  // k 1.2 -> ceiling 44 vs RT 34 (c_h1.2), 1.8 -> 57; 0.8 ~ RT. Before (no fill): 7 vs 34 (c2).
  const ck = parseFloat(ctx.params?.get?.('pmcorfill'));
  // r7 fix2 (P4a): default 0.8 -> 0.2. The 0.8 matched the corridor CEILING to RT with the panels as full-BSDF lights in the warm
  // portal colour; the panel's near field gives the 挂落 lattice / eave beams ~2x the ceiling's irradiance, and the traced lattice
  // albedo = the live one (albedo_g.mjs: per-pixel median traced / live 1.05 / 1.03 / 1.01, chestnut lacquer r/g ~2.5), so the
  // lattice read orange-lit from the garden (client_cam0_14 eave box r/g 1.46-1.51 vs RT 1.30) where RT shows dark lacquer.
  // With the panels a diffuse, covered-only lift in the side-sky colour (ptshader 25): k 0.4 -> eave r/g 1.39, k 0.2 -> 1.33 at
  // mean 29.8 (RT 38.0 incl. its unoccluded sky sheen), corMaple film eave 1.328 vs RT 1.301 (shots/r7/s1/glare/fix2/k02*).
  // ?pmcorfill=0.8&pmcorfillc=portal&pmfilldiff=0&pmfillcover=0 = the round-6 / fix1 corridor.
  // r7 s2 (W1, client decision 2026-10-30): GRADED NEUTRAL corridor fill (opts.corGrade, session ?pmcorgrade=0 = stage-1 exactly).
  // The panels are built at Kb = mix(k0, K, day) (k0 = the stage-1 flat 0.2 = the eave-edge / night level, K = the deep level,
  // ?pmcorfill, default 1.0); ptshader 26 scales the lift per shading point by F = foot x (A + B x grade) with A = k0 / Kb,
  // B = (K - k0) day / Kb (night: F = 1 = stage-1), the grade rising from the eave drip line inward (corridorAxis below).
  // Neutral grey by day (the side-sky colour at night), mitre gaps closed (cut = 0.3 tan(turn / 2) + 0.02 + a corner panel at a
  // bend > 30 deg; stage-1 cut 0.25 m at every end left the bends dark), axis trimmed to the gable face / roof end.
  const grade = !!opts.corGrade, day = THREE.MathUtils.clamp(env.day ?? 1, 0, 1), k0 = 0.2;
  // K 1.3 with the albedo cap .04 (a2: the cap took the white 望砖 strips out of the ceiling box, K restores the timbers' level)
  const corKtop = Number.isFinite(opts.corridorFill) ? opts.corridorFill : Number.isFinite(ck) ? Math.max(0, ck) : grade ? 1.3 : 0.2;
  const corK = grade ? k0 + (corKtop - k0) * day : corKtop;
  const chp = parseFloat(ctx.params?.get?.('pmcorfillh')), corH = Number.isFinite(opts.corH) ? opts.corH : Number.isFinite(chp) ? chp : 1.15;
  const C = ctx.layout?.CORRIDOR;
  const cax = grade ? corridorAxis(ctx) : null;
  let corFills = 0;
  if (corK > 0 && C && Array.isArray(C.path) && C.path.length > 1) {
    let fa = 0, fs = 0; const pc = new THREE.Color(0, 0, 0);
    for (const p of ctx.lights?.portals || []) {
      const s = p.light; if (!s || s.intensity < 0.01) continue;
      const a = s.width * s.height; fa += a; fs += s.intensity * a;
      pc.r += s.color.r * s.intensity * a; pc.g += s.color.g * s.intensity * a; pc.b += s.color.b * s.intensity * a;
    }
    const Lp = fa > 0 ? fs / fa : 0;
    if (Lp > 1e-3) {
      pc.multiplyScalar(1 / fs);
      // r7 fix2 (P4a / P4c): NEUTRAL colour, same luminance. The portals' flux-weighted colour is the warm paper day-glow of the
      // hall openings; under the corridor roof it lit the 挂落 lattice / eave timbers orange-brown (client_cam0_14 eave box r/g
      // 1.46 vs RT 1.30, 1.28 without the fill) and the maple leaves next to the corridor orange (right maple hue 5.45 vs RT
      // 1.54 deg). The live lift it stands in for is the overcast sky / wet-stone bounce: neutral. ?pmcorfillc=portal = old.
      // default 'sky' = the side-sky colour (renderSky sideCol, opts.skyCol; what the live probes gather under the roof) at the
      // same luminance; ?pmcorfillc=neutral = grey, =portal = the old warm portal colour
      const cm = opts.corFillColor || ctx.params?.get?.('pmcorfillc') || (grade ? 'grade' : 'sky');
      if (cm !== 'portal') {
        const Y = 0.2126 * pc.r + 0.7152 * pc.g + 0.0722 * pc.b;
        if (cm === 'grade') {         // W1: neutral grey by day, the stage-1 side-sky colour at night (moonlight fill unchanged)
          const s = opts.skyCol || new THREE.Color(1, 1, 1);
          pc.setRGB(Y * (s.r + (1 - s.r) * day), Y * (s.g + (1 - s.g) * day), Y * (s.b + (1 - s.b) * day));
        } else if (cm === 'sky' && opts.skyCol) pc.copy(opts.skyCol).multiplyScalar(Y); else pc.setRGB(Y, Y, Y);
      }
      const across = Math.min(0.6, Math.max(0.3, (C.width ?? 1.6) - 0.7)), y = (C.floorY ?? 0.3) + corH;
      const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(0, -1, 0), M = new THREE.Matrix4();
      if (cax) {
        // W1 panels on the TRIMMED axis: ends (gable face, roof end) cut 0.25 m as before (a panel edge at a wall paints a band on it),
        // inner joints cut just enough that the two rectangles do not overlap; a corner square closes the wedge of a sharp bend
        const P = cax.axis, n = P.length - 1, half = across / 2;
        const turn = (j) => { const a = [P[j][0] - P[j - 1][0], P[j][1] - P[j - 1][1]], b = [P[j + 1][0] - P[j][0], P[j + 1][1] - P[j][1]]; return Math.acos(THREE.MathUtils.clamp((a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b)), -1, 1)); };
        const cut = (j) => (j === 0 || j === n ? 0.25 : half * Math.tan(turn(j) / 2) + 0.02);
        const panel = (cx, cz, dx, dz, len, wid) => {
          X.set(dx, 0, dz).normalize(); Y.crossVectors(Z, X);
          const l = new THREE.RectAreaLight(pc.clone(), corK * Lp, len, wid);
          M.makeBasis(X, Y, Z); l.quaternion.setFromRotationMatrix(M);
          l.position.set(cx, y, cz);
          l.userData.pmFill = 'cor'; l.userData.pmCorBrown = corBrownK;
          scene.add(l); list.push(l); radii.push(0); fills++; corFills++;
        };
        for (let i = 0; i < n; i++) {
          const [ax, az] = P[i], [bx, bz] = P[i + 1], L0 = Math.hypot(bx - ax, bz - az);
          const c0 = cut(i), c1 = cut(i + 1), len = L0 - c0 - c1;
          if (len < 0.2) continue;
          const dx = (bx - ax) / L0, dz = (bz - az) / L0, m = (c0 + (L0 - c1)) / 2;
          panel(ax + dx * m, az + dz * m, dx, dz, len, across);
        }
        for (let j = 1; j < n; j++) {
          if (turn(j) <= Math.PI / 6) continue;
          const c = cut(j), dx = P[j][0] - P[j - 1][0], dz = P[j][1] - P[j - 1][1];
          panel(P[j][0], P[j][1], dx, dz, 2 * c, 2 * c);
        }
      } else
      for (let i = 0; i + 1 < C.path.length; i++) {
        const [ax, az] = C.path[i], [bx, bz] = C.path[i + 1];
        const len = Math.hypot(bx - ax, bz - az) - 0.5;      // corners: the panels of two segments must not overlap
        if (len < 0.4) continue;
        X.set(bx - ax, 0, bz - az).normalize();
        Y.crossVectors(Z, X);                                  // basis X (along), Y (across), Z down: emits along -Z = up
        const l = new THREE.RectAreaLight(pc.clone(), corK * Lp, len, across);
        M.makeBasis(X, Y, Z); l.quaternion.setFromRotationMatrix(M);
        l.position.set((ax + bx) / 2, y, (az + bz) / 2);
        l.userData.pmFill = 'cor'; l.userData.pmCorBrown = corBrownK;
        scene.add(l); list.push(l); radii.push(0); fills++; corFills++;
      }
    }
  }
  scene.updateMatrixWorld(true);
  // W1: what ptshader 26 needs (session._corUniforms): trimmed axis + strengths relative to the built panel level corK
  const cor = cax && corFills > 0 ? { segs: cax.segs, floorY: cax.floorY, drip: cax.drip, corH, k0, K: corKtop, Kb: corK, day, A: k0 / corK, B: (corKtop - k0) * day / corK } : null;
  return { scene, list, radii, lamps, portals, fills, corFills, cor, portalMode: mode, paperTinted: portalCol.size, pointStart, pointEnd, sun: L ? { dir: env.lightDir.clone(), intensity: L.intensity, sun: env.sunElev > -3 } : null };
}

/** r7 s2 (W1): the corridor walkway axis for the graded fill (ptshader 26), mirroring modules/pavilions/corridor.js: the layout path
 *  starting at the hall gable's outer face (wallX) and ending at the roof end (roofEndU on the last segment), so the hall (desk) and
 *  the 水榭 get no corridor lift (ptshader: flat ends there, round joints inside). Returns { segs: [[ax, az, bx, bz]...], axis, floorY, drip }
 *  (drip = the eave drip line ve0, 1.40 m from the axis) or null. */
export function corridorAxis(ctx) {
  const C = ctx.layout?.CORRIDOR, H = ctx.layout?.HALL, WP = ctx.layout?.WATER_PAVILION;
  if (!C || !Array.isArray(C.path) || C.path.length < 2) return null;
  const axis = C.path.map((p) => p.slice());
  if (H?.center && H?.colX && H?.gable) axis[0] = [H.center[0] + H.colX[0] - H.gable.thickness / 2 - 0.005, axis[0][1]];
  const n = axis.length - 1, A = axis[n - 1], B = axis[n];
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]), dx = (B[0] - A[0]) / L, dz = (B[1] - A[1]) / L;
  if (WP && Number.isFinite(WP.minZ)) {
    const roofEndU = (WP.minZ - 0.95) - A[1] + 0.3 / Math.max(0.5, dz);
    if (roofEndU > 0.3 && roofEndU < L) axis[n] = [A[0] + dx * roofEndU, A[1] + dz * roofEndU];
  }
  const segs = [];
  for (let i = 0; i < n; i++) segs.push([axis[i][0], axis[i][1], axis[i + 1][0], axis[i + 1][1]]);
  return { segs, axis, floorY: C.floorY ?? 0.3, drip: 1.4 };
}

/** write point-light radii into the tracer's light texture (slot s4.r is unused by the library for points).
 *  r7 fix2 (P1 / P4a / P4c): list + fillMode also tag the FILL panels (userData.pmFill 'hall' / 'cor', buildLights) in slot
 *  s2.a (unused by the library for rect-area lights; zeroed by updateFrom): ptshader 25 makes a tagged light a DIFFUSE LIFT
 *  (diffuse / translucency lobes in the NEE only, no specular image in lacquer / clear coat, no BSDF-sampled hit), as the live
 *  GI / probe assist it replaces. fillMode ('cor' default: corridor only | 'all' | 'hall' | '0' none = old full-BSDF lights,
 *  ?pmfilldiff). corCover: corridor panels tagged 2 = lift only at covered points (ptshader 25, ?pmfillcover=0 = everywhere).
 *  Returns the number of tagged lights. */
export function applyRadii(lightsStruct, radii, list = null, fillMode = 'cor', corCover = true) {
  const data = lightsStruct.tex.image.data;
  for (let i = 0; i < radii.length; i++) data[i * 6 * 4 + 16] = radii[i];
  let tagged = 0;
  if (list && fillMode !== '0') {
    for (let i = 0; i < list.length; i++) {
      const k = list[i]?.isRectAreaLight ? list[i].userData?.pmFill : null;
      if (k && (fillMode === 'all' || fillMode === k)) { data[i * 6 * 4 + 11] = k === 'cor' && corCover ? 2 + 0.4 * (list[i].userData.pmCorBrown || 0) : 1; tagged++; }
      else if (k && list[i].userData.pmHallGate) { data[i * 6 * 4 + 11] = +list[i].userData.pmHallGate || 3; tagged++; }   // r7 s3 M1: ?pmfilldiff=hallgate (ptshader 32), 3 + desat
    }
  }
  lightsStruct.tex.needsUpdate = true;
  return tagged;
}
