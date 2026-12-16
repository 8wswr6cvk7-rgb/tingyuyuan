// Entry point: engine bootstrap, module loading, render loop.
import * as THREE from 'three';
import * as layout from './layout.js';
import { installHeightFog } from './core/fog.js';
import { Env } from './core/env.js';
import { Lights } from './core/lights.js';
import { Collision } from './core/collision.js';
import { CameraRig } from './core/controls.js';
import { createPost } from './core/post.js';
import { buildRainOcclusion } from './core/rainocc.js';
import { UI, loading, showError } from './core/ui.js';
import { rng } from './core/util.js';
import { loadFX, ALL_FX, DEFAULT_FX } from './core/fx/index.js';
import { createCinecam } from './core/cinecam.js';   // r4 cinecam: 运镜 mode + shot API (ctx.cinecam)
import { resolveQuality, createDRS } from './core/quality.js';
import { setBakedAniso } from './core/baked.js';
import { createSound } from './core/audio.js';       // r4 sound: 声音 ambient sound + film track (ctx.sound)
import { createWarmup, yieldTask, gpuIdle, precompile } from './core/warmup.js';   // r5: non-blocking shader / texture warm-up

const params = new URLSearchParams(location.search);
const isShot = params.has('shot');
// r5: main-thread long tasks during loading (a task > ~5 s makes Chrome offer to kill the page). Logged into
// window.__report.load (longest, total, count > 1 s, the 8 longest with the loading label at that moment).
const loadLog = { longestTaskMs: 0, longTaskTotalMs: 0, tasksOver1s: 0, top: [] };
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const d = Math.round(e.duration);
      loadLog.longTaskTotalMs += d; if (d > 1000) loadLog.tasksOver1s++;
      if (d > loadLog.longestTaskMs) loadLog.longestTaskMs = d;
      if (loadLog.top.length < 8 || d > loadLog.top[loadLog.top.length - 1].ms) {
        loadLog.top.push({ ms: d, at: Math.round(e.startTime), label: document.querySelector('#loading .p')?.textContent || '' });
        loadLog.top.sort((a, b) => b.ms - a.ms); loadLog.top.length = Math.min(loadLog.top.length, 8);
      }
    }
  }).observe({ type: 'longtask', buffered: true });
} catch (e) { /* no longtask API */ }
if (isShot) document.body.classList.add('shot');
const INTERIOR_ENV = 0.2;   // rooms see little open sky: scale sky IBL on interior-tagged materials

// ------------------------------------------------------------------ renderer / scene
installHeightFog();
const container = document.getElementById('app');
const _probeCanvas = document.createElement('canvas');
const _probeGl = _probeCanvas.getContext('webgl2') || _probeCanvas.getContext('webgl');
const Q = resolveQuality(params, _probeGl);
setBakedAniso(Q.aniso ?? 8);
try { _probeGl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
window.__quality = Q;
const renderer = new THREE.WebGLRenderer({ antialias: Q.post === 'none', powerPreference: 'high-performance', stencil: false, preserveDrawingBuffer: isShot });
const PR = Q.pr;
renderer.setPixelRatio(PR);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.info.autoReset = false;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(params.has('fov') ? parseFloat(params.get('fov')) : 42, innerWidth / innerHeight, 0.05, 4000);

// ------------------------------------------------------------------ shared context
const updaters = [];
const ctx = {
  THREE, renderer, scene, camera, layout, params, isShot, quality: Q,
  registry: { eaves: [], drips: [], noAO: [], interiors: [] },
  rand: rng,
  /** register per-frame callback fn(dt, time, env) */
  onUpdate(fn) { updaters.push(fn); },
  /**
   * Flag objects (recursively applies to meshes):
   *  interior: true  -> reduced sky IBL (rooms are not lit by the open sky)
   *  noAO: true      -> excluded from GTAO prepass (foliage cards, particles, water, glass)
   *  foliage: true   -> implies noAO + noRainOcc
   *  noRainOcc: true -> does not shelter things below it from rain
   *  noShadow / noCastShadow / noReceiveShadow
   *  noPointShadow: true -> casts sun shadow but never into lamp cube shadows (terrain, groundcover, distant stuff)
   *  noReflect: true -> skipped by the pond planar reflection
   *  terrainFeature: true -> also written to the rocks-only rain-occlusion channel (rockery)
   */
  tag(obj, flags = {}) {
    obj.traverse((o) => Object.assign(o.userData, flags));
    if (flags.interior) ctx.registry.interiors.push(obj);
    if (flags.noAO || flags.foliage) ctx.registry.noAO.push(obj);
    return obj;
  },
  markInterior(obj) { return ctx.tag(obj, { interior: true }); },
  /** Eave drip line (world points along the drip edge). weather module spawns drips along it. */
  addEaveLine(points, opts = {}) {
    ctx.registry.eaves.push({ points: points.map((p) => (p.isVector3 ? p.clone() : new THREE.Vector3(...p))), rate: opts.rate ?? 1, source: opts.source || '' });
  },
  /** Individual drip sources (leaf tips of banana / lotus, rock lips…). weather spawns drops there. */
  addDripPoints(points, opts = {}) {
    ctx.registry.drips.push({ points: points.map((p) => (p.isVector3 ? p.clone() : new THREE.Vector3(...p))), rate: opts.rate ?? 1, source: opts.source || '' });
  },
  noiseTexture: makeNoiseTexture(),
  mats: null, rainOcc: null,
  /** round 3: is FX `name` loaded and enabled? (replaces reading report.modules._fxCreate) */
  fxActive(name) { const f = ctx.fx?.get?.(name); return !!f && f.enabled !== false; },
  /**
   * round 3: register a room volume (world AABB [x,y,z]) for interior exposure: while the camera is inside it,
   * daylight exposure opens up by env.interiorEV x weight (soft edges in metres per axis). The hall's rooms
   * are registered by core from layout.HALL; use this for other enclosed rooms only (not open pavilions).
   */
  addInteriorVolume(min, max, o = {}) {
    ctx.env.interiorVolumes.push({ name: o.name || 'room', min: [...min], max: [...max], soft: o.soft || [0.3, 0.6, 0.3], weight: o.weight ?? 1 });
  },
  /**
   * round 3: freeze the real-time loop for an offline render (photo mode). While suspended the loop skips
   * env / lights / camera rig / module updaters / post and every FX hook EXCEPT those of the FX named in
   * `keep` (their beforeFrame / afterFrame still run each animation frame). ctx.suspendRealtime(false) resumes.
   */
  suspendRealtime(on, keep = []) { ctx.realtime.suspended = !!on; ctx.realtime.keep = new Set(keep); },
  realtime: { suspended: false, keep: new Set() },
  /**
   * r5: `await ctx.yield()` gives the main thread back to the browser (input, paint) between heavy steps of a
   * build / bake. Rule: no synchronous stretch of module or FX code longer than ~200 ms during loading
   * (Chrome shows "page unresponsive" when a cold load blocks the main thread for seconds).
   */
  yield: yieldTask,
  /** r5: resolves when the GPU has executed everything issued so far (fence, never blocks the main thread). */
  gpuIdle: (maxMs) => gpuIdle(renderer, maxMs),
  /**
   * r5: `await ctx.precompile(rootOrMesh, camera, { target, scene })` compiles what a bake is about to draw
   * (target = the bake's render target, null = canvas; scene = whose lights apply, default root if it is a
   * Scene) in parallel without blocking, then returns. Call it before the FIRST synchronous render of new
   * materials in a build / bake: three otherwise links each program synchronously on first use (seconds per
   * program on a cold cache, all in one task). Read back with renderer.readRenderTargetPixelsAsync, not the
   * synchronous readRenderTargetPixels (a sync readback waits for every queued GPU job).
   */
  precompile: (root, cam, opts) => precompile(renderer, root, cam, opts),
};
ctx.env = new Env(ctx, { time: params.has('time') ? parseFloat(params.get('time')) : 14.0, rain: params.has('rain') ? parseFloat(params.get('rain')) : 0.55 });
ctx.lights = new Lights(ctx);
ctx.collision = new Collision();
ctx.rig = new CameraRig(ctx);
window.__ctx = ctx; // debugging

function makeNoiseTexture(size = 256) {
  const r = rng(4242), data = new Uint8Array(size * size * 4);
  // tileable value noise per channel at different frequencies
  const chan = (freq, seed) => {
    const g = []; const rr = rng(seed);
    for (let i = 0; i < freq * freq; i++) g.push(rr());
    return (x, y) => {
      const fx = x / size * freq, fy = y / size * freq;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const s = (a, b) => g[((b % freq + freq) % freq) * freq + ((a % freq + freq) % freq)];
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      return (s(x0, y0) * (1 - sx) + s(x0 + 1, y0) * sx) * (1 - sy) + (s(x0, y0 + 1) * (1 - sx) + s(x0 + 1, y0 + 1) * sx) * sy;
    };
  };
  const c = [chan(8, 1), chan(16, 2), chan(32, 3), chan(64, 4)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    for (let k = 0; k < 4; k++) data[i + k] = Math.round(c[k](x, y) * 255);
  }
  void r;
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

// ------------------------------------------------------------------ post
let post = null;
const usePost = params.has('post') ? params.get('post') !== '0' : Q.post !== 'none';
function makePost() {
  const useAo = params.has('ao') ? params.get('ao') !== '0' : Q.ao;
  post = usePost ? createPost(ctx, { width: innerWidth, height: innerHeight, samples: Q.samples, ao: useAo, aoSamples: Q.aoSamples, pdSamples: Q.pdSamples, lite: Q.post === 'lite' && !useAo }) : null;
}
makePost();
ctx.post = post;
addEventListener('resize', () => {
  if (ctx.video?.busy) return;   // r4 video: the offline render owns the drawing-buffer size (restored when it ends)
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); post?.setSize(innerWidth, innerHeight);
  ctx.fx?.onResize(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio());
});

// ------------------------------------------------------------------ modules
const MODULE_FILES = import.meta.glob(['./modules/*.js', '!./modules/matboard.js']);
const report = { modules: {}, errors: [], load: loadLog };
window.__report = report;
ctx.report = report;

async function loadModules() {
  loading.set('备料', 0.05);
  let t0 = performance.now();
  // cinematic FX layer (core/fx): ?fx=all | ?fx=a,b | ?fx=none
  const fxParam = params.get('fx');
  const fxNames = (fxParam === null ? Q.fx : fxParam === 'all' ? ALL_FX : fxParam === 'none' ? [] : fxParam.split(',').filter(Boolean)).filter((n) => n !== 'photomode');
  ctx.fx = post ? await loadFX(ctx, post, fxNames) : await loadFX(ctx, { insertPass() {}, slots: {} }, []);
  if (post) { post.hooks.beforePrepass.push((r) => ctx.fx.beforePrepass(r)); post.hooks.afterPrepass.push((r) => ctx.fx.afterPrepass(r)); }
  report.modules._fxCreate = { ms: Math.round(performance.now() - t0), fx: fxNames };
  t0 = performance.now();
  try { const M = await import('./materials/index.js'); ctx.mats = await M.createMaterials(ctx); }
  catch (e) {
    console.error('[materials] library failed, using stub', e); showError('materials: ' + e.message); report.errors.push('materials: ' + (e.stack || e));
    const S = await import('./materials/stub.js'); ctx.mats = await S.createMaterials(ctx);
  }
  report.modules.materials = { ms: Math.round(performance.now() - t0) };

  // discover
  const only = params.get('modules')?.split(',').filter(Boolean);
  const skip = params.get('skip')?.split(',').filter(Boolean) || [];
  const entries = [];
  for (const [path, importer] of Object.entries(MODULE_FILES)) {
    const name = path.replace('./modules/', '').replace('.js', '');
    if (name.startsWith('_')) continue;
    if (name === 'matboard' && !params.has('matboard')) continue;   // r5: debug board, not even imported by default
    if (only && !only.includes(name)) continue;
    if (skip.includes(name)) continue;
    entries.push({ name, importer });
  }
  const mods = [];
  for (const e of entries) {
    try { const m = await e.importer(); mods.push({ name: e.name, m, meta: m.meta || {} }); }
    catch (err) { console.error(`[module ${e.name}] import failed`, err); showError(`${e.name}: import failed: ${err.message}`); report.errors.push(`${e.name} import: ${err.stack || err}`); }
  }
  const early = mods.filter((x) => x.meta.phase !== 'late').sort((a, b) => (a.meta.order ?? 50) - (b.meta.order ?? 50));
  const late = mods.filter((x) => x.meta.phase === 'late').sort((a, b) => (a.meta.order ?? 50) - (b.meta.order ?? 50));
  let done = 0; const total = mods.length + 2;
  const run = async (x) => {
    const root = new THREE.Group(); root.name = x.name; scene.add(root);
    const s = performance.now();
    let syncMs = 0;
    try {
      if (typeof x.m.build !== 'function') throw new Error('module has no build(ctx, root) export');
      const p = x.m.build(ctx, root);
      syncMs = Math.round(performance.now() - s);   // r5: the synchronous prefix of build() = one main-thread task
      await p;
      report.modules[x.name] = { ms: Math.round(performance.now() - s), syncMs };
    } catch (err) {
      console.error(`[module ${x.name}] build failed`, err);
      showError(`${x.name}: ${err.message}`);
      report.errors.push(`${x.name} build: ${err.stack || err}`);
      report.modules[x.name] = { ms: Math.round(performance.now() - s), syncMs, error: String(err.message || err) };
    }
    done++; loading.set(x.meta.label || x.name, done / total);
  };
  // build early modules concurrently (each awaits its own async work). r5: one task per module start (a yield
  // in between), so the synchronous prefixes of all builds no longer run back to back in one 16 s task.
  const started = [];
  for (const x of early) { started.push(run(x)); await yieldTask(); }
  await Promise.all(started);

  // finalize scene-wide passes
  finalizeScene();
  await yieldTask();
  t0 = performance.now();
  try { ctx.rainOcc = buildRainOcclusion(ctx); } catch (e) { console.error(e); report.errors.push('rainocc: ' + e.stack); }
  report.modules._rainocc = { ms: Math.round(performance.now() - t0) };
  await yieldTask();
  t0 = performance.now();

  for (const x of late) { await run(x); await yieldTask(); }
  finalizeScene();
  await yieldTask();
  t0 = performance.now();   // collision is baked after ALL modules (late ones may add obstacles too)
  try { report.collision = ctx.collision.finalize(); } catch (e) { console.error(e); report.errors.push('collision: ' + e.stack); }
  report.modules._collision = { ms: Math.round(performance.now() - t0) };
  await yieldTask();
  ctx.lights.finalize();
  t0 = performance.now();
  loading.set('布景 · 光影', 0.88);
  await yieldTask();
  await ctx.fx.afterBuild();
  report.modules._fxAfterBuild = { ms: Math.round(performance.now() - t0) };
  // r5: published AFTER the FX bakes: water starts its background reflection precompile on this signal, and a
  // batch of parallel compiles in flight made every synchronous first-use compile of the GI bake wait behind it
  // (one 63 s task on a cold cache). Lamp shadow slots are final since lights.finalize() above.
  report.lights = ctx.lights.stats();
  report.fx = ctx.fx.stats();
}

const interiorCache = new Map();
function interiorVariant(m) {
  if (m.userData.isInteriorVariant) return m;
  let v = interiorCache.get(m.uuid);
  if (!v) {
    const _ud = m.userData; m.userData = {};
    try { v = m.clone(); } finally { m.userData = _ud; }
    v.onBeforeCompile = m.onBeforeCompile; v.customProgramCacheKey = m.customProgramCacheKey;
    v.envMapIntensity = (m.envMapIntensity ?? 1) * INTERIOR_ENV;
    v.userData = { ..._ud, isInteriorVariant: true };
    // the FX chainPatch key Set must not be shared with the source material (a later chainPatch would skip one)
    if (m.userData._fxKeys) v.userData._fxKeys = new Set(m.userData._fxKeys);
    if (m.clearcoat) v.clearcoat = m.clearcoat * 0.6;
    interiorCache.set(m.uuid, v);
    ctx.lights.aliasEmissive(m, v);   // emissive drivers keep working on the clone
  }
  return v;
}
function finalizeScene() {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const u = o.userData;
    if (u._finalized) return; u._finalized = true;
    if (u.interior && o.material && 'envMapIntensity' in (Array.isArray(o.material) ? o.material[0] : o.material)) {
      o.material = Array.isArray(o.material) ? o.material.map(interiorVariant) : interiorVariant(o.material);
    }
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    const transparent = mat && mat.transparent && !u.castShadow;
    if (!u.noShadow && !u.noCastShadow && !transparent && !o.isPoints && u.castShadow !== false) o.castShadow = true;
    if (!u.noShadow && !u.noReceiveShadow) o.receiveShadow = true;
    if (u.noShadow) { o.castShadow = false; o.receiveShadow = false; }
    if (u.noPointShadow && o.castShadow && !o.customDistanceMaterial) o.customDistanceMaterial = NULL_DISTANCE;
    if (isNullDistance(o.customDistanceMaterial)) o.customDistanceMaterial = NULL_DISTANCE;
    if (ctx.fx) { if (Array.isArray(o.material)) o.material.forEach((mm) => ctx.fx.patchMaterial(mm)); else ctx.fx.patchMaterial(o.material); }
  });
}
// A "distance material" that rasterises nothing: objects using it vanish from point-light cube shadows
// (point lights use customDistanceMaterial) but still cast the directional sun shadow.
// Round 3: the fragment shader must statically write its output, or ANGLE rejects every draw with
// GL_INVALID_OPERATION 'Active draw buffers with missing fragment shader outputs' (hundreds per load).
const NULL_DISTANCE = new THREE.ShaderMaterial({
  name: 'coreNullDistance',
  vertexShader: 'void main(){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }',
  fragmentShader: 'void main(){ gl_FragColor = vec4(0.0); discard; }',
});
// modules carry private copies of the old output-less null shader (trees, plants): swap them for the core one
function isNullDistance(m) {
  return !!m && m !== NULL_DISTANCE && m.isShaderMaterial && /^\s*void\s+main\s*\(\s*\)\s*\{\s*discard\s*;\s*\}\s*$/.test(m.fragmentShader || '');
}

// ------------------------------------------------------------------ loop
const timer = new THREE.Timer(); timer.connect?.(document);
let frames = 0, fpsAcc = 0, fpsN = 0, fps = 60;
const focus = new THREE.Vector3(0, 0, 0);
// r4 video: ONE frame of the real-time pipeline for a given dt (seconds). The rAF loop below calls it with the
// measured frame time; the offline video renderer (src/core/video) calls it with frame-exact sub-frame steps while
// the loop is suspended (ctx.suspendRealtime), so every animated system (env clock uTime, weather, water, lamps,
// wind, flames, koi) advances by the video's clock, never by real time.
function stepFrame(dt) {
  const env = ctx.env;
  renderer.info.reset();
  ctx.cinecam?.beforeFrame(dt);   // r4 cinecam: camera / lens / time of day for this frame, before env + FX read them
  env.update(dt);
  ctx.fx?.beforeFrame(dt, env);
  ctx.lights.update(dt, env);
  ctx.rig.update(dt);
  env.updateShadowFrame(focus);
  for (const fn of updaters) { try { fn(dt, env.uniforms.uTime.value, env); } catch (e) { console.error(e); } }
  post?.update(env, dt);
  if (post) post.render(dt); else renderer.render(scene, camera);
  ctx.fx?.afterFrame(dt, env);
  ctx.cinecam?.afterRender();     // r4 cinecam: dissolve capture / frame grabs (same task as the draw)
}
ctx.renderFrame = stepFrame;      // r4 video
function frame() {
  timer.update();
  const rawDt = timer.getDelta();
  const dt = Math.min(rawDt, 0.05);
  const env = ctx.env;
  if (ctx.realtime.suspended) {   // offline render (photo mode) owns the GPU: only the kept FX hooks run
    for (const f of ctx.fx?.list || []) {
      if (!ctx.realtime.keep.has(f.name)) continue;
      try { f.beforeFrame?.(dt, env); f.afterFrame?.(dt, env); } catch (e) { console.error(`[fx ${f.name}]`, e); }
    }
    ctx.ui?.update(dt);
    frames++;
    requestAnimationFrame(frame);
    return;
  }
  stepFrame(dt);
  ctx.drs?.update(rawDt);
  ctx.ui?.update(dt);
  frames++; fpsAcc += rawDt; fpsN++;
  if (fpsAcc > 0.5) { fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
  const i = renderer.info;
  window.__stats = { fps, calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length, frames };
  requestAnimationFrame(frame);
}

async function start() {
  await loadModules();
  // initial view
  if (isShot || params.has('view') || params.has('cam')) {
    const v = params.get('view');
    const preset = v && (layout.SHOT_VIEWS[v] || layout.POIS[v]);
    const pos = params.has('cam') ? params.get('cam').split(',').map(Number) : preset?.pos;
    const look = params.has('look') ? params.get('look').split(',').map(Number) : preset?.look;
    if (pos && look) ctx.rig.setView(pos, look);
    if (!isShot && params.has('fp')) ctx.rig.enterFP(params.get('fp'));
  }
  // r4 cinecam: the 运镜 mode and its shot API (also in ?shot=1 pages: the video mode samples it offline)
  try { ctx.cinecam = createCinecam(ctx); } catch (e) { console.error('[cinecam] init failed', e); report.errors.push('cinecam: ' + (e.stack || e)); }
  ctx.drs = createDRS(ctx, Q);
  try { ctx.sound = createSound(ctx); } catch (e) { console.error('[sound] init failed', e); report.errors.push('sound: ' + (e.stack || e)); }   // r4 sound
  ctx.env.update(0, true);
  if (!isShot) ctx.ui = new UI(ctx);
  ctx.cinecam?.initUI().catch((e) => { console.error('[cinecam] ui failed', e); report.errors.push('cinecam ui: ' + (e.stack || e)); });
  // late swaps of module null-distance copies (modules may attach them after the finalize pass)
  scene.traverse((o) => { if (o.isMesh && isNullDistance(o.customDistanceMaterial)) o.customDistanceMaterial = NULL_DISTANCE; });
  const t0 = performance.now();
  const compileRT = post && params.get('compilert') !== '0' ? post.composer.renderTarget1 : null;   // ?compilert=0: old canvas target (A/B)
  // (r5 note: module updaters are NOT run before the warm-up: water's updater renders the pond reflection and
  // marks it valid, the sky-visibility bake advances its layers — a dry or early call breaks both.)
  if (params.get('warmup') !== 'old') {
    // r5: everything (own, shadow / distance, prepass, reflection, FX pass variants; textures; shadow priming)
    // in small main-thread chunks with KHR_parallel_shader_compile — see src/core/warmup.js. No task > ~0.2 s.
    try {
      const w = createWarmup(ctx, { post, compileRT, loading });
      report.load.warmup = w.stats;
      await w.run();
      report.modules._compile = { ms: w.stats.ownMs + w.stats.captureMs + w.stats.recordsMs + w.stats.readyMs + w.stats.touchMs };
      report.modules._primeShadows = { ms: w.stats.texMs + w.stats.primeMs };
    } catch (e) { console.error('[core] warm-up failed', e); report.errors.push('warmup: ' + (e.stack || e)); }
  } else {
    // pre-compile shaders module by module (ANGLE/D3D compiles are slow on a cold cache) with progress.
    // Round 3: compile against the composer's linear HalfFloat target, i.e. the variants the beauty pass really
    // uses (no tone mapping, linear output). Bound to the canvas, compileAsync built the sRGB + AgX screen
    // variants that are never drawn and the real ones compiled again on first sight (programs counted twice).
    const roots = scene.children.filter((c) => c.isGroup || c.isMesh);
    for (let i = 0; i < roots.length; i++) {
      loading.set('点灯 · 编译着色器 ' + (i + 1) + '/' + roots.length, 0.9 + 0.08 * (i / roots.length));
      const prevRT = renderer.getRenderTarget();
      renderer.setRenderTarget(compileRT);
      try { await renderer.compileAsync(roots[i], camera, scene); } catch (e) { /* older drivers */ }
      renderer.setRenderTarget(prevRT);
    }
    report.modules._compile = { ms: Math.round(performance.now() - t0) };
    // Round 3: prime every shadow map once before the loop. Static lamp cube shadows were otherwise first drawn
    // in the main pass of frame 1, AFTER the pond reflection (it renders with shadowMap.autoUpdate off), so its
    // lit materials sampled an empty cube texture without compare mode through samplerCubeShadow
    // (GL_INVALID_OPERATION 'texture format and sampler type mismatch', objects dropped from the reflection).
    if (params.get('prime') !== '0') try {   // ?prime=0 skips it (A/B)
      const t1 = performance.now();
      const prime = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
      const prevRT = renderer.getRenderTarget();
      renderer.setRenderTarget(prime);
      renderer.render(scene, camera);
      renderer.setRenderTarget(prevRT);
      prime.dispose();
      for (const r of ctx.lights.lamps) if (r.light.castShadow) { r.light.shadow.needsUpdate = true; r.refresh = Math.max(r.refresh, 2); }
      report.modules._primeShadows = { ms: Math.round(performance.now() - t1) };
    } catch (e) { console.warn('[core] shadow priming failed', e); }
  }
  // warm-up frames stay behind the loading screen (shadow, prepass and reflection programs compile here)
  const progsBefore = new Set(renderer.info.programs || []);
  if (params.has('warmdebug')) {   // r5 debug: which draws still create programs in the real frames, and why
    const orig = renderer.renderBufferDirect, lateLog = report.load.lateDetail = [];
    renderer.renderBufferDirect = function (cam, s, g, m, o, gr) {
      const n = renderer.info.programs.length;
      const r = orig.call(this, cam, s, g, m, o, gr);
      if (renderer.info.programs.length > n && lateLog.length < 30) {
        const p = renderer.info.programs[renderer.info.programs.length - 1], rt = renderer.getRenderTarget();
        lateLog.push({ frame: frames, mat: m.type + ':' + m.name, obj: o.type + ':' + o.name, scene: s ? (s.isScene ? 'scene:' + (s === scene) : s.type) : 'null',
          rt: rt ? 'rt:' + (rt.texture?.name || '') : 'screen', key: p.cacheKey, otherKeys: [...(renderer.properties.get(m).programs?.keys() || [])].filter((k) => k !== p.cacheKey) });
      }
      return r;
    };
    setTimeout(() => { renderer.renderBufferDirect = orig; }, 20000);
  }
  if (Q.zeroLossOpt) {
    try { ctx.mats?.finishSkyVis?.(); } catch (e) { console.warn('[core] skyvis pre-drain failed', e); }
  }
  requestAnimationFrame(frame);
  const warm = parseInt(params.get('frames') || '8', 10);
  await new Promise((res) => {
    const minWarm = Math.min(warm, 8);
    const w = () => {
      const glowOk = !Q.zeroLossOpt || ctx.registry.hjGlowDone !== false || frames >= 24;
      if (frames >= minWarm && glowOk) res();
      else requestAnimationFrame(w);
    };
    w();
  });
  loading.done();
  report.modules._firstFrames = { ms: Math.round(performance.now() - t0) };
  const waitReady = () => {
    if (frames >= warm) {
      // r5: load numbers in every shot JSON (report.load): ms from navigation start to ready, programs, and the
      // programs that still compiled inside the real frames (should be none: they block the main thread)
      const progs = renderer.info.programs || [];
      report.load.readyMs = Math.round(performance.now());
      report.load.programs = progs.length;
      const late = progs.filter((p) => !progsBefore.has(p));
      report.load.latePrograms = late.length;
      report.load.lateProgramNames = late.map((p) => p.name).slice(0, 40);
      window.__ready = true;
    } else requestAnimationFrame(waitReady);
  };
  waitReady();
}
start().catch((e) => { console.error(e); showError(String(e.stack || e)); window.__ready = true; report.errors.push('start: ' + (e.stack || e)); });
